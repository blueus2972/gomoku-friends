-- =====================================================================
-- 02. 잠그기: 학생 화면이 표를 직접 고치지 못하게 막아요
-- ---------------------------------------------------------------------
-- 반드시 01 실행 + 새 화면 배포가 끝난 뒤, 수업이 없는 시간에 실행하세요.
-- 실행한 뒤에는 새로고침하지 않은 예전 화면에서 착수·신청이 안 돼요.
-- (학생들이 한 번 새로고침하면 정상이에요.)
-- =====================================================================

-- 대국방: 읽기만 허용. 만들기·수정은 서버 함수(game_room_action, 대국 수락, 교사 기능)만.
revoke insert, update, delete, truncate, references, trigger
  on public.gomoku_rooms from anon, authenticated;
drop policy if exists gomoku_rooms_insert on public.gomoku_rooms;
drop policy if exists gomoku_rooms_update on public.gomoku_rooms;

-- 대국 신청: 읽기만 허용. 보내기·취소·거절·수락은 서버 함수만.
revoke insert, update, delete, truncate, references, trigger
  on public.gomoku_invites from anon, authenticated;
drop policy if exists gomoku_invites_insert on public.gomoku_invites;
drop policy if exists gomoku_invites_update on public.gomoku_invites;

-- 대국 기록: 온라인 기록은 서버가 저장. 학생 화면은 컴퓨터·짝 대결 기록만 저장 가능.
revoke update, delete, truncate, references, trigger
  on public.gomoku_matches from anon, authenticated;
drop policy if exists gomoku_matches_insert on public.gomoku_matches;
create policy gomoku_matches_insert on public.gomoku_matches
  for insert
  to anon, authenticated
  with check (
    mode in ('ai', 'pvp')
    and game_type = 'omok'
    and winner in (0, 1, 2)
    and move_count between 0 and 225
    and char_length(black_name) between 1 and 24
    and char_length(white_name) between 1 and 24
  );

-- 비밀 열쇠 없이 수락하던 예전 함수는 더 이상 학생 화면에서 부를 수 없게
revoke execute on function public.gomoku_accept_invite(bigint, text, text) from public, anon, authenticated;
