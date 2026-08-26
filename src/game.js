const crypto = require('crypto');
const { createDeck, shuffle } = require('./deck');
const { evaluateSeven, compareScores } = require('./handEvaluator');

const CONFIG = {
  START_CHIPS: 2000,
  // Level 0 is 10/20; every level doubles both blinds.
  BASE_SMALL_BLIND: 10,
  BASE_BIG_BLIND: 20,
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 10,
  TURN_SECONDS: 45,
  SHOWDOWN_PAUSE_MS: 10000,
  FOLD_WIN_PAUSE_MS: 3000,
  RUNOUT_DELAY_MS: 1300,
};

class Player {
  constructor(id, name) {
    this.id = id;
    this.name = name;
    this.chips = CONFIG.START_CHIPS;

    this.hole = [];
    this.bet = 0; // chips committed in the current betting round
    this.totalBet = 0; // chips committed across the whole hand (drives side pots)
    this.dealtIn = false; // was dealt cards this hand
    this.inHand = false; // still contesting the pot (hasn't folded)
    this.allIn = false;
    this.acted = false; // has acted since the last bet/raise
    this.revealed = false;
    this.lastAction = '';
    this.handName = null;

    this.disconnected = false;
    this.owner = false;       // ran /citra — gets the rainbow [OWNER] chat tag

    this.spectator = false; // busted and dismissed the game-over overlay
    this.busted = false;    // out of chips, waiting to become a spectator
  }

  get folded() {
    return this.dealtIn && !this.inHand;
  }
}

class Room {
  constructor(code) {
    this.code = code;
    this.players = [];
    this.hostId = null;

    this.deck = [];
    this.community = [];
    this.dealOrder = [];
    this.stage = 'waiting'; // waiting | preflop | flop | turn | river | showdown
    this.handNumber = 0;

    this.dealerIndex = -1;
    this.currentIndex = -1;
    this.currentBet = 0;
    this.minRaise = CONFIG.BASE_BIG_BLIND;

    // Blinds escalate on a schedule that depends on the size of the table:
    //   heads-up (2)    — every 10 hands
    //   3–4 players     — every 2 full rotations of the button
    //   5–10 players    — every single rotation of the button
    // handsPerLevel is set from the number of funded players at level start so a
    // bust mid-level doesn't shorten the lap.
    this.blindLevel = 0;
    this.handsThisLevel = 0;
    this.handsPerLevel = 0;
    this.smallBlindId = null;
    this.bigBlindId = null;

    this.log = [];
    this.results = []; // filled at the end of a hand for the summary panel
    this.finalPot = 0; // pot size at the moment it was awarded, for the summary

    // Host-controlled moderation.
    this.voteKickEnabled = false;
    this.votes = new Map(); // targetId -> Set of voterIds
    this.muted = new Set(); // muted player ids (can't send chat)

    // Production paces the board out over several seconds when everyone is all
    // in. Tests flip this off so the hand resolves synchronously.
    this.autoRunout = true;

    this.turnToken = 0;
    this.turnTimer = null;
    this.nextHandTimer = null;
    this.runoutTimer = null;
    this.deadline = null;

    // Assigned by the server so the room can push state after its own timers fire.
    this.onUpdate = () => {};
  }

  /* ---------------------------------------------------------- players --- */

  addPlayer(id, name) {
    if (this.players.length >= CONFIG.MAX_PLAYERS) {
      return { ok: false, error: `That table is full (${CONFIG.MAX_PLAYERS} players max).` };
    }
    const player = new Player(id, name);
    this.players.push(player);
    if (!this.hostId) this.hostId = id;
    this.say(`${name} sat down.`);
    return { ok: true, player };
  }

  removePlayer(id) {
    const player = this.getPlayer(id);
    if (!player) return;

    const midHand = this.stage !== 'waiting' && this.stage !== 'showdown';

    if (midHand && player.inHand) {
      // Still contesting the pot: fold them out and let the hand finish before
      // their seat is removed. Splicing mid-hand would shift seat indexes out
      // from under the dealer button and the current actor.
      player.disconnected = true;
      this.say(`${player.name} disconnected and was folded.`);
      this.foldOut(player);
      return;
    }

    if (midHand) {
      // Already out of the hand (folded earlier / spectating), but the hand is
      // still live: mark them gone and leave them in place until it ends.
      // purgeDisconnected() runs at the next deal.
      player.disconnected = true;
      this.onUpdate();
      return;
    }

    player.disconnected = true;
    this.purgeDisconnected();
  }

