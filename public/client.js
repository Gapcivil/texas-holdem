/* global io */

const socket = io();

const $ = (id) => document.getElementById(id);

let myId = null;
let state = null;
let timerHandle = null;
let revealedCount = 0; // how many community cards have been flipped face-up
const handActionById = new Map(); // playerId -> most recent raise/call/check this hand
const foldShownAt = new Map(); // playerId -> ms timestamp of their fold
let handActionNumber = 0; // hand number the two maps above were last reset for
const ACTION_FADE_MS = 1800;
const ACTION_LEAVE_MS = 320;

// Showdown reveal → highlight sequence, plus the pot-transfer animation. The
// server emits once at showdown and then waits for the next hand, so the client
// drives the timing itself: hold all hole cards face-up for a beat, then light
// up the winner(s) while the pot counts down and chips fly into their box.
let showdownHand = 0;
let showdownPhase = 'reveal'; // 'reveal' -> 'spotlight'
let spotlightIndex = 0;
let spotlightInterval = null;
let showdownTimeouts = [];
let potTransferActive = false;
let potShownValue = 0;
let potSettled = false;
let potTransferInterval = null;

const SHOWDOWN_REVEAL_MS = 2000;
const SPOTLIGHT_MS = 1700;

const SUIT_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_LABEL = { T: '10' };

/* ------------------------------------------------------------------ lobby -- */

// Support both /t/CODE invite links and ?room=CODE
const pathCode = location.pathname.match(/^\/t\/([A-Za-z0-9]{4})$/)?.[1];
const queryCode = new URLSearchParams(location.search).get('room');
const inviteCode = (pathCode || queryCode || '').toUpperCase();

if (inviteCode) $('codeInput').value = inviteCode;
$('nameInput').value = localStorage.getItem('holdem:name') || '';
$('nameInput').focus();

function currentName() {
  const name = $('nameInput').value.trim();
  localStorage.setItem('holdem:name', name);
  return name;
}

function showError(message) {
  $('lobbyError').textContent = message || '';
}

$('createBtn').onclick = () => {
  showError('');
  socket.emit('createRoom', { name: currentName() }, onSeated);
};

$('joinBtn').onclick = () => {
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length !== 4) return showError('Room codes are 4 characters.');
  showError('');
  socket.emit('joinRoom', { code, name: currentName() }, onSeated);
};

$('codeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('joinBtn').click();
});
$('nameInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if ($('codeInput').value.trim().length === 4) $('joinBtn').click();
  else $('createBtn').click();
});

function onSeated(response) {
  if (!response?.ok) return showError(response?.error || 'Could not join that table.');
  myId = response.playerId;
  $('lobby').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('roomCode').textContent = response.code;
  history.replaceState({}, '', `/t/${response.code}`);
}

/* ------------------------------------------------------------- table chrome -- */

