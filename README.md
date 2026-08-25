# Texas Hold'em

Multiplayer no-limit Texas Hold'em. One player creates a table, gets a 4-character
code, and shares the link — everyone else joins from their own browser.

- **2,000** starting chips, **2–6** players per table
- Blinds start at **10/20** and **double** on a schedule that depends on table size:
  heads-up every 10 hands, 3–4 players every 2 rounds, 5–6 players every round →
  10/20 → 20/40 → 40/80 → 80/160 → 160/320 → …
- Rectangular table with fixed seating sides (see below)
- Real hand evaluation (all 21 five-card combinations out of seven)
- Proper **side pots** when players are all in for different amounts
- 45-second action clock, then you're auto-checked or auto-folded
- Server-authoritative: your hole cards are never sent to anyone else's browser

## Seating

The table has four named sides — **a** top/north, **b** right/east, **c**
bottom/south, **d** left/west. Clockwise runs `a → b → c → d`.

| Players | a | b | c | d |
|:--|:-:|:-:|:-:|:-:|
| 2 | 1 | – | 1 | – |
| 3 | 1 | – | 1 | 1 |
| 4 | 1 | 1 | 1 | 1 |
| 5 | 2 | 1 | 1 | 1 |
| 6 | 2 | 1 | 2 | 1 |

A side with one player seats them at its midpoint; a side with two spaces them
evenly at 1/3 and 2/3.

**You are always on side c.** Each client rotates the ring so the viewer sits at
the bottom, which means the same table looks different to each player — but the
clockwise order, the button, and the blinds are identical for everyone.
`npm run test:seating` asserts exactly that.

### Blind levels

The level rises after a fixed number of hands that depends on the number of
funded players when the level began (so a bust mid-level never shortens the
lap): **heads-up every 10 hands, 3–4 players every 2 button rotations, 5–6
players every rotation**. The dealer, small-blind, and big-blind roles are
marked on the table — a white **D** coin for the button and white circles for
**Small Blind** / **Big Blind** — and the seat whose turn it is gets a green
ring.

## Run it locally

```bash
npm install
npm start
```

Open <http://localhost:3000>.

To test multiplayer on one machine, just open a second tab — each tab opens its
own WebSocket and counts as a separate player. Create a room in one, copy the
code, join from the other. (Both tabs pre-fill the same saved name, so change it
in the second one.)

`npm run dev` restarts on file changes.

## Tests

```bash
npm test             # hand evaluator + ~7,200 randomly-played hands, checks chips balance
npm run test:e2e     # real websocket clients
npm run test:visual  # drives 5 browser tabs, deals a hand, checks table geometry
```

The last two need the server running plus a dev dependency:

```bash
npm install --no-save socket.io-client puppeteer-core
```

The smoke test's key invariant is chip conservation — after every hand, the sum
of all stacks must exactly equal what was on the table at the start. That's what
catches side-pot and rounding bugs.

`test:visual` opens real Chrome tabs, seats five players, deals, and then asserts
every seat's centre falls inside the felt ellipse rather than on the rail. It
writes a screenshot to `/tmp/game-table.png`.

## Table design

`public/preview.html` renders the board and background on their own — no seats,
text, or chips — using the same `style.css` as the game. Useful for tuning the
felt without dealing a hand. Open <http://localhost:3000/preview.html>.

The knobs are all custom properties at the top of `public/style.css`:
`--felt-1/2/3` (turquoise surface), `--rail-1/2/3` (the dark border gradient),
and `--glow` (edge bloom).

> The rail is painted on `.felt` itself and the playing surface by `.felt::after`,
> inset to leave the rail showing. Don't move the rail to a `z-index: -1`
> `::before` — a negative-index child still paints above its parent's own
> background, which silently hides the felt entirely.

## Deploy so friends can join

Any host that supports long-lived WebSocket connections works. The app reads
`process.env.PORT`, so most platforms need no configuration at all.

### Render (free tier)

1. Push this folder to a GitHub repo
2. [render.com](https://render.com) → **New → Web Service** → pick the repo
3. Build command `npm install`, start command `npm start`
4. Deploy, then share `https://your-app.onrender.com`

> The free tier sleeps after ~15 minutes idle. The first visit takes ~30 seconds
> to wake, and sleeping wipes all in-memory rooms.

### Railway / Fly.io

```bash
# Railway
npm i -g @railway/cli && railway init && railway up

# Fly.io
fly launch      # accept the detected Node app, say no to a database
fly deploy
```

### Quick test without deploying

```bash
npx localtunnel --port 3000
```

Gives you a temporary public URL pointing at your laptop. Fine for one evening —
it dies when you close the terminal.

## How it fits together

```
server.js               Express + Socket.IO, room registry, per-player state broadcast
src/game.js             Room class: betting rounds, blinds, side pots, showdown, timers
src/handEvaluator.js    Best-five-of-seven scoring and hand names
src/deck.js             Deck build + crypto-random Fisher-Yates shuffle
public/index.html       Lobby and table markup
public/client.js        Renders state, sends actions
public/style.css        Felt, cards, seats
test/                   Smoke and end-to-end tests
```

### Why the server holds everything

Poker is a hidden-information game, so the browser can never be trusted with the
deck. The server deals, and `Room.getStateFor(viewerId)` builds a **separate
payload per player** — every other player's hole cards are replaced with `'back'`
before the message leaves the process. Opening DevTools shows you nothing you
aren't entitled to see.

Every action is re-validated server-side too: whose turn it is, whether a check
is legal, whether a raise clears the minimum. The client's buttons are a
convenience, not the rules.

### Rooms

Rooms live in a plain `Map` in memory, keyed by code. Codes are drawn from a
32-character alphabet with `0/O/1/I` removed so they survive being read aloud.
A room is deleted as soon as its last player leaves.

## Known limitations

These are all deliberate scope cuts, not bugs:

- **Restarting the server clears every table.** State is in memory only. Adding
  Redis or SQLite would fix this and also let you run more than one instance.
- **No reconnection.** Refreshing the page makes you a new player; mid-hand you
  get folded and your chips stay in the pot. Fixing this means issuing a session
  token and reclaiming the seat on reconnect instead of keying players by socket id.
- **No rebuys.** Bust out and you sit out until the host resets chips from the lobby.
- **All hands are revealed at showdown**, rather than following casino mucking rules.
- **Play money only.** Real-money gambling is heavily regulated — don't.
