// Janggi (Korean chess) rules for the classroom arena.
// Board: 9 columns x 10 rows of intersections, index = row * 9 + col.
// Row 0 is the top (한/Han, red, seat 2); row 9 is the bottom (초/Cho, seat 1). Cho moves first.
// Pieces: side 'c' | 'h' + kind K 궁, A 사, R 차, C 포, N 마, E 상, P 졸/병; empty points are ''.
//
// Classroom rules chosen here (kept simple on purpose):
// - Both sides start with the 상마상마 setup.
// - Checkmate (외통) wins. A side with no legal move but not in check: draw.
// - No 빅장 rule, no passing.
// - After 200 moves (100 each) the game ends on points: 차13 포7 마5 상3 사3 졸·병2, 한 +1.5.
// - The same position three times: draw.

export const COLS = 9;
export const ROWS = 10;
export const MOVE_LIMIT = 200;
const SIZE = COLS * ROWS;

export const PIECE_NAMES = { K: '궁', A: '사', R: '차', C: '포', N: '마', E: '상', P: '졸' };
export const SIDE_NAMES = { c: '초', h: '한' };
// Text written on each piece (Korean, easy for students to read)
export function pieceLabel(piece) {
  if (!piece) return '';
  if (piece[1] === 'K') return SIDE_NAMES[piece[0]];
  if (piece[1] === 'P') return piece[0] === 'c' ? '졸' : '병';
  return PIECE_NAMES[piece[1]];
}
export function pieceName(piece) {
  if (!piece) return '';
  if (piece[1] === 'P') return piece[0] === 'c' ? '졸' : '병';
  return PIECE_NAMES[piece[1]];
}
export const POINTS = { R: 13, C: 7, N: 5, E: 3, A: 3, P: 2, K: 0 };
export const HAN_BONUS = 1.5;

export const seatSide = (seat) => (seat === 2 ? 'h' : 'c');
export const sideSeat = (side) => (side === 'h' ? 2 : 1);
const other = (side) => (side === 'c' ? 'h' : 'c');
const inside = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
const at = (r, c) => r * COLS + c;
const rc = (i) => [Math.floor(i / COLS), i % COLS];

export function squareName(index) {
  const [r, c] = rc(index);
  return `${r + 1}행${c + 1}열`;
}

// ----- palaces -----
const PALACE_TOP = { h: 0, c: 7 };
function palaceOf(r, c) {
  if (c < 3 || c > 5) return null;
  if (r <= 2) return 'h';
  if (r >= 7) return 'c';
  return null;
}
// Diagonal neighbours along the palace's X lines (center <-> corners)
function palaceDiagonals(r, c) {
  const p = palaceOf(r, c);
  if (!p) return [];
  const top = PALACE_TOP[p];
  const cr = top + 1;
  if (r === cr && c === 4) {
    return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  }
  if ((r === top || r === top + 2) && (c === 3 || c === 5)) {
    return [[cr - r > 0 ? 1 : -1, 4 - c > 0 ? 1 : -1]];
  }
  return [];
}
// From (r,c) walk along a palace diagonal in direction (dr,dc): the points passed, in order
function palaceDiagonalRay(r, c, dr, dc) {
  const p = palaceOf(r, c);
  const out = [];
  let rr = r + dr;
  let cc = c + dc;
  let pr = r;
  let pc = c;
  while (palaceOf(rr, cc) === p && palaceDiagonals(pr, pc).some(([a, b]) => a === dr && b === dc)) {
    out.push([rr, cc]);
    pr = rr;
    pc = cc;
    rr += dr;
    cc += dc;
  }
  return out;
}

// ----- positions -----
export function initialState() {
  const back = ['R', 'E', 'N', 'A', '', 'A', 'E', 'N', 'R'];
  const board = Array(SIZE).fill('');
  for (let c = 0; c < COLS; c++) {
    if (back[c]) {
      board[at(0, c)] = 'h' + back[c];
      board[at(9, c)] = 'c' + back[c];
    }
  }
  board[at(1, 4)] = 'hK';
  board[at(8, 4)] = 'cK';
  for (const c of [1, 7]) {
    board[at(2, c)] = 'hC';
    board[at(7, c)] = 'cC';
  }
  for (const c of [0, 2, 4, 6, 8]) {
    board[at(3, c)] = 'hP';
    board[at(6, c)] = 'cP';
  }
  return withHistory({ board, turn: 'c', moveCount: 0, history: [] });
}

