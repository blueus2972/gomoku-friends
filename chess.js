// Chess rules for the classroom arena.
// Board: 64 squares, index = row * 8 + col, row 0 is rank 8 (black's back rank), col 0 is file a.
// Pieces: 'wK','wQ','wR','wB','wN','wP' / 'bK',... ; empty squares are ''.
// Seat 1 (the player who sent the invite) plays white and moves first, seat 2 plays black.

export const FILES = 'abcdefgh';
const PROMOTIONS = ['q', 'r', 'b', 'n'];
const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

export const PIECE_NAMES = { K: '킹', Q: '퀸', R: '룩', B: '비숍', N: '나이트', P: '폰' };
export const PIECE_SYMBOLS = {
  wK: '♔', wQ: '♕', wR: '♖', wB: '♗', wN: '♘', wP: '♙',
  bK: '♚', bQ: '♛', bR: '♜', bB: '♝', bN: '♞', bP: '♟',
};

export const seatSide = (seat) => (seat === 2 ? 'b' : 'w');
export const sideSeat = (side) => (side === 'b' ? 2 : 1);
const other = (side) => (side === 'w' ? 'b' : 'w');
const inside = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
const at = (r, c) => r * 8 + c;

export function squareName(index) {
  return FILES[index % 8] + (8 - Math.floor(index / 8));
}

export function initialState() {
  const back = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  const board = Array(64).fill('');
  for (let c = 0; c < 8; c++) {
    board[at(0, c)] = 'b' + back[c];
    board[at(1, c)] = 'bP';
    board[at(6, c)] = 'wP';
    board[at(7, c)] = 'w' + back[c];
  }
  return withHistory({
    board,
    turn: 'w',
    castling: { wK: true, wQ: true, bK: true, bQ: true },
    ep: null,
    halfmove: 0,
    fullmove: 1,
    history: [],
  });
}

// Build a position from a map like { e1: 'wK', e8: 'bK' } (used by tests and puzzles)
export function fromPlacement(placement, turn = 'w', castling = {}) {
  const board = Array(64).fill('');
  for (const [sq, piece] of Object.entries(placement)) {
    const c = FILES.indexOf(sq[0]);
    const r = 8 - Number(sq[1]);
    board[at(r, c)] = piece;
  }
  return withHistory({
    board,
    turn,
    castling: { wK: false, wQ: false, bK: false, bQ: false, ...castling },
    ep: null,
    halfmove: 0,
    fullmove: 1,
    history: [],
  });
}

function positionKey(state) {
  const cs = ['wK', 'wQ', 'bK', 'bQ'].filter((k) => state.castling[k]).join('');
  return `${state.board.map((p) => p || '.').join('')}|${state.turn}|${cs}|${state.ep ?? '-'}`;
}

function withHistory(state) {
  return { ...state, history: [...state.history, positionKey(state)] };
}

export function findKing(board, side) {
  return board.indexOf(side + 'K');
}

// Is square `index` attacked by any piece of `bySide`?
export function isAttacked(board, index, bySide) {
  const r = Math.floor(index / 8);
  const c = index % 8;
  const pawnRow = bySide === 'w' ? r + 1 : r - 1; // attacking pawns sit one row "behind" the target
  for (const dc of [-1, 1]) {
    if (inside(pawnRow, c + dc) && board[at(pawnRow, c + dc)] === bySide + 'P') return true;
  }
  for (const [dr, dc] of KNIGHT) {
    if (inside(r + dr, c + dc) && board[at(r + dr, c + dc)] === bySide + 'N') return true;
  }
  for (const [dr, dc] of KING) {
    if (inside(r + dr, c + dc) && board[at(r + dr, c + dc)] === bySide + 'K') return true;
  }
  const slide = (dirs, kinds) => {
    for (const [dr, dc] of dirs) {
      let rr = r + dr;
      let cc = c + dc;
      while (inside(rr, cc)) {
        const p = board[at(rr, cc)];
        if (p) {
          if (p[0] === bySide && kinds.includes(p[1])) return true;
          break;
        }
        rr += dr;
        cc += dc;
      }
    }
    return false;
  };
  return slide(ROOK_DIRS, 'RQ') || slide(BISHOP_DIRS, 'BQ');
}

export function isInCheck(state, side = state.turn) {
  const king = findKing(state.board, side);
  return king >= 0 && isAttacked(state.board, king, other(side));
}

