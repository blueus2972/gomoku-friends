-- Gomoku Friends: Supabase schema for online rooms and match history
-- Applied to project: drkgdvlgoiyfdaeustqc

create table if not exists public.gomoku_rooms (
  id bigint generated always as identity primary key,
  room_code text not null unique
    check (char_length(room_code) between 4 and 12 and room_code = upper(room_code)),
  title text not null default ''
    check (char_length(title) <= 40),
  status text not null default 'waiting'
    check (status in ('waiting', 'playing', 'finished', 'abandoned')),
  host_player_id text not null
    check (char_length(host_player_id) between 8 and 64),
  black_player_id text
    check (black_player_id is null or char_length(black_player_id) between 8 and 64),
  black_name text
    check (black_name is null or char_length(black_name) between 1 and 24),
  white_player_id text
    check (white_player_id is null or char_length(white_player_id) between 8 and 64),
  white_name text
    check (white_name is null or char_length(white_name) between 1 and 24),
  turn smallint not null default 1
    check (turn in (1, 2)),
  moves jsonb not null default '[]'::jsonb
    check (jsonb_typeof(moves) = 'array'),
  move_count integer not null default 0
    check (move_count between 0 and 225),
  winner smallint
    check (winner is null or winner in (0, 1, 2)),
  finish_reason text
    check (finish_reason is null or finish_reason in ('five', 'draw', 'resign')),
  winning_line jsonb not null default '[]'::jsonb
    check (jsonb_typeof(winning_line) = 'array'),
  undo_request_by text,
  rematch_black boolean not null default false,
  rematch_white boolean not null default false,
  round_no integer not null default 1
    check (round_no >= 1),
  black_wins integer not null default 0
    check (black_wins >= 0),
  white_wins integer not null default 0
    check (white_wins >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists gomoku_rooms_waiting_idx
  on public.gomoku_rooms (updated_at desc)
  where status = 'waiting';

create index if not exists gomoku_rooms_status_updated_idx
  on public.gomoku_rooms (status, updated_at desc);

create table if not exists public.gomoku_matches (
  id bigint generated always as identity primary key,
  mode text not null
    check (mode in ('online', 'ai', 'pvp')),
  room_code text
    check (room_code is null or char_length(room_code) between 4 and 12),
  round_no integer not null default 1
    check (round_no >= 1),
  black_name text not null
    check (char_length(black_name) between 1 and 24),
  white_name text not null
    check (char_length(white_name) between 1 and 24),
  black_player_id text,
  white_player_id text,
  winner smallint not null
    check (winner in (0, 1, 2)),
  winner_name text not null
    check (char_length(winner_name) between 1 and 24),
  reason text not null default 'five'
    check (reason in ('five', 'draw', 'resign')),
  move_count integer not null
    check (move_count between 0 and 225),
  moves jsonb not null default '[]'::jsonb
    check (jsonb_typeof(moves) = 'array'),
  winning_line jsonb not null default '[]'::jsonb
    check (jsonb_typeof(winning_line) = 'array'),
  ai_level smallint
    check (ai_level is null or ai_level in (0, 1, 2)),
  played_at timestamptz not null default now()
);

create index if not exists gomoku_matches_played_at_idx
  on public.gomoku_matches (played_at desc);

create index if not exists gomoku_matches_mode_played_at_idx
  on public.gomoku_matches (mode, played_at desc);

create unique index if not exists gomoku_matches_room_round_uidx
  on public.gomoku_matches (room_code, round_no)
  where room_code is not null;

alter table public.gomoku_rooms enable row level security;
alter table public.gomoku_matches enable row level security;

grant select, insert, update on public.gomoku_rooms to anon, authenticated;
grant select, insert on public.gomoku_matches to anon, authenticated;

drop policy if exists gomoku_rooms_select on public.gomoku_rooms;
create policy gomoku_rooms_select on public.gomoku_rooms
  for select
  to anon, authenticated
  using (true);

drop policy if exists gomoku_rooms_insert on public.gomoku_rooms;
create policy gomoku_rooms_insert on public.gomoku_rooms
  for insert
  to anon, authenticated
  with check (
    status = 'waiting'
    and move_count = 0
    and round_no = 1
    and (black_player_id = host_player_id or white_player_id = host_player_id)
  );

drop policy if exists gomoku_rooms_update on public.gomoku_rooms;
create policy gomoku_rooms_update on public.gomoku_rooms
  for update
  to anon, authenticated
  using (status in ('waiting', 'playing', 'finished'))
  with check (
    status in ('waiting', 'playing', 'finished', 'abandoned')
    and move_count between 0 and 225
  );

drop policy if exists gomoku_matches_select on public.gomoku_matches;
create policy gomoku_matches_select on public.gomoku_matches
  for select
  to anon, authenticated
  using (true);

drop policy if exists gomoku_matches_insert on public.gomoku_matches;
create policy gomoku_matches_insert on public.gomoku_matches
  for insert
  to anon, authenticated
  with check (
    mode in ('online', 'ai', 'pvp')
    and winner in (0, 1, 2)
    and move_count between 0 and 225
    and char_length(black_name) between 1 and 24
    and char_length(white_name) between 1 and 24
  );

alter table public.gomoku_rooms replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'gomoku_rooms'
  ) then
    alter publication supabase_realtime add table public.gomoku_rooms;
  end if;
end $$;

-- =====================================================================
-- Teacher controls: settings gate, PIN authentication, and teacher RPCs
-- =====================================================================

create table if not exists public.gomoku_settings (
  id smallint primary key default 1 check (id = 1),
  online_enabled boolean not null default false,
  allow_student_rooms boolean not null default false,
  pin_changed boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.gomoku_settings (id, online_enabled, allow_student_rooms, pin_changed)
values (1, false, false, false)
on conflict (id) do nothing;

alter table public.gomoku_settings enable row level security;
revoke all on public.gomoku_settings from anon, authenticated;
grant select on public.gomoku_settings to anon, authenticated;

drop policy if exists gomoku_settings_select on public.gomoku_settings;
create policy gomoku_settings_select on public.gomoku_settings
  for select
  to anon, authenticated
  using (true);

alter table public.gomoku_settings replica identity full;

create table if not exists public.gomoku_teacher_secret (
  id smallint primary key default 1 check (id = 1),
  pin_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- Replace placeholder PIN with your own PIN before running in a new project
insert into public.gomoku_teacher_secret (id, pin_hash)
values (1, extensions.crypt('CHANGE_ME_PIN', extensions.gen_salt('bf')))
on conflict (id) do nothing;

alter table public.gomoku_teacher_secret enable row level security;
revoke all on public.gomoku_teacher_secret from anon, authenticated;

create table if not exists public.gomoku_teacher_sessions (
  token_hash text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '12 hours')
);

create index if not exists gomoku_teacher_sessions_expires_idx
  on public.gomoku_teacher_sessions (expires_at);

alter table public.gomoku_teacher_sessions enable row level security;
revoke all on public.gomoku_teacher_sessions from anon, authenticated;

alter table public.gomoku_rooms
  add column if not exists created_by_teacher boolean not null default false;

drop policy if exists gomoku_rooms_insert on public.gomoku_rooms;
create policy gomoku_rooms_insert on public.gomoku_rooms
  for insert
  to anon, authenticated
  with check (
    (select s.online_enabled and s.allow_student_rooms from public.gomoku_settings s where s.id = 1)
    and status = 'waiting'
    and move_count = 0
    and round_no = 1
    and created_by_teacher = false
    and (black_player_id = host_player_id or white_player_id = host_player_id)
  );

drop policy if exists gomoku_rooms_update on public.gomoku_rooms;
create policy gomoku_rooms_update on public.gomoku_rooms
  for update
  to anon, authenticated
  using (
    (select s.online_enabled from public.gomoku_settings s where s.id = 1)
    and status in ('waiting', 'playing', 'finished')
  )
  with check (
    (select s.online_enabled from public.gomoku_settings s where s.id = 1)
    and status in ('waiting', 'playing', 'finished', 'abandoned')
    and move_count between 0 and 225
  );

-- See migration add_gomoku_teacher_controls for RPC definitions:
-- gomoku_teacher_check_session, gomoku_teacher_login, gomoku_teacher_logout,
-- gomoku_teacher_update_settings, gomoku_teacher_change_pin,
-- gomoku_teacher_create_room, gomoku_teacher_close_room, gomoku_teacher_close_all_rooms

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'gomoku_settings'
  ) then
    alter publication supabase_realtime add table public.gomoku_settings;
  end if;
end $$;

-- =====================================================================
-- Classroom arena title and 1:1 match invites
-- =====================================================================

alter table public.gomoku_settings
  add column if not exists arena_title text not null default '우리 반 오목 대국장';

alter table public.gomoku_rooms
  add column if not exists closed_by_name text;

create table if not exists public.gomoku_invites (
  id bigint generated always as identity primary key,
  from_player_id text not null check (char_length(from_player_id) between 8 and 64),
  from_name text not null check (char_length(from_name) between 1 and 24),
  to_player_id text not null check (char_length(to_player_id) between 8 and 64),
  to_name text not null check (char_length(to_name) between 1 and 24),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  room_code text check (room_code is null or char_length(room_code) between 4 and 12),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_player_id <> to_player_id)
);

alter table public.gomoku_invites enable row level security;
grant select, insert, update on public.gomoku_invites to anon, authenticated;
alter table public.gomoku_invites replica identity full;
-- See migration add_gomoku_invites_and_arena for RLS policies, indexes, and gomoku_accept_invite RPC.

-- Teacher-authenticated single match deletion RPC
-- See migration add_gomoku_delete_match_rpc: public.gomoku_teacher_delete_match(p_token text, p_match_id bigint)
