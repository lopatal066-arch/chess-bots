// Self-contained chess rules engine (0x88 board).

export const WHITE = 0;
export const BLACK = 1;

export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const FLAG_CAPTURE = 1;
export const FLAG_EP = 2;
export const FLAG_CASTLE = 4;
export const FLAG_DOUBLE = 8;

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const MATE = 30000;
export const MATE_BOUND = MATE - 1000;

export const PIECE_CHARS = ['.', 'P', 'N', 'B', 'R', 'Q', 'K', '.', '.', 'p', 'n', 'b', 'r', 'q', 'k'];

const CHAR_TO_PIECE = {
  P: 1, N: 2, B: 3, R: 4, Q: 5, K: 6,
  p: 9, n: 10, b: 11, r: 12, q: 13, k: 14,
};

export const KNIGHT_OFFSETS = [-33, -31, -18, -14, 14, 18, 31, 33];
export const BISHOP_OFFSETS = [-17, -15, 15, 17];
export const ROOK_OFFSETS = [-16, -1, 1, 16];
export const KING_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];

export const VALID_SQUARES = (() => {
  const out = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) out.push(r * 16 + f);
  return out;
})();

export function encodeMove(from, to, promo = 0, flags = 0) {
  return from | (to << 7) | (promo << 14) | (flags << 17);
}
export function moveFrom(m) { return m & 0x7f; }
export function moveTo(m) { return (m >> 7) & 0x7f; }
export function movePromo(m) { return (m >> 14) & 0x7; }
export function moveFlags(m) { return (m >> 17) & 0xf; }

export function squareToAlg(sq) {
  return 'abcdefgh'[sq & 7] + ((sq >> 4) + 1);
}
export function algToSquare(s) {
  return (s.charCodeAt(0) - 97) + (s.charCodeAt(1) - 49) * 16;
}

// Zobrist keys (deterministic xorshift32).
const Z_PIECE = Array.from({ length: 15 }, () => new Uint32Array(128));
const Z_CASTLE = new Uint32Array(16);
const Z_EP = new Uint32Array(8);
let Z_TURN = 0;
(function initZobrist() {
  let s = 0x9e3779b9;
  const next = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s;
  };
  for (let p = 1; p < 15; p++) {
    if (p === 7 || p === 8) continue;
    for (let i = 0; i < 64; i++) Z_PIECE[p][VALID_SQUARES[i]] = next();
  }
  for (let i = 0; i < 16; i++) Z_CASTLE[i] = next();
  for (let i = 0; i < 8; i++) Z_EP[i] = next();
  Z_TURN = next();
})();

export class ChessEngine {
  constructor(fen = START_FEN) {
    this.board = new Uint8Array(128);
    this.turn = WHITE;
    this.castling = 0;
    this.ep = -1;
    this.halfmove = 0;
    this.fullmove = 1;
    this.kingSq = [-1, -1];
    this.hash = 0;
    this.history = [];
    this.historyDepth = 0;
    this.loadFen(fen);
  }

  reset(fen = START_FEN) {
    this.loadFen(fen);
    return this;
  }

  loadFen(fen) {
    const parts = String(fen).trim().split(/\s+/);
    const b = this.board;
    b.fill(0);
    this.kingSq = [-1, -1];

    let rank = 7;
    let file = 0;
    for (const ch of parts[0]) {
      if (ch === '/') {
        rank--; file = 0;
      } else if (ch >= '1' && ch <= '8') {
        file += ch.charCodeAt(0) - 48;
      } else {
        const p = CHAR_TO_PIECE[ch];
        if (!p) throw new Error('Bad FEN placement: ' + ch);
        const sq = rank * 16 + file;
        b[sq] = p;
        if ((p & 7) === KING) this.kingSq[p >> 3] = sq;
        file++;
      }
    }

    this.turn = parts[1] === 'b' ? BLACK : WHITE;
    let cr = 0;
    const rights = parts[2] || '-';
    if (rights.includes('K')) cr |= 1;
    if (rights.includes('Q')) cr |= 2;
    if (rights.includes('k')) cr |= 4;
    if (rights.includes('q')) cr |= 8;
    this.castling = cr;
    this.ep = parts[3] && parts[3] !== '-' ? algToSquare(parts[3]) : -1;
    this.halfmove = parts[4] ? +parts[4] : 0;
    this.fullmove = parts[5] ? +parts[5] : 1;
    this.historyDepth = 0;
    this.hash = this.computeHash();
    return this;
  }

