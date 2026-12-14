import { fresh, winningLine, forbidden, chooseMove, legalMoves } from './engine.js';
import {
  normalizeRoomCode,
  sanitizeNickname,
  getPlayerRole,
  rebuildBoard,
  computeLeaderboard,
  formatRelativeTime,
} from './online-helpers.js';
import {
  getPlayerProfile,
  savePlayerNickname,
  listOpenRooms,
  subscribeLobby,
  updateLobbyPresence,
  unsubscribeLobby,
  createRoom,
  fetchRoomByCode,
  joinRoom,
  subscribeRoom,
  unsubscribeRoom,
  submitOnlineMove,
  resignOnlineRoom,
  requestOnlineUndo,
  respondOnlineUndo,
  requestOnlineRematch,
  cancelWaitingRoom,
  saveMatchRecord,
  saveOnlineRoomMatch,
  fetchMatchHistory,
} from './online.js';

const $ = (id) => document.getElementById(id);
const AI_NAMES = ['초급 🐣', '중급 🐥', '고급 🦅'];
const AI_SHORT = ['초급', '중급', '고급'];

let mode = 'ai'; // 'ai' | 'pvp' | 'online' | 'replay'
let level = 0;
let human = 1;
let board = fresh();
let moves = [];
let turn = 1;
let over = false;
let thinking = false;
let timer = null;
let sound = true;
let audio;
let stats = { ai: [0, 0], pvp: [0, 0] };
let session = null;
let screen = 'home';
let winning = [];

// Online state
let profile = getPlayerProfile();
let onlineHostColor = 1;
let onlineRoom = null;
let onlineRole = { color: 0, role: 'spectator' };
let onlinePresence = [];
let onlineSubmitting = false;
let shownFinishKey = null;
let roomsRefreshTimer = null;

// History & Replay state
let historyTab = 'online';
let historyCache = [];
let replayMatch = null;
let replayStep = 0;

try {
  const saved = JSON.parse(localStorage.getItem('gomoku-friends-v1'));
  if (saved) {
    stats = saved.stats ?? stats;
    sound = saved.sound !== false;
    session = saved.session ?? null;
  }
} catch {}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function save() {
  try {
    const localSession =
      screen === 'game' && (mode === 'ai' || mode === 'pvp')
        ? { mode, level, human, moves, over, winning }
        : session;
    localStorage.setItem('gomoku-friends-v1', JSON.stringify({ stats, sound, session: localSession }));
  } catch {}
}

function tone(won = false) {
  if (!sound) return;
  try {
    audio ??= new AudioContext();
    audio.resume();
    const t = audio.currentTime;
    for (let i = 0; i < (won ? 3 : 1); i++) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.connect(gain).connect(audio.destination);
      osc.type = 'sine';
      osc.frequency.value = won ? [523, 659, 784][i] : 520;
      gain.gain.setValueAtTime(0.07, t + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, t + i * 0.12 + 0.12);
      osc.start(t + i * 0.12);
      osc.stop(t + i * 0.12 + 0.13);
    }
  } catch {}
}

function cancelAI() {
  clearTimeout(timer);
  timer = null;
  thinking = false;
}

function setRoomQueryParam(code) {
  try {
    const url = new URL(location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    history.replaceState(null, '', url.toString());
  } catch {}
}

function show(id) {
  cancelAI();
  screen = id;
  for (const name of ['home', 'setup', 'lobby', 'game', 'history']) {
    $(name).hidden = name !== id;
  }
  if (id === 'home') renderContinue();
  if (id !== 'lobby') {
    unsubscribeLobby();
    clearTimeout(roomsRefreshTimer);
  }
  if (id !== 'game' || mode !== 'online') {
    if (onlineRoom && id !== 'game') {
      leaveOnlineRoomCleanup();
    }
  }
}

async function leaveOnlineRoomCleanup() {
  const prev = onlineRoom;
  onlineRoom = null;
  onlineRole = { color: 0, role: 'spectator' };
  onlinePresence = [];
  onlineSubmitting = false;
  shownFinishKey = null;
  setRoomQueryParam(null);
  await unsubscribeRoom();
  if (prev && prev.status === 'waiting' && prev.host_player_id === profile.id) {
    await cancelWaitingRoom({ room: prev, playerId: profile.id });
  }
}

function dialog(title, html, actions = [['알겠어요! 👍', () => {}]]) {
  cancelAI();
  $('dialogTitle').textContent = title;
  $('dialogBody').innerHTML = html;
  $('dialogActions').replaceChildren(
    ...actions.map(([label, fn], i) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = i === actions.length - 1 ? 'blue' : 'taupe';
      b.onclick = () => {
        $('dialog').close();
        fn();
        scheduleAI();
      };
      return b;
    })
  );
  if (!$('dialog').open) $('dialog').showModal();
}

$('dialog').addEventListener('cancel', () => setTimeout(scheduleAI, 0));

function renderContinue() {
  let b = $('continue');
  if (session && !b) {
    b = document.createElement('button');
    b.id = 'continue';
    b.className = 'taupe';
    b.textContent = '▷ 지난 대국 이어하기';
    b.onclick = restore;
    $('home').querySelector('.homebuttons').append(b);
  }
  if (!session && b) b.remove();
}

function restore() {
  if (!session) return;
  const s = session;
  mode = s.mode;
  level = s.level;
  human = s.human;
  moves = s.moves;
  over = s.over;
  winning = s.winning || [];
  board = fresh();
  for (const m of moves) board[m.i] = m.c;
  turn = (moves.length % 2) + 1;
  show('game');
  render();
  scheduleAI();
}

function startLocal() {
  cancelAI();
  onlineRoom = null;
  replayMatch = null;
  board = fresh();
  moves = [];
  turn = 1;
  over = false;
  winning = [];
  session = null;
  show('game');
  $('message').textContent = '좋은 한판, 시작해 볼까요?';
  render();
  save();
  scheduleAI();
}

// Build 15x15 grid
const cells = Array.from({ length: 225 }, (_, i) => {
  const b = document.createElement('button');
  b.className = 'cell';
  b.setAttribute('role', 'gridcell');
  b.dataset.index = i;
  b.tabIndex = i === 112 ? 0 : -1;
  b.onclick = () => place(i);
  b.onkeydown = (e) => {
    const step = { ArrowUp: -15, ArrowDown: 15, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) {
      e.preventDefault();
      const j = i + step;
      if (j >= 0 && j < 225 && (Math.abs(step) === 15 || Math.floor(j / 15) === Math.floor(i / 15))) {
        cells.forEach((c) => (c.tabIndex = -1));
        cells[j].tabIndex = 0;
        cells[j].focus();
      }
    }
  };
  return b;
});
$('board').append(...cells);

