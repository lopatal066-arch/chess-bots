import {
  ChessEngine, START_FEN, WHITE, BLACK,
  FLAG_CAPTURE, FLAG_CASTLE,
  moveFrom, moveTo, movePromo, moveFlags, getGameStatus,
} from './engine.js';
import { chooseMoveFromEngine } from './ai.js';

const REWARDS = Object.freeze({
  easy: 'https://lopa',
  medium: 'tal066-arch.githu',
  hard: 'b.io/hidden-message/',
});

const PROGRESS_BITS = { easy: 1, medium: 2, hard: 4 };
const STORAGE_KEY = 'chessLevelsProgress';
const PIECE_LETTER = { 1: 'P', 2: 'N', 3: 'B', 4: 'R', 5: 'Q', 6: 'K' };
const MIN_BOT_DELAY = 240;
const MUSIC_SRC = 'media/music.mp3';

const boardEl = document.getElementById('board');
const levelButtons = Array.from(document.querySelectorAll('.level'));
const rewardLayer = document.getElementById('reward-layer');
const rewardCode = document.getElementById('reward-code');
const rewardCopy = document.getElementById('reward-copy');
const rewardClose = document.getElementById('reward-close');
const promoLayer = document.getElementById('promo-layer');
const promoButtons = Array.from(document.querySelectorAll('.promo-piece'));
const endVeil = document.getElementById('end-veil');
const endCard = endVeil.querySelector('.end-card');
const endIcon = document.getElementById('end-icon');
const endRestart = document.getElementById('end-restart');
const musicBtn = document.getElementById('music-btn');
const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  engine: new ChessEngine(START_FEN),
  level: null,
  selectedSq: -1,
  movesForSelected: [],
  lastMove: 0,
  hashHistory: [],
  thinking: false,
  gameOver: false,
  status: null,
  progress: loadProgress(),
  pendingPromotion: null,
  aiRequestId: 0,
  aiSequence: 0,
  pendingAi: null,
  worker: null,
  workerBroken: false,
  rewardToken: 0,
  rewardTimer: 0,
  rewardLevel: null,
  endType: null,
  copiedTimer: 0,
  musicUnlocked: false,
  musicPlaying: false,
  audio: null,
};

const squareEls = new Map();
const squaresInOrder = [];

// ---------- Board setup ----------

for (let row = 0; row < 8; row++) {
  const rank = 7 - row;
  for (let file = 0; file < 8; file++) {
    const sq = rank * 16 + file;
    const el = document.createElement('div');
    el.className = 'square ' + (((rank + file) & 1) ? 'light' : 'dark');
    el.dataset.sq = String(sq);
    boardEl.appendChild(el);
    squareEls.set(sq, el);
    squaresInOrder.push(sq);
  }
}

// ---------- Progress ----------

function loadProgress() {
  try {
    const v = parseInt(window.localStorage.getItem(STORAGE_KEY) || '0', 10);
    return Number.isFinite(v) ? (v & 7) : 0;
  } catch (err) {
    return 0;
  }
}

function saveProgress() {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(state.progress & 7));
  } catch (err) { /* storage unavailable */ }
}

function isUnlocked(lvl) {
  if (lvl === 'easy') return true;
  if (lvl === 'medium') return (state.progress & PROGRESS_BITS.easy) !== 0;
  if (lvl === 'hard') return (state.progress & PROGRESS_BITS.medium) !== 0;
  return false;
}

function isDone(lvl) {
  return (state.progress & PROGRESS_BITS[lvl]) !== 0;
}

function updateLevels() {
  for (const btn of levelButtons) {
    const lvl = btn.dataset.level;
    const unlocked = isUnlocked(lvl);
    const done = isDone(lvl);
    const active = state.level === lvl;
    btn.disabled = !unlocked;
    btn.classList.toggle('is-locked', !unlocked);
    btn.classList.toggle('is-done', done);
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');

    let mark = 'play';
    if (!unlocked) mark = 'lock';
    else if (active && state.thinking) mark = 'loader';
    else if (done) mark = 'check';
    btn.dataset.mark = mark;
  }
}

