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

function randomSecret() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// The device secret proves to the server that this device owns its player id.
// It never leaves this device except inside server function calls.
let cachedSecret = null;

function readStoredProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    if (raw && typeof raw.id === 'string' && raw.id.length >= 8) return raw;
  } catch {}
  return null;
}

function writeStoredProfile(stored) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(stored));
  } catch {}
}

export function getPlayerProfile() {
  let stored = readStoredProfile();
  if (!stored) {
    stored = { id: randomId(), name: '', secret: cachedSecret || randomSecret() };
    writeStoredProfile(stored);
  } else if (typeof stored.secret !== 'string' || stored.secret.length < 24) {
    stored = { ...stored, secret: cachedSecret || randomSecret() };
    writeStoredProfile(stored);
  }
  cachedSecret = stored.secret;
  return { id: stored.id, name: sanitizeNickname(stored.name || '') };
}

function getPlayerSecret() {
  if (!cachedSecret) getPlayerProfile();
  return cachedSecret;
}

export function savePlayerNickname(name) {
  const profile = getPlayerProfile();
  const clean = sanitizeNickname(name);
  writeStoredProfile({ id: profile.id, name: clean, secret: getPlayerSecret() });
  return { id: profile.id, name: clean };
}

async function callRoomAction(room, action, payload = {}) {
  const profile = getPlayerProfile();
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('game_room_action', {
    p_room_code: room.room_code,
    p_player_id: profile.id,
    p_secret: getPlayerSecret(),
    p_action: action,
    p_payload: { round_no: room.round_no, ...payload },
  });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || '대국 처리에 실패했어요.');
  if (data.applied && data.room) await broadcastRoom(data.room);
  return { applied: Boolean(data.applied), room: data.room || room };
}

// Yut: the server throws the sticks; the client only asks for a throw
export function yutThrowRoom(room) {
  return callRoomAction(room, 'throw', { expected_move_count: room.move_count });
}

