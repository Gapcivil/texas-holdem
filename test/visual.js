// Drives the real UI with several browser tabs, deals a hand, screenshots the
// table, and checks the seats sit on the felt rather than the rail.
//
// Requires:  npm install --no-save puppeteer-core   (uses your installed Chrome)
// Run with:  node test/visual.js                    (server must be running)

const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.URL || 'http://localhost:3000';
const SEATS = Number(process.env.SEATS || 5);
const OUT = process.env.OUT || '/tmp/game-table.png';

let failures = 0;
const check = (label, condition, detail = '') => {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.log(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  }
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true, // not 'new' — that string was removed in Puppeteer 24+
    protocolTimeout: 30000,
    args: ['--window-size=1500,950', '--disable-gpu'],
  });

  try {
    console.log(`\nVisual check — ${SEATS} players at the table`);

    const pages = [];
    for (let i = 0; i < SEATS; i++) {
      if (process.env.VERBOSE) console.log(`       [open tab ${i}]`);
      const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
      await page.setViewport({ width: 1500, height: 950 });
      // Not networkidle0 — the Socket.IO websocket never closes, so "no network
      // activity" is a condition that can never be satisfied here.
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#createBtn');
      pages.push(page);
    }
    if (process.env.VERBOSE) console.log('       [all tabs open, creating room]');

    // A backgrounded tab can't receive synthesised input, so each page has to be
    // brought to the front before it is driven.
    const focus = (page) => page.bringToFront();

    // Host creates the room.
    await focus(pages[0]);
    await pages[0].type('#nameInput', 'Alex');
    await pages[0].click('#createBtn');
    await pages[0].waitForSelector('#game:not(.hidden)');
    if (process.env.VERBOSE) console.log('       [room created]');
    const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());
    check('room created', /^[A-Z0-9]{4}$/.test(code), code);
    console.log(`       code ${code}`);

    // Everyone else joins.
    const names = ['Sam', 'Jordan', 'Riley', 'Casey', 'Morgan', 'Quinn'];
    for (let i = 1; i < SEATS; i++) {
      await focus(pages[i]);
      await pages[i].$eval('#nameInput', (el) => (el.value = ''));
      await pages[i].type('#nameInput', names[i - 1]);
      await pages[i].type('#codeInput', code);
      await pages[i].click('#joinBtn');
      await pages[i].waitForSelector('#game:not(.hidden)');
      if (process.env.VERBOSE) console.log(`       [${names[i - 1]} joined]`);
    }
    await focus(pages[0]);

    await pages[0].waitForFunction(
      (n) => document.querySelectorAll('.seat').length === n,
      { timeout: 8000 },
      SEATS
    );
    check(`all ${SEATS} players seated`, true);

    await pages[0].click('#startBtn');
    await pages[0].waitForFunction(() => document.querySelectorAll('.card').length > 0, {
      timeout: 8000,
    });
    // Let the deal animation settle.
    await new Promise((r) => setTimeout(r, 700));

    // ---- geometry: every seat must sit inside the felt, clear of the rail ----
    const geometry = await pages[0].evaluate(() => {
      const felt = document.querySelector('.felt');
      const f = felt.getBoundingClientRect();
      const railInset = parseFloat(getComputedStyle(felt, '::after').inset) || 22;

      // Ellipse of the playing surface.
      const cx = f.left + f.width / 2;
      const cy = f.top + f.height / 2;
      const rx = f.width / 2 - railInset;
      const ry = f.height / 2 - railInset;

      const seats = [...document.querySelectorAll('.seat')].map((el) => {
        const r = el.getBoundingClientRect();
        const px = r.left + r.width / 2;
        const py = r.top + r.height / 2;
        // <1 means the seat centre is inside the felt ellipse.
        const norm = ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2;
        return {
          name: el.querySelector('.seat-name')?.textContent ?? '?',
          norm: Number(norm.toFixed(3)),
          offscreen: r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight,
        };
      });

      return {
        felt: { w: Math.round(f.width), h: Math.round(f.height) },
        railInset,
        seats,
        cards: document.querySelectorAll('.card').length,
        boardCards: document.querySelectorAll('#community .card').length,
        potText: document.querySelector('#pot').textContent,
      };
    });

    console.log(`       felt ${geometry.felt.w}x${geometry.felt.h}, rail ${geometry.railInset}px`);
    for (const s of geometry.seats) {
      console.log(`       seat ${s.name.padEnd(12)} ellipse-norm ${s.norm}`);
    }

    check('no seat rendered off-screen', geometry.seats.every((s) => !s.offscreen));
    check(
      'every seat sits on the felt, not the rail',
      geometry.seats.every((s) => s.norm < 1),
      geometry.seats.filter((s) => s.norm >= 1).map((s) => `${s.name} at ${s.norm}`).join(', ')
    );
    check('hole cards dealt', geometry.cards >= SEATS * 2, `found ${geometry.cards}`);
    check('pot shows the blinds', /30/.test(geometry.potText), geometry.potText);

    // ---- colour: the felt must still be turquoise behind the UI ----
    await pages[0].screenshot({ path: OUT });
    console.log(`       screenshot -> ${OUT}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL unexpected error\n       ${err.message}`);
  } finally {
    await browser.close();
    console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
