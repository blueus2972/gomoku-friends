-- =====================================================================
-- 05. 윷놀이 추가
-- ---------------------------------------------------------------------
-- 게임 종류에 '윷놀이'를 허용해요. 윷은 서버가 던져요(학생 화면에서 결과를 바꿀 수 없어요).
-- 서버는 차례마다 던질 수 있는 횟수(윷·모·잡기 = 한 번 더)와 아직 안 쓴 결과를 확인해요.
-- 오목·체스·장기는 그대로 동작해요. 수업 중에 실행해도 괜찮아요.
-- 실행 순서: 05 실행 → 새 화면 배포
-- =====================================================================

-- 0) 예전 제약 조건(이름이 자동으로 붙은 것 포함)을 찾아서 지워요
do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in ('public.gomoku_rooms'::regclass, 'public.gomoku_matches'::regclass, 'public.gomoku_invites'::regclass)
      and (pg_get_constraintdef(c.oid) ~ '\m(move_count|finish_reason|reason|game_type)\M')
      and pg_get_constraintdef(c.oid) !~ 'char_length'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

-- 1) 게임 종류: 오목 + 체스 + 장기 + 윷놀이
alter table public.gomoku_rooms drop constraint if exists gomoku_rooms_game_type_check;
alter table public.gomoku_rooms add constraint gomoku_rooms_game_type_check check (game_type in ('omok', 'chess', 'janggi', 'yut'));
alter table public.gomoku_invites drop constraint if exists gomoku_invites_game_type_check;
alter table public.gomoku_invites add constraint gomoku_invites_game_type_check check (game_type in ('omok', 'chess', 'janggi', 'yut'));
alter table public.gomoku_matches drop constraint if exists gomoku_matches_game_type_check;
alter table public.gomoku_matches add constraint gomoku_matches_game_type_check check (game_type in ('omok', 'chess', 'janggi', 'yut'));

-- 2) 끝난 이유: 체크메이트, 스테일메이트 추가
alter table public.gomoku_rooms drop constraint if exists gomoku_rooms_finish_reason_check;
alter table public.gomoku_rooms add constraint gomoku_rooms_finish_reason_check
  check (finish_reason is null or finish_reason in ('five', 'draw', 'resign', 'checkmate', 'stalemate', 'score', 'goal'));
alter table public.gomoku_matches drop constraint if exists gomoku_matches_reason_check;
alter table public.gomoku_matches add constraint gomoku_matches_reason_check
  check (reason in ('five', 'draw', 'resign', 'checkmate', 'stalemate', 'score', 'goal'));

-- 3) 수 개수: 체스는 오목보다 길어질 수 있어요 (오목은 판이 225칸이라 그대로)
alter table public.gomoku_rooms drop constraint if exists gomoku_rooms_move_count_check;
alter table public.gomoku_rooms add constraint gomoku_rooms_move_count_check check (move_count between 0 and 1000);
alter table public.gomoku_matches drop constraint if exists gomoku_matches_move_count_check;
alter table public.gomoku_matches add constraint gomoku_matches_move_count_check check (move_count between 0 and 1000);

