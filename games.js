// Registry of games the arena can host. Each later game (chess, janggi, yut) adds one entry here
// plus its own rules module; the lobby, invites, roster and records are shared by all of them.
import * as omokRules from './engine.js';

export const GAMES = {
  omok: {
    id: 'omok',
    label: '오목',
    icon: '⚫',
    players: 2,
    rules: omokRules,
  },
};

export const DEFAULT_GAME = 'omok';

export function getGame(type) {
  return GAMES[type] || GAMES[DEFAULT_GAME];
}

// Show which game a card is about only once the arena hosts more than one game
export function gameBadge(type) {
  if (Object.keys(GAMES).length < 2) return '';
  const game = getGame(type);
  return `${game.icon} ${game.label}`;
}
