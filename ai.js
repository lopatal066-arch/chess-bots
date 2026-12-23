// Evaluation and bots: easy (noisy 1-ply), medium (2-ply + quiescence), hard (iterative deepening alpha-beta).

import {
  ChessEngine, WHITE, BLACK, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  FLAG_CAPTURE, FLAG_EP, MATE, MATE_BOUND, VALID_SQUARES,
  moveFrom, moveTo, movePromo, moveFlags,
} from './engine.js';

const INF = 1000000;
const MAX_PLY = 64;
const TT_EXACT = 0;
const TT_LOWER = 1;
const TT_UPPER = 2;
const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

const VALUE = [0, 100, 320, 330, 500, 900, 0];

// Piece-square tables are written visually: first row = rank 8, last row = rank 1 (white's view).
const PST_PAWN = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
   5,  5, 10, 25, 25, 10,  5,  5,
   0,  0,  0, 20, 20,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-20,-20, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
];

const PST_KNIGHT = [
 -50,-40,-30,-30,-30,-30,-40,-50,
 -40,-20,  0,  0,  0,  0,-20,-40,
 -30,  0, 10, 15, 15, 10,  0,-30,
 -30,  5, 15, 20, 20, 15,  5,-30,
 -30,  0, 15, 20, 20, 15,  0,-30,
 -30,  5, 10, 15, 15, 10,  5,-30,
 -40,-20,  0,  5,  5,  0,-20,-40,
 -50,-40,-30,-30,-30,-30,-40,-50,
];

const PST_BISHOP = [
 -20,-10,-10,-10,-10,-10,-10,-20,
 -10,  0,  0,  0,  0,  0,  0,-10,
 -10,  0,  5, 10, 10,  5,  0,-10,
 -10,  5,  5, 10, 10,  5,  5,-10,
 -10,  0, 10, 10, 10, 10,  0,-10,
 -10, 10, 10, 10, 10, 10, 10,-10,
 -10,  5,  0,  0,  0,  0,  5,-10,
 -20,-10,-10,-10,-10,-10,-10,-20,
];

const PST_ROOK = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0,
];

const PST_QUEEN = [
 -20,-10,-10, -5, -5,-10,-10,-20,
 -10,  0,  0,  0,  0,  0,  0,-10,
 -10,  0,  5,  5,  5,  5,  0,-10,
  -5,  0,  5,  5,  5,  5,  0, -5,
   0,  0,  5,  5,  5,  5,  0, -5,
 -10,  5,  5,  5,  5,  5,  0,-10,
 -10,  0,  5,  0,  0,  0,  0,-10,
 -20,-10,-10, -5, -5,-10,-10,-20,
];

const PST_KING_MID = [
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -30,-40,-40,-50,-50,-40,-40,-30,
 -20,-30,-30,-40,-40,-30,-30,-20,
 -10,-20,-20,-20,-20,-20,-20,-10,
  20, 20,  0,  0,  0,  0, 20, 20,
  20, 30, 10,  0,  0, 10, 30, 20,
];

const PST_KING_END = [
 -50,-40,-30,-20,-20,-30,-40,-50,
 -30,-20,-10,  0,  0,-10,-20,-30,
 -30,-10, 20, 30, 30, 20,-10,-30,
 -30,-10, 30, 40, 40, 30,-10,-30,
 -30,-10, 30, 40, 40, 30,-10,-30,
 -30,-10, 20, 30, 30, 20,-10,-30,
 -30,-30,  0,  0,  0,  0,-30,-30,
 -50,-30,-30,-30,-30,-30,-30,-50,
];

const PASSED_BONUS = [0, 8, 20, 38, 65, 100, 150, 0];