// ---------- Rendering ----------

function pieceMarkup(p) {
  const color = (p >> 3) === WHITE ? 'w' : 'b';
  const kind = (p >> 3) === WHITE ? 'white' : 'black';
  return `<img class="piece ${kind}" src="pieces/${color}${PIECE_LETTER[p & 7]}.svg" alt="" draggable="false">`;
}

function renderPieces() {
  for (const sq of squaresInOrder) {
    const el = squareEls.get(sq);
    const p = state.engine.board[sq];
    if (el._piece !== p) {
      el._piece = p;
      if (p) el.innerHTML = pieceMarkup(p);
      else el.textContent = '';
    }
  }
}

function humanCanAct() {
  return !!state.level && !state.gameOver && !state.thinking && !state.pendingPromotion &&
    state.engine.turn === WHITE;
}

function animateMove(move) {
  if (reducedMotion || !move || typeof Element.prototype.animate !== 'function') return;
  const slide = (fromSq, toSq) => {
    const fromEl = squareEls.get(fromSq);
    const toEl = squareEls.get(toSq);
    if (!fromEl || !toEl) return;
    const img = toEl.querySelector('.piece');
    if (!img) return;
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (!dx && !dy) return;
    img.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }],
      { duration: 200, easing: 'cubic-bezier(0.2, 0.72, 0.24, 1)' }
    );
  };
  const from = moveFrom(move);
  const to = moveTo(move);
  slide(from, to);
  if (moveFlags(move) & FLAG_CASTLE) {
    let rookFrom, rookTo;
    if (to === 6) { rookFrom = 7; rookTo = 5; }
    else if (to === 2) { rookFrom = 0; rookTo = 3; }
    else if (to === 118) { rookFrom = 119; rookTo = 117; }
    else { rookFrom = 112; rookTo = 115; }
    slide(rookFrom, rookTo);
  }
}

function renderBoard(animateMoveCode = 0) {
  renderPieces();
  const active = humanCanAct();
  const checkSq = state.engine.inCheck(state.engine.turn) ? state.engine.kingSq[state.engine.turn] : -1;
  const lastFrom = state.lastMove ? moveFrom(state.lastMove) : -1;
  const lastTo = state.lastMove ? moveTo(state.lastMove) : -1;

  for (const sq of squaresInOrder) {
    const el = squareEls.get(sq);
    const p = state.engine.board[sq];

    let target = false;
    let capture = false;
    let moveHere = false;
    for (let i = 0; i < state.movesForSelected.length; i++) {
      const m = state.movesForSelected[i];
      if (moveTo(m) === sq) {
        moveHere = true;
        if (moveFlags(m) & FLAG_CAPTURE) capture = true;
        else target = true;
      }
    }
    if (sq === state.selectedSq) {
      target = false;
      capture = false;
      moveHere = false;
    }

    el.classList.toggle('last', sq === lastFrom || sq === lastTo);
    el.classList.toggle('selected', sq === state.selectedSq);
    el.classList.toggle('in-check', sq === checkSq);
    el.classList.toggle('target', target);
    el.classList.toggle('capture', capture);
    el.classList.toggle('can-pick', active && p !== 0 && (p >> 3) === state.engine.turn);
    el.classList.toggle('can-move', active && moveHere);
  }

  if (animateMoveCode) animateMove(animateMoveCode);
}

// ---------- Game flow ----------

function clearTimers() {
  if (state.rewardTimer) {
    clearTimeout(state.rewardTimer);
    state.rewardTimer = 0;
  }
}

function teardownWorker() {
  state.pendingAi = null;
  if (state.worker) {
    try { state.worker.terminate(); } catch (err) { /* ignore */ }
    state.worker = null;
  }
}

