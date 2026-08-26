const { Room } = require('../src/game');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.log(`  FAIL ${label}${detail ? ' :: ' + detail : ''}`); }
};

function makeRoom(n) {
  const r = new Room('TEST');
  r.autoRunout = false; // run boards out synchronously
  for (let i = 0; i < n; i++) r.addPlayer(`p${i}`, `Player${i}`);
  return r;
}

// Drive the hand fully to a terminal state so we can assert it never reverted to 'waiting'.
function runToEnd(r, max = 200) {
  let guard = 0;
  while (r.stage !== 'waiting' && r.stage !== 'showdown' && guard++ < max) {
    const p = r.players[r.currentIndex];
    if (!p) { r.nextStage(); continue; }
    const toCall = r.currentBet - p.bet;
    r.handleAction(p.id, toCall > 0 ? 'call' : 'check');
  }
}

console.log('\nVote-kick continuation');

// 1. kick a NON-current actor mid-hand: hand must keep going
{
  const r = makeRoom(5);
  r.startHand();
  const current = r.players[r.currentIndex].id;
  const target = r.players.find((p) => p.inHand && p.id !== current);
  r.setVoteKick(true);
  r.voteKick(r.players[0].id, target.id);
  r.voteKick(r.players[1].id, target.id);
  r.voteKick(r.players[2].id, target.id);
  check('non-current kick keeps hand live', r.stage !== 'waiting' && r.stage !== 'showdown', r.stage);
  runToEnd(r);
  check('...and the hand runs to a payout', r.stage === 'showdown', r.stage);
  r.clearTimers();
}

// 2. kick the CURRENT actor mid-hand
{
  const r = makeRoom(5);
  r.startHand();
  const current = r.players[r.currentIndex].id;
  r.setVoteKick(true);
  const voters = r.players.filter((p) => p.id !== current);
  r.voteKick(voters[0].id, current);
  r.voteKick(voters[1].id, current);
  r.voteKick(voters[2].id, current);
  check('current-actor kick keeps hand live', r.stage !== 'waiting', r.stage);
  runToEnd(r);
  check('...and the hand runs to a payout', r.stage === 'showdown', r.stage);
  r.clearTimers();
}

// 3. all-in edge case: only two players have chips; kick one of them mid-hand
{
  const r = makeRoom(5);
  r.autoRunout = false;
  r.startHand(); // preflop, blinds posted
  const funded = r.players.filter((p) => p.inHand && !p.allIn).slice(0, 2);
  // Force every other live player all-in (0 chips) to model the awkward state.
  for (const p of r.players) {
    if (p.inHand && !funded.includes(p)) {
      p.totalBet += p.chips; p.bet += p.chips; p.chips = 0; p.allIn = true; p.acted = true;
    }
  }
  const target = funded[0];
  r.setVoteKick(true);
  const voters = r.players.filter((p) => p.id !== target.id);
  r.voteKick(voters[0].id, target.id);
  r.voteKick(voters[1].id, target.id);
  r.voteKick(voters[2].id, target.id);
  check('all-in edge case does not stop the hand', r.stage !== 'waiting', r.stage);
  runToEnd(r);
  check('...and the all-in hand resolves', r.stage === 'showdown', r.stage);
  r.clearTimers();
}

console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);
