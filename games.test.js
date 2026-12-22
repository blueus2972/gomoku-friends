import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, DEFAULT_GAME, GAME_ORDER, getGame, gameBadge, seatInfo } from './games.js';

test('game registry lists omok, chess and janggi with seat labels', () => {
  assert.equal(DEFAULT_GAME, 'omok');
  assert.deepEqual(GAME_ORDER, ['omok', 'chess', 'janggi']);
  assert.equal(getGame('unknown').id, 'omok');
  assert.equal(typeof getGame('omok').rules.winningLine, 'function');
  assert.equal(typeof getGame('chess').rules.legalMoves, 'function');
  assert.equal(Object.keys(GAMES).length, 3);
  assert.equal(typeof getGame('janggi').rules.legalMoves, 'function');
  assert.equal(seatInfo('janggi', 1).short, '초');
  assert.equal(seatInfo('janggi', 2).short, '한');
  assert.equal(gameBadge('chess'), '♞ 체스');
  assert.equal(seatInfo('chess', 1).short, '백');
  assert.equal(seatInfo('omok', 1).short, '흑');
});
