const { Room } = require('../src/game');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.log(`  FAIL ${label}${detail ? ' :: ' + detail : ''}`); }
};

console.log('\nLeave-mid-hand continuation');

// A player who already folded (inHand=false) leaves mid-hand. Splices would
// shift currentIndex out from under the current actor.
{
  const r = new Room('T');
  r.autoRunout = false;
  for (let i = 0; i < 5; i++) r.addPlayer(`p${i}`, `P${i}`);
  r.startHand();
  const currentId = r.players[r.currentIndex].id;
  const folded = r.players.find((p) => p.id !== currentId && p.inHand);
  // Simulate "folded on an earlier street" without needing their turn.
  folded.inHand = false;
  folded.acted = true;
  folded.lastAction = 'fold';

  const currentBefore = r.players[r.currentIndex].id;
  const lenBefore = r.players.length;
  r.removePlayer(folded.id);

  check('folded leaver is NOT spliced mid-hand', r.players.length === lenBefore, `len=${r.players.length}`);
  check('turn still points at the same actor', r.players[r.currentIndex]?.id === currentBefore,
    `before=${currentBefore} after=${r.players[r.currentIndex]?.id}`);
  let guard = 0;
  while (r.stage !== 'waiting' && r.stage !== 'showdown' && guard++ < 200) {
    const p = r.players[r.currentIndex];
    if (!p) { r.nextStage(); continue; }
    const toCall = r.currentBet - p.bet;
    r.handleAction(p.id, toCall > 0 ? 'call' : 'check');
  }
  check('hand resolves after folded leaver', r.stage === 'showdown', r.stage);
  r.clearTimers();
}

// A player still in the hand who leaves mid-hand keeps the game going.
{
  const r = new Room('T');
  r.autoRunout = false;
  for (let i = 0; i < 4; i++) r.addPlayer(`p${i}`, `P${i}`);
  r.startHand();
  const currentId = r.players[r.currentIndex].id;
  const leaver = r.players.find((p) => p.inHand && p.id !== currentId);
  r.removePlayer(leaver.id);
  check('in-hand leaver keeps hand live', r.stage !== 'waiting', r.stage);
  let guard = 0;
  while (r.stage !== 'waiting' && r.stage !== 'showdown' && guard++ < 200) {
    const p = r.players[r.currentIndex];
    if (!p) { r.nextStage(); continue; }
    const toCall = r.currentBet - p.bet;
    r.handleAction(p.id, toCall > 0 ? 'call' : 'check');
  }
  check('in-hand leaver hand resolves', r.stage === 'showdown', r.stage);
  r.clearTimers();
}

console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);