function pseudoMoves(state, from) {
  const { board } = state;
  const piece = board[from];
  if (!piece) return [];
  const side = piece[0];
  const kind = piece[1];
  const r = Math.floor(from / 8);
  const c = from % 8;
  const out = [];
  const push = (to, extra = {}) => out.push({ from, to, ...extra });

  if (kind === 'P') {
    const dir = side === 'w' ? -1 : 1;
    const startRow = side === 'w' ? 6 : 1;
    const lastRow = side === 'w' ? 0 : 7;
    const addPawn = (to, extra = {}) => {
      if (Math.floor(to / 8) === lastRow) {
        for (const promo of PROMOTIONS) push(to, { ...extra, promo });
      } else {
        push(to, extra);
      }
    };
    if (inside(r + dir, c) && !board[at(r + dir, c)]) {
      addPawn(at(r + dir, c));
      if (r === startRow && !board[at(r + 2 * dir, c)]) push(at(r + 2 * dir, c), { double: true });
    }
    for (const dc of [-1, 1]) {
      if (!inside(r + dir, c + dc)) continue;
      const to = at(r + dir, c + dc);
      if (board[to] && board[to][0] !== side) addPawn(to);
      else if (state.ep === to) push(to, { enPassant: true });
    }
    return out;
  }

  const step = (deltas) => {
    for (const [dr, dc] of deltas) {
      if (!inside(r + dr, c + dc)) continue;
      const to = at(r + dr, c + dc);
      if (!board[to] || board[to][0] !== side) push(to);
    }
  };
  const slide = (dirs) => {
    for (const [dr, dc] of dirs) {
      let rr = r + dr;
      let cc = c + dc;
      while (inside(rr, cc)) {
        const to = at(rr, cc);
        if (board[to]) {
          if (board[to][0] !== side) push(to);
          break;
        }
        push(to);
        rr += dr;
        cc += dc;
      }
    }
  };

  if (kind === 'N') step(KNIGHT);
  else if (kind === 'B') slide(BISHOP_DIRS);
  else if (kind === 'R') slide(ROOK_DIRS);
  else if (kind === 'Q') slide([...ROOK_DIRS, ...BISHOP_DIRS]);
  else if (kind === 'K') {
    step(KING);
    const home = side === 'w' ? 7 : 0;
    const enemy = other(side);
    if (r === home && c === 4 && !isAttacked(board, from, enemy)) {
      if (
        state.castling[side + 'K'] &&
        board[at(home, 7)] === side + 'R' &&
        !board[at(home, 5)] &&
        !board[at(home, 6)] &&
        !isAttacked(board, at(home, 5), enemy) &&
        !isAttacked(board, at(home, 6), enemy)
      ) {
        push(at(home, 6), { castle: 'K' });
      }
      if (
        state.castling[side + 'Q'] &&
        board[at(home, 0)] === side + 'R' &&
        !board[at(home, 1)] &&
        !board[at(home, 2)] &&
        !board[at(home, 3)] &&
        !isAttacked(board, at(home, 3), enemy) &&
        !isAttacked(board, at(home, 2), enemy)
      ) {
        push(at(home, 2), { castle: 'Q' });
      }
    }
  }
  return out;
}

// Board after a move, without legality checks or bookkeeping
function movedBoard(state, move) {
  const board = state.board.slice();
  const piece = board[move.from];
  const side = piece[0];
  board[move.to] = move.promo ? side + move.promo.toUpperCase() : piece;
  board[move.from] = '';
  if (move.enPassant) {
    const capRow = Math.floor(move.from / 8);
    board[at(capRow, move.to % 8)] = '';
  }
  if (move.castle) {
    const home = side === 'w' ? 7 : 0;
    if (move.castle === 'K') {
      board[at(home, 5)] = board[at(home, 7)];
      board[at(home, 7)] = '';
    } else {
      board[at(home, 3)] = board[at(home, 0)];
      board[at(home, 0)] = '';
    }
  }
  return board;
}

export function legalMovesFrom(state, from) {
  const piece = state.board[from];
  if (!piece || piece[0] !== state.turn) return [];
  return pseudoMoves(state, from).filter((m) => {
    const board = movedBoard(state, m);
    const king = findKing(board, state.turn);
    return !isAttacked(board, king, other(state.turn));
  });
}