// Build a position from { 'r,c': 'cK', ... } (tests)
export function fromPlacement(placement, turn = 'c', moveCount = 0) {
  const board = Array(SIZE).fill('');
  for (const [key, piece] of Object.entries(placement)) {
    const [r, c] = key.split(',').map(Number);
    board[at(r, c)] = piece;
  }
  return withHistory({ board, turn, moveCount, history: [] });
}

function withHistory(state) {
  const key = state.turn + state.board.join(',');
  return { ...state, history: [...state.history, key] };
}

export function findKing(board, side) {
  return board.indexOf(side + 'K');
}

// ----- move generation -----
function pseudoMoves(board, from) {
  const piece = board[from];
  if (!piece) return [];
  const side = piece[0];
  const kind = piece[1];
  const [r, c] = rc(from);
  const out = [];
  const add = (rr, cc) => {
    if (!inside(rr, cc)) return false;
    const target = board[at(rr, cc)];
    if (target && target[0] === side) return false;
    out.push({ from, to: at(rr, cc) });
    return true;
  };

  if (kind === 'K' || kind === 'A') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      if (palaceOf(r + dr, c + dc) === side) add(r + dr, c + dc);
    }
    for (const [dr, dc] of palaceDiagonals(r, c)) {
      if (palaceOf(r + dr, c + dc) === side) add(r + dr, c + dc);
    }
  } else if (kind === 'R') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      let rr = r + dr;
      let cc = c + dc;
      while (inside(rr, cc)) {
        const t = board[at(rr, cc)];
        if (t) {
          if (t[0] !== side) out.push({ from, to: at(rr, cc) });
          break;
        }
        out.push({ from, to: at(rr, cc) });
        rr += dr;
        cc += dc;
      }
    }
    for (const [dr, dc] of palaceDiagonals(r, c)) {
      for (const [rr, cc] of palaceDiagonalRay(r, c, dr, dc)) {
        const t = board[at(rr, cc)];
        if (t) {
          if (t[0] !== side) out.push({ from, to: at(rr, cc) });
          break;
        }
        out.push({ from, to: at(rr, cc) });
      }
    }
  } else if (kind === 'C') {
    // Jump over exactly one piece that is not a 포; can never jump or capture a 포
    const cannonRay = (points) => {
      let screen = false;
      for (const [rr, cc] of points) {
        const t = board[at(rr, cc)];
        if (!screen) {
          if (t) {
            if (t[1] === 'C') return;
            screen = true;
          }
          continue;
        }
        if (t) {
          if (t[0] !== side && t[1] !== 'C') out.push({ from, to: at(rr, cc) });
          return;
        }
        out.push({ from, to: at(rr, cc) });
      }
    };
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const pts = [];
      for (let rr = r + dr, cc = c + dc; inside(rr, cc); rr += dr, cc += dc) pts.push([rr, cc]);
      cannonRay(pts);
    }
    for (const [dr, dc] of palaceDiagonals(r, c)) cannonRay(palaceDiagonalRay(r, c, dr, dc));
  } else if (kind === 'N') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      if (!inside(r + dr, c + dc) || board[at(r + dr, c + dc)]) continue;
      const sides = dr ? [[dr * 2, -1], [dr * 2, 1]] : [[-1, dc * 2], [1, dc * 2]];
      for (const [a, b] of sides) add(r + a, c + b);
    }
  } else if (kind === 'E') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      if (!inside(r + dr, c + dc) || board[at(r + dr, c + dc)]) continue;
      const diags = dr ? [[dr, -1], [dr, 1]] : [[-1, dc], [1, dc]];
      for (const [a, b] of diags) {
        const r1 = r + dr + a;
        const c1 = c + dc + b;
        if (!inside(r1, c1) || board[at(r1, c1)]) continue;
        add(r1 + a, c1 + b);
      }
    }
  } else if (kind === 'P') {
    const fwd = side === 'c' ? -1 : 1;
    add(r + fwd, c);
    add(r, c - 1);
    add(r, c + 1);
    // Inside the enemy palace a soldier may also step forward along the X lines
    if (palaceOf(r, c) === other(side)) {
      for (const [dr, dc] of palaceDiagonals(r, c)) {
        if (dr === fwd) add(r + dr, c + dc);
      }
    }
  }
  return out;
}