-- 4a) 윷놀이 한 걸음: 윷 던지기(서버가 무작위) 또는 말 옮기기
create or replace function public.game_yut_step(
  p_room public.gomoku_rooms,
  p_color smallint,
  p_action text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_moves jsonb := coalesce(p_room.moves, '[]'::jsonb);
  v_len int := jsonb_array_length(coalesce(p_room.moves, '[]'::jsonb));
  v_start int;
  v_i int;
  v_e jsonb;
  v_throws int := 0;
  v_allowed int := 1;
  v_unused text[] := '{}';
  v_last jsonb;
  v_pos int;
  v_new jsonb;
  v_r text;
  v_s boolean[];
  v_flats int;
  v_must_throw boolean;
  v_status text := 'playing';
  v_winner smallint;
  v_room public.gomoku_rooms%rowtype;
begin
  if p_action in ('undo_request', 'undo_respond') then
    return jsonb_build_object('ok', false, 'error', '윷놀이는 무르기를 할 수 없어요.');
  end if;
  if p_room.status <> 'playing' or p_room.turn <> p_color or p_room.move_count >= 1000
     or (p_payload->>'expected_move_count')::int is distinct from p_room.move_count then
    return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(p_room));
  end if;

  -- 이번 차례 기록(끝에서부터 같은 선수가 남긴 것)만 세어요
  v_start := v_len;
  while v_start > 0 and (v_moves -> (v_start - 1) ->> 'c')::int = p_color loop
    v_start := v_start - 1;
  end loop;
  for v_i in v_start .. v_len - 1 loop
    v_e := v_moves -> v_i;
    if v_e->>'k' = 't' then
      v_throws := v_throws + 1;
      v_unused := v_unused || (v_e->>'r');
      if v_e->>'r' in ('yut', 'mo') then v_allowed := v_allowed + 1; end if;
    else
      v_pos := array_position(v_unused, v_e->>'r');
      if v_pos is not null then
        v_unused := v_unused[1:v_pos - 1] || v_unused[v_pos + 1:];
      end if;
      if coalesce((v_e->>'cap')::boolean, false) then v_allowed := v_allowed + 1; end if;
    end if;
    v_last := v_e;
  end loop;
  v_must_throw := v_throws = 0 or (v_last->>'k' = 't' and v_last->>'r' in ('yut', 'mo'));

  if p_action = 'throw' then
    if v_throws >= v_allowed then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(p_room));
    end if;
    -- 윷가락 4개: true = 평평한 면. 첫 번째 가락에는 빽도 표시가 있어요
    v_s := array[random() < 0.5, random() < 0.5, random() < 0.5, random() < 0.5];
    v_flats := (case when v_s[1] then 1 else 0 end) + (case when v_s[2] then 1 else 0 end)
             + (case when v_s[3] then 1 else 0 end) + (case when v_s[4] then 1 else 0 end);
    v_r := case v_flats
             when 0 then 'mo'
             when 1 then case when v_s[1] then 'back' else 'do' end
             when 2 then 'gae'
             when 3 then 'geol'
             else 'yut'
           end;
    v_new := jsonb_build_object('k', 't', 'c', p_color, 'r', v_r, 's', to_jsonb(v_s));
    v_unused := v_unused || v_r;
    v_throws := v_throws + 1;
    if v_r in ('yut', 'mo') then v_allowed := v_allowed + 1; end if;

  elsif p_action = 'move' then
    v_new := p_payload->'move';
    if v_new is null or jsonb_typeof(v_new) <> 'object' or coalesce(v_new->>'k', '') not in ('m', 'x') then
      return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
    end if;
    v_r := v_new->>'r';
    if v_must_throw or v_r is null or array_position(v_unused, v_r) is null then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(p_room));
    end if;
    if v_new->>'k' = 'm' then
      if jsonb_typeof(v_new->'p') <> 'number' or (v_new->>'p')::int not between 0 and 3 then
        return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
      end if;
      v_new := jsonb_build_object('k', 'm', 'c', p_color, 'r', v_r, 'p', (v_new->>'p')::int,
                                  'cap', coalesce((v_new->>'cap')::boolean, false));
      if (v_new->>'cap')::boolean then v_allowed := v_allowed + 1; end if;
    else
      v_new := jsonb_build_object('k', 'x', 'c', p_color, 'r', v_r);
    end if;
    v_pos := array_position(v_unused, v_r);
    v_unused := v_unused[1:v_pos - 1] || v_unused[v_pos + 1:];
    if p_payload->>'result' = 'win' and v_new->>'k' = 'm' then
      v_status := 'finished';
      v_winner := p_color;
    end if;

  else
    return jsonb_build_object('ok', false, 'error', '알 수 없는 동작이에요.');
  end if;

  update public.gomoku_rooms
  set moves = v_moves || jsonb_build_array(v_new),
      move_count = v_len + 1,
      -- 안 쓴 결과도, 더 던질 기회도 없으면 차례가 넘어가요
      turn = case
               when v_status = 'finished' then p_color
               when coalesce(cardinality(v_unused), 0) = 0 and v_throws >= v_allowed then 3 - p_color
               else p_color
             end,
      status = v_status,
      winner = v_winner,
      finish_reason = case when v_status = 'finished' then 'goal' else null end,
      undo_request_by = null,
      black_wins = black_wins + case when v_winner = 1 then 1 else 0 end,
      white_wins = white_wins + case when v_winner = 2 then 1 else 0 end,
      updated_at = now()
  where id = p_room.id
  returning * into v_room;

  if v_status = 'finished' then
    perform public.gomoku_record_room_match(v_room);
  end if;

  return jsonb_build_object('ok', true, 'applied', true, 'room', to_jsonb(v_room));
