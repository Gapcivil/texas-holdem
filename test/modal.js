// Checks the leave-confirmation modal: it intercepts the Leave button, is white,
// has a red confirm and a text-style back option, and can be dismissed.
//
// Run with: node test/modal.js   (server must be running)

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

const rgb = (s) => (s.match(/\d+/g) || []).slice(0, 3).map(Number);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 30000,
    args: ['--window-size=1400,900', '--disable-gpu'],
  });

  try {
    console.log('\nLeave-confirmation modal');

    const page = (await browser.pages())[0];
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#createBtn');

    await page.type('#nameInput', 'Alex');
    await page.click('#createBtn');
    await page.waitForSelector('#game:not(.hidden)');

    const hidden = await page.$eval('#leaveModal', (el) => el.classList.contains('hidden'));
    check('modal starts hidden', hidden);

    // Clicking Leave must open the dialog, not navigate away.
    await page.click('#leaveBtn');
    await page.waitForSelector('#leaveModal:not(.hidden)', { timeout: 3000 });
    check('Leave opens the confirmation instead of leaving', true);
    check('still on the table page', page.url().includes('/t/'), page.url());

    const style = await page.evaluate(() => {
      const modal = document.querySelector('.modal');
      const confirm = document.querySelector('#confirmLeaveBtn');
      const back = document.querySelector('#cancelLeaveBtn');
      const cs = getComputedStyle;
      return {
        title: document.querySelector('#leaveTitle').textContent,
        modalBg: cs(modal).backgroundColor,
        modalColor: cs(modal).color,
        confirmBg: cs(confirm).backgroundColor,
        confirmColor: cs(confirm).color,
        backBg: cs(back).backgroundColor,
        backBorder: cs(back).borderStyle,
      };
    });

    console.log(`       title: "${style.title}"`);
    console.log(`       modal bg ${style.modalBg} · confirm bg ${style.confirmBg}`);

    const [mr, mg, mb] = rgb(style.modalBg);
    check('popup is white', mr > 248 && mg > 248 && mb > 248, style.modalBg);

    const [tr, tg, tb] = rgb(style.modalColor);
    check('popup text is dark (readable on white)', tr + tg + tb < 260, style.modalColor);

    const [cr, cg, cb] = rgb(style.confirmBg);
    check('leave button is red', cr > 150 && cr > cg + 80 && cr > cb + 80, style.confirmBg);

    check('asks for confirmation', /are you sure/i.test(style.title), style.title);
    check(
      'back option is plain text, not a button',
      rgb(style.backBg)[3] === undefined && style.backBorder === 'none' &&
        (style.backBg === 'rgba(0, 0, 0, 0)' || style.backBg === 'transparent'),
      `bg ${style.backBg}, border ${style.backBorder}`
    );

    // Back out and confirm we're still seated.
    await page.click('#cancelLeaveBtn');
    await page.waitForSelector('#leaveModal.hidden', { timeout: 3000 });
    check('back option dismisses the popup', true);
    check('still seated after backing out', await page.$('#game:not(.hidden)') !== null);

    // Escape should also dismiss.
    await page.click('#leaveBtn');
    await page.waitForSelector('#leaveModal:not(.hidden)', { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#leaveModal.hidden', { timeout: 3000 });
    check('Escape dismisses the popup', true);

    // Confirming actually leaves.
    await page.click('#leaveBtn');
    await page.waitForSelector('#leaveModal:not(.hidden)', { timeout: 3000 });
    await page.click('#confirmLeaveBtn');
    await page.waitForFunction(() => !location.pathname.startsWith('/t/'), { timeout: 5000 });
    await page.waitForSelector('#lobby:not(.hidden)', { timeout: 5000 });
    check('confirming returns to the lobby', true);
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}`);
  } finally {
    await browser.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