  // Folds a player out of a live hand. Only advances the action if it was
  // actually their turn, or if their fold leaves a single contender (in which
  // case the hand is over). Otherwise the turn stays put — folding someone who
  // wasn't about to act must not skip the player who was.
  foldOut(player) {
    player.inHand = false;
    player.acted = true;
    player.lastAction = 'fold';
    const wasTurn = this.currentIndex >= 0 && this.players[this.currentIndex]?.id === player.id;
    const contenders = this.players.filter((p) => p.inHand);
    if (wasTurn || contenders.length <= 1) this.advance();
    else this.onUpdate();
  }

  purgeDisconnected() {
    const leaving = this.players.filter((p) => p.disconnected);
    if (!leaving.length) return;

    for (const p of leaving) this.say(`${p.name} left the table.`);

    // Keep the button pointing at the same player where possible.
    const dealer = this.players[this.dealerIndex];
    this.players = this.players.filter((p) => !p.disconnected);
    this.dealerIndex = dealer ? this.players.indexOf(dealer) : -1;

    if (!this.players.some((p) => p.id === this.hostId)) {
      this.hostId = this.players[0]?.id ?? null;
    }
    if (this.players.length < 2 && this.stage !== 'waiting') {
      this.stopHand('Not enough players — back to the lobby.');
    }
  }

  getPlayer(id) {
    return this.players.find((p) => p.id === id) ?? null;
  }

  get isEmpty() {
    return this.players.length === 0;
  }

  /* ------------------------------------------------------------- blinds --- */

  smallBlind() {
    return CONFIG.BASE_SMALL_BLIND * 2 ** this.blindLevel;
  }

  bigBlind() {
    return CONFIG.BASE_BIG_BLIND * 2 ** this.blindLevel;
  }

  // Called once per hand, after the button has moved. Raises the level after the
  // table-size-dependent number of hands has been dealt since the last raise.
  updateBlindLevel(fundedCount) {
    if (this.handsPerLevel === 0) {
      // Heads-up: a flat 10 hands per level. Otherwise it's a number of full
      // button rotations — two for 3–4 players, one for 5–10.
      this.handsPerLevel =
        fundedCount === 2 ? 10 : fundedCount * (fundedCount <= 4 ? 2 : 1);
    }
    if (this.handsThisLevel >= this.handsPerLevel) {
      this.blindLevel += 1;
      this.handsThisLevel = 0;
      this.say(`Blinds up: ${this.smallBlind()}/${this.bigBlind()}.`);
    }
    this.handsThisLevel += 1;
  }

  /* ------------------------------------------------------------- hands --- */

