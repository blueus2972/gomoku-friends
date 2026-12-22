// Yut-nori (윷놀이) rules for the classroom arena: 1 vs 1, four pieces (말) each.
// The SERVER throws the sticks (a student can't fake a 모); this module replays the log and
// works out where pieces can go. Log entries (room.moves):
//   { k: 't', c: seat, r: result, s: [4 sticks] }   throw, written by the server
//   { k: 'm', c: seat, r: result, p: piece, cap }    a piece (and its stack) moves using a result
//   { k: 'x', c: seat, r: result }                   result thrown away (no piece can use it)
//
// Classroom rules chosen here:
// - 도1 개2 걸3 윷4 모5, 빽도 -1 (one marked stick). 윷·모 and catching a piece: throw again.
// - Throw first, then use every result in any order on any piece.
// - Stopping on a corner (모 자리, 뒷모 자리) or the center takes the shortcut.
// - A piece must go PAST the start (참먹이) to finish; landing exactly on it waits there.
// - Own pieces on the same spot stack (업기) and move together; landing on the other
//   side's pieces sends them all home.
// - 빽도 with no piece on the board is thrown away.
// - First to bring all four pieces home wins.

export const PIECES = 4;
export const RESULTS = { do: 1, gae: 2, geol: 3, yut: 4, mo: 5, back: -1 };
export const RESULT_NAMES = { do: '도', gae: '개', geol: '걸', yut: '윷', mo: '모', back: '빽도' };
export const RESULT_ORDER = ['back', 'do', 'gae', 'geol', 'yut', 'mo'];
const EXTRA = ['yut', 'mo'];

// Stations: 0 start/finish (bottom right), 1-19 counter-clockwise around the edge
// (5 top right, 10 top left, 15 bottom left), 20-24 diagonal 5 -> 15, 22 center, 25-28 diagonal 10 -> 0.
export const PATHS = {
  A: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 0],
  B: [5, 20, 21, 22, 23, 24, 15, 16, 17, 18, 19, 0],
  C: [10, 25, 26, 22, 27, 28, 0],
  D: [22, 27, 28, 0],
};
// Where each station is drawn on a 0..100 board
export const STATION_XY = (() => {
  const xy = {};
  for (let i = 0; i <= 5; i++) xy[i] = [100, 100 - i * 20];
  for (let i = 6; i <= 10; i++) xy[i] = [100 - (i - 5) * 20, 0];
  for (let i = 11; i <= 15; i++) xy[i] = [0, (i - 10) * 20];
  for (let i = 16; i <= 19; i++) xy[i] = [(i - 15) * 20, 100];
  const d = 100 / 6;
  [[20, 1], [21, 2], [22, 3], [23, 4], [24, 5]].forEach(([s, k]) => (xy[s] = [100 - k * d, k * d]));
  [[25, 1], [26, 2], [27, 4], [28, 5]].forEach(([s, k]) => (xy[s] = [k * d, k * d]));
  return xy;
})();
export const BIG_STATIONS = [0, 5, 10, 15, 22];

const HOME = { home: true };
const DONE = { done: true };
export const stationOf = (pc) => (pc.home || pc.done ? null : PATHS[pc.path][pc.idx]);

export function initialPieces() {
  return { 1: Array.from({ length: PIECES }, () => HOME), 2: Array.from({ length: PIECES }, () => HOME) };
}

// Destination of one piece for one result: { home } | { done } | { path, idx } | null (can't move)
export function destination(pc, result) {
  const n = RESULTS[result];
  if (pc.done) return null;
  if (pc.home) return n > 0 ? { path: 'A', idx: n } : null;
  if (n < 0) {
    if (pc.idx > 0) return { path: pc.path, idx: pc.idx - 1 };
    // Back off the start of a shortcut onto the line it branched from
    if (pc.path === 'B') return { path: 'A', idx: 4 };
    if (pc.path === 'C') return { path: 'A', idx: 9 };
    if (pc.path === 'D') return { path: 'B', idx: 2 };
    return null;
  }
  let path = pc.path;
  let idx = pc.idx;
  const here = PATHS[path][idx];
  if (path === 'A' && here === 5) [path, idx] = ['B', 0];
  else if (path === 'A' && here === 10) [path, idx] = ['C', 0];
  else if (path === 'B' && here === 22) [path, idx] = ['D', 0];
  idx += n;
  return idx >= PATHS[path].length ? DONE : { path, idx };
}

// 빽도 from station 1 lands on the start; treat that spot as the end of the lap
function normalize(dest) {
  if (dest && !dest.done && !dest.home && dest.path === 'A' && dest.idx === 0) return { path: 'A', idx: 20 };
  return dest;
}

