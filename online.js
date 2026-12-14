import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SDK_URL } from './config.js';
import {
  normalizeRoomCode,
  sanitizeNickname,
  sanitizeRoomTitle,
  getPlayerRole,
} from './online-helpers.js';

const PROFILE_KEY = 'gomoku-friends-profile-v1';
const TEACHER_TOKEN_KEY = 'gomoku-friends-teacher-token-v1';

let supabasePromise = null;
let cachedClient = null;
let lobbyChannel = null;
let lobbyCallbacks = {};
let lastPresencePayload = null;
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

export function getTeacherToken() {
  try {
    return sessionStorage.getItem(TEACHER_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function setTeacherToken(token) {
  try {
    if (token) sessionStorage.setItem(TEACHER_TOKEN_KEY, token);
    else sessionStorage.removeItem(TEACHER_TOKEN_KEY);
  } catch {}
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

// ===== Settings & Teacher Controls =====
export async function fetchOnlineSettings() {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from('gomoku_settings')
    .select('online_enabled,allow_student_rooms,arena_title,pin_changed,updated_at')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw error;
  return (
    data || {
      online_enabled: false,
      allow_student_rooms: false,
      arena_title: '우리 반 오목 대국장',
      pin_changed: true,
      updated_at: null,
    }
  );
}

export async function checkTeacherSession() {
  const token = getTeacherToken();
  if (!token) return false;
  try {
    const sb = await getSupabase();
    const { data, error } = await sb.rpc('gomoku_teacher_check_session', { p_token: token });
    if (error || !data) {
      setTeacherToken('');
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function teacherLogin(pin) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_login', { p_pin: String(pin || '').trim() });
  if (error) throw error;
  if (data?.ok && data?.token) {
    setTeacherToken(data.token);
  }
  return data || { ok: false, error: '로그인에 실패했어요.' };
}

export async function teacherLogout() {
  const token = getTeacherToken();
  setTeacherToken('');
  if (!token) return;
  try {
    const sb = await getSupabase();
    await sb.rpc('gomoku_teacher_logout', { p_token: token });
  } catch {}
}

export async function teacherUpdateSettings({ online_enabled, allow_student_rooms = false, arena_title = null }) {
  const token = getTeacherToken();
  if (!token) return { ok: false, error: '교사 로그인이 필요해요.' };
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_update_settings', {
    p_token: token,
    p_online_enabled: online_enabled,
    p_allow_student_rooms: allow_student_rooms,
    p_arena_title: arena_title ? sanitizeRoomTitle(arena_title) : null,
  });
  if (error) throw error;
  if (!data?.ok && data?.error?.includes('만료')) setTeacherToken('');
  return data || { ok: false, error: '설정을 변경하지 못했어요.' };
}

export async function teacherChangePin({ currentPin, newPin }) {
  const token = getTeacherToken();
  if (!token) return { ok: false, error: '교사 로그인이 필요해요.' };
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_change_pin', {
    p_token: token,
    p_current_pin: String(currentPin || '').trim(),
    p_new_pin: String(newPin || '').trim(),
  });
  if (error) throw error;
  if (!data?.ok && data?.error?.includes('만료')) setTeacherToken('');
  return data || { ok: false, error: '비밀번호를 변경하지 못했어요.' };
}

export async function teacherCloseRoom(roomCode) {
  const token = getTeacherToken();
  if (!token) return { ok: false, error: '교사 로그인이 필요해요.' };
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_close_room', {
    p_token: token,
    p_room_code: normalizeRoomCode(roomCode),
  });
  if (error) throw error;
  if (!data?.ok && data?.error?.includes('만료')) setTeacherToken('');
  return data || { ok: false };
}

export async function teacherCloseAllRooms() {
  const token = getTeacherToken();
  if (!token) return { ok: false, error: '교사 로그인이 필요해요.' };
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_close_all_rooms', { p_token: token });
  if (error) throw error;
  if (!data?.ok && data?.error?.includes('만료')) setTeacherToken('');
  return data || { ok: false };
}

export async function teacherDeleteMatch(matchId) {
  const token = getTeacherToken();
  if (!token) return { ok: false, error: '교사 로그인이 필요해요.' };
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_teacher_delete_match', {
    p_token: token,
    p_match_id: Number(matchId),
  });
  if (error) throw error;
  if (!data?.ok && (data?.error?.includes('만료') || data?.error?.includes('인증'))) setTeacherToken('');
  return data || { ok: false, error: '기록을 삭제하지 못했어요.' };
}

// ===== Presence & Arena Lobby =====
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
  return [...byId.values()].sort((a, b) => {
    // Waiting players first, then playing, then unnamed
    const rank = (x) => (!x.name ? 2 : x.state === 'playing' ? 1 : 0);
    return rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '', 'ko');
  });
}

export function isLobbyConnected() {
  return Boolean(lobbyChannel);
}

