// Computer players for chess, janggi and yut-nori (local "컴퓨터와 대결").
// Chess and janggi share a small alpha-beta search over the rules modules' legalMoves/applyMove.
// Levels: 0 초급 (looks 1 move ahead, often plays loosely), 1 중급 (2 moves), 2 고급 (3 moves).
import * as yut from './yut.js';

export const PIECE_VALUES = {
  chess: { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 },
  janggi: { P: 200, A: 300, E: 300, N: 500, C: 700, R: 1300, K: 0 },
};
const MATE = 1000000;

// Small positional bonus so the computer develops pieces instead of shuffling them
function placement(p, i, gameType) {
  const cols = gameType === 'chess' ? 8 : 9;
  const rows = gameType === 'chess' ? 8 : 10;
  const r = Math.floor(i / cols);
  const c = i % cols;
  const central = -(Math.abs(c - (cols - 1) / 2) + Math.abs(r - (rows - 1) / 2));
  const kind = p[1];
  if (gameType === 'chess') {
    if (kind === 'N' || kind === 'B') return central * 6;
    if (kind === 'P') return (p[0] === 'w' ? 6 - r : r - 1) * 5 + (c >= 2 && c <= 5 ? 4 : 0);
    if (kind === 'Q') return central * 2;
    return 0;
  }
  if (kind === 'N' || kind === 'C') return central * 5;
  if (kind === 'P') return (p[0] === 'c' ? 6 - r : r - 3) * 6;
  return 0;
}

function material(board, side, values, gameType) {
  let score = 0;
  for (let i = 0; i < board.length; i++) {
    const p = board[i];
    if (!p) continue;
    const v = (values[p[1]] || 0) + placement(p, i, gameType);
    score += p[0] === side ? v : -v;
  }
  return score;
}

// Captures first (most valuable victim), so alpha-beta cuts more
function ordered(state, moves, values) {
  return moves
    .map((m) => ({ m, k: values[state.board[m.to]?.[1]] || 0 }))
    .sort((a, b) => b.k - a.k)
    .map((x) => x.m);
}

function negamax(rules, state, depth, alpha, beta, values, ply, gameType) {
  const moves = rules.legalMoves(state);
  if (!moves.length) return rules.isInCheck(state) ? -MATE + ply : 0;
  if (depth === 0) return material(state.board, state.turn, values, gameType);
  let best = -Infinity;
  for (const m of ordered(state, moves, values)) {
    const score = -negamax(rules, rules.applyMove(state, m), depth - 1, -beta, -alpha, values, ply + 1, gameType);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

export function choosePieceMove(rules, state, level, gameType, rand = Math.random) {
  const values = PIECE_VALUES[gameType];
  const moves = rules.legalMoves(state);
  if (!moves.length) return null;
  const depth = [1, 2, 3][level] ?? 2;
  // 초급 sometimes just plays any move
  if (level === 0 && rand() < 0.25) return moves[Math.floor(rand() * moves.length)];
  const scored = ordered(state, moves, values).map((m) => ({
    m,
    s: -negamax(rules, rules.applyMove(state, m), depth - 1, -Infinity, Infinity, values, 1, gameType) + rand() * (level === 0 ? 60 : 8),
  }));
  scored.sort((a, b) => b.s - a.s);
  return scored[0].m;
}

// ----- yut -----
// One decision for the computer's yut turn: { action: 'throw' } | { action: 'move', r, p, cap } | { action: 'pass', r }
export function chooseYutAction(log, pieces, seat, level, rand = Math.random) {
  const info = yut.turnInfo(log, seat);
  if (info.mustThrow || (info.canThrow && !info.canMove)) return { action: 'throw' };
  const options = [];
  for (const r of new Set(info.unused)) {
    for (const p of yut.movablePieces(pieces, seat, r)) {
      const res = yut.movePiece(pieces, seat, p, r);
      options.push({ r, p, res });
    }
  }
  if (!options.length) return { action: 'pass', r: info.unused[0] };
  const pick =
    level === 0 && rand() < 0.5
      ? options[Math.floor(rand() * options.length)]
      : options
          .map((o) => ({ o, s: scoreYut(o, pieces, seat, level) + rand() }))
          .sort((a, b) => b.s - a.s)[0].o;
  return { action: 'move', r: pick.r, p: pick.p, cap: pick.res.captured > 0 };
}

function scoreYut({ r, p, res }, pieces, seat, level) {
  const before = pieces[seat][p];
  const dest = res.dest;
  let s = yut.RESULTS[r];
  if (res.captured) s += 40 + res.captured * 10;
  if (dest.done) s += 25;
  if (before.home) s += 3;
  if (!dest.done && [5, 10, 22].includes(yut.PATHS[dest.path][dest.idx])) s += 6;
  const stackAfter = res.pieces[seat].filter((pc) => !pc.done && !pc.home && pc.path === dest.path && pc.idx === dest.idx).length;
  if (stackAfter > 1) s += 5;
  if (level >= 1 && !dest.done) {
    // avoid landing where an opponent piece can reach with a common throw (도·개·걸)
    const st = yut.PATHS[dest.path][dest.idx];
    const danger = pieces[3 - seat].some((pc) =>
      ['do', 'gae', 'geol'].some((t) => {
        const d = yut.destination(pc, t);
        return d && !d.done && !d.home && yut.PATHS[d.path][d.idx] === st;
      })
    );
    if (danger) s -= 12 * stackAfter;
  }
  return s;
}