  startHand() {
    this.clearTimers();
    this.purgeDisconnected();

    const funded = this.players.filter((p) => p.chips > 0);
    if (funded.length < 2) {
      this.stage = 'waiting';
      this.say('Need at least 2 players with chips to deal.');
      this.onUpdate();
      return;
    }

    this.handNumber += 1;
    this.deck = shuffle(createDeck());
    this.community = [];
    this.currentBet = 0;
    this.results = [];
    this.log = [];
    this.say(`--- Hand #${this.handNumber} ---`);

    for (const p of this.players) {
      p.hole = [];
      p.bet = 0;
      p.totalBet = 0;
      p.allIn = false;
      p.acted = false;
      p.revealed = false;
      p.lastAction = '';
      p.handName = null;
      p.dealtIn = p.chips > 0;
      p.inHand = p.chips > 0;
    }

    const dealtIn = (p) => p.dealtIn;

    if (this.dealerIndex < 0) {
      // First hand of a game: draw for the button instead of always seat 0.
      const seats = this.players.map((p, i) => (p.dealtIn ? i : -1)).filter((i) => i >= 0);
      this.dealerIndex = seats[crypto.randomInt(0, seats.length)];
      this.say(`${this.players[this.dealerIndex].name} draws the dealer button.`);
    } else {
      this.dealerIndex = this.nextIndex(this.dealerIndex, dealtIn);
    }

    this.updateBlindLevel(funded.length);
    this.minRaise = this.bigBlind();

    const headsUp = this.players.filter(dealtIn).length === 2;
    const sbIndex = headsUp ? this.dealerIndex : this.nextIndex(this.dealerIndex, dealtIn);
    const bbIndex = this.nextIndex(sbIndex, dealtIn);

    // Record the blind roles so the client can hang the SB/BB markers on the
    // right seats; cleared at the end of the hand.
    this.smallBlindId = this.players[sbIndex].id;
    this.bigBlindId = this.players[bbIndex].id;

    this.postBlind(this.players[sbIndex], this.smallBlind(), 'small blind');
    this.postBlind(this.players[bbIndex], this.bigBlind(), 'big blind');
    this.currentBet = this.bigBlind();

    // Deal one card at a time, twice around: small blind first, button last.
    const dealOrder = [sbIndex];
    let seat = sbIndex;
    for (let i = 0; i < this.players.length; i++) {
      seat = this.nextIndex(seat, dealtIn);
      if (seat < 0 || seat === sbIndex) break;
      dealOrder.push(seat);
    }

    this.dealOrder = dealOrder.map((i) => this.players[i].id);
    for (let round = 0; round < 2; round++) {
      for (const index of dealOrder) this.players[index].hole.push(this.deck.pop());
    }

    this.stage = 'preflop';
    // Preflop action starts left of the big blind — except heads-up, where the
    // button posts the small blind and acts first.
    const firstToAct = headsUp ? sbIndex : this.nextIndex(bbIndex, dealtIn);
    this.beginTurn(firstToAct);
  }

  postBlind(player, amount, label) {
    const posted = this.commit(player, amount);
    player.lastAction = label;
    this.say(`${player.name} posts the ${label} (${posted}).`);
    // Blinds are forced, so they don't count as having acted — the big blind
    // still gets the option to check or raise if everyone just calls.
  }

  commit(player, amount) {
    const paid = Math.max(0, Math.min(amount, player.chips));
    player.chips -= paid;
    player.bet += paid;
    player.totalBet += paid;
    if (player.chips === 0) player.allIn = true;
    return paid;
  }

  /* ------------------------------------------------------------ actions --- */

  handleAction(playerId, type, amount = 0) {
    const player = this.getPlayer(playerId);
    if (!player) return { ok: false, error: 'You are not at this table.' };
    if (this.currentIndex < 0 || this.players[this.currentIndex]?.id !== playerId) {
      return { ok: false, error: 'It is not your turn.' };
    }
    return this.applyAction(player, type, amount);
  }