export async function ensureLobbySubscription(
  {
    playerId,
    playerName,
    role = 'student',
    state = 'lobby',
    hidden = false,
    opponentName = null,
    roomCode = null,
  },
  callbacks = {}
) {
  lobbyCallbacks = callbacks;
  lastPresencePayload = {
    player_id: playerId,
    name: sanitizeNickname(playerName),
    role,
    state,
    hidden: Boolean(hidden),
    opponent_name: opponentName,
    room_code: roomCode,
    ts: Date.now(),
  };

  if (lobbyChannel) {
    try {
      await lobbyChannel.track(lastPresencePayload);
      lobbyCallbacks.onPresence?.(collapsePresence(lobbyChannel.presenceState()));
    } catch {}
    return lobbyChannel;
  }

  const sb = await getSupabase();
  const channel = sb.channel('gomoku:lobby', {
    config: {
      presence: { key: playerId },
      broadcast: { self: false },
    },
  });

  channel.on('presence', { event: 'sync' }, () => {
    lobbyCallbacks.onPresence?.(collapsePresence(channel.presenceState()));
  });

  channel.on('broadcast', { event: 'invite_sync' }, ({ payload }) => {
    if (payload) lobbyCallbacks.onInviteEvent?.(payload);
  });

  channel.on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'gomoku_invites' },
    (payload) => {
      if (payload?.new) {
        lobbyCallbacks.onInviteEvent?.({ type: 'db', invite: payload.new });
      }
    }
  );

  channel.on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'gomoku_rooms' },
    () => {
      lobbyCallbacks.onRoomsChange?.();
    }
  );

  channel.on(
    'postgres_changes',
    { event: 'UPDATE', schema: 'public', table: 'gomoku_settings' },
    (payload) => {
      if (payload?.new) lobbyCallbacks.onSettingsChange?.(payload.new);
    }
  );

  lobbyChannel = channel;
  channel.subscribe(async (status) => {
    lobbyCallbacks.onStatus?.(status);
    if (status === 'SUBSCRIBED') {
      try {
        await channel.track({ ...lastPresencePayload, ts: Date.now() });
      } catch {}
    }
  });

  return channel;
}

export async function updateLobbyPresence({
  playerId,
  playerName,
  role = 'student',
  state = 'lobby',
  hidden = false,
  opponentName = null,
  roomCode = null,
}) {
  lastPresencePayload = {
    player_id: playerId,
    name: sanitizeNickname(playerName),
    role,
    state,
    hidden: Boolean(hidden),
    opponent_name: opponentName,
    room_code: roomCode,
    ts: Date.now(),
  };
  if (!lobbyChannel) return;
  try {
    await lobbyChannel.track(lastPresencePayload);
  } catch {}
}

export async function unsubscribeLobby() {
  lobbyCallbacks = {};
  if (!lobbyChannel) return;
  const ch = lobbyChannel;
  lobbyChannel = null;
  try {
    const sb = await getSupabase();
    await sb.removeChannel(ch);
  } catch {}
}

async function broadcastInvite(payload) {
  if (!lobbyChannel) return;
  try {
    await lobbyChannel.send({
      type: 'broadcast',
      event: 'invite_sync',
      payload,
    });
  } catch {}
}

// ===== 1:1 Match Invites =====
export async function fetchPendingInvites(playerId) {
  const sb = await getSupabase();
  const since = new Date(Date.now() - 3 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('gomoku_invites')
    .select('*')
    .eq('status', 'pending')
    .gte('created_at', since)
    .or(`from_player_id.eq.${playerId},to_player_id.eq.${playerId}`)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return data || [];
}

export async function sendMatchInvite({ fromId, fromName, toId, toName }) {
  const cleanFrom = sanitizeNickname(fromName);
  const cleanTo = sanitizeNickname(toName);
  if (!cleanFrom) throw new Error('먼저 내 이름을 입력하고 저장해 주세요.');
  if (!cleanTo) throw new Error('상대방이 아직 이름을 입력하지 않았어요.');
  if (fromId === toId) throw new Error('자기 자신에게는 신청할 수 없어요.');

  const sb = await getSupabase();

  // Cancel any existing pending outgoing invite from this player
  await sb
    .from('gomoku_invites')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('from_player_id', fromId)
    .eq('status', 'pending');

  const { data, error } = await sb
    .from('gomoku_invites')
    .insert({
      from_player_id: fromId,
      from_name: cleanFrom,
      to_player_id: toId,
      to_name: cleanTo,
      status: 'pending',
    })
    .select()
    .single();

  if (error) {
    if (error.code === '42501') {
      throw new Error('지금은 선생님이 온라인 대국장을 닫아두었어요.');
    }
    throw error;
  }

  await broadcastInvite({ type: 'created', invite: data });
  return data;
}

export async function cancelMatchInvite(inviteId) {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from('gomoku_invites')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', inviteId)
    .eq('status', 'pending')
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) await broadcastInvite({ type: 'updated', invite: data });
  return data;
}

