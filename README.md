# 오목 대결! · 다섯 알의 한판

따뜻한 크림색 화면과 나무 바둑판 위에서 친구들과 실시간으로 오목을 두고, 대국 기록과 기보를 Supabase 클라우드에 저장할 수 있는 웹 앱입니다.

## 실행

Node.js 22 이상에서 `npm run dev`를 실행한 뒤 http://127.0.0.1:4174 에 접속하세요.
빌드는 `npm run build`, 테스트는 `npm test`입니다.

## 기능

- **🌐 온라인 친구와 실시간 대결 (Supabase Realtime)**
  - **교사 관리 모드**: 교사 비밀번호(PIN) 인증 후 온라인 대국 열기/닫기, 학생 방 만들기 허용/차단, 학생 대결용 방 개설, 열린 방 닫기 및 비밀번호 변경 가능 (Supabase RLS로 서버 측 강제 차단)
  - 회원가입 없이 닉네임만 입력해 바로 입장
  - 지금 접속 중인 친구 목록(Presence), 열린 방 목록 실시간 동기화
  - 방 만들기(선공 선택), 6자리 방 코드 / 초대 링크(`?room=CODE`)로 즉시 합류
  - 실시간 착수 동기화, 관전 모드, 한 수 무르기 요청/수락, 기권, 흑·백 교대 재대국
- **🏆 Supabase 대국 기록 & 친구 랭킹**
  - 온라인 대결(및 AI·로컬 대결) 종료 시 승패·수순(기보)을 `gomoku_matches` 테이블에 자동 저장
  - 최근 대국 기록 조회, 온라인 친구 승률 랭킹, 저장된 대국의 **한 수씩 기보 다시보기** 지원
- **🤖 컴퓨터 대결 & 👫 짝과 대결**
  - 초급·중급·고급 AI, 선공 선택, 같은 기기 2인 대결
  - 양쪽 색 모두 이어진 열린 3·3 금지 및 × 표시, 5목 이상 승리 우선
  - 모바일 대응, 방향키 탐색 및 Enter 착수, 효과음

## 파일 구성

- `engine.js`: 오목 규칙(승리 판정, 3·3 금수)과 AI 수 선택
- `config.js`: Supabase 프로젝트 URL 및 Publishable Key 설정
- `online-helpers.js`: 방 코드·닉네임·기보 복원·랭킹 계산 등 순수 유틸리티
- `online.js`: Supabase Realtime(Presence/Broadcast/Postgres Changes) 및 DB 연동
- `app.js`: 화면 전환, 로비, 대국, 대국 기록 및 기보 재생 UI
- `supabase/schema.sql`: Supabase 테이블(`gomoku_rooms`, `gomoku_matches`), RLS 정책, Realtime 설정 SQL