  applyAction(player, type, amount = 0, { silent = false } = {}) {
    const toCall = this.currentBet - player.bet;

    switch (type) {
      case 'fold':
        player.inHand = false;
        player.acted = true;
        player.lastAction = 'fold';
        if (!silent) this.say(`${player.name} folds.`);
        break;

      case 'check':
        if (toCall > 0) return { ok: false, error: `You cannot check — ${toCall} to call.` };
        player.acted = true;
        player.lastAction = 'check';
        this.say(`${player.name} checks.`);
        break;

      case 'call': {
        if (toCall <= 0) return { ok: false, error: 'Nothing to call — check instead.' };
        const paid = this.commit(player, toCall);
        player.acted = true;
        player.lastAction = player.allIn ? 'all in' : 'call';
        this.say(`${player.name} calls ${paid}${player.allIn ? ' and is all in' : ''}.`);
        break;
      }

      case 'raise': {
        const raiseTo = Math.floor(Number(amount) || 0);
        const maxTo = player.bet + player.chips;
        if (raiseTo <= this.currentBet) {
          return { ok: false, error: 'A raise must be larger than the current bet.' };
        }
        if (raiseTo > maxTo) return { ok: false, error: 'You do not have that many chips.' };

        const minTo = this.currentBet + this.minRaise;
        // Going all in for less than a full raise is always legal.
        if (raiseTo < minTo && raiseTo !== maxTo) {
          return { ok: false, error: `Minimum raise is to ${minTo}.` };
        }

        const increase = raiseTo - this.currentBet;
        this.commit(player, raiseTo - player.bet);
        // Each full raise doubles the minimum re-raise: a raise of 20 makes the
        // next minimum 40, a re-raise of 40 makes the next 80, and so on. A
        // short all-in (increase < minRaise) is legal but doesn't advance it.
        if (increase >= this.minRaise) this.minRaise = increase * 2;
        this.currentBet = raiseTo;

        const opened = toCall === 0;
        player.lastAction = player.allIn ? 'all in' : opened ? 'bet' : 'raise';
        this.say(
          `${player.name} ${opened ? 'bets' : 'raises to'} ${raiseTo}` +
            `${player.allIn ? ' and is all in' : ''}.`
        );

        // A raise reopens the action for everyone still able to act.
        for (const p of this.players) {
          if (p.inHand && !p.allIn && p !== player) p.acted = false;
        }
        player.acted = true;
        break;
      }

      default:
        return { ok: false, error: `Unknown action: ${type}` };
    }

    this.advance();
    return { ok: true };
  }

  /* -------------------------------------------------------------- flow --- */

  advance() {
    const contenders = this.players.filter((p) => p.inHand);
    if (contenders.length <= 1) {
      this.awardUncontested(contenders[0]);
      return;
    }

    if (this.bettingRoundComplete()) {
      this.nextStage();
    } else {
      this.beginTurn(this.nextIndex(this.currentIndex, (p) => p.inHand && !p.allIn));
    }
  }

  bettingRoundComplete() {
    const canAct = this.players.filter((p) => p.inHand && !p.allIn);
    if (canAct.length === 0) return true;
    // One player left to act, everyone else all in: they still owe a call.
    return canAct.every((p) => p.acted && p.bet === this.currentBet);
  }

  beginTurn(index) {
    const seat = this.players[index];
    if (!seat || !seat.inHand || seat.allIn) {
      const next = this.nextIndex(index - 1, (p) => p.inHand && !p.allIn);
      if (next < 0) {
        this.nextStage();
        return;
      }
      index = next;
    }
    this.currentIndex = index;
    this.startTurnTimer();
    this.onUpdate();
  }

  nextStage() {
    this.clearTurnTimer();

    // Sweep the round's bets into the pot conceptually; totalBet keeps the
    // per-player record that side-pot maths needs.
    for (const p of this.players) {
      p.bet = 0;
      p.acted = false;
      if (p.lastAction !== 'all in') p.lastAction = '';
    }
    this.currentBet = 0;
    this.minRaise = this.bigBlind();

    if (this.stage === 'river') {
      this.showdown();
      return;
    }

    if (this.stage === 'preflop') {
      this.burn();
      this.community.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
      this.stage = 'flop';
    } else if (this.stage === 'flop') {
      this.burn();
      this.community.push(this.deck.pop());
      this.stage = 'turn';
    } else if (this.stage === 'turn') {
      this.burn();
      this.community.push(this.deck.pop());
      this.stage = 'river';
    }

    this.say(`${this.stage.toUpperCase()}: ${this.community.join(' ')}`);

    // If nobody can act any more (everyone is all in), run the board out with a
    // pause between streets instead of teleporting to the showdown.
    const canAct = this.players.filter((p) => p.inHand && !p.allIn);
    if (canAct.length <= 1) {
      this.currentIndex = -1;
      this.deadline = null;
      if (!this.autoRunout) {
        this.nextStage();
        return;
      }
      this.onUpdate();
      this.runoutTimer = setTimeout(() => this.nextStage(), CONFIG.RUNOUT_DELAY_MS);
      return;
    }

    this.beginTurn(this.nextIndex(this.dealerIndex, (p) => p.inHand && !p.allIn));
  }

  burn() {
    this.deck.pop();
  }

  /* ---------------------------------------------------------- payouts --- */