// Evaluation in centipawns, from the side-to-move perspective.
export function evaluate(e) {
  const b = e.board;
  let score = 0;
  let whiteNonPawn = 0;
  let blackNonPawn = 0;
  let wBishops = 0;
  let bBishops = 0;
  const wPawnFiles = [0, 0, 0, 0, 0, 0, 0, 0];
  const bPawnFiles = [0, 0, 0, 0, 0, 0, 0, 0];
  const wMinRank = [8, 8, 8, 8, 8, 8, 8, 8];
  const bMaxRank = [-1, -1, -1, -1, -1, -1, -1, -1];

  for (let i = 0; i < 64; i++) {
    const sq = VALID_SQUARES[i];
    const p = b[sq];
    if (!p) continue;
    const t = p & 7;
    const c = p >> 3;
    const r = sq >> 4;
    const f = sq & 7;
    if (t === PAWN) {
      if (c === WHITE) {
        wPawnFiles[f]++;
        if (r < wMinRank[f]) wMinRank[f] = r;
      } else {
        bPawnFiles[f]++;
        if (r > bMaxRank[f]) bMaxRank[f] = r;
      }
    } else if (t === BISHOP) {
      if (c === WHITE) { wBishops++; whiteNonPawn += 330; } else { bBishops++; blackNonPawn += 330; }
    } else if (t === KNIGHT) {
      if (c === WHITE) whiteNonPawn += 320; else blackNonPawn += 320;
    } else if (t === ROOK) {
      if (c === WHITE) whiteNonPawn += 500; else blackNonPawn += 500;
    } else if (t === QUEEN) {
      if (c === WHITE) whiteNonPawn += 900; else blackNonPawn += 900;
    }
  }

  const endgame = whiteNonPawn + blackNonPawn <= 2400;

  for (let i = 0; i < 64; i++) {
    const sq = VALID_SQUARES[i];
    const p = b[sq];
    if (!p) continue;
    const t = p & 7;
    const c = p >> 3;
    const r = sq >> 4;
    const f = sq & 7;
    let v = 0;

    if (c === WHITE) {
      const idx = (7 - r) * 8 + f;
      if (t === PAWN) {
        v = 100 + PST_PAWN[idx];
        if (wPawnFiles[f] > 1) v -= 10;
        const left = f === 0 ? 0 : wPawnFiles[f - 1];
        const right = f === 7 ? 0 : wPawnFiles[f + 1];
        if (left === 0 && right === 0) v -= 14;
        let passed = true;
        for (let ff = f === 0 ? 0 : f - 1; ff <= (f === 7 ? 7 : f + 1); ff++) {
          if (bMaxRank[ff] > r) { passed = false; break; }
        }
        if (passed) v += PASSED_BONUS[r];
      } else if (t === KNIGHT) {
        v = 320 + PST_KNIGHT[idx];
      } else if (t === BISHOP) {
        v = 330 + PST_BISHOP[idx];
      } else if (t === ROOK) {
        v = 500 + PST_ROOK[idx];
        if (wPawnFiles[f] === 0) v += bPawnFiles[f] === 0 ? 18 : 9;
      } else if (t === QUEEN) {
        v = 900 + PST_QUEEN[idx];
      } else {
        v = endgame ? PST_KING_END[idx] : PST_KING_MID[idx];
      }
      score += v;
    } else {
      const idx = r * 8 + f;
      if (t === PAWN) {
        v = 100 + PST_PAWN[idx];
        if (bPawnFiles[f] > 1) v -= 10;
        const left = f === 0 ? 0 : bPawnFiles[f - 1];
        const right = f === 7 ? 0 : bPawnFiles[f + 1];
        if (left === 0 && right === 0) v -= 14;
        let passed = true;
        for (let ff = f === 0 ? 0 : f - 1; ff <= (f === 7 ? 7 : f + 1); ff++) {
          if (wMinRank[ff] < r) { passed = false; break; }
        }
        if (passed) v += PASSED_BONUS[7 - r];
      } else if (t === KNIGHT) {
        v = 320 + PST_KNIGHT[idx];
      } else if (t === BISHOP) {
        v = 330 + PST_BISHOP[idx];
      } else if (t === ROOK) {
        v = 500 + PST_ROOK[idx];
        if (bPawnFiles[f] === 0) v += wPawnFiles[f] === 0 ? 18 : 9;
      } else if (t === QUEEN) {
        v = 900 + PST_QUEEN[idx];
      } else {
        v = endgame ? PST_KING_END[idx] : PST_KING_MID[idx];
      }
      score -= v;
    }
  }

  if (wBishops >= 2) score += 30;
  if (bBishops >= 2) score -= 30;
  return e.turn === WHITE ? score : -score;
}

