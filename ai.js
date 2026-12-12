'use strict';
/*
 * 扫雷对战 · DeepBot 的扫雷大脑
 *
 * 只用棋盘上「已经翻开」的信息推理（数字、旗子、还没翻的格子），
 * 不读 mines 数组，所以和真人看到的是同一份信息，不作弊。
 *
 * 推理顺序：
 *   1. 明显的安全格 / 雷格（数字约束直接数得出来的）
 *   2. 子集推理（A 的未知格都在 B 里，减一下就知道 B 多出来的格是什么）
 *   3. 把彼此相邻的约束连成块，枚举所有合法排雷方式，算出每格的矿率：
 *      - 矿率 0 → 确定安全，翻
 *      - 矿率 1 → 确定是雷，插旗
 *      - 都说不死 → 挑矿率最低的猜（前沿格和深处格都比一下）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'));
  else root.MineAI = factory(root.MineEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const MAX_ENUM_CELLS = 18;
  const MAX_ENUM_NODES = 250000;

  function createBrain(seed) {
    let a = (seed >>> 0) || 0x2545f491;
    const rng = function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      rng,
      nextMove(board) { return nextMove(board, rng); },
    };
  }

  function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

  function countFlags(board) {
    let c = 0;
    for (let i = 0; i < board.flags.length; i++) if (board.flags[i]) c++;
    return c;
  }

  // 收集每个已翻开数字格的约束：周围没翻的格子里还藏着几颗雷
  function collectConstraints(board) {
    const n = board.cols * board.rows;
    const list = [];
    for (let i = 0; i < n; i++) {
      if (!board.revealed[i] || board.adj[i] === 0) continue;
      const cells = [];
      let flagged = 0;
      for (const j of E.neighbors(board, i)) {
        if (board.revealed[j]) continue;
        if (board.flags[j]) flagged++;
        else cells.push(j);
      }
      if (!cells.length) continue;
      const mines = board.adj[i] - flagged;
      if (mines < 0 || mines > cells.length) continue;
      list.push({ cells, mines });
    }
    return list;
  }

  // 便宜规则：直接数 + 子集推理。返回一步棋或 null
  function basicDeduction(constraints, rng) {
    for (const c of constraints) {
      if (c.mines === 0) return { action: 'reveal', idx: pick(rng, c.cells), guess: false };
      if (c.mines === c.cells.length) return { action: 'flag', idx: pick(rng, c.cells), guess: false };
    }
    for (let i = 0; i < constraints.length; i++) {
      const A = constraints[i];
      const aSet = new Set(A.cells);
      for (let j = 0; j < constraints.length; j++) {
        if (i === j) continue;
        const B = constraints[j];
        if (B.cells.length <= A.cells.length) continue;
        let allIn = true;
        for (const x of A.cells) {
          if (!B.cells.includes(x)) { allIn = false; break; }
        }
        if (!allIn) continue;
        const extra = B.cells.filter((x) => !aSet.has(x));
        const extraMines = B.mines - A.mines;
        if (extraMines === 0) return { action: 'reveal', idx: pick(rng, extra), guess: false };
        if (extraMines === extra.length) return { action: 'flag', idx: pick(rng, extra), guess: false };
      }
    }
    return null;
  }

  function binomial(n, k) {
    if (k < 0 || k > n) return 0;
    if (k === 0 || k === n) return 1;
    if (k > n - k) k = n - k;
    let r = 1;
    for (let i = 1; i <= k; i++) r = r * (n - k + i) / i;
    return r;
  }

  // 枚举一个连通块的所有合法排雷方式，带深处格子的组合数加权
  function enumerateComponent(cells, cons, mineRemaining, deepCount) {
    const k = cells.length;
    if (k > MAX_ENUM_CELLS) return null;

    const indexOf = new Map();
    for (let i = 0; i < k; i++) indexOf.set(cells[i], i);

    const consIdx = cons.map((c) => ({ cells: c.cells.map((x) => indexOf.get(x)), mines: c.mines }));
    const consByCell = new Array(k);
    for (let i = 0; i < k; i++) consByCell[i] = [];
    consIdx.forEach((c, ci) => c.cells.forEach((ci2) => consByCell[ci2].push(ci)));

    const remMines = consIdx.map((c) => c.mines);
    const remCells = consIdx.map((c) => c.cells.length);
    const assign = new Int8Array(k); // -1 未定 / 0 安全 / 1 雷
    assign.fill(-1);

    // 约束越多的格子先定，剪枝更狠
    const order = Array.from({ length: k }, (_, i) => i)
      .sort((a, b) => consByCell[b].length - consByCell[a].length);

    let totalWeight = 0;
    const mineWeights = new Float64Array(k);
    let nodes = 0;
    let aborted = false;

    function dfs(pos) {
      if (aborted) return;
      if (++nodes > MAX_ENUM_NODES) { aborted = true; return; }
      if (pos === k) {
        for (let ci = 0; ci < consIdx.length; ci++) {
          if (remMines[ci] !== 0 || remCells[ci] !== 0) return;
        }
        let used = 0;
        for (let i = 0; i < k; i++) if (assign[i] === 1) used++;
        const deepMines = mineRemaining - used;
        if (deepMines < 0 || deepMines > deepCount) return;
        const w = binomial(deepCount, deepMines);
        if (w === 0) return;
        totalWeight += w;
        for (let i = 0; i < k; i++) if (assign[i] === 1) mineWeights[i] += w;
        return;
      }
      const cell = order[pos];
      const cis = consByCell[cell];
      for (let v = 0; v <= 1; v++) {
        if (aborted) return;
        let ok = true;
        for (const ci of cis) {
          remMines[ci] -= v;
          remCells[ci] -= 1;
          if (remMines[ci] < 0 || remMines[ci] > remCells[ci]) ok = false;
        }
        if (ok) {
          assign[cell] = v;
          dfs(pos + 1);
          assign[cell] = -1;
        }
        for (const ci of cis) {
          remMines[ci] += v;
          remCells[ci] += 1;
        }
        if (aborted) return;
      }
    }
    dfs(0);

    if (aborted || totalWeight === 0) return null;
    const probs = new Map();
    let expectedMines = 0;
    for (let i = 0; i < k; i++) {
      const p = mineWeights[i] / totalWeight;
      probs.set(cells[i], p);
      expectedMines += p;
    }
    return { probs, expectedMines };
  }

  // 把所有前沿格按共享约束分块，逐块枚举，汇总每格的矿率和深处格的风险
  function inferProbabilities(board, constraints, mineRemaining, hiddenCount) {
    const frontier = [];
    const frontierSet = new Set();
    for (const c of constraints) {
      for (const x of c.cells) {
        if (!frontierSet.has(x)) { frontierSet.add(x); frontier.push(x); }
      }
    }
    if (!frontier.length) {
      const deep = [];
      for (let i = 0; i < board.mines.length; i++) {
        if (!board.revealed[i] && !board.flags[i]) deep.push(i);
      }
      return {
        deepCells: deep, deepCount: deep.length,
        deepP: mineRemaining / Math.max(1, deep.length),
        candidates: [],
      };
    }

    // 并查集：共享数字约束的前沿格属于同一块
    const parent = new Map();
    for (const x of frontier) parent.set(x, x);
    function find(x) {
      while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
      return x;
    }
    function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); }
    for (const c of constraints) for (let k = 1; k < c.cells.length; k++) union(c.cells[0], c.cells[k]);

    const comps = new Map();
    for (const x of frontier) {
      const r = find(x);
      if (!comps.has(r)) comps.set(r, { cells: [], cons: [] });
      comps.get(r).cells.push(x);
    }
    for (const c of constraints) {
      const r = find(c.cells[0]);
      const comp = comps.get(r);
      if (comp) comp.cons.push(c);
    }

    const probs = new Map();
    let expectedFrontierMines = 0;
    let enumOk = true;
    for (const comp of comps.values()) {
      const r = enumerateComponent(comp.cells, comp.cons, mineRemaining, Math.max(0, hiddenCount - frontier.length));
      if (!r) { enumOk = false; break; }
      for (const [idx, p] of r.probs) probs.set(idx, p);
      expectedFrontierMines += r.expectedMines;
    }

    if (!enumOk) {
      // 枚举太大/超时 → 退化成启发式：取该格所有约束里最悲观的矿率
      probs.clear();
      expectedFrontierMines = 0;
      const consOf = new Map();
      for (const x of frontier) consOf.set(x, []);
      for (const c of constraints) {
        for (const x of c.cells) consOf.get(x).push(c.mines / c.cells.length);
      }
      for (const x of frontier) {
        let p = 0;
        for (const q of consOf.get(x)) p = Math.max(p, q);
        probs.set(x, p);
        expectedFrontierMines += p;
      }
    }

    let safe = -1, mine = -1;
    for (const [idx, p] of probs) {
      if (p === 0) { if (safe < 0) safe = idx; }
      else if (p === 1) { if (mine < 0) mine = idx; }
    }
    if (safe >= 0) return { safe };
    if (mine >= 0) return { mine };

    const deepP = hiddenCount > frontier.length
      ? Math.max(0, (mineRemaining - expectedFrontierMines) / (hiddenCount - frontier.length))
      : 1;
    const deep = [];
    if (hiddenCount > frontier.length) {
      for (let i = 0; i < board.mines.length; i++) {
        if (!board.revealed[i] && !board.flags[i] && !probs.has(i)) deep.push(i);
      }
    }
    const candidates = [];
    for (const [idx, p] of probs) candidates.push({ idx, p });
    return { candidates, deepCells: deep, deepCount: deep.length, deepP };
  }

  function bestGuesses(rng, candidates) {
    let min = Infinity;
    for (const c of candidates) if (c.p < min) min = c.p;
    const pool = candidates.filter((c) => c.p <= min + 1e-9);
    return pick(rng, pool);
  }

  function nextMove(board, rng) {
    const n = board.cols * board.rows;
    if (board.over) return null;

    const hiddenUnflagged = [];
    let flags = 0;
    for (let i = 0; i < n; i++) {
      if (board.revealed[i]) continue;
      if (board.flags[i]) flags++;
      else hiddenUnflagged.push(i);
    }
    if (!hiddenUnflagged.length) return null;

    // 第一下：随机点一格（引擎会保证开一片安全区）
    if (board.firstClick) {
      return { action: 'reveal', idx: pick(rng, hiddenUnflagged), guess: false };
    }

    const mineRemaining = board.mineCount - flags;
    if (mineRemaining <= 0) return { action: 'reveal', idx: pick(rng, hiddenUnflagged), guess: false };
    if (mineRemaining >= hiddenUnflagged.length) return { action: 'flag', idx: pick(rng, hiddenUnflagged), guess: false };

    const constraints = collectConstraints(board);
    const cheap = basicDeduction(constraints, rng);
    if (cheap) return cheap;

    const inferred = inferProbabilities(board, constraints, mineRemaining, hiddenUnflagged.length);
    if (inferred.safe >= 0) return { action: 'reveal', idx: inferred.safe, guess: false };
    if (inferred.mine >= 0) return { action: 'flag', idx: inferred.mine, guess: false };

    if (inferred.candidates && inferred.candidates.length) {
      const best = bestGuesses(rng, inferred.candidates);
      // 深处格子的风险明显更低时，宁可去开阔处赌一把
      if (inferred.deepCount > 0 && inferred.deepP < best.p - 0.02) {
        return { action: 'reveal', idx: pick(rng, inferred.deepCells), guess: true };
      }
      return { action: 'reveal', idx: best.idx, guess: true };
    }

    return { action: 'reveal', idx: pick(rng, hiddenUnflagged), guess: true };
  }

  return { createBrain, countFlags };
});
