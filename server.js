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

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); }
    });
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
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/health') {
    json(res, 200, { ok: true, name: 'minesweeper-duel', port: PORT });
    return;
  }

  if (url.pathname === '/api/records' && req.method === 'GET') {
    json(res, 200, { ok: true, records: readRecords() });
    return;
  }

  if (url.pathname === '/api/records' && req.method === 'POST') {
    const body = await readBody(req);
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
    const body = await readBody(req);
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
    const body = await readBody(req);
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

  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
});

server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (e) { /* 忽略 */ } });
server.listen(PORT, '127.0.0.1', () => {
  console.log('minesweeper-duel on http://127.0.0.1:' + PORT);
});