end;
$function$;

revoke all on function public.game_yut_step(public.gomoku_rooms, smallint, text, jsonb) from public, anon, authenticated;

-- 4) 대국 처리 함수: 윷놀이는 game_yut_step으로 보내요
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

  if v_room.game_type = 'yut' and p_action in ('move', 'throw', 'undo_request', 'undo_respond') then
    return public.game_yut_step(v_room, v_color, p_action, p_payload);
  end if;

  if p_action = 'move' then
    if v_room.status <> 'playing' or v_room.turn <> v_color or v_room.move_count >= 1000
       or (p_payload->>'expected_move_count')::int is distinct from v_room.move_count then
      return jsonb_build_object('ok', true, 'applied', false, 'room', to_jsonb(v_room));
    end if;

    v_moves := coalesce(v_room.moves, '[]'::jsonb);
    v_new := p_payload->'move';
    if v_new is null or jsonb_typeof(v_new) <> 'object' then
      return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
    end if;
    v_new := jsonb_set(v_new, '{c}', to_jsonb(v_color));

    if v_room.game_type = 'chess' then
      if jsonb_typeof(v_new->'f') <> 'number' or jsonb_typeof(v_new->'t') <> 'number'
         or (v_new->>'f')::int not between 0 and 63 or (v_new->>'t')::int not between 0 and 63
         or (v_new->>'f')::int = (v_new->>'t')::int
         or (v_new ? 'p' and coalesce(v_new->>'p', '') not in ('q', 'r', 'b', 'n')) then
        return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
      end if;
      v_new := jsonb_build_object('f', (v_new->>'f')::int, 't', (v_new->>'t')::int, 'c', v_color)
               || case when v_new ? 'p' then jsonb_build_object('p', v_new->>'p') else '{}'::jsonb end;
    end if;

    if v_room.game_type = 'janggi' then
      if jsonb_typeof(v_new->'f') <> 'number' or jsonb_typeof(v_new->'t') <> 'number'
         or (v_new->>'f')::int not between 0 and 89 or (v_new->>'t')::int not between 0 and 89
         or (v_new->>'f')::int = (v_new->>'t')::int then
        return jsonb_build_object('ok', false, 'error', '잘못된 수예요.');
      end if;
      v_new := jsonb_build_object('f', (v_new->>'f')::int, 't', (v_new->>'t')::int, 'c', v_color);
    end if;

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
    v_reason := case
                  when p_payload->>'result' = 'win' and v_room.game_type = 'janggi'
                       and p_payload->>'reason' = 'score' then 'score'
                  when p_payload->>'result' = 'win' and v_room.game_type in ('chess', 'janggi') then 'checkmate'
                  when p_payload->>'result' = 'win' then 'five'
                  when p_payload->>'result' = 'draw' and v_room.game_type in ('chess', 'janggi')
                       and p_payload->>'reason' = 'stalemate' then 'stalemate'
                  when p_payload->>'result' = 'draw' then 'draw'
                  else null
                end;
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

-- 5) 대국 신청: 윷놀이 허용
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
  if coalesce(p_game_type, 'omok') not in ('omok', 'chess', 'janggi', 'yut') then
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
