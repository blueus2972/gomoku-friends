import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SDK_URL } from './config.js';
import {
  generateRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
  sanitizeRoomTitle,
  getPlayerRole,
  buildRematchState,
} from './online-helpers.js';

const PROFILE_KEY = 'gomoku-friends-profile-v1';

let supabasePromise = null;
let cachedClient = null;
let lobbyChannel = null;
let roomChannel = null;
let activeRoomCode = null;

function randomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function getPlayerProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    if (raw && typeof raw.id === 'string' && raw.id.length >= 8) {
      return { id: raw.id, name: sanitizeNickname(raw.name || '') };
    }
  } catch {}
  const freshProfile = { id: randomId(), name: '' };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(freshProfile));
  } catch {}
  return freshProfile;
}

export function savePlayerNickname(name) {
  const profile = getPlayerProfile();
  const clean = sanitizeNickname(name);
  const next = { id: profile.id, name: clean };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export async function getSupabase() {
  if (cachedClient) return cachedClient;
  if (!supabasePromise) {
    supabasePromise = import(SUPABASE_SDK_URL)
      .then((mod) => {
        const createClient = mod.createClient || mod.default?.createClient;
        if (!createClient) throw new Error('Supabase SDK를 불러오지 못했어요.');
        cachedClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
          auth: { persistSession: false, autoRefreshToken: false },
          realtime: { params: { eventsPerSecond: 10 } },
        });
        return cachedClient;
      })
      .catch((err) => {
        supabasePromise = null;
        throw err;
      });
  }
  return supabasePromise;
}

function collapsePresence(state) {
  const byId = new Map();
  for (const entries of Object.values(state || {})) {
    for (const item of entries || []) {
      if (!item || !item.player_id) continue;
      const existing = byId.get(item.player_id);
      if (!existing || (item.ts || 0) >= (existing.ts || 0)) {
        byId.set(item.player_id, item);
      }
    }
  }
  return [...byId.values()].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
}

export async function listOpenRooms() {
  const sb = await getSupabase();
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('gomoku_rooms')
    .select(
      'id,room_code,title,status,host_player_id,black_player_id,black_name,white_player_id,white_name,move_count,round_no,updated_at,created_at'
    )
    .in('status', ['waiting', 'playing'])
    .gte('updated_at', since)
    .order('updated_at', { ascending: false })
    .limit(24);
  if (error) throw error;
  return data || [];
}

export async function subscribeLobby({ playerId, playerName, onPresence, onRoomsChange, onStatus }) {
  await unsubscribeLobby();
  const sb = await getSupabase();

  const channel = sb.channel('gomoku:lobby', {
    config: { presence: { key: playerId } },
  });

  channel.on('presence', { event: 'sync' }, () => {
    onPresence?.(collapsePresence(channel.presenceState()));
  });

  channel.on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'gomoku_rooms' },
    () => {
      onRoomsChange?.();
    }
  );

  lobbyChannel = channel;
  channel.subscribe(async (status) => {
    onStatus?.(status);
    if (status === 'SUBSCRIBED') {
      try {
        await channel.track({
          player_id: playerId,
          name: sanitizeNickname(playerName) || '오목친구',
          state: 'lobby',
          ts: Date.now(),
        });
      } catch {}
    }
  });
  return channel;
}

export async function updateLobbyPresence({ playerId, playerName, state = 'lobby', roomCode = null }) {
  if (!lobbyChannel) return;
  try {
    await lobbyChannel.track({
      player_id: playerId,
      name: sanitizeNickname(playerName) || '오목친구',
      state,
      room_code: roomCode,
      ts: Date.now(),
    });
  } catch {}
}

export async function unsubscribeLobby() {
  if (!lobbyChannel) return;
  const ch = lobbyChannel;
  lobbyChannel = null;
  try {
    const sb = await getSupabase();
    await sb.removeChannel(ch);
  } catch {}
}

export async function createRoom({ playerId, playerName, hostColor = 1, title = '' }) {
  const sb = await getSupabase();
  const cleanName = sanitizeNickname(playerName) || '오목친구';
  const cleanTitle = sanitizeRoomTitle(title);

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateRoomCode(6);
    const payload = {
      room_code: code,
      title: cleanTitle,
      status: 'waiting',
      host_player_id: playerId,
      black_player_id: hostColor === 1 ? playerId : null,
      black_name: hostColor === 1 ? cleanName : null,
      white_player_id: hostColor === 2 ? playerId : null,
      white_name: hostColor === 2 ? cleanName : null,
      turn: 1,
      moves: [],
      move_count: 0,
      round_no: 1,
    };

    const { data, error } = await sb.from('gomoku_rooms').insert(payload).select().single();
    if (!error && data) return data;
    if (error && error.code === '23505') continue;
    throw error || new Error('방을 만들지 못했어요.');
  }
  throw new Error('방 코드 생성에 실패했어요. 다시 시도해 주세요.');
}