function isMyOnlineTurn() {
  return (
    mode === 'online' &&
    onlineRoom &&
    onlineRoom.status === 'playing' &&
    onlineRole.color > 0 &&
    onlineRoom.turn === onlineRole.color &&
    !onlineSubmitting
  );
}

function render() {
  const isOnline = mode === 'online';
  const isReplay = mode === 'replay';

  $('onlineBar').hidden = !isOnline;
  $('replayControls').hidden = !isReplay;

  const canShowForbidden =
    $('showForbidden').checked &&
    !over &&
    !isReplay &&
    (!isOnline || (onlineRoom?.status === 'playing' && onlineRole.color > 0));

  const lastMoveIndex = isReplay
    ? replayStep > 0
      ? moves[replayStep - 1]?.i
      : -1
    : moves.at(-1)?.i;

  const showWinning = isReplay ? replayStep === moves.length : true;

  cells.forEach((b, i) => {
    const v = board[i];
    const bad = !v && canShowForbidden && forbidden(board, i, turn);
    b.className =
      'cell' +
      (lastMoveIndex === i ? ' last' : '') +
      (showWinning && winning.includes(i) ? ' winning' : '');
    b.replaceChildren();
    if (v) {
      const s = document.createElement('span');
      s.className = 'stone ' + (v === 1 ? 'black' : 'white');
      b.append(s);
    } else if (bad) {
      const s = document.createElement('span');
      s.className = 'cross';
      s.textContent = '×';
      b.append(s);
    } else if ([3, 7, 11].includes(i % 15) && [3, 7, 11].includes(Math.floor(i / 15))) {
      const s = document.createElement('span');
      s.className = 'star';
      b.append(s);
    }
    b.setAttribute(
      'aria-label',
      `${Math.floor(i / 15) + 1}행 ${(i % 15) + 1}열, ${
        v === 1 ? '검은 돌' : v === 2 ? '흰 돌' : bad ? '3·3 금지' : '빈 자리'
      }`
    );
    const disabled =
      Boolean(v || bad || over || thinking || isReplay) ||
      (isOnline && !isMyOnlineTurn());
    b.setAttribute('aria-disabled', String(disabled));
  });

  if (isReplay) {
    renderReplaySidebar();
    return;
  }

  if (isOnline) {
    renderOnlineSidebar();
    return;
  }

  // Local AI / PvP sidebar
  $('onlineNotice').hidden = true;
  $('badge').textContent =
    mode === 'ai' ? `🤖 컴퓨터와 대결 · ${AI_NAMES[level]}` : '👫 짝과 대결 · 함께 한판';

  const myturn = mode === 'pvp' || turn === human;
  $('turn').className = 'turn ' + (turn === 1 ? 'black' : 'white');
  $('avatar').textContent = turn === 1 ? '●' : '○';
  $('turnTitle').textContent = over
    ? '대국이 끝났어요!'
    : thinking
    ? '생각하고 있어요…'
    : mode === 'pvp'
    ? `${turn === 1 ? '검은' : '흰'} 돌 차례예요!`
    : myturn
    ? '내 차례예요!'
    : '컴퓨터 차례예요!';
  $('turnText').textContent = over
    ? '다시 시작하면 새로운 한판!'
    : `${turn === 1 ? '검은' : '흰'} 돌을 놓을 곳을 ${myturn ? '눌러요' : '고르고 있어요'}`;

  $('undo').textContent = '↩ 무르기';
  $('undo').className = 'blue';
  $('undo').disabled = !moves.length;

  $('restart').textContent = '↻ 다시 시작';
  $('restart').className = 'orange';
  $('restart').disabled = false;

  $('change').textContent = mode === 'ai' ? '☷ 난이도 바꾸기' : '📖 규칙 알아보기';
  $('change').className = 'purple';
  $('change').disabled = false;

  const s = stats[mode];
  $('score').innerHTML = `${mode === 'ai' ? '나' : '⚫ 검은 돌'} <strong>${s[0]}</strong> : <strong>${s[1]}</strong> ${
    mode === 'ai' ? '컴퓨터' : '흰 돌 ⚪'
  }`;
}