// Pieces of `seat` that share a spot with piece p (including p)
export function stackOf(pieces, seat, p) {
  const st = stationOf(pieces[seat][p]);
  if (st == null) return [p];
  return pieces[seat].map((pc, i) => (stationOf(pc) === st ? i : -1)).filter((i) => i >= 0);
}

// Piece indices worth offering for a result: one per stack, one for all home pieces
export function movablePieces(pieces, seat, result) {
  const out = [];
  const seen = new Set();
  let homeOffered = false;
  pieces[seat].forEach((pc, i) => {
    if (!destination(pc, result)) return;
    if (pc.home) {
      if (!homeOffered) out.push(i);
      homeOffered = true;
      return;
    }
    const st = stationOf(pc);
    if (seen.has(st)) return;
    seen.add(st);
    out.push(i);
  });
  return out;
}

// Move piece p (with its stack). Returns { pieces, captured, dest }
export function movePiece(pieces, seat, p, result) {
  const dest = normalize(destination(pieces[seat][p], result));
  if (!dest) return null;
  const mine = pieces[seat].slice();
  const theirs = pieces[3 - seat].slice();
  const group = mine[p].home ? [p] : stackOf(pieces, seat, p);
  for (const i of group) mine[i] = dest;
  let captured = 0;
  if (!dest.done) {
    const st = PATHS[dest.path][dest.idx];
    // join own pieces already there (업기)
    mine.forEach((pc, i) => {
      if (stationOf(pc) === st) mine[i] = dest;
    });
    theirs.forEach((pc, i) => {
      if (stationOf(pc) === st) {
        theirs[i] = HOME;
        captured++;
      }
    });
  }
  return { pieces: { [seat]: mine, [3 - seat]: theirs }, captured, dest };
}

export const doneCount = (pieces, seat) => pieces[seat].filter((pc) => pc.done).length;

// Remove one copy of r from list
function removeOne(list, r) {
  const i = list.indexOf(r);
  return i < 0 ? list : [...list.slice(0, i), ...list.slice(i + 1)];
}

// Turn bookkeeping for the trailing entries of `seat` (same rules the server uses)
export function turnInfo(log, seat) {
  let start = log.length;
  while (start > 0 && log[start - 1]?.c === seat) start--;
  let throws = 0;
  let allowed = 1;
  let unused = [];
  let last = null;
  for (const e of log.slice(start)) {
    if (e.k === 't') {
      throws++;
      unused.push(e.r);
      if (EXTRA.includes(e.r)) allowed++;
    } else {
      unused = removeOne(unused, e.r);
      if (e.cap) allowed++;
    }
    last = e;
  }
  const mustThrow = throws === 0 || (last?.k === 't' && EXTRA.includes(last.r));
  return {
    throws,
    allowed,
    unused,
    canThrow: throws < allowed,
    mustThrow,
    canMove: !mustThrow && unused.length > 0,
  };
}

// Rebuild pieces from the log; turn = whose turn it is after the log
export function replay(log = [], upTo = log.length) {
  let pieces = initialPieces();
  let turn = 1;
  let lastMove = null;
  const entries = log.slice(0, upTo);
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k];
    if (e.k === 'm') {
      const res = movePiece(pieces, e.c, e.p, e.r);
      if (!res) return { pieces, turn, lastMove, invalidAt: k };
      pieces = res.pieces;
      lastMove = { seat: e.c, dest: res.dest, captured: res.captured };
    }
    const info = turnInfo(entries.slice(0, k + 1), e.c);
    turn = info.unused.length === 0 && !info.canThrow ? 3 - e.c : e.c;
  }
  const winner = doneCount(pieces, 1) === PIECES ? 1 : doneCount(pieces, 2) === PIECES ? 2 : 0;
  return { pieces, turn, lastMove, winner };
}

export function describeEntry(e) {
  const r = RESULT_NAMES[e.r] || e.r;
  if (e.k === 't') return `윷 던지기: ${r}!`;
  if (e.k === 'x') return `${r}: 움직일 말이 없어 넘어가요`;
  return `${r}만큼 말을 옮겼어요${e.cap ? ' · 상대 말을 잡았어요!' : ''}`;
}

// Throw on the client (only used by tests and local previews; online throws come from the server)
export function throwSticks(rand = Math.random) {
  const s = [0, 1, 2, 3].map(() => rand() < 0.5);
  const flats = s.filter(Boolean).length;
  const r = flats === 0 ? 'mo' : flats === 1 ? (s[0] ? 'back' : 'do') : flats === 2 ? 'gae' : flats === 3 ? 'geol' : 'yut';
  return { r, s };
}