function closeRewardLayer() {
  rewardLayer.hidden = true;
  rewardCopy.classList.remove('copied');
  if (state.copiedTimer) {
    clearTimeout(state.copiedTimer);
    state.copiedTimer = 0;
  }
  state.rewardLevel = null;
}

function hideEndVeil() {
  endVeil.hidden = true;
  endIcon.textContent = '';
  delete endCard.dataset.result;
  state.endType = null;
}

function closePromotion() {
  promoLayer.hidden = true;
  state.pendingPromotion = null;
}

function startLevel(lvl) {
  if (!isUnlocked(lvl)) return;
  clearTimers();
  teardownWorker();
  closeRewardLayer();
  closePromotion();
  hideEndVeil();

  state.aiRequestId++;
  state.rewardToken++;
  state.level = lvl;
  state.engine.reset(START_FEN);
  state.hashHistory = [state.engine.hash];
  state.selectedSq = -1;
  state.movesForSelected = [];
  state.lastMove = 0;
  state.thinking = false;
  state.gameOver = false;
  state.status = null;
  state.pendingPromotion = null;
  resetMusic();
  state.musicUnlocked = false;
  musicBtn.hidden = true;

  updateLevels();
  renderBoard();
}

function ensureWorker() {
  if (state.worker || state.workerBroken) return state.worker;
  try {
    const worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const msg = event.data || {};
      const pending = state.pendingAi;
      if (!pending || msg.id !== pending.id) return;
      state.pendingAi = null;
      if (msg.error || !msg.move) {
        fallbackThink(pending);
        return;
      }
      completeBotThink(pending, msg.move);
    };
    worker.onerror = (event) => {
      const pending = state.pendingAi;
      state.pendingAi = null;
      state.workerBroken = true;
      try { worker.terminate(); } catch (err) { /* ignore */ }
      if (state.worker === worker) state.worker = null;
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (pending) fallbackThink(pending);
    };
    state.worker = worker;
  } catch (err) {
    state.workerBroken = true;
    state.worker = null;
  }
  return state.worker;
}

function requestBotMove() {
  if (state.gameOver || !state.level) return;
  const pending = {
    id: ++state.aiSequence,
    gameId: state.aiRequestId,
    level: state.level,
    fen: state.engine.fen(),
    historyHashes: state.hashHistory.slice(),
    started: performance.now(),
  };
  state.pendingAi = pending;
  const worker = ensureWorker();
  if (worker) {
    try {
      worker.postMessage({
        id: pending.id,
        level: pending.level,
        fen: pending.fen,
        historyHashes: pending.historyHashes,
      });
      return;
    } catch (err) {
      state.pendingAi = null;
    }
  }
  fallbackThink(pending);
}

function fallbackThink(pending) {
  window.setTimeout(() => {
    if (state.aiRequestId !== pending.gameId || state.level !== pending.level ||
        state.gameOver || !state.thinking || state.engine.turn !== BLACK) return;
    let move = 0;
    try {
      const local = new ChessEngine(pending.fen);
      move = chooseMoveFromEngine(local, pending.level, { historyHashes: pending.historyHashes });
    } catch (err) {
      move = 0;
    }
    if (!move) {
      const legal = state.engine.generateLegalMoves();
      move = legal.length ? legal[(Math.random() * legal.length) | 0] : 0;
    }
    if (!move) return;
    completeBotThink(pending, move);
  }, 30);
}