export async function fetchRoomByCode(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (code.length < 4) return null;
  const sb = await getSupabase();
  const { data, error } = await sb.from('gomoku_rooms').select('*').eq('room_code', code).maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function joinRoom({ roomCode, playerId, playerName }) {
  const sb = await getSupabase();
  const code = normalizeRoomCode(roomCode);
  const cleanName = sanitizeNickname(playerName) || '오목친구';
  const room = await fetchRoomByCode(code);
  if (!room) throw new Error('방 코드를 찾을 수 없어요. 코드를 다시 확인해 주세요.');
  if (room.status === 'abandoned') throw new Error('이미 닫힌 방이에요.');

  // Already a seated player? Rejoin cleanly (update nickname if changed)
  if (room.black_player_id === playerId) {
    if (room.black_name !== cleanName && room.status !== 'abandoned') {
      const { data } = await sb
        .from('gomoku_rooms')
        .update({ black_name: cleanName, updated_at: new Date().toISOString() })
        .eq('id', room.id)
        .select()
        .maybeSingle();
      return { room: data || room, role: 'black', color: 1 };
    }
    return { room, role: 'black', color: 1 };
  }
  if (room.white_player_id === playerId) {
    if (room.white_name !== cleanName && room.status !== 'abandoned') {
      const { data } = await sb
        .from('gomoku_rooms')
        .update({ white_name: cleanName, updated_at: new Date().toISOString() })
        .eq('id', room.id)
        .select()
        .maybeSingle();
      return { room: data || room, role: 'white', color: 2 };
    }
    return { room, role: 'white', color: 2 };
  }

  // Open seat available? Claim atomically
  if (room.status === 'waiting') {
    if (!room.white_player_id) {
      const { data, error } = await sb
        .from('gomoku_rooms')
        .update({
          white_player_id: playerId,
          white_name: cleanName,
          status: 'playing',
          updated_at: new Date().toISOString(),
        })
        .eq('id', room.id)
        .eq('status', 'waiting')
        .is('white_player_id', null)
        .select()
        .maybeSingle();
      if (error) throw error;
      if (data) return { room: data, role: 'white', color: 2 };
    } else if (!room.black_player_id) {
      const { data, error } = await sb
        .from('gomoku_rooms')
        .update({
          black_player_id: playerId,
          black_name: cleanName,
          status: 'playing',
          updated_at: new Date().toISOString(),
        })
        .eq('id', room.id)
        .eq('status', 'waiting')
        .is('black_player_id', null)
        .select()
        .maybeSingle();
      if (error) throw error;
      if (data) return { room: data, role: 'black', color: 1 };
    }
    // Someone else grabbed the seat simultaneously — refetch and allow spectating
    const latest = await fetchRoomByCode(code);
    if (latest) return { room: latest, role: 'spectator', color: 0 };
  }

  // Full room: join as live spectator
  return { room, role: 'spectator', color: 0 };
}

export async function subscribeRoom(
  roomCode,
  { playerId, playerName, onRoomUpdate, onPresence, onStatus, broadcastRoomOnJoin = null }
) {
  await unsubscribeRoom();
  const sb = await getSupabase();
  const code = normalizeRoomCode(roomCode);
  activeRoomCode = code;

  const channel = sb.channel(`gomoku:room:${code}`, {
    config: {
      presence: { key: playerId },
      broadcast: { self: false },
    },
  });

  channel.on('presence', { event: 'sync' }, () => {
    onPresence?.(collapsePresence(channel.presenceState()));
  });

  channel.on('broadcast', { event: 'room_sync' }, ({ payload }) => {
    if (payload && payload.room && payload.room.room_code === code) {
      onRoomUpdate?.(payload.room);
    }
  });

  channel.on(
    'postgres_changes',
    {
      event: 'UPDATE',
      schema: 'public',
      table: 'gomoku_rooms',
      filter: `room_code=eq.${code}`,
    },
    (payload) => {
      if (payload?.new) onRoomUpdate?.(payload.new);
    }
  );

  roomChannel = channel;
  channel.subscribe(async (status) => {
    onStatus?.(status);
    if (status === 'SUBSCRIBED') {
      try {
        await channel.track({
          player_id: playerId,
          name: sanitizeNickname(playerName) || '오목친구',
          ts: Date.now(),
        });
      } catch {}
      if (broadcastRoomOnJoin) {
        await broadcastRoom(broadcastRoomOnJoin);
      }
      // Reconcile state upon (re)subscription
      try {
        const latest = await fetchRoomByCode(code);
        if (latest) onRoomUpdate?.(latest);
      } catch {}
    }
  });

  return channel;
}

async function broadcastRoom(room) {
  if (!roomChannel || !room || room.room_code !== activeRoomCode) return;
  try {
    await roomChannel.send({
      type: 'broadcast',
      event: 'room_sync',
      payload: { room },
    });
  } catch {}
}

export async function unsubscribeRoom() {
  activeRoomCode = null;
  if (!roomChannel) return;
  const ch = roomChannel;
  roomChannel = null;
  try {
    const sb = await getSupabase();
    await sb.removeChannel(ch);
  } catch {}
}

export async function submitOnlineMove({ room, playerId, index, color, nextMoves, nextTurn, winning, isDraw }) {
  const sb = await getSupabase();
  const isWin = winning && winning.length > 0;
  const isOver = isWin || isDraw;

  const patch = {
    moves: nextMoves,
    move_count: nextMoves.length,
    turn: isOver ? color : nextTurn,
    status: isOver ? 'finished' : 'playing',
    winner: isWin ? color : isDraw ? 0 : null,
    finish_reason: isWin ? 'five' : isDraw ? 'draw' : null,
    winning_line: isWin ? winning : [],
    undo_request_by: null,
    black_wins: (room.black_wins || 0) + (isWin && color === 1 ? 1 : 0),
    white_wins: (room.white_wins || 0) + (isWin && color === 2 ? 1 : 0),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await sb
    .from('gomoku_rooms')
    .update(patch)
    .eq('id', room.id)
    .eq('status', 'playing')
    .eq('round_no', room.round_no)
    .eq('move_count', room.move_count)
    .eq('turn', color)
    .select()
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    const latest = await fetchRoomByCode(room.room_code);
    return { applied: false, room: latest || room };
  }

  await broadcastRoom(data);

  if (isOver) {
    await saveOnlineRoomMatch(data);
  }
  return { applied: true, room: data };
}

export async function resignOnlineRoom({ room, playerId }) {
  const { color } = getPlayerRole(room, playerId);
  if (color !== 1 && color !== 2) return null;
  if (room.status !== 'playing') return room;
  const sb = await getSupabase();
  const winner = 3 - color;
  const patch = {
    status: 'finished',
    winner,
    finish_reason: 'resign',
    winning_line: [],
    undo_request_by: null,
    black_wins: (room.black_wins || 0) + (winner === 1 ? 1 : 0),
    white_wins: (room.white_wins || 0) + (winner === 2 ? 1 : 0),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await sb
    .from('gomoku_rooms')
    .update(patch)
    .eq('id', room.id)
    .eq('status', 'playing')
    .eq('round_no', room.round_no)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) {
    await broadcastRoom(data);
    await saveOnlineRoomMatch(data);
  }
  return data || room;
}

export async function requestOnlineUndo({ room, playerId }) {
  const { color } = getPlayerRole(room, playerId);
  if ((color !== 1 && color !== 2) || room.status !== 'playing' || !room.move_count) return room;
  const sb = await getSupabase();
  const { data, error } = await sb
    .from('gomoku_rooms')
    .update({ undo_request_by: playerId, updated_at: new Date().toISOString() })
    .eq('id', room.id)
    .eq('status', 'playing')
    .eq('round_no', room.round_no)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) await broadcastRoom(data);
  return data || room;
}

