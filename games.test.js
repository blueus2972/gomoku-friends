import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, DEFAULT_GAME, GAME_ORDER, getGame, gameBadge, seatInfo } from './games.js';

test('game registry lists omok and chess with seat labels', () => {
  assert.equal(DEFAULT_GAME, 'omok');
  assert.deepEqual(GAME_ORDER, ['omok', 'chess']);
  assert.equal(getGame('unknown').id, 'omok');
  assert.equal(typeof getGame('omok').rules.winningLine, 'function');
  assert.equal(typeof getGame('chess').rules.legalMoves, 'function');
  assert.equal(Object.keys(GAMES).length, 2);
  assert.equal(gameBadge('chess'), '♞ 체스');
  assert.equal(seatInfo('chess', 1).short, '백');
  assert.equal(seatInfo('omok', 1).short, '흑');
});