$('copyBtn').onclick = async () => {
  const link = `${location.origin}/t/${state?.code ?? ''}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  } catch {
    prompt('Copy this link:', link);
  }
};

/* --------------------------------------------------------- leave confirm -- */

function openLeaveModal() {
  // Only warn about losing chips when there's actually something at stake.
  const inHand = state && state.stage !== 'waiting' && state.stage !== 'showdown';
  const staked = state?.players.find((p) => p.id === myId)?.bet ?? 0;
  $('leaveBody').textContent =
    inHand && staked > 0
      ? `You'll fold your hand and forfeit the ${staked.toLocaleString()} you've put in the pot.`
      : inHand
        ? "You'll fold your hand and give up your seat."
        : "You'll give up your seat at this table.";

  $('leaveModal').classList.remove('hidden');
  $('cancelLeaveBtn').focus();
}

function closeLeaveModal() {
  $('leaveModal').classList.add('hidden');
}

$('leaveBtn').onclick = openLeaveModal;
$('cancelLeaveBtn').onclick = closeLeaveModal;

$('confirmLeaveBtn').onclick = () => {
  socket.emit('leaveRoom');
  location.href = '/';
};

// Click the dimmed area or press Escape to back out.
$('leaveModal').addEventListener('click', (e) => {
  if (e.target === $('leaveModal')) closeLeaveModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('leaveModal').classList.contains('hidden')) closeLeaveModal();
});

$('startBtn').onclick = () => socket.emit('startGame');

$('foldBtn').onclick = () => act('fold');
$('callBtn').onclick = () => act(state?.you?.canCheck ? 'check' : 'call');
$('raiseBtn').onclick = () => act('raise', Number($('raiseInput').value));

function act(type, amount) {
  socket.emit('action', { type, amount });
  disableActions();
}

/* --------------------------------------------------------------- rendering -- */

socket.on('state', (next) => {
  const prev = state;
  state = next;
  render(prev);
});

socket.on('notice', toast);

socket.on('disconnect', () => {
  toast('Lost connection to the server.');
  disableActions();
});

// Realistic card faces: corner index in two corners plus the suit pips laid out
// like a physical deck. Rank is left-aligned for letter cards, centred for
// number cards; the bottom index is rotated 180° like a real card.
const CARD_PIPS = {
  2: [[50, 22], [50, 78]],
  3: [[50, 22], [50, 50], [50, 78]],
  4: [[30, 22], [70, 22], [30, 78], [70, 78]],
  5: [[30, 22], [70, 22], [50, 50], [30, 78], [70, 78]],
  6: [[30, 22], [70, 22], [30, 50], [70, 50], [30, 78], [70, 78]],
  7: [[30, 22], [70, 22], [50, 38], [30, 50], [70, 50], [30, 78], [70, 78]],
  8: [[30, 22], [70, 22], [50, 38], [30, 50], [70, 50], [30, 78], [70, 78], [50, 62]],
  9: [[30, 22], [70, 22], [30, 42], [70, 42], [50, 50], [30, 58], [70, 58], [30, 78], [70, 78]],
  10: [[30, 22], [70, 22], [50, 38], [30, 50], [70, 50], [50, 62], [30, 78], [70, 78], [30, 42], [70, 42]],
  A: [[50, 50]],
};

function cardEl(code, { small = false, highlight = false, dim = false } = {}) {
  const el = document.createElement('div');
  el.className = 'card' + (small ? ' small' : '');
  if (code === 'back' || !code) {
    el.classList.add('back');
    return el;
  }
  const [rank, suit] = [code[0], code[1]];
  const symbol = SUIT_SYMBOL[suit];
  const label = RANK_LABEL[rank] || rank;
  if (suit === 'h' || suit === 'd') el.classList.add('red');
  if (highlight) el.classList.add('best');
  if (dim) el.classList.add('dim');

  const isFace = rank === 'J' || rank === 'Q' || rank === 'K';
  const isNumber = /[0-9]/.test(label) || rank === 'T';

  if (small) {
    // Tiny cards only get corner indices and a centred pip.
    el.innerHTML =
      `<span class="idx idx-tl">${label}<i>${symbol}</i></span>` +
      `<span class="center-pip">${symbol}</span>`;
    return el;
  }

  if (isFace) {
    const letter = rank === 'T' ? '10' : label;
    el.innerHTML =
      `<span class="idx idx-tl">${letter}<i>${symbol}</i></span>` +
      `<span class="idx idx-br">${letter}<i>${symbol}</i></span>` +
      `<div class="court">${letter}</div>` +
      `<div class="court-suit">${symbol}</div>`;
    return el;
  }

  const pips = (CARD_PIPS[rank] || []).map(
    ([x, y]) => `<span class="pip" style="left:${x}%;top:${y}%">${symbol}</span>`
  ).join('');

  el.innerHTML =
    `<span class="idx idx-tl">${label}<i>${symbol}</i></span>` +
    `<span class="idx idx-br">${label}<i>${symbol}</i></span>` +
    pips;
  return el;
}

function render(prev) {
  if (!state) return;

  $('roomCode').textContent = state.code;

  const bits = [];
  if (state.handNumber) bits.push(`Hand #${state.handNumber}`);
  bits.push(`Blinds ${state.smallBlind.toLocaleString()}/${state.bigBlind.toLocaleString()}`);
  if (state.handsUntilRaise !== null && state.handsUntilRaise > 0 && state.handNumber) {
    const n = state.handsUntilRaise;
    bits.push(`up in ${n} hand${n === 1 ? '' : 's'}`);
  }
  $('handInfo').textContent = bits.join(' · ');

  // Track how many community cards have been flipped face-up. On the first paint
  // reveal everything already on the board; when a fresh hand empties the board,
  // reset so the next flop/turn/river deals face-down again.
  if (!prev) revealedCount = state.community.length;
  else if (state.community.length === 0) revealedCount = 0;

  // A new hand clears each player's persistent action indicator and any fold
  // flash, so last hand's ovals don't leak into the next deal.
  if (state.handNumber !== handActionNumber) {
    handActionNumber = state.handNumber;
    handActionById.clear();
    foldShownAt.clear();
  }

  // The showdown highlight/spotlight and pot-transfer only make sense within a
  // single hand — clear them the moment a new hand is dealt.
  if (state.handNumber !== showdownHand) {
    showdownHand = state.handNumber;
    resetShowdownState();
  }

  renderBoard();
  renderPot();
  renderSeats();
  renderLeaderboard();
  renderResults();
  renderLog();
  renderControls();
  renderTimer();

  // Deal the new cards last, once every element is in its final position, so
  // the FLIP measurement sees the correct geometry.
  animateDeal(prev);

  // Kick off the reveal → highlight → pot-transfer sequence on entering the
  // showdown stage (and only then — the timers drive everything after).
  if (state.stage === 'showdown' && (!prev || prev.stage !== 'showdown')) {
    beginShowdownSequence();
  }
}

