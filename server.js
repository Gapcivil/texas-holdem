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

// Rotates a room to a fresh code (keeps kicked players from rejoining) and
// migrates every connected socket to the new socket.io room.
function cycleRoomCode(room) {
  const oldCode = room.code;
  const newCode = makeCode();
  room.code = newCode;
  rooms.delete(oldCode);
  rooms.set(newCode, room);

  const members = io.sockets.adapter.rooms.get(oldCode);
  if (members) {
    for (const sid of members) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      s.leave(oldCode);
      s.join(newCode);
      s.data.roomCode = newCode;
    }
  }
  return newCode;
}

function cleanName(raw) {
  const name = String(raw ?? '').trim().slice(0, 14);
  return name || 'Player';
}

/* ---------------------------------------------------------------- sockets -- */

io.on('connection', (socket) => {
  // socket.id doubles as the player id; a socket is only ever in one room.
  // The room code lives on the socket's data so a host can rotate it and
  // every connected client follows automatically (see cycleRoomCode).
  socket.data.roomCode = null;

  const roomOf = () => (socket.data.roomCode ? rooms.get(socket.data.roomCode) : null);

  function seat(room, name, respond) {
    const result = room.addPlayer(socket.id, cleanName(name));
    if (!result.ok) {
      respond({ ok: false, error: result.error });
      return false;
    }
    socket.data.roomCode = room.code;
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

  socket.on('chat', ({ text } = {}) => {
    const room = roomOf();
    if (!room) return;
    const player = room.getPlayer(socket.id);
    if (!player) return;
    if (room.muted.has(socket.id)) return socket.emit('notice', 'You are muted.');
    const clean = String(text ?? '').trim().slice(0, 200);
    if (!clean) return;
    io.to(room.code).emit('chat', { id: socket.id, name: player.name, text: clean, owner: player.owner });
  });

  // /citra — a silent easter egg. No message, no notice; it just flags the
  // player as an owner so their name carries the rainbow [OWNER] tag in chat.
  socket.on('citra', () => {
    const room = roomOf();
    if (!room) return;
    const player = room.getPlayer(socket.id);
    if (!player) return;
    player.owner = true;
  });

  // Host moderation: mute/unmute a player. Broadcast as a gray system message.
  socket.on('mute', ({ name } = {}) => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) return socket.emit('notice', 'Only the host can mute players.');
    const result = room.setMuted(name, true);
    if (!result.ok) return socket.emit('notice', result.error);
    io.to(room.code).emit('chat', { system: true, text: `${result.name} has been muted.` });
  });

  socket.on('unmute', ({ name } = {}) => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) return socket.emit('notice', 'Only the host can unmute players.');
    const result = room.setMuted(name, false);
    if (!result.ok) return socket.emit('notice', result.error);
    io.to(room.code).emit('chat', { system: true, text: `${result.name} has been unmuted.` });
  });

  // Host toggles vote kick on/off; anyone can cast a vote once enabled.
  socket.on('setVoteKick', ({ enabled } = {}) => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) return socket.emit('notice', 'Only the host can toggle vote kick.');
    room.setVoteKick(Boolean(enabled));
  });

  socket.on('voteKick', ({ targetId } = {}) => {
    const room = roomOf();
    if (!room) return;
    const result = room.voteKick(socket.id, targetId);
    if (!result.ok) return socket.emit('notice', result.error);
    if (result.kickedId) {
      const kickedSocket = io.sockets.sockets.get(result.kickedId);
      if (kickedSocket) {
        kickedSocket.leave(room.code);
        kickedSocket.data.roomCode = null;
        kickedSocket.emit('kicked', { reason: 'vote kicked' });
      }
      cleanUp(room);
    }
  });

  // Host rotates the room code so a kicked player can't rejoin with the old one.
  socket.on('cycleCode', () => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) return socket.emit('notice', 'Only the host can change the room code.');
    cycleRoomCode(room);
    room.say('The room code was changed.');
    broadcast(room);
  });

  // Host hands the crown to another seated player.
  socket.on('giveHost', ({ targetId } = {}) => {
    const room = roomOf();
    if (!room) return;
    if (room.hostId !== socket.id) return socket.emit('notice', 'Only the host can give host.');
    const target = room.getPlayer(targetId);
    if (!target) return socket.emit('notice', 'Player not found.');
    if (target.disconnected || target.spectator) {
      return socket.emit('notice', 'That player is not at the table.');
    }
    room.hostId = targetId;
    room.say(`${target.name} is now the host.`);
    broadcast(room);
  });

  // A busted player dismisses the game-over overlay and drops to spectator.
  socket.on('spectate', () => {
    const room = roomOf();
    if (!room) return;
    room.makeSpectator(socket.id);
  });

  socket.on('leaveRoom', () => {
    const room = roomOf();
    if (!room) return;
    room.removePlayer(socket.id);
    socket.leave(room.code);
    socket.data.roomCode = null;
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
