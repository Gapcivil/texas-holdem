/* global io */

const socket = io();

const $ = (id) => document.getElementById(id);

let myId = null;
let state = null;
let timerHandle = null;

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
$('resetBtn').onclick = () => socket.emit('resetChips');

$('foldBtn').onclick = () => act('fold');
$('callBtn').onclick = () => act(state?.you?.canCheck ? 'check' : 'call');
$('raiseBtn').onclick = () => act('raise', Number($('raiseInput').value));

function act(type, amount) {
  socket.emit('action', { type, amount });
  disableActions();
}

/* --------------------------------------------------------------- rendering -- */

socket.on('state', (next) => {
  state = next;
  render();
});

socket.on('notice', toast);

socket.on('disconnect', () => {
  toast('Lost connection to the server.');
  disableActions();
});

function cardEl(code, { small = false, highlight = false, dim = false } = {}) {
  const el = document.createElement('div');
  el.className = 'card' + (small ? ' small' : '');
  if (code === 'back' || !code) {
    el.classList.add('back');
    return el;
  }
  const [rank, suit] = [code[0], code[1]];
  if (suit === 'h' || suit === 'd') el.classList.add('red');
  if (highlight) el.classList.add('best');
  if (dim) el.classList.add('dim');
  el.innerHTML =
    `<span class="rank">${RANK_LABEL[rank] || rank}</span>` +
    `<span class="suit">${SUIT_SYMBOL[suit]}</span>`;
  return el;
}

function render() {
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

  renderBoard();
  renderSeats();
  renderResults();
  renderLog();
  renderControls();
  renderTimer();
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
  const winningCards = new Set(
    state.stage === 'showdown' ? state.players.flatMap((p) => p.bestCards || []) : []
  );
  for (const card of state.community) {
    board.appendChild(cardEl(card, { highlight: winningCards.has(card) }));
  }

  $('pot').textContent = state.pot > 0 ? `Pot ${state.pot.toLocaleString()}` : '';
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
  const winners = new Set(state.results.map((r) => r.name));

  players.forEach((player, index) => {
    const offset = (index - myIndex + count) % count;
    const slot = slots[(viewerSlot + offset) % count];

    const seat = document.createElement('div');
    seat.className = `seat side-${slot.side}`;
    seat.dataset.side = slot.side;
    seat.style.left = `${slot.x}%`;
    seat.style.top = `${slot.y}%`;
    if (player.id === myId) seat.classList.add('you');
    if (player.id === state.turnId) seat.classList.add('turn');
    if (player.folded) seat.classList.add('folded');
    if (state.stage === 'showdown' && winners.has(player.name)) seat.classList.add('winner');

    const cards = document.createElement('div');
    cards.className = 'seat-cards';
    const best = new Set(player.bestCards || []);
    for (const card of player.hole) {
      cards.appendChild(cardEl(card, { small: true, highlight: best.has(card), dim: player.folded }));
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

    const badges = document.createElement('div');
    badges.className = 'seat-badges';
    if (player.id === state.dealerId) badges.appendChild(badge('D', 'dealer'));
    if (player.allIn) badges.appendChild(badge('all in', 'allin'));
    else if (player.lastAction) badges.appendChild(badge(player.lastAction, 'action'));
    if (player.disconnected) badges.appendChild(badge('away', ''));
    seat.appendChild(badges);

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
    $('raiseBtn').textContent =
      Number(input.value) >= you.maxRaiseTo ? 'All in' : `Raise to ${Number(input.value).toLocaleString()}`;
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
  $('raiseBtn').textContent =
    value >= you.maxRaiseTo ? 'All in' : `Raise to ${value.toLocaleString()}`;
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