function renderBoard() {
  const labels = {
    waiting: 'Waiting for players',
    preflop: 'Pre-flop',
    flop: 'Flop',
    turn: 'Turn',
    river: 'River',
    showdown: 'Showdown',
  };
  $('stageLabel').textContent = labels[state.stage] ?? state.stage;

  const board = $('community');
  board.innerHTML = '';
  const winningCards = spotlightCards();
  for (let i = 0; i < state.community.length; i++) {
    // Unrevealed cards render face-down until their flip animation lands.
    const code = i < revealedCount ? state.community[i] : 'back';
    board.appendChild(cardEl(code, { highlight: winningCards.has(state.community[i]) }));
  }
}

/* ------------------------------------------------------------- pot & chips -- */

// The pot is shown as text. During the win transfer the amount is driven by the
// countdown in `startPotTransfer`, and once it reaches zero the pot stays empty
// for the rest of the hand.
function renderPot() {
  const el = $('pot');
  let amount;
  if (potTransferActive) amount = potShownValue;
  else if (potSettled && state.stage === 'showdown') amount = 0;
  else amount = state.pot ?? 0;

  el.innerHTML = '';
  if (amount > 0) {
    const label = document.createElement('span');
    label.className = 'pot-label';
    label.textContent = `Pot: ${amount.toLocaleString()}`;
    el.appendChild(label);
  }
}

/* ------------------------------------------------------- showdown sequence -- */

// The players who actually won a pot this hand, in the order the server paid
// them out (main pot first, then side pots). Fold-wins carry cards:null, which
// is what distinguishes them from a real showdown below.
function showdownWinners() {
  if (!state || state.stage !== 'showdown') return [];
  return (state.results || [])
    .filter((r) => r.id)
    .map((r) => ({ id: r.id, cards: r.cards || [], amount: r.amount || 0 }));
}

// The five cards forming the current spotlight winner's best hand. Empty during
// the reveal hold (before the highlight starts) and outside the spotlight.
function spotlightCards() {
  if (state.stage !== 'showdown' || showdownPhase !== 'spotlight') return new Set();
  const winners = showdownWinners();
  if (!winners.length) return new Set();
  return new Set(winners[spotlightIndex % winners.length].cards);
}

function spotlightWinnerId() {
  if (state.stage !== 'showdown' || showdownPhase !== 'spotlight') return null;
  const winners = showdownWinners();
  if (!winners.length) return null;
  return winners[spotlightIndex % winners.length].id;
}

function resetShowdownState() {
  showdownPhase = 'reveal';
  spotlightIndex = 0;
  if (spotlightInterval) { clearInterval(spotlightInterval); spotlightInterval = null; }
  for (const t of showdownTimeouts) clearTimeout(t);
  showdownTimeouts = [];
  if (potTransferInterval) { clearInterval(potTransferInterval); potTransferInterval = null; }
  potTransferActive = false;
  potShownValue = 0;
  potSettled = false;
}

function beginShowdownSequence() {
  const winners = showdownWinners();
  if (!winners.length) return;

  const hasReveal = winners.some((w) => w.cards.length);
  if (hasReveal) {
    // Hold every hole card face-up for a beat before highlighting anyone.
    showdownPhase = 'reveal';
    const t = setTimeout(() => {
      if (!state || state.stage !== 'showdown') return;
      showdownPhase = 'spotlight';
      renderBoard();
      renderSeats();
      startSpotlightCycle();
      startPotTransfer();
    }, SHOWDOWN_REVEAL_MS);
    showdownTimeouts.push(t);
  } else {
    // Everyone folded — nothing to reveal; light the winner immediately.
    showdownPhase = 'spotlight';
    renderBoard();
    renderSeats();
    startPotTransfer();
  }
}

