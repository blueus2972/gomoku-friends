import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initialState,
  fromPlacement,
  legalMoves,
  legalMovesFrom,
  matchMove,
  applyMove,
  gameStatus,
  replay,
  squareName,
  isInCheck,
} from './chess.js';

const sq = (name) => (8 - Number(name[1])) * 8 + 'abcdefgh'.indexOf(name[0]);
const play = (state, from, to, promo) => {
  const m = matchMove(state, { from: sq(from), to: sq(to), promo });
  assert.ok(m, `${from}-${to} should be legal`);
  return applyMove(state, m);
};

test('starting position has 20 legal moves and white to move', () => {
  const s = initialState();
  assert.equal(s.turn, 'w');
  assert.equal(legalMoves(s).length, 20);
  assert.equal(squareName(sq('e2')), 'e2');
});

test("fool's mate is checkmate for black", () => {
  let s = initialState();
  s = play(s, 'f2', 'f3');
  s = play(s, 'e7', 'e5');
  s = play(s, 'g2', 'g4');
  s = play(s, 'd8', 'h4');
  const st = gameStatus(s);
  assert.equal(st.over, true);
  assert.equal(st.reason, 'checkmate');
  assert.equal(st.winner, 'b');
});

test('castling both sides moves the rook and is blocked through check', () => {
  let s = fromPlacement({ e1: 'wK', h1: 'wR', a1: 'wR', e8: 'bK' }, 'w', { wK: true, wQ: true });
  const kingMoves = legalMovesFrom(s, sq('e1')).map((m) => squareName(m.to));
  assert.ok(kingMoves.includes('g1') && kingMoves.includes('c1'));
  const short = applyMove(s, matchMove(s, { from: sq('e1'), to: sq('g1') }));
  assert.equal(short.board[sq('f1')], 'wR');
  assert.equal(short.board[sq('h1')], '');
  assert.equal(short.castling.wK, false);

  s = fromPlacement({ e1: 'wK', h1: 'wR', e8: 'bK', f8: 'bR' }, 'w', { wK: true });
  assert.ok(!legalMovesFrom(s, sq('e1')).some((m) => squareName(m.to) === 'g1'));
});

test('en passant capture removes the passed pawn', () => {
  let s = initialState();
  s = play(s, 'e2', 'e4');
  s = play(s, 'a7', 'a6');
  s = play(s, 'e4', 'e5');
  s = play(s, 'd7', 'd5');
  s = play(s, 'e5', 'd6');
  assert.equal(s.board[sq('d5')], '');
  assert.equal(s.board[sq('d6')], 'wP');
});

test('promotion defaults to a queen and can choose a knight', () => {
  const s = fromPlacement({ a7: 'wP', e1: 'wK', h8: 'bK' });
  assert.equal(applyMove(s, matchMove(s, { from: sq('a7'), to: sq('a8') })).board[sq('a8')], 'wQ');
  assert.equal(applyMove(s, matchMove(s, { from: sq('a7'), to: sq('a8'), promo: 'n' })).board[sq('a8')], 'wN');
});

test('pinned piece cannot move and stalemate is a draw', () => {
  const pinned = fromPlacement({ e1: 'wK', e2: 'wB', e8: 'bR', a8: 'bK' });
  assert.equal(legalMovesFrom(pinned, sq('e2')).length, 0);

  const stale = fromPlacement({ a8: 'bK', b6: 'wQ', c1: 'wK' }, 'b');
  assert.equal(isInCheck(stale), false);
  const st = gameStatus(stale);
  assert.equal(st.reason, 'stalemate');
  assert.equal(st.winner, null);
});

test('insufficient material and threefold repetition end the game as draws', () => {
  assert.equal(gameStatus(fromPlacement({ e1: 'wK', e8: 'bK', c3: 'wN' })).reason, 'insufficient');
  let s = initialState();
  for (let k = 0; k < 2; k++) {
    s = play(s, 'g1', 'f3');
    s = play(s, 'g8', 'f6');
    s = play(s, 'f3', 'g1');
    s = play(s, 'f6', 'g8');
  }
  assert.equal(gameStatus(s).reason, 'repetition');
});

test('replay rebuilds a position from stored moves and stops at an illegal one', () => {
  const stored = [
    { f: sq('e2'), t: sq('e4'), c: 1 },
    { f: sq('e7'), t: sq('e5'), c: 2 },
    { f: sq('e1'), t: sq('e3'), c: 1 },
  ];
  const s = replay(stored);
  assert.equal(s.invalidAt, 2);
  assert.equal(s.board[sq('e4')], 'wP');
  assert.equal(replay(stored, 1).turn, 'b');
});
