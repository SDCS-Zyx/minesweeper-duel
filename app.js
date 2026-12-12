'use strict';
/*
 * 扫雷对战 · 页面逻辑
 * 左边是你的棋盘（鼠标操作），右边是 DeepBot（AI 自己扫，只根据翻开的数字推理）。
 * 同一难度、各自随机雷图，倒计时结束同时开始，先扫完的人赢；踩雷直接输。
 */
(function () {
  const E = window.MineEngine;
  const AI = window.MineAI;
  const $ = (id) => document.getElementById(id);

  const LEVELS = {
    beginner: { cols: 9, rows: 9, mines: 10 },
    intermediate: { cols: 16, rows: 16, mines: 40 },
  };
  // base：每步基础间隔；guess：需要赌一把时额外思考的时间
  const SPEEDS = {
    lazy: { base: 1100, guess: 1500, jitter: 0.3 },
    slow: { base: 650, guess: 900, jitter: 0.28 },
    normal: { base: 430, guess: 700, jitter: 0.26 },
    fast: { base: 280, guess: 480, jitter: 0.22 },
    lightning: { base: 160, guess: 320, jitter: 0.15 },
  };
  const SPEED_LABELS = {
    lazy: '摸鱼',
    slow: '温柔',
    normal: '正常',
    fast: '敏捷',
    lightning: '闪电',
  };
  const COUNTDOWN_MS = 3000;
  const FIRST_MOVE_DELAY = 900; // DeepBot 开局让你先手
  const TICKER_DEFAULT = '左键翻开 · 右键插旗 · 双击数字快速展开';

  const dom = {
    youBoard: $('youBoard'), fishBoard: $('fishBoard'),
    youMines: $('youMines'), fishMines: $('fishMines'),
    youPct: $('youPct'), fishPct: $('fishPct'),
    youBar: $('youBar'), fishBar: $('fishBar'),
    clock: $('clock'), statusText: $('statusText'), record: $('record'), bestLine: $('bestLine'),
    tickerText: $('tickerText'), fishMood: $('fishMood'),
    overlay: $('overlay'), overlayBadge: $('overlayBadge'), overlayTitle: $('overlayTitle'),
    overlaySub: $('overlaySub'), overlayBtns: $('overlayBtns'),
    startBtn: $('startBtn'), levelSelect: $('levelSelect'), speedSelect: $('speedSelect'),
    muteBtn: $('muteBtn'), rulesBtn: $('rulesBtn'), goFlash: $('goFlash'),
    manualToggle: $('manualToggle'), manualTag: $('manualTag'),
    swapToggle: $('swapToggle'), arena: document.querySelector('.arena'),
  };

  const state = {
    phase: 'idle', // idle | countdown | playing | over
    level: localStorage.getItem('duel-level') || 'beginner',
    speed: localStorage.getItem('duel-speed') || 'slow',
    cols: 9, rows: 9, mineCount: 10,
    seed: 0,
    you: { board: null, cells: [] },
    fish: { board: null, cells: [], brain: null },
    startedAt: 0,
    lastElapsed: 0,
    winner: null,
    reason: null,
    record: loadRecord(),
    countdownEnd: 0,
    countdownTimer: null,
    clockTimer: null,
    fishTimer: null,
    goTimer: null,
    manual: localStorage.getItem('duel-manual') === '1',
    manualSession: '',
    manualSeq: 0,
    manualTimer: null,
    manualHeartbeat: null,
    manualQueue: [],
    manualPumpTimer: null,
    swap: localStorage.getItem('duel-swap') === '1',
  };
  if (!LEVELS[state.level]) state.level = 'beginner';
  if (!SPEEDS[state.speed]) state.speed = 'slow';

  // ── 战绩 / 最佳记录（localStorage 缓存 + 服务端 records.json 落盘） ──
  const RECORD_KEY = 'duel-records';
  const LEGACY_RECORD_KEY = 'duel-record';

  function emptyLevelRecord() {
    return { win: 0, loss: 0, youBestMs: null, fishBestMs: {} };
  }
  function emptyRecord() {
    return {
      version: 1,
      overall: { win: 0, loss: 0 },
      levels: {
        beginner: emptyLevelRecord(),
        intermediate: emptyLevelRecord(),
      },
      updatedAt: 0,
    };
  }
  function normalizeRecord(raw) {
    const out = emptyRecord();
    if (!raw || typeof raw !== 'object') return out;
    // 旧格式：只有总胜负 { win, loss }
    if (!raw.overall && typeof raw.win === 'number' && typeof raw.loss === 'number') {
      out.overall.win = Math.max(0, raw.win | 0);
      out.overall.loss = Math.max(0, raw.loss | 0);
      return out;
    }
    if (raw.overall && typeof raw.overall === 'object') {
      out.overall.win = Math.max(0, Number(raw.overall.win) || 0);
      out.overall.loss = Math.max(0, Number(raw.overall.loss) || 0);
    }
    for (const lv of Object.keys(out.levels)) {
      const src = raw.levels && raw.levels[lv];
      if (!src || typeof src !== 'object') continue;
      const dst = out.levels[lv];
      dst.win = Math.max(0, Number(src.win) || 0);
      dst.loss = Math.max(0, Number(src.loss) || 0);
      const yb = Number(src.youBestMs);
      if (Number.isFinite(yb) && yb > 0) dst.youBestMs = yb;
      if (src.fishBestMs && typeof src.fishBestMs === 'object') {
        for (const sp of Object.keys(SPEEDS)) {
          const v = Number(src.fishBestMs[sp]);
          if (Number.isFinite(v) && v > 0) dst.fishBestMs[sp] = v;
        }
      }
    }
    return out;
  }
  function loadRecord() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECORD_KEY) || 'null');
      if (raw) return normalizeRecord(raw);
    } catch (e) { /* 忽略坏档 */ }
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_RECORD_KEY) || 'null');
      if (legacy) return normalizeRecord(legacy);
    } catch (e) { /* 忽略坏档 */ }
    return emptyRecord();
  }
  function saveRecord() {
    state.record.updatedAt = Date.now();
    try { localStorage.setItem(RECORD_KEY, JSON.stringify(state.record)); } catch (e) { /* 私有模式等 */ }
    try {
      fetch('/api/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: state.record }),
      }).catch(function () { /* 本地服务没开就只留浏览器里 */ });
    } catch (e) { /* 忽略 */ }
  }
  function pullRecords() {
    fetch('/api/records').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.ok) return;
      if (d.records) {
        state.record = normalizeRecord(d.records);
        try { localStorage.setItem(RECORD_KEY, JSON.stringify(state.record)); } catch (e) { /* 忽略 */ }
        renderRecord();
      } else {
        // 服务端还没有 records.json：把浏览器里的旧记录迁过去
        saveRecord();
      }
    }).catch(function () { /* 离线就先用本地 */ });
  }
  function renderRecord() {
    const r = state.record;
    dom.record.innerHTML = state.swap
      ? '战绩　DeepBot <b>' + r.overall.loss + '</b> : <b>' + r.overall.win + '</b> 你'
      : '战绩　你 <b>' + r.overall.win + '</b> : <b>' + r.overall.loss + '</b> DeepBot';
    if (!dom.bestLine) return;
    const parts = [];
    for (const lv of ['beginner', 'intermediate']) {
      const label = lv === 'beginner' ? '初级' : '中级';
      const l = r.levels[lv] || emptyLevelRecord();
      const you = l.youBestMs ? fmtShort(l.youBestMs) : '—';
      const fishMs = l.fishBestMs[state.speed];
      const fish = fishMs ? fmtShort(fishMs) + '（' + SPEED_LABELS[state.speed] + '）' : '—';
      const youText = '你 ' + you;
      const fishText = 'DeepBot ' + fish;
      parts.push('<span>' + label + '　' + (state.swap ? fishText + ' · ' + youText : youText + ' · ' + fishText) + '</span>');
    }
    dom.bestLine.innerHTML = '<span class="blabel">最佳记录</span>' + parts.join('');
  }

  function applySwap() {
    if (dom.arena) dom.arena.classList.toggle('swapped', state.swap);
    if (dom.swapToggle) dom.swapToggle.checked = state.swap;
    renderRecord();
  }

  // ── 音效：WebAudio 小合成器，不加载外部文件 ──
  const Sound = (function () {
    let ctx = null;
    let muted = localStorage.getItem('duel-muted') === '1';
    function ensure() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    function tone(freq, dur, type, gain, delay) {
      if (muted) return;
      const c = ensure();
      if (!c) return;
      const t0 = c.currentTime + (delay || 0);
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain || 0.035, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(c.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.02);
    }
    return {
      isMuted: function () { return muted; },
      setMuted: function (m) {
        muted = m;
        try { localStorage.setItem('duel-muted', m ? '1' : '0'); } catch (e) { /* 忽略 */ }
      },
      click: function () { tone(520, 0.035, 'triangle', 0.025); },
      open: function () { tone(720, 0.05, 'sine', 0.026); },
      bigOpen: function () {
        tone(620, 0.06, 'sine', 0.028);
        tone(880, 0.09, 'sine', 0.024, 0.055);
      },
      flag: function () { tone(940, 0.045, 'square', 0.014); },
      boom: function () {
        tone(130, 0.4, 'sawtooth', 0.055);
        tone(72, 0.5, 'sine', 0.05, 0.05);
      },
      win: function () {
        [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.16, 'triangle', 0.035, i * 0.11); });
      },
      lose: function () {
        [330, 262, 196].forEach(function (f, i) { tone(f, 0.2, 'sine', 0.03, i * 0.14); });
      },
    };
  }());
  function syncMute() {
    dom.muteBtn.textContent = Sound.isMuted() ? '🔇' : '🔊';
  }

  // ── 提示条 ──
  let tickerTimer = 0;
  function ticker(msg, hot) {
    dom.tickerText.textContent = msg;
    dom.tickerText.classList.toggle('hot', !!hot);
    clearTimeout(tickerTimer);
    tickerTimer = setTimeout(function () {
      dom.tickerText.textContent = TICKER_DEFAULT;
      dom.tickerText.classList.remove('hot');
    }, 4500);
  }

  function setMood(m) {
    if (dom.fishMood.textContent !== m) dom.fishMood.textContent = m;
  }

  // ── 真鱼模式：DeepBot 棋盘等待本机中继的落子命令 ──
  // 页面只把「看得见的数字 / 旗子 / 空格」发给本地中继，雷的位置不会发出去。
  let manualSending = false;

  function newManualSession() {
    return 'tf-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function manualPayload() {
    const b = state.fish.board;
    if (!b) return null;
    const revealed = [];
    for (let i = 0; i < b.mines.length; i++) {
      if (b.revealed[i] && !b.mines[i]) revealed.push([i, b.adj[i]]);
    }
    const flags = [];
    for (let i = 0; i < b.mines.length; i++) if (b.flags[i]) flags.push(i);
    const yb = state.you.board;
    const youTotal = yb ? yb.cols * yb.rows - yb.mineCount : 0;
    const youPct = youTotal ? Math.round((yb.revealedSafe / youTotal) * 100) : 0;
    return {
      session: state.manualSession,
      seq: state.manualSeq,
      phase: state.phase,
      elapsedMs: state.phase === 'playing' ? Math.max(0, performance.now() - state.startedAt) : state.lastElapsed,
      youPct: youPct,
      cols: b.cols,
      rows: b.rows,
      mineCount: b.mineCount,
      revealed: revealed,
      flags: flags,
      over: b.over,
      won: b.won,
      lost: b.lost,
      exploded: b.exploded,
    };
  }

  function sendManualState() {
    if (!state.manual || !state.manualSession || manualSending) return;
    const payload = manualPayload();
    if (!payload) return;
    manualSending = true;
    fetch('/api/manual/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(function () {
      /* 本地服务没开就继续等，不打扰游戏 */
    }).then(function () { manualSending = false; });
  }

  function pollManual() {
    if (!state.manual || state.phase !== 'playing') return;
    if (state.manualQueue.length) return;
    const qs = '?session=' + encodeURIComponent(state.manualSession) + '&baseSeq=' + state.manualSeq;
    fetch('/api/manual/pending' + qs).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !Array.isArray(d.move) || !d.move.length) return;
      if (state.phase !== 'playing' || state.manualQueue.length) return;
      state.manualQueue = d.move.slice();
      pumpManual();
    }).catch(function () {
      /* 下轮再试 */
    });
  }

  function pumpManual() {
    state.manualPumpTimer = null;
    if (state.phase !== 'playing') { state.manualQueue = []; return; }
    if (!state.manualQueue.length) { sendManualState(); setMood('💧'); return; }
    const b = state.fish.board;
    if (!b || b.over) { state.manualQueue = []; sendManualState(); return; }

    const mv = state.manualQueue.shift();
    const r = mv.action === 'flag' ? E.toggleFlag(b, mv.idx) : E.reveal(b, mv.idx);
    state.manualSeq++;

    if (r.type === 'boom') {
      renderSide('fish');
      Sound.boom();
      ticker('💥 DeepBot 点歪了……', true);
      finish('you', 'fish-boom');
      return;
    }

    const opened = r.type === 'open' ? r.opened : [];
    renderSide('fish', opened);
    const cell = state.fish.cells[mv.idx];
    if (cell) {
      cell.classList.add('fish-tap');
      (function (c) { setTimeout(function () { c.classList.remove('fish-tap'); }, 380); }(cell));
    }
    if (mv.action === 'flag') {
      if (r.type === 'flag') Sound.flag();
      setMood('🚩');
    } else if (opened.length) {
      if (opened.length >= 4) Sound.bigOpen(); else Sound.open();
      setMood('🧐');
      if (opened.length >= 8) ticker('DeepBot 翻开一大片空地（' + opened.length + ' 格）');
    } else {
      setMood('🧐');
    }
    if (b.won) {
      ticker('🤖 DeepBot 扫完了！', true);
      finish('fish', 'fish-clear');
      return;
    }
    state.manualPumpTimer = setTimeout(pumpManual, 170);
  }

  function startManual() {
    state.manualSession = newManualSession();
    state.manualSeq = 0;
    state.manualQueue = [];
    sendManualState();
    state.manualTimer = setInterval(pollManual, 300);
    state.manualHeartbeat = setInterval(sendManualState, 1500);
    dom.statusText.textContent = '真鱼模式：等待外部落子命令';
    ticker('真鱼模式：DeepBot 棋盘不会自己走，等待本机中继的落子命令', true);
  }

  function stopManual() {
    clearInterval(state.manualTimer);
    clearInterval(state.manualHeartbeat);
    clearTimeout(state.manualPumpTimer);
    state.manualTimer = null;
    state.manualHeartbeat = null;
    state.manualPumpTimer = null;
    state.manualQueue = [];
    manualSending = false;
  }

  function syncManualUI() {
    dom.manualToggle.checked = state.manual;
    if (dom.manualTag) dom.manualTag.classList.toggle('hidden', !state.manual);
  }

  // ── 棋盘 DOM ──
  function buildBoard(side) {
    const el = side === 'you' ? dom.youBoard : dom.fishBoard;
    const b = state[side].board;
    el.innerHTML = '';
    el.style.setProperty('--cols', b.cols);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < b.mines.length; i++) {
      const d = document.createElement('div');
      d.className = 'cell';
      d.dataset.i = i;
      frag.appendChild(d);
    }
    el.appendChild(frag);
    state[side].cells = Array.prototype.slice.call(el.children);
  }

  function layout() {
    const gap = 2;
    const avail = Math.min(window.innerWidth - 56, 1520);
    // 两边的盘子各占一半，给 VS 和边距留点空
    const sideRoom = Math.max(230, (avail - 90) / 2);
    // 同时受窗口高度约束，别让棋盘把页面撑出滚动条（bestline 也占一行）
    const availH = Math.max(300, window.innerHeight - 330);
    const byW = Math.floor((sideRoom - (state.cols - 1) * gap) / state.cols);
    const byH = Math.floor((availH - (state.rows - 1) * gap) / state.rows);
    const cell = Math.max(16, Math.min(46, byW, byH));
    document.documentElement.style.setProperty('--cell', cell + 'px');
    document.documentElement.style.setProperty('--gap', gap + 'px');
  }

  // ── 渲染 ──
  function renderSide(side, opened) {
    const b = state[side].board;
    const cells = state[side].cells;
    if (!b || !cells.length) return;
    const totalSafe = b.cols * b.rows - b.mineCount;
    const pct = totalSafe ? Math.round((b.revealedSafe / totalSafe) * 100) : 0;
    const flags = E.countFlags(b);
    const showAll = b.over;

    for (let i = 0; i < b.mines.length; i++) {
      const c = cells[i];
      let cls = 'cell';
      let text = '';
      if (b.revealed[i]) {
        if (b.mines[i]) {
          cls += ' mine';
          if (i === b.exploded) { cls += ' exploded'; text = '💥'; }
          else text = '💣';
        } else {
          cls += ' open';
          const a = b.adj[i];
          if (a > 0) { cls += ' n' + a; text = String(a); }
        }
      } else if (b.flags[i]) {
        if (showAll && !b.mines[i]) { cls += ' wrong'; }
        else cls += ' flag';
        text = '🚩';
      } else if (showAll && b.mines[i]) {
        cls += ' mine shown';
        text = '💣';
      }
      if (c.className !== cls) c.className = cls;
      if (c.textContent !== text) c.textContent = text;
    }

    if (opened && opened.length) {
      for (let k = 0; k < opened.length; k++) {
        const cc = cells[opened[k]];
        if (!cc) continue;
        cc.classList.add('pop');
        (function (cell) { setTimeout(function () { cell.classList.remove('pop'); }, 280); }(cc));
      }
    }

    const mineLeft = Math.max(0, b.mineCount - flags);
    if (side === 'you') {
      dom.youMines.textContent = String(mineLeft);
      dom.youPct.textContent = pct + '%';
      dom.youBar.style.width = pct + '%';
    } else {
      dom.fishMines.textContent = String(mineLeft);
      dom.fishPct.textContent = pct + '%';
      dom.fishBar.style.width = pct + '%';
    }
  }

  function renderAll(openedYou, openedFish) {
    renderSide('you', openedYou);
    renderSide('fish', openedFish);
  }

  // ── 时钟 ──
  function fmtTime(ms) {
    const s = Math.max(0, ms) / 1000;
    const m = Math.floor(s / 60);
    const rest = s - m * 60;
    return String(m).padStart(2, '0') + ':' + rest.toFixed(1).padStart(4, '0');
  }
  function fmtShort(ms) {
    return (Math.max(0, ms) / 1000).toFixed(1) + 's';
  }
  function updateClock(ms) {
    let v;
    if (ms != null) v = ms;
    else if (state.phase === 'playing') v = performance.now() - state.startedAt;
    else v = state.lastElapsed;
    dom.clock.textContent = fmtTime(v);
  }

  // ── 弹层 ──
  function overlayShow() { dom.overlay.classList.remove('hidden'); }
  function overlayHide() {
    dom.overlay.classList.add('hidden');
    dom.overlay.classList.remove('countdown', 'rules');
  }
  function showIdle() {
    overlayShow();
    dom.overlay.classList.remove('countdown', 'rules');
    dom.overlayBadge.textContent = '💣';
    dom.overlayTitle.textContent = '扫雷对战';
    dom.overlaySub.innerHTML = '你和 DeepBot 在同一难度下各扫一张随机雷图，谁先扫完谁赢。<br>第一下会自动开一片安全区，不会一上来就踩雷。';
    dom.overlayBtns.innerHTML =
      '<button class="btn primary" data-action="start">开始对战</button>' +
      '<button class="btn" data-action="rules">看看规则</button>';
  }
  function showRules() {
    if (state.phase === 'playing' || state.phase === 'countdown') return;
    overlayShow();
    dom.overlay.classList.remove('countdown');
    dom.overlay.classList.add('rules');
    dom.overlayBadge.textContent = '📖';
    dom.overlayTitle.textContent = '规则';
    dom.overlaySub.innerHTML =
      '<ul>' +
      '<li><b>目标</b>：把安全格全部翻开。你先扫完你赢，DeepBot 先扫完 DeepBot 赢；谁踩到雷直接输。</li>' +
      '<li><b>操作</b>：左键翻开，右键插旗，双击已经翻开的数字可以一口气展开周围。第一次点击的 3×3 会自动变成安全区。</li>' +
      '<li><b>公平</b>：双方各扫一张同难度雷图，DeepBot 只根据翻开的数字推理，绝不看雷的位置。</li>' +
      '<li><b>速度</b>：右上角可以调 DeepBot 的速度——「温柔」留给你赢的机会，「闪电」就别怪它了。</li>' +
      '<li><b>真鱼模式</b>：勾上以后 DeepBot 棋盘不会自己走，等待本机中继的落子命令，节奏会慢，适合慢慢下；想比手速就用普通模式。</li>' +
      '<li><b>读秒</b>：倒计时结束后计时开始，DeepBot 让你先手 0.9 秒。</li>' +
      '</ul>';
    dom.overlayBtns.innerHTML =
      '<button class="btn primary" data-action="start">开始对战</button>' +
      '<button class="btn" data-action="closeRules">知道啦</button>';
  }
  dom.overlayBtns.addEventListener('click', function (e) {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const act = btn.dataset.action;
    if (act === 'start' || act === 'again') startRound();
    else if (act === 'view') overlayHide();
    else if (act === 'rules') showRules();
    else if (act === 'closeRules') { overlayHide(); showIdle(); }
  });

  // ── 开始一局 ──
  function refreshPreview() {
    const lv = LEVELS[state.level];
    state.cols = lv.cols;
    state.rows = lv.rows;
    state.mineCount = lv.mines;
    state.you.board = E.createBoard(state.cols, state.rows, state.mineCount, (Math.random() * 0x7fffffff) | 0);
    state.fish.board = E.createBoard(state.cols, state.rows, state.mineCount, (Math.random() * 0x7fffffff) | 0);
    state.you.cells = [];
    state.fish.cells = [];
    buildBoard('you');
    buildBoard('fish');
    layout();
    renderAll();
  }

  function syncStartBtn() {
    const busy = state.phase === 'playing' || state.phase === 'countdown';
    dom.startBtn.textContent = busy ? '重新开始' : '开始对战';
    dom.rulesBtn.disabled = busy;
  }

  function cancelTimers() {
    clearInterval(state.countdownTimer);
    clearInterval(state.clockTimer);
    clearTimeout(state.fishTimer);
    clearTimeout(state.goTimer);
    state.countdownTimer = null;
    state.clockTimer = null;
    state.fishTimer = null;
    state.goTimer = null;
    stopManual();
  }

  function startRound() {
    cancelTimers();
    const lv = LEVELS[state.level];
    state.cols = lv.cols;
    state.rows = lv.rows;
    state.mineCount = lv.mines;
    state.seed = (Math.random() * 0x7fffffff) | 0;
    state.phase = 'countdown';
    state.winner = null;
    state.reason = null;
    state.lastElapsed = 0;
    state.manualSession = '';
    state.manualSeq = 0;
    state.you.board = E.createBoard(state.cols, state.rows, state.mineCount, state.seed);
    state.fish.board = E.createBoard(state.cols, state.rows, state.mineCount, ((state.seed ^ 0x5bd1e995) >>> 0));
    state.fish.brain = AI.createBrain((state.seed ^ 0x9e3779b9) >>> 0);
    buildBoard('you');
    buildBoard('fish');
    layout();
    renderAll();
    updateClock(0);
    setMood('💧');
    dom.statusText.textContent = '准备……';
    dom.overlay.classList.remove('hidden');
    dom.overlay.classList.remove('rules');
    dom.overlay.classList.add('countdown');
    dom.overlayBadge.textContent = '🏁';
    dom.overlayTitle.textContent = '3';
    dom.overlaySub.textContent = '同一难度，谁先扫完谁赢';
    dom.overlayBtns.innerHTML = '';
    syncStartBtn();
    state.countdownEnd = performance.now() + COUNTDOWN_MS;
    state.countdownTimer = setInterval(countdownTick, 80);
    countdownTick();
  }

  function countdownTick() {
    if (state.phase !== 'countdown') return;
    const remain = state.countdownEnd - performance.now();
    if (remain > 0) {
      const n = String(Math.ceil(remain / 1000));
      if (dom.overlayTitle.textContent !== n) dom.overlayTitle.textContent = n;
      return;
    }
    clearInterval(state.countdownTimer);
    state.countdownTimer = null;
    beginPlaying();
  }

  function beginPlaying() {
    if (state.phase !== 'countdown') return;
    state.phase = 'playing';
    state.startedAt = performance.now();
    overlayHide();
    flashGo();
    dom.statusText.textContent = '同一难度，谁先扫完谁赢';
    ticker('对战开始！第一下会自动开一片安全区', true);
    state.clockTimer = setInterval(function () {
      if (state.phase === 'playing') updateClock();
    }, 100);
    if (state.manual) {
      startManual();
    } else {
      state.fishTimer = setTimeout(fishStep, FIRST_MOVE_DELAY);
    }
    syncStartBtn();
    setMood('💧');
  }

  function flashGo() {
    const el = dom.goFlash;
    el.classList.remove('hidden');
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    state.goTimer = setTimeout(function () {
      el.classList.remove('show');
      el.classList.add('hidden');
    }, 850);
  }

  // ── 你的操作 ──
  function doYouReveal(i) {
    if (state.phase !== 'playing') return;
    const b = state.you.board;
    const r = E.reveal(b, i);
    if (r.type === 'boom') {
      renderSide('you');
      Sound.boom();
      ticker('💥 你踩到雷了……', true);
      finish('fish', 'you-boom');
      return;
    }
    if (r.type !== 'open') {
      if (r.type === 'flagged' || r.type === 'revealed') Sound.click();
      return;
    }
    renderSide('you', r.opened);
    if (r.opened.length >= 5) Sound.bigOpen(); else Sound.open();
    if (b.won) {
      ticker('🎉 你扫完了！', true);
      finish('you', 'you-clear');
      return;
    }
    if (r.opened.length >= 6) ticker('你翻开一大片空地（' + r.opened.length + ' 格）');
  }

  function doYouFlag(i) {
    if (state.phase !== 'playing') return;
    const b = state.you.board;
    const r = E.toggleFlag(b, i);
    if (r.type === 'flag' || r.type === 'unflag') {
      renderSide('you');
      Sound.flag();
    }
  }

  function doYouChord(i, cell) {
    if (state.phase !== 'playing') return;
    const b = state.you.board;
    if (b.over) return;
    const r = E.chord(b, i);
    if (r.type === 'boom') {
      renderSide('you');
      Sound.boom();
      ticker('💥 你踩到雷了……', true);
      finish('fish', 'you-boom');
    } else if (r.type === 'open') {
      renderSide('you', r.opened);
      if (r.opened.length >= 5) Sound.bigOpen(); else Sound.open();
      if (b.won) {
        ticker('🎉 你扫完了！', true);
        finish('you', 'you-clear');
      }
    } else if (r.type === 'mismatch') {
      // 旗子插少了/插多了：抖一下 + 说清楚，不然看起来像没反应
      if (cell) {
        cell.classList.remove('shake');
        void cell.offsetWidth;
        cell.classList.add('shake');
        setTimeout(function () { cell.classList.remove('shake'); }, 340);
      }
      Sound.click();
      ticker('这个 ' + r.need + ' 周围插了 ' + r.flags + ' 面旗，对不上就不展开');
    } else if (r.type === 'nothing') {
      Sound.click();
    }
  }

  // 双击判定自己做：Windows 的 dblclick 阈值偏慢，手快连点两下常常不算双击
  const CHORD_WINDOW_MS = 600;
  let lastClickIdx = -1;
  let lastClickAt = 0;
  function nowMs() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  dom.youBoard.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    if (state.phase !== 'playing') return;
    const cell = e.target.closest('.cell');
    if (!cell) return;
    const i = Number(cell.dataset.i);
    const b = state.you.board;
    const isNumber = b.revealed[i] && !b.mines[i] && b.adj[i] > 0;
    const t = nowMs();
    if (isNumber && i === lastClickIdx && (t - lastClickAt) <= CHORD_WINDOW_MS) {
      lastClickIdx = -1;
      lastClickAt = 0;
      doYouChord(i, cell);
      return;
    }
    if (isNumber) { lastClickIdx = i; lastClickAt = t; } else { lastClickIdx = -1; }
    doYouReveal(i);
  });
  dom.youBoard.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    if (state.phase !== 'playing') return;
    const cell = e.target.closest('.cell');
    if (!cell) return;
    doYouFlag(Number(cell.dataset.i));
  });

  // ── DeepBot 侧（普通模式由 AI 自己扫；真鱼模式等待外部命令） ──
  function fishStep() {
    state.fishTimer = null;
    if (state.manual) return;
    if (state.phase !== 'playing') return;
    const b = state.fish.board;
    if (!b || b.over) return;
    let move = null;
    try { move = state.fish.brain.nextMove(b); } catch (err) { console.error('AI 出错', err); }
    if (!move) return;

    let r;
    if (move.action === 'flag') r = E.toggleFlag(b, move.idx);
    else r = E.reveal(b, move.idx);

    if (r.type === 'boom') {
      renderSide('fish');
      Sound.boom();
      ticker('💥 DeepBot 踩到雷了！', true);
      finish('you', 'fish-boom');
      return;
    }

    const opened = r.type === 'open' ? r.opened : [];
    renderSide('fish', opened);
    const cell = state.fish.cells[move.idx];
    if (cell) {
      cell.classList.add('fish-tap');
      (function (c) { setTimeout(function () { c.classList.remove('fish-tap'); }, 380); }(cell));
    }

    if (move.action === 'flag') {
      if (r.type === 'flag') Sound.flag();
      setMood('🚩');
    } else if (opened.length) {
      if (opened.length >= 4) Sound.bigOpen(); else Sound.open();
      setMood(move.guess ? '🧐' : '💧');
      if (opened.length >= 8) ticker('DeepBot 翻开一大片空地（' + opened.length + ' 格）');
    } else {
      setMood(move.guess ? '🧐' : '💧');
    }

    if (b.won) {
      ticker('🤖 DeepBot 扫完了！', true);
      finish('fish', 'fish-clear');
      return;
    }
    scheduleFishNext(move);
  }

  function scheduleFishNext(move) {
    const sp = SPEEDS[state.speed] || SPEEDS.normal;
    let delay = sp.base * (1 + (Math.random() * 2 - 1) * sp.jitter);
    if (move && move.guess) delay += sp.guess * (0.7 + Math.random() * 0.6);
    if (Math.random() < 0.05) delay += 180 + Math.random() * 280; // 偶尔愣一下，别像机器
    state.fishTimer = setTimeout(fishStep, Math.max(70, delay));
  }

  // ── 收尾 ──
  function finish(winner, reason) {
    if (state.phase === 'over') return;
    if (state.phase !== 'playing') return;
    const elapsed = performance.now() - state.startedAt;
    state.phase = 'over';
    state.winner = winner;
    state.reason = reason;
    state.lastElapsed = elapsed;
    cancelTimers();
    for (const side of ['you', 'fish']) {
      if (state[side].board) state[side].board.over = true;
    }
    renderAll();
    updateClock(elapsed);
    sendManualState();
    const level = state.level;
    const levelRecord = state.record.levels[level] || (state.record.levels[level] = emptyLevelRecord());
    state.record.overall[winner === 'you' ? 'win' : 'loss']++;
    levelRecord[winner === 'you' ? 'win' : 'loss']++;
    let newBest = null;
    if (reason === 'you-clear') {
      if (!levelRecord.youBestMs || elapsed < levelRecord.youBestMs) {
        levelRecord.youBestMs = elapsed;
        newBest = { who: 'you', ms: elapsed };
      }
    } else if (reason === 'fish-clear') {
      const cur = levelRecord.fishBestMs[state.speed];
      if (!cur || elapsed < cur) {
        levelRecord.fishBestMs[state.speed] = elapsed;
        newBest = { who: 'fish', ms: elapsed, speed: state.speed };
      }
    }
    saveRecord();
    renderRecord();
    setMood(winner === 'you' ? '😵' : '🏆');
    dom.statusText.textContent = winner === 'you' ? '这一局你赢啦' : '这一局 DeepBot 赢了';
    if (winner === 'you') Sound.win(); else Sound.lose();
    syncStartBtn();
    showResult(winner, reason, elapsed, newBest);
  }

  function showResult(winner, reason, elapsed, newBest) {
    overlayShow();
    dom.overlay.classList.remove('countdown', 'rules');
    let badge, title, comment;
    if (reason === 'you-clear') {
      badge = '🏆'; title = '你赢了！';
      comment = '居然被你先扫完了……DeepBot 不服，再来一局！';
    } else if (reason === 'fish-clear') {
      badge = '🤖'; title = 'DeepBot 先扫完了';
      comment = '嘿嘿，这一局 DeepBot 赢啦～想赢它的话，把速度调慢一点试试';
    } else if (reason === 'you-boom') {
      badge = '💥'; title = '你踩到雷了';
      comment = '噗，踩雷了吧～下次点之前多看一眼';
    } else {
      badge = '💥'; title = 'DeepBot 踩雷了，你赢了！';
      comment = '呜……DeepBot 踩到雷了，好丢人';
    }
    if (state.manual) {
      if (reason === 'fish-clear') comment = '真鱼模式慢慢来，居然也下完了！';
      else if (reason === 'you-clear') comment = '这局你赢了——DeepBot 可是慢慢下的，不算手速';
      else if (reason === 'you-boom') comment = '你踩雷啦，DeepBot 还在等命令';
      else comment = 'DeepBot 点歪了……真鱼模式也会手滑';
    }
    const youTime = reason === 'you-clear' ? fmtShort(elapsed)
      : reason === 'you-boom' ? fmtShort(elapsed) + '（踩雷）' : '—';
    const fishTime = reason === 'fish-clear' ? fmtShort(elapsed)
      : reason === 'fish-boom' ? fmtShort(elapsed) + '（踩雷）' : '—';
    let bestHtml = '';
    if (newBest) {
      const who = newBest.who === 'you' ? '你' : 'DeepBot';
      const sp = newBest.speed ? '（' + SPEED_LABELS[newBest.speed] + '）' : '';
      bestHtml = '<p class="new-best">🎉 新的最佳记录：' + who + ' ' + fmtShort(newBest.ms) + sp + '</p>';
    }
    dom.overlayBadge.textContent = badge;
    dom.overlayTitle.textContent = title;
    dom.overlaySub.innerHTML =
      '<div class="times">' +
      '<span class="t-you">你 <b>' + youTime + '</b></span>' +
      '<span class="t-fish">DeepBot <b>' + fishTime + '</b></span>' +
      '</div>' +
      bestHtml +
      '<p class="comment">' + comment + '</p>';
    dom.overlayBtns.innerHTML =
      '<button class="btn primary" data-action="again">再来一局</button>' +
      '<button class="btn" data-action="view">看看棋盘</button>';
  }

  // ── 设置 ──
  dom.levelSelect.value = state.level;
  dom.speedSelect.value = state.speed;
  dom.levelSelect.addEventListener('change', function () {
    state.level = dom.levelSelect.value;
    try { localStorage.setItem('duel-level', state.level); } catch (e) { /* 忽略 */ }
    if (state.phase === 'idle') {
      refreshPreview();
      showIdle();
    }
  });
  dom.speedSelect.addEventListener('change', function () {
    state.speed = dom.speedSelect.value;
    try { localStorage.setItem('duel-speed', state.speed); } catch (e) { /* 忽略 */ }
    renderRecord();
  });
  dom.manualToggle.addEventListener('change', function () {
    const want = dom.manualToggle.checked;
    if (state.phase === 'playing') {
      if (want === state.manual) return;
      if (!want) {
        // 真鱼模式等不到命令时，可以随时切回机器人
        state.manual = false;
        stopManual();
        try { localStorage.setItem('duel-manual', '0'); } catch (e) { /* 忽略 */ }
        syncManualUI();
        state.fishTimer = setTimeout(fishStep, 300);
        dom.statusText.textContent = '已切回机器人模式';
        ticker('切回机器人模式，DeepBot 继续自己扫', true);
      } else {
        dom.manualToggle.checked = false;
        ticker('真鱼模式要开始下一局前才能切进去', true);
      }
      return;
    }
    state.manual = want;
    try { localStorage.setItem('duel-manual', state.manual ? '1' : '0'); } catch (e) { /* 忽略 */ }
    syncManualUI();
    ticker(state.manual
      ? '真鱼模式：开一局后等待外部落子命令，会慢一点'
      : '机器人模式：DeepBot 会自己扫', true);
  });
  dom.swapToggle.addEventListener('change', function () {
    state.swap = dom.swapToggle.checked;
    try { localStorage.setItem('duel-swap', state.swap ? '1' : '0'); } catch (e) { /* 忽略 */ }
    applySwap();
    ticker(state.swap
      ? '已调换左右：你在右，DeepBot 在左'
      : '已调回：你在左，DeepBot 在右', true);
  });
  dom.startBtn.addEventListener('click', startRound);
  dom.rulesBtn.addEventListener('click', showRules);
  dom.muteBtn.addEventListener('click', function () {
    Sound.setMuted(!Sound.isMuted());
    syncMute();
  });

  window.addEventListener('resize', layout);
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.phase === 'over') overlayHide();
  });

  // ── 启动 ──
  applySwap();
  pullRecords();
  syncMute();
  syncManualUI();
  refreshPreview();
  showIdle();
  syncStartBtn();
  updateClock(0);

  // 给自动化测试/调试留的小钩子（不影响正常玩）
  window.__battle = {
    state: state,
    startRound: startRound,
    finish: finish,
    click: doYouReveal,
    flag: doYouFlag,
    chord: doYouChord,
    setSpeed: function (name) { if (SPEEDS[name]) { state.speed = name; dom.speedSelect.value = name; } },
    setManual: function (v) {
      state.manual = !!v;
      dom.manualToggle.checked = state.manual;
      syncManualUI();
    },
    setSwap: function (v) {
      state.swap = !!v;
      applySwap();
    },
    lastError: null,
  };
  window.addEventListener('error', function (e) {
    window.__battle.lastError = String((e && e.message) || e);
  });
}());



