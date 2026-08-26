// Drives the real UI with 5 browser tabs and exercises the host/moderation
// features end-to-end: host panel, chat unread badge, disconnected-seat removal,
// vote kick, eye toggle, room-code rotation, /mute /unmute, /ignore /unignore.
//
// Requires:  npm install --no-save puppeteer-core   (uses your installed Chrome)
// Run with:  node test/features.js                  (server must be running)

const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.URL || 'http://localhost:3000';

let failures = 0;
const check = (label, condition, detail = '') => {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.log(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 30000,
    args: ['--window-size=1500,950', '--disable-gpu'],
  });

  try {
    console.log('\nFeature check — 5 players\n');

    // ---- open 5 tabs ----
    const pages = [];
    for (let i = 0; i < 5; i++) {
      const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
      await page.setViewport({ width: 1500, height: 950 });
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#createBtn');
      pages.push(page);
    }
    const focus = (page) => page.bringToFront();

    // ---- host creates the room ----
    await focus(pages[0]);
    await pages[0].type('#nameInput', 'Alex');
    await pages[0].click('#createBtn');
    await pages[0].waitForSelector('#game:not(.hidden)');
    const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());
    check('host creates a room', /^[A-Z0-9]{4}$/.test(code), code);
    console.log(`       room code: ${code}`);

    // ---- 4 guests join ----
    const names = ['Sam', 'Jordan', 'Riley', 'Casey'];
    for (let i = 1; i <= 4; i++) {
      await focus(pages[i]);
      await pages[i].$eval('#nameInput', (el) => (el.value = ''));
      await pages[i].type('#nameInput', names[i - 1]);
      await pages[i].type('#codeInput', code);
      await pages[i].click('#joinBtn');
      await pages[i].waitForSelector('#game:not(.hidden)');
    }
    await focus(pages[0]);
    await pages[0].waitForFunction(() => document.querySelectorAll('.seat').length === 5, {
      timeout: 8000,
    });
    check('all 5 players seated', true);

    // ---- host panel visibility + styling ----
    const hostPanelVisible = await pages[0].$eval(
      '#hostPanelBtn',
      (el) => !el.classList.contains('hidden')
    );
    check('host sees the Host Panel button', hostPanelVisible);
    const guestPanelHidden = await pages[1].$eval(
      '#hostPanelBtn',
      (el) => el.classList.contains('hidden')
    );
    check('guests do not see the Host Panel button', guestPanelHidden);
    const hostPanelStyle = await pages[0].$eval('#hostPanelBtn', (el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color };
    });
    check(
      'Host Panel is a black button with white text',
      hostPanelStyle.bg === 'rgb(0, 0, 0)' && hostPanelStyle.color === 'rgb(255, 255, 255)',
      JSON.stringify(hostPanelStyle)
    );

    // ---- vote kick button is hidden until enabled ----
    const vkHidden = await pages[0].$eval(
      '#voteKickBtn',
      (el) => el.classList.contains('hidden')
    );
    check('Vote Kick button hidden before enabling', vkHidden);

    // ---- chat unread badge ----
    const sendChat = async (page, text) => {
      await page.evaluate(() => {
        const panel = document.getElementById('chatPanel');
        if (panel.classList.contains('hidden')) document.getElementById('chatToggle').click();
      });
      await page.click('#chatInput');
      await page.type('#chatInput', text);
      await page.keyboard.press('Enter');
    };
    await focus(pages[1]); // Sam
    await sendChat(pages[1], 'hello everyone');
    await sleep(300);
    await focus(pages[0]);
    const badge = await pages[0].$eval('#chatBadge', (el) => ({
      hidden: el.classList.contains('hidden'),
      text: el.textContent.trim(),
    }));
    check('chat badge shows 1 while chat closed on host', !badge.hidden && badge.text === '1', JSON.stringify(badge));

    // opening host chat clears the badge
    await pages[0].evaluate(() => {
      if (document.getElementById('chatPanel').classList.contains('hidden')) {
        document.getElementById('chatToggle').click();
      }
    });
    await sleep(100);
    const badgeAfter = await pages[0].$eval('#chatBadge', (el) =>
      el.classList.contains('hidden')
    );
    check('opening chat clears the badge', badgeAfter);

    // ---- eye toggle ----
    await pages[0].click('#eyeBtn');
    const hiddenCode = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());
    check('eye button hides the code', hiddenCode === '••••', hiddenCode);
    await pages[0].click('#eyeBtn');
    const shownCode = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());
    check('eye button reveals the code again', shownCode === code, shownCode);

    // ---- enable vote kick via host panel ----
    await pages[0].click('#hostPanelBtn');
    await pages[0].waitForSelector('#hostPanel:not(.hidden)');
    const toggleRowVisible = await pages[0].$eval(
      '#voteKickToggleRow',
      (el) => !el.classList.contains('hidden')
    );
    check('vote-kick toggle row visible for 5 players', toggleRowVisible);
    await pages[0].click('#voteKickToggle');
    await pages[0].waitForFunction(() => {
      const btn = document.getElementById('voteKickBtn');
      return btn && !btn.classList.contains('hidden');
    }, { timeout: 5000 });
    check('Vote Kick button appears once enabled', true);

    // ---- vote to kick Casey: 3 votes (Alex, Sam, Jordan) ----
    const voteCasey = async (page) => {
      await page.click('#voteKickBtn');
      await page.waitForSelector('#voteKickPanel:not(.hidden)');
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('#voteKickOptions .vote-option')];
        const b = btns.find((x) => x.querySelector('.vote-name')?.textContent.trim() === 'Casey');
        if (b) b.click();
        else throw new Error('no Casey option');
      });
    };
    await focus(pages[0]); await voteCasey(pages[0]); await sleep(150);
    await focus(pages[1]); await voteCasey(pages[1]); await sleep(150);
    await focus(pages[2]); await voteCasey(pages[2]);

    // Casey's client is kicked back to the lobby with the black popup.
    await pages[4].waitForSelector('#kickedModal:not(.hidden)', { timeout: 8000 });
    check('kicked player sees the vote-kicked popup', true);

    // Red log entry + seat removed on the host.
    const redLine = await pages[0].evaluate(() =>
      [...document.querySelectorAll('#log .log-red')].map((el) => el.textContent)
    );
    check(
      'red log entry "Casey has been vote kicked."',
      redLine.includes('Casey has been vote kicked.'),
      JSON.stringify(redLine)
    );
    await pages[0].waitForFunction(() => document.querySelectorAll('.seat').length === 4, {
      timeout: 5000,
    });
    check("kicked player's seat box removed", true);

    // ---- /mute and /unmute ----
    await focus(pages[0]);
    await sendChat(pages[0], '/mute Sam');
    await sleep(200);
    let lines = await pages[0].evaluate(() =>
      [...document.querySelectorAll('#chatMessages .chat-msg')].map((el) => ({
        text: el.textContent,
        system: el.classList.contains('system'),
      }))
    );
    check(
      'mute broadcasts a gray system message',
      lines.some((l) => l.system && l.text === 'Sam has been muted.'),
      JSON.stringify(lines)
    );

    await focus(pages[1]); // Sam tries to talk
    await sendChat(pages[1], 'am I muted?');
    await sleep(200);
    const mutedToast = await pages[1].$eval('#toast', (el) => el.textContent);
    check('muted player gets "You are muted." notice', mutedToast === 'You are muted.', mutedToast);
    // Host should NOT see Sam's message.
    const hostChatText = await pages[0].$eval('#chatMessages', (el) => el.textContent);
    check("muted player's message is not delivered", !hostChatText.includes('am I muted?'));

    await focus(pages[0]);
    await sendChat(pages[0], '/unmute Sam');
    await sleep(200);
    lines = await pages[0].evaluate(() =>
      [...document.querySelectorAll('#chatMessages .chat-msg')].map((el) => el.textContent)
    );
    check('unmute broadcasts "Sam has been unmuted."', lines.includes('Sam has been unmuted.'));

    // ---- /ignore and /unignore ----
    await focus(pages[2]); // Jordan ignores Sam
    await sendChat(pages[2], '/ignore Sam');
    await sleep(150);
    const ignoreNote = await pages[2].$eval('#chatMessages', (el) => el.textContent);
    check('ignore shows a local confirmation', ignoreNote.includes('You are now ignoring Sam.'));

    await focus(pages[1]); // Sam speaks
    await sendChat(pages[1], 'can Jordan see this?');
    await sleep(200);
    const jordanChat = await pages[2].$eval('#chatMessages', (el) => el.textContent);
    check("ignored player's message is hidden", !jordanChat.includes('can Jordan see this?'));

    await focus(pages[2]);
    await sendChat(pages[2], '/unignore Sam');
    await sleep(150);
    await focus(pages[1]);
    await sendChat(pages[1], 'visible again');
    await sleep(200);
    const jordanChat2 = await pages[2].$eval('#chatMessages', (el) => el.textContent);
    check('unignored player is visible again', jordanChat2.includes('visible again'));

    // ---- cycle the room code ----
    await focus(pages[0]);
    await pages[0].click('#hostPanelBtn');
    await pages[0].waitForSelector('#hostPanel:not(.hidden)');
    await pages[0].click('#cycleCodeBtn');
    await pages[0].waitForFunction(
      (old) => document.getElementById('roomCode').textContent.trim() !== old,
      { timeout: 5000 },
      code
    );
    const newCode = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());
    check(
      'room code rotates to a new 4-char code',
      /^[A-Z0-9]{4}$/.test(newCode) && newCode !== code,
      newCode
    );
    const urlSynced = await pages[0].evaluate(() => location.pathname === '/t/' + document.getElementById('roomCode').textContent.trim());
    check('URL bar follows the new code', urlSynced);

    // ---- disconnected player's seat box disappears ----
    const seatsBefore = await pages[0].$eval('#seats', (el) => el.querySelectorAll('.seat').length);
    await pages[2].close(); // Jordan disconnects
    await pages[0].waitForFunction(
      (n) => document.querySelectorAll('.seat').length === n - 1,
      { timeout: 5000 },
      seatsBefore
    );
    check("disconnected player's seat box removed", true);

    // leaderboard no longer lists Jordan
    const lbText = await pages[0].$eval('#leaderboardRows', (el) => el.textContent);
    check('leaderboard drops the disconnected player', !lbText.includes('Jordan'));
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}\n${err.stack}`);
  } finally {
    await browser.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