function renderOnlineSidebar() {
  const room = onlineRoom;
  if (!room) return;

  const myColor = onlineRole.color;
  const presentIds = new Set(onlinePresence.map((p) => p.player_id));
  const blackOnline = Boolean(room.black_player_id && presentIds.has(room.black_player_id));
  const whiteOnline = Boolean(room.white_player_id && presentIds.has(room.white_player_id));

  const titleLabel = room.title ? ` · ${room.title}` : '';
  $('badge').textContent =
    myColor === 0
      ? `👀 온라인 관전 중${titleLabel}`
      : `🌐 온라인 대결 · ${room.round_no || 1}라운드${titleLabel}`;

  $('roomCodeDisplay').textContent = room.room_code;

  const blackLabel = room.black_name ? room.black_name : '친구 기다리는 중…';
  const whiteLabel = room.white_name ? room.white_name : '친구 기다리는 중…';
  const blackMe = myColor === 1 ? ' (나)' : '';
  const whiteMe = myColor === 2 ? ' (나)' : '';

  $('onlinePlayers').innerHTML = `
    <div class="player-chip ${room.status === 'playing' && room.turn === 1 ? 'active-turn' : ''}">
      <span class="dot ${blackOnline ? '' : 'offline'}"></span>
      <span>⚫</span>
      <span class="pname">${escapeHtml(blackLabel + blackMe)}</span>
    </div>
    <div class="player-chip ${room.status === 'playing' && room.turn === 2 ? 'active-turn' : ''}">
      <span class="dot ${whiteOnline ? '' : 'offline'}"></span>
      <span>⚪</span>
      <span class="pname">${escapeHtml(whiteLabel + whiteMe)}</span>
    </div>
  `;

  // Notice banner: waiting / undo request / rematch
  const notice = $('onlineNotice');
  notice.hidden = true;
  notice.replaceChildren();

  if (room.status === 'waiting') {
    notice.hidden = false;
    notice.innerHTML = `⏳ <b>친구를 기다리고 있어요!</b><br>위 <b>초대 링크</b>나 방 코드(<b>${escapeHtml(
      room.room_code
    )}</b>)를 보내거나, 로비의 열린 방에서 바로 참가할 수 있어요.`;
  } else if (room.status === 'playing' && room.undo_request_by && myColor > 0) {
    notice.hidden = false;
    if (room.undo_request_by === profile.id) {
      notice.textContent = '↩ 상대방의 한 수 무르기 수락을 기다리고 있어요…';
    } else {
      const p = document.createElement('div');
      p.textContent = '↩ 상대방이 한 수 무르기를 요청했어요!';
      const act = document.createElement('div');
      act.className = 'online-notice-actions';
      const noBtn = document.createElement('button');
      noBtn.className = 'taupe tiny-btn';
      noBtn.textContent = '거절';
      noBtn.onclick = () => handleUndoResponse(false);
      const yesBtn = document.createElement('button');
      yesBtn.className = 'green tiny-btn';
      yesBtn.textContent = '수락';
      yesBtn.onclick = () => handleUndoResponse(true);
      act.append(noBtn, yesBtn);
      notice.append(p, act);
    }
  } else if (room.status === 'finished' && myColor > 0) {
    const myReady = myColor === 1 ? room.rematch_black : room.rematch_white;
    const oppReady = myColor === 1 ? room.rematch_white : room.rematch_black;
    if (myReady && !oppReady) {
      notice.hidden = false;
      notice.textContent = '🔄 상대방의 다시 대결 응답을 기다리고 있어요…';
    } else if (!myReady && oppReady) {
      notice.hidden = false;
      const p = document.createElement('div');
      p.textContent = '🔥 상대방이 다시 대결을 요청했어요! (흑/백이 바뀌어 시작해요)';
      const act = document.createElement('div');
      act.className = 'online-notice-actions';
      const btn = document.createElement('button');
      btn.className = 'green tiny-btn';
      btn.textContent = '다시 대결 수락';
      btn.onclick = handleOnlineRematch;
      act.append(btn);
      notice.append(p, act);
    }
  }

  // Turn box
  const activeTurn = room.turn || 1;
  $('turn').className = 'turn ' + (activeTurn === 1 ? 'black' : 'white');
  $('avatar').textContent = activeTurn === 1 ? '●' : '○';

  if (room.status === 'waiting') {
    $('turnTitle').textContent = '친구를 기다려요…';
    $('turnText').textContent = '친구가 들어오면 자동으로 대국이 시작돼요!';
  } else if (room.status === 'finished') {
    const winText =
      room.winner === 0
        ? '무승부예요! 🤝'
        : room.winner === 1
        ? `${room.black_name || '검은 돌'} 승리! 🎉`
        : `${room.white_name || '흰 돌'} 승리! 🎉`;
    $('turnTitle').textContent = winText;
    $('turnText').textContent =
      room.finish_reason === 'resign'
        ? '기권으로 대국이 종료되었어요. 기록이 저장되었어요!'
        : '☁️ 대국 기록이 Supabase에 저장되었어요!';
  } else if (room.status === 'abandoned') {
    $('turnTitle').textContent = '방이 닫혔어요';
    $('turnText').textContent = '로비로 돌아가 새 대국을 시작해 보세요.';
  } else {
    const turnOwner = activeTurn === 1 ? room.black_name || '검은 돌' : room.white_name || '흰 돌';
    if (myColor === 0) {
      $('turnTitle').textContent = `${turnOwner} 차례`;
      $('turnText').textContent = `${activeTurn === 1 ? '검은' : '흰'} 돌이 수를 고르고 있어요`;
    } else if (activeTurn === myColor) {
      $('turnTitle').textContent = onlineSubmitting ? '착수 전송 중…' : '내 차례예요!';
      $('turnText').textContent = `${myColor === 1 ? '검은' : '흰'} 돌을 놓을 곳을 눌러요`;
    } else {
      $('turnTitle').textContent = `${turnOwner} 차례예요`;
      $('turnText').textContent = '상대방이 돌을 놓기를 기다리고 있어요…';
    }
  }

  // Action buttons for online mode
  $('undo').textContent = '↩ 무르기 요청';
  $('undo').className = 'blue';
  $('undo').disabled =
    myColor === 0 ||
    room.status !== 'playing' ||
    !room.move_count ||
    Boolean(room.undo_request_by);

  if (room.status === 'finished') {
    const myReady = myColor === 1 ? room.rematch_black : room.rematch_white;
    $('restart').textContent = myReady ? '⏳ 재대국 대기 중' : '↻ 다시 대결';
    $('restart').className = 'green';
    $('restart').disabled = myColor === 0 || myReady;
  } else {
    $('restart').textContent = '🏳️ 기권하기';
    $('restart').className = 'danger';
    $('restart').disabled = myColor === 0 || room.status !== 'playing';
  }

  $('change').textContent = '🚪 로비로';
  $('change').className = 'purple';
  $('change').disabled = false;

  const bName = escapeHtml(room.black_name || '검은 돌');
  const wName = escapeHtml(room.white_name || '흰 돌');
  $('score').innerHTML = `⚫ ${bName} <strong>${room.black_wins || 0}</strong> : <strong>${
    room.white_wins || 0
  }</strong> ${wName} ⚪`;
}

function renderReplaySidebar() {
  if (!replayMatch) return;
  const total = moves.length;
  $('onlineNotice').hidden = true;
  const modeLabel =
    replayMatch.mode === 'online'
      ? `🌐 온라인 기보${replayMatch.room_code ? ` · ${replayMatch.room_code}` : ''}`
      : replayMatch.mode === 'ai'
      ? `🤖 컴퓨터 대결 (${AI_SHORT[replayMatch.ai_level ?? 0]})`
      : '👫 짝과 대결 기보';
  $('badge').textContent = modeLabel;
  $('replayStepText').textContent = `${replayStep} / ${total}수`;
  $('replayFirst').disabled = replayStep <= 0;
  $('replayPrev').disabled = replayStep <= 0;
  $('replayNext').disabled = replayStep >= total;
  $('replayLast').disabled = replayStep >= total;

  const curMove = replayStep > 0 ? moves[replayStep - 1] : null;
  const curColor = curMove ? curMove.c : 1;
  $('turn').className = 'turn ' + (curColor === 1 ? 'black' : 'white');
  $('avatar').textContent = curColor === 1 ? '●' : '○';

  if (replayStep === 0) {
    $('turnTitle').textContent = '기보 시작 전';
    $('turnText').textContent = '▶ 다음 버튼으로 한 수씩 살펴보세요.';
  } else if (replayStep === total) {
    $('turnTitle').textContent =
      replayMatch.winner === 0 ? '무승부로 종료' : `${replayMatch.winner_name} 승리!`;
    $('turnText').textContent = `총 ${total}수 · ${
      replayMatch.reason === 'resign' ? '기권승' : replayMatch.winner === 0 ? '무승부' : '5목 완성'
    }`;
  } else {
    $('turnTitle').textContent = `${replayStep}번째 수`;
    $('turnText').textContent = `${curMove.c === 1 ? replayMatch.black_name : replayMatch.white_name} · ${
      Math.floor(curMove.i / 15) + 1
    }행 ${(curMove.i % 15) + 1}열`;
  }

  $('undo').textContent = '◀ 이전 수';
  $('undo').className = 'blue';
  $('undo').disabled = replayStep <= 0;

  $('restart').textContent = '다음 수 ▶';
  $('restart').className = 'orange';
  $('restart').disabled = replayStep >= total;

  $('change').textContent = '🏆 기록 목록';
  $('change').className = 'purple';
  $('change').disabled = false;

  $('score').innerHTML = `⚫ ${escapeHtml(replayMatch.black_name)} vs ${escapeHtml(
    replayMatch.white_name
  )} ⚪`;
}

