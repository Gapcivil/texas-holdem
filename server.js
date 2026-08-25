const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const { Room, CONFIG } = require('./src/game');

const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// Shareable table links: /t/4JT6 serves the same app, the client reads the code
// out of the URL and pre-fills the join form.
app.get('/t/:code', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

/* ------------------------------------------------------------------ rooms -- */

/** @type {Map<string, Room>} */
const rooms = new Map();

// Ambiguous characters (0/O, 1/I) are left out so codes survive being read
// aloud or typed from a screenshot.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a free room code');
}

function createRoom() {
  const code = makeCode();
  const room = new Room(code);
  room.onUpdate = () => broadcast(room);
  rooms.set(code, room);
  return room;
}

function broadcast(room) {
  for (const player of room.players) {
    io.to(player.id).emit('state', room.getStateFor(player.id));
  }
}

function cleanUp(room) {
  if (room.isEmpty) {
    room.clearTimers();
    rooms.delete(room.code);
  }
}

function cleanName(raw) {
  const name = String(raw ?? '').trim().slice(0, 14);
  return name || 'Player';
}

/* ---------------------------------------------------------------- sockets -- */

io.on('connection', (socket) => {
  // socket.id doubles as the player id; a socket is only ever in one room.
  let currentCode = null;

  const roomOf = () => (currentCode ? rooms.get(currentCode) : null);

  function seat(room, name, respond) {
    const result = room.addPlayer(socket.id, cleanName(name));
    if (!result.ok) {
      respond({ ok: false, error: result.error });
      return false;
    }
    currentCode = room.code;
    socket.join(room.code);
    respond({ ok: true, code: room.code, playerId: socket.id });
    broadcast(room);
    return true;
  }

  socket.on('createRoom', ({ name } = {}, respond = () => {}) => {
    if (roomOf()) return respond({ ok: false, error: 'You are already at a table.' });
    const room = createRoom();
    seat(room, name, respond);
  });

  socket.on('joinRoom', ({ code, name } = {}, respond = () => {}) => {
    if (roomOf()) return respond({ ok: false, error: 'You are already at a table.' });

    const key = String(code ?? '').trim().toUpperCase();
    const room = rooms.get(key);
    if (!room) return respond({ ok: false, error: `No table found with code ${key || '????'}.` });

    seat(room, name, respond);
  });

  socket.on('startGame', () => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) {
      return socket.emit('notice', 'Only the host can start the hand.');
    }
    if (room.stage !== 'waiting') return;
    if (room.players.filter((p) => p.chips > 0).length < 2) {
      return socket.emit('notice', 'You need at least 2 players with chips.');
    }
    // startHand() already broadcasts at the end of its turn setup (via onUpdate
    // in beginTurn), so don't double-broadcast here — two identical 'preflop'
    // messages back-to-back would wipe the client's deal animation.
    room.startHand();
  });

  socket.on('resetChips', () => {
    const room = roomOf();
    if (!room || room.hostId !== socket.id) return;
    if (room.stage !== 'waiting') {
      return socket.emit('notice', 'Finish the hand first.');
    }
    room.resetChips();
    broadcast(room);
  });

  socket.on('action', ({ type, amount } = {}) => {
    const room = roomOf();
    if (!room) return;
    const result = room.handleAction(socket.id, type, amount);
    if (!result.ok) socket.emit('notice', result.error);
    // handleAction() already re-broadcasts the table on success (via onUpdate in
    // advance()), so don't broadcast again here — a second identical message in
    // the same tick would wipe the client's card-deal and flip animations.
  });

  socket.on('leaveRoom', () => {
    const room = roomOf();
    if (!room) return;
    room.removePlayer(socket.id);
    socket.leave(room.code);
    currentCode = null;
    broadcast(room);
    cleanUp(room);
  });

  socket.on('disconnect', () => {
    const room = roomOf();
    if (!room) return;
    room.removePlayer(socket.id);
    broadcast(room);
    cleanUp(room);
  });
});

server.listen(PORT, () => {
  console.log(`\n  Texas Hold'em running at http://localhost:${PORT}`);
  console.log(`  Blinds ${CONFIG.BASE_SMALL_BLIND}/${CONFIG.BASE_BIG_BLIND} (doubling each lap) · ` +
    `${CONFIG.START_CHIPS} starting chips · ` +
    `${CONFIG.MIN_PLAYERS}-${CONFIG.MAX_PLAYERS} players\n`);
});