  potTotal() {
    return this.players.reduce((sum, p) => sum + p.totalBet, 0);
  }

  // Splits the hand's contributions into a main pot plus any side pots.
  // Folded players' chips stay in the pot but they aren't eligible to win it.
  buildPots() {
    const levels = [...new Set(this.players.filter((p) => p.totalBet > 0).map((p) => p.totalBet))]
      .sort((a, b) => a - b);

    const pots = [];
    let previous = 0;
    for (const level of levels) {
      const slice = level - previous;
      const contributors = this.players.filter((p) => p.totalBet >= level);
      pots.push({
        amount: slice * contributors.length,
        eligible: contributors.filter((p) => p.inHand),
      });
      previous = level;
    }

    // Merge adjacent pots contested by the same people — cosmetic, but it
    // stops the summary listing "Side pot 1/2/3" for the same showdown.
    const merged = [];
    for (const pot of pots) {
      const last = merged[merged.length - 1];
      const sameField =
        last &&
        last.eligible.length === pot.eligible.length &&
        last.eligible.every((p) => pot.eligible.includes(p));
      if (sameField) last.amount += pot.amount;
      else merged.push(pot);
    }
    return merged;
  }

  showdown() {
    this.clearTimers();
    this.stage = 'showdown';
    this.currentIndex = -1;
    this.deadline = null;

    const contenders = this.players.filter((p) => p.inHand);
    for (const p of contenders) {
      p.evaluation = evaluateSeven([...p.hole, ...this.community]);
      p.handName = p.evaluation.name;
      p.revealed = true;
    }

    this.finalPot = this.potTotal();
    const pots = this.buildPots();
    const payouts = new Map();

    pots.forEach((pot, i) => {
      if (!pot.eligible.length) return;

      let best = null;
      let winners = [];
      for (const p of pot.eligible) {
        const cmp = best ? compareScores(p.evaluation.score, best) : 1;
        if (cmp > 0) {
          best = p.evaluation.score;
          winners = [p];
        } else if (cmp === 0) {
          winners.push(p);
        }
      }

      const share = Math.floor(pot.amount / winners.length);
      let remainder = pot.amount - share * winners.length;

      // Odd chips go to the first winner left of the button.
      const ordered = this.orderFromDealer(winners);
      for (const w of ordered) {
        let won = share;
        if (remainder > 0) {
          won += 1;
          remainder -= 1;
        }
        w.chips += won;
        payouts.set(w, (payouts.get(w) || 0) + won);
      }

      const label = pots.length > 1 ? (i === 0 ? 'Main pot' : `Side pot ${i}`) : 'Pot';
      this.say(
        `${label} (${pot.amount}) → ${winners.map((w) => w.name).join(', ')}` +
          ` with ${winners[0].evaluation.name}.`
      );
    });

    this.results = [...payouts.entries()].map(([player, amount]) => ({
      id: player.id,
      name: player.name,
      amount,
      hand: player.evaluation.name,
      cards: player.evaluation.cards,
    }));

    this.clearContributions();
    this.markBusted();
    this.onUpdate();
    this.scheduleNextHand(CONFIG.SHOWDOWN_PAUSE_MS);
  }

  awardUncontested(winner) {
    this.clearTimers();
    const amount = this.potTotal();
    this.finalPot = amount;
    if (winner) {
      winner.chips += amount;
      this.results = [{ id: winner.id, name: winner.name, amount, hand: 'everyone folded', cards: null }];
      this.say(`${winner.name} wins ${amount} — everyone folded.`);
    }
    this.stage = 'showdown';
    this.currentIndex = -1;
    this.deadline = null;
    this.clearContributions();
    this.markBusted();
    this.onUpdate();
    this.scheduleNextHand(CONFIG.FOLD_WIN_PAUSE_MS);
  }

  // Once the payouts land, anyone still sitting on zero chips is out for good.
  markBusted() {
    for (const p of this.players) {
      if (p.chips === 0 && !p.spectator) p.busted = true;
    }
  }