class Searcher {
  constructor(engine, options = {}) {
    this.e = engine;
    this.tt = new Map();
    this.killers = new Int32Array(MAX_PLY * 2);
    this.history = new Int32Array(15 * 128);
    this.path = new Set();
    this.gameCounts = options.gameCounts || null;
    this.scoreBuf = new Int32Array(512);
    this.nodes = 0;
    this.seldepth = 0;
    this.deadline = 0;
    this.stopped = false;
  }

  updateQuiet(m, depth, ply) {
    const k = ply * 2;
    if (this.killers[k] !== m) {
      this.killers[k + 1] = this.killers[k];
      this.killers[k] = m;
    }
    const from = m & 0x7f;
    const to = (m >> 7) & 0x7f;
    const piece = this.e.board[from];
    const idx = piece * 128 + to;
    let v = this.history[idx] + depth * depth;
    if (v > 1000000) v = 1000000;
    this.history[idx] = v;
  }

  orderMoves(moves, ttMove, ply) {
    const n = moves.length;
    if (n <= 1) return moves;
    const scores = n <= this.scoreBuf.length ? this.scoreBuf : new Int32Array(n);
    const b = this.e.board;
    const k0 = this.killers[ply * 2];
    const k1 = this.killers[ply * 2 + 1];
    for (let i = 0; i < n; i++) {
      const m = moves[i];
      let s;
      if (m === ttMove) {
        s = 2000000;
      } else {
        const flags = (m >> 17) & 0xf;
        const promo = (m >> 14) & 0x7;
        if (flags & FLAG_CAPTURE) {
          const victim = flags & FLAG_EP ? PAWN : (b[(m >> 7) & 0x7f] & 7);
          const attacker = b[m & 0x7f] & 7;
          s = 1000000 + victim * 100 - attacker + promo * 50;
        } else if (promo) {
          s = 900000 + promo * 100;
        } else if (m === k0) {
          s = 800000;
        } else if (m === k1) {
          s = 790000;
        } else {
          s = this.history[b[m & 0x7f] * 128 + ((m >> 7) & 0x7f)];
        }
      }
      scores[i] = s;
    }
    for (let i = 1; i < n; i++) {
      const m = moves[i];
      const s = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < s) {
        moves[j + 1] = moves[j];
        scores[j + 1] = scores[j];
        j--;
      }
      moves[j + 1] = m;
      scores[j + 1] = s;
    }
    return moves;
  }

  quiescence(alpha, beta, ply) {
    if (this.stopped) return 0;
    this.nodes++;
    if (this.deadline && (this.nodes & 1023) === 0 && now() >= this.deadline) {
      this.stopped = true;
      return 0;
    }
    if (ply > this.seldepth) this.seldepth = ply;
    const e = this.e;
    if (e.halfmove >= 100) return 0;
    if (ply >= MAX_PLY - 1) return evaluate(e);

    const us = e.turn;
    const inCheck = e.inCheck(us);
    let moves;
    let bestScore;
    if (inCheck) {
      moves = e.generateLegalMoves();
      if (moves.length === 0) return -MATE + ply;
      this.orderMoves(moves, 0, ply);
      bestScore = -INF;
    } else {
      const standPat = evaluate(e);
      bestScore = standPat;
      if (standPat >= beta) return standPat;
      if (standPat > alpha) alpha = standPat;
      moves = e.generateMoves(true);
      this.orderMoves(moves, 0, ply);
    }

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      e.makeMove(m);
      if (!inCheck && e.inCheck(us)) {
        e.unmakeMove();
        continue;
      }
      const childHash = e.hash;
      let score;
      if (this.path.has(childHash)) {
        score = 0;
      } else {
        this.path.add(childHash);
        score = -this.quiescence(-beta, -alpha, ply + 1);
        this.path.delete(childHash);
      }
      e.unmakeMove();
      if (this.stopped) return 0;
      if (score > bestScore) {
        bestScore = score;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) break;
        }
      }
    }
    return bestScore;
  }

  negamax(depth, alpha, beta, ply) {
    if (this.stopped) return 0;
    this.nodes++;
    if (this.deadline && (this.nodes & 1023) === 0 && now() >= this.deadline) {
      this.stopped = true;
      return 0;
    }
    if (ply > this.seldepth) this.seldepth = ply;
    const e = this.e;
    if (e.halfmove >= 100) return 0;
    if (depth <= 0) return this.quiescence(alpha, beta, ply);

    const hash = e.hash;
    const alphaOrig = alpha;
    let ttMove = 0;
    const entry = this.tt.get(hash);
    if (entry) {
      ttMove = entry.move;
      if (entry.depth >= depth) {
        let s = entry.score;
        if (s > MATE_BOUND) s -= ply;
        else if (s < -MATE_BOUND) s += ply;
        if (entry.flag === TT_EXACT) return s;
        if (entry.flag === TT_LOWER) {
          if (s > alpha) alpha = s;
        } else if (entry.flag === TT_UPPER) {
          if (s < beta) beta = s;
        }
        if (alpha >= beta) return s;
      }
    }

    const us = e.turn;
    const inCheck = e.inCheck(us);
    const moves = e.generateMoves(false);
    this.orderMoves(moves, ttMove, ply);
    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      e.makeMove(m);
      if (e.inCheck(us)) {
        e.unmakeMove();
        continue;
      }
      legalCount++;
      const childHash = e.hash;
      let score;
      if (this.path.has(childHash)) {
        score = 0;
      } else {
        this.path.add(childHash);
        score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
        this.path.delete(childHash);
      }
      e.unmakeMove();
      if (this.stopped) return 0;
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
      if (score > alpha) {
        alpha = score;
        if (alpha >= beta) {
          const flags = (m >> 17) & 0xf;
          if (!(flags & FLAG_CAPTURE) && !((m >> 14) & 0x7)) this.updateQuiet(m, depth, ply);
          break;
        }
      }
    }

    if (legalCount === 0) return inCheck ? -MATE + ply : 0;

    let store = bestScore;
    if (store > MATE_BOUND) store += ply;
    else if (store < -MATE_BOUND) store -= ply;
    const flag = bestScore <= alphaOrig ? TT_UPPER : (bestScore >= beta ? TT_LOWER : TT_EXACT);
    const old = this.tt.get(hash);
    if (!old || depth >= old.depth) this.tt.set(hash, { depth, score: store, flag, move: bestMove });
    return bestScore;
  }

  searchRoot({ maxDepth = 2, timeLimit = 0, exactRoot = false }) {
    const e = this.e;
    let rootMoves = e.generateLegalMoves();
    if (rootMoves.length === 0) return { move: 0, score: 0, depth: 0, nodes: 0, moves: [], scores: [] };
    if (rootMoves.length === 1) return { move: rootMoves[0], score: 0, depth: 0, nodes: 0, moves: rootMoves.slice(), scores: [0] };

    this.deadline = timeLimit > 0 ? now() + timeLimit : 0;
    this.stopped = false;
    this.path.add(e.hash);
    this.orderMoves(rootMoves, 0, 0);

    let bestMove = rootMoves[0];
    let bestScore = 0;
    let completedDepth = 0;
    let lastMoves = rootMoves.slice();
    let lastScores = rootMoves.map(() => 0);

    for (let depth = 1; depth <= maxDepth; depth++) {
      if (this.deadline && now() >= this.deadline) {
        this.stopped = true;
        break;
      }
      let alpha = -INF;
      let iterBestScore = -INF;
      let iterBest = 0;
      const scores = new Array(rootMoves.length).fill(-INF);
      let complete = true;

      for (let i = 0; i < rootMoves.length; i++) {
        const m = rootMoves[i];
        e.makeMove(m);
        const childHash = e.hash;
        let score;
        const prevCount = this.gameCounts ? (this.gameCounts.get(childHash) || 0) : 0;
        if (e.halfmove >= 100 || this.path.has(childHash) || prevCount >= 2) {
          score = 0;
        } else {
          this.path.add(childHash);
          const a = exactRoot ? -INF : alpha;
          score = -this.negamax(depth - 1, -INF, -a, 1);
          this.path.delete(childHash);
        }
        e.unmakeMove();
        if (this.stopped) {
          complete = false;
          break;
        }
        scores[i] = score;
        if (score > iterBestScore) {
          iterBestScore = score;
          iterBest = m;
        }
        if (score > alpha) alpha = score;
      }

      if (!complete) break;
      completedDepth = depth;
      bestMove = iterBest;
      bestScore = iterBestScore;

      const paired = rootMoves.map((m, i) => [m, scores[i]]);
      paired.sort((a, b) => b[1] - a[1]);
      rootMoves = paired.map((p) => p[0]);
      lastMoves = rootMoves.slice();
      lastScores = paired.map((p) => p[1]);

      if (Math.abs(bestScore) > MATE_BOUND) break;
      if (this.deadline && now() >= this.deadline) break;
    }

    this.path.delete(e.hash);
    return {
      move: bestMove,
      score: bestScore,
      depth: completedDepth,
      nodes: this.nodes,
      seldepth: this.seldepth,
      moves: lastMoves,
      scores: lastScores,
    };
  }
}

