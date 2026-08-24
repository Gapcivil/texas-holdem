// End-to-end check over a real socket connection: two players create and join
// a room, a hand is dealt, and each client only ever sees its own hole cards.
//
// Requires a dev dependency:  npm install --no-save socket.io-client
// Run with:                   node test/e2e.js   (server must be running)

const { io } = require('socket.io-client');

const URL = process.env.URL || 'http://localhost:3000';
const connect = () => io(URL, { transports: ['websocket'] });

const nextState = (socket, predicate = () => true) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for state')), 8000);
    const handler = (state) => {
      if (!predicate(state)) return;
      clearTimeout(timer);
      socket.off('state', handler);
      resolve(state);
    };
    socket.on('state', handler);
  });

const emit = (socket, event, payload) =>
  new Promise((resolve) => socket.emit(event, payload, resolve));

(async () => {
  const host = connect();
  const guest = connect();
  let failures = 0;

  const check = (label, condition, detail = '') => {
    if (condition) {
      console.log(`  ok   ${label}`);
    } else {
      failures++;
      console.log(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
    }
  };

  try {
    console.log('\nEnd-to-end over websockets');

    const created = await emit(host, 'createRoom', { name: 'Host' });
    check('host creates a room', created.ok, created.error);
    check('code is 4 alphanumeric chars', /^[A-Z0-9]{4}$/.test(created.code), created.code);
    console.log(`       room code: ${created.code}`);

    const bad = await emit(guest, 'joinRoom', { code: 'ZZZZ', name: 'Guest' });
    check('joining a missing room is rejected', !bad.ok, JSON.stringify(bad));

    const joined = await emit(guest, 'joinRoom', { code: created.code, name: 'Guest' });
    check('guest joins with the code', joined.ok, joined.error);

    const seated = await nextState(guest, (s) => s.players.length === 2);
    check('both players share one table', seated.players.length === 2);

    host.emit('startGame');
    const dealt = await nextState(host, (s) => s.stage === 'preflop');
    check('hand is dealt', dealt.stage === 'preflop');
    check('blinds are posted', dealt.pot === 30, `pot was ${dealt.pot}`);

    const hostView = dealt.players.find((p) => p.id === created.playerId);
    const guestSeenByHost = dealt.players.find((p) => p.id === joined.playerId);
    check('host sees own two cards', hostView.hole.length === 2 && hostView.hole[0] !== 'back',
      JSON.stringify(hostView.hole));
    check(
      "host cannot see guest's cards",
      guestSeenByHost.hole.every((c) => c === 'back'),
      JSON.stringify(guestSeenByHost.hole)
    );

    const guestView = await nextState(guest, (s) => s.stage === 'preflop');
    const hostSeenByGuest = guestView.players.find((p) => p.id === created.playerId);
    check(
      "guest cannot see host's cards",
      hostSeenByGuest.hole.every((c) => c === 'back'),
      JSON.stringify(hostSeenByGuest.hole)
    );

    // Whoever is on the button acts first heads-up; drive one action from them.
    const actorId = dealt.turnId;
    const actor = actorId === created.playerId ? host : guest;
    const other = actor === host ? guest : host;
    actor.emit('action', { type: 'call' });
    const afterCall = await nextState(other, (s) => s.pot === 40 || s.stage !== 'preflop');
    check('a call is broadcast to the other player', afterCall.pot >= 40, `pot ${afterCall.pot}`);

    // Out-of-turn actions must bounce back to whoever tried it.
    const outOfTurn = afterCall.turnId === created.playerId ? guest : host;
    const noticed = new Promise((resolve) => outOfTurn.once('notice', resolve));
    outOfTurn.emit('action', { type: 'fold' });
    const notice = await Promise.race([
      noticed,
      new Promise((r) => setTimeout(() => r(null), 1500)),
    ]);
    check('acting out of turn is refused', typeof notice === 'string', String(notice));
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}`);
  } finally {
    host.close();
    guest.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