export async function respondOnlineUndo({ room, playerId, accept }) {
  const { color } = getPlayerRole(room, playerId);
  if ((color !== 1 && color !== 2) || room.status !== 'playing') return room;
  const sb = await getSupabase();
  const latest = (await fetchRoomByCode(room.room_code)) || room;
  if (!latest.undo_request_by || latest.undo_request_by === playerId) return latest;

  let patch = { undo_request_by: null, updated_at: new Date().toISOString() };
  if (accept && Array.isArray(latest.moves) && latest.moves.length > 0) {
    const trimmed = latest.moves.slice(0, -1);
    const popped = latest.moves[latest.moves.length - 1];
    patch = {
      ...patch,
      moves: trimmed,
      move_count: trimmed.length,
      turn: popped.c === 1 || popped.c === 2 ? popped.c : trimmed.length % 2 === 0 ? 1 : 2,
    };
  }

  const { data, error } = await sb
    .from('gomoku_rooms')
    .update(patch)
    .eq('id', latest.id)
    .eq('status', 'playing')
    .eq('round_no', latest.round_no)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) await broadcastRoom(data);
  return data || latest;
}

export async function requestOnlineRematch({ room, playerId }) {
  const { color } = getPlayerRole(room, playerId);
  if (color !== 1 && color !== 2) return room;
  const sb = await getSupabase();
  const latest = (await fetchRoomByCode(room.room_code)) || room;
  if (latest.status !== 'finished') return latest;

  const blackReady = color === 1 ? true : Boolean(latest.rematch_black);
  const whiteReady = color === 2 ? true : Boolean(latest.rematch_white);

  let patch;
  if (blackReady && whiteReady) {
    patch = {
      ...buildRematchState(latest),
      updated_at: new Date().toISOString(),
    };
  } else {
    patch = {
      rematch_black: blackReady,
      rematch_white: whiteReady,
      updated_at: new Date().toISOString(),
    };
  }

  const { data, error } = await sb
    .from('gomoku_rooms')
    .update(patch)
    .eq('id', latest.id)
    .eq('status', 'finished')
    .eq('round_no', latest.round_no)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) await broadcastRoom(data);
  return data || latest;
}

