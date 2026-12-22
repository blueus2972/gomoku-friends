import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
  sanitizeRoomTitle,
  getPlayerRole,
  rebuildBoard,
  computeLeaderboard,
  buildRematchState,
  formatRelativeTime,
  filterVisibleRoster,
} from './online-helpers.js';

test('room code generation and normalization avoid ambiguous characters', () => {
  const code = generateRoomCode(6, () => 0);
  assert.equal(code.length, 6);
  assert.match(code, /^[A-Z2-9]{6}$/);
  assert.equal(normalizeRoomCode(' a3-k9 m2! '), 'A3K9M2');
});

test('nickname and room title sanitization trims whitespace and enforces max lengths', () => {
  assert.equal(sanitizeNickname('  민수   친구  '), '민수 친구');
  assert.equal(sanitizeNickname('가'.repeat(30)).length, 20);
  assert.equal(sanitizeRoomTitle('  점심   오목  '), '점심 오목');
  assert.equal(sanitizeRoomTitle('나'.repeat(50)).length, 36);
});

test('getPlayerRole identifies black, white, and spectator accurately', () => {
  const room = { black_player_id: 'p-black-1', white_player_id: 'p-white-2' };
  assert.deepEqual(getPlayerRole(room, 'p-black-1'), { color: 1, role: 'black' });
  assert.deepEqual(getPlayerRole(room, 'p-white-2'), { color: 2, role: 'white' });
  assert.deepEqual(getPlayerRole(room, 'p-other-3'), { color: 0, role: 'spectator' });
});

test('rebuildBoard replays moves up to a given step safely', () => {
  const moves = [
    { i: 112, c: 1 },
    { i: 113, c: 2 },
    { i: 127, c: 1 },
  ];
  const step2 = rebuildBoard(moves, 2);
  assert.equal(step2[112], 1);
  assert.equal(step2[113], 2);
  assert.equal(step2[127], 0);
  const full = rebuildBoard(moves);
  assert.equal(full[127], 1);
});

test('computeLeaderboard aggregates online wins, losses, draws, and win rate', () => {
  const matches = [
    { mode: 'online', black_name: '지민', white_name: '민수', winner: 1 },
    { mode: 'online', black_name: '민수', white_name: '지민', winner: 2 },
    { mode: 'online', black_name: '지민', white_name: '서연', winner: 0 },
    { mode: 'ai', black_name: '민수', white_name: '컴퓨터 (초급)', winner: 1 },
  ];
  const board = computeLeaderboard(matches);
  assert.equal(board[0].name, '지민');
  assert.equal(board[0].wins, 2);
  assert.equal(board[0].draws, 1);
  assert.equal(board[0].games, 3);
  assert.equal(board[0].winRate, 67);
  assert.equal(board.find((r) => r.name === '컴퓨터 (초급)'), undefined);
});

test('buildRematchState swaps colors and preserves player win counts', () => {
  const next = buildRematchState({
    black_player_id: 'p1',
    black_name: '지민',
    white_player_id: 'p2',
    white_name: '민수',
    black_wins: 2,
    white_wins: 1,
    round_no: 3,
  });
  assert.equal(next.black_player_id, 'p2');
  assert.equal(next.black_name, '민수');
  assert.equal(next.white_player_id, 'p1');
  assert.equal(next.white_name, '지민');
  assert.equal(next.black_wins, 1);
  assert.equal(next.white_wins, 2);
  assert.equal(next.round_no, 4);
  assert.equal(next.move_count, 0);
  assert.deepEqual(next.moves, []);
});

test('formatRelativeTime formats recent timestamps in Korean', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  assert.equal(formatRelativeTime('2026-12-14T11:59:30Z', now), '방금 전');
  assert.equal(formatRelativeTime('2026-12-14T11:45:00Z', now), '15분 전');
  assert.equal(formatRelativeTime('2026-12-14T09:00:00Z', now), '3시간 전');
});

test('filterVisibleRoster hides invisible teachers while keeping visible teachers and students', () => {
  const roster = [
    { player_id: 't1', name: '선생님', role: 'teacher', state: 'lobby', hidden: true },
    { player_id: 't2', name: '담임쌤', role: 'teacher', state: 'lobby', hidden: false },
    { player_id: 's1', name: '지민', role: 'student', state: 'lobby', hidden: false },
    { player_id: 't3', name: '선생님2', role: 'teacher', state: 'playing', hidden: true },
  ];
  const visible = filterVisibleRoster(roster);
  assert.deepEqual(
    visible.map((x) => x.player_id),
    ['t2', 's1', 't3']
  );
});

test('groupRosterByMatch puts both players of a game on one card', async () => {
  const { groupRosterByMatch } = await import('./online-helpers.js');
  const roster = [
    { player_id: 'p-wait-0001', name: '대기', state: 'lobby' },
    { player_id: 'p-black-001', name: '나현서', state: 'playing', room_code: 'ABCD12', opponent_name: '강채린' },
    { player_id: 'p-white-001', name: '강채린', state: 'playing', room_code: 'ABCD12', opponent_name: '나현서' },
    { player_id: 'p-solo-0001', name: '혼자', state: 'playing', room_code: null, opponent_name: '누구' },
  ];
  const rooms = [
    {
      room_code: 'ABCD12',
      status: 'playing',
      black_player_id: 'p-black-001',
      black_name: '나현서',
      white_player_id: 'p-white-001',
      white_name: '강채린',
      move_count: 5,
    },
  ];
  const { singles, matches, playerCount } = groupRosterByMatch(roster, rooms);
  assert.equal(singles.length, 1);
  assert.equal(matches.length, 2);
  assert.equal(playerCount, 3);
  const game = matches.find((m) => m.room_code === 'ABCD12');
  assert.equal(game.players.length, 2);
  assert.equal(game.move_count, 5);
  assert.equal(game.black_name, '나현서');
  const solo = matches.find((m) => !m.room_code);
  assert.equal(solo.black_name, '혼자');
  assert.equal(solo.white_name, '누구');
  assert.equal(solo.move_count, null);
});
