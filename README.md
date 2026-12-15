# Minesweeper Duel

<p align="center">
  <img src="https://img.shields.io/badge/English-4C8DFF?style=for-the-badge" alt="English">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-FF6B6B?style=for-the-badge" alt="简体中文"></a>
</p>

A real-time minesweeper race in your browser: you and a local solver — **DeepBot** — play the same difficulty on two separate random boards. A countdown starts the round, the first side to clear every safe cell wins, and hitting a mine loses immediately.

![Minesweeper Duel](screenshot.png)

Zero dependencies. One Node.js process serves the page and keeps the score.

## Features

- Two boards side by side: you on the left, DeepBot on the right, each with its own timer, flag counter and progress bar.
- Two difficulties and five bot speeds, chosen before a round.
- Swap sides: flip the boards so you play on the right and DeepBot on the left; the score and best-record lines flip with them.
- First click is always safe: mines inside the 3×3 area around it are moved elsewhere, and the first reveal cascades open.
- Classic controls: left-click reveal, right-click flag, double-click a revealed number to chord.
- Chord feedback: a mismatched flag count shakes the cell and shows how many flags the number needs.
- Win, loss, opponent loss and opponent clear screens with times and running records.
- Records persist in `records.json` on the server, so they survive browser restarts and cache clears.
- True Fish mode (真鱼模式): the bot board can be driven by an external local script instead of the AI.
- No build step and no runtime packages.

The interface is in Chinese. Handy labels:

| Chinese | English |
| --- | --- |
| 开始对战 | Start match |
| 难度 | Difficulty |
| 初级 / 中级 | Beginner / Intermediate |
| DeepBot 速度 | DeepBot speed |
| 摸鱼 / 温柔 / 正常 / 敏捷 / 闪电 | Slack / Gentle / Normal / Fast / Lightning |
| 真鱼模式 | True Fish mode |
| 调换左右 | Swap sides |
| 规则 | Rules |
| 再来一局 | Play again |
| 看看棋盘 | View board |

## Quick start

Requirements: Node.js 22 or newer. There are no dependencies to install.

```bash
git clone https://github.com/SDCS-Zyx/minesweeper-duel.git
cd minesweeper-duel
npm start
```

Then open <http://127.0.0.1:18772/> and press **开始对战** (Start match).

To use another port:

```bash
node server.js 4000
# or
MSW_PORT=4000 npm start
```

The server binds to `127.0.0.1` only. Stop it with Ctrl+C.

## How to play

- **Left-click** a hidden cell to reveal it.
- **Right-click** to place or remove a flag.
- **Double-click** a revealed number to open its remaining neighbours. The flags around the number must match the number; otherwise the cell shakes and a hint tells you how many flags are needed.
- The first cell you open is always safe. Mines in its 3×3 neighbourhood are relocated, so the first reveal always opens an area.
- The clock starts after the 3–2–1 countdown. DeepBot gives you a 0.9 s head start.
- **Difficulty** (难度): Beginner 9×9 with 10 mines, Intermediate 16×16 with 40 mines. Pick it before starting.
- **DeepBot speed** (DeepBot 速度): Slack 1100 ms per move, Gentle 650 ms, Normal 430 ms, Fast 280 ms, Lightning 160 ms. Guesses add extra thinking time.
- **Swap sides** (调换左右): put yourself on the right and DeepBot on the left at any time; the score and best-record lines swap too. The setting is remembered.

### Records

Every finished round updates the overall score, the per-difficulty win/loss record, your fastest clear, and DeepBot's fastest clear for the current speed. The server writes them to `records.json` next to `server.js`. The browser keeps a localStorage copy as a cache. Delete `records.json` to reset the scoreboard.

## How DeepBot plays

`ai.js` is a solver that only reads information a human player can see: revealed numbers, flags and hidden cells. It never reads the mine array. Its reasoning runs in four stages:

1. **Direct counting** — if the hidden neighbours of a number contain exactly as many mines as the number, flag them all; if the number already has enough flags, reveal the rest.
2. **Subset deduction** — if constraint A's unknown cells are a subset of constraint B's, subtract the mine counts to learn what B's extra cells must be.
3. **Component enumeration** — group neighbouring constraints into connected components, enumerate every legal mine layout in the component, weight layouts by the number of ways the remaining mines can be placed in the deeper hidden cells, and compute each frontier cell's mine probability. Probability 0 means safe, 1 means mine; otherwise it guesses the lowest-risk cell.
4. **Bounded search** — components larger than 18 cells or 250,000 search nodes fall back to a conservative heuristic, so the page never freezes.

