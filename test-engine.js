'use strict';
/*
 * 扫雷对战 · 引擎与大脑自测
 * 跑法：node test-engine.js [--sim]
 * 除了规则用例，--sim 会模拟 DeepBot 打几百局，看胜率、步数和估计用时。
 */

const E = require('./engine');
const AI = require('./ai');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', name, detail || ''); }
}
function eq(a, b, name) {
  ok(a === b, name, 'got ' + a + ' want ' + b);
}

function eachCell(b, fn) {
  for (let i = 0; i < b.mines.length; i++) fn(i);
}

// 1. 基础棋盘
{
  const b = E.createBoard(9, 9, 10, 12345);
  eq(b.mines.length, 81, '9x9 共 81 格');
  let m = 0;
  eachCell(b, (i) => { m += b.mines[i]; });
  eq(m, 10, '正好 10 颗雷');
  eq(b.revealedSafe, 0, '开局没有翻开的安全格');
  let adjBad = 0;
  eachCell(b, (i) => {
    if (b.mines[i]) return;
    let c = 0;
    for (const j of E.neighbors(b, i)) c += b.mines[j];
    if (b.adj[i] !== c) adjBad++;
  });
  eq(adjBad, 0, '数字格相邻雷数正确');
}

// 2. 种子可复现
{
  const a = E.createBoard(9, 9, 10, 777);
  const c = E.createBoard(9, 9, 10, 777);
  eq(a.mines.join(''), c.mines.join(''), '同一个种子出同一张雷图');
  const d = E.createBoard(9, 9, 10, 778);
  ok(a.mines.join('') !== d.mines.join(''), '换种子换雷图');
}

// 3. 第一下必定安全且开一片空地
{
  let boom = 0, notZero = 0;
  for (let s = 1; s <= 200; s++) {
    const b = E.createBoard(9, 9, 10, s * 7919 + 13);
    const idx = (s * 31 + 7) % 81;
    const r = E.reveal(b, idx);
    if (r.type === 'boom') boom++;
    if (b.adj[idx] !== 0) notZero++;
  }
  eq(boom, 0, '第一下不会踩雷（200 局）');
  eq(notZero, 0, '第一下必定点开 0 格');
}

// 4. 连锁翻开：翻开的格子没有雷，0 格会往外扩
{
  const b = E.createBoard(9, 9, 10, 42);
  const r = E.reveal(b, 40);
  eq(r.type, 'open', '第一下是普通翻开');
  ok(r.opened.length >= 9, '第一下至少开 3×3 一片', 'opened=' + r.opened.length);
  ok(r.opened.every((i) => !b.mines[i]), '翻开里没有雷');
  ok(r.opened.every((i) => b.revealed[i] === 1), '翻开列表状态一致');
}

// 5. 踩雷立即结束
{
  const b = E.createBoard(9, 9, 10, 99);
  E.reveal(b, 0);
  let mineIdx = -1;
  eachCell(b, (i) => { if (mineIdx < 0 && b.mines[i]) mineIdx = i; });
  ok(mineIdx >= 0, '找得到雷');
  const r = E.reveal(b, mineIdx);
  eq(r.type, 'boom', '点雷会炸');
  ok(b.over && b.lost && !b.won, '炸了之后棋盘结束');
  eq(b.exploded, mineIdx, '记下炸的那格');
  eq(E.reveal(b, 1).type, 'over', '结束后不能再翻');
}

// 6. 扫完所有安全格获胜
{
  const b = E.createBoard(9, 9, 10, 123);
  E.reveal(b, 40);
  eachCell(b, (i) => { if (!b.mines[i] && !b.revealed[i]) E.reveal(b, i); });
  ok(b.won && b.over, '安全格全翻开 → 获胜');
  eq(b.revealedSafe, 71, '获胜时安全格 71 个');
}

// 7. 插旗
{
  const b = E.createBoard(9, 9, 10, 5);
  const r1 = E.toggleFlag(b, 10);
  eq(r1.type, 'flag', '第一次插旗');
  eq(E.countFlags(b), 1, '旗数 1');
  ok(!b.revealed[10], '插旗不翻开');
  eq(E.reveal(b, 10).type, 'flagged', '插旗的格子翻不开');
  eq(E.toggleFlag(b, 10).type, 'unflag', '再点一次拔旗');
  eq(E.countFlags(b), 0, '旗数归零');
  E.reveal(b, 3);
  eq(E.toggleFlag(b, 3).type, 'revealed', '翻开的格子不能插旗');
}