async function place(i, computer = false) {
  if (mode === 'replay') return;
  if (mode === 'online') {
    await placeOnline(i);
    return;
  }

  if (over || $('dialog').open || board[i] || (!computer && (thinking || (mode === 'ai' && turn !== human)))) {
    return;
  }
  if (forbidden(board, i, turn)) {
    $('message').textContent = '여기는 열린 3 두 줄이 생기는 3·3 금지 자리예요.';
    return;
  }

  board[i] = turn;
  moves.push({ i, c: turn });
  tone();
  winning = winningLine(board, i, turn);

  if (winning.length) {
    over = true;
    const winner = turn;
    const index = mode === 'ai' ? (winner === human ? 0 : 1) : winner - 1;
    stats[mode][index]++;
    const text =
      mode === 'ai'
        ? winner === human
          ? '내가 이겼어요!'
          : '컴퓨터가 이겼어요!'
        : `${winner === 1 ? '검은' : '흰'} 돌이 이겼어요!`;
    $('message').textContent = text;
    tone(true);
    render();
    save();
    persistLocalMatch(winner, 'five');
    dialog(
      '한 줄 완성! 🎉',
      `<p class="victory">${winner === 1 ? '⚫' : '⚪'}</p><p style="text-align:center"><b>${escapeHtml(
        text
      )}</b><br>멋진 한판이었어요. 대국 기록이 Supabase에 저장돼요!</p>`,
      [
        ['판 살펴보기', () => {}],
        ['다시 대결', startLocal],
      ]
    );
    return;
  }

  turn = 3 - turn;
  if (!legalMoves(board, turn).length) {
    over = true;
    render();
    save();
    persistLocalMatch(0, 'draw');
    dialog(
      '무승부예요 🤝',
      '<p>더 놓을 수 있는 자리가 없어요. 다음 한판에 다시 만나요!</p>',
      [
        ['판 살펴보기', () => {}],
        ['다시 대결', startLocal],
      ]
    );
    return;
  }

  $('message').textContent = `${moves.length}번째 수 · ${Math.floor(i / 15) + 1}행 ${(i % 15) + 1}열`;
  render();
  save();
  scheduleAI();
}

function persistLocalMatch(winner, reason) {
  const myName = profile.name || '나';
  const aiLabel = `컴퓨터 (${AI_SHORT[level]})`;
  const blackName = mode === 'ai' ? (human === 1 ? myName : aiLabel) : '검은 돌';
  const whiteName = mode === 'ai' ? (human === 2 ? myName : aiLabel) : '흰 돌';

  saveMatchRecord({
    mode,
    black_name: blackName,
    white_name: whiteName,
    black_player_id: mode === 'ai' && human === 1 ? profile.id : null,
    white_player_id: mode === 'ai' && human === 2 ? profile.id : null,
    winner,
    reason,
    move_count: moves.length,
    moves,
    winning_line: winning,
    ai_level: mode === 'ai' ? level : null,
  });
}

async function placeOnline(i) {
  if (!isMyOnlineTurn() || $('dialog').open || board[i]) return;
  const myColor = onlineRole.color;
  if (forbidden(board, i, myColor)) {
    $('message').textContent = '여기는 열린 3 두 줄이 생기는 3·3 금지 자리예요.';
    return;
  }

  onlineSubmitting = true;
  const nextBoard = [...board];
  nextBoard[i] = myColor;
  const nextMoves = [...moves, { i, c: myColor }];
  const winCells = winningLine(nextBoard, i, myColor);
  const nextTurn = 3 - myColor;
  const isDraw = !winCells.length && !legalMoves(nextBoard, nextTurn).length;

  // Optimistic local feedback
  board = nextBoard;
  moves = nextMoves;
  winning = winCells;
  tone(Boolean(winCells.length));
  render();

  try {
    const res = await submitOnlineMove({
      room: onlineRoom,
      playerId: profile.id,
      index: i,
      color: myColor,
      nextMoves,
      nextTurn,
      winning: winCells,
      isDraw,
    });
    onlineSubmitting = false;
    if (res?.room) {
      applyOnlineRoomState(res.room, { fromSelf: true });
    }
    if (!res?.applied) {
      $('message').textContent = '최신 판 상태로 동기화했어요.';
    }
  } catch (err) {
    onlineSubmitting = false;
    // Restore authoritative room state
    if (onlineRoom) applyOnlineRoomState(onlineRoom);
    $('message').textContent = '착수 전송에 실패했어요. 네트워크를 확인해 주세요.';
    console.error(err);
  }
}