function chooseEasy(e, legal) {
  if (legal.length === 1) return legal[0];
  if (Math.random() < 0.32) return legal[(Math.random() * legal.length) | 0];
  let best = -INF;
  let choices = [];
  for (let i = 0; i < legal.length; i++) {
    const m = legal[i];
    e.makeMove(m);
    let score = -evaluate(e) + (Math.random() * 180 - 70);
    e.unmakeMove();
    if (score > best) {
      best = score;
      choices = [m];
    } else if (score === best) {
      choices.push(m);
    }
  }
  return choices[(Math.random() * choices.length) | 0];
}

function chooseMedium(e, legal, options) {
  const counts = new Map();
  if (options.historyHashes) {
    for (const h of options.historyHashes) counts.set(h, (counts.get(h) || 0) + 1);
  }
  const s = new Searcher(e, { gameCounts: counts });
  const res = s.searchRoot({ maxDepth: options.mediumDepth || 2, timeLimit: options.mediumTimeMs || 1800, exactRoot: true });
  if (options.stats) Object.assign(options.stats, res);
  const moves = res.moves.length ? res.moves : legal;
  const scores = res.scores.length === moves.length ? res.scores : moves.map(() => 0);
  const top = scores[0];
  let idx = 0;
  const r = Math.random();
  if (moves.length > 1 && r > 0.86) {
    const near = [];
    const far = [];
    for (let i = 1; i < moves.length; i++) {
      if (scores[i] >= top - 90) near.push(i);
      else if (scores[i] >= top - 230) far.push(i);
    }
    if (near.length) idx = near[(Math.random() * near.length) | 0];
    else if (far.length && r > 0.94) idx = far[(Math.random() * far.length) | 0];
  }
  return moves[idx];
}

function chooseHard(e, legal, options) {
  const counts = new Map();
  if (options.historyHashes) {
    for (const h of options.historyHashes) counts.set(h, (counts.get(h) || 0) + 1);
  }
  const s = new Searcher(e, { gameCounts: counts });
  const res = s.searchRoot({
    maxDepth: options.maxDepth || 6,
    timeLimit: options.timeLimitMs || 1200,
    exactRoot: false,
  });
  if (options.stats) Object.assign(options.stats, res);
  return res.move || legal[0];
}

export function chooseMoveFromEngine(engine, level, options = {}) {
  const legal = engine.generateLegalMoves();
  if (legal.length === 0) return 0;
  if (level === 'easy') return chooseEasy(engine, legal);
  if (level === 'medium') return chooseMedium(engine, legal, options);
  if (level === 'hard') return chooseHard(engine, legal, options);
  throw new Error('Unknown level: ' + level);
}

export function chooseMove(fen, level, options = {}) {
  const engine = new ChessEngine(fen);
  return chooseMoveFromEngine(engine, level, options);
}

export { Searcher };
