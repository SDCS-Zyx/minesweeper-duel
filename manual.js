'use strict';
/*
 * 扫雷对战 · 真鱼模式控制器
 * 供外部脚本或程序读取棋盘、提交落子命令。页面只把「看得见的数字 / 旗子 / 空格」
 * 通过本地中继发过来，雷的位置不会到这里。
 *
 * 用法：
 *   node manual.js state
 *   node manual.js play "reveal:40,reveal:41,flag:22"
 *
 * state：打印当前棋盘（只读）
 * play ：提交一手或一批命令（baseSeq 自动取当前状态），等页面落子后打印新盘
 */
const BASE = process.env.GAME_URL || 'http://127.0.0.1:18772';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getState() {
  const r = await fetch(BASE + '/api/manual/state');
  return r.json();
}

function render(s) {
  if (!s) {
    console.log('[manual] 还没有对局状态：先在页面勾选「真鱼模式」并开始一局。');
    return;
  }
  const { cols, rows, mineCount, revealed, flags, seq, phase, elapsedMs, youPct, over, won, lost, exploded } = s;
  const rev = new Map();
  for (const pair of revealed) rev.set(pair[0], pair[1]);
  const fl = new Set(flags || []);
  const totalSafe = cols * rows - mineCount;
  const opened = revealed.length;

  const header = '   ' + Array.from({ length: cols }, (_, c) => String(c).padStart(2, ' ')).join('');
  console.log(header);
  for (let r = 0; r < rows; r++) {
    let line = String(r).padStart(2, ' ') + ' ';
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let ch = '·';
      if (i === exploded) ch = 'X';
      else if (fl.has(i)) ch = 'F';
      else if (rev.has(i)) {
        const n = rev.get(i);
        ch = n === 0 ? ' ' : String(n);
      }
      line += ch.padStart(2, ' ');
    }
    console.log(line);
  }
  console.log(
    'seq=' + seq + '  phase=' + phase +
    '  用时=' + (elapsedMs / 1000).toFixed(1) + 's' +
    '  你的进度=' + youPct + '%' +
    '  棋盘进度=' + opened + '/' + totalSafe +
    '  ' + (over ? (won ? '✅ 已扫完' : lost ? '💥 踩雷了' : '结束') : '进行中')
  );
  console.log('图例：· 没翻开  F 旗  X 炸的格  数字=周围雷数；格子编号 = 行×' + cols + ' + 列');
}

function parseMoves(spec) {
  const out = [];
  for (const part of String(spec || '').split(',')) {
    const m = part.trim().match(/^(reveal|flag):(\d+)$/);
    if (m) out.push({ action: m[1], idx: Number(m[2]) });
  }
  return out;
}

async function play(spec) {
  const cur = await getState();
  if (!cur.state) { render(null); return; }
  const s = cur.state;
  if (s.phase !== 'playing') { console.log('现在不是对局中，先看看盘：'); render(s); return; }
  const moves = parseMoves(spec);
  if (!moves.length) { console.log('没解析出命令，用法：play "reveal:40,flag:22"'); return; }

  const res = await fetch(BASE + '/api/manual/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: s.session, baseSeq: s.seq, moves: moves }),
  });
  const j = await res.json();
  if (!j.ok) { console.log('提交失败：', j); return; }

  const target = s.seq + moves.length;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    const n = await getState();
    if (n.state && (n.state.seq >= target || n.state.phase !== 'playing')) {
      render(n.state);
      return;
    }
  }
  console.log('等页面落子超时，当前状态：');
  render((await getState()).state);
}

(async () => {
  const cmd = process.argv[2] || 'state';
  if (cmd === 'state') {
    render((await getState()).state);
  } else if (cmd === 'play') {
    await play(process.argv.slice(3).join(','));
  } else {
    console.log('用法：manual.js state | manual.js play "reveal:40,flag:22"');
    process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
