import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, DEFAULT_GAME, getGame, gameBadge } from './games.js';

test('game registry falls back to omok and hides the badge while only one game exists', () => {
  assert.equal(DEFAULT_GAME, 'omok');
  assert.equal(getGame('omok').label, '오목');
  assert.equal(getGame('unknown').id, 'omok');
  assert.equal(typeof getGame('omok').rules.winningLine, 'function');
  assert.equal(Object.keys(GAMES).length, 1);
  assert.equal(gameBadge('omok'), '');
});
