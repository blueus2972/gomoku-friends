// Registry of games the arena can host. Each later game (janggi, yut) adds one entry here
// plus its own rules module; the lobby, invites, roster and records are shared by all of them.
import * as omokRules from './engine.js';
import * as chessRules from './chess.js';
import * as janggiRules from './janggi.js';
import * as yutRules from './yut.js';

export const GAMES = {
  omok: {
    id: 'omok',
    label: '오목',
    icon: '⚫',
    players: 2,
    rules: omokRules,
    // seat 1 moves first
    seats: {
      1: { icon: '⚫', name: '검은 돌', short: '흑' },
      2: { icon: '⚪', name: '흰 돌', short: '백' },
    },
    pieceWord: '돌',
  },
  chess: {
    id: 'chess',
    label: '체스',
    icon: '♞',
    players: 2,
    rules: chessRules,
    seats: {
      1: { icon: '♔', name: '백(흰 말)', short: '백' },
      2: { icon: '♚', name: '흑(검은 말)', short: '흑' },
    },
    pieceWord: '말',
  },
  janggi: {
    id: 'janggi',
    label: '장기',
    icon: '🐎',
    players: 2,
    rules: janggiRules,
    // 초 (seat 1) moves first, 한 (seat 2) gets 1.5 bonus points
    seats: {
      1: { icon: '🟢', name: '초(초록 말)', short: '초' },
      2: { icon: '🔴', name: '한(빨간 말)', short: '한' },
    },
    pieceWord: '말',
  },
  yut: {
    id: 'yut',
    label: '윷놀이',
    icon: '🎲',
    players: 2,
    rules: yutRules,
    // the server throws the sticks; seat 1 throws first
    seats: {
      1: { icon: '🔵', name: '파랑 말', short: '파랑' },
      2: { icon: '🔴', name: '빨강 말', short: '빨강' },
    },
    pieceWord: '말',
  },
};

export const DEFAULT_GAME = 'omok';
export const GAME_ORDER = ['omok', 'chess', 'janggi', 'yut'];

export function getGame(type) {
  return GAMES[type] || GAMES[DEFAULT_GAME];
}

export function seatInfo(type, seat) {
  return getGame(type).seats[seat === 2 ? 2 : 1];
}

// Show which game a card is about only once the arena hosts more than one game
export function gameBadge(type) {
  if (Object.keys(GAMES).length < 2) return '';
  const game = getGame(type);
  return `${game.icon} ${game.label}`;
}
