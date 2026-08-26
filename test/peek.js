// Browser check for the hole-card peek feature: clicking your own cards flips
// them face-down, clicking again reveals them.
//
// Requires:  npm install --no-save puppeteer-core   (uses your installed Chrome)
// Run with:  node test/peek.js                      (server must be running)

const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.URL || 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 30000,
    args: ['--window-size=1500,950', '--disable-gpu'],
  });

  try {
    console.log('\nQoL check — hole-card peek\n');

    const pages = [];
    for (let i = 0; i < 2; i++) {
      const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
      await page.setViewport({ width: 1500, height: 950 });
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#createBtn');
      pages.push(page);
    }

    await pages[0].type('#nameInput', 'Host');
    await pages[0].click('#createBtn');
    await pages[0].waitForSelector('#game:not(.hidden)');
    const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());

    await pages[1].$eval('#nameInput', (el) => (el.value = ''));
    await pages[1].type('#nameInput', 'Guest');
    await pages[1].type('#codeInput', code);
    await pages[1].click('#joinBtn');
    await pages[1].waitForSelector('#game:not(.hidden)');

    await pages[0].waitForFunction(() => document.querySelectorAll('.seat').length === 2, {
      timeout: 8000,
    });
    await pages[0].click('#startBtn');
    await pages[0].waitForFunction(
      () => document.querySelectorAll('.seat.you .seat-cards .card').length === 2,
      { timeout: 8000 }
    );
    await sleep(700); // let the deal slide finish before peeking

    const cardStates = () =>
      pages[0].evaluate(() =>
        [...document.querySelectorAll('.seat.you .seat-cards .card')].map((c) =>
          c.classList.contains('back')
        )
      );

    const before = await cardStates();
    await pages[0].evaluate(() => document.querySelector('.seat.you .seat-cards').click());
    await sleep(500);
    const hidden = await cardStates();

    await pages[0].evaluate(() => document.querySelector('.seat.you .seat-cards').click());
    await sleep(500);
    const shown = await cardStates();

    const ok =
      before.length === 2 && before.every((b) => !b) &&
      hidden.length === 2 && hidden.every((b) => b) &&
      shown.length === 2 && shown.every((b) => !b);

    console.log(`  ${ok ? 'ok  ' : 'FAIL'} face-up on deal: ${JSON.stringify(before)}`);
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} face-down after first click: ${JSON.stringify(hidden)}`);
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} face-up after second click: ${JSON.stringify(shown)}`);

    console.log(ok ? '\nAll checks passed.\n' : '\nCheck(s) failed.\n');
    process.exit(ok ? 0 : 1);
  } catch (err) {
    console.log(`  FAIL unexpected error\n       ${err.message}\n${err.stack}`);
    process.exit(1);
  } finally {
    await browser.close();
  }
})();