function movedBoard(board, move) {
  const next = board.slice();
  next[move.to] = next[move.from];
  next[move.from] = '';
  return next;
}

export function isAttacked(board, index, bySide) {
  for (let i = 0; i < SIZE; i++) {
    if (board[i] && board[i][0] === bySide && pseudoMoves(board, i).some((m) => m.to === index)) return true;
  }
  return false;
}

export function isInCheck(state, side = state.turn) {
  const king = findKing(state.board, side);
  return king >= 0 && isAttacked(state.board, king, other(side));
}

export function legalMovesFrom(state, from) {
  const piece = state.board[from];
  if (!piece || piece[0] !== state.turn) return [];
  return pseudoMoves(state.board, from).filter((m) => {
    const board = movedBoard(state.board, m);
    const king = findKing(board, state.turn);
    return !isAttacked(board, king, other(state.turn));
  });
}

export function legalMoves(state) {
  const out = [];
  for (let i = 0; i < SIZE; i++) {
    if (state.board[i] && state.board[i][0] === state.turn) out.push(...legalMovesFrom(state, i));
  }
  return out;
}

export function matchMove(state, { from, to }) {
  return legalMovesFrom(state, from).find((m) => m.to === to) || null;
}

export function applyMove(state, move) {
  const side = state.board[move.from][0];
  const captured = state.board[move.to] || null;
  return withHistory({
    board: movedBoard(state.board, move),
    turn: other(side),
    moveCount: state.moveCount + 1,
    history: state.history,
    lastMove: { from: move.from, to: move.to },
    lastCapture: captured,
  });
}

export function score(board, side) {
  let total = side === 'h' ? HAN_BONUS : 0;
  for (const p of board) if (p && p[0] === side) total += POINTS[p[1]];
  return total;
}

// { over, reason: 'checkmate'|'stalemate'|'score'|'repetition'|null, winner: 'c'|'h'|null, check, scores? }
export function gameStatus(state) {
  const check = isInCheck(state);
  if (!legalMoves(state).length) {
    return check
      ? { over: true, reason: 'checkmate', winner: other(state.turn), check }
      : { over: true, reason: 'stalemate', winner: null, check };
  }
  const key = state.history[state.history.length - 1];
  if (state.history.filter((k) => k === key).length >= 3) {
    return { over: true, reason: 'repetition', winner: null, check };
  }
  if (state.moveCount >= MOVE_LIMIT) {
    const scores = { c: score(state.board, 'c'), h: score(state.board, 'h') };
    // Han's 1.5 bonus means points can never tie
    return { over: true, reason: 'score', winner: scores.c > scores.h ? 'c' : 'h', check, scores };
  }
  return { over: false, reason: null, winner: null, check };
}

export function replay(moves = [], upTo = moves.length) {
  let state = initialState();
  for (let k = 0; k < Math.min(upTo, moves.length); k++) {
    const m = moves[k];
    const legal = m && matchMove(state, { from: m.f, to: m.t });
    if (!legal) return { ...state, invalidAt: k };
    state = applyMove(state, legal);
  }
  return state;
}

export function toStoredMove(move, seat) {
  return { f: move.from, t: move.to, c: seat };
}

// e.g. "마 10행3열→8행4열"
export function describeMove(stateBefore, stored) {
  const piece = stateBefore.board[stored.f];
  const captured = stateBefore.board[stored.t];
  const take = captured ? ` (${pieceName(captured)} 잡음)` : '';
  return `${pieceName(piece)} ${squareName(stored.f)}→${squareName(stored.t)}${take}`;
}

export const DRAW_REASON_TEXT = {
  stalemate: '둘 수 있는 수가 없음',
  repetition: '같은 배치 3번 반복',
};
