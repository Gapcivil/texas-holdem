// Browser check for the second batch of QoL features: vote-kicked popup on the
// home screen, `/` opening the chat without inserting a slash, and the /citra
// rainbow [OWNER] tag.
//
// Requires:  npm install --no-save puppeteer-core   (uses your installed Chrome)
// Run with:  node test/qol.js                       (server must be running)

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
    console.log('\nQoL feature check — 5 players\n');

    const pages = [];
    for (let i = 0; i < 5; i++) {
      const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
      await page.setViewport({ width: 1500, height: 950 });
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#createBtn');
      pages.push(page);
    }
    const focus = (page) => page.bringToFront();

    // ---- host creates, 4 guests join ----
    await focus(pages[0]);
    await pages[0].type('#nameInput', 'Alex');
    await pages[0].click('#createBtn');
    await pages[0].waitForSelector('#game:not(.hidden)');
    const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());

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

    const typeInChat = async (page, text) => {
      await page.evaluate(() => {
        if (document.getElementById('chatPanel').classList.contains('hidden')) {
          document.getElementById('chatToggle').click();
        }
      });
      await page.click('#chatInput');
      await page.type('#chatInput', text);
      await page.keyboard.press('Enter');
    };

    // ---- `/` opens the chat box without inserting a slash ----
    await pages[0].evaluate(() => document.activeElement && document.activeElement.blur());
    await pages[0].keyboard.press('/');
    await sleep(100);
    const slashState = await pages[0].evaluate(() => ({
      open: !document.getElementById('chatPanel').classList.contains('hidden'),
      value: document.getElementById('chatInput').value,
      focused: document.activeElement === document.getElementById('chatInput'),
    }));
    check(
      "pressing / opens chat, focused, and types no slash",
      slashState.open && slashState.focused && slashState.value === '',
      JSON.stringify(slashState)
    );

    // ---- /citra: silent, then a rainbow [OWNER] tag on the sender's name ----
    await focus(pages[1]); // Sam
    await typeInChat(pages[1], '/citra');
    await sleep(150);
    await typeInChat(pages[1], 'hello owners');
    await sleep(250);

    const chatView = await pages[0].evaluate(() =>
      [...document.querySelectorAll('#chatMessages .chat-msg')].map((el) => ({
        text: el.textContent,
        hasOwner: !!el.querySelector('.owner-tag'),
        ownerText: el.querySelector('.owner-tag')?.textContent ?? null,
      }))
    );
    check(
      '/citra produces no chat line',
      !chatView.some((m) => m.text.includes('/citra')),
      JSON.stringify(chatView.map((m) => m.text))
    );
    const ownerMsg = chatView.find((m) => m.text.includes('hello owners'));
    check(
      "owner's message carries a rainbow [OWNER] tag before the name",
      !!ownerMsg && ownerMsg.hasOwner && ownerMsg.ownerText === '[OWNER]',
      JSON.stringify(ownerMsg)
    );
    // the tag itself must render as rainbow (gradient-clipped, transparent fill)
    const ownerStyle = await pages[0].evaluate(() => {
      const tag = document.querySelector('#chatMessages .owner-tag');
      if (!tag) return null;
      const s = getComputedStyle(tag);
      return { fill: s.webkitTextFillColor || s.color, clip: s.webkitBackgroundClip || s.backgroundClip };
    });
    check(
      '[OWNER] renders as rainbow gradient text',
      !!ownerStyle && ownerStyle.fill === 'rgba(0, 0, 0, 0)',
      JSON.stringify(ownerStyle)
    );

    // ---- vote-kick popup on the home screen ----
    await focus(pages[0]);
    await pages[0].click('#hostPanelBtn');
    await pages[0].waitForSelector('#hostPanel:not(.hidden)');
    await pages[0].click('#voteKickToggle');
    await pages[0].waitForFunction(() => {
      const b = document.getElementById('voteKickBtn');
      return b && !b.classList.contains('hidden');
    }, { timeout: 5000 });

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

    // Casey lands back on the lobby and sees the black popup.
    await pages[4].waitForSelector('#kickedModal:not(.hidden)', { timeout: 8000 });
    const popup = await pages[4].evaluate(() => {
      const modal = document.querySelector('#kickedModal .kicked-modal');
      const s = getComputedStyle(modal);
      const btn = document.getElementById('kickedOk');
      return {
        text: document.getElementById('kickedTitle').textContent,
        bg: s.backgroundColor,
        color: getComputedStyle(document.getElementById('kickedTitle')).color,
        btnColor: getComputedStyle(btn).color,
        btnBg: getComputedStyle(btn).backgroundColor,
        onLobby: !document.getElementById('lobby').classList.contains('hidden'),
      };
    });
    check('kicked player lands on the lobby', popup.onLobby);
    check('popup says "You got vote kicked"', popup.text === 'You got vote kicked', popup.text);
    check(
      'popup is a black box with white text',
      popup.bg === 'rgb(0, 0, 0)' && popup.color === 'rgb(255, 255, 255)',
      JSON.stringify(popup)
    );
    check(
      'Okay button is blue',
      popup.btnBg === 'rgb(47, 111, 237)' && popup.btnColor === 'rgb(255, 255, 255)',
      JSON.stringify({ bg: popup.btnBg, color: popup.btnColor })
    );

    const dismissed = await pages[4].evaluate(() => {
      document.getElementById('kickedOk').click();
      return document.getElementById('kickedModal').classList.contains('hidden');
    });
    check('clicking Okay dismisses the popup', dismissed);
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}\n${err.stack}`);
  } finally {
    await browser.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