function applyOnlineRoomState(nextRoom, { fromSelf = false } = {}) {
  if (!nextRoom) return;
  const prevMoveCount = onlineRoom ? onlineRoom.move_count : -1;
  const prevRound = onlineRoom ? onlineRoom.round_no : -1;
  const prevStatus = onlineRoom ? onlineRoom.status : null;

  // Ignore stale snapshots from an older round or older move count within the same round
  if (
    onlineRoom &&
    onlineRoom.room_code === nextRoom.room_code &&
    nextRoom.round_no < onlineRoom.round_no
  ) {
    return;
  }

  onlineRoom = nextRoom;
  onlineRole = getPlayerRole(nextRoom, profile.id);
  moves = Array.isArray(nextRoom.moves) ? nextRoom.moves : [];
  board = rebuildBoard(moves);
  turn = nextRoom.turn || 1;
  over = nextRoom.status === 'finished' || nextRoom.status === 'abandoned';
  winning = Array.isArray(nextRoom.winning_line) ? nextRoom.winning_line : [];

  if (!fromSelf && prevRound === nextRoom.round_no && nextRoom.move_count > prevMoveCount && prevMoveCount >= 0) {
    tone(nextRoom.status === 'finished' && nextRoom.winner > 0);
  }

  if (prevStatus === 'waiting' && nextRoom.status === 'playing') {
    tone(true);
    $('message').textContent = '🎉 친구가 입장했어요! 대국을 시작합니다.';
  } else if (prevRound > 0 && nextRoom.round_no > prevRound) {
    if ($('dialog').open) $('dialog').close();
    tone(true);
    $('message').textContent = `🔥 ${nextRoom.round_no}라운드 시작! 흑·백을 바꿔서 겨뤄요.`;
  } else if (moves.length > 0 && nextRoom.status === 'playing') {
    const last = moves[moves.length - 1];
    $('message').textContent = `${moves.length}번째 수 · ${Math.floor(last.i / 15) + 1}행 ${(last.i % 15) + 1}열`;
  } else if (nextRoom.status === 'waiting') {
    $('message').textContent = '친구가 초대 링크나 로비에서 들어오기를 기다리고 있어요…';
  }

  render();

  // Handle finished dialog once per (room_code, round_no)
  if (nextRoom.status === 'finished') {
    const finishKey = `${nextRoom.room_code}:${nextRoom.round_no}`;
    if (shownFinishKey !== finishKey) {
      shownFinishKey = finishKey;
      // Defensive save (unique index guarantees no duplicates)
      saveOnlineRoomMatch(nextRoom);
      const winnerName =
        nextRoom.winner === 1
          ? nextRoom.black_name || '검은 돌'
          : nextRoom.winner === 2
          ? nextRoom.white_name || '흰 돌'
          : '무승부';
      const icon = nextRoom.winner === 1 ? '⚫' : nextRoom.winner === 2 ? '⚪' : '🤝';
      const subText =
        nextRoom.winner === 0
          ? '더 놓을 곳이 없어 무승부가 되었어요.'
          : nextRoom.finish_reason === 'resign'
          ? `${escapeHtml(winnerName)} 님이 기권승을 거뒀어요!`
          : `${escapeHtml(winnerName)} 님이 다섯 알을 완성했어요!`;
      const actions = [['판 살펴보기', () => {}]];
      if (onlineRole.color > 0) {
        actions.push(['다시 대결 신청', () => handleOnlineRematch()]);
      }
      dialog(
        nextRoom.winner === 0 ? '무승부예요 🤝' : '대국 종료! 🎉',
        `<p class="victory">${icon}</p><p style="text-align:center"><b>${subText}</b><br><small>☁️ 대국 기록이 Supabase에 자동 저장되었어요.</small></p>`,
        actions
      );
    }
  }
}

function scheduleAI() {
  if (screen !== 'game' || mode !== 'ai' || over || turn === human || timer || $('dialog').open) return;
  thinking = true;
  render();
  timer = setTimeout(() => {
    timer = null;
    const i = chooseMove(board, turn, level);
    thinking = false;
    if (i !== null) place(i, true);
    else {
      over = true;
      render();
      save();
    }
  }, 400);
}

function undoLocal() {
  cancelAI();
  if (!moves.length) return;
  const wasOver = over;
  if (wasOver && winning.length) {
    const c = board[winning[0]];
    const idx = mode === 'ai' ? (c === human ? 0 : 1) : c - 1;
    stats[mode][idx] = Math.max(0, stats[mode][idx] - 1);
  }
  let count = 1;
  if (mode === 'ai') {
    if (moves.length === 1 && moves[0].c !== human) {
      $('message').textContent = '컴퓨터의 첫 수예요. 내 돌을 놓은 뒤 무를 수 있어요.';
      scheduleAI();
      return;
    }
    count = moves.at(-1).c === human ? 1 : 2;
  }
  for (let n = 0; n < count && moves.length; n++) {
    const m = moves.pop();
    board[m.i] = 0;
    turn = m.c;
  }
  over = false;
  winning = [];
  $('message').textContent = '이전 수로 돌아왔어요. 다시 생각해 보세요.';
  render();
  save();
  scheduleAI();
}

async function handleUndoRequest() {
  if (!onlineRoom || onlineRole.color === 0 || onlineRoom.status !== 'playing') return;
  try {
    const updated = await requestOnlineUndo({ room: onlineRoom, playerId: profile.id });
    if (updated) applyOnlineRoomState(updated);
    $('message').textContent = '상대방에게 한 수 무르기를 요청했어요.';
  } catch {
    $('message').textContent = '무르기 요청에 실패했어요.';
  }
}

async function handleUndoResponse(accept) {
  if (!onlineRoom) return;
  try {
    const updated = await respondOnlineUndo({ room: onlineRoom, playerId: profile.id, accept });
    if (updated) applyOnlineRoomState(updated);
    $('message').textContent = accept ? '한 수 무르기를 수락했어요.' : '무르기 요청을 거절했어요.';
  } catch {
    $('message').textContent = '무르기 응답 처리에 실패했어요.';
  }
}

async function handleOnlineRematch() {
  if (!onlineRoom || onlineRole.color === 0 || onlineRoom.status !== 'finished') return;
  try {
    const updated = await requestOnlineRematch({ room: onlineRoom, playerId: profile.id });
    if (updated) applyOnlineRoomState(updated);
  } catch {
    $('message').textContent = '재대국 신청에 실패했어요.';
  }
}

async function handleOnlineResign() {
  if (!onlineRoom || onlineRole.color === 0 || onlineRoom.status !== 'playing') return;
  try {
    const updated = await resignOnlineRoom({ room: onlineRoom, playerId: profile.id });
    if (updated) applyOnlineRoomState(updated);
  } catch {
    $('message').textContent = '기권 처리에 실패했어요.';
  }
}

function rules() {
  dialog(
    '📖 오목 규칙',
    `<ol>
      <li>검은 돌이 먼저, 검은 돌과 흰 돌을 번갈아 놓아요.</li>
      <li>내 돌을 <b>가로·세로·대각선으로 5개 이상</b> 이으면 이겨요.</li>
      <li>돌은 칸 안이 아니라 <b>선이 만나는 곳</b>에 놓아요.</li>
      <li><b>3·3은 금지!</b> 양끝이 빈 이어진 세 돌이 두 방향에서 동시에 생기는 자리는 양쪽 모두 놓을 수 없어요. ×로 표시해요.</li>
      <li>떨어진 3이 섞인 경우와 4·3은 괜찮아요. 5개 이상 완성하는 수는 승리를 우선해요.</li>
      <li>온라인 대결에서는 상대방에게 <b>한 수 무르기 요청</b>이나 <b>다시 대결</b>을 보낼 수 있어요.</li>
    </ol>
    <p>완료된 대국은 자동으로 Supabase에 저장되며, <b>대국 기록</b>에서 기보를 다시 볼 수 있어요.</p>`
  );
}

