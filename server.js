'use strict';
/*
 * 扫雷对战 · 本地静态服务（无外部依赖）
 * 跑法：node server.js [端口]；浏览器打开 http://127.0.0.1:<端口>
 * 只绑 127.0.0.1，外面连不进来。
 *
 * 真鱼模式：页面把「DeepBot 棋盘上看得见的状态」发到 /api/manual/state，
 * 外部控制脚本从 /api/manual/pending 取待执行的命令，一步一落。
 * 雷的位置不会经过这个中继。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || process.env.MSW_PORT || 18772);
const ROOT = __dirname;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

// Only these files are served; everything else in the repository (including
// .git, records.json and test files) stays private.
const STATIC_FILES = new Set(['/index.html', '/engine.js', '/ai.js', '/app.js', '/manual.js']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MAX_BODY_BYTES = 1024 * 1024;

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function isTrustedRequest(req) {
  const hostHeader = req.headers.host;
  if (typeof hostHeader !== 'string' || hostHeader === '') return false;
  let host;
  try { host = new URL('http://' + hostHeader); } catch (e) { return false; }
  if (!LOOPBACK_HOSTS.has(host.hostname.toLowerCase())) return false;
  const hostPort = host.port || '80';
  if (hostPort !== String(PORT)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string') {
    let originUrl;
    try { originUrl = new URL(origin); } catch (e) { return false; }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
    if (originUrl.host.toLowerCase() !== host.host.toLowerCase()) return false;
  }
  return true;
}

function isJsonRequest(req) {
  const type = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  return type === 'application/json';
}

function readBody(req, res) {
  return new Promise((resolve) => {
    let data = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on('data', (c) => {
      if (settled) return;
      data += c;
      if (Buffer.byteLength(data, 'utf8') > MAX_BODY_BYTES) {
        res.writeHead(413, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Connection': 'close',
        });
        res.end(JSON.stringify({ ok: false, error: 'payload-too-large' }));
        req.destroy();
        finish(null);
      }
    });
    req.on('end', () => {
      if (settled) return;
      try { finish(JSON.parse(data || '{}')); } catch (e) { finish({}); }
    });
    req.on('error', () => finish(null));
  });
}

// ── 战绩记录：落盘到本目录的 records.json ──
const RECORDS_PATH = path.join(ROOT, 'records.json');

function readRecords() {
  try {
    const raw = fs.readFileSync(RECORDS_PATH, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch (e) {
    return null;
  }
}

function writeRecords(records) {
  const tmp = RECORDS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmp, RECORDS_PATH);
}

// ── 真鱼模式中继状态（进程内，不落盘） ──
const manual = {
  session: null, // 页面每开一局生成的随机会话 id
  state: null,   // 页面最近一次发来的可见棋盘状态
  pending: null, // 外部提交、等页面执行的一批命令
};

function resetManualSession(session) {
  if (manual.session !== session) {
    manual.session = session;
    manual.state = null;
    manual.pending = null;
  }
}

const server = http.createServer(async (req, res) => {
  if (!isTrustedRequest(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('forbidden');
    return;
  }
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('bad request');
    return;
  }

  if (url.pathname === '/api/health') {
    json(res, 200, { ok: true, name: 'minesweeper-duel', port: PORT });
    return;
  }

  if (url.pathname === '/api/records' && req.method === 'GET') {
    json(res, 200, { ok: true, records: readRecords() });
    return;
  }

  if (url.pathname === '/api/records' && req.method === 'POST') {
    if (!isJsonRequest(req)) { json(res, 415, { ok: false, error: 'json-only' }); return; }
    const body = await readBody(req, res);
    if (body === null) return;
    const records = body && body.records;
    if (!records || typeof records !== 'object' || Array.isArray(records)) {
      json(res, 400, { ok: false, error: 'bad-records' });
      return;
    }
    try {
      writeRecords(records);
      json(res, 200, { ok: true });
    } catch (e) {
      json(res, 500, { ok: false, error: 'write-failed' });
    }
    return;
  }

  // 页面 → 服务：把 DeepBot 棋盘的可见状态放上来
  if (url.pathname === '/api/manual/state' && req.method === 'POST') {
    if (!isJsonRequest(req)) { json(res, 415, { ok: false, error: 'json-only' }); return; }
    const body = await readBody(req, res);
    if (body === null) return;
    const session = String(body.session || '');
    if (!/^[a-z0-9-]{4,64}$/i.test(session)) { json(res, 400, { ok: false, error: 'bad-session' }); return; }
    resetManualSession(session);
    const revealed = Array.isArray(body.revealed)
      ? body.revealed.slice(0, 400).map((x) => {
        if (!Array.isArray(x) || x.length < 2) return null;
        const i = Number(x[0]);
        const n = Number(x[1]);
        return Number.isInteger(i) && Number.isInteger(n) ? [i, n] : null;
      }).filter(Boolean)
      : [];
    const flags = Array.isArray(body.flags)
      ? body.flags.slice(0, 400).map(Number).filter(Number.isInteger)
      : [];
    manual.state = {
      session,
      seq: Number(body.seq) || 0,
      phase: String(body.phase || ''),
      elapsedMs: Number(body.elapsedMs) || 0,
      youPct: Number(body.youPct) || 0,
      cols: Number(body.cols) || 0,
      rows: Number(body.rows) || 0,
      mineCount: Number(body.mineCount) || 0,
      revealed,
      flags,
      over: !!body.over,
      won: !!body.won,
      lost: !!body.lost,
      exploded: Number.isInteger(Number(body.exploded)) ? Number(body.exploded) : -1,
      updatedAt: Date.now(),
    };
    json(res, 200, { ok: true });
    return;
  }

  // 外部脚本 → 服务：读取最近状态
  if (url.pathname === '/api/manual/state' && req.method === 'GET') {
    json(res, 200, { ok: true, state: manual.state, pending: !!manual.pending });
    return;
  }

  // 页面轮询：取外部提交、还没执行的一批命令
  if (url.pathname === '/api/manual/pending' && req.method === 'GET') {
    const session = url.searchParams.get('session') || '';
    const baseSeq = Number(url.searchParams.get('baseSeq'));
    if (!manual.session || session !== manual.session || !manual.pending) {
      json(res, 200, { ok: true, move: null });
      return;
    }
    if (manual.pending.baseSeq !== baseSeq) {
      manual.pending = null;
      json(res, 200, { ok: true, move: null, stale: true });
      return;
    }
    const moves = manual.pending.moves;
    manual.pending = null;
    json(res, 200, { ok: true, move: moves });
    return;
  }

  // 控制脚本 → 服务：提交一批命令（页面按 seq 对齐后落子）
  if (url.pathname === '/api/manual/move' && req.method === 'POST') {
    if (!isJsonRequest(req)) { json(res, 415, { ok: false, error: 'json-only' }); return; }
    const body = await readBody(req, res);
    if (body === null) return;
    const session = String(body.session || '');
    if (!manual.session || session !== manual.session) { json(res, 409, { ok: false, error: 'no-session' }); return; }
    if (manual.pending) { json(res, 409, { ok: false, error: 'busy' }); return; }
    const raw = Array.isArray(body.moves) ? body.moves : [];
    const moves = [];
    for (const m of raw.slice(0, 50)) {
      if (!m) continue;
      const idx = Number(m.idx);
      if (!Number.isInteger(idx) || idx < 0) continue;
      moves.push({ action: m.action === 'flag' ? 'flag' : 'reveal', idx });
    }
    if (!moves.length) { json(res, 400, { ok: false, error: 'empty' }); return; }
    manual.pending = { baseSeq: Number(body.baseSeq) || 0, moves, at: Date.now() };
    json(res, 200, { ok: true, queued: moves.length });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('method not allowed');
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('bad request');
    return;
  }
  if (rel === '/') rel = '/index.html';
  if (!STATIC_FILES.has(rel)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('not found');
    return;
  }
  const file = path.join(ROOT, rel);
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
});

server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (e) { /* 忽略 */ } });
server.listen(PORT, '127.0.0.1', () => {
  console.log('minesweeper-duel on http://127.0.0.1:' + PORT);
});
