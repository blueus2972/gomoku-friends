-- 06: 컴퓨터와 대결 · 짝과 대결 기록을 네 게임 모두 저장할 수 있게
-- (온라인 기록은 지금처럼 서버만 저장해요. 이 SQL은 학생 화면이 저장하는 컴퓨터·짝 대결 기록에만 해당해요.)

drop policy if exists gomoku_matches_insert on public.gomoku_matches;
create policy gomoku_matches_insert on public.gomoku_matches
  for insert
  to anon, authenticated
  with check (
    mode in ('ai', 'pvp')
    and game_type in ('omok', 'chess', 'janggi', 'yut')
    and winner in (0, 1, 2)
    and move_count between 0 and 1000
    and char_length(black_name) between 1 and 24
    and char_length(white_name) between 1 and 24
  );