// ===== Online Lobby =====
function ensureNickname(focusOnEmpty = true) {
  const inputVal = sanitizeNickname($('nicknameInput').value);
  if (inputVal) {
    profile = savePlayerNickname(inputVal);
    $('nicknameInput').value = profile.name;
    return profile.name;
  }
  if (profile.name) {
    $('nicknameInput').value = profile.name;
    return profile.name;
  }
  if (focusOnEmpty) {
    $('lobbyMessage').textContent = '먼저 내 닉네임을 입력해 주세요!';
    $('nicknameInput').focus();
  }
  return '';
}

async function openLobby(prefillCode = '') {
  if (onlineRoom) {
    await leaveOnlineRoomCleanup();
  }
  show('lobby');
  $('nicknameInput').value = profile.name || '';
  if (prefillCode) {
    $('roomCodeInput').value = normalizeRoomCode(prefillCode);
    $('lobbyMessage').textContent = `방 ${normalizeRoomCode(
      prefillCode
    )}에 초대되었어요! 닉네임을 적고 '코드로 입장하기'를 눌러 주세요.`;
    $('nicknameInput').focus();
  } else {
    $('lobbyMessage').textContent = '';
  }

  $('lobbyStatus').textContent = '🟡 연결 중…';
  await refreshOpenRooms();

  try {
    await subscribeLobby({
      playerId: profile.id,
      playerName: profile.name || '오목친구',
      onPresence: renderOnlineFriends,
      onRoomsChange: () => {
        clearTimeout(roomsRefreshTimer);
        roomsRefreshTimer = setTimeout(refreshOpenRooms, 250);
      },
      onStatus: (status) => {
        if (status === 'SUBSCRIBED') $('lobbyStatus').textContent = '🟢 실시간 연결됨';
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT')
          $('lobbyStatus').textContent = '🔴 연결 재시도 중…';
      },
    });
  } catch (err) {
    $('lobbyStatus').textContent = '🔴 연결 실패';
    $('lobbyMessage').textContent = 'Supabase 실시간 연결에 실패했어요. 잠시 후 다시 시도해 주세요.';
    console.error(err);
  }
}

function renderOnlineFriends(friends) {
  const list = $('onlineFriendsList');
  $('onlineCount').textContent = `${friends.length}명`;
  if (!friends.length) {
    list.innerHTML = '<span class="muted">아직 접속 중인 친구가 없어요.</span>';
    return;
  }
  list.replaceChildren(
    ...friends.map((f) => {
      const chip = document.createElement('span');
      chip.className = 'presence-chip' + (f.player_id === profile.id ? ' me' : '');
      const dot = document.createElement('span');
      dot.className = 'dot';
      const label = document.createElement('span');
      label.textContent = f.name + (f.player_id === profile.id ? ' (나)' : '');
      chip.append(dot, label);
      return chip;
    })
  );
}

async function refreshOpenRooms() {
  const container = $('openRoomsList');
  try {
    const rooms = await listOpenRooms();
    if (!rooms.length) {
      container.innerHTML =
        '<p class="muted">지금 열려 있는 방이 없어요. 위에서 <b>새 방 만들기</b>를 눌러 친구를 초대해 보세요!</p>';
      return;
    }

    container.replaceChildren(
      ...rooms.map((r) => {
        const item = document.createElement('div');
        item.className = 'room-item';

        const info = document.createElement('div');
        info.className = 'room-item-info';

        const top = document.createElement('div');
        top.className = 'room-item-top';

        const tag = document.createElement('span');
        tag.className = 'room-tag ' + (r.status === 'waiting' ? 'waiting' : 'playing');
        tag.textContent = r.status === 'waiting' ? '⏳ 대기 중' : '🔥 대결 중';

        const codeSpan = document.createElement('span');
        codeSpan.className = 'room-code-mini';
        codeSpan.textContent = r.room_code;

        const timeSpan = document.createElement('span');
        timeSpan.className = 'room-item-meta';
        timeSpan.textContent = formatRelativeTime(r.updated_at);

        top.append(tag, codeSpan, timeSpan);

        const title = document.createElement('div');
        title.className = 'room-item-title';
        const hostName = r.black_name || r.white_name || '오목친구';
        title.textContent = r.title || `${hostName} 님의 방`;

        const meta = document.createElement('div');
        meta.className = 'room-item-meta';
        if (r.status === 'waiting') {
          const seatInfo = r.black_player_id ? `⚫ ${r.black_name} (선공)` : `⚪ ${r.white_name} (후공)`;
          meta.textContent = `${seatInfo} · 친구를 기다리는 중`;
        } else {
          meta.textContent = `⚫ ${r.black_name || '검은 돌'} vs ⚪ ${r.white_name || '흰 돌'} · ${r.move_count}수 진행 중`;
        }

        info.append(top, title, meta);

        const btn = document.createElement('button');
        const isMine = r.black_player_id === profile.id || r.white_player_id === profile.id;
        btn.className = (r.status === 'waiting' || isMine ? 'green' : 'blue') + ' small-btn';
        btn.textContent = isMine ? '↩ 돌아가기' : r.status === 'waiting' ? '⚔️ 참가하기' : '👀 관전하기';
        btn.onclick = () => enterOnlineRoom(r.room_code);

        item.append(info, btn);
        return item;
      })
    );
  } catch (err) {
    container.innerHTML = '<p class="muted">열린 방 목록을 불러오지 못했어요. 새로고침을 눌러 주세요.</p>';
    console.error(err);
  }
}

async function handleCreateRoom() {
  const nick = ensureNickname(true);
  if (!nick) return;
  const btn = $('createRoomBtn');
  btn.disabled = true;
  $('lobbyMessage').textContent = '방을 만들고 있어요…';
  try {
    const room = await createRoom({
      playerId: profile.id,
      playerName: nick,
      hostColor: onlineHostColor,
      title: $('roomTitleInput').value,
    });
    $('roomTitleInput').value = '';
    await launchOnlineGame(room, { joinedNow: false });
  } catch (err) {
    $('lobbyMessage').textContent = err?.message || '방을 만들지 못했어요.';
    console.error(err);
  } finally {
    btn.disabled = false;
  }
}