function completeBotThink(pending, move) {
  if (state.aiRequestId !== pending.gameId || state.level !== pending.level ||
      state.gameOver || !state.thinking) return;
  const elapsed = performance.now() - pending.started;
  const delay = Math.max(0, MIN_BOT_DELAY - elapsed);
  const apply = () => {
    if (state.aiRequestId !== pending.gameId || state.level !== pending.level ||
        state.gameOver || !state.thinking || state.engine.turn !== BLACK) return;
    const legal = state.engine.generateLegalMoves();
    let chosen = legal.find((m) =>
      moveFrom(m) === moveFrom(move) && moveTo(m) === moveTo(move) && movePromo(m) === movePromo(move)
    );
    if (!chosen && legal.length) {
      try {
        const local = new ChessEngine(state.engine.fen());
        const m2 = chooseMoveFromEngine(local, pending.level, { historyHashes: state.hashHistory.slice() });
        chosen = legal.find((m) =>
          moveFrom(m) === moveFrom(m2) && moveTo(m) === moveTo(m2) && movePromo(m) === movePromo(m2)
        );
      } catch (err) { /* ignore */ }
      if (!chosen) chosen = legal[(Math.random() * legal.length) | 0];
    }
    if (chosen) commitMove(chosen);
  };
  if (delay > 0) window.setTimeout(apply, delay);
  else apply();
}

function commitMove(move) {
  const mover = state.engine.turn;
  const movedPiece = state.engine.board[moveFrom(move)];
  const humanKingMove = mover === WHITE && (movedPiece & 7) === 6;

  state.engine.makeMove(move);
  state.lastMove = move;
  state.hashHistory.push(state.engine.hash);
  state.selectedSq = -1;
  state.movesForSelected = [];
  state.thinking = false;

  if (humanKingMove && state.level === 'medium' && !state.musicUnlocked) {
    state.musicUnlocked = true;
    musicBtn.hidden = false;
  }

  const status = getGameStatus(state.engine, state.hashHistory);
  state.status = status;

  if (status.over) {
    state.gameOver = true;
    if (status.winner === WHITE) {
      state.progress |= PROGRESS_BITS[state.level];
      saveProgress();
      updateLevels();
      renderBoard(move);
      scheduleReward();
    } else {
      updateLevels();
      renderBoard(move);
      showEndVeil(status.winner === null ? 'draw' : 'loss');
    }
    return;
  }

  if (state.engine.turn === BLACK) {
    state.thinking = true;
    updateLevels();
    renderBoard(move);
    requestBotMove();
    return;
  }

  updateLevels();
  renderBoard(move);
}

function scheduleReward() {
  const lvl = state.level;
  const token = ++state.rewardToken;
  clearTimers();
  state.rewardTimer = window.setTimeout(() => {
    state.rewardTimer = 0;
    if (token !== state.rewardToken || state.level !== lvl || !state.gameOver ||
        !state.status || state.status.winner !== WHITE) return;
    openReward(REWARDS[lvl], lvl);
  }, 460);
}