  // A busted player who clicks "Okay" stays connected but gives up their seat.
  makeSpectator(id) {
    const p = this.getPlayer(id);
    if (!p) return;
    p.spectator = true;
    p.busted = true;
    p.dealtIn = false;
    p.inHand = false;
    this.say(`${p.name} is now spectating.`);
    this.onUpdate();
  }

  // Once a pot is paid out the contributions must be zeroed, otherwise
  // potTotal() keeps reporting chips that are already back in the stacks.
  clearContributions() {
    for (const p of this.players) {
      p.bet = 0;
      p.totalBet = 0;
    }
  }

  scheduleNextHand(delay) {
    this.nextHandTimer = setTimeout(() => {
      const busted = this.players.filter((p) => p.chips === 0 && !p.disconnected);
      for (const b of busted) this.say(`${b.name} is out of chips.`);

      this.purgeDisconnected();
      if (this.players.filter((p) => p.chips > 0).length < 2) {
        this.stopHand('Game over — only one player has chips left.');
        return;
      }
      this.startHand();
    }, delay);
  }

  stopHand(message) {
    this.clearTimers();
    this.stage = 'waiting';
    this.currentIndex = -1;
    this.deadline = null;
    for (const p of this.players) {
      p.hole = [];
      p.dealtIn = false;
      p.inHand = false;
      p.bet = 0;
      p.totalBet = 0;
      p.lastAction = '';
    }
    this.community = [];
    this.smallBlindId = null;
    this.bigBlindId = null;
    if (message) this.say(message);
    this.onUpdate();
  }

  resetChips() {
    for (const p of this.players) {
      p.chips = CONFIG.START_CHIPS;
      p.spectator = false;
      p.busted = false;
    }
    this.muted.clear();
    this.voteKickEnabled = false;
    this.votes.clear();
    this.handNumber = 0;
    // A fresh game starts at the base blinds again.
    this.blindLevel = 0;
    this.handsThisLevel = 0;
    this.handsPerLevel = 0;
    this.dealerIndex = -1;
    this.say(`Chips reset to ${CONFIG.START_CHIPS} · blinds back to ${this.smallBlind()}/${this.bigBlind()}.`);
  }

  /* -------------------------------------------------------- moderation --- */

  seatedCount() {
    return this.players.filter((p) => !p.spectator && !p.disconnected).length;
  }

  // A regular player needs every seated player except the target and one more
  // to vote them off: 3 of 5, 4 of 6, 5 of 7. (2–4 players have no vote-kick
  // at all — the host panel simply doesn't offer it. Kicking the host needs
  // one vote more, computed in voteKick as seated - 1.)
  voteKickThreshold(total) {
    return total - 2;
  }

  setVoteKick(enabled) {
    this.voteKickEnabled = Boolean(enabled);
    this.votes.clear();
    this.onUpdate();
  }

  // Records one vote and kicks the target once enough players have voted.
  // Returns { ok, kickedId, error } — the caller emits 'kicked' to kickedId.
  voteKick(voterId, targetId) {
    if (!this.voteKickEnabled) return { ok: false, error: 'Vote kick is off.' };
    if (this.seatedCount() < 5) return { ok: false, error: 'Vote kick needs at least 5 players.' };

    const voter = this.getPlayer(voterId);
    const target = this.getPlayer(targetId);
    if (!voter || !target) return { ok: false, error: 'Player not found.' };
    if (target.spectator || target.disconnected) {
      return { ok: false, error: 'That player is not at the table.' };
    }
    if (targetId === voterId) return { ok: false, error: 'You cannot vote to kick yourself.' };

    let voters = this.votes.get(targetId);
    if (!voters) {
      voters = new Set();
      this.votes.set(targetId, voters);
    }
    if (voters.has(voterId)) return { ok: false, error: 'You already voted for that player.' };
    voters.add(voterId);

    const seated = this.seatedCount();
    // Kicking the host takes every other player's vote; anyone else needs a
    // simple majority (4 of 6, 3 of 5).
    const threshold = targetId === this.hostId ? seated - 1 : this.voteKickThreshold(seated);

    if (voters.size >= threshold) {
      this.votes.clear();
      this.kickPlayer(target.id);
      return { ok: true, kickedId: target.id };
    }

    this.onUpdate();
    return { ok: true, kickedId: null };
  }