Simulation over 300 beginner boards: **95.3% wins**, 27.8 moves and 0.3 guesses per game on average. Intermediate (150 boards): **83.3% wins**, 113.5 moves on average. It still loses sometimes — that is your opening.

## Speed and average time

`node test-engine.js --sim` estimates the time from the simulated move count:

| Speed | Base delay per move | Beginner average |
| --- | --- | --- |
| Slack (摸鱼) | 1100 ms | ~31 s |
| Gentle (温柔) | 650 ms | ~18 s |
| Normal (正常) | 430 ms | ~12 s |
| Fast (敏捷) | 280 ms | ~8 s |
| Lightning (闪电) | 160 ms | ~5 s |

Intermediate boards need about four times as many moves, so expect roughly four times these times. Pick Slack or Gentle if you want a comfortable race.

## True Fish mode (真鱼模式)

True Fish mode replaces the AI on the right-hand board with commands from an external local process. It is useful for bots, experiments or playing both sides from a script.

1. Tick **真鱼模式** (True Fish mode) before starting a round.
2. The right-hand board stops moving. The page uploads only the visible state — revealed numbers, flags, blanks, timer and progress — and waits for moves.
3. A local process reads the state, decides moves and submits them. The page applies them one at a time, 170 ms apart, and acknowledges each batch through the sequence number.
4. Tick True Fish mode off during a round to hand the board back to the AI immediately.

Mine positions never leave the browser, so an external controller cannot cheat by reading them from the relay.

A small helper is included:

```bash
node manual.js state
node manual.js play "reveal:40,reveal:41,flag:22"
```

`state` prints the current board. `play` submits one or more comma-separated moves and waits until the page has applied them. Set `GAME_URL` if the server is not on the default port.

The UI calls the mode 真鱼模式; the helper file and relay paths keep the neutral name `manual` (`manual.js`, `/api/manual/*`).

### Relay API

The page talks to the server over these endpoints. All of them live on `127.0.0.1` and have no authentication, so do not expose the server to a network. The server accepts only loopback Host headers and same-origin requests, requires `Content-Type: application/json` for writes, and serves only the known web assets (`index.html`, `engine.js`, `ai.js`, `app.js`, `manual.js`).

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/manual/state` | Page → server: publish the visible board state. |
| `GET` | `/api/manual/state` | Controller → server: read the latest state. |
| `GET` | `/api/manual/pending?session=…&baseSeq=…` | Page polls for a batch of moves. |
| `POST` | `/api/manual/move` | Controller submits `{ session, baseSeq, moves }`. |
| `GET` | `/api/health` | Readiness probe. |
| `GET` / `POST` | `/api/records` | Read or replace the score record. |

`moves` is an array of `{ "action": "reveal" | "flag", "idx": <cell index> }`. Cell indices are row-major: `idx = row * cols + col`.

## Project layout

| File | Purpose |
| --- | --- |
| `engine.js` | Pure rules: mine placement, safe first area, reveal cascade, flags, chording, win/loss. |
| `ai.js` | DeepBot's solver; uses only visible information. |
| `app.js` | Page logic: boards, countdown, timer, sound, records, True Fish mode relay. |
| `index.html` | Markup and styles. |
| `server.js` | Static server, records file, True Fish mode relay. |
| `manual.js` | Command-line helper for True Fish mode (implementation name stays `manual`). |
| `test-engine.js` | Engine and solver tests; `--sim` runs simulations. |
| `test-ui-chord.js` | Browser-level chord test driven through the Chrome DevTools Protocol. |

## Tests

```bash
npm test            # 34 engine/solver checks
npm run test:sim    # win rate, moves, guesses and estimated time
```

The UI test needs the game server running and a Chrome or Edge installation:

```bash
# terminal 1
npm start

# terminal 2
npm run test:ui
```

It opens a headless browser, sends real mouse events, and checks that a fast double-click chords, a slow one does not, and a flag-count mismatch shows a hint. Set `CHROME_PATH` if the browser is not in a standard location. The CI workflow runs the engine tests on Node 22 and 24.

## License

MIT. See [LICENSE](LICENSE).
