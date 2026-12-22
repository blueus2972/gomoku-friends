-- =====================================================================
-- 01. 안전한 대국 처리 + 게임 종류(game_type) 추가
-- ---------------------------------------------------------------------
-- 이 파일은 "추가만" 해요. 지금 쓰는 화면(예전 버전)도 그대로 동작해요.
-- 그래서 수업 중에 실행해도 괜찮아요.
-- 실행 순서: 01 실행 → 새 화면 배포 → (수업이 끝난 뒤) 02 실행
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) 게임 종류 칸 (지금은 오목만)
-- ---------------------------------------------------------------------
alter table public.gomoku_rooms
  add column if not exists game_type text not null default 'omok';
alter table public.gomoku_invites
  add column if not exists game_type text not null default 'omok';
alter table public.gomoku_matches
  add column if not exists game_type text not null default 'omok';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'gomoku_rooms_game_type_check') then
    alter table public.gomoku_rooms
      add constraint gomoku_rooms_game_type_check check (game_type in ('omok'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gomoku_invites_game_type_check') then
    alter table public.gomoku_invites
      add constraint gomoku_invites_game_type_check check (game_type in ('omok'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gomoku_matches_game_type_check') then
    alter table public.gomoku_matches
      add constraint gomoku_matches_game_type_check check (game_type in ('omok'));
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2) 기기별 비밀 열쇠: 이름이나 아이디를 흉내 내도 남의 대국을 바꿀 수 없게
-- ---------------------------------------------------------------------
create table if not exists public.gomoku_players (
  player_id text primary key check (char_length(player_id) between 8 and 64),
  secret_hash text not null,
  created_at timestamptz not null default now()
);
alter table public.gomoku_players enable row level security;
revoke all on public.gomoku_players from anon, authenticated;

-- 처음 쓰는 아이디는 열쇠를 등록하고, 이미 등록된 아이디는 열쇠가 맞는지 확인해요.
create or replace function public.gomoku_verify_player(p_player_id text, p_secret text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_hash text;
  v_stored text;
begin
  if p_player_id is null or char_length(p_player_id) not between 8 and 64 then
    return false;
  end if;
  if p_secret is null or char_length(p_secret) < 24 then
    return false;
  end if;
  v_hash := encode(extensions.digest(p_secret, 'sha256'), 'hex');
  select secret_hash into v_stored from public.gomoku_players where player_id = p_player_id;
  if not found then
    insert into public.gomoku_players (player_id, secret_hash)
    values (p_player_id, v_hash)
    on conflict (player_id) do nothing;
    select secret_hash into v_stored from public.gomoku_players where player_id = p_player_id;
  end if;
  return v_stored = v_hash;
end;
$function$;
revoke all on function public.gomoku_verify_player(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3) 대국 기록 저장은 서버가 해요 (학생 화면이 가짜 기록을 넣지 못하게)
-- ---------------------------------------------------------------------
create or replace function public.gomoku_record_room_match(p_room public.gomoku_rooms)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_black text := coalesce(nullif(p_room.black_name, ''), '검은 돌');
  v_white text := coalesce(nullif(p_room.white_name, ''), '흰 돌');
  v_winner smallint := coalesce(p_room.winner, 0);
begin
  insert into public.gomoku_matches (
    mode, game_type, room_code, round_no,
    black_name, white_name, black_player_id, white_player_id,
    winner, winner_name, reason, move_count, moves, winning_line
  )
  values (
    'online', p_room.game_type, p_room.room_code, p_room.round_no,
    left(v_black, 24), left(v_white, 24), p_room.black_player_id, p_room.white_player_id,
    v_winner,
    left(case v_winner when 1 then v_black when 2 then v_white else '무승부' end, 24),
    coalesce(p_room.finish_reason, case when v_winner = 0 then 'draw' else 'five' end),
    p_room.move_count, p_room.moves, p_room.winning_line
  )
  on conflict (room_code, round_no) where room_code is not null do nothing;
end;
$function$;
revoke all on function public.gomoku_record_room_match(public.gomoku_rooms) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4) 대국 중 모든 동작은 이 함수 하나로 (착수, 기권, 나가기, 무르기 요청/응답)
--    - 그 대국의 선수인지(비밀 열쇠로) 확인
--    - 자기 차례인지, 판이 최신인지 확인
--    - 나간 사람 이름은 서버가 자리 정보로 적음 ("선생님" 흉내 불가)
-- ---------------------------------------------------------------------
create or replace function public.game_room_action(
  p_room_code text,
  p_player_id text,
  p_secret text,
  p_action text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_enabled boolean;
  v_room public.gomoku_rooms%rowtype;
  v_color smallint;
  v_other smallint;
  v_name text;
  v_moves jsonb;
  v_new jsonb;
  v_cell int;
  v_status text;
  v_winner smallint;
  v_reason text;
  v_line jsonb;
  v_last jsonb;
  v_turn smallint;
begin
  if not public.gomoku_verify_player(p_player_id, p_secret) then
    return jsonb_build_object('ok', false, 'error', '이 기기의 선수 확인에 실패했어요. 페이지를 새로고침해 주세요.');
  end if;

  select online_enabled into v_enabled from public.gomoku_settings where id = 1;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('ok', false, 'error', '선생님이 온라인 대국장을 닫아두었어요.');
  end if;

  select * into v_room
  from public.gomoku_rooms
  where room_code = upper(regexp_replace(coalesce(p_room_code, ''), '[^A-Za-z0-9]', '', 'g'))
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', '대국방을 찾을 수 없어요.');
  end if;

  if v_room.black_player_id = p_player_id then
    v_color := 1; v_name := v_room.black_name;
  elsif v_room.white_player_id = p_player_id then
    v_color := 2; v_name := v_room.white_name;
  else
    return jsonb_build_object('ok', false, 'error', '이 대국의 선수만 할 수 있어요.');
  end if;
  v_other := 3 - v_color;
  v_name := coalesce(nullif(v_name, ''), '상대방');
  -- '선생님'은 교사 기능으로 닫을 때만 쓰는 표시라, 같은 이름의 선수와 구분해요
  if v_name = '선생님' then
    v_name := '선생님(선수)';
  end if;

  -- 화면이 본 판이 최신이 아니면 거절하고 최신 판을 돌려줘요
  if p_payload ? 'round_no' and (p_payload->>'round_no')::int <> v_room.round_no then
    return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
  end if;

  if p_action = 'move' then
    if v_room.status <> 'playing' or v_room.turn <> v_color
       or (p_payload->>'expected_move_count')::int is distinct from v_room.move_count then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;

    v_moves := coalesce(v_room.moves, '[]'::jsonb);
    v_new := p_payload->'move';
    if v_new is null or jsonb_typeof(v_new) <> 'object' then
      return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
    end if;
    v_new := jsonb_set(v_new, '{c}', to_jsonb(v_color));

    if v_room.game_type = 'omok' then
      if jsonb_typeof(v_new->'i') <> 'number' then
        return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
      end if;
      v_cell := (v_new->>'i')::int;
      if v_cell < 0 or v_cell > 224
         or exists (select 1 from jsonb_array_elements(v_moves) m where (m->>'i')::int = v_cell) then
        return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
      end if;
      v_new := jsonb_build_object('i', v_cell, 'c', v_color);
    end if;

    v_moves := v_moves || jsonb_build_array(v_new);
    v_status := case when p_payload->>'result' in ('win', 'draw') then 'finished' else 'playing' end;
    v_winner := case p_payload->>'result' when 'win' then v_color when 'draw' then 0 else null end;
    v_reason := case p_payload->>'result' when 'win' then 'five' when 'draw' then 'draw' else null end;
    v_line := case when p_payload->>'result' = 'win' and jsonb_typeof(p_payload->'winning_line') = 'array'
                   then p_payload->'winning_line' else '[]'::jsonb end;

    update public.gomoku_rooms
    set moves = v_moves,
        move_count = jsonb_array_length(v_moves),
        turn = case when v_status = 'finished' then v_color else v_other end,
        status = v_status,
        winner = v_winner,
        finish_reason = v_reason,
        winning_line = v_line,
        undo_request_by = null,
        black_wins = black_wins + case when v_winner = 1 then 1 else 0 end,
        white_wins = white_wins + case when v_winner = 2 then 1 else 0 end,
        updated_at = now()
    where id = v_room.id
    returning * into v_room;

    if v_status = 'finished' then
      perform public.gomoku_record_room_match(v_room);
    end if;

  elsif p_action = 'resign' or (p_action = 'exit' and v_room.status = 'playing') then
    if v_room.status <> 'playing' then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;
    update public.gomoku_rooms
    set status = case when p_action = 'exit' then 'abandoned' else 'finished' end,
        winner = v_other,
        finish_reason = 'resign',
        winning_line = '[]'::jsonb,
        undo_request_by = null,
        closed_by_name = case when p_action = 'exit' then v_name else closed_by_name end,
        black_wins = black_wins + case when v_other = 1 then 1 else 0 end,
        white_wins = white_wins + case when v_other = 2 then 1 else 0 end,
        updated_at = now()
    where id = v_room.id
    returning * into v_room;
    perform public.gomoku_record_room_match(v_room);

  elsif p_action = 'exit' then
    if v_room.status <> 'finished' then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;
    update public.gomoku_rooms
    set status = 'abandoned',
        closed_by_name = v_name,
        updated_at = now()
    where id = v_room.id
    returning * into v_room;

  elsif p_action = 'undo_request' then
    if v_room.status <> 'playing' or v_room.move_count = 0 then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;
    update public.gomoku_rooms
    set undo_request_by = p_player_id, updated_at = now()
    where id = v_room.id
    returning * into v_room;

  elsif p_action = 'undo_respond' then
    if v_room.status <> 'playing' or v_room.undo_request_by is null or v_room.undo_request_by = p_player_id then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;
    if coalesce((p_payload->>'accept')::boolean, false) and v_room.move_count > 0 then
      v_last := v_room.moves -> (jsonb_array_length(v_room.moves) - 1);
      v_turn := case when (v_last->>'c') in ('1', '2') then (v_last->>'c')::smallint
                     else case when (v_room.move_count - 1) % 2 = 0 then 1 else 2 end end;
      update public.gomoku_rooms
      set moves = moves - (jsonb_array_length(moves) - 1),
          move_count = move_count - 1,
          turn = v_turn,
          undo_request_by = null,
          updated_at = now()
      where id = v_room.id
      returning * into v_room;
    else
      update public.gomoku_rooms
      set undo_request_by = null, updated_at = now()
      where id = v_room.id
      returning * into v_room;
    end if;

  else
    return jsonb_build_object('ok', false, 'error', '알 수 없는 동작이에요.');
  end if;

  return jsonb_build_object('ok', true, 'applied', true, 'room', to_jsonb(v_room));
end;
$function$;
grant execute on function public.game_room_action(text, text, text, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5) 대국 신청 보내기 / 취소 / 거절 / 수락 (모두 비밀 열쇠 확인)
-- ---------------------------------------------------------------------
create or replace function public.game_send_invite(
  p_from_id text, p_secret text, p_from_name text,
  p_to_id text, p_to_name text, p_game_type text default 'omok'
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_enabled boolean;
  v_from text := left(nullif(trim(coalesce(p_from_name, '')), ''), 24);
  v_to text := left(nullif(trim(coalesce(p_to_name, '')), ''), 24);
  v_invite public.gomoku_invites%rowtype;
begin
  if not public.gomoku_verify_player(p_from_id, p_secret) then
    return jsonb_build_object('ok', false, 'error', '이 기기의 선수 확인에 실패했어요. 페이지를 새로고침해 주세요.');
  end if;
  select online_enabled into v_enabled from public.gomoku_settings where id = 1;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('ok', false, 'error', '지금은 선생님이 온라인 대국장을 닫아두었어요.');
  end if;
  if v_from is null then
    return jsonb_build_object('ok', false, 'error', '먼저 내 이름을 입력하고 저장해 주세요.');
  end if;
  if v_to is null then
    return jsonb_build_object('ok', false, 'error', '상대방이 아직 이름을 입력하지 않았어요.');
  end if;
  if p_to_id is null or p_to_id = p_from_id or char_length(p_to_id) not between 8 and 64 then
    return jsonb_build_object('ok', false, 'error', '대국을 신청할 수 없는 상대예요.');
  end if;
  if coalesce(p_game_type, 'omok') not in ('omok') then
    return jsonb_build_object('ok', false, 'error', '아직 준비되지 않은 게임이에요.');
  end if;

  update public.gomoku_invites
  set status = 'cancelled', updated_at = now()
  where from_player_id = p_from_id and status = 'pending';

  insert into public.gomoku_invites (from_player_id, from_name, to_player_id, to_name, status, game_type)
  values (p_from_id, v_from, p_to_id, v_to, 'pending', coalesce(p_game_type, 'omok'))
  returning * into v_invite;

  return jsonb_build_object('ok', true, 'invite', to_jsonb(v_invite));
end;
$function$;
grant execute on function public.game_send_invite(text, text, text, text, text, text) to anon, authenticated;

create or replace function public.game_respond_invite(
  p_invite_id bigint, p_player_id text, p_secret text, p_response text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_invite public.gomoku_invites%rowtype;
begin
  if not public.gomoku_verify_player(p_player_id, p_secret) then
    return jsonb_build_object('ok', false, 'error', '이 기기의 선수 확인에 실패했어요. 페이지를 새로고침해 주세요.');
  end if;
  if p_response = 'cancel' then
    update public.gomoku_invites
    set status = 'cancelled', updated_at = now()
    where id = p_invite_id and status = 'pending' and from_player_id = p_player_id
    returning * into v_invite;
  elsif p_response = 'decline' then
    update public.gomoku_invites
    set status = 'declined', updated_at = now()
    where id = p_invite_id and status = 'pending' and to_player_id = p_player_id
    returning * into v_invite;
  else
    return jsonb_build_object('ok', false, 'error', '알 수 없는 응답이에요.');
  end if;
  if v_invite.id is null then
    return jsonb_build_object('ok', true, 'invite', null);
  end if;
  return jsonb_build_object('ok', true, 'invite', to_jsonb(v_invite));
end;
$function$;
grant execute on function public.game_respond_invite(bigint, text, text, text) to anon, authenticated;

-- 수락: 기존 gomoku_accept_invite에 비밀 열쇠 확인을 더하고, 게임 종류를 대국방에 옮겨요.
create or replace function public.game_accept_invite(
  p_invite_id bigint, p_accepter_id text, p_secret text, p_accepter_name text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_result jsonb;
  v_game text;
begin
  if not public.gomoku_verify_player(p_accepter_id, p_secret) then
    return jsonb_build_object('ok', false, 'error', '이 기기의 선수 확인에 실패했어요. 페이지를 새로고침해 주세요.');
  end if;

  select game_type into v_game from public.gomoku_invites where id = p_invite_id;
  v_result := public.gomoku_accept_invite(p_invite_id, p_accepter_id, p_accepter_name);

  if coalesce((v_result->>'ok')::boolean, false) and coalesce(v_game, 'omok') <> 'omok' then
    update public.gomoku_rooms
    set game_type = v_game
    where room_code = v_result->'room'->>'room_code';
    v_result := jsonb_set(v_result, '{room,game_type}', to_jsonb(v_game));
  end if;
  return v_result;
end;
$function$;
grant execute on function public.game_accept_invite(bigint, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6) 교사 종료는 "선생님이 종료"로 정확히 표시
-- ---------------------------------------------------------------------
create or replace function public.gomoku_teacher_close_room(p_token text, p_room_code text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_code text;
  v_room public.gomoku_rooms%rowtype;
begin
  if not public.gomoku_teacher_check_session(p_token) then
    return jsonb_build_object('ok', false, 'error', '교사 인증이 만료되었어요. 다시 로그인해 주세요.');
  end if;

  v_code := upper(regexp_replace(coalesce(p_room_code, ''), '[^A-Za-z0-9]', '', 'g'));
  update public.gomoku_rooms
  set status = 'abandoned',
      closed_by_name = '선생님',
      updated_at = now()
  where room_code = v_code
    and status in ('waiting', 'playing')
  returning * into v_room;

  return jsonb_build_object('ok', true, 'closed', found);
end;
$function$;

create or replace function public.gomoku_teacher_close_all_rooms(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_count integer;
begin
  if not public.gomoku_teacher_check_session(p_token) then
    return jsonb_build_object('ok', false, 'error', '교사 인증이 만료되었어요. 다시 로그인해 주세요.');
  end if;

  update public.gomoku_rooms
  set status = 'abandoned',
      closed_by_name = '선생님',
      updated_at = now()
  where status in ('waiting', 'playing');

  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'closed_count', v_count);
end;
$function$;