  fen() {
    const b = this.board;
    let placement = '';
    for (let r = 7; r >= 0; r--) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = b[r * 16 + f];
        if (!p) { empty++; continue; }
        if (empty) { placement += empty; empty = 0; }
        placement += PIECE_CHARS[p];
      }
      if (empty) placement += empty;
      if (r > 0) placement += '/';
    }
    let rights = '';
    if (this.castling & 1) rights += 'K';
    if (this.castling & 2) rights += 'Q';
    if (this.castling & 4) rights += 'k';
    if (this.castling & 8) rights += 'q';
    if (!rights) rights = '-';
    const ep = this.ep >= 0 ? squareToAlg(this.ep) : '-';
    return `${placement} ${this.turn === WHITE ? 'w' : 'b'} ${rights} ${ep} ${this.halfmove} ${this.fullmove}`;
  }

  computeHash() {
    let h = 0;
    const b = this.board;
    for (let i = 0; i < 64; i++) {
      const sq = VALID_SQUARES[i];
      const p = b[sq];
      if (p) h ^= Z_PIECE[p][sq];
    }
    h ^= Z_CASTLE[this.castling];
    if (this.ep >= 0) h ^= Z_EP[this.ep & 7];
    if (this.turn === BLACK) h ^= Z_TURN;
    return h >>> 0;
  }

  makeMove(move) {
    const b = this.board;
    const from = move & 0x7f;
    const to = (move >> 7) & 0x7f;
    const promo = (move >> 14) & 0x7;
    const flags = (move >> 17) & 0xf;
    const piece = b[from];
    const us = piece >> 3;
    const type = piece & 7;

    let undo = this.history[this.historyDepth];
    if (!undo) undo = this.history[this.historyDepth] = {};
    this.historyDepth++;
    undo.move = move;
    undo.captured = 0;
    undo.capSq = -1;
    undo.castling = this.castling;
    undo.ep = this.ep;
    undo.halfmove = this.halfmove;
    undo.fullmove = this.fullmove;
    undo.hash = this.hash;

    let hash = this.hash;
    if (this.ep >= 0) hash ^= Z_EP[this.ep & 7];
    hash ^= Z_CASTLE[this.castling];

    let captured = 0;
    if (flags & FLAG_EP) {
      const capSq = us === WHITE ? to - 16 : to + 16;
      captured = b[capSq];
      b[capSq] = 0;
      hash ^= Z_PIECE[captured][capSq];
      undo.captured = captured;
      undo.capSq = capSq;
    } else if (flags & FLAG_CAPTURE) {
      captured = b[to];
      hash ^= Z_PIECE[captured][to];
      undo.captured = captured;
      undo.capSq = to;
    }

    b[from] = 0;
    hash ^= Z_PIECE[piece][from];
    const placed = promo ? (promo | (us << 3)) : piece;
    b[to] = placed;
    hash ^= Z_PIECE[placed][to];

    if (flags & FLAG_CASTLE) {
      let rookFrom, rookTo;
      if (to === 6) { rookFrom = 7; rookTo = 5; }
      else if (to === 2) { rookFrom = 0; rookTo = 3; }
      else if (to === 118) { rookFrom = 119; rookTo = 117; }
      else { rookFrom = 112; rookTo = 115; }
      const rook = (us << 3) | ROOK;
      b[rookFrom] = 0;
      b[rookTo] = rook;
      hash ^= Z_PIECE[rook][rookFrom] ^ Z_PIECE[rook][rookTo];
    }

    let cr = this.castling;
    if (from === 4) cr &= ~3;
    else if (from === 7) cr &= ~1;
    else if (from === 0) cr &= ~2;
    else if (from === 116) cr &= ~12;
    else if (from === 119) cr &= ~4;
    else if (from === 112) cr &= ~8;
    if (to === 7) cr &= ~1;
    else if (to === 0) cr &= ~2;
    else if (to === 119) cr &= ~4;
    else if (to === 112) cr &= ~8;
    this.castling = cr;

    if (flags & FLAG_DOUBLE) {
      this.ep = us === WHITE ? from + 16 : from - 16;
      hash ^= Z_EP[this.ep & 7];
    } else {
      this.ep = -1;
    }

    if (type === PAWN || captured) this.halfmove = 0; else this.halfmove++;
    if (us === BLACK) this.fullmove++;
    if (type === KING) this.kingSq[us] = to;

    this.turn ^= 1;
    hash ^= Z_TURN;
    hash ^= Z_CASTLE[this.castling];
    this.hash = hash >>> 0;
  }

  unmakeMove() {
    const undo = this.history[--this.historyDepth];
    const move = undo.move;
    const from = move & 0x7f;
    const to = (move >> 7) & 0x7f;
    const promo = (move >> 14) & 0x7;
    const flags = (move >> 17) & 0xf;
    const b = this.board;

    const placed = b[to];
    const us = placed >> 3;
    const type = promo ? PAWN : (placed & 7);
    const moved = (us << 3) | type;
    b[to] = 0;
    b[from] = moved;
    if (undo.captured) b[undo.capSq] = undo.captured;

    if (flags & FLAG_CASTLE) {
      let rookFrom, rookTo;
      if (to === 6) { rookFrom = 7; rookTo = 5; }
      else if (to === 2) { rookFrom = 0; rookTo = 3; }
      else if (to === 118) { rookFrom = 119; rookTo = 117; }
      else { rookFrom = 112; rookTo = 115; }
      b[rookTo] = 0;
      b[rookFrom] = (us << 3) | ROOK;
    }

    if (type === KING) this.kingSq[us] = from;
    this.turn ^= 1;
    this.castling = undo.castling;
    this.ep = undo.ep;
    this.halfmove = undo.halfmove;
    this.fullmove = undo.fullmove;
    this.hash = undo.hash;
  }

  isSquareAttacked(sq, by) {
    const b = this.board;
    const base = by << 3;

    // Pawns
    if (by === WHITE) {
      let s = sq - 15;
      if (!(s & 0x88) && b[s] === 1) return true;
      s = sq - 17;
      if (!(s & 0x88) && b[s] === 1) return true;
    } else {
      let s = sq + 15;
      if (!(s & 0x88) && b[s] === 9) return true;
      s = sq + 17;
      if (!(s & 0x88) && b[s] === 9) return true;
    }

    // Knights
    const knight = base | KNIGHT;
    for (let i = 0; i < 8; i++) {
      const s = sq + KNIGHT_OFFSETS[i];
      if (!(s & 0x88) && b[s] === knight) return true;
    }

    // King
    const king = base | KING;
    for (let i = 0; i < 8; i++) {
      const s = sq + KING_OFFSETS[i];
      if (!(s & 0x88) && b[s] === king) return true;
    }

    // Diagonal sliders
    const bishop = base | BISHOP;
    const queen = base | QUEEN;
    for (let i = 0; i < 4; i++) {
      const d = BISHOP_OFFSETS[i];
      let s = sq + d;
      while (!(s & 0x88)) {
        const p = b[s];
        if (p) {
          if (p === bishop || p === queen) return true;
          break;
        }
        s += d;
      }
    }

    // Orthogonal sliders
    const rook = base | ROOK;
    for (let i = 0; i < 4; i++) {
      const d = ROOK_OFFSETS[i];
      let s = sq + d;
      while (!(s & 0x88)) {
        const p = b[s];
        if (p) {
          if (p === rook || p === queen) return true;
          break;
        }
        s += d;
      }
    }
    return false;
  }

  inCheck(color) {
    const k = this.kingSq[color];
    if (k < 0) return false;
    return this.isSquareAttacked(k, color ^ 1);
  }

  // Pseudo-legal moves. capturesOnly = captures and (queen) promotions.
  generateMoves(capturesOnly = false) {
    const moves = [];
    const b = this.board;
    const us = this.turn;
    const them = us ^ 1;
    const base = us << 3;
    const ep = this.ep;
    const dir = us === WHITE ? 16 : -16;
    const startRank = us === WHITE ? 1 : 6;
    const promoRank = us === WHITE ? 7 : 0;

    for (let i = 0; i < 64; i++) {
      const sq = VALID_SQUARES[i];
      const p = b[sq];
      if (!p || (p >> 3) !== us) continue;
      const type = p & 7;

      if (type === PAWN) {
        const one = sq + dir;
        if (!(one & 0x88) && b[one] === 0) {
          if ((one >> 4) === promoRank) {
            moves.push(encodeMove(sq, one, QUEEN, 0));
            if (!capturesOnly) {
              moves.push(encodeMove(sq, one, ROOK, 0));
              moves.push(encodeMove(sq, one, BISHOP, 0));
              moves.push(encodeMove(sq, one, KNIGHT, 0));
            }
          } else if (!capturesOnly) {
            moves.push(encodeMove(sq, one, 0, 0));
            if ((sq >> 4) === startRank) {
              const two = sq + 2 * dir;
              if (b[two] === 0) moves.push(encodeMove(sq, two, 0, FLAG_DOUBLE));
            }
          }
        }
        const caps = us === WHITE ? [15, 17] : [-15, -17];
        for (let k = 0; k < 2; k++) {
          const to = sq + caps[k];
          if (to & 0x88) continue;
          const tp = b[to];
          if (tp && (tp >> 3) === them) {
            if ((to >> 4) === promoRank) {
              moves.push(encodeMove(sq, to, QUEEN, FLAG_CAPTURE));
              if (!capturesOnly) {
                moves.push(encodeMove(sq, to, ROOK, FLAG_CAPTURE));
                moves.push(encodeMove(sq, to, BISHOP, FLAG_CAPTURE));
                moves.push(encodeMove(sq, to, KNIGHT, FLAG_CAPTURE));
              }
            } else {
              moves.push(encodeMove(sq, to, 0, FLAG_CAPTURE));
            }
          } else if (tp === 0 && to === ep) {
            moves.push(encodeMove(sq, to, 0, FLAG_EP | FLAG_CAPTURE));
          }
        }
      } else if (type === KNIGHT) {
        for (let k = 0; k < 8; k++) {
          const to = sq + KNIGHT_OFFSETS[k];
          if (to & 0x88) continue;
          const tp = b[to];
          if (!tp) {
            if (!capturesOnly) moves.push(encodeMove(sq, to, 0, 0));
          } else if ((tp >> 3) === them) {
            moves.push(encodeMove(sq, to, 0, FLAG_CAPTURE));
          }
        }
      } else if (type === KING) {
        for (let k = 0; k < 8; k++) {
          const to = sq + KING_OFFSETS[k];
          if (to & 0x88) continue;
          const tp = b[to];
          if (!tp) {
            if (!capturesOnly) moves.push(encodeMove(sq, to, 0, 0));
          } else if ((tp >> 3) === them) {
            moves.push(encodeMove(sq, to, 0, FLAG_CAPTURE));
          }
        }
        if (!capturesOnly) {
          if (us === WHITE) {
            if ((this.castling & 1) && b[4] === 6 && b[7] === 4 &&
                b[5] === 0 && b[6] === 0 &&
                !this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(5, BLACK) && !this.isSquareAttacked(6, BLACK)) {
              moves.push(encodeMove(4, 6, 0, FLAG_CASTLE));
            }
            if ((this.castling & 2) && b[4] === 6 && b[0] === 4 &&
                b[1] === 0 && b[2] === 0 && b[3] === 0 &&
                !this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(3, BLACK) && !this.isSquareAttacked(2, BLACK)) {
              moves.push(encodeMove(4, 2, 0, FLAG_CASTLE));
            }
          } else {
            if ((this.castling & 4) && b[116] === 14 && b[119] === 12 &&
                b[117] === 0 && b[118] === 0 &&
                !this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(117, WHITE) && !this.isSquareAttacked(118, WHITE)) {
              moves.push(encodeMove(116, 118, 0, FLAG_CASTLE));
            }
            if ((this.castling & 8) && b[116] === 14 && b[112] === 12 &&
                b[115] === 0 && b[114] === 0 && b[113] === 0 &&
                !this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(115, WHITE) && !this.isSquareAttacked(114, WHITE)) {
              moves.push(encodeMove(116, 114, 0, FLAG_CASTLE));
            }
          }
        }
      } else {
        let offsets;
        if (type === BISHOP) offsets = BISHOP_OFFSETS;
        else if (type === ROOK) offsets = ROOK_OFFSETS;
        else offsets = KING_OFFSETS;
        const len = type === QUEEN ? 8 : 4;
        for (let k = 0; k < len; k++) {
          const d = offsets[k];
          let to = sq + d;
          while (!(to & 0x88)) {
            const tp = b[to];
            if (!tp) {
              if (!capturesOnly) moves.push(encodeMove(sq, to, 0, 0));
            } else {
              if ((tp >> 3) === them) moves.push(encodeMove(sq, to, 0, FLAG_CAPTURE));
              break;
            }
            to += d;
          }
        }
      }
    }
    return moves;
  }

  generateLegalMoves() {
    const pseudo = this.generateMoves(false);
    const legal = [];
    const us = this.turn;
    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      this.makeMove(m);
      if (!this.inCheck(us)) legal.push(m);
      this.unmakeMove();
    }
    return legal;
  }

  isInsufficientMaterial() {
    const b = this.board;
    let minors = 0;
    let bishops = 0;
    let firstBishopColor = -1;
    let sameBishopColor = true;
    for (let i = 0; i < 64; i++) {
      const sq = VALID_SQUARES[i];
      const p = b[sq];
      if (!p) continue;
      const type = p & 7;
      if (type === KING) continue;
      if (type === PAWN || type === ROOK || type === QUEEN) return false;
      minors++;
      if (type === BISHOP) {
        const color = ((sq >> 4) + (sq & 7)) & 1;
        if (firstBishopColor === -1) firstBishopColor = color;
        else if (color !== firstBishopColor) sameBishopColor = false;
        bishops++;
      }
    }
    if (minors === 0) return true;
    if (minors === 1) return true;
    if (minors === bishops && sameBishopColor) return true;
    return false;
  }
}

export function getGameStatus(engine, repetitionHashes = []) {
  const legal = engine.generateLegalMoves();
  if (legal.length === 0) {
    if (engine.inCheck(engine.turn)) {
      return { over: true, winner: engine.turn ^ 1, reason: 'checkmate' };
    }
    return { over: true, winner: null, reason: 'stalemate' };
  }
  if (engine.isInsufficientMaterial()) return { over: true, winner: null, reason: 'material' };
  if (engine.halfmove >= 100) return { over: true, winner: null, reason: 'fifty' };
  let count = 0;
  for (let i = 0; i < repetitionHashes.length; i++) {
    if (repetitionHashes[i] === engine.hash) count++;
  }
  if (count >= 3) return { over: true, winner: null, reason: 'repetition' };
  return { over: false, winner: null, reason: null };
}
