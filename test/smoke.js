// Run with: node test/smoke.js
// Exercises the evaluator against known hands, then plays thousands of random
// hands checking that chips are never created or destroyed.

const assert = require('assert');
const { evaluateSeven, compareScores } = require('../src/handEvaluator');
const { Room, CONFIG } = require('../src/game');

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ok   ${label}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${label}\n       ${err.message}`);
  }
}

/* -------------------------------------------------------------- evaluator -- */

console.log('\nHand evaluator');

const named = (cards) => evaluateSeven(cards).name;

check('royal flush', () =>
  assert.strictEqual(named(['As', 'Ks', 'Qs', 'Js', 'Ts', '2h', '7d']), 'Royal Flush'));

check('straight flush', () =>
  assert.strictEqual(named(['9s', '8s', '7s', '6s', '5s', 'Ah', 'Kd']), 'Straight Flush, Nine-high'));

check('the wheel counts as a straight', () =>
  assert.strictEqual(named(['Ah', '2d', '3c', '4s', '5h', 'Kd', '9c']), 'Straight, Five-high'));

check('wheel does not beat a six-high straight', () => {
  const wheel = evaluateSeven(['Ah', '2d', '3c', '4s', '5h', 'Kd', '9c']).score;
  const six = evaluateSeven(['2d', '3c', '4s', '5h', '6c', 'Kd', '9s']).score;
  assert.ok(compareScores(six, wheel) > 0);
});

check('four of a kind', () =>
  assert.strictEqual(named(['7h', '7d', '7c', '7s', '2h', '9d', 'Kc']), 'Four of a Kind, Sevens'));

check('full house picks the best trips', () =>
  assert.strictEqual(named(['Kh', 'Kd', 'Kc', '9s', '9h', '2d', '2c']), 'Full House, Kings full of Nines'));

check('flush over straight', () =>
  assert.strictEqual(named(['2h', '5h', '9h', 'Jh', 'Kh', '3s', '4d']), 'Flush, King-high'));

check('two pair', () =>
  assert.strictEqual(named(['Ah', 'Ad', '8c', '8s', '4h', '2d', '9c']), 'Two Pair, Aces and Eights'));

check('kicker decides identical pairs', () => {
  const board = ['Ah', 'Ad', '7c', '4s', '2h'];
  const better = evaluateSeven([...board, 'Kd', '3c']).score;
  const worse = evaluateSeven([...board, 'Qd', '3c']).score;
  assert.ok(compareScores(better, worse) > 0);
});

check('identical hands tie', () => {
  const board = ['Ah', 'Kd', 'Qc', 'Js', 'Th'];
  const a = evaluateSeven([...board, '2d', '3c']).score;
  const b = evaluateSeven([...board, '5d', '6c']).score;
  assert.strictEqual(compareScores(a, b), 0);
});

check('winning five cards are the exact best hand (Q,K / Q 7 8 A 3)', () => {
  // The user's worked example: hole Q+K, board Q 7 8 A 3 wins as a pair of
  // queens. The five cards to highlight are the pair plus the three best
  // kickers (K, A, 8) — the 7 and 3 must be dropped.
  const eval = evaluateSeven(['Qh', 'Ks', 'Qs', '7d', '8c', 'Ad', '3h']);
  assert.strictEqual(eval.name, 'Pair of Queens');
  assert.deepStrictEqual(
    eval.cards.map((c) => c[0]).sort(),
    ['8', 'A', 'K', 'Q', 'Q'],
    `wrong five cards: ${eval.cards.join(' ')}`
  );
});

/* ------------------------------------------------------------ game engine -- */

console.log('\nGame engine (random play)');

function playRandomGame(playerCount, handLimit) {
  const room = new Room('TEST');
  room.autoRunout = false;
  for (let i = 0; i < playerCount; i++) room.addPlayer(`p${i}`, `P${i}`);

  const bank = playerCount * CONFIG.START_CHIPS;
  let hands = 0;
  let guard = 0;

  room.startHand();

  while (hands < handLimit && guard < 200000) {
    guard++;

    if (room.stage === 'showdown' || room.stage === 'waiting') {
      // The server normally does this on a timer; do it inline for the test.
      room.clearTimers();
      const total = room.players.reduce((s, p) => s + p.chips, 0) + room.potTotal();
      assert.strictEqual(total, bank, `chips leaked after hand ${hands} (${total} vs ${bank})`);
      hands++;
      if (room.players.filter((p) => p.chips > 0).length < 2) break;
      room.startHand();
      continue;
    }

    const seat = room.players[room.currentIndex];
    assert.ok(seat, 'a hand is in progress but nobody has the action');
    assert.ok(seat.inHand && !seat.allIn, `${seat.name} has the action but cannot act`);

    const view = room.getStateFor(seat.id).you;
    const roll = Math.random();
    let action;
    let amount = 0;

    if (roll < 0.12) {
      action = 'fold';
    } else if (roll < 0.8) {
      action = view.canCheck ? 'check' : 'call';
    } else if (view.canRaise) {
      action = 'raise';
      const span = view.maxRaiseTo - view.minRaiseTo;
      amount = view.minRaiseTo + Math.floor(Math.random() * (span + 1));
    } else {
      action = view.canCheck ? 'check' : 'call';
    }

    const result = room.handleAction(seat.id, action, amount);
    assert.ok(result.ok, `rejected a legal ${action}: ${result.error}`);

    // Nobody can ever go negative.
    for (const p of room.players) {
      assert.ok(p.chips >= 0, `${p.name} has negative chips`);
    }
  }

  room.clearTimers();
  assert.ok(guard < 200000, 'game did not terminate — likely a stuck betting round');
  const total = room.players.reduce((s, p) => s + p.chips, 0) + room.potTotal();
  assert.strictEqual(total, bank, 'final chip count does not balance');
  return hands;
}

for (const count of [2, 3, 4, 5, 6]) {
  check(`${count} players · 300 hands · chips balance`, () => {
    const played = playRandomGame(count, 300);
    assert.ok(played > 0, 'no hands completed');
  });
}

/* ---------------------------------------------------------------- blinds -- */

console.log('\nBlind progression');

// Deals hands without playing them out, just to advance the button.
function dealOnly(room, hands) {
  const levels = [];
  for (let i = 0; i < hands; i++) {
    room.startHand();
    levels.push({
      hand: i + 1,
      dealer: room.players[room.dealerIndex].name,
      sb: room.smallBlind(),
      bb: room.bigBlind(),
    });
    room.clearTimers();
    // Reset the pot so stacks survive long enough to keep dealing.
    for (const p of room.players) {
      p.chips = CONFIG.START_CHIPS;
      p.bet = 0;
      p.totalBet = 0;
    }
  }
  return levels;
}

function freshRoom(n) {
  const room = new Room('BLND');
  room.autoRunout = false;
  for (let i = 0; i < n; i++) room.addPlayer(`p${i}`, `P${i}`);
  return room;
}

check('everyone starts with 2000 chips', () => {
  const room = freshRoom(4);
  assert.strictEqual(CONFIG.START_CHIPS, 2000);
  assert.ok(room.players.every((p) => p.chips === 2000));
  room.clearTimers();
});

check('table is capped at 10 players', () => {
  const room = freshRoom(10);
  const overflow = room.addPlayer('p10', 'P10');
  assert.strictEqual(overflow.ok, false, 'an 11th player was allowed to sit');
  assert.match(overflow.error, /10 players max/);
  room.clearTimers();
});

check('4 players: blinds double after 2 full rotations (8 hands)', () => {
  const room = freshRoom(4);
  const levels = dealOnly(room, 17);
  const seen = levels.map((l) => `${l.sb}/${l.bb}`);
  // Hands 1-8 are two laps at 10/20; the raise lands on hand 9.
  assert.deepStrictEqual(
    seen.slice(0, 8),
    Array(8).fill('10/20'),
    seen.join(' ')
  );
  assert.deepStrictEqual(
    seen.slice(8, 16),
    Array(8).fill('20/40'),
    seen.join(' ')
  );
  assert.strictEqual(seen[16], '40/80', seen.join(' '));
  room.clearTimers();
});

check('3 players: blinds double after 2 full rotations (6 hands)', () => {
  const room = freshRoom(3);
  const levels = dealOnly(room, 13);
  assert.deepStrictEqual(
    levels.map((l) => l.bb),
    [20, 20, 20, 20, 20, 20, 40, 40, 40, 40, 40, 40, 80],
    levels.map((l) => `${l.hand}:${l.dealer}:${l.bb}`).join(' ')
  );
  room.clearTimers();
});

check('heads-up: blinds double every 10 hands', () => {
  const room = freshRoom(2);
  const levels = dealOnly(room, 21);
  assert.deepStrictEqual(
    levels.map((l) => l.bb),
    [...Array(10).fill(20), ...Array(10).fill(40), 80],
    levels.map((l) => `${l.hand}:${l.bb}`).join(' ')
  );
  room.clearTimers();
});

check('5 players: blinds double after a single rotation (5 hands)', () => {
  const room = freshRoom(5);
  const levels = dealOnly(room, 11);
  assert.deepStrictEqual(
    levels.map((l) => l.bb),
    [20, 20, 20, 20, 20, 40, 40, 40, 40, 40, 80],
    levels.map((l) => `${l.hand}:${l.bb}`).join(' ')
  );
  room.clearTimers();
});

check('progression follows 10/20 -> 20/40 -> 40/80 -> 80/160 -> 160/320', () => {
  const room = freshRoom(2);
  const bbs = [];
  for (let level = 0; level < 5; level++) {
    room.blindLevel = level;
    bbs.push(`${room.smallBlind()}/${room.bigBlind()}`);
  }
  assert.deepStrictEqual(bbs, ['10/20', '20/40', '40/80', '80/160', '160/320']);
  room.clearTimers();
});

check('blinds keep doubling past the listed levels', () => {
  const room = freshRoom(2);
  room.blindLevel = 6;
  assert.strictEqual(room.smallBlind(), 640);
  assert.strictEqual(room.bigBlind(), 1280);
  room.clearTimers();
});

check('raising the level also raises the minimum raise', () => {
  const room = freshRoom(3);
  dealOnly(room, 7); // hand 7 is the first at 20/40 (3 players: 6 hands per level)
  assert.strictEqual(room.bigBlind(), 40);
  assert.strictEqual(room.minRaise, 40, `minRaise was ${room.minRaise}`);
  room.clearTimers();
});

check('the blind roles are exposed so the client can mark SB and BB', () => {
  const room = freshRoom(4);
  room.startHand();
  const d = room.dealerIndex;
  const sb = room.players[(d + 1) % 4];
  const bb = room.players[(d + 2) % 4];
  const view = room.getStateFor(room.players[0].id);
  assert.strictEqual(view.dealerId, room.players[d].id, 'dealer id should be exposed');
  assert.strictEqual(view.smallBlindId, sb.id, 'small blind id should be exposed');
  assert.strictEqual(view.bigBlindId, bb.id, 'big blind id should be exposed');
  room.clearTimers();
});

check('the first button is drawn at random, not always seat 0', () => {
  // Deal many fresh games; the first dealer must spread across every seat.
  const counts = new Map();
  const trials = 300;
  for (let t = 0; t < trials; t++) {
    const room = freshRoom(5);
    room.startHand();
    const d = room.dealerIndex;
    counts.set(d, (counts.get(d) || 0) + 1);
    room.clearTimers();
  }
  assert.strictEqual(counts.size, 5, `only ${counts.size} distinct seats got the button`);
  for (const n of counts.values()) {
    assert.ok(n > 15, `seat was too rarely chosen (${n}/${trials})`);
  }
});

check('deal order starts at the small blind and ends on the button', () => {
  const room = freshRoom(5);
  room.startHand();
  const d = room.dealerIndex;
  const sb = (d + 1) % 5;
  const bb = (d + 2) % 5;

  assert.strictEqual(room.dealOrder[0], room.players[sb].id, 'first card should go to the small blind');
  assert.strictEqual(room.dealOrder[room.dealOrder.length - 1], room.players[d].id,
    'last card should go to the dealer');
  // Every dealt-in player appears exactly once in the order.
  assert.strictEqual(room.dealOrder.length, 5);
  assert.strictEqual(new Set(room.dealOrder).size, 5);
  room.clearTimers();
});

check('heads-up deal order: small blind (button) first, big blind last', () => {
  const room = freshRoom(2);
  room.startHand();
  const d = room.dealerIndex;
  const bb = (d + 1) % 2;
  // Heads-up the button posts the small blind and acts first, so cards start
  // on the button and the big blind receives last.
  assert.strictEqual(room.dealOrder[0], room.players[d].id,
    'heads-up, the button (small blind) is dealt first');
  assert.strictEqual(room.dealOrder[1], room.players[bb].id,
    'big blind gets the last card heads-up');
  room.clearTimers();
});

check('the button advances exactly one seat per hand', () => {
  const room = freshRoom(5);
  const seats = dealOnly(room, 11).map((l) => room.players.findIndex((p) => p.name === l.dealer));
  for (let i = 1; i < seats.length; i++) {
    const step = (seats[i] - seats[i - 1] + 5) % 5;
    assert.strictEqual(step, 1, `button jumped ${step} seats on hand ${i + 1}`);
  }
  room.clearTimers();
});

check('blinds follow the button (SB then BB, clockwise)', () => {
  const room = freshRoom(4);
  room.startHand();
  const d = room.dealerIndex;
  const sb = room.players[(d + 1) % 4];
  const bb = room.players[(d + 2) % 4];
  assert.strictEqual(sb.bet, 10, `small blind posted ${sb.bet}`);
  assert.strictEqual(bb.bet, 20, `big blind posted ${bb.bet}`);
  // First to act pre-flop is the seat after the big blind.
  assert.strictEqual(room.currentIndex, (d + 3) % 4, 'wrong player is first to act');
  room.clearTimers();
});

check('heads-up: the button posts the small blind and acts first', () => {
  const room = freshRoom(2);
  room.startHand();
  const d = room.dealerIndex;
  assert.strictEqual(room.players[d].bet, 10, 'button should post the small blind heads-up');
  assert.strictEqual(room.currentIndex, d, 'button should act first pre-flop heads-up');
  room.clearTimers();
});

check('resetting chips returns the blinds to 10/20', () => {
  const room = freshRoom(3);
  dealOnly(room, 8);
  assert.ok(room.blindLevel > 0, 'blinds should have risen first');
  room.stopHand();
  room.resetChips();
  assert.strictEqual(room.blindLevel, 0);
  assert.strictEqual(room.bigBlind(), 20);
  assert.ok(room.players.every((p) => p.chips === 2000));
  room.clearTimers();
});

/* ------------------------------------------------------------ side pots -- */

console.log('\nPots and hand flow');

check('side pots split correctly with uneven all-ins', () => {
  const room = new Room('SIDE');
  room.autoRunout = false;
  room.addPlayer('a', 'Short');
  room.addPlayer('b', 'Mid');
  room.addPlayer('c', 'Big');
  room.players[0].chips = 100;
  room.players[1].chips = 300;
  room.players[2].chips = 1000;
  const bank = room.players.reduce((s, p) => s + p.chips, 0);

  // Pin the dealer to seat 0 so the all-in scenario is deterministic; a random
  // draw can put the short stack in a blind and change the outcome.
  room.dealerIndex = 0;
  room.startHand();
  let guard = 0;
  while (room.stage !== 'showdown' && room.stage !== 'waiting' && guard++ < 200) {
    const seat = room.players[room.currentIndex];
    const view = room.getStateFor(seat.id).you;
    // Everyone jams, but legally: raise for all of it when possible, otherwise
    // call. A short stack that's been re-raised over can only call all in for
    // less than the current bet — a raise there is invalid and would loop.
    const action = view.canRaise ? 'raise' : 'call';
    const amount = view.canRaise ? view.maxRaiseTo : view.toCall;
    const result = room.handleAction(seat.id, action, amount);
    assert.ok(result.ok, `rejected a legal ${action} to ${amount}: ${result.error}`);
  }
  room.clearTimers();

  const total = room.players.reduce((s, p) => s + p.chips, 0);
  assert.strictEqual(total, bank, `expected ${bank} chips in play, found ${total}`);
  assert.ok(room.players[0].chips <= 300, 'short stack won more than it could contest');
});

check('folding to one player ends the hand immediately', () => {
  const room = new Room('FOLD');
  room.addPlayer('a', 'A');
  room.addPlayer('b', 'B');
  room.addPlayer('c', 'C');
  room.startHand();

  room.handleAction(room.players[room.currentIndex].id, 'fold');
  room.handleAction(room.players[room.currentIndex].id, 'fold');
  room.clearTimers();

  assert.strictEqual(room.stage, 'showdown');
  assert.strictEqual(room.results.length, 1);
  assert.strictEqual(room.results[0].amount, 30, 'winner should collect both blinds');
});

check('each re-raise doubles the minimum raise (20 → 40 → 80)', () => {
  const room = freshRoom(3);
  room.startHand();

  const first = room.players[room.currentIndex].id;
  const r1 = room.handleAction(first, 'raise', 40);
  assert.ok(r1.ok, `first raise rejected: ${r1.error}`);
  assert.strictEqual(room.minRaise, 40, `minRaise should double to 40, got ${room.minRaise}`);

  // A re-raise below the doubled minimum is refused.
  const second = room.players[room.currentIndex].id;
  const rShort = room.handleAction(second, 'raise', 60);
  assert.strictEqual(rShort.ok, false, 'a raise below the doubled minimum was accepted');

  const r2 = room.handleAction(second, 'raise', 80);
  assert.ok(r2.ok, `re-raise to 80 rejected: ${r2.error}`);
  assert.strictEqual(room.minRaise, 80, `minRaise should double to 80, got ${room.minRaise}`);
  room.clearTimers();
});

check('post-flop betting starts at the big blind and re-raises double (20/40)', () => {
  const room = freshRoom(3);
  room.blindLevel = 1; // 20/40 blinds
  room.startHand();

  // Check the hand down to the flop (everyone checks/calls).
  let guard = 0;
  while (room.stage !== 'flop' && room.stage !== 'showdown' && guard++ < 40) {
    const seat = room.players[room.currentIndex];
    const view = room.getStateFor(seat.id).you;
    const result = room.handleAction(seat.id, view.canCheck ? 'check' : 'call');
    assert.ok(result.ok, `rejected a legal action: ${result.error}`);
  }
  assert.strictEqual(room.stage, 'flop', 'hand did not reach the flop');

  // The opening bet must be at least the big blind (40).
  const opener = room.players[room.currentIndex].id;
  assert.strictEqual(room.handleAction(opener, 'raise', 20).ok, false,
    'opening bet below the big blind was accepted');
  assert.ok(room.handleAction(opener, 'raise', 40).ok, 'opening bet of 40 rejected');

  // The next raise doubles the 40 increment to an 80 minimum (raise to 120).
  const second = room.players[room.currentIndex].id;
  assert.strictEqual(room.handleAction(second, 'raise', 100).ok, false,
    'a re-raise below 120 was accepted');
  assert.ok(room.handleAction(second, 'raise', 120).ok, 're-raise to 120 rejected');

  // And the next minimum is a 160 increment (raise to 280).
  const third = room.players[room.currentIndex].id;
  assert.ok(room.handleAction(third, 'raise', 280).ok, 're-raise to 280 rejected');
  room.clearTimers();
});

check('big blind gets the option to raise after a call', () => {
  const room = new Room('OPT');
  room.addPlayer('a', 'A');
  room.addPlayer('b', 'B');
  room.addPlayer('c', 'C');
  room.startHand();

  const bbId = room.players[room.nextIndex(room.nextIndex(room.dealerIndex, (p) => p.dealtIn), (p) => p.dealtIn)].id;
  room.handleAction(room.players[room.currentIndex].id, 'call'); // button calls
  room.handleAction(room.players[room.currentIndex].id, 'call'); // sb completes

  assert.strictEqual(room.stage, 'preflop', 'should still be pre-flop');
  assert.strictEqual(room.players[room.currentIndex].id, bbId, 'big blind should have the option');
  room.clearTimers();
});

check('showdown results carry the winner id and the five winning cards', () => {
  const room = freshRoom(2);
  room.startHand();

  // Check the hand all the way down to a showdown.
  let guard = 0;
  while (room.stage !== 'showdown' && room.stage !== 'waiting' && guard++ < 200) {
    const seat = room.players[room.currentIndex];
    const view = room.getStateFor(seat.id).you;
    const action = view.canCheck ? 'check' : 'call';
    const result = room.handleAction(seat.id, action);
    assert.ok(result.ok, `rejected a legal ${action}: ${result.error}`);
  }
  room.clearTimers();

  assert.strictEqual(room.stage, 'showdown', 'hand did not reach showdown');
  assert.ok(room.results.length >= 1, 'no winner recorded');
  for (const r of room.results) {
    assert.ok(r.id, 'result should carry the winner id');
    assert.ok(Array.isArray(r.cards) && r.cards.length === 5, 'result should carry five winning cards');
  }
});

check("hole cards are hidden from other players", () => {
  const room = new Room('SEC');
  room.addPlayer('a', 'A');
  room.addPlayer('b', 'B');
  room.startHand();

  const view = room.getStateFor('a');
  const them = view.players.find((p) => p.id === 'b');
  const you = view.players.find((p) => p.id === 'a');
  assert.deepStrictEqual(them.hole, ['back', 'back'], 'opponent cards leaked to the client');
  assert.strictEqual(you.hole.length, 2);
  assert.notStrictEqual(you.hole[0], 'back', 'you should see your own cards');
  room.clearTimers();
});

console.log(
  failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`
);
process.exit(failures === 0 ? 0 : 1);