  // Removes a player from the room entirely, folding them out of a live hand
  // first so the seat can be spliced without corrupting the turn order.
  kickPlayer(id) {
    const player = this.getPlayer(id);
    if (!player) return;

    const midHand = this.stage !== 'waiting' && this.stage !== 'showdown';
    const wasTurn = this.currentIndex >= 0 && this.players[this.currentIndex]?.id === id;

    // Work out who should hold the action once the seat is gone: if it was the
    // kicked player's turn it moves clockwise to the next live player, otherwise
    // the current actor keeps the turn.
    let nextActorId = null;
    if (midHand) {
      if (wasTurn) {
        const next = this.nextIndex(this.currentIndex, (p) => p.inHand && !p.allIn);
        nextActorId = next >= 0 ? this.players[next].id : null;
      } else if (this.currentIndex >= 0) {
        nextActorId = this.players[this.currentIndex].id;
      }
    }

    player.inHand = false;
    player.acted = true;
    player.lastAction = 'fold';
    player.disconnected = true;

    this.say(`${player.name} has been vote kicked.`, { red: true });

    const dealer = this.players[this.dealerIndex];
    this.players = this.players.filter((p) => p.id !== id);
    this.dealerIndex = dealer ? this.players.indexOf(dealer) : -1;

    // If the host was just kicked, hand it to a random remaining player.
    if (this.hostId === id) {
      this.hostId = this.players.length
        ? this.players[crypto.randomInt(0, this.players.length)].id
        : null;
      const newHost = this.getPlayer(this.hostId);
      if (newHost) this.say(`${newHost.name} is now the host.`);
    }

    if (midHand) {
      // The hand keeps going no matter how the chips are spread — all-in players
      // (chips 0) are still contesting, so "fewer than 2 players with chips" must
      // not be allowed to abort the hand here. The next-hand check happens later,
      // in scheduleNextHand, once this hand has actually paid out.
      const contenders = this.players.filter((p) => p.inHand);
      if (contenders.length <= 1) {
        this.awardUncontested(contenders[0]);
        return;
      }
      const canAct = contenders.filter((p) => !p.allIn);
      if (canAct.length === 0) {
        this.nextStage(); // everyone left is all in — run the board out
        return;
      }
      const idx = this.players.findIndex((p) => p.id === nextActorId);
      this.beginTurn(idx >= 0 ? idx : 0);
      return;
    }

    this.onUpdate();
  }

  setMuted(name, muted) {
    const target = this.players.find(
      (p) => p.name.toLowerCase() === String(name ?? '').trim().toLowerCase()
    );
    if (!target) return { ok: false, error: 'Player not found.' };
    if (muted) this.muted.add(target.id);
    else this.muted.delete(target.id);
    return { ok: true, name: target.name };
  }

  /* ------------------------------------------------------------ timers --- */

  startTurnTimer() {
    this.clearTurnTimer();
    const token = this.turnToken;
    this.deadline = Date.now() + CONFIG.TURN_SECONDS * 1000;
    this.turnTimer = setTimeout(() => {
      if (token !== this.turnToken) return; // a real action beat the clock
      const player = this.players[this.currentIndex];
      if (!player) return;
      const canCheck = player.bet === this.currentBet;
      this.say(`${player.name} timed out.`);
      this.applyAction(player, canCheck ? 'check' : 'fold', 0, { silent: true });
      this.onUpdate();
    }, CONFIG.TURN_SECONDS * 1000);
  }

  clearTurnTimer() {
    this.turnToken += 1;
    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.deadline = null;
  }

  clearTimers() {
    this.clearTurnTimer();
    if (this.nextHandTimer) clearTimeout(this.nextHandTimer);
    if (this.runoutTimer) clearTimeout(this.runoutTimer);
    this.nextHandTimer = null;
    this.runoutTimer = null;
  }

  /* ------------------------------------------------------------ helpers --- */