async function enterOnlineRoom(rawCode) {
  const nick = ensureNickname(true);
  if (!nick) return;
  const code = normalizeRoomCode(rawCode);
  if (code.length < 4) {
    $('lobbyMessage').textContent = '올바른 방 코드를 입력해 주세요.';
    return;
  }
  $('lobbyMessage').textContent = `방 ${code}에 연결하고 있어요…`;
  try {
    const joined = await joinRoom({
      roomCode: code,
      playerId: profile.id,
      playerName: nick,
    });
    await launchOnlineGame(joined.room, { joinedNow: joined.room.status === 'playing' });
  } catch (err) {
    $('lobbyMessage').textContent = err?.message || '방에 들어가지 못했어요.';
    console.error(err);
  }
}

async function launchOnlineGame(room, { joinedNow = false } = {}) {
  cancelAI();
  mode = 'online';
  replayMatch = null;
  onlineRoom = null;
  shownFinishKey = room.status === 'finished' ? `${room.room_code}:${room.round_no}` : null;
  show('game');
  setRoomQueryParam(room.room_code);
  applyOnlineRoomState(room);

  try {
    await subscribeRoom(room.room_code, {
      playerId: profile.id,
      playerName: profile.name || '오목친구',
      broadcastRoomOnJoin: joinedNow ? room : null,
      onRoomUpdate: (updated) => applyOnlineRoomState(updated),
      onPresence: (list) => {
        onlinePresence = list;
        if (mode === 'online' && screen === 'game') renderOnlineSidebar();
      },
    });
  } catch (err) {
    $('message').textContent = '실시간 연결이 불안정해요. 잠시 후 다시 시도해 주세요.';
    console.error(err);
  }
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    $('message').textContent = successMsg;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      $('message').textContent = successMsg;
    } catch {
      $('message').textContent = `복사할 내용: ${text}`;
    }
    ta.remove();
  }
}

// ===== Match History & Replay =====
async function openHistory(tab = historyTab) {
  historyTab = tab;
  if (onlineRoom) await leaveOnlineRoomCleanup();
  show('history');
  updateHistoryTabs();
  await loadHistory();
}

function updateHistoryTabs() {
  document.querySelectorAll('[data-htab]').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.htab === historyTab);
  });
}

async function loadHistory() {
  const box = $('historyContent');
  box.innerHTML = '<p class="muted">Supabase에서 대국 기록을 불러오는 중…</p>';
  try {
    const modeFilter = historyTab === 'all' ? 'all' : 'online';
    const limit = historyTab === 'rank' ? 200 : 50;
    historyCache = await fetchMatchHistory({ mode: modeFilter, limit });
    renderHistoryContent();
  } catch (err) {
    box.innerHTML = '<p class="muted">기록을 불러오지 못했어요. 새로고침을 눌러 주세요.</p>';
    console.error(err);
  }
}

function renderHistoryContent() {
  const box = $('historyContent');
  if (historyTab === 'rank') {
    const rows = computeLeaderboard(historyCache);
    if (!rows.length) {
      box.innerHTML = '<p class="muted">아직 저장된 온라인 대결 기록이 없어요. 친구와 첫 판을 둬 보세요!</p>';
      return;
    }
    const table = document.createElement('table');
    table.className = 'rank-table';
    table.innerHTML =
      '<thead><tr><th>순위</th><th>닉네임</th><th>승</th><th>패</th><th>무</th><th>승률</th></tr></thead><tbody></tbody>';
    const tbody = table.querySelector('tbody');
    rows.slice(0, 30).forEach((r, idx) => {
      const tr = document.createElement('tr');
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : String(idx + 1);
      tr.innerHTML = `
        <td class="rank-medal">${medal}</td>
        <td><b>${escapeHtml(r.name)}</b></td>
        <td>${r.wins}</td>
        <td>${r.losses}</td>
        <td>${r.draws}</td>
        <td><b>${r.winRate}%</b></td>
      `;
      tbody.append(tr);
    });
    box.replaceChildren(table);
    return;
  }

  if (!historyCache.length) {
    box.innerHTML = '<p class="muted">아직 저장된 대국 기록이 없어요. 한 판을 마치면 자동으로 여기에 기록돼요!</p>';
    return;
  }

  const list = document.createElement('div');
  list.className = 'history-list';

  for (const m of historyCache) {
    const item = document.createElement('div');
    item.className = 'match-item';

    const main = document.createElement('div');
    main.className = 'match-main';

    const top = document.createElement('div');
    top.className = 'match-top';

    const pill = document.createElement('span');
    pill.className = 'mode-pill ' + m.mode;
    pill.textContent =
      m.mode === 'online'
        ? '🌐 온라인'
        : m.mode === 'ai'
        ? `🤖 컴퓨터 ${AI_SHORT[m.ai_level ?? 0]}`
        : '👫 짝과 대결';

    const winBadge = document.createElement('span');
    winBadge.className = 'winner-badge';
    winBadge.textContent =
      m.winner === 0
        ? '🤝 무승부'
        : m.reason === 'resign'
        ? `🏳️ ${m.winner_name} 기권승`
        : `🎉 ${m.winner_name} 승`;

    const timeSpan = document.createElement('span');
    timeSpan.className = 'match-meta';
    timeSpan.textContent = formatRelativeTime(m.played_at);

    top.append(pill, winBadge, timeSpan);

    const players = document.createElement('div');
    players.className = 'match-players';
    players.textContent = `⚫ ${m.black_name} vs ⚪ ${m.white_name}`;

    const meta = document.createElement('div');
    meta.className = 'match-meta';
    meta.textContent = `${m.move_count}수${m.room_code ? ` · 방 ${m.room_code} (${m.round_no || 1}R)` : ''}`;

    main.append(top, players, meta);

    const btn = document.createElement('button');
    btn.className = 'blue small-btn';
    btn.textContent = '▶ 기보 보기';
    btn.onclick = () => startReplay(m);

    item.append(main, btn);
    list.append(item);
  }
  box.replaceChildren(list);
}

function startReplay(match) {
  cancelAI();
  mode = 'replay';
  replayMatch = match;
  moves = Array.isArray(match.moves) ? match.moves : [];
  winning = Array.isArray(match.winning_line) ? match.winning_line : [];
  replayStep = moves.length;
  board = rebuildBoard(moves, replayStep);
  over = true;
  turn = 1;
  show('game');
  $('message').textContent = '◀ 이전 / 다음 ▶ 버튼으로 한 수씩 복기해 보세요.';
  render();
}

function setReplayStep(next) {
  if (mode !== 'replay') return;
  replayStep = Math.max(0, Math.min(moves.length, next));
  board = rebuildBoard(moves, replayStep);
  tone();
  render();
}

