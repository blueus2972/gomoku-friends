import { fresh } from './engine.js';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(length = 6, random = Math.random) {
  let out = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.min(CODE_CHARS.length - 1, Math.floor(random() * CODE_CHARS.length));
    out += CODE_CHARS[idx];
  }
  return out;
}

export function normalizeRoomCode(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

export function sanitizeNickname(input) {
  return String(input || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
}

export function sanitizeRoomTitle(input) {
  return String(input || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 36);
}

export function getPlayerRole(room, playerId) {
  if (!room || !playerId) return { color: 0, role: 'spectator' };
  if (room.black_player_id === playerId) return { color: 1, role: 'black' };
  if (room.white_player_id === playerId) return { color: 2, role: 'white' };
  return { color: 0, role: 'spectator' };
}

export function rebuildBoard(moves = [], limit = moves.length) {
  const board = fresh();
  const capped = Math.max(0, Math.min(moves.length, limit));
  for (let idx = 0; idx < capped; idx++) {
    const m = moves[idx];
    if (m && Number.isInteger(m.i) && m.i >= 0 && m.i < 225 && (m.c === 1 || m.c === 2)) {
      board[m.i] = m.c;
    }
  }
  return board;
}

export function computeLeaderboard(matches = []) {
  const map = new Map();
  const ensure = (name) => {
    const key = sanitizeNickname(name);
    if (!key) return null;
    if (!map.has(key)) {
      map.set(key, { name: key, wins: 0, losses: 0, draws: 0, games: 0 });
    }
    return map.get(key);
  };

  for (const m of matches) {
    if (!m || m.mode !== 'online') continue;
    const black = ensure(m.black_name);
    const white = ensure(m.white_name);
    if (!black || !white) continue;
    black.games++;
    white.games++;
    if (m.winner === 1) {
      black.wins++;
      white.losses++;
    } else if (m.winner === 2) {
      white.wins++;
      black.losses++;
    } else {
      black.draws++;
      white.draws++;
    }
  }

  return [...map.values()]
    .map((entry) => ({
      ...entry,
      winRate: entry.games ? Math.round((entry.wins / entry.games) * 100) : 0,
    }))
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.games - a.games || a.name.localeCompare(b.name, 'ko'));
}

export function buildRematchState(room) {
  return {
    status: 'playing',
    // Swap colors so both friends alternate playing black (first move)
    black_player_id: room.white_player_id,
    black_name: room.white_name,
    white_player_id: room.black_player_id,
    white_name: room.black_name,
    black_wins: room.white_wins || 0,
    white_wins: room.black_wins || 0,
    turn: 1,
    moves: [],
    move_count: 0,
    winner: null,
    finish_reason: null,
    winning_line: [],
    undo_request_by: null,
    rematch_black: false,
    rematch_white: false,
    round_no: (room.round_no || 1) + 1,
  };
}

export function formatRelativeTime(isoString, nowMs = Date.now()) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '방금 전';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}시간 전`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}일 전`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function filterVisibleRoster(entries = []) {
  return entries.filter((item) => {
    if (!item) return false;
    // Hidden teachers stay invisible in the roster unless actively playing a match
    if (item.hidden && item.state !== 'playing') return false;
    return true;
  });
}

// Split the visible roster into individual (not playing) entries and one entry per match,
// so the two players of the same game share a single card.
export function groupRosterByMatch(roster = [], activeRooms = []) {
  const roomsByCode = new Map();
  for (const r of activeRooms) {
    if (r && r.status === 'playing' && r.room_code) roomsByCode.set(r.room_code, r);
  }

  const singles = [];
  const matchesByKey = new Map();

  for (const p of roster) {
    if (!p) continue;
    if (p.state !== 'playing') {
      singles.push(p);
      continue;
    }
    const key = p.room_code || `solo:${p.player_id}`;
    let match = matchesByKey.get(key);
    if (!match) {
      const room = p.room_code ? roomsByCode.get(p.room_code) : null;
      match = {
        key,
        room_code: p.room_code || null,
        game_type: room?.game_type || 'omok',
        black_player_id: room?.black_player_id || null,
        black_name: room?.black_name || null,
        white_player_id: room?.white_player_id || null,
        white_name: room?.white_name || null,
        move_count: room ? room.move_count || 0 : null,
        players: [],
      };
      matchesByKey.set(key, match);
    }
    match.players.push(p);
  }

  const matches = [...matchesByKey.values()].map((m) => {
    if (!m.black_name && !m.white_name) {
      // No DB row (presence only): fall back to presence names
      const first = m.players[0];
      m.black_name = first?.name || null;
      m.white_name = first?.opponent_name || m.players[1]?.name || null;
    }
    return m;
  });

  matches.sort(
    (a, b) =>
      (a.black_name || '').localeCompare(b.black_name || '', 'ko') ||
      (a.white_name || '').localeCompare(b.white_name || '', 'ko')
  );

  const playerCount = matches.reduce((sum, m) => sum + m.players.length, 0);
  return { singles, matches, playerCount };
}