function startSpotlightCycle() {
  const winners = showdownWinners();
  if (winners.length <= 1) return;
  if (spotlightInterval) clearInterval(spotlightInterval);
  spotlightInterval = setInterval(() => {
    if (!state || state.stage !== 'showdown') {
      clearInterval(spotlightInterval);
      spotlightInterval = null;
      return;
    }
    spotlightIndex = (spotlightIndex + 1) % winners.length;
    renderBoard();
    renderSeats();
  }, SPOTLIGHT_MS);
}

// Counts the pot number down to zero while chips fly out to the winner(s).
function startPotTransfer() {
  const total = state?.pot ?? 0;
  const winners = showdownWinners();
  if (total <= 0 || !winners.length) return;

  potTransferActive = true;
  potShownValue = total;
  renderPot(); // ensure a clean .pot-label exists before the rAF loop mutates it

  const duration = 1500;
  const start = performance.now();

  // Drive the countdown with an interval keyed off the clock rather than
  // requestAnimationFrame — rAF pauses when the tab is backgrounded, which
  // would freeze the number mid-transfer.
  potTransferInterval = setInterval(() => {
    const t = Math.min(1, (performance.now() - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
    potShownValue = Math.round(total * (1 - eased));
    const label = $('pot').querySelector('.pot-label');
    if (label) label.textContent = `Pot: ${potShownValue.toLocaleString()}`;
    if (t >= 1) {
      clearInterval(potTransferInterval);
      potTransferInterval = null;
      potTransferActive = false;
      potShownValue = 0;
      potSettled = true;
      renderPot(); // empties the label now that the pot has reached zero
    }
  }, 40);

  // Split a fixed pool of chips across the winners in proportion to their share,
  // then fly each one from the pot to that winner's box.
  const pool = 16;
  const sum = winners.reduce((a, w) => a + w.amount, 0) || 1;
  const counts = winners.map((w) => Math.max(1, Math.round((pool * w.amount) / sum)));
  let stagger = 0;
  winners.forEach((w, i) => {
    flyChipsToWinner(w.id, counts[i], stagger);
    stagger += 90;
  });
}

// Animates `count` chip tokens arcing from the pot to a seat, using the Web
// Animations API so no extra CSS keyframes are needed.
function flyChipsToWinner(winnerId, count, baseDelay) {
  const potEl = $('pot');
  const seat = document.querySelector(`.seat[data-id="${winnerId}"]`);
  if (!potEl || !seat) return;

  const from = potEl.getBoundingClientRect();
  const to = seat.getBoundingClientRect();
  const ox = from.left + from.width / 2;
  const oy = from.top + from.height / 2;
  const dx = to.left + to.width / 2 - ox;
  const dy = to.top + to.height / 2 - oy;

  for (let i = 0; i < count; i++) {
    const chip = document.createElement('div');
    chip.className = 'fly-chip';
    chip.style.left = `${ox - 9}px`;
    chip.style.top = `${oy - 9}px`;
    document.body.appendChild(chip);

    const lift = 40 + Math.random() * 30;
    const drift = (Math.random() - 0.5) * 36;
    chip.animate(
      [
        { transform: 'translate(0,0) scale(1)', opacity: 1, offset: 0 },
        { transform: `translate(${dx * 0.5 + drift}px, ${dy * 0.5 - lift}px) scale(0.9)`, opacity: 1, offset: 0.55 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.5)`, opacity: 0.7, offset: 1 },
      ],
      {
        duration: 700 + i * 60,
        delay: baseDelay + i * 45,
        easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)',
        fill: 'forwards',
      }
    ).onfinish = () => chip.remove();
  }
}

// The table is a rectangle with four named sides:
//   a = top (north)   b = right (east)   c = bottom (south)   d = left (west)
// Clockwise on screen runs a -> b -> c -> d, so each layout below is listed in
// clockwise order. The viewer always occupies the first 'c' slot.
const SEAT_LAYOUTS = {
  1: ['c'],
  2: ['a', 'c'],
  3: ['a', 'c', 'd'],
  4: ['a', 'b', 'c', 'd'],
  5: ['a', 'a', 'b', 'c', 'd'],
  6: ['a', 'a', 'b', 'c', 'c', 'd'],
};

// One player on a side sits at its midpoint; two are evenly spaced (1/3, 2/3).
function slotPositions(layout) {
  const perSide = {};
  for (const side of layout) perSide[side] = (perSide[side] || 0) + 1;

  const used = {};
  return layout.map((side) => {
    const ordinal = used[side] === undefined ? 0 : used[side] + 1;
    used[side] = ordinal;
    const t = (ordinal + 1) / (perSide[side] + 1);

    switch (side) {
      case 'a': return { side, x: t * 100, y: 0 };           // left -> right
      case 'b': return { side, x: 100, y: t * 100 };         // top -> bottom
      case 'c': return { side, x: 100 - t * 100, y: 100 };   // right -> left
      default:  return { side, x: 0, y: 100 - t * 100 };     // d: bottom -> top
    }
  });
}

function renderSeats() {
  const container = $('seats');
  container.innerHTML = '';

  const players = state.players;
  const count = players.length;
  if (!count) return;

  const layout = SEAT_LAYOUTS[count] || SEAT_LAYOUTS[6];
  const slots = slotPositions(layout);
  const viewerSlot = layout.indexOf('c');

  // Rotate the table so the viewer lands on side c, preserving clockwise order.
  const myIndex = Math.max(0, players.findIndex((p) => p.id === myId));
  const spotlightId = spotlightWinnerId();
  const winning = spotlightCards();

  players.forEach((player, index) => {
    const offset = (index - myIndex + count) % count;
    const slot = slots[(viewerSlot + offset) % count];

    const seat = document.createElement('div');
    seat.className = `seat side-${slot.side}`;
    seat.dataset.side = slot.side;
    seat.dataset.id = player.id;
    seat.style.left = `${slot.x}%`;
    seat.style.top = `${slot.y}%`;
    if (player.id === myId) seat.classList.add('you');
    if (player.id === state.turnId) seat.classList.add('turn');
    if (player.folded) seat.classList.add('folded');
    if (player.id === spotlightId) seat.classList.add('winner');

    const cards = document.createElement('div');
    cards.className = 'seat-cards';
    const isSpotlit = player.id === spotlightId;
    const grayed = state.stage === 'showdown' && showdownPhase === 'spotlight' && !isSpotlit;
    for (const card of player.hole) {
      cards.appendChild(cardEl(card, { small: true, highlight: isSpotlit && winning.has(card), dim: grayed }));
    }
    seat.appendChild(cards);

    const name = document.createElement('div');
    name.className = 'seat-name';
    name.textContent = player.name + (player.id === myId ? ' (you)' : '');
    seat.appendChild(name);

    const chips = document.createElement('div');
    chips.className = 'seat-chips';
    chips.textContent = player.chips.toLocaleString();
    seat.appendChild(chips);

    if (player.handName) {
      const hand = document.createElement('div');
      hand.className = 'seat-hand';
      hand.textContent = player.handName;
      seat.appendChild(hand);
    }

    // Remember the player's most recent meaningful action this hand so its oval
    // persists across streets (the server clears lastAction between streets).
    // All-in is handled via the allIn flag; blinds are ambient, not actions.
    if (player.lastAction === 'fold') {
      if (!foldShownAt.has(player.id)) {
        foldShownAt.set(player.id, Date.now());
        // Re-render once the fold flash has had its moment, so it dismisses even
        // if the table otherwise goes quiet.
        setTimeout(() => { if (state) renderSeats(); }, ACTION_FADE_MS + 20);
      }
      // A fold supersedes any earlier raise/call/check this hand — the box goes
      // gray and only the transient red "Fold" oval should show.
      handActionById.delete(player.id);
    } else if (
      player.lastAction === 'raise' || player.lastAction === 'bet' ||
      player.lastAction === 'call' || player.lastAction === 'check'
    ) {
      handActionById.set(player.id, player.lastAction);
    }

    const badges = document.createElement('div');
    badges.className = 'seat-badges';

    // Persistent indicator: all-in stays cyan for the rest of the hand;
    // otherwise show the player's most recent raise/call/check.
    if (player.allIn) {
      badges.appendChild(actionOval({ text: 'All In', cls: 'ov-allin' }));
    } else if (!player.folded) {
      const info = actionBadge(handActionById.get(player.id) || '');
      if (info) badges.appendChild(actionOval(info));
    }

    // Fold is the exception: a red oval that flashes briefly, then the box stays
    // grayed. Its lifetime is independent of lastAction so a street reset can't
    // cut it short.
    const foldAt = foldShownAt.get(player.id);
    if (foldAt != null && Date.now() - foldAt < ACTION_FADE_MS) {
      const oval = actionOval({ text: 'Fold', cls: 'ov-fold' });
      if (Date.now() - foldAt > ACTION_FADE_MS - ACTION_LEAVE_MS) oval.classList.add('leaving');
      badges.appendChild(oval);
    }

    if (player.disconnected) badges.appendChild(badge('away', ''));
    seat.appendChild(badges);

    // Role markers sit on the felt just outside the seat: a white "D" coin for
    // the dealer and white circles for the small/big blind. Heads-up the button
    // also posts the small blind, so one seat can carry both.
    const roles = document.createElement('div');
    roles.className = 'seat-roles';
    if (player.id === state.dealerId) {
      const coin = document.createElement('div');
      coin.className = 'dealer-coin';
      coin.textContent = 'D';
      coin.setAttribute('aria-label', 'Dealer');
      roles.appendChild(coin);
    }
    if (player.id === state.smallBlindId) roles.appendChild(roleTag('Small Blind'));
    if (player.id === state.bigBlindId) roles.appendChild(roleTag('Big Blind'));
    if (roles.childElementCount) seat.appendChild(roles);

    if (player.bet > 0) {
      const bet = document.createElement('div');
      bet.className = 'seat-bet';
      bet.textContent = player.bet.toLocaleString();
      seat.appendChild(bet);
    }

    container.appendChild(seat);
  });
}

function badge(text, variant) {
  const el = document.createElement('span');
  el.className = 'badge' + (variant ? ` ${variant}` : '');
  el.textContent = text;
  return el;
}

// Maps a server lastAction to a colored action oval. Blinds are ambient state,
// not actions, so they map to nothing.
function actionBadge(action) {
  switch (action) {
    case 'raise':
    case 'bet':
      return { text: 'Raise', cls: 'ov-raise' };
    case 'call':
      return { text: 'Call', cls: 'ov-call' };
    case 'check':
      return { text: 'Check', cls: 'ov-call' };
    case 'fold':
      return { text: 'Fold', cls: 'ov-fold' };
    case 'all in':
      return { text: 'All In', cls: 'ov-allin' };
    default:
      return null;
  }
}

function actionOval(info) {
  const el = document.createElement('span');
  el.className = `action-oval ${info.cls}`;
  el.textContent = info.text;
  return el;
}

function roleTag(text) {
  const el = document.createElement('span');
  el.className = 'blind-tag';
  el.textContent = text;
  return el;
}

function renderLeaderboard() {
  const container = $('leaderboardRows');
  const ranked = [...state.players]
    .map((p) => ({ id: p.id, name: p.name, chips: p.chips }))
    .sort((a, b) => b.chips - a.chips);

  // Rebuild from scratch, then FLIP-animate each row from its old spot. This
  // makes the "moves up / moves down" effect come out of the browser's own
  // layout engine instead of bespoke animation code.
  const previous = new Map(
    [...container.children].map((row) => [
      row.dataset.id,
      row.getBoundingClientRect().top,
    ])
  );

  container.innerHTML = '';
  ranked.forEach((p, rank) => {
    const row = document.createElement('div');
    row.className = 'lb-row';
    row.dataset.id = p.id;
    if (p.id === myId) row.classList.add('you');
    row.innerHTML =
      `<span class="lb-rank">${rank + 1}</span>` +
      `<span class="lb-name">${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}</span>` +
      `<span class="lb-chips">${p.chips.toLocaleString()}</span>`;
    container.appendChild(row);
  });

  // FLIP: invert from the previous position, then transition back.
  for (const row of container.children) {
    const before = previous.get(row.dataset.id);
    if (before === undefined) continue;
    const after = row.getBoundingClientRect().top;
    const delta = before - after;
    if (Math.abs(delta) < 1) continue;
    row.classList.add(delta > 0 ? 'lb-up' : 'lb-down');
    row.style.transform = `translateY(${delta}px)`;
    row.getBoundingClientRect(); // force reflow so the transition runs
    requestAnimationFrame(() => {
      row.style.transform = '';
      setTimeout(() => row.classList.remove('lb-up', 'lb-down'), 600);
    });
  }
}

function renderResults() {
  const panel = $('results');
  if (state.stage !== 'showdown' || !state.results.length) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  panel.innerHTML = '<h3>Hand result</h3>';
  for (const result of state.results) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML =
      `<strong>${escapeHtml(result.name)}</strong> wins ` +
      `<span class="amount">${result.amount.toLocaleString()}</span><br>` +
      `<span style="color:var(--muted)">${escapeHtml(result.hand)}</span>`;
    panel.appendChild(row);
  }
}

function renderLog() {
  const box = $('log');
  box.innerHTML = '';
  for (const line of state.log) {
    const row = document.createElement('div');
    if (line.startsWith('---')) row.className = 'divider-line';
    row.textContent = line;
    box.appendChild(row);
  }
  box.scrollTop = box.scrollHeight;
}

function renderControls() {
  const isHost = state.hostId === myId;
  const waiting = state.stage === 'waiting';
  const you = state.you;

  $('hostControls').classList.toggle('hidden', !(waiting && isHost));
  $('startBtn').disabled = state.players.filter((p) => p.chips > 0).length < 2;

  const myTurn = Boolean(you?.isTurn);
  $('actions').classList.toggle('hidden', !myTurn);

  let note = '';
  if (waiting && !isHost) note = 'Waiting for the host to start the hand…';
  else if (waiting && isHost && state.players.length < 2) note = 'Share the room code — you need one more player.';
  else if (!waiting && !myTurn) {
    const turnPlayer = state.players.find((p) => p.id === state.turnId);
    note = turnPlayer ? `Waiting on ${turnPlayer.name}…` : '';
  }
  $('waitingNote').textContent = note;
  $('waitingNote').classList.toggle('hidden', !note);

  if (!myTurn) return;

  $('callBtn').textContent = you.canCheck ? 'Check' : `Call ${you.toCall.toLocaleString()}`;
  $('callBtn').disabled = false;
  $('foldBtn').disabled = false;

  const slider = $('raiseSlider');
  const input = $('raiseInput');
  const canRaise = you.canRaise && you.maxRaiseTo > you.minRaiseTo - 1;

  $('raiseBtn').disabled = !canRaise;
  slider.disabled = !canRaise;
  input.disabled = !canRaise;

  if (canRaise) {
    slider.min = you.minRaiseTo;
    slider.max = you.maxRaiseTo;
    slider.step = state.bigBlind;
    input.min = you.minRaiseTo;
    input.max = you.maxRaiseTo;

    // Keep the player's own typing; only reset when the legal range moved.
    const current = Number(input.value);
    if (!current || current < you.minRaiseTo || current > you.maxRaiseTo) {
      input.value = you.minRaiseTo;
      slider.value = you.minRaiseTo;
    } else {
      slider.value = current;
    }
    const allIn = Number(input.value) >= you.maxRaiseTo;
    $('raiseBtn').textContent = allIn ? 'All in' : `Raise to ${Number(input.value).toLocaleString()}`;
    $('raiseBtn').classList.toggle('allin', allIn);
  }
}

$('raiseSlider').oninput = (e) => {
  $('raiseInput').value = e.target.value;
  syncRaiseLabel();
};
$('raiseInput').oninput = (e) => {
  $('raiseSlider').value = e.target.value;
  syncRaiseLabel();
};

document.querySelectorAll('.chip-btn').forEach((btn) => {
  btn.onclick = () => {
    const you = state?.you;
    if (!you) return;
    const fraction = btn.dataset.fraction;
    let target;
    if (fraction === 'max') {
      target = you.maxRaiseTo;
    } else {
      // Pot-sized raise: call first, then bet that fraction of the resulting pot.
      const potAfterCall = state.pot + you.toCall;
      target = state.currentBet + Math.round(potAfterCall * Number(fraction));
    }
    target = Math.max(you.minRaiseTo, Math.min(you.maxRaiseTo, target));
    $('raiseInput').value = target;
    $('raiseSlider').value = target;
    syncRaiseLabel();
  };
});

function syncRaiseLabel() {
  const value = Number($('raiseInput').value);
  const you = state?.you;
  if (!you) return;
  const allIn = value >= you.maxRaiseTo;
  $('raiseBtn').textContent = allIn ? 'All in' : `Raise to ${value.toLocaleString()}`;
  $('raiseBtn').classList.toggle('allin', allIn);
}

// Swaps a face-down community card's contents for its real face, preserving the
// inline transform so the flip can continue from the collapsed position.
function renderCardFace(el, code) {
  const fresh = cardEl(code);
  el.className = fresh.className;
  el.innerHTML = fresh.innerHTML;
}

// Flips one face-down community card over: collapse to its edge, swap in the
// face, then expand back out. Runs `delay` ms after the street is dealt.
function scheduleFlipOver(el, code, index, delay) {
  setTimeout(() => {
    el.style.transitionDelay = '';
    el.style.transition = 'transform 150ms ease-in';
    el.style.transform = 'scaleX(0.001)';
    el.addEventListener('transitionend', function onCollapse() {
      el.removeEventListener('transitionend', onCollapse);
      renderCardFace(el, code);
      revealedCount = Math.max(revealedCount, index + 1);
      el.style.transition = 'transform 150ms ease-out';
      requestAnimationFrame(() => { el.style.transform = 'scaleX(1)'; });
      el.addEventListener('transitionend', () => {
        el.style.transition = '';
        el.style.transform = '';
      }, { once: true });
    });
  }, delay);
}

// Slides newly dealt cards from a central deck out to each seat. Hole cards go
// in deal order (small blind first, button last) over two passes; community
// cards slide out one street at a time.
let dealtHoleHand = 0;

function animateDeal(prev) {
  if (!state) return;
  const felt = document.querySelector('.felt');
  if (!felt) return;

  // The "deck" the cards fly out from: just above the board's centre.
  const deck = felt.getBoundingClientRect();
  const origin = {
    x: deck.left + deck.width / 2,
    y: deck.top + deck.height * 0.42,
  };

  const flip = (el, delay) => {
    const r = el.getBoundingClientRect();
    const dx = origin.x - (r.left + r.width / 2);
    const dy = origin.y - (r.top + r.height / 2);

    // 1. Kill the transition and plant the card at the deck.
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px) rotate(${Math.round((Math.random() - 0.5) * 24)}deg)`;

    // 2. Reflow NOW, while transition is still off, so the planted position is
    //    committed. Restoring the transition first was the bug — the reflow then
    //    eased straight to 'none' and nothing ever moved.
    void el.getBoundingClientRect();

    // 3. Re-enable the transition and let it run back to the seat.
    el.style.transition = '';
    el.style.transitionDelay = `${delay}ms`;
    requestAnimationFrame(() => {
      el.style.transform = '';
    });
    el.addEventListener(
      'transitionend',
      () => { el.style.transitionDelay = ''; },
      { once: true }
    );
  };

  const justEnteredPreflop = state.stage === 'preflop' && prev?.stage !== 'preflop';
  const newStreet =
    state.stage === 'flop' && prev?.stage === 'preflop' ||
    state.stage === 'turn' && prev?.stage === 'flop' ||
    state.stage === 'river' && prev?.stage === 'turn';

  if (justEnteredPreflop && state.handNumber !== dealtHoleHand) {
    dealtHoleHand = state.handNumber;

    // Collect hole cards in deal order; dealOrder is one pass, so repeat it
    // twice to model "one card at a time, two passes".
    const seatById = new Map(
      [...document.querySelectorAll('.seat')].map((el) => [el.dataset.id, el])
    );
    const cards = [];
    for (let pass = 0; pass < 2; pass++) {
      for (const id of state.dealOrder) {
        const seat = seatById.get(id);
        if (!seat) continue;
        const held = seat.querySelectorAll('.seat-cards .card');
        const card = held[pass];
        if (card) cards.push(card);
      }
    }
    cards.forEach((card, i) => flip(card, i * 160));
  } else if (newStreet) {
    // Animate only the cards that were just added to the board.
    const before = prev?.community?.length ?? 0;
    const fresh = [...document.querySelectorAll('#community .card')].slice(before);
    fresh.forEach((card, i) => flip(card, i * 260));
    // Each card lands face-down, then flips over one by one to reveal its face.
    fresh.forEach((card, i) => {
      scheduleFlipOver(card, state.community[before + i], before + i, i * 260 + 620);
    });
  }
}

function disableActions() {
  for (const id of ['foldBtn', 'callBtn', 'raiseBtn']) $(id).disabled = true;
}

function renderTimer() {
  clearInterval(timerHandle);
  const bar = $('timer');
  const fill = $('timerFill');

  if (!state.deadline || !state.turnId) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');

  const total = 45000;
  const tick = () => {
    const left = Math.max(0, state.deadline - Date.now());
    fill.style.width = `${(left / total) * 100}%`;
    fill.style.background = left < 10000 ? 'var(--danger)' : 'var(--gold)';
    if (left <= 0) clearInterval(timerHandle);
  };
  tick();
  timerHandle = setInterval(tick, 250);
}

/* ------------------------------------------------------------------ toast -- */

let toastHandle = null;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastHandle);
  toastHandle = setTimeout(() => el.classList.remove('show'), 2600);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}