// 8. 双击数字（chord）
{
  const b = E.createBoard(9, 9, 10, 2024);
  E.reveal(b, 40);
  let target = -1;
  eachCell(b, (i) => {
    if (target < 0 && b.revealed[i] && b.adj[i] > 0) target = i;
  });
  ok(target >= 0, '找得到一个已翻开的数字格');
  const ns = E.neighbors(b, target);
  for (const j of ns) if (b.mines[j]) b.flags[j] = 1;
  const safeHidden = ns.filter((j) => !b.mines[j] && !b.revealed[j]);
  if (safeHidden.length) {
    const r = E.chord(b, target);
    eq(r.type, 'open', '旗数对得上时双击会开邻格');
    ok(safeHidden.every((j) => b.revealed[j] || b.flags[j]), '邻里的安全格都被翻开');
  }
  // 旗都插对、邻格也都开完了 → nothing（界面不用报错）
  eq(E.chord(b, target).type, 'nothing', '没得开的格子时返回 nothing');

  // 拔掉一面旗 → 旗数和数字对不上，界面要提示
  let flaggedMine = -1;
  for (const j of ns) if (b.mines[j] && b.flags[j]) { flaggedMine = j; break; }
  if (flaggedMine >= 0) {
    E.toggleFlag(b, flaggedMine);
    const mm = E.chord(b, target);
    eq(mm.type, 'mismatch', '旗数不匹配双击无效（返回 mismatch 好提示）');
    if (mm.type === 'mismatch') {
      eq(mm.flags, b.adj[target] - 1, 'mismatch 里报当前旗数');
      eq(mm.need, b.adj[target], 'mismatch 里报需要的旗数');
    }
    E.toggleFlag(b, flaggedMine);
  }
  eq(E.chord(b, 0).type === 'invalid' || E.chord(b, 0).type === 'nothing', true, '非数字格双击无效');
}

// ── DeepBot 模拟 ──────────────────────────────────────────────

function simulate(seed, cols, rows, mines, maxSteps) {
  const b = E.createBoard(cols, rows, mines, seed);
  const brain = AI.createBrain((seed * 2654435761) >>> 0);
  let steps = 0, guesses = 0;
  while (!b.over && steps < maxSteps) {
    const m = brain.nextMove(b);
    if (!m) break;
    if (m.action === 'flag') E.toggleFlag(b, m.idx);
    else E.reveal(b, m.idx);
    if (m.guess) guesses++;
    steps++;
  }
  return { board: b, steps, guesses, stuck: !b.over };
}

function report(name, cols, rows, mines, n, base, guessExtra) {
  let wins = 0, losses = 0, stuck = 0;
  let totalSteps = 0, totalGuesses = 0, maxSteps = 0, totalTime = 0;
  const stats = [];
  for (let s = 1; s <= n; s++) {
    const seed = s * 101 + 3;
    const r = simulate(seed, cols, rows, mines, 800);
    stats.push(r);
    if (r.board.won) wins++;
    else if (r.board.lost) losses++;
    else stuck++;
    totalSteps += r.steps;
    totalGuesses += r.guesses;
    if (r.steps > maxSteps) maxSteps = r.steps;
    // 估算用时：每步 base × [0.8,1.2) + 每次猜再加 guessExtra
    const rng = E.mulberry32(seed ^ 0x9e3779b9);
    let t = 0;
    for (let k = 0; k < r.steps; k++) t += base * (0.78 + rng() * 0.44);
    t += r.guesses * guessExtra;
    totalTime += t;
  }
  const avgSteps = totalSteps / n;
  const avgGuess = totalGuesses / n;
  const avgTime = totalTime / n / 1000;
  console.log(
    `${name}: 胜 ${wins}/${n}（${((wins / n) * 100).toFixed(1)}%）` +
    ` | 负 ${losses} 卡住 ${stuck} | 平均 ${avgSteps.toFixed(1)} 步 / 猜 ${avgGuess.toFixed(1)} 次 / 最多 ${maxSteps} 步` +
    ` | 估计用时 ${avgTime.toFixed(1)}s`
  );
  return { wins, losses, stuck, avgSteps, avgGuess, avgTime };
}

if (process.argv.includes('--sim')) {
  const runs = Number(process.env.SIM_RUNS || 200);
  console.log('\n── DeepBot 模拟（只用翻开的数字推理，不作弊）──');
  const beginner = report('初级 9×9/10', 9, 9, 10, runs, 430, 700);
  report('中级 16×16/40', 16, 16, 40, Math.round(runs / 2), 430, 700);
  // 速度档位换算
  console.log('\n按初级平均步数换算 DeepBot 用时（步数含插旗；猜一次多等 guess 秒）：');
  console.log('  温柔 650ms:', (beginner.avgSteps * 0.65 + beginner.avgGuess * 0.9).toFixed(0) + 's');
  console.log('  正常 430ms:', (beginner.avgSteps * 0.43 + beginner.avgGuess * 0.7).toFixed(0) + 's');
  console.log('  敏捷 280ms:', (beginner.avgSteps * 0.28 + beginner.avgGuess * 0.48).toFixed(0) + 's');
  console.log('  闪电 160ms:', (beginner.avgSteps * 0.16 + beginner.avgGuess * 0.32).toFixed(0) + 's');
}

console.log('\n结果：' + pass + ' 过 / ' + fail + ' 败');
process.exit(fail ? 1 : 0);
