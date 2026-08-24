// Verifies the rectangular seating chart for every supported player count:
//   a = top    b = right    c = bottom    d = left
// and that the viewer is always on side c while clockwise order is preserved.
//
// Run with: node test/seating.js   (server must be running)

const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.URL || 'http://localhost:3000';

const EXPECTED = {
  2: { a: 1, c: 1 },
  3: { a: 1, c: 1, d: 1 },
  4: { a: 1, b: 1, c: 1, d: 1 },
  5: { a: 2, b: 1, c: 1, d: 1 },
  6: { a: 2, b: 1, c: 2, d: 1 },
};

let failures = 0;
const check = (label, condition, detail = '') => {
  if (condition) console.log(`    ok   ${label}`);
  else {
    failures++;
    console.log(`    FAIL ${label}${detail ? `\n         ${detail}` : ''}`);
  }
};

async function seatTable(browser, seats) {
  const pages = [];
  for (let i = 0; i < seats; i++) {
    const page = i === 0 ? (await browser.pages())[0] : await browser.newPage();
    await page.setViewport({ width: 1500, height: 950 });
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#createBtn');
    pages.push(page);
  }

  await pages[0].bringToFront();
  await pages[0].$eval('#nameInput', (el) => (el.value = ''));
  await pages[0].type('#nameInput', 'Me');
  await pages[0].click('#createBtn');
  await pages[0].waitForSelector('#game:not(.hidden)');
  const code = await pages[0].$eval('#roomCode', (el) => el.textContent.trim());

  for (let i = 1; i < seats; i++) {
    await pages[i].bringToFront();
    await pages[i].$eval('#nameInput', (el) => (el.value = ''));
    await pages[i].type('#nameInput', `P${i}`);
    await pages[i].type('#codeInput', code);
    await pages[i].click('#joinBtn');
    await pages[i].waitForSelector('#game:not(.hidden)');
  }

  await pages[0].bringToFront();
  await pages[0].waitForFunction(
    (n) => document.querySelectorAll('.seat').length === n,
    { timeout: 8000 },
    seats
  );
  return { pages, code };
}

async function readSeats(page) {
  return page.evaluate(() => {
    const felt = document.querySelector('.felt').getBoundingClientRect();
    return {
      felt: {
        left: felt.left, right: felt.right, top: felt.top, bottom: felt.bottom,
        w: felt.width, h: felt.height,
      },
      seats: [...document.querySelectorAll('.seat')].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.querySelector('.seat-name')?.textContent.trim() ?? '?',
          side: el.dataset.side,
          isYou: el.classList.contains('you'),
          cx: r.left + r.width / 2,
          cy: r.top + r.height / 2,
          clipped: r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight,
        };
      }),
    };
  });
}

(async () => {
  console.log('\nRectangular seating chart');

  for (const seats of [2, 3, 4, 5, 6]) {
    const browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      protocolTimeout: 30000,
      args: ['--window-size=1500,950', '--disable-gpu'],
    });

    try {
      console.log(`\n  ${seats} players`);
      const { pages } = await seatTable(browser, seats);
      const { felt, data } = { felt: null, data: null };
      const layout = await readSeats(pages[0]);

      // --- side distribution matches the spec ---
      const counts = {};
      for (const s of layout.seats) counts[s.side] = (counts[s.side] || 0) + 1;
      const expected = EXPECTED[seats];
      const norm = (o) =>
        Object.keys(o).sort().map((k) => `${k}:${o[k]}`).join(' ');
      check(
        `sides match spec (${norm(expected)})`,
        norm(counts) === norm(expected),
        `got ${norm(counts)}`
      );

      // --- the viewer is on side c ---
      const you = layout.seats.find((s) => s.isYou);
      check('you are seated on side c', you?.side === 'c', `you are on side ${you?.side}`);

      // --- each seat actually sits on the edge it claims ---
      const tol = 4;
      const onEdge = layout.seats.every((s) => {
        if (s.side === 'a') return Math.abs(s.cy - layout.felt.top) < tol;
        if (s.side === 'c') return Math.abs(s.cy - layout.felt.bottom) < tol;
        if (s.side === 'b') return Math.abs(s.cx - layout.felt.right) < tol;
        return Math.abs(s.cx - layout.felt.left) < tol;
      });
      check('every seat sits on its named edge', onEdge);

      // --- midpoint vs evenly spaced ---
      for (const side of ['a', 'b', 'c', 'd']) {
        const on = layout.seats.filter((s) => s.side === side);
        if (!on.length) continue;
        const along = side === 'a' || side === 'c'
          ? on.map((s) => (s.cx - layout.felt.left) / layout.felt.w)
          : on.map((s) => (s.cy - layout.felt.top) / layout.felt.h);
        along.sort((x, y) => x - y);
        if (on.length === 1) {
          check(`side ${side}: single player at the midpoint`,
            Math.abs(along[0] - 0.5) < 0.02, `at ${along[0].toFixed(3)}`);
        } else {
          check(`side ${side}: two players evenly spaced at 1/3 and 2/3`,
            Math.abs(along[0] - 1 / 3) < 0.02 && Math.abs(along[1] - 2 / 3) < 0.02,
            `at ${along.map((v) => v.toFixed(3)).join(', ')}`);
        }
      }

      check('no seat is clipped off-screen', layout.seats.every((s) => !s.clipped));

      // --- clockwise order is preserved from every player's point of view ---
      // Each client renders the same ring rotated; the sequence of names read
      // clockwise must be identical no matter who is looking.
      const ORDER = { a: 0, b: 1, c: 2, d: 3 };
      // The position along a side must be normalised to 0..1 before it's added
      // to the side's rank, or raw pixel values dominate and scramble the ring.
      const ring = (l) =>
        l.seats
          .map((s) => {
            const t =
              s.side === 'a' ? (s.cx - l.felt.left) / l.felt.w
              : s.side === 'b' ? (s.cy - l.felt.top) / l.felt.h
              : s.side === 'c' ? (l.felt.right - s.cx) / l.felt.w
              : (l.felt.bottom - s.cy) / l.felt.h;
            return { ...s, key: ORDER[s.side] + t };
          })
          .sort((x, y) => x.key - y.key)
          .map((s) => s.name.replace(' (you)', ''));

      const mine = ring(layout);
      let consistent = true;
      let detail = '';
      for (let i = 1; i < pages.length; i++) {
        const theirs = ring(await readSeats(pages[i]));
        // Same cycle, possibly rotated.
        const rotations = theirs.map((_, k) => theirs.slice(k).concat(theirs.slice(0, k)).join(','));
        if (!rotations.includes(mine.join(','))) {
          consistent = false;
          detail = `me: ${mine.join(',')} | P${i}: ${theirs.join(',')}`;
          break;
        }
      }
      check('clockwise order is the same for every player', consistent, detail);
      console.log(`         clockwise: ${mine.join(' -> ')}`);
    } catch (err) {
      failures++;
      console.log(`    FAIL unexpected error\n         ${err.message}`);
    } finally {
      await browser.close();
    }
  }

  console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