// ===== Event Wiring =====
$('onlineBtn').onclick = () => openLobby();
$('ai').onclick = () => {
  mode = 'ai';
  show('setup');
};
$('pvp').onclick = () => {
  mode = 'pvp';
  startLocal();
};
$('historyBtn').onclick = () => openHistory('online');
$('lobbyHistoryBtn').onclick = () => openHistory('online');
$('historyOnlineBtn').onclick = () => openLobby();
$('refreshHistoryBtn').onclick = loadHistory;
$('rules').onclick = rules;

$('humanFirst').onclick = () => {
  human = 1;
  updateFirst();
};
$('aiFirst').onclick = () => {
  human = 2;
  updateFirst();
};
function updateFirst() {
  for (const [id, on] of [
    ['humanFirst', human === 1],
    ['aiFirst', human === 2],
  ]) {
    $(id).classList.toggle('selected', on);
    $(id).setAttribute('aria-pressed', on);
  }
}

document.querySelectorAll('[data-level]').forEach((b) => {
  b.onclick = () => {
    level = Number(b.dataset.level);
    startLocal();
  };
});

$('onlineHostBlack').onclick = () => {
  onlineHostColor = 1;
  $('onlineHostBlack').classList.add('selected');
  $('onlineHostBlack').setAttribute('aria-pressed', 'true');
  $('onlineHostWhite').classList.remove('selected');
  $('onlineHostWhite').setAttribute('aria-pressed', 'false');
};
$('onlineHostWhite').onclick = () => {
  onlineHostColor = 2;
  $('onlineHostWhite').classList.add('selected');
  $('onlineHostWhite').setAttribute('aria-pressed', 'true');
  $('onlineHostBlack').classList.remove('selected');
  $('onlineHostBlack').setAttribute('aria-pressed', 'false');
};

$('saveNickBtn').onclick = () => {
  const nick = ensureNickname(true);
  if (!nick) return;
  $('lobbyMessage').textContent = `닉네임 '${nick}'이(가) 저장되었어요!`;
  updateLobbyPresence({ playerId: profile.id, playerName: nick, state: 'lobby' });
};
$('nicknameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('saveNickBtn').click();
});
$('roomCodeInput').addEventListener('input', (e) => {
  e.target.value = normalizeRoomCode(e.target.value);
});
$('roomCodeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('joinCodeBtn').click();
});

$('createRoomBtn').onclick = handleCreateRoom;
$('joinCodeBtn').onclick = () => enterOnlineRoom($('roomCodeInput').value);
$('refreshRoomsBtn').onclick = refreshOpenRooms;

$('copyLinkBtn').onclick = () => {
  if (!onlineRoom) return;
  const link = `${location.origin}${location.pathname}?room=${onlineRoom.room_code}`;
  copyText(link, '🔗 초대 링크를 복사했어요! 친구에게 보내 보세요.');
};
$('copyCodeBtn').onclick = () => {
  if (!onlineRoom) return;
  copyText(onlineRoom.room_code, `📋 방 코드 ${onlineRoom.room_code}을(를) 복사했어요!`);
};

document.querySelectorAll('[data-htab]').forEach((btn) => {
  btn.onclick = () => {
    historyTab = btn.dataset.htab;
    updateHistoryTabs();
    loadHistory();
  };
});

$('replayFirst').onclick = () => setReplayStep(0);
$('replayPrev').onclick = () => setReplayStep(replayStep - 1);
$('replayNext').onclick = () => setReplayStep(replayStep + 1);
$('replayLast').onclick = () => setReplayStep(moves.length);

document.querySelectorAll('[data-home]').forEach((b) => {
  b.onclick = async () => {
    if (screen === 'game' && (mode === 'ai' || mode === 'pvp')) {
      session = { mode, level, human, moves: structuredClone(moves), over, winning };
      save();
    }
    if (mode === 'online' && onlineRoom) {
      await leaveOnlineRoomCleanup();
    }
    show('home');
  };
});

$('undo').onclick = () => {
  if (mode === 'replay') {
    setReplayStep(replayStep - 1);
  } else if (mode === 'online') {
    handleUndoRequest();
  } else {
    undoLocal();
  }
};

$('restart').onclick = () => {
  if (mode === 'replay') {
    setReplayStep(replayStep + 1);
  } else if (mode === 'online') {
    if (onlineRoom?.status === 'finished') {
      handleOnlineRematch();
    } else if (onlineRoom?.status === 'playing' && onlineRole.color > 0) {
      dialog('정말 기권할까요?', '<p>기권하면 상대방의 승리로 기록되고 대국이 종료돼요.</p>', [
        ['계속 두기', () => {}],
        ['기권하기', handleOnlineResign],
      ]);
    }
  } else {
    dialog('다시 시작할까요?', '<p>현재 판을 비우고 새로 시작해요. 승패 기록은 유지돼요.</p>', [
      ['계속 두기', () => {}],
      ['다시 시작', startLocal],
    ]);
  }
};

$('change').onclick = async () => {
  if (mode === 'replay') {
    await openHistory(historyTab);
    return;
  }
  if (mode === 'online') {
    await openLobby();
    return;
  }
  if (mode === 'pvp') {
    rules();
    return;
  }
  session = { mode, level, human, moves: structuredClone(moves), over, winning };
  save();
  show('setup');
};

$('showForbidden').onchange = render;

function soundButton() {
  $('sound').textContent = sound ? '🔊' : '🔇';
  $('sound').setAttribute('aria-label', sound ? '효과음 끄기' : '효과음 켜기');
  $('sound').setAttribute('aria-pressed', sound);
}
$('sound').onclick = () => {
  sound = !sound;
  soundButton();
  save();
  if (sound) tone();
};

// Reconcile online room on tab wake-up
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && screen === 'game' && mode === 'online' && onlineRoom) {
    try {
      const latest = await fetchRoomByCode(onlineRoom.room_code);
      if (latest) applyOnlineRoomState(latest);
    } catch {}
  }
});

// Clean up waiting room if host closes the tab
window.addEventListener('beforeunload', () => {
  if (onlineRoom && onlineRoom.status === 'waiting' && onlineRoom.host_player_id === profile.id) {
    cancelWaitingRoom({ room: onlineRoom, playerId: profile.id });
  }
});

soundButton();
renderContinue();

// Handle invite deep link (?room=CODE)
const inviteCode = normalizeRoomCode(new URLSearchParams(location.search).get('room'));
if (inviteCode.length >= 4) {
  if (profile.name) {
    enterOnlineRoom(inviteCode);
  } else {
    openLobby(inviteCode);
  }
}
