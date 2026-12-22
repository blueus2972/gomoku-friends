import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from './yut.js';

const t = (c, r) => ({ k: 't', c, r });
const m = (c, r, p, cap = false) => ({ k: 'm', c, r, p, cap });

test('entering, the 모 corner shortcut and finishing', () => {
  let pc = { home: true };
  pc = Y.destination(pc, 'mo');
  assert.equal(Y.stationOf(pc), 5);
  // stopping on the corner takes the diagonal: 걸 -> center
  pc = Y.destination(pc, 'geol');
  assert.equal(Y.stationOf(pc), 22);
  // stopping on the center heads straight home: 걸 -> 0 lands on the start, not finished yet
  pc = Y.destination(pc, 'geol');
  assert.equal(Y.stationOf(pc), 0);
  assert.ok(!pc.done);
  assert.ok(Y.destination(pc, 'do').done);
});

test('passing a corner without stopping stays on the edge', () => {
  const pc = Y.destination({ path: 'A', idx: 3 }, 'geol');
  assert.equal(Y.stationOf(pc), 6);
  const fromTop = Y.destination({ path: 'A', idx: 10 }, 'gae');
  assert.equal(Y.stationOf(fromTop), 26);
});

test('빽도 steps back, also off a shortcut, and is useless for home pieces', () => {
  assert.equal(Y.destination({ home: true }, 'back'), null);
  assert.equal(Y.stationOf(Y.destination({ path: 'A', idx: 7 }, 'back')), 6);
  assert.equal(Y.stationOf(Y.destination({ path: 'B', idx: 1 }, 'back')), 5);
  const res = Y.movePiece({ 1: [{ path: 'A', idx: 1 }, { home: true }, { home: true }, { home: true }], 2: Y.initialPieces()[2] }, 1, 0, 'back');
  assert.equal(Y.stationOf(res.pieces[1][0]), 0);
  // a piece pushed back onto the start finishes with any forward step
  assert.ok(Y.destination(res.pieces[1][0], 'do').done);
});

test('stacking moves together and catching sends the whole stack home', () => {
  let pieces = Y.initialPieces();
  pieces = Y.movePiece(pieces, 1, 0, 'gae').pieces;
  pieces = Y.movePiece(pieces, 1, 1, 'gae').pieces; // 업기
  assert.deepEqual(Y.stackOf(pieces, 1, 0), [0, 1]);
  assert.deepEqual(Y.movablePieces(pieces, 1, 'do'), [0, 2]);
  pieces = Y.movePiece(pieces, 1, 0, 'do').pieces;
  assert.equal(Y.stationOf(pieces[1][1]), 3);
  const res = Y.movePiece(pieces, 2, 0, 'geol');
  assert.equal(res.captured, 2);
  assert.ok(res.pieces[1][0].home && res.pieces[1][1].home);
});

test('turn bookkeeping: 윷·모 and catches give another throw', () => {
  assert.deepEqual(
    (({ canThrow, mustThrow, canMove }) => ({ canThrow, mustThrow, canMove }))(Y.turnInfo([], 1)),
    { canThrow: true, mustThrow: true, canMove: false }
  );
  let info = Y.turnInfo([t(1, 'yut')], 1);
  assert.ok(info.mustThrow && info.canThrow);
  info = Y.turnInfo([t(1, 'yut'), t(1, 'gae')], 1);
  assert.ok(!info.canThrow && info.canMove);
  assert.deepEqual(info.unused, ['yut', 'gae']);
  info = Y.turnInfo([t(1, 'gae'), m(1, 'gae', 0, true)], 1);
  assert.ok(info.canThrow && !info.canMove);
  // the trailing entries of the other seat start a fresh turn
  info = Y.turnInfo([t(1, 'do'), m(1, 'do', 0)], 2);
  assert.equal(info.throws, 0);
});

test('replay follows turns and finds the winner', () => {
  const log = [t(1, 'gae'), m(1, 'gae', 0), t(2, 'mo'), t(2, 'do'), m(2, 'mo', 0), m(2, 'do', 1)];
  const s = Y.replay(log);
  assert.equal(s.turn, 1);
  assert.equal(Y.stationOf(s.pieces[2][0]), 5);
  assert.equal(Y.stationOf(s.pieces[2][1]), 1);
  assert.equal(Y.replay([t(1, 'gae')]).turn, 1);
  assert.equal(Y.replay([m(1, 'back', 0)]).invalidAt, 0);
});

test('random games always end with a winner', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let g = 0; g < 200; g++) {
    const log = [];
    let state = Y.replay(log);
    let guard = 0;
    while (!state.winner) {
      if (++guard > 5000) throw new Error('game did not end');
      const seat = state.turn;
      const info = Y.turnInfo(log, seat);
      if (info.mustThrow || (info.canThrow && !info.canMove)) {
        log.push({ k: 't', c: seat, ...Y.throwSticks(rand) });
      } else {
        const r = info.unused[0];
        const options = Y.movablePieces(state.pieces, seat, r);
        if (!options.length) log.push({ k: 'x', c: seat, r });
        else {
          const p = options[Math.floor(rand() * options.length)];
          const res = Y.movePiece(state.pieces, seat, p, r);
          log.push({ k: 'm', c: seat, r, p, cap: res.captured > 0 });
        }
      }
      state = Y.replay(log);
      assert.equal(state.invalidAt, undefined);
    }
  }
});
