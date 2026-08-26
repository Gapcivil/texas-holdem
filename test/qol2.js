// Browser check for: chat auto-jump to first unread message, and host giving
// host to another player via the host panel.
//
// Requires:  npm install --no-save puppeteer-core   (uses your installed Chrome)
// Run with:  node test/qol2.js                      (server must be running)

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
    console.log('\nQoL check — chat jump + give host\n');

    const pages = [];
    for (let i = 0; i < 3; i++) {
      const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
      await page.setViewport({ width: 1500, height: 950 });
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#createBtn');
      pages.push(page);
    }
    const focus = (page) => page.bringToFront();

    await focus(pages[0]);
    await pages[0].type('#nameInput', 'Alex');
    await pages[0].click('#createBtn');
    await pages[0].waitForSelector('#game:not(.hidden)');
    const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());

    for (let i = 1; i <= 2; i++) {
      await focus(pages[i]);
      await pages[i].$eval('#nameInput', (el) => (el.value = ''));
      await pages[i].type('#nameInput', i === 1 ? 'Sam' : 'Jordan');
      await pages[i].type('#codeInput', code);
      await pages[i].click('#joinBtn');
      await pages[i].waitForSelector('#game:not(.hidden)');
    }
    await focus(pages[0]);
    await pages[0].waitForFunction(() => document.querySelectorAll('.seat').length === 3, {
      timeout: 8000,
    });

    // ---- chat jumps to the first unread message (not the newest) ----
    // Host's chat starts closed; Sam floods 20 messages so the box overflows.
    await pages[1].evaluate(() => {
      for (let i = 1; i <= 20; i++) socket.emit('chat', { text: `flood ${i}` });
    });
    await sleep(400);
    // Host opens chat.
    await pages[0].evaluate(() => {
      if (document.getElementById('chatPanel').classList.contains('hidden')) {
        document.getElementById('chatToggle').click();
      }
    });
    await sleep(150);
    const scroll = await pages[0].evaluate(() => {
      const box = document.getElementById('chatMessages');
      return {
        scrollTop: box.scrollTop,
        maxScroll: box.scrollHeight - box.clientHeight,
        firstVisible: (() => {
          const r = box.getBoundingClientRect();
          const msg = [...box.querySelectorAll('.chat-msg')].find(
            (el) => el.getBoundingClientRect().top >= r.top - 2
          );
          return msg ? msg.textContent : null;
        })(),
      };
    });
    check(
      'chat did not stick to the bottom (jumped up to first unread)',
      scroll.maxScroll > 20 && scroll.scrollTop < scroll.maxScroll - 10,
      JSON.stringify(scroll)
    );
    check(
      'first visible line is the first unread message',
      (scroll.firstVisible || '').includes('flood 1'),
      scroll.firstVisible
    );

    // ---- host gives host to Sam ----
    await pages[0].click('#hostPanelBtn');
    await pages[0].waitForSelector('#hostPanel:not(.hidden)');
    await pages[0].click('#giveHostBtn');
    await pages[0].waitForSelector('#giveHostOptions:not(.hidden)');
    await pages[0].evaluate(() => {
      const btns = [...document.querySelectorAll('#giveHostOptions .vote-option')];
      const b = btns.find((x) => x.querySelector('.vote-name')?.textContent.trim() === 'Sam');
      if (b) b.click();
      else throw new Error('no Sam option');
    });

    // Alex loses the host panel button; Sam gains it.
    await pages[0].waitForFunction(() => {
      const b = document.getElementById('hostPanelBtn');
      return b && b.classList.contains('hidden');
    }, { timeout: 5000 });
    check('old host loses the Host Panel button', true);

    await pages[1].waitForFunction(() => {
      const b = document.getElementById('hostPanelBtn');
      return b && !b.classList.contains('hidden');
    }, { timeout: 5000 });
    check('new host gains the Host Panel button', true);

    const logText = await pages[0].$eval('#log', (el) => el.textContent);
    check('table log announces the host change', logText.includes('Sam is now the host.'), logText);
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}\n${err.stack}`);
  } finally {
    await browser.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