// Yut: move = { k: 'm', r, p, cap } or { k: 'x', r } (result that no piece can use)
export function yutMoveRoom(room, move, result = null) {
  return callRoomAction(room, 'move', { expected_move_count: room.move_count, move, result });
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

  // A closed lobby channel (dropped connection) is rebuilt instead of reused
  if (lobbyChannel && lobbyChannel.state === 'closed') lobbyChannel = null;
  if (lobbyChannel) {
    if (lobbyChannel.state === 'joined') callbacks.onStatus?.('SUBSCRIBED');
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
    if (lobbyChannel !== channel) return;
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
  await closeChannel(ch);
}

// supabase-js 2.50's client.removeChannel(ch) drops EVERY channel and disconnects the socket
// (it compares the _joinRef method instead of its value). Leaving a match used to kill the lobby
// connection this way until the page was refreshed. channel.unsubscribe() removes only that channel.
async function closeChannel(ch) {
  if (!ch) return;
  try {
    await ch.unsubscribe();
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

export async function sendMatchInvite({ fromId, fromName, toId, toName, gameType = 'omok' }) {
  const cleanFrom = sanitizeNickname(fromName);
  const cleanTo = sanitizeNickname(toName);
  if (!cleanFrom) throw new Error('먼저 내 이름을 입력하고 저장해 주세요.');
  if (!cleanTo) throw new Error('상대방이 아직 이름을 입력하지 않았어요.');
  if (fromId === toId) throw new Error('자기 자신에게는 신청할 수 없어요.');

  const sb = await getSupabase();
  const { data, error } = await sb.rpc('game_send_invite', {
    p_from_id: fromId,
    p_secret: getPlayerSecret(),
    p_from_name: cleanFrom,
    p_to_id: toId,
    p_to_name: cleanTo,
    p_game_type: gameType,
  });
  if (error) throw error;
  if (!data?.ok || !data.invite) throw new Error(data?.error || '대국 신청에 실패했어요.');

  await broadcastInvite({ type: 'created', invite: data.invite });
  return data.invite;
}

async function respondInvite(inviteId, response) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('game_respond_invite', {
    p_invite_id: inviteId,
    p_player_id: getPlayerProfile().id,
    p_secret: getPlayerSecret(),
    p_response: response,
  });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || '대국 신청을 처리하지 못했어요.');
  if (data.invite) await broadcastInvite({ type: 'updated', invite: data.invite });
  return data.invite || null;
}

export async function cancelMatchInvite(inviteId) {
  return respondInvite(inviteId, 'cancel');
}

export async function declineMatchInvite(inviteId) {
  return respondInvite(inviteId, 'decline');
}

export async function acceptMatchInvite({ inviteId, accepterId, accepterName }) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc('game_accept_invite', {
    p_invite_id: inviteId,
    p_accepter_id: accepterId,
    p_secret: getPlayerSecret(),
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
      'id,room_code,title,game_type,status,black_player_id,black_name,white_player_id,white_name,move_count,round_no,updated_at'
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
  await closeChannel(ch);
}

// All in-match changes go through the server function game_room_action, which checks that
// this device really is a player of the room, that it is its turn, and that the board is current.
// result/reason let games other than omok (chess) report checkmate, stalemate and other draws
export async function submitOnlineMove({ room, color, nextMoves, winning, isDraw, result, reason }) {
  const isWin = Boolean(winning && winning.length > 0);
  const move = nextMoves[nextMoves.length - 1];
  const res = await callRoomAction(room, 'move', {
    expected_move_count: room.move_count,
    move: { ...move, c: color },
    result: result !== undefined ? result : isWin ? 'win' : isDraw ? 'draw' : null,
    reason: reason || null,
    winning_line: isWin ? winning : [],
  });
  if (!res.applied) {
    const latest = await fetchRoomByCode(room.room_code);
    return { applied: false, room: latest || res.room };
  }
  return res;
}

export async function resignOnlineRoom({ room, playerId }) {
  const { color } = getPlayerRole(room, playerId);
  if (color !== 1 && color !== 2) return null;
  if (room.status !== 'playing') return room;
  const res = await callRoomAction(room, 'resign');
  return res.room;
}

// When either player clicks "나가기" after a finished match (or resigns & exits),
// close the room so BOTH players immediately return to the lobby in waiting state!
export async function exitOnlineRoom({ room, playerId }) {
  if (!room) return null;
  const { color } = getPlayerRole(room, playerId);
  if (color !== 1 && color !== 2) return room; // Spectators exit only themselves
  if (room.status !== 'playing' && room.status !== 'finished') return room;
  const res = await callRoomAction(room, 'exit');
  return res.room;
}

export async function requestOnlineUndo({ room, playerId }) {
  const { color } = getPlayerRole(room, playerId);
  if ((color !== 1 && color !== 2) || room.status !== 'playing' || !room.move_count) return room;
  const res = await callRoomAction(room, 'undo_request');
  return res.room;
}

export async function respondOnlineUndo({ room, playerId, accept }) {
  const { color } = getPlayerRole(room, playerId);
  if ((color !== 1 && color !== 2) || room.status !== 'playing') return room;
  const res = await callRoomAction(room, 'undo_respond', { accept: Boolean(accept) });
  return res.room;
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
      game_type: ['omok', 'chess', 'janggi', 'yut'].includes(record.game_type) ? record.game_type : 'omok',
      room_code: record.room_code ? normalizeRoomCode(record.room_code) : null,
      round_no: Number.isInteger(record.round_no) && record.round_no >= 1 ? record.round_no : 1,
      black_name: blackName,
      white_name: whiteName,
      black_player_id: record.black_player_id || null,
      white_player_id: record.white_player_id || null,
      winner,
      winner_name: sanitizeNickname(record.winner_name || winnerName) || winnerName,
      reason: ['five', 'draw', 'resign', 'checkmate', 'stalemate', 'score', 'goal'].includes(record.reason)
        ? record.reason
        : winner === 0
        ? 'draw'
        : 'five',
      move_count: Math.max(0, Math.min(1000, Number(record.move_count ?? record.moves?.length ?? 0))),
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

// Online match records are now written by the server (game_room_action) when a game ends,
// so a student device can no longer insert fake online results.
export async function saveOnlineRoomMatch() {
  return { saved: true, byServer: true };
}

export async function fetchMatchHistory({ mode = 'all', limit = 40 } = {}) {
  const sb = await getSupabase();
  let query = sb
    .from('gomoku_matches')
    .select(
      'id,mode,game_type,room_code,round_no,black_name,white_name,winner,winner_name,reason,move_count,moves,winning_line,ai_level,played_at'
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
