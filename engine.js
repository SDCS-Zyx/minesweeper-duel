'use strict';
/*
 * 扫雷对战 · 规则引擎
 * 纯逻辑，不碰 DOM。浏览器里挂到 window.MineEngine，Node 里 require 用。
 *
 * 棋盘：cols × rows 的格子，mineCount 颗雷。
 * 状态：第一下点开之前 firstClick = true，第一下会把点中格 3×3 内的雷挪到别处，
 *       所以第一下必定是一片空地（至少 9 格），不会一上来就踩雷。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MineEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 小型可复现随机数（同一个 seed 出同一张雷图）
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function neighbors(board, idx) {
    const cols = board.cols, rows = board.rows;
    const x = idx % cols, y = (idx / cols) | 0;
    const out = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        out.push(ny * cols + nx);
      }
    }
    return out;
  }

  function recomputeAdj(board) {
    const n = board.mines.length;
    for (let i = 0; i < n; i++) {
      if (board.mines[i]) { board.adj[i] = 0; continue; }
      let c = 0;
      for (const j of neighbors(board, i)) if (board.mines[j]) c++;
      board.adj[i] = c;
    }
  }

  function createBoard(cols, rows, mineCount, seed) {
    const n = cols * rows;
    if (!(cols > 0 && rows > 0)) throw new Error('棋盘尺寸不对');
    if (!(mineCount >= 0 && mineCount < n)) throw new Error('雷数不对');
    const board = {
      cols, rows, mineCount, seed: seed >>> 0,
      mines: new Uint8Array(n),
      adj: new Uint8Array(n),
      revealed: new Uint8Array(n),
      flags: new Uint8Array(n),
      firstClick: true,
      over: false,
      won: false,
      lost: false,
      exploded: -1,
      revealedCount: 0,
      revealedSafe: 0,
      rng: mulberry32(((seed >>> 0) ^ 0x85ebca6b) >>> 0),
    };
    // 洗牌撒雷
    const idxs = new Array(n);
    for (let i = 0; i < n; i++) idxs[i] = i;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(board.rng() * (i + 1));
      const tmp = idxs[i]; idxs[i] = idxs[j]; idxs[j] = tmp;
    }
    for (let k = 0; k < mineCount; k++) board.mines[idxs[k]] = 1;
    recomputeAdj(board);
    return board;
  }

  // 第一下点开一片安全区：把点中格 3×3 里的雷挪到区外，点中格必定是 0 并连锁翻开
  function openFirstArea(board, idx) {
    const zone = new Set(neighbors(board, idx));
    zone.add(idx);
    const toMove = [];
    for (const i of zone) if (board.mines[i]) toMove.push(i);
    if (!toMove.length) return;
    const outside = [];
    for (let i = 0; i < board.mines.length; i++) if (!zone.has(i)) outside.push(i);
    for (const i of toMove) board.mines[i] = 0;
    let placed = 0;
    for (let guard = 0; placed < toMove.length && guard < 10000; guard++) {
      const cand = outside[Math.floor(board.rng() * outside.length)];
      if (!board.mines[cand]) { board.mines[cand] = 1; placed++; }
    }
    // 极端小棋盘兜底：还没放完就随便塞到空格
    if (placed < toMove.length) {
      for (let i = 0; i < board.mines.length && placed < toMove.length; i++) {
        if (!board.mines[i]) { board.mines[i] = 1; placed++; }
      }
    }
    recomputeAdj(board);
  }

  // 翻开一格。返回 { type: 'open'|'boom'|'flagged'|'revealed'|'over'|'invalid', opened?: [] }
  function reveal(board, idx) {
    if (board.over) return { type: 'over' };
    if (idx < 0 || idx >= board.mines.length) return { type: 'invalid' };
    if (board.revealed[idx]) return { type: 'revealed' };
    if (board.flags[idx]) return { type: 'flagged' };

    if (board.firstClick) {
      openFirstArea(board, idx);
      board.firstClick = false;
    }

    if (board.mines[idx]) {
      board.over = true;
      board.lost = true;
      board.exploded = idx;
      board.revealed[idx] = 1;
      board.revealedCount++;
      return { type: 'boom', idx };
    }

    const opened = [];
    const stack = [idx];
    while (stack.length) {
      const i = stack.pop();
      if (board.revealed[i] || board.mines[i] || board.flags[i]) continue;
      board.revealed[i] = 1;
      board.revealedCount++;
      board.revealedSafe++;
      opened.push(i);
      if (board.adj[i] === 0) {
        for (const j of neighbors(board, i)) {
          if (!board.revealed[j] && !board.mines[j] && !board.flags[j]) stack.push(j);
        }
      }
    }
    if (board.revealedSafe === board.cols * board.rows - board.mineCount) {
      board.over = true;
      board.won = true;
    }
    return { type: 'open', opened };
  }

  // 插旗 / 拔旗
  function toggleFlag(board, idx) {
    if (board.over) return { type: 'over' };
    if (idx < 0 || idx >= board.mines.length) return { type: 'invalid' };
    if (board.revealed[idx]) return { type: 'revealed' };
    board.flags[idx] = board.flags[idx] ? 0 : 1;
    return { type: board.flags[idx] ? 'flag' : 'unflag', idx };
  }

  // 双击数字：周围旗数等于数字时，把其余看不清的格子一口气翻开
  // 返回 { type: 'open'|'boom'|'mismatch'|'nothing'|'invalid'|'over' }
  //   mismatch = 旗数和数字对不上（游戏里要提示，不然像没反应）
  //   nothing  = 数字周围已经没有可翻的格子了
  function chord(board, idx) {
    if (board.over) return { type: 'over' };
    if (idx < 0 || idx >= board.mines.length) return { type: 'invalid' };
    if (!board.revealed[idx] || board.mines[idx] || board.adj[idx] === 0) return { type: 'invalid' };
    const ns = neighbors(board, idx);
    let flags = 0;
    for (const j of ns) if (board.flags[j]) flags++;
    if (flags !== board.adj[idx]) return { type: 'mismatch', flags: flags, need: board.adj[idx], idx: idx };
    const targets = [];
    for (const j of ns) if (!board.revealed[j] && !board.flags[j]) targets.push(j);
    if (!targets.length) return { type: 'nothing', idx: idx };

    const opened = [];
    for (const t of targets) {
      const r = reveal(board, t);
      if (r.type === 'boom') return { type: 'boom', idx, opened };
      if (r.type === 'open') for (const o of r.opened) opened.push(o);
      if (board.over) break;
    }
    return { type: 'open', opened };
  }

  function countFlags(board) {
    let c = 0;
    for (let i = 0; i < board.flags.length; i++) if (board.flags[i]) c++;
    return c;
  }

  return { mulberry32, neighbors, createBoard, openFirstArea, reveal, toggleFlag, chord, countFlags };
});