export function legalMoves(state) {
  const out = [];
  for (let i = 0; i < 64; i++) {
    if (state.board[i] && state.board[i][0] === state.turn) out.push(...legalMovesFrom(state, i));
  }
  return out;
}

// Find the legal move matching {from, to, promo}; promotion defaults to a queen
export function matchMove(state, { from, to, promo }) {
  const candidates = legalMovesFrom(state, from).filter((m) => m.to === to);
  if (!candidates.length) return null;
  if (candidates[0].promo) {
    const wanted = PROMOTIONS.includes(promo) ? promo : 'q';
    return candidates.find((m) => m.promo === wanted) || null;
  }
  return candidates[0];
}

export function applyMove(state, move) {
  const piece = state.board[move.from];
  const side = piece[0];
  const captured = move.enPassant ? other(side) + 'P' : state.board[move.to];
  const board = movedBoard(state, move);

  const castling = { ...state.castling };
  if (piece[1] === 'K') {
    castling[side + 'K'] = false;
    castling[side + 'Q'] = false;
  }
  const rookHomes = { 63: 'wK', 56: 'wQ', 7: 'bK', 0: 'bQ' };
  for (const sq of [move.from, move.to]) {
    if (rookHomes[sq]) castling[rookHomes[sq]] = false;
  }

  return withHistory({
    board,
    turn: other(side),
    castling,
    ep: move.double ? (move.from + move.to) / 2 : null,
    halfmove: piece[1] === 'P' || captured ? 0 : state.halfmove + 1,
    fullmove: side === 'b' ? state.fullmove + 1 : state.fullmove,
    history: state.history,
    lastMove: { from: move.from, to: move.to },
    lastCapture: captured || null,
  });
}

function insufficientMaterial(board) {
  const pieces = board.filter((p) => p && p[1] !== 'K');
  if (pieces.length === 0) return true;
  if (pieces.length === 1 && 'BN'.includes(pieces[0][1])) return true;
  if (pieces.every((p) => p[1] === 'B')) {
    const colors = new Set();
    board.forEach((p, i) => {
      if (p && p[1] === 'B') colors.add((Math.floor(i / 8) + (i % 8)) % 2);
    });
    return colors.size === 1;
  }
  return false;
}

// { over, reason: 'checkmate'|'stalemate'|'insufficient'|'fifty'|'repetition'|null, winner: 'w'|'b'|null, check }
export function gameStatus(state) {
  const check = isInCheck(state);
  if (!legalMoves(state).length) {
    return check
      ? { over: true, reason: 'checkmate', winner: other(state.turn), check }
      : { over: true, reason: 'stalemate', winner: null, check };
  }
  if (insufficientMaterial(state.board)) return { over: true, reason: 'insufficient', winner: null, check };
  if (state.halfmove >= 100) return { over: true, reason: 'fifty', winner: null, check };
  const key = state.history[state.history.length - 1];
  if (state.history.filter((k) => k === key).length >= 3) {
    return { over: true, reason: 'repetition', winner: null, check };
  }
  return { over: false, reason: null, winner: null, check };
}

// Rebuild a position from stored moves [{f, t, p?}] (stops at the first move that is not legal)
export function replay(moves = [], upTo = moves.length) {
  let state = initialState();
  for (let k = 0; k < Math.min(upTo, moves.length); k++) {
    const m = moves[k];
    const legal = m && matchMove(state, { from: m.f, to: m.t, promo: m.p });
    if (!legal) return { ...state, invalidAt: k };
    state = applyMove(state, legal);
  }
  return state;
}

export function toStoredMove(move, seat) {
  const stored = { f: move.from, t: move.to, c: seat };
  if (move.promo) stored.p = move.promo;
  return stored;
}

// Short Korean description of a stored move, e.g. "나이트 g1→f3"
export function describeMove(stateBefore, stored) {
  const piece = stateBefore.board[stored.f];
  const name = piece ? PIECE_NAMES[piece[1]] : '';
  const promo = stored.p ? ` (${PIECE_NAMES[stored.p.toUpperCase()]} 승진)` : '';
  return `${name} ${squareName(stored.f)}→${squareName(stored.t)}${promo}`;
}

export const DRAW_REASON_TEXT = {
  stalemate: '스테일메이트(둘 곳 없음)',
  insufficient: '체크메이트할 말 부족',
  fifty: '50수 동안 잡거나 폰 이동 없음',
  repetition: '같은 배치 3번 반복',
};
