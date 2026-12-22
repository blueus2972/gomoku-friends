import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as chess from './chess.js';
import * as janggi from './janggi.js';
import * as yut from './yut.js';
import { choosePieceMove, chooseYutAction } from './piece-ai.js';

test('chess computer takes a free queen', () => {
  // white rook a1 can capture the black queen on a8
  const s = chess.fromPlacement({ a1: 'wR', e1: 'wK', a8: 'bQ', h8: 'bK' }, 'w');
  for (const level of [1, 2]) {
    const m = choosePieceMove(chess, s, level, 'chess', () => 0.5);
    assert.equal(chess.squareName(m.to), 'a8');
  }
});

test('chess computer finds mate in one', () => {
  const s = chess.fromPlacement({ g1: 'wK', a1: 'wR', b7: 'wR', h8: 'bK' }, 'w');
  const m = choosePieceMove(chess, s, 1, 'chess', () => 0.5);
  assert.equal(chess.gameStatus(chess.applyMove(s, m)).reason, 'checkmate');
});

test('janggi computer always returns a legal move', () => {
  let s = janggi.initialState();
  for (let i = 0; i < 6; i++) {
    const m = choosePieceMove(janggi, s, 1, 'janggi', () => 0.3);
    assert.ok(janggi.matchMove(s, m));
    s = janggi.applyMove(s, m);
  }
});

test('yut computer plays a full game with legal actions', () => {
  let rnd = 7;
  const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  const log = [];
  let st = yut.replay(log);
  for (let guard = 0; !st.winner && guard < 3000; guard++) {
    const a = chooseYutAction(log, st.pieces, st.turn, st.turn === 1 ? 2 : 0, rand);
    if (a.action === 'throw') log.push({ k: 't', c: st.turn, ...yut.throwSticks(rand) });
    else if (a.action === 'pass') log.push({ k: 'x', c: st.turn, r: a.r });
    else log.push({ k: 'm', c: st.turn, r: a.r, p: a.p, cap: a.cap });
    st = yut.replay(log);
    assert.equal(st.invalidAt, undefined);
  }
  assert.ok(st.winner);
});