export async function cancelWaitingRoom({ room, playerId }) {
  if (!room || room.status !== 'waiting' || room.host_player_id !== playerId) return;
  try {
    const sb = await getSupabase();
    const { data } = await sb
      .from('gomoku_rooms')
      .update({ status: 'abandoned', updated_at: new Date().toISOString() })
      .eq('id', room.id)
      .eq('status', 'waiting')
      .eq('host_player_id', playerId)
      .select()
      .maybeSingle();
    if (data) await broadcastRoom(data);
  } catch {}
}

export async function saveMatchRecord(record) {
  try {
    const sb = await getSupabase();
    const blackName = sanitizeNickname(record.black_name) || '검은 돌';
    const whiteName = sanitizeNickname(record.white_name) || '흰 돌';
    const winner = record.winner === 1 || record.winner === 2 ? record.winner : 0;
    const winnerName =
      winner === 1 ? blackName : winner === 2 ? whiteName : '무승부';

    const row = {
      mode: record.mode,
      room_code: record.room_code ? normalizeRoomCode(record.room_code) : null,
      round_no: Number.isInteger(record.round_no) && record.round_no >= 1 ? record.round_no : 1,
      black_name: blackName,
      white_name: whiteName,
      black_player_id: record.black_player_id || null,
      white_player_id: record.white_player_id || null,
      winner,
      winner_name: sanitizeNickname(record.winner_name || winnerName) || winnerName,
      reason: ['five', 'draw', 'resign'].includes(record.reason) ? record.reason : 'five',
      move_count: Math.max(0, Math.min(225, Number(record.move_count ?? record.moves?.length ?? 0))),
      moves: Array.isArray(record.moves) ? record.moves : [],
      winning_line: Array.isArray(record.winning_line) ? record.winning_line : [],
      ai_level: record.mode === 'ai' && [0, 1, 2].includes(record.ai_level) ? record.ai_level : null,
    };

    const { data, error } = await sb.from('gomoku_matches').insert(row).select('id').maybeSingle();
    if (error) {
      // Unique constraint on (room_code, round_no): already saved by opponent
      if (error.code === '23505') return { saved: true, duplicate: true };
      return { saved: false, error };
    }
    return { saved: true, id: data?.id };
  } catch (error) {
    return { saved: false, error };
  }
}

export async function saveOnlineRoomMatch(room) {
  if (!room || room.status !== 'finished') return { saved: false };
  return saveMatchRecord({
    mode: 'online',
    room_code: room.room_code,
    round_no: room.round_no || 1,
    black_name: room.black_name || '검은 돌',
    white_name: room.white_name || '흰 돌',
    black_player_id: room.black_player_id,
    white_player_id: room.white_player_id,
    winner: room.winner ?? 0,
    reason: room.finish_reason || (room.winner === 0 ? 'draw' : 'five'),
    move_count: room.move_count ?? (room.moves?.length || 0),
    moves: room.moves || [],
    winning_line: room.winning_line || [],
  });
}

export async function fetchMatchHistory({ mode = 'all', limit = 40 } = {}) {
  const sb = await getSupabase();
  let query = sb
    .from('gomoku_matches')
    .select(
      'id,mode,room_code,round_no,black_name,white_name,winner,winner_name,reason,move_count,moves,winning_line,ai_level,played_at'
    )
    .order('played_at', { ascending: false })
    .limit(limit);

  if (mode && mode !== 'all') {
    query = query.eq('mode', mode);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}
