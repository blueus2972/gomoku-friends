import test from 'node:test';
import assert from 'node:assert/strict';
import * as J from './janggi.js';

const at = (r, c) => r * 9 + c;
const targets = (state, r, c) =>
  J.legalMovesFrom(state, at(r, c))
    .map((m) => m.to)
    .sort((a, b) => a - b);

test('start position: Cho moves first with 31 legal moves', () => {
  const s = J.initialState();
  assert.equal(s.turn, 'c');
  assert.equal(s.board[at(8, 4)], 'cK');
  assert.equal(s.board[at(1, 4)], 'hK');
  assert.equal(J.legalMoves(s).length, 31);
});

test('horse and elephant are blocked by a piece next to them', () => {
  const s = J.initialState();
  // 마 at (9,2): (7,1) holds its own 포, (8,1)/(9,1)/(9,3) side steps blocked -> only (7,3)
  assert.deepEqual(targets(s, 9, 2), [at(7, 3)]);
  // 상 at (9,6): path to (6,4) ends on own 졸, path through (7,7) blocked by 포
  assert.deepEqual(targets(s, 9, 6), []);
  assert.deepEqual(targets(s, 9, 1), [at(6, 3)]);
});

test('cannon needs exactly one non-cannon screen and cannot take a cannon', () => {
  const s = J.fromPlacement({ '8,4': 'cK', '1,4': 'hK', '5,0': 'cC', '5,2': 'cP', '5,5': 'hN', '5,8': 'hC' }, 'c');
  // right: jump own 졸 at (5,2), land (5,3),(5,4), capture 마 at (5,5)
  const t = targets(s, 5, 0);
  assert.ok(t.includes(at(5, 3)) && t.includes(at(5, 4)) && t.includes(at(5, 5)));
  assert.ok(!t.includes(at(5, 1)) && !t.includes(at(5, 6)));
  // a cannon screen does not count
  const s2 = J.fromPlacement({ '8,4': 'cK', '1,4': 'hK', '5,0': 'cC', '5,2': 'hC', '5,5': 'hN' }, 'c');
  assert.deepEqual(targets(s2, 5, 0).filter((i) => Math.floor(i / 9) === 5), []);
});

test('chariot and soldier use the palace diagonals', () => {
  const s = J.fromPlacement({ '9,3': 'cK', '1,4': 'hK', '7,3': 'cR' }, 'c');
  const t = targets(s, 7, 3);
  assert.ok(t.includes(at(8, 4)) && t.includes(at(9, 5)));
  const s2 = J.fromPlacement({ '8,4': 'cK', '0,3': 'hK', '2,3': 'cP' }, 'c');
  // Cho soldier in Han's palace corner may step diagonally forward to the center
  assert.ok(targets(s2, 2, 3).includes(at(1, 4)));
  // never backwards
  assert.ok(!targets(s2, 2, 3).includes(at(3, 3)));
});

test('king and advisor stay in the palace; a move into check is not allowed', () => {
  const s = J.fromPlacement({ '9,3': 'cK', '0,4': 'hK', '5,4': 'hR' }, 'c');
  const t = targets(s, 9, 3);
  assert.ok(!t.includes(at(9, 2)));
  assert.ok(!t.includes(at(8, 4)) && !t.includes(at(9, 4)));
  assert.ok(t.includes(at(8, 3)));
});

test('checkmate with two chariots', () => {
  const s = J.fromPlacement({ '8,4': 'cK', '0,4': 'hK', '0,0': 'cR', '1,0': 'cR' }, 'h');
  const st = J.gameStatus(s);
  assert.equal(st.reason, 'checkmate');
  assert.equal(st.winner, 'c');
});

test('after 200 moves the game is decided on points, Han gets 1.5', () => {
  const s = J.fromPlacement({ '8,4': 'cK', '1,4': 'hK', '9,0': 'cR', '0,0': 'hC', '0,8': 'hN' }, 'c', 200);
  const st = J.gameStatus(s);
  assert.equal(st.reason, 'score');
  assert.deepEqual(st.scores, { c: 13, h: 13.5 });
  assert.equal(st.winner, 'h');
});

test('replay rebuilds a game and stops at an illegal move', () => {
  const moves = [
    { f: at(6, 0), t: at(5, 0), c: 1 },
    { f: at(3, 0), t: at(4, 0), c: 2 },
  ];
  const s = J.replay(moves);
  assert.equal(s.board[at(5, 0)], 'cP');
  assert.equal(s.turn, 'c');
  assert.equal(s.moveCount, 2);
  const bad = J.replay([{ f: at(3, 0), t: at(4, 0), c: 1 }]);
  assert.equal(bad.invalidAt, 0);
  assert.equal(J.describeMove(J.initialState(), moves[0]), '졸 7행1열→6행1열');
});