function openReward(fragment, lvl) {
  state.rewardLevel = lvl;
  rewardCode.textContent = fragment;
  rewardCopy.classList.remove('copied');
  rewardCopy.setAttribute('aria-label', 'Копировать');
  rewardLayer.hidden = false;
  window.requestAnimationFrame(() => {
    try { rewardCopy.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
  });
}

function closeRewardAndReveal() {
  if (rewardLayer.hidden) return;
  const lvl = state.rewardLevel;
  closeRewardLayer();
  if (state.gameOver && state.level === lvl && state.status && state.status.winner === WHITE) {
    showEndVeil('win');
  }
}

function showEndVeil(type) {
  state.endType = type;
  endCard.dataset.result = type;
  if (type === 'draw') {
    endIcon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-draw"/></svg>';
  } else {
    endIcon.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><use href="#i-crown"/></svg>';
  }
  endVeil.hidden = false;
}

// ---------- Music ----------

function getAudio() {
  if (!state.audio) {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.src = MUSIC_SRC;
    audio.loop = true;
    audio.addEventListener('ended', () => setMusicPlaying(false));
    state.audio = audio;
  }
  return state.audio;
}

function setMusicPlaying(playing) {
  state.musicPlaying = playing;
  musicBtn.classList.toggle('is-playing', playing);
  musicBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
  musicBtn.setAttribute('aria-label', playing ? 'Пауза' : 'Послушать музыку');
}

function resetMusic() {
  if (state.audio) {
    try {
      state.audio.pause();
      state.audio.currentTime = 0;
    } catch (err) { /* ignore */ }
  }
  setMusicPlaying(false);
}

async function toggleMusic() {
  const audio = getAudio();
  if (!audio.paused) {
    audio.pause();
    setMusicPlaying(false);
    return;
  }
  try {
    await audio.play();
    if (!audio.paused) setMusicPlaying(true);
  } catch (err) {
    setMusicPlaying(false);
  }
}

musicBtn.addEventListener('click', toggleMusic);

// ---------- Input ----------

function handleSquareClick(sq) {
  if (!humanCanAct()) return;
  const p = state.engine.board[sq];

  if (state.selectedSq >= 0) {
    const candidates = state.movesForSelected.filter((m) => moveTo(m) === sq);
    if (candidates.length > 0) {
      if (candidates.some((m) => movePromo(m) !== 0)) {
        openPromotion(sq);
        return;
      }
      commitMove(candidates[0]);
      return;
    }
  }

  if (p && (p >> 3) === state.engine.turn) {
    if (state.selectedSq === sq) {
      state.selectedSq = -1;
      state.movesForSelected = [];
    } else {
      state.selectedSq = sq;
      state.movesForSelected = state.engine.generateLegalMoves().filter((m) => moveFrom(m) === sq);
    }
    renderBoard();
    return;
  }

  if (state.selectedSq !== -1) {
    state.selectedSq = -1;
    state.movesForSelected = [];
    renderBoard();
  }
}

function openPromotion(toSq) {
  state.pendingPromotion = { from: state.selectedSq, to: toSq };
  promoLayer.hidden = false;
  window.requestAnimationFrame(() => {
    if (promoButtons[0]) {
      try { promoButtons[0].focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  });
}

function choosePromotion(promoType) {
  const pending = state.pendingPromotion;
  if (!pending) return;
  const move = state.movesForSelected.find((m) =>
    moveFrom(m) === pending.from && moveTo(m) === pending.to && movePromo(m) === promoType
  );
  closePromotion();
  if (move) commitMove(move);
}

boardEl.addEventListener('click', (event) => {
  const el = event.target.closest ? event.target.closest('.square') : null;
  if (!el || !boardEl.contains(el)) return;
  handleSquareClick(Number(el.dataset.sq));
});

for (const btn of levelButtons) {
  btn.addEventListener('click', () => {
    if (btn.disabled) return;
    startLevel(btn.dataset.level);
  });
}

for (const btn of promoButtons) {
  btn.addEventListener('click', () => choosePromotion(Number(btn.dataset.promo)));
}

promoLayer.addEventListener('click', (event) => {
  if (event.target === promoLayer) closePromotion();
});

rewardClose.addEventListener('click', closeRewardAndReveal);
rewardLayer.addEventListener('click', (event) => {
  if (event.target === rewardLayer) closeRewardAndReveal();
});

rewardCopy.addEventListener('click', async () => {
  const text = rewardCode.textContent || '';
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch (err) { ok = false; }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (err) { ok = false; }
  }
  if (ok) {
    rewardCopy.classList.add('copied');
    rewardCopy.setAttribute('aria-label', 'Скопировано');
    if (state.copiedTimer) clearTimeout(state.copiedTimer);
    state.copiedTimer = window.setTimeout(() => {
      rewardCopy.classList.remove('copied');
      rewardCopy.setAttribute('aria-label', 'Копировать');
      state.copiedTimer = 0;
    }, 1500);
  }
});

endRestart.addEventListener('click', () => {
  if (state.level) startLevel(state.level);
});

window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!promoLayer.hidden) {
    closePromotion();
    renderBoard();
    return;
  }
  if (!rewardLayer.hidden) closeRewardAndReveal();
});

// ---------- Boot ----------

state.hashHistory = [state.engine.hash];
updateLevels();
renderBoard();