  // Next seat after `from` (wrapping) that satisfies `predicate`, or -1.
  nextIndex(from, predicate) {
    const n = this.players.length;
    if (n === 0) return -1;
    const start = from < 0 ? n - 1 : from;
    for (let i = 1; i <= n; i++) {
      const index = (start + i) % n;
      if (predicate(this.players[index])) return index;
    }
    return -1;
  }

  orderFromDealer(subset) {
    const n = this.players.length;
    const ordered = [];
    for (let i = 1; i <= n; i++) {
      const p = this.players[(this.dealerIndex + i) % n];
      if (subset.includes(p)) ordered.push(p);
    }
    return ordered;
  }

  say(message, { red = false } = {}) {
    this.log.push({ text: message, red });
    if (this.log.length > 200) this.log.shift();
  }

  /* ------------------------------------------------------------- state --- */

  // Each player gets their own view. Hole cards belonging to other players are
  // replaced with face-down placeholders before the payload ever leaves here —
  // this is the whole reason the game is server-authoritative.
  getStateFor(viewerId) {
    const viewer = this.getPlayer(viewerId);
    const showdown = this.stage === 'showdown';

    const players = this.players.map((p, index) => {
      const visible = p.id === viewerId || (showdown && p.revealed);
      return {
        id: p.id,
        seat: index,
        name: p.name,
        chips: p.chips,
        bet: p.bet,
        folded: p.folded,
        allIn: p.allIn,
        dealtIn: p.dealtIn,
        disconnected: p.disconnected,
        spectator: p.spectator,
        busted: p.busted,
        lastAction: p.lastAction,
        handName: showdown ? p.handName : null,
        bestCards: showdown && p.evaluation ? p.evaluation.cards : null,
        hole: visible ? p.hole : p.hole.map(() => 'back'),
      };
    });

    let you = null;
    if (viewer) {
      const toCall = Math.max(0, Math.min(this.currentBet - viewer.bet, viewer.chips));
      const maxRaiseTo = viewer.bet + viewer.chips;
      you = {
        id: viewer.id,
        chips: viewer.chips,
        bet: viewer.bet,
        spectator: viewer.spectator,
        busted: viewer.busted,
        isHost: viewer.id === this.hostId,
        muted: this.muted.has(viewer.id),
        votedFor: [...this.votes.entries()]
          .filter(([, voters]) => voters.has(viewer.id))
          .map(([targetId]) => targetId),
        isTurn: this.currentIndex >= 0 && this.players[this.currentIndex]?.id === viewer.id,
        toCall,
        canCheck: this.currentBet - viewer.bet <= 0,
        canRaise: maxRaiseTo > this.currentBet,
        minRaiseTo: Math.min(this.currentBet + this.minRaise, maxRaiseTo),
        maxRaiseTo,
      };
    }

    return {
      code: this.code,
      stage: this.stage,
      handNumber: this.handNumber,
      community: this.community,
      // At showdown the chips are already back in the stacks, so show what the
      // pot was worth rather than a live sum of zero.
      pot: this.stage === 'showdown' ? this.finalPot : this.potTotal(),
      currentBet: this.currentBet,
      bigBlind: this.bigBlind(),
      smallBlind: this.smallBlind(),
      blindLevel: this.blindLevel,
      maxPlayers: CONFIG.MAX_PLAYERS,
      // How many more hands before the blinds escalate at this table size.
      handsUntilRaise: this.handsPerLevel > 0
        ? Math.max(0, this.handsPerLevel - this.handsThisLevel)
        : null,
      dealerId: this.players[this.dealerIndex]?.id ?? null,
      smallBlindId: this.smallBlindId,
      bigBlindId: this.bigBlindId,
      dealOrder: this.dealOrder,
      turnId: this.currentIndex >= 0 ? this.players[this.currentIndex]?.id ?? null : null,
      deadline: this.deadline,
      hostId: this.hostId,
      results: this.results,
      log: this.log.slice(-40),
      players,
      you,
      voteKickEnabled: this.voteKickEnabled,
      seated: this.seatedCount(),
      votes: Object.fromEntries([...this.votes].map(([targetId, voters]) => [targetId, voters.size])),
    };
  }
}

module.exports = { Room, Player, CONFIG };