export async function declineMatchInvite(inviteId) {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from('gomoku_invites')
    .update({ status: 'declined', updated_at: new Date().toISOString() })
    .eq('id', inviteId)
    .eq('status', 'pending')
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data) await broadcastInvite({ type: 'updated', invite: data });
  return data;
}

export async function acceptMatchInvite({ inviteId, accepterId, accepterName }) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('gomoku_accept_invite', {
    p_invite_id: inviteId,
    p_accepter_id: accepterId,
    p_accepter_name: sanitizeNickname(accepterName) || '오목친구',
  });
  if (error) throw error;
  if (data?.ok && data?.room && data?.invite) {
    await broadcastInvite({ type: 'accepted', invite: data.invite, room: data.room });
  }
  return data || { ok: false, error: '대국 수락에 실패했어요.' };
}

// ===== Active Rooms & Live Gameplay =====
export async function listActiveRooms() {
  const sb = await getSupabase();
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('gomoku_rooms')
    .select(
      'id,room_code,title,status,black_player_id,black_name,white_player_id,white_name,move_count,round_no,updated_at'
    )
    .eq('status', 'playing')
    .gte('updated_at', since)
    .order('updated_at', { ascending: false })
    .limit(30);
  if (error) throw error;
  return data || [];
}

export async function fetchRoomByCode(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (code.length < 4) return null;
  const sb = await getSupabase();
  const { data, error } = await sb.from('gomoku_rooms').select('*').eq('room_code', code).maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function fetchMyActiveRoom(playerId) {
  const sb = await getSupabase();
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('gomoku_rooms')
    .select('*')
    .in('status', ['playing', 'finished'])
    .gte('updated_at', since)
    .or(`black_player_id.eq.${playerId},white_player_id.eq.${playerId}`)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function subscribeRoom(
  roomCode,
  { playerId, playerName, onRoomUpdate, onPresence, onSettingsChange, onStatus }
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

  channel.on(
    'postgres_changes',
    { event: 'UPDATE', schema: 'public', table: 'gomoku_settings' },
    (payload) => {
      if (payload?.new) onSettingsChange?.(payload.new);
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

export async function submitOnlineMove({ room, color, nextMoves, nextTurn, winning, isDraw }) {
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
  if (isOver) await saveOnlineRoomMatch(data);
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

// When either player clicks "나가기" after a finished match (or resigns & exits),
// close the room so BOTH players immediately return to the lobby in waiting state!
export async function exitOnlineRoom({ room, playerId, playerName }) {
  if (!room) return null;
  const { color } = getPlayerRole(room, playerId);
  if (color !== 1 && color !== 2) return room; // Spectators exit only themselves

  const sb = await getSupabase();
  const cleanName = sanitizeNickname(playerName) || (color === 1 ? room.black_name : room.white_name) || '상대방';

  // If still playing, record resign first
  if (room.status === 'playing') {
    const winner = 3 - color;
    const patch = {
      status: 'abandoned',
      winner,
      finish_reason: 'resign',
      winning_line: [],
      undo_request_by: null,
      closed_by_name: cleanName,
      black_wins: (room.black_wins || 0) + (winner === 1 ? 1 : 0),
      white_wins: (room.white_wins || 0) + (winner === 2 ? 1 : 0),
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await sb
      .from('gomoku_rooms')
      .update(patch)
      .eq('id', room.id)
      .eq('status', 'playing')
      .select()
      .maybeSingle();
    if (!error && data) {
      await saveOnlineRoomMatch({ ...data, status: 'finished' });
      await broadcastRoom(data);
      return data;
    }
    return room;
  }

  // If already finished, mark abandoned so the other player also exits to lobby immediately
  if (room.status === 'finished') {
    await saveOnlineRoomMatch(room);
    const { data, error } = await sb
      .from('gomoku_rooms')
      .update({
        status: 'abandoned',
        closed_by_name: cleanName,
        updated_at: new Date().toISOString(),
      })
      .eq('id', room.id)
      .eq('status', 'finished')
      .select()
      .maybeSingle();
    if (!error && data) {
      await broadcastRoom(data);
      return data;
    }
  }
  return room;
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

// ===== Match Records (Supabase) =====
export async function saveMatchRecord(record) {
  try {
    const sb = await getSupabase();
    const blackName = sanitizeNickname(record.black_name) || '검은 돌';
    const whiteName = sanitizeNickname(record.white_name) || '흰 돌';
    const winner = record.winner === 1 || record.winner === 2 ? record.winner : 0;
    const winnerName = winner === 1 ? blackName : winner === 2 ? whiteName : '무승부';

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
      if (error.code === '23505') return { saved: true, duplicate: true };
      return { saved: false, error };
    }
    return { saved: true, id: data?.id };
  } catch (error) {
    return { saved: false, error };
  }
}

export async function saveOnlineRoomMatch(room) {
  if (!room || (room.status !== 'finished' && room.winner == null)) return { saved: false };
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
