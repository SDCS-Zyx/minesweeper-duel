'use strict';
/*
 * Security regression tests for the local HTTP server:
 * - rejects foreign Host headers and cross-origin requests
 * - requires JSON for API writes
 * - serves only the known web assets (no .git / records / source files)
 * - survives malformed percent-encoding with a 400
 */
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const ASSETS = ['server.js', 'index.html', 'engine.js', 'ai.js', 'app.js', 'manual.js'];

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function request(port, urlPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(body, 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: '127.0.0.1:' + port,
        ...headers,
        ...(payload === null ? {} : { 'Content-Length': payload.length }),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minesweeper-duel-server-test-'));
  let child = null;
  try {
    for (const name of ASSETS) fs.copyFileSync(path.join(ROOT, name), path.join(workDir, name));
    fs.mkdirSync(path.join(workDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(workDir, '.git', 'config'), '[remote "origin"]\n\turl = secret\n');
    const port = await freePort();
    child = spawn(process.execPath, ['server.js', String(port)], {
      cwd: workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server did not start')), 5000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('minesweeper-duel on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error('server exited early: ' + code));
      });
    });

    let res = await request(port, '/api/health');
    expect(res.status === 200, 'loopback Host should be accepted');

    res = await request(port, '/api/health', { headers: { Host: 'evil.example' } });
    expect(res.status === 403, 'foreign Host should be rejected, got ' + res.status);

    res = await request(port, '/api/health', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    expect(res.status === 403, 'cross-site fetch should be rejected, got ' + res.status);

    const crossOrigin = await request(port, '/api/records', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: { overall: { win: 999, loss: 0 } } }),
    });
    expect(crossOrigin.status === 403, 'cross-origin POST should be rejected, got ' + crossOrigin.status);

    const plainText = await request(port, '/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ records: { overall: { win: 999, loss: 0 } } }),
    });
    expect(plainText.status === 415, 'non-JSON POST should be rejected, got ' + plainText.status);

    const saved = await request(port, '/api/records', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: { overall: { win: 2, loss: 1 } } }),
    });
    expect(saved.status === 200, 'same-origin JSON POST should succeed, got ' + saved.status);
    res = await request(port, '/api/records');
    expect(JSON.parse(res.body).records.overall.win === 2, 'records should be stored');

    res = await request(port, '/.git/config');
    expect(res.status === 404 && !res.body.includes('secret'), '.git/config must not be served');

    res = await request(port, '/server.js');
    expect(res.status === 404, 'source files must not be served');

    res = await request(port, '/%E0%A4%A');
    expect(res.status === 400, 'malformed percent-encoding should return 400, got ' + res.status);

    res = await request(port, '/');
    expect(res.status === 200 && res.body.includes('<'), 'index.html should be served');

    res = await request(port, '/api/health');
    expect(res.status === 200, 'server should stay alive after malformed request');

    console.log('server security tests OK');
  } finally {
    if (child !== null) {
      try { child.kill(); } catch (e) { /* already gone */ }
    }
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
