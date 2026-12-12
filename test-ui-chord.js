'use strict';
/*
 * Browser-level test for chord (double-click) behaviour, driven through CDP.
 *
 * Usage: start the game first, then
 *   node test-ui-chord.js
 *
 * Environment:
 *   GAME_URL     game URL      (default http://127.0.0.1:18772/)
 *   CHROME_PATH  browser binary
 *   CDP_PORT     DevTools port (default 9225)
 *
 * Checks three things: a fast double-click opens neighbours, a slow one does
 * not, and a flag-count mismatch shows a hint instead of failing silently.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const GAME_URL = process.env.GAME_URL || 'http://127.0.0.1:18772/';
const CDP_PORT = Number(process.env.CDP_PORT || 9225);
const PROFILE = path.join(os.tmpdir(), 'minesweeper-duel-cdp-' + process.pid + '-' + Date.now());
let chromeChild = null;

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = process.platform === 'win32'
    ? [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (const candidate of candidates) if (candidate && fs.existsSync(candidate)) return candidate;
  return null;
}

const CHROME = findChrome();
if (!CHROME) {
  console.error('Chrome/Edge not found. Set CHROME_PATH to the browser binary.');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJson(urlPath) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + CDP_PORT + urlPath);
      if (r.ok) return await r.json();
    } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('devtools not reachable');
}

(async () => {
  const child = chromeChild = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + PROFILE,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1440,900',
    GAME_URL,
  ], { stdio: 'ignore' });

  let ws, nextId = 1;
  const pending = new Map();
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };

  const page = await (async () => {
    await waitJson('/json/version');
    const target = new URL(GAME_URL);
    for (let i = 0; i < 40; i++) {
      const list = await waitJson('/json/list');
      const p = list.find((t) => {
        if (t.type !== 'page') return false;
        try { return new URL(t.url).host === target.host; } catch (e) { return false; }
      });
      if (p) return p;
      await sleep(250);
    }
    throw new Error('game page not found');
  })();

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(800);

  const results = [];
  const check = (name, cond, detail) => {
    results.push({ name, ok: !!cond, detail });
    console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  };

  // Setup: stop the bot, start a round, reveal one cell, then find a revealed
  // number with at least one hidden neighbour that is safe.
  const setup = await evaluate(`(() => {
    const B = window.__battle, st = B.state;
    B.setManual(true);
    B.startRound();
    clearTimeout(st.fishTimer); clearTimeout(st.goTimer);
    st.phase = 'playing'; st.manual = true;
    document.getElementById('overlay').classList.add('hidden');
    st.you.board.firstClick = false;
    B.click(40);
    const b = st.you.board;
    const nb = (i) => {
      const c = i % b.cols, r = (i - c) / b.cols, out = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const y = r + dy, x = c + dx;
        if (y < 0 || y >= b.rows || x < 0 || x >= b.cols) continue;
        out.push(y * b.cols + x);
      }
      return out;
    };
    let target = -1;
    for (let i = 0; i < b.mines.length; i++) {
      if (!b.revealed[i] || !b.adj[i]) continue;
      const hidden = nb(i).filter((j) => !b.revealed[j] && !b.flags[j]);
      if (hidden.length >= 1 && hidden.some((j) => !b.mines[j])) { target = i; break; }
    }
    if (target < 0) return { error: 'no suitable number cell' };
    const cell = st.you.cells[target];
    const rect = cell.getBoundingClientRect();
    return {
      idx: target,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      revealedSafe: b.revealedSafe,
      need: b.adj[target],
      cellClass: cell.className,
    };
  })()`);
  if (setup.error) throw new Error(setup.error);
  console.log('target cell', JSON.stringify(setup));


  const clickAt = async (x, y, clickCount) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
  };

  // 1) Flags match the number + fast double-click -> should open neighbours.
  const flagged = await evaluate(`(() => {
    const B = window.__battle, b = B.state.you.board, i = ${setup.idx};
    const c = i % b.cols, r = (i - c) / b.cols;
    let flags = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const y = r + dy, x = c + dx;
      if (y < 0 || y >= b.rows || x < 0 || x >= b.cols) continue;
      const j = y * b.cols + x;
      if (b.mines[j]) { b.flags[j] = 1; flags++; }
    }
    return { flags, need: b.adj[i] };
  })()`);
  check('flags match the number', flagged.flags === flagged.need, 'flags=' + flagged.flags + ' need=' + flagged.need);

  const before1 = await evaluate('window.__battle.state.you.board.revealedSafe');
  await clickAt(setup.x, setup.y, 1);
  await sleep(70);
  await clickAt(setup.x, setup.y, 2);
  await sleep(250);
  const after1 = await evaluate('window.__battle.state.you.board.revealedSafe');
  check('fast double-click opens neighbours', after1 > before1, before1 + ' -> ' + after1);

  // 2) Slow double-click (>450ms) -> should not chord.
  const before2 = await evaluate('window.__battle.state.you.board.revealedSafe');
  await clickAt(setup.x, setup.y - 200 > 0 ? setup.y : setup.y, 1);
  await sleep(700);
  await clickAt(setup.x, setup.y, 1);
  await sleep(250);
  const after2 = await evaluate('window.__battle.state.you.board.revealedSafe');
  check('slow double-click does not chord', after2 === before2, before2 + ' -> ' + after2);

  // 3) Flag count mismatch + fast double-click -> no chord, but a hint appears.
  const mismatch = await evaluate(`(() => {
    const B = window.__battle, b = B.state.you.board, i = ${setup.idx};
    const c = i % b.cols, r = (i - c) / b.cols;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const y = r + dy, x = c + dx;
      if (y < 0 || y >= b.rows || x < 0 || x >= b.cols) continue;
      b.flags[y * b.cols + x] = 0;
    }
    return { need: b.adj[i], hidden: 1 };
  })()`);
  const before3 = await evaluate('window.__battle.state.you.board.revealedSafe');
  await evaluate("document.getElementById('tickerText').textContent = '';");
  await sleep(600);
  await clickAt(setup.x, setup.y, 1);
  await sleep(70);
  await clickAt(setup.x, setup.y, 2);
  await sleep(250);
  const after3 = await evaluate('window.__battle.state.you.board.revealedSafe');
  const tickerText = await evaluate("document.getElementById('tickerText').textContent");
  check('mismatched flags do not chord', after3 === before3, before3 + ' -> ' + after3);
  check('mismatched flags show a hint', /对不上/.test(tickerText), String(tickerText).slice(0, 60));

  const err = await evaluate('window.__battle.lastError');
  check('no page JS errors', !err, err || 'none');

  const failed = results.filter((r) => !r.ok).length;
  console.log('\n结果：' + (results.length - failed) + ' 过 / ' + failed + ' 败');

  try { ws.close(); } catch (e) { /* ignore */ }
  child.kill();
  await sleep(400);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('测试崩了：' + e.message);
  try { if (chromeChild) chromeChild.kill(); } catch (e2) { /* ignore */ }
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
  process.exit(2);
});
