import { fresh, winningLine, forbidden, chooseMove, legalMoves } from './engine.js';
import {
  sanitizeNickname,
  getPlayerRole,
  rebuildBoard,
  computeLeaderboard,
  formatRelativeTime,
  filterVisibleRoster,
  groupRosterByMatch,
} from './online-helpers.js';
import { gameBadge, getGame, seatInfo, GAME_ORDER } from './games.js';
import * as chess from './chess.js';
import * as janggi from './janggi.js';
import * as yut from './yut.js';
import { choosePieceMove, chooseYutAction } from './piece-ai.js';
import { ensureArtDefs, chessPieceSVG, janggiPieceSVG, yutStickHTML } from './piece-art.js';

ensureArtDefs();
import {
  getPlayerProfile,
  savePlayerNickname,
  fetchOnlineSettings,
  checkTeacherSession,
  teacherLogin,
  teacherLogout,
  teacherUpdateSettings,
  teacherChangePin,
  teacherCloseRoom,
  teacherCloseAllRooms,
  teacherDeleteMatch,
  ensureLobbySubscription,
  updateLobbyPresence,
  unsubscribeLobby,
  fetchPendingInvites,
  sendMatchInvite,
  cancelMatchInvite,
  declineMatchInvite,
  acceptMatchInvite,
  listActiveRooms,
  fetchRoomByCode,
  fetchMyActiveRoom,
  subscribeRoom,
  unsubscribeRoom,
  submitOnlineMove,
  yutThrowRoom,
  yutMoveRoom,
  resignOnlineRoom,
  exitOnlineRoom,
  requestOnlineUndo,
  respondOnlineUndo,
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
let localGame = 'omok'; // game picked on the setup screen for computer / pair play
let session = null;
let screen = 'home';
let winning = [];
let gameType = 'omok'; // game shown on the board: 'omok' | 'chess' | 'janggi'
// Chess and janggi share one "move a piece" screen; gameRules() gives the current game's rules module
const PIECE_GAMES = ['chess', 'janggi'];
const isPieceGame = (type = gameType) => PIECE_GAMES.includes(type);
const gameRules = (type = gameType) => (type === 'janggi' ? janggi : chess);
let pieceState = chess.initialState();
let pieceSelected = null;
let pieceFlip = false; // black player sees the board from black's side

// Online Arena & Teacher state
let profile = getPlayerProfile();
let onlineSettings = {
  online_enabled: false,
  allow_student_rooms: false,
  arena_title: '우리 반 오목 대국장',
  pin_changed: true,
};
let isTeacher = false;
let teacherVisible = false; // Default hidden from students until teacher opts in
let lobbyVisit = 0;
let lobbyFriends = [];
let activeMatches = [];
let pendingInvites = [];
let rosterFilter = 'all'; // 'all' | 'waiting' | 'playing'
let onlineRoom = null;
let onlineRole = { color: 0, role: 'spectator' };
let onlinePresence = [];
let onlineSubmitting = false;
let shownFinishKey = null;
let exitingRoom = false;
let roomsRefreshTimer = null;
let invitesRefreshTimer = null;
// Rooms this device already left: the lobby safety net never pulls the player back into them
const leftRoomCodes = new Set();
let autoJoinInFlight = false;
let invitesSignature = '';
let matchesSignature = '';
const LOBBY_POLL_MS = 5000;
const INVITE_GAME_KEY = 'gomoku-friends-invite-game';
let inviteGame = (() => {
  try {
    const saved = localStorage.getItem(INVITE_GAME_KEY);
    return GAME_ORDER.includes(saved) ? saved : 'omok';
  } catch {
    return 'omok';
  }
})();

// History & Replay state
let historyTab = 'online';
let historyCache = [];
let replayMatch = null;
let replayStep = 0;
let rankGame = 'omok';
let historyRequest = 0;

try {
  const saved = JSON.parse(localStorage.getItem('gomoku-friends-v1'));
  if (saved) {
    stats = saved.stats ?? stats;
    sound = saved.sound !== false;
    if (saved.session?.moves?.length && !saved.session.over) session = saved.session;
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
    if (screen === 'game' && isLocal()) {
      session = moves.length && !over ? { mode, level, human, moves: moves.slice(), gameType } : null;
    }
    localStorage.setItem('gomoku-friends-v1', JSON.stringify({ stats, sound, session }));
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

// Short wooden knock when a yut stick lands
function clack() {
  if (!sound) return;
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.connect(gain).connect(audio.destination);
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320 + Math.random() * 120, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.07);
    gain.gain.setValueAtTime(0.09, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    osc.start(t);
    osc.stop(t + 0.09);
  } catch {}
}

function cancelAI() {
  clearTimeout(timer);
  timer = null;
  thinking = false;
}

function show(id) {
  const changed = screen !== id;
  cancelAI();
  screen = id;
  for (const name of ['home', 'setup', 'lobby', 'game', 'history']) {
    $(name).hidden = name !== id;
  }
  if (id === 'home') renderContinue();
  if (id === 'setup') updateSetup();

  const stayingInOnlineArena = id === 'lobby' || (id === 'game' && mode === 'online');
  if (!stayingInOnlineArena) {
    lobbyVisit++;
    unsubscribeLobby();
    clearTimeout(roomsRefreshTimer);
    clearTimeout(invitesRefreshTimer);
  }
  if (id !== 'game' && onlineRoom) {
    cleanupRoomLocalState();
  }
  if (changed) {
    window.scrollTo(0, 0);
    const heading = $(id).querySelector('h1, h2');
    heading.tabIndex = -1;
    requestAnimationFrame(() => {
      if (screen === id && !$('dialog').open && !$(id).contains(document.activeElement)) {
        heading.focus({ preventScroll: true });
      }
    });
  }
}

async function cleanupRoomLocalState() {
  if (onlineRoom?.room_code) leftRoomCodes.add(onlineRoom.room_code);
  onlineRoom = null;
  onlineRole = { color: 0, role: 'spectator' };
  onlinePresence = [];
  onlineSubmitting = false;
  shownFinishKey = null;
  await unsubscribeRoom();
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
        const keepOpen = fn?.();
        if (keepOpen === false) return;
        $('dialog').close();
        scheduleAI();
      };
      return b;
    })
  );
  if (!$('dialog').open) $('dialog').showModal();
}

$('dialog').addEventListener('cancel', () => setTimeout(scheduleAI, 0));

function renderContinue() {
  $('continue').hidden = !session;
}

function restore() {
  if (!session) return;
  const s = session;
  mode = s.mode;
  gameType = s.gameType || 'omok';
  localGame = gameType;
  level = s.level;
  human = s.human;
  moves = s.moves.slice();
  over = false;
  winning = [];
  board = fresh();
  resetLocalGameState();
  if (gameType === 'omok') {
    for (const m of moves) board[m.i] = m.c;
    turn = (moves.length % 2) + 1;
  }
  show('game');
  $('message').textContent = '지난 대국을 이어서 할 수 있어요.';
  render();
  scheduleAI();
}

// Chess / janggi / yut state rebuilt from `moves` for computer and pair play
function resetLocalGameState() {
  pieceSelected = null;
  yutSelected = null;
  yutShownThrow = moves.map((m) => m?.k).lastIndexOf('t');
  yutAnimUntil = 0;
  pieceFlip = isPieceGame() && mode === 'ai' && human === 2;
  if (isPieceGame()) pieceState = gameRules().replay(moves);
  if (gameType === 'yut') yutState = yut.replay(moves);
}

const isLocal = () => mode === 'ai' || mode === 'pvp';

// Seat whose turn it is in a computer / pair game
function localTurnSeat() {
  if (isPieceGame()) return gameRules().sideSeat(pieceState.turn);
  if (gameType === 'yut') return yutState.turn;
  return turn;
}

function localCanAct() {
  return isLocal() && screen === 'game' && !over && !thinking && (mode === 'pvp' || localTurnSeat() === human);
}

// Seat the person at this device is moving for right now
const actingSeat = () => (mode === 'online' ? onlineRole.color : localTurnSeat());

function statsKey() {
  const key = gameType === 'omok' ? mode : `${mode}:${gameType}`;
  stats[key] ??= [0, 0];
  return key;
}

function localNames() {
  const me = profile.name || '나';
  if (mode === 'ai') return { [human]: me, [3 - human]: `컴퓨터 (${AI_SHORT[level]})` };
  return { 1: seatInfo(gameType, 1).name, 2: seatInfo(gameType, 2).name };
}

function placeLocalPiece(move) {
  const seat = localTurnSeat();
  const next = gameRules().applyMove(pieceState, move);
  const status = gameRules().gameStatus(next);
  pieceSelected = null;
  pieceState = next;
  moves = [...moves, gameRules().toStoredMove(move, seat)];
  tone(status.reason === 'checkmate');
  $('message').textContent = pieceMoveMessage(moves);
  if (status.over) {
    finishLocal(status.winner ? gameRules().sideSeat(status.winner) : 0, status.reason);
    return;
  }
  render();
  save();
  scheduleAI();
}

function localYutAppend(entry) {
  const seat = yutState.turn;
  moves = [...moves, { ...entry, c: seat }];
  yutState = yut.replay(moves);
  if (entry.k === 't') tone();
  $('message').textContent = yutEntryMessage(moves);
  if (yutState.winner) {
    finishLocal(yutState.winner, 'goal');
    return;
  }
  render();
  save();
  scheduleAI();
}

function localResultText(winner, reason) {
  const lead =
    reason === 'checkmate'
      ? gameType === 'janggi'
        ? '외통! '
        : '체크메이트! '
      : reason === 'score'
      ? `${janggi.MOVE_LIMIT}수가 지나 점수로 `
      : reason === 'goal'
      ? '말 4개가 모두 들어왔어요! '
      : '';
  if (!winner) {
    const why = gameRules()?.DRAW_REASON_TEXT?.[reason];
    return why ? `무승부예요. (${why})` : '무승부예요.';
  }
  if (mode === 'ai') return lead + (winner === human ? '내가 이겼어요!' : '컴퓨터가 이겼어요!');
  return `${lead}${seatInfo(gameType, winner).name} 승리!`;
}

// End of a chess / janggi / yut game against the computer or a partner
function finishLocal(winner, reason) {
  over = true;
  if (winner) {
    const idx = mode === 'ai' ? (winner === human ? 0 : 1) : winner - 1;
    stats[statsKey()][idx]++;
  }
  const text = localResultText(winner, reason);
  $('message').textContent = text;
  if (winner) tone(true);
  render();
  save();
  persistLocalMatch(winner, reason);
  dialog(
    winner ? '대국 끝! 🎉' : '무승부예요 🤝',
    `<p class="victory">${winner ? seatInfo(gameType, winner).icon : '🤝'}</p><p style="text-align:center"><b>${escapeHtml(
      text
    )}</b><br>멋진 한판이었어요. 대국 기록이 Supabase에 저장돼요!</p>`,
    [
      ['판 살펴보기', () => {}],
      ['다시 대결', startLocal],
    ]
  );
}

function startLocal() {
  cancelAI();
  gameType = localGame;
  onlineRoom = null;
  replayMatch = null;
  board = fresh();
  moves = [];
  turn = 1;
  over = false;
  winning = [];
  session = null;
  resetLocalGameState();
  show('game');
  $('message').textContent = '좋은 한판, 시작해 볼까요?';
  render();
  save();
  scheduleAI();
}

function enableBoardKeyboard(cells, columns, initial) {
  let current = cells[initial];
  for (const [i, cell] of cells.entries()) {
    cell.tabIndex = cell === current ? 0 : -1;
    cell.onfocus = () => {
      current.tabIndex = -1;
      cell.tabIndex = 0;
      current = cell;
    };
    cell.onkeydown = (event) => {
      const step = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = i + step;
      if (Math.abs(step) === 1 && Math.floor(next / columns) !== Math.floor(i / columns)) return;
      cells[next]?.focus();
    };
  }
}

// Build 15x15 board
const cells = Array.from({ length: 225 }, (_, i) => {
  const b = document.createElement('button');
  b.className = 'cell';
  b.setAttribute('role', 'gridcell');
  b.dataset.index = i;
  b.onclick = () => place(i);
  return b;
});
enableBoardKeyboard(cells, 15, 112);
$('board').append(...cells);

// ===== Chess board =====
const chessCells = Array.from({ length: 64 }, (_, d) => {
  const b = document.createElement('button');
  b.className = 'chess-cell';
  b.setAttribute('role', 'gridcell');
  b.onclick = () => onPieceCellClick(pieceFlip ? 63 - d : d);
  return b;
});
enableBoardKeyboard(chessCells, 8, 52);
$('chessBoard').append(...chessCells);

// ===== Janggi board (9 x 10 intersections) =====
// Lines are drawn once in SVG; each intersection is a button laid over it.
{
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 9 10');
  svg.setAttribute('class', 'janggi-lines');
  // stretch with the grid so every line passes through the middle of a cell
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const top of [0, 7]) {
    const palace = document.createElementNS(NS, 'rect');
    palace.setAttribute('x', '3.22');
    palace.setAttribute('y', top + 0.22);
    palace.setAttribute('width', '2.56');
    palace.setAttribute('height', '2.56');
    palace.setAttribute('rx', '0.26');
    palace.setAttribute('class', `janggi-palace ${top === 0 ? 'palace-top' : 'palace-bottom'}`);
    svg.append(palace);
  }
  const line = (x1, y1, x2, y2) => {
    const l = document.createElementNS(NS, 'line');
    Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => l.setAttribute(k, v + 0.5));
    svg.append(l);
  };
  for (let r = 0; r < 10; r++) line(0, r, 8, r);
  for (let c = 0; c < 9; c++) line(c, 0, c, 9);
  for (const top of [0, 7]) {
    line(3, top, 5, top + 2);
    line(5, top, 3, top + 2);
  }
  $('janggiBoard').append(svg);
}
const janggiCells = Array.from({ length: 90 }, (_, d) => {
  const b = document.createElement('button');
  b.className = 'janggi-cell';
  b.setAttribute('role', 'gridcell');
  b.onclick = () => onPieceCellClick(pieceFlip ? 89 - d : d);
  return b;
});
enableBoardKeyboard(janggiCells, 9, 76);
$('janggiBoard').append(...janggiCells);

function renderJanggiBoard() {
  const st = pieceState;
  const canMove = myPieceTurn();
  const targets = new Set();
  if (canMove && pieceSelected != null) {
    for (const m of janggi.legalMovesFrom(st, pieceSelected)) targets.add(m.to);
  }
  const checkSq = janggi.isInCheck(st) ? janggi.findKing(st.board, st.turn) : -1;
  const last = st.lastMove;
  $('janggiBoard').classList.toggle('flipped', pieceFlip);

  janggiCells.forEach((b, d) => {
    const sq = pieceFlip ? 89 - d : d;
    const piece = st.board[sq];
    b.className = 'janggi-cell';
    b.classList.toggle('selected', sq === pieceSelected);
    b.classList.toggle('target', targets.has(sq) && !piece);
    b.classList.toggle('capture', targets.has(sq) && Boolean(piece));
    b.classList.toggle('last', Boolean(last && (last.from === sq || last.to === sq)));
    b.classList.toggle('check', sq === checkSq);
    b.replaceChildren();
    if (piece) {
      const s = document.createElement('span');
      const size = piece[1] === 'K' ? 'big' : piece[1] === 'A' || piece[1] === 'P' ? 'small' : 'mid';
      s.className = `janggi-piece ${piece[0] === 'c' ? 'cho' : 'han'} ${size}`;
      s.innerHTML = janggiPieceSVG(piece[0], janggi.pieceLabel(piece));
      b.append(s);
    }
    const pieceText = piece ? `${janggi.SIDE_NAMES[piece[0]]} ${janggi.pieceName(piece)}` : '빈 자리';
    b.setAttribute('aria-label', `${janggi.squareName(sq)} ${pieceText}`);
    const usable = canMove && (targets.has(sq) || (piece && piece[0] === st.turn));
    b.setAttribute('aria-disabled', String(!usable));
  });
}

// ===== Yut-nori board =====
let yutState = yut.replay([]);
let yutSelected = null; // result chosen to move with
let yutShownThrow = -1; // index of the last throw already animated
const YUT_PAD = 13;
const yutPct = (v) => `${((v + YUT_PAD) / (100 + YUT_PAD * 2)) * 100}%`;
{
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `${-YUT_PAD} ${-YUT_PAD} ${100 + YUT_PAD * 2} ${100 + YUT_PAD * 2}`);
  svg.setAttribute('class', 'yut-lines');
  svg.setAttribute('aria-hidden', 'true');
  const el = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
    svg.append(e);
    return e;
  };
  el('rect', { x: 0, y: 0, width: 100, height: 100, class: 'yut-edge' });
  el('line', { x1: 100, y1: 0, x2: 0, y2: 100, class: 'yut-shortcut' });
  el('line', { x1: 0, y1: 0, x2: 100, y2: 100, class: 'yut-shortcut' });
  el('path', { d: 'M97 90l3-4 3 4z', class: 'yut-direction' });
  for (const [s, [x, y]] of Object.entries(yut.STATION_XY)) {
    const station = Number(s);
    const major = yut.BIG_STATIONS.includes(station);
    const type = station === 0 ? 'start' : major ? 'landmark' : station >= 20 ? 'inner' : 'outer';
    el('circle', { cx: x, cy: y, r: major ? 5.4 : 3.4, class: `yut-spot ${type}` });
  }
  const start = yut.STATION_XY[0];
  const label = el('text', { x: start[0] + 4, y: start[1] + 11, class: 'yut-start-label' });
  label.textContent = '출발 · 도착';
  $('yutBoard').append(svg);
}
const yutPreview = document.createElement('div');
yutPreview.className = 'yut-preview';
yutPreview.hidden = true;
$('yutBoard').append(yutPreview);

const yutPanel = $('yutPanel');
yutPanel.innerHTML = `
  <div class="yut-throw">
    <div class="yut-sticks" aria-hidden="true">${[0, 1, 2, 3].map((i) => yutStickHTML(i === 0)).join('')}</div>
    <b class="yut-result" aria-live="polite"></b>
    <button class="yut-throw-btn gold" type="button">🎲 윷 던지기</button>
  </div>
  <div class="yut-choices" role="group" aria-label="쓸 결과 고르기"></div>
  <div class="yut-side" data-seat="1"></div>
  <div class="yut-side" data-seat="2"></div>`;
yutPanel.querySelector('.yut-throw-btn').onclick = () => yutThrowNow();

function myYutTurn() {
  if (isLocal()) return gameType === 'yut' && localCanAct();
  return mode === 'online' && gameType === 'yut' && isMyOnlineTurn() && yutState.turn === onlineRole.color;
}

let yutAnimUntil = 0; // sticks are in the air until this time
const yutAnimating = () => performance.now() < yutAnimUntil;

function yutMovable() {
  if (!myYutTurn() || !yutSelected || yutAnimating()) return [];
  const seat = actingSeat();
  const info = yut.turnInfo(moves, seat);
  return info.canMove ? yut.movablePieces(yutState.pieces, seat, yutSelected) : [];
}

function showYutPreview(seat, p) {
  const pc = yutState.pieces[seat][p];
  const dest = yut.destination(pc, yutSelected);
  if (!dest) return;
  yutPreview.hidden = false;
  if (dest.done) {
    const [x, y] = yut.STATION_XY[0];
    yutPreview.style.left = yutPct(x - 9);
    yutPreview.style.top = yutPct(y - 9);
    yutPreview.textContent = '도착!';
  } else {
    const [x, y] = yut.STATION_XY[yut.PATHS[dest.path][dest.idx === 0 && dest.path === 'A' ? 20 : dest.idx]];
    yutPreview.style.left = yutPct(x);
    yutPreview.style.top = yutPct(y);
    yutPreview.textContent = '';
  }
}

// Where each stick ends up: flat side up or round back up, with a small tilt
function stickPose(idx, i, flat) {
  const tilt = ((idx * 37 + i * 53) % 25) - 12;
  const dx = ((idx * 13 + i * 29) % 11) - 5;
  return { tilt, dx, fin: flat ? 0 : 180 };
}

function setStickPose(lastThrow, idx, animate) {
  const sticks = yutPanel.querySelectorAll('.yut-stick');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let longest = 0;
  sticks.forEach((el, i) => {
    const flat = lastThrow ? Boolean(lastThrow.s?.[i]) : false;
    const { tilt, dx, fin } = lastThrow ? stickPose(idx, i, flat) : { tilt: 0, dx: 0, fin: 180 };
    el.style.transform = `translate(${dx}px,0) rotateZ(${tilt}deg) rotateY(${fin}deg)`;
    if (!animate || reduce || !el.animate) return;
    const turns = 2 + ((idx + i) % 3);
    const spin = turns * 360 + fin;
    const duration = 1150 + i * 90;
    longest = Math.max(longest, duration);
    el.animate(
      [
        { transform: 'translate(0,0) rotateZ(0deg) rotateY(0deg)' },
        { transform: `translate(${dx / 2}px,-96px) rotateZ(${dx * 9}deg) rotateY(${spin / 2}deg)`, offset: 0.42, easing: 'ease-in' },
        { transform: `translate(${dx}px,0) rotateZ(${tilt}deg) rotateY(${spin - 120}deg)`, offset: 0.76, easing: 'ease-out' },
        { transform: `translate(${dx}px,-13px) rotateZ(${tilt}deg) rotateY(${spin - 30}deg)`, offset: 0.88, easing: 'ease-in' },
        { transform: `translate(${dx}px,0) rotateZ(${tilt}deg) rotateY(${spin}deg)` },
      ],
      { duration, easing: 'linear' }
    );
    setTimeout(() => clack(), duration * 0.76);
  });
  if (longest) {
    yutAnimUntil = performance.now() + longest;
    setTimeout(() => {
      const box = yutPanel.querySelector('.yut-throw');
      box.classList.remove('thrown');
      void box.offsetWidth;
      box.classList.add('thrown');
      render();
    }, longest + 30);
  }
}

function renderYutBoard() {
  // A new throw: keep moves locked until the sticks have landed
  const shownLog = mode === 'replay' ? moves.slice(0, replayStep) : moves;
  const newest = shownLog.map((m) => m?.k).lastIndexOf('t');
  if (newest >= 0 && newest !== yutShownThrow && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    yutAnimUntil = performance.now() + 1500;
  }
  const st = yutState;
  const viewer =
    mode === 'online' ? onlineRole?.color || 0 : mode === 'ai' ? human : mode === 'pvp' ? yutState.turn : 0;
  const myTurn = myYutTurn();
  const info = myTurn ? yut.turnInfo(moves, viewer) : null;
  if (!info || !info.unused.includes(yutSelected)) yutSelected = info?.unused[0] || null;
  const movable = yutMovable();
  yutPreview.hidden = true;

  // pieces on the board, one token per stack
  $('yutBoard').querySelectorAll('.yut-token').forEach((t) => t.remove());
  for (const seat of [1, 2]) {
    const groups = new Map();
    st.pieces[seat].forEach((pc, i) => {
      const s = yut.stationOf(pc);
      if (s == null) return;
      if (!groups.has(s)) groups.set(s, []);
      groups.get(s).push(i);
    });
    for (const [s, group] of groups) {
      const [x, y] = yut.STATION_XY[s];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `yut-token seat${seat}`;
      b.style.left = yutPct(x);
      b.style.top = yutPct(y);
      b.textContent = group.length > 1 ? `×${group.length}` : '';
      const pick = seat === viewer ? group.find((i) => movable.includes(i)) : undefined;
      const last = st.lastMove && !st.lastMove.dest.done && yut.PATHS[st.lastMove.dest.path][st.lastMove.dest.idx] === s;
      b.classList.toggle('last', Boolean(last));
      b.classList.toggle('can-move', pick !== undefined);
      b.setAttribute('aria-label', `${seatInfo('yut', seat).name} ${group.length}개`);
      b.setAttribute('aria-disabled', String(pick === undefined));
      b.tabIndex = pick === undefined ? -1 : 0;
      if (pick !== undefined) {
        b.onclick = () => yutMoveNow(pick);
        b.onmouseenter = b.onfocus = () => showYutPreview(seat, pick);
        b.onmouseleave = b.onblur = () => (yutPreview.hidden = true);
      }
      $('yutBoard').append(b);
    }
  }

  // each side: waiting pieces, finished pieces
  for (const seat of [1, 2]) {
    const box = yutPanel.querySelector(`.yut-side[data-seat="${seat}"]`);
    const pcs = st.pieces[seat];
    const home = pcs.filter((pc) => pc.home).length;
    const done = pcs.filter((pc) => pc.done).length;
    const name = yutNames()[seat];
    box.replaceChildren();
    const title = document.createElement('span');
    title.className = 'yut-side-name';
    title.textContent = `${seatInfo('yut', seat).icon} ${name || seatInfo('yut', seat).name}${seat === viewer && mode !== 'pvp' && name !== '나' ? ' (나)' : ''}`;
    const wait = document.createElement('span');
    wait.className = 'yut-home';
    wait.innerHTML = `대기 ${`<i class="dot seat${seat}"></i>`.repeat(home) || '없음'}`;
    const fin = document.createElement('span');
    fin.className = 'yut-done';
    fin.textContent = `도착 ${done}/${yut.PIECES}`;
    box.append(title, wait, fin);
    const homePick = seat === viewer ? pcs.findIndex((pc, i) => pc.home && movable.includes(i)) : -1;
    if (homePick >= 0) {
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'yut-new orange';
      go.textContent = `🐴 새 말 출발 (${yut.RESULT_NAMES[yutSelected]})`;
      go.onclick = () => yutMoveNow(homePick);
      go.onmouseenter = go.onfocus = () => showYutPreview(seat, homePick);
      go.onmouseleave = go.onblur = () => (yutPreview.hidden = true);
      box.append(go);
    }
  }

  // last throw
  const log = mode === 'replay' ? moves.slice(0, replayStep) : moves;
  let lastThrowAt = -1;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i]?.k === 't') {
      lastThrowAt = i;
      break;
    }
  }
  const lastThrow = log[lastThrowAt];
  const resultEl = yutPanel.querySelector('.yut-result');
  resultEl.textContent = lastThrow ? `${yut.RESULT_NAMES[lastThrow.r]}!` : '';
  const fresh = lastThrowAt !== yutShownThrow && lastThrowAt >= 0;
  if (fresh) yutShownThrow = lastThrowAt;
  setStickPose(lastThrow, lastThrowAt, fresh);
  resultEl.classList.toggle('wait', yutAnimating());

  const throwBtn = yutPanel.querySelector('.yut-throw-btn');
  throwBtn.hidden = mode === 'replay' || (mode === 'online' && viewer === 0);
  throwBtn.disabled = !info || !info.canThrow || onlineSubmitting || yutAnimating();
  throwBtn.textContent = info && !info.mustThrow && info.canThrow ? '🎲 한 번 더 던지기' : '🎲 윷 던지기';

  // results waiting to be used
  const choices = yutPanel.querySelector('.yut-choices');
  choices.replaceChildren();
  if (info && info.unused.length && !yutAnimating()) {
    const label = document.createElement('span');
    label.className = 'yut-choices-label';
    label.textContent = info.canMove ? '쓸 결과:' : '모은 결과:';
    choices.append(label);
    info.unused.forEach((r, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'yut-chip';
      b.textContent = yut.RESULT_NAMES[r];
      const on = r === yutSelected && info.unused.indexOf(r) === k;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', String(on));
      b.disabled = !info.canMove;
      b.onclick = () => {
        yutSelected = r;
        render();
      };
      choices.append(b);
    });
    if (info.canMove && !movable.length) {
      const pass = document.createElement('button');
      pass.type = 'button';
      pass.className = 'yut-pass taupe';
      pass.textContent = `${yut.RESULT_NAMES[yutSelected]} 넘기기 (움직일 말이 없어요)`;
      pass.onclick = () => yutSend({ k: 'x', r: yutSelected });
      choices.append(pass);
    }
  }
}

async function yutThrowNow() {
  if (!myYutTurn() || onlineSubmitting) return;
  if (isLocal()) {
    localYutAppend({ k: 't', ...yut.throwSticks() });
    return;
  }
  onlineSubmitting = true;
  render();
  try {
    const res = await yutThrowRoom(onlineRoom);
    onlineSubmitting = false;
    if (res?.room) applyOnlineRoomState(res.room, { fromSelf: true });
  } catch (err) {
    onlineSubmitting = false;
    if (onlineRoom) applyOnlineRoomState(onlineRoom);
    $('message').textContent = err?.message || '윷 던지기에 실패했어요. 네트워크를 확인해 주세요.';
    console.error(err);
  }
}

function yutMoveNow(p) {
  const seat = actingSeat();
  const res = yut.movePiece(yutState.pieces, seat, p, yutSelected);
  if (!res) return;
  const win = yut.doneCount(res.pieces, seat) === yut.PIECES;
  yutSend({ k: 'm', r: yutSelected, p, cap: res.captured > 0 }, win ? 'win' : null);
  if (res.captured) tone(true);
}

async function yutSend(move, result = null) {
  if (!myYutTurn() || onlineSubmitting) return;
  if (isLocal()) {
    localYutAppend(move);
    return;
  }
  onlineSubmitting = true;
  render();
  try {
    const res = await yutMoveRoom(onlineRoom, move, result);
    onlineSubmitting = false;
    if (res?.room) applyOnlineRoomState(res.room, { fromSelf: true });
    if (!res?.applied) $('message').textContent = '최신 판 상태로 동기화했어요.';
  } catch (err) {
    onlineSubmitting = false;
    if (onlineRoom) applyOnlineRoomState(onlineRoom);
    $('message').textContent = '말 옮기기에 실패했어요. 네트워크를 확인해 주세요.';
    console.error(err);
  }
}

function yutNames() {
  if (isLocal()) return localNames();
  const src = mode === 'replay' ? replayMatch : onlineRoom;
  return { 1: src?.black_name, 2: src?.white_name };
}

function yutEntryMessage(allMoves, count = allMoves.length) {
  const e = allMoves[count - 1];
  if (!e) return '';
  return `${yutNames()[e.c] || seatInfo('yut', e.c).name} · ${yut.describeEntry(e)}`;
}

function myPieceTurn() {
  if (isLocal()) return isPieceGame() && localCanAct();
  return (
    mode === 'online' &&
    isPieceGame() &&
    isMyOnlineTurn() &&
    pieceState.turn === gameRules().seatSide(onlineRole.color)
  );
}

function renderChessBoard() {
  const st = pieceState;
  const canMove = myPieceTurn();
  const targets = new Map();
  if (canMove && pieceSelected != null) {
    for (const m of gameRules().legalMovesFrom(st, pieceSelected)) targets.set(m.to, m);
  }
  const checkSq = gameRules().isInCheck(st) ? gameRules().findKing(st.board, st.turn) : -1;
  const last = st.lastMove;

  chessCells.forEach((b, d) => {
    const sq = pieceFlip ? 63 - d : d;
    const r = Math.floor(sq / 8);
    const c = sq % 8;
    const piece = st.board[sq];
    b.className = 'chess-cell ' + ((r + c) % 2 ? 'dark' : 'light');
    b.classList.toggle('selected', sq === pieceSelected);
    b.classList.toggle('target', targets.has(sq) && !piece);
    b.classList.toggle('capture', targets.has(sq) && Boolean(piece));
    b.classList.toggle('last', Boolean(last && (last.from === sq || last.to === sq)));
    b.classList.toggle('check', sq === checkSq);
    b.replaceChildren();
    if (piece) {
      const s = document.createElement('span');
      s.className = 'chess-piece ' + (piece[0] === 'w' ? 'white' : 'black');
      s.innerHTML = chessPieceSVG(piece[0], piece[1]);
      b.append(s);
    }
    if (d % 8 === 0) {
      const s = document.createElement('span');
      s.className = 'coord rank';
      s.textContent = String(8 - r);
      b.append(s);
    }
    if (d >= 56) {
      const s = document.createElement('span');
      s.className = 'coord file';
      s.textContent = gameRules().FILES[c];
      b.append(s);
    }
    const pieceText = piece ? `${piece[0] === 'w' ? '흰' : '검은'} ${gameRules().PIECE_NAMES[piece[1]]}` : '빈 칸';
    b.setAttribute('aria-label', `${gameRules().squareName(sq)} ${pieceText}`);
    const usable = canMove && (targets.has(sq) || (piece && piece[0] === st.turn));
    b.setAttribute('aria-disabled', String(!usable));
  });
}

function onPieceCellClick(sq) {
  if (!isPieceGame() || $('dialog').open) return;
  if (!myPieceTurn()) return;
  const st = pieceState;
  const side = gameRules().seatSide(actingSeat());

  if (pieceSelected != null) {
    const options = gameRules().legalMovesFrom(st, pieceSelected).filter((m) => m.to === sq);
    if (options.length) {
      if (options[0].promo) {
        askChessPromotion(pieceSelected, sq);
      } else {
        placeOnlinePiece(options[0]);
      }
      return;
    }
  }

  const piece = st.board[sq];
  if (piece && piece[0] === side) {
    pieceSelected = sq === pieceSelected ? null : sq;
    if (pieceSelected != null && !gameRules().legalMovesFrom(st, sq).length) {
      $('message').textContent = '이 말은 지금 움직일 수 있는 곳이 없어요.';
    }
  } else {
    pieceSelected = null;
  }
  render();
}

function askChessPromotion(from, to) {
  const pick = (promo) => {
    const move = gameRules().matchMove(pieceState, { from, to, promo });
    if (move) placeOnlinePiece(move);
  };
  dialog('폰 승진! 🎉', '<p>폰이 끝까지 갔어요. 어떤 말로 바꿀까요?</p>', [
    ['♞ 나이트', () => pick('n')],
    ['♝ 비숍', () => pick('b')],
    ['♜ 룩', () => pick('r')],
    ['♛ 퀸', () => pick('q')],
  ]);
}

async function placeOnlinePiece(move) {
  if (!myPieceTurn()) return;
  if (isLocal()) {
    placeLocalPiece(move);
    return;
  }
  const seat = onlineRole.color;
  const stored = gameRules().toStoredMove(move, seat);
  const next = gameRules().applyMove(pieceState, move);
  const status = gameRules().gameStatus(next);

  onlineSubmitting = true;
  pieceSelected = null;
  pieceState = next;
  moves = [...moves, stored];
  tone(status.reason === 'checkmate');
  render();

  try {
    const res = await submitOnlineMove({
      room: onlineRoom,
      color: seat,
      nextMoves: moves,
      result: status.over ? (status.winner ? 'win' : 'draw') : null,
      reason: status.reason,
    });
    onlineSubmitting = false;
    if (res?.room) applyOnlineRoomState(res.room, { fromSelf: true });
    if (!res?.applied) $('message').textContent = '최신 판 상태로 동기화했어요.';
  } catch (err) {
    onlineSubmitting = false;
    if (onlineRoom) applyOnlineRoomState(onlineRoom);
    $('message').textContent = '수 전송에 실패했어요. 네트워크를 확인해 주세요.';
    console.error(err);
  }
}

function pieceMoveMessage(allMoves) {
  if (!allMoves.length) return '';
  const before = gameRules().replay(allMoves, allMoves.length - 1);
  const last = allMoves[allMoves.length - 1];
  const after = gameRules().replay(allMoves);
  const check = !after.invalidAt && gameRules().isInCheck(after) ? ` · ${checkWord()}!` : '';
  return `${allMoves.length}번째 수 · ${gameRules().describeMove(before, last)}${check}`;
}

const checkWord = (type = gameType) => (type === 'janggi' ? '장군' : '체크');

// Result line for a finished chess/janggi game (room or saved match)
function pieceResultText({ winner, reason, winnerName }) {
  if (reason === 'resign') return `${winnerName} 님이 기권승을 거뒀어요!`;
  if (gameType === 'janggi') {
    if (winner === 0) return '무승부예요.';
    if (reason === 'score') return `${janggi.MOVE_LIMIT}수가 지나 점수로 ${winnerName} 님이 이겼어요!`;
    return `외통! ${winnerName} 님이 이겼어요!`;
  }
  if (winner === 0) return reason === 'stalemate' ? '스테일메이트! 둘 곳이 없어 무승부예요.' : '무승부예요.';
  return `체크메이트! ${winnerName} 님이 이겼어요!`;
}

// Short finish label for records, e.g. "체크메이트", "외통", "점수승"
function finishLabel(type, reason, winner) {
  if (reason === 'resign') return '기권승';
  if (winner === 0) return reason === 'stalemate' && type === 'chess' ? '스테일메이트 무승부' : '무승부';
  if (type === 'janggi') return reason === 'score' ? '점수승' : '외통';
  if (type === 'chess') return '체크메이트';
  if (type === 'yut') return '말 4개 도착';
  return '5목 완성';
}

function isMyOnlineTurn() {
  return (
    mode === 'online' &&
    onlineSettings.online_enabled &&
    onlineRoom &&
    onlineRoom.status === 'playing' &&
    onlineRole.color > 0 &&
    onlineRoom.turn === onlineRole.color &&
    !onlineSubmitting
  );
}

const BOARD_TEXT = {
  omok: {
    hint: '상대의 돌이 네 개 이어졌나요?<br>먼저 막고, 내 기회를 찾아보세요.',
    caption: '가로 · 세로 · 대각선, 다섯 알을 이어 보세요.',
  },
  chess: {
    hint: '내 킹이 공격받고 있지 않은지 먼저 살펴보세요.<br>말을 잡기 전에, 그 칸이 안전한지도 확인해요.',
    caption: '말을 누르면 갈 수 있는 칸이 표시돼요. 상대 킹을 체크메이트하면 이겨요!',
  },
  yut: {
    hint: '윷·모가 나오거나 상대 말을 잡으면 한 번 더 던져요.<br>모서리나 가운데에 멈추면 지름길로 가요.',
    caption: '윷을 던지고, 결과를 골라 말을 옮겨요. 말 4개를 먼저 들여보내면 이겨요!',
  },
  janggi: {
    hint: '포는 다른 말 하나를 넘어서만 움직여요.<br>마·상은 바로 앞이 막히면 못 가요.',
    caption: '말을 누르면 갈 수 있는 자리가 표시돼요. 상대 궁을 외통으로 몰면 이겨요!',
  },
};

function render() {
  const isOnline = mode === 'online';
  const isReplay = mode === 'replay';
  $('game').dataset.boardGame = gameType;
  $('gameTitle').textContent = getGame(gameType).label;

  $('onlineBar').hidden = !isOnline;
  $('replayControls').hidden = !isReplay;

  const isChess = gameType !== 'omok';
  $('board').hidden = isChess;
  $('chessBoard').hidden = gameType !== 'chess';
  $('janggiBoard').hidden = gameType !== 'janggi';
  $('yutBoard').hidden = gameType !== 'yut';
  yutPanel.hidden = gameType !== 'yut';
  $('showForbidden').closest('label').hidden = isChess;
  $('hintText').innerHTML = BOARD_TEXT[gameType]?.hint || BOARD_TEXT.omok.hint;
  $('boardCaption').textContent = BOARD_TEXT[gameType]?.caption || BOARD_TEXT.omok.caption;
  if (gameType === 'chess') renderChessBoard();
  if (gameType === 'janggi') renderJanggiBoard();
  if (gameType === 'yut') renderYutBoard();

  const canShowForbidden =
    !isChess &&
    $('showForbidden').checked &&
    !over &&
    !isReplay &&
    (!isOnline || (onlineSettings.online_enabled && onlineRoom?.status === 'playing' && onlineRole.color > 0));

  const lastMoveIndex = isReplay
    ? replayStep > 0
      ? moves[replayStep - 1]?.i
      : -1
    : moves.at(-1)?.i;

  const showWinning = isReplay ? replayStep === moves.length : true;

  if (!isChess) {
  cells.forEach((b, i) => {
    const v = board[i];
    const bad = !v && canShowForbidden && forbidden(board, i, turn);
    const isStar = !v && !bad && [3, 7, 11].includes(i % 15) && [3, 7, 11].includes(Math.floor(i / 15));
    const visual = v ? `stone:${v}` : bad ? 'cross' : isStar ? 'star' : 'empty';

    b.classList.toggle('last', lastMoveIndex === i);
    b.classList.toggle('winning', showWinning && winning.includes(i));

    if (b.dataset.visual !== visual) {
      b.dataset.visual = visual;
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
      } else if (isStar) {
        const s = document.createElement('span');
        s.className = 'star';
        b.append(s);
      }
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
  }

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
  $('badge').textContent = mode === 'ai' ? `🤖 컴퓨터 대결 · ${AI_NAMES[level]}` : '👫 짝과 대결';

  const seatNow = localTurnSeat();
  const seatName = seatInfo(gameType, seatNow).name;
  const myturn = mode === 'pvp' || seatNow === human;
  const darkSeat = gameType === 'omok' ? 1 : gameType === 'chess' ? 2 : 0;
  $('turn').className = 'turn ' + (seatNow === darkSeat ? 'black' : 'white');
  $('avatar').textContent = gameType === 'omok' ? (seatNow === 1 ? '●' : '○') : seatInfo(gameType, seatNow).icon;
  $('turnTitle').textContent = over
    ? '대국이 끝났어요!'
    : thinking
    ? '생각하고 있어요…'
    : mode === 'pvp'
    ? `${seatName} 차례예요!`
    : myturn
    ? '내 차례예요!'
    : '컴퓨터 차례예요!';
  $('turnText').textContent = over
    ? '다시 시작하면 새로운 한판!'
    : gameType === 'omok'
    ? `${seatNow === 1 ? '검은' : '흰'} 돌을 놓을 곳을 ${myturn ? '눌러요' : '고르고 있어요'}`
    : gameType === 'yut'
    ? `${seatName}: 윷을 던지고 말을 옮겨요`
    : `${seatInfo(gameType, seatNow).short} 말을 골라 움직여요`;

  $('undo').textContent = '↩ 무르기';
  $('undo').className = 'blue';
  $('undo').hidden = gameType === 'yut';
  $('undo').disabled = over || !moves.length;

  $('restart').textContent = '↻ 다시 시작';
  $('restart').className = 'orange';
  $('restart').disabled = false;

  $('change').textContent = mode === 'ai' ? '☷ 게임 설정' : '📖 규칙 알아보기';
  $('change').className = 'purple';
  $('change').disabled = false;

  const s = stats[statsKey()];
  const s1 = seatInfo(gameType, 1);
  const s2 = seatInfo(gameType, 2);
  $('score').innerHTML = `${mode === 'ai' ? '나' : `${s1.icon} ${s1.short}`} <strong>${s[0]}</strong> : <strong>${s[1]}</strong> ${
    mode === 'ai' ? '컴퓨터' : `${s2.short} ${s2.icon}`
  }`;
}

function renderOnlineSidebar() {
  const room = onlineRoom;
  if (!room) return;

  const myColor = onlineRole.color;
  const presentIds = new Set(onlinePresence.map((p) => p.player_id));
  const blackOnline = Boolean(room.black_player_id && presentIds.has(room.black_player_id));
  const whiteOnline = Boolean(room.white_player_id && presentIds.has(room.white_player_id));

  $('badge').textContent =
    myColor === 0
      ? `👀 관전 중 · ${room.black_name || '흑'} vs ${room.white_name || '백'}`
      : `🌐 ${onlineSettings.arena_title || '우리 반 오목 대국장'}`;

  const seat1 = seatInfo(gameType, 1);
  const seat2 = seatInfo(gameType, 2);
  const word = getGame(gameType).pieceWord;
  const blackLabel = room.black_name || seat1.name;
  const whiteLabel = room.white_name || seat2.name;
  const blackMe = myColor === 1 ? ' (나)' : '';
  const whiteMe = myColor === 2 ? ' (나)' : '';

  $('onlinePlayers').innerHTML = `
    <div class="player-chip ${room.status === 'playing' && room.turn === 1 ? 'active-turn' : ''}">
      <span class="dot ${blackOnline ? '' : 'offline'}"></span>
      <span>${seat1.icon}</span>
      <span class="pname">${escapeHtml(blackLabel + blackMe)}</span>
    </div>
    <div class="player-chip ${room.status === 'playing' && room.turn === 2 ? 'active-turn' : ''}">
      <span class="dot ${whiteOnline ? '' : 'offline'}"></span>
      <span>${seat2.icon}</span>
      <span class="pname">${escapeHtml(whiteLabel + whiteMe)}</span>
    </div>
  `;

  // Notice banner
  const notice = $('onlineNotice');
  notice.hidden = true;
  notice.replaceChildren();

  if (!onlineSettings.online_enabled) {
    notice.hidden = false;
    notice.innerHTML = '🔒 <b>선생님이 온라인 대국장을 닫았어요.</b>';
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
  } else if (room.status === 'finished') {
    notice.hidden = false;
    notice.innerHTML =
      myColor > 0
        ? '🏁 <b>승패가 결정되어 기록이 저장되었어요!</b><br>두 사람 중 한 사람이라도 <b>대국 나가기</b>를 누르면 함께 대기실로 돌아가 새 대국을 시작할 수 있어요.'
        : '🏁 <b>대국이 종료되었어요.</b> 대기실로 돌아가 다른 대국을 보거나 참여해 보세요.';
  }

  // Turn box
  const activeTurn = room.turn || 1;
  $('turn').className = 'turn ' + (activeTurn === 1 ? 'black' : 'white');
  $('avatar').textContent = gameType !== 'omok' ? seatInfo(gameType, activeTurn).icon : activeTurn === 1 ? '●' : '○';

  if (room.status === 'finished') {
    const winText =
      room.winner === 0
        ? '무승부예요! 🤝'
        : room.winner === 1
        ? `${blackLabel} 승리! 🎉`
        : `${whiteLabel} 승리! 🎉`;
    $('turnTitle').textContent = winText;
    $('turnText').textContent =
      room.finish_reason === 'resign'
        ? '기권으로 대국이 끝났어요. 기록이 Supabase에 저장되었어요!'
        : '☁️ 대국 기록이 Supabase에 저장되었어요!';
  } else {
    const turnOwner = activeTurn === 1 ? blackLabel : whiteLabel;
    const inCheck = isPieceGame() && gameRules().isInCheck(pieceState);
    const checkNote = inCheck ? ` · ⚠️ ${checkWord()}!` : '';
    if (myColor === 0) {
      $('turnTitle').textContent = `${turnOwner} 차례${checkNote}`;
      $('turnText').textContent = `${seatInfo(gameType, activeTurn).short} 쪽이 수를 고르고 있어요`;
    } else if (activeTurn === myColor && gameType === 'yut') {
      const info = yut.turnInfo(moves, myColor);
      $('turnTitle').textContent = onlineSubmitting ? '전송 중…' : '내 차례예요!';
      $('turnText').textContent = info.mustThrow
        ? '🎲 윷 던지기 버튼을 눌러요'
        : info.canMove
        ? '쓸 결과를 고르고, 반짝이는 말을 눌러요'
        : '한 번 더 던질 수 있어요!';
    } else if (activeTurn === myColor) {
      $('turnTitle').textContent = onlineSubmitting ? '수 전송 중…' : `내 차례예요!${checkNote}`;
      $('turnText').textContent =
        isPieceGame()
          ? inCheck
            ? gameType === 'janggi'
              ? '장군이에요! 궁을 지키는 수를 둬야 해요.'
              : '킹이 공격받고 있어요! 킹을 지키는 수를 둬야 해요.'
            : '움직일 말을 누른 뒤, 갈 곳을 눌러요'
          : `${myColor === 1 ? '검은' : '흰'} 돌을 놓을 곳을 눌러요`;
    } else {
      $('turnTitle').textContent = `${turnOwner} 차례예요`;
      $('turnText').textContent =
        gameType === 'yut' ? '상대방이 윷을 던지고 말을 옮기는 중이에요…' : `상대방이 ${word}을 두기를 기다리고 있어요…`;
    }
  }

  // Action buttons
  const gateOpen = Boolean(onlineSettings.online_enabled);
  $('undo').textContent = '↩ 무르기 요청';
  $('undo').className = 'blue';
  // 윷은 던진 결과를 되돌릴 수 없어요
  $('undo').hidden = gameType === 'yut';
  $('undo').disabled =
    !gateOpen ||
    myColor === 0 ||
    room.status !== 'playing' ||
    !room.move_count ||
    Boolean(room.undo_request_by);

  if (room.status === 'finished') {
    $('restart').textContent = '🚪 대국 나가기';
    $('restart').className = 'green';
    $('restart').disabled = exitingRoom;
  } else {
    $('restart').textContent = '🏳️ 기권하기';
    $('restart').className = 'danger';
    $('restart').disabled = !gateOpen || myColor === 0 || room.status !== 'playing';
  }

  $('change').textContent = myColor === 0 ? '🚪 대기실로' : '🚪 나가기';
  $('change').className = 'purple';
  $('change').disabled = exitingRoom;

  $('score').innerHTML = `${seat1.icon} ${escapeHtml(blackLabel)} <strong>vs</strong> ${escapeHtml(whiteLabel)} ${seat2.icon}`;
}

function renderReplaySidebar() {
  if (!replayMatch) return;
  const total = moves.length;
  $('onlineNotice').hidden = true;
  const modeLabel =
    replayMatch.mode === 'online'
      ? '🌐 온라인 대국 기보'
      : replayMatch.mode === 'ai'
      ? `🤖 컴퓨터 대결 (${AI_SHORT[replayMatch.ai_level ?? 0]})`
      : '👫 짝과 대결 기보';
  $('badge').textContent = modeLabel;
  $('replayStepText').textContent = `${replayStep} / ${total}수`;
  $('replayFirst').disabled = replayStep <= 0;
  $('replayPrev').disabled = replayStep <= 0;
  $('replayNext').disabled = replayStep >= total;
  $('replayLast').disabled = replayStep >= total;

  const isChessReplay = isPieceGame();
  const seat1 = seatInfo(gameType, 1);
  const seat2 = seatInfo(gameType, 2);
  const curMove = replayStep > 0 ? moves[replayStep - 1] : null;
  const curColor = curMove ? curMove.c : 1;
  $('turn').className = 'turn ' + (curColor === 1 ? 'black' : 'white');
  $('avatar').textContent = gameType !== 'omok' ? seatInfo(gameType, curColor).icon : curColor === 1 ? '●' : '○';

  if (replayStep === 0) {
    $('turnTitle').textContent = '기보 시작 전';
    $('turnText').textContent = '▶ 다음 버튼으로 한 수씩 살펴보세요.';
  } else if (replayStep === total) {
    $('turnTitle').textContent =
      replayMatch.winner === 0 ? '무승부로 종료' : `${replayMatch.winner_name} 승리!`;
    $('turnText').textContent = `총 ${total}수 · ${finishLabel(gameType, replayMatch.reason, replayMatch.winner)}`;
  } else {
    $('turnTitle').textContent = `${replayStep}번째 수`;
    const who = curMove.c === 1 ? replayMatch.black_name : replayMatch.white_name;
    $('turnText').textContent = gameType === 'yut'
      ? yutEntryMessage(moves, replayStep)
      : isChessReplay
      ? `${who} · ${gameRules().describeMove(gameRules().replay(moves, replayStep - 1), curMove)}`
      : `${who} · ${Math.floor(curMove.i / 15) + 1}행 ${(curMove.i % 15) + 1}열`;
  }

  $('undo').textContent = '◀ 이전 수';
  $('undo').className = 'blue';
  $('undo').hidden = false;
  $('undo').disabled = replayStep <= 0;

  $('restart').textContent = '다음 수 ▶';
  $('restart').className = 'orange';
  $('restart').disabled = replayStep >= total;

  $('change').textContent = '🏆 기록 목록';
  $('change').className = 'purple';
  $('change').disabled = false;

  $('score').innerHTML = `${seat1.icon} ${escapeHtml(replayMatch.black_name)} vs ${escapeHtml(
    replayMatch.white_name
  )} ${seat2.icon}`;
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
    stats[statsKey()][index]++;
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
  const blackName = mode === 'ai' ? (human === 1 ? myName : aiLabel) : seatInfo(gameType, 1).name;
  const whiteName = mode === 'ai' ? (human === 2 ? myName : aiLabel) : seatInfo(gameType, 2).name;

  saveMatchRecord({
    mode,
    game_type: gameType,
    black_name: blackName,
    white_name: whiteName,
    black_player_id: mode === 'ai' && human === 1 ? profile.id : null,
    white_player_id: mode === 'ai' && human === 2 ? profile.id : null,
    winner,
    reason,
    move_count: moves.length,
    moves,
    winning_line: gameType === 'omok' ? winning : [],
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

  board = nextBoard;
  moves = nextMoves;
  winning = winCells;
  tone(Boolean(winCells.length));
  render();

  try {
    const res = await submitOnlineMove({
      room: onlineRoom,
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
    if (onlineRoom) applyOnlineRoomState(onlineRoom);
    $('message').textContent = '착수 전송에 실패했어요. 네트워크를 확인해 주세요.';
    console.error(err);
  }
}

function applyOnlineRoomState(nextRoom, { fromSelf = false } = {}) {
  if (!nextRoom) return;

  // If either player clicked 나가기 (or teacher closed the room), return BOTH players to waiting lobby!
  if (nextRoom.status === 'abandoned') {
    if (exitingRoom) return;
    const closer = nextRoom.closed_by_name;
    let noticeMsg = '대국이 종료되어 대기실로 돌아왔어요. 다시 친구에게 대국을 신청할 수 있어요!';
    if (closer === '선생님') {
      noticeMsg = '🔒 선생님이 대국을 종료했어요. 대기실로 돌아왔어요.';
    } else if (closer && nextRoom.finish_reason === 'resign' && onlineRole.color > 0) {
      noticeMsg = `🎉 ${closer} 님이 기권하고 대국에서 나갔어요! 승리가 기록되었고 대기실로 돌아왔어요.`;
    } else if (closer) {
      noticeMsg = `👋 ${closer} 님이 대국에서 나가서 대기실로 돌아왔어요! 이제 다시 대국을 신청할 수 있어요.`;
    }
    if ($('dialog').open) $('dialog').close();
    returnToLobbyAfterMatch(noticeMsg);
    return;
  }

  const prevMoveCount = onlineRoom ? onlineRoom.move_count : -1;
  onlineRoom = nextRoom;
  onlineRole = getPlayerRole(nextRoom, profile.id);
  moves = Array.isArray(nextRoom.moves) ? nextRoom.moves : [];
  gameType = nextRoom.game_type || 'omok';
  if (gameType === 'yut') {
    yutState = yut.replay(moves);
    if (nextRoom.move_count !== prevMoveCount) yutSelected = null;
    board = fresh();
  } else if (isPieceGame()) {
    pieceState = gameRules().replay(moves);
    pieceFlip = onlineRole.color === 2;
    if (nextRoom.move_count !== prevMoveCount) pieceSelected = null;
    board = fresh();
  } else {
    board = rebuildBoard(moves);
  }
  turn = nextRoom.turn || 1;
  over = nextRoom.status === 'finished';
  winning = Array.isArray(nextRoom.winning_line) ? nextRoom.winning_line : [];

  if (!fromSelf && nextRoom.move_count > prevMoveCount && prevMoveCount >= 0) {
    tone(nextRoom.status === 'finished' && nextRoom.winner > 0);
  }

  if (moves.length > 0 && nextRoom.status === 'playing') {
    if (gameType === 'yut') {
      $('message').textContent = yutEntryMessage(moves);
    } else if (isPieceGame()) {
      $('message').textContent = pieceMoveMessage(moves);
    } else {
      const last = moves[moves.length - 1];
      $('message').textContent = `${moves.length}번째 수 · ${Math.floor(last.i / 15) + 1}행 ${(last.i % 15) + 1}열`;
    }
  } else if (nextRoom.status === 'playing') {
    $('message').textContent =
      gameType === 'yut'
        ? '대국이 시작되었어요! 파랑이 먼저 윷을 던져요.'
        : gameType === 'janggi'
        ? '대국이 시작되었어요! 초(초록 말)가 먼저 둬요.'
        : gameType === 'chess'
        ? '대국이 시작되었어요! 백(흰 말)이 먼저 둬요.'
        : '대국이 시작되었어요! 검은 돌부터 차례대로 놓아요.';
  }

  render();

  // Match finished: save to Supabase & show victory modal with 나가기 button
  if (nextRoom.status === 'finished') {
    const finishKey = `${nextRoom.room_code}:${nextRoom.round_no}`;
    if (shownFinishKey !== finishKey) {
      shownFinishKey = finishKey;
      saveOnlineRoomMatch(nextRoom);
      const winnerName =
        nextRoom.winner === 1
          ? nextRoom.black_name || seatInfo(gameType, 1).name
          : nextRoom.winner === 2
          ? nextRoom.white_name || seatInfo(gameType, 2).name
          : '무승부';
      const icon = nextRoom.winner === 1 || nextRoom.winner === 2 ? seatInfo(gameType, nextRoom.winner).icon : '🤝';
      let subText;
      if (gameType === 'yut') {
        subText =
          nextRoom.finish_reason === 'resign'
            ? `${escapeHtml(winnerName)} 님이 기권승을 거뒀어요!`
            : `${escapeHtml(winnerName)} 님이 말 4개를 모두 들여보냈어요!`;
      } else if (isPieceGame()) {
        const endStatus = gameRules().gameStatus(pieceState);
        const drawReason = nextRoom.winner === 0 ? endStatus.reason : null;
        subText = escapeHtml(
          pieceResultText({ winner: nextRoom.winner, reason: nextRoom.finish_reason, winnerName })
        );
        if (drawReason && gameRules().DRAW_REASON_TEXT[drawReason]) {
          subText += `<br><small>(${gameRules().DRAW_REASON_TEXT[drawReason]})</small>`;
        }
        if (nextRoom.finish_reason === 'score' && endStatus.scores) {
          subText += `<br><small>(초 ${endStatus.scores.c}점 · 한 ${endStatus.scores.h}점, 한은 덤 ${janggi.HAN_BONUS}점 포함)</small>`;
        }
      } else {
        subText =
          nextRoom.winner === 0
            ? '더 놓을 곳이 없어 무승부가 되었어요.'
            : nextRoom.finish_reason === 'resign'
            ? `${escapeHtml(winnerName)} 님이 기권승을 거뒀어요!`
            : `${escapeHtml(winnerName)} 님이 다섯 알을 완성했어요!`;
      }

      dialog(
        nextRoom.winner === 0 ? '무승부예요 🤝' : '대국 종료! 🎉',
        `<p class="victory">${icon}</p>
         <p style="text-align:center"><b>${subText}</b><br>
         <small>☁️ 대국 기록이 Supabase에 자동 저장되었어요.<br>한 사람이라도 나가기를 누르면 함께 대기실로 돌아가요.</small></p>`,
        [
          ['판 살펴보기', () => {}],
          ['🚪 대국 나가기 (대기실로)', () => handleExitOnlineMatch(true)],
        ]
      );
    }
  }
}

async function handleExitOnlineMatch(skipConfirm = false) {
  if (!onlineRoom || exitingRoom) return;

  // Spectators just return to lobby without touching the match
  if (onlineRole.color === 0) {
    await returnToLobbyAfterMatch('관전을 마치고 대기실로 돌아왔어요.');
    return;
  }

  // If match is still playing, confirm resign + exit
  if (onlineRoom.status === 'playing' && !skipConfirm) {
    dialog(
      '대국에서 나갈까요?',
      '<p>아직 대국이 진행 중이에요. 지금 나가면 <b>기권 처리</b>되고 두 사람 모두 대기실로 돌아가요.</p>',
      [
        ['계속 두기', () => {}],
        ['기권하고 나가기', () => handleExitOnlineMatch(true)],
      ]
    );
    return;
  }

  exitingRoom = true;
  render();
  try {
    await exitOnlineRoom({
      room: onlineRoom,
      playerId: profile.id,
      playerName: profile.name || (onlineRole.color === 1 ? onlineRoom.black_name : onlineRoom.white_name),
    });
  } catch (err) {
    console.error(err);
  } finally {
    exitingRoom = false;
  }
  await returnToLobbyAfterMatch('대국에서 나와 대기 상태가 되었어요! 새 친구에게 대국을 신청해 보세요.');
}

async function returnToLobbyAfterMatch(noticeMsg = '') {
  await cleanupRoomLocalState();
  await openLobby(noticeMsg);
}

function scheduleAI() {
  if (screen !== 'game' || mode !== 'ai' || over || timer || $('dialog').open) return;
  if (localTurnSeat() === human) return;
  thinking = true;
  render();
  if (gameType !== 'omok') {
    timer = setTimeout(() => {
      timer = null;
      thinking = false;
      if (isPieceGame()) {
        const m = choosePieceMove(gameRules(), pieceState, level, gameType);
        if (m) placeLocalPiece(m);
        return;
      }
      const a = chooseYutAction(moves, yutState.pieces, yutState.turn, level);
      if (a.action === 'throw') localYutAppend({ k: 't', ...yut.throwSticks() });
      else if (a.action === 'pass') localYutAppend({ k: 'x', r: a.r });
      else localYutAppend({ k: 'm', r: a.r, p: a.p, cap: a.cap });
    }, gameType === 'yut' ? (moves.at(-1)?.k === 't' ? 1700 : 800) : 450);
    return;
  }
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

function undoLocalPieces() {
  if (!moves.length || gameType === 'yut') return;
  let next = moves.slice(0, -1);
  if (mode === 'ai') {
    while (next.length && gameRules().sideSeat(gameRules().replay(next).turn) !== human) next = next.slice(0, -1);
    if (gameRules().sideSeat(gameRules().replay(next).turn) !== human) {
      $('message').textContent = '컴퓨터의 첫 수예요. 내가 둔 뒤 무를 수 있어요.';
      scheduleAI();
      return;
    }
  }
  moves = next;
  over = false;
  resetLocalGameState();
  $('message').textContent = '이전 수로 돌아왔어요. 다시 생각해 보세요.';
  render();
  save();
  scheduleAI();
}

function undoLocal() {
  if (over) return;
  cancelAI();
  if (gameType !== 'omok') {
    undoLocalPieces();
    return;
  }
  if (!moves.length) return;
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
  if (!onlineRoom || onlineRole.color === 0 || onlineRoom.status !== 'playing' || !onlineSettings.online_enabled) return;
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

async function handleOnlineResign() {
  if (!onlineRoom || onlineRole.color === 0 || onlineRoom.status !== 'playing') return;
  try {
    const updated = await resignOnlineRoom({ room: onlineRoom, playerId: profile.id });
    if (updated) applyOnlineRoomState(updated);
  } catch {
    $('message').textContent = '기권 처리에 실패했어요.';
  }
}

// Rules for every game, shown as tabs in one dialog
const RULES_HTML = {
  omok: `<ol>
      <li>검은 돌이 먼저, 검은 돌과 흰 돌을 번갈아 놓아요.</li>
      <li>내 돌을 <b>가로·세로·대각선으로 5개 이상</b> 이으면 이겨요.</li>
      <li>돌은 칸 안이 아니라 <b>선이 만나는 곳</b>에 놓아요.</li>
      <li><b>3·3은 금지!</b> 양끝이 빈 이어진 세 돌이 두 방향에서 동시에 생기는 자리는 양쪽 모두 놓을 수 없어요. ×로 표시해요.</li>
      <li>판이 꽉 차서 더 놓을 곳이 없으면 무승부예요.</li>
    </ol>`,
  chess: `<ol>
      <li>신청한 친구가 <b>백(흰 말)</b>, 수락한 친구가 <b>흑(검은 말)</b>이에요. 백이 먼저 둬요.</li>
      <li>말의 움직임
        <ul>
          <li><b>킹</b> ♚: 모든 방향으로 1칸</li>
          <li><b>퀸</b> ♛: 가로·세로·대각선으로 원하는 만큼</li>
          <li><b>룩</b> ♜: 가로·세로로 원하는 만큼</li>
          <li><b>비숍</b> ♝: 대각선으로 원하는 만큼</li>
          <li><b>나이트</b> ♞: L자(2칸+1칸)로, 다른 말을 뛰어넘을 수 있어요</li>
          <li><b>폰</b> ♟: 앞으로 1칸(처음에는 2칸도 가능), 잡을 때는 대각선 앞으로</li>
        </ul>
      </li>
      <li>특별한 수: <b>캐슬링</b>(킹과 룩이 함께 움직이기), <b>앙파상</b>(옆으로 2칸 온 폰 잡기), <b>승진</b>(끝까지 간 폰을 퀸·룩·비숍·나이트로 바꾸기)</li>
      <li>킹이 공격받는 것을 <b>체크</b>라고 해요. 체크를 받으면 반드시 피해야 해요.</li>
      <li>체크를 피할 방법이 없으면 <b>체크메이트</b>! 그 사람이 져요.</li>
      <li>무승부: 체크가 아닌데 둘 수가 없을 때(스테일메이트), 체크메이트할 말이 부족할 때, 50수 동안 잡거나 폰을 움직이지 않을 때, 같은 배치가 3번 나올 때</li>
    </ol>`,
  janggi: `<ol>
      <li>신청한 친구가 <b>초(초록 말)</b>, 수락한 친구가 <b>한(빨간 말)</b>이에요. 초가 먼저 둬요.</li>
      <li>말은 선이 만나는 점 위에서 움직여요. 상차림은 양쪽 모두 <b>상마상마</b>예요.</li>
      <li>말의 움직임
        <ul>
          <li><b>궁(초·한)</b>, <b>사</b>: 궁성(X자 선이 있는 곳) 안에서만 선을 따라 1칸</li>
          <li><b>차</b>: 가로·세로로 원하는 만큼 (궁성 안에서는 대각선도)</li>
          <li><b>포</b>: 다른 말 <b>하나를 꼭 뛰어넘어서</b> 움직여요. 포끼리는 넘거나 잡을 수 없어요.</li>
          <li><b>마</b>: 1칸 곧게 + 1칸 대각선. 바로 앞이 막히면 못 가요.</li>
          <li><b>상</b>: 1칸 곧게 + 2칸 대각선. 가는 길이 막히면 못 가요.</li>
          <li><b>졸·병</b>: 앞이나 옆으로 1칸 (뒤로는 못 가요). 상대 궁성 안에서는 대각선 앞으로도</li>
        </ul>
      </li>
      <li>궁을 공격하는 것을 <b>장군</b>이라고 해요. 장군을 받으면 반드시 피해야 해요.</li>
      <li>장군을 피할 방법이 없으면 <b>외통</b>! 그 사람이 져요.</li>
      <li><b>200수</b>가 지나면 남은 말 점수로 승패를 정해요: 차 13, 포 7, 마 5, 상 3, 사 3, 졸·병 2점. 한은 나중에 두니까 <b>덤 1.5점</b>을 더 받아요.</li>
      <li>같은 배치가 3번 나오거나, 장군이 아닌데 둘 수가 없으면 무승부예요. 우리 반 대국장에는 빅장과 한수쉼이 없어요.</li>
    </ol>`,
  yut: `<ol>
      <li>1:1로, 각자 말 4개를 가지고 해요. 신청한 친구가 <b>파랑</b>, 수락한 친구가 <b>빨강</b>이에요. 파랑이 먼저 던져요.</li>
      <li>온라인 대결에서는 <b>서버가 윷을 던져요</b>. 컴퓨터나 짝과 할 때는 이 기기에서 던져요.</li>
      <li>결과: <b>도</b> 1칸, <b>개</b> 2칸, <b>걸</b> 3칸, <b>윷</b> 4칸, <b>모</b> 5칸, <b>빽도</b> 1칸 뒤로 (표시가 있는 윷가락 하나만 뒤집히면 빽도)</li>
      <li><b>윷·모</b>가 나오거나 <b>상대 말을 잡으면</b> 한 번 더 던져요.</li>
      <li>먼저 다 던진 뒤, 모은 결과를 원하는 순서로 원하는 말에 써요. 결과를 고르면 움직일 수 있는 말에 테두리가 생겨요.</li>
      <li>모서리나 가운데에 <b>멈추면 지름길</b>로 가요. 지나가기만 하면 그대로 바깥 길로 가요.</li>
      <li>내 말끼리 같은 자리에 서면 <b>업혀서</b> 함께 움직여요. 상대 말이 있는 자리에 서면 업힌 말까지 <b>모두 잡아서</b> 처음으로 돌려보내요.</li>
      <li>말이 <b>출발점을 지나야</b> 들어가요. 출발점에 딱 멈추면 한 번 더 가야 해요. 판에 말이 없을 때 나온 빽도는 그냥 넘어가요.</li>
      <li>말 4개를 먼저 모두 들여보내면 이겨요. 윷은 되돌릴 수 없어서 무르기가 없어요.</li>
    </ol>`,
};
const RULES_COMMON = `<p class="rules-common"><b>온라인 대결</b>: 선생님이 대국장을 열면, 대기실에서 <b>신청할 게임</b>을 고르고 친구에게 <b>신청</b> → 친구가 <b>수락</b>하면 바로 시작해요.
  승패가 정해진 뒤 한 사람이라도 <b>대국 나가기</b>를 누르면 두 사람 모두 대기실로 돌아가요. 결과는 게임별 랭킹에 저장돼요.<br>
  <b>컴퓨터와 대결</b>, <b>짝과 대결</b>(한 기기에서 둘이 번갈아)로도 네 게임을 모두 할 수 있어요.</p>`;

function rules(type = 'omok') {
  const start = RULES_HTML[type] ? type : 'omok';
  const tabs = GAME_ORDER.map((id) => {
    const g = getGame(id);
    return `<button type="button" class="rules-tab" data-rules="${id}">${g.icon} ${g.label}</button>`;
  }).join('');
  dialog('📖 게임 규칙', `<div class="rules-tabs" role="group" aria-label="규칙을 볼 게임">${tabs}</div><div class="rules-body"></div>${RULES_COMMON}`);
  const body = $('dialogBody');
  const pick = (id) => {
    const content = body.querySelector('.rules-body');
    content.innerHTML = RULES_HTML[id];
    content.scrollTop = 0;
    body.querySelectorAll('.rules-tab').forEach((b) => {
      const on = b.dataset.rules === id;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', String(on));
    });
  };
  body.querySelectorAll('.rules-tab').forEach((b) => (b.onclick = () => pick(b.dataset.rules)));
  pick(start);
}

// ===== Teacher Controls =====
let afterTeacherLoginAction = null;

function openTeacherLoginDialog(onSuccess = null, subtitle = '온라인 대국장을 열거나 관리하려면 교사 비밀번호를 입력해 주세요.') {
  afterTeacherLoginAction = typeof onSuccess === 'function' ? onSuccess : null;
  dialog(
    '👩‍🏫 교사 인증',
    `<p>${escapeHtml(subtitle)}</p>
     <div class="pin-form">
       <label for="teacherPinInput">교사 비밀번호</label>
       <input id="teacherPinInput" type="password" inputmode="numeric" maxlength="20" placeholder="비밀번호 입력" autocomplete="current-password">
       <p id="teacherPinError" class="pin-error"></p>
     </div>`,
    [
      [
        '취소',
        () => {
          afterTeacherLoginAction = null;
        },
      ],
      [
        '확인',
        () => {
          submitTeacherLogin();
          return false;
        },
      ],
    ]
  );
  setTimeout(() => {
    const inp = $('teacherPinInput');
    if (inp) {
      inp.focus();
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitTeacherLogin();
        }
      };
    }
  }, 50);
}

async function submitTeacherLogin() {
  const inp = $('teacherPinInput');
  const errEl = $('teacherPinError');
  if (!inp || !errEl) return;
  const pin = inp.value.trim();
  if (!pin) {
    errEl.textContent = '비밀번호를 입력해 주세요.';
    inp.focus();
    return;
  }
  errEl.textContent = '확인 중…';
  try {
    const res = await teacherLogin(pin);
    if (res?.ok) {
      isTeacher = true;
      teacherVisible = false;
      if (res.settings) onlineSettings = res.settings;
      const nextAction = afterTeacherLoginAction;
      afterTeacherLoginAction = null;
      $('dialog').close();
      if (screen === 'lobby') {
        renderLobbyAccess();
        await syncPresenceState();
        await refreshActiveMatches();
        $('teacherStatusMsg').textContent = '교사 관리 모드가 켜졌어요. (기본: 학생 명단에서 숨김)';
      }
      if (nextAction) await nextAction();
    } else {
      errEl.textContent = res?.error || '교사 비밀번호가 올바르지 않아요.';
      inp.select();
    }
  } catch (err) {
    errEl.textContent = '서버 연결에 실패했어요. 잠시 후 다시 시도해 주세요.';
    console.error(err);
  }
}

function openTeacherChangePinDialog() {
  dialog(
    '🔑 교사 비밀번호 변경',
    `<div class="pin-form">
       <label for="curPinInput">현재 비밀번호</label>
       <input id="curPinInput" type="password" inputmode="numeric" maxlength="20" placeholder="현재 비밀번호">
       <label for="newPinInput">새 비밀번호 (4~20자)</label>
       <input id="newPinInput" type="password" inputmode="numeric" maxlength="20" placeholder="새 비밀번호">
       <label for="confirmPinInput">새 비밀번호 확인</label>
       <input id="confirmPinInput" type="password" inputmode="numeric" maxlength="20" placeholder="새 비밀번호 다시 입력">
       <p id="changePinError" class="pin-error"></p>
     </div>`,
    [
      ['취소', () => {}],
      [
        '변경하기',
        () => {
          submitTeacherChangePin();
          return false;
        },
      ],
    ]
  );
  setTimeout(() => $('curPinInput')?.focus(), 50);
}

async function submitTeacherChangePin() {
  const cur = $('curPinInput')?.value.trim() || '';
  const next = $('newPinInput')?.value.trim() || '';
  const conf = $('confirmPinInput')?.value.trim() || '';
  const errEl = $('changePinError');
  if (!cur || !next) {
    errEl.textContent = '현재 비밀번호와 새 비밀번호를 모두 입력해 주세요.';
    return;
  }
  if (next.length < 4 || next.length > 20) {
    errEl.textContent = '새 비밀번호는 4~20자로 입력해 주세요.';
    return;
  }
  if (next !== conf) {
    errEl.textContent = '새 비밀번호 확인이 일치하지 않아요.';
    return;
  }
  errEl.textContent = '변경 중…';
  try {
    const res = await teacherChangePin({ currentPin: cur, newPin: next });
    if (res?.ok) {
      if (res.settings) onlineSettings = res.settings;
      $('dialog').close();
      $('teacherStatusMsg').textContent = '✅ 교사 비밀번호가 변경되었어요.';
    } else {
      errEl.textContent = res?.error || '비밀번호를 변경하지 못했어요.';
    }
  } catch (err) {
    errEl.textContent = '변경 중 오류가 발생했어요.';
    console.error(err);
  }
}

async function handleToggleOnlineEnabled({ confirmed = false } = {}) {
  const nextVal = !onlineSettings.online_enabled;
  // Closing the arena ends every match at once, so it always asks first (one tap cannot close it)
  if (!nextVal && !confirmed) {
    dialog(
      '대국장을 닫을까요?',
      '<p>진행 중인 <b>모든 대국이 종료</b>되고, 학생 화면이 잠금 상태가 돼요.</p>',
      [
        ['취소', () => {}],
        ['대국장 닫기', () => handleToggleOnlineEnabled({ confirmed: true })],
      ]
    );
    return;
  }
  const titleVal = $('arenaTitleInput')?.value?.trim() || onlineSettings.arena_title || '우리 반 오목 대국장';
  const btn = $('toggleOnlineBtn');
  btn.disabled = true;
  try {
    const res = await teacherUpdateSettings({
      online_enabled: nextVal,
      allow_student_rooms: false,
      arena_title: titleVal,
    });
    if (res?.ok && res.settings) {
      onlineSettings = res.settings;
      renderLobbyAccess();
      $('teacherStatusMsg').textContent = nextVal
        ? `🔓 '${onlineSettings.arena_title}' 대국장이 열렸어요! 학생들이 이름을 적고 대국을 신청할 수 있어요.`
        : '🔒 온라인 대국장을 닫았어요. 모든 학생 화면이 잠금 상태로 전환돼요.';
      await refreshActiveMatches();
    } else {
      $('teacherStatusMsg').textContent = res?.error || '설정을 바꾸지 못했어요.';
      if (res?.error?.includes('만료')) {
        isTeacher = false;
        renderLobbyAccess();
      }
    }
  } catch (err) {
    $('teacherStatusMsg').textContent = '설정 변경에 실패했어요.';
    console.error(err);
  } finally {
    btn.disabled = false;
  }
}

async function handleTeacherCloseRoom(roomCode) {
  try {
    const res = await teacherCloseRoom(roomCode);
    if (res?.ok) {
      $('teacherStatusMsg').textContent = '선택한 대국을 종료했어요.';
      await refreshActiveMatches();
    } else if (res?.error?.includes('만료')) {
      isTeacher = false;
      renderLobbyAccess();
    }
  } catch (err) {
    console.error(err);
  }
}

function handleTeacherCloseAllRooms() {
  dialog(
    '진행 중인 대국을 모두 종료할까요?',
    '<p>현재 진행 중인 모든 온라인 대국이 종료되고 학생들이 대기실로 돌아가요. 이미 완료된 대국 기록은 유지돼요.</p>',
    [
      ['취소', () => {}],
      [
        '모두 종료',
        async () => {
          try {
            const res = await teacherCloseAllRooms();
            if (res?.ok) {
              $('teacherStatusMsg').textContent = `🧹 진행 중인 대국 ${res.closed_count ?? 0}개를 종료했어요.`;
              await refreshActiveMatches();
            }
          } catch (err) {
            console.error(err);
          }
        },
      ],
    ]
  );
}

async function handleToggleTeacherVisible() {
  if (!isTeacher) return;
  teacherVisible = !teacherVisible;
  if (teacherVisible) {
    if (!profile.name) {
      profile = savePlayerNickname('선생님');
      if ($('nicknameInput')) $('nicknameInput').value = profile.name;
    }
    $('teacherStatusMsg').textContent = `🙋 이제 학생 명단에 '${profile.name}' 이름이 표시돼요. 대국을 신청하거나 받을 수 있어요!`;
  } else {
    // Cancel any pending outgoing invites when hiding again
    const myOutgoing = pendingInvites.filter((x) => x.status === 'pending' && x.from_player_id === profile.id);
    for (const inv of myOutgoing) {
      try {
        await cancelMatchInvite(inv.id);
      } catch {}
    }
    pendingInvites = pendingInvites.filter((x) => x.from_player_id !== profile.id);
    renderInviteAlerts();
    $('teacherStatusMsg').textContent = '🙈 학생 명단에서 교사 이름을 숨겼어요.';
  }
  await syncPresenceState();
  renderLobbyAccess();
}

// ===== Online Arena Lobby =====
async function syncPresenceState() {
  const isPlayingOnline = screen === 'game' && mode === 'online' && onlineRoom && onlineRole.color > 0;
  const oppName = isPlayingOnline
    ? onlineRole.color === 1
      ? onlineRoom.white_name
      : onlineRoom.black_name
    : null;
  await updateLobbyPresence({
    playerId: profile.id,
    playerName: profile.name || '',
    role: isTeacher ? 'teacher' : 'student',
    state: isPlayingOnline ? 'playing' : 'lobby',
    hidden: Boolean(isTeacher && !teacherVisible),
    opponentName: oppName,
    roomCode: isPlayingOnline ? onlineRoom.room_code : null,
  });
}

function renderLobbyAccess() {
  $('teacherPanel').hidden = !isTeacher;
  $('teacherAuthBtn').textContent = isTeacher ? '👩‍🏫 교사 모드 ON' : '👩‍🏫 교사 관리';
  $('teacherAuthBtn').className = (isTeacher ? 'green' : 'purple') + ' small-btn';

  $('arenaHeading').textContent = onlineSettings.arena_title || '우리 반 오목 대국장';
  if ($('arenaTitleInput') && document.activeElement !== $('arenaTitleInput')) {
    $('arenaTitleInput').value = onlineSettings.arena_title || '우리 반 오목 대국장';
  }

  if (isTeacher) {
    const enabled = Boolean(onlineSettings.online_enabled);
    $('onlineEnabledDesc').textContent = enabled
      ? '🟢 현재 대국장이 열려 있어요 (학생들이 이름을 입력하고 서로 대국 신청 가능)'
      : '🔒 현재 대국장이 닫혀 있어요 (학생 입장 불가)';
    $('toggleOnlineBtn').textContent = enabled ? '🔒 대국장 닫기' : '🔓 대국장 열기';
    $('toggleOnlineBtn').className = (enabled ? 'danger' : 'green') + ' small-btn';

    $('teacherVisibleDesc').textContent = teacherVisible
      ? '🙋 현재 학생 명단에 표시되고 있어요 (대국 신청·수락 가능)'
      : '🙈 현재 학생들에게 숨겨져 있어요 (관리·관전 모드)';
    $('toggleTeacherVisibleBtn').textContent = teacherVisible ? '🙈 학생에게 숨기기' : '🙋 학생에게 보이기';
    $('toggleTeacherVisibleBtn').className = (teacherVisible ? 'taupe' : 'blue') + ' small-btn';
  }

  const closedForStudent = !onlineSettings.online_enabled && !isTeacher;
  $('onlineClosedBanner').hidden = !closedForStudent;
  $('lobbyBody').hidden = closedForStudent;

  $('lobbySubtitle').textContent = onlineSettings.online_enabled
    ? '내 이름을 입력하고, 아래 접속 명단에서 대기 중인 친구에게 대국을 신청해 보세요!'
    : '선생님이 온라인 대국장을 열면 친구들과 실시간으로 대결할 수 있어요.';

  renderNickStatus();
  renderRoster();
}

function renderNickStatus() {
  const box = $('nickStatusBox');
  if (!box) return;
  if (isTeacher && !teacherVisible) {
    box.className = 'nick-status-box';
    box.innerHTML =
      '🙈 현재 <b>학생 명단에서 숨김</b> 상태예요.<br>학생과 직접 대국하려면 위에서 <b>🙋 학생에게 보이기</b>를 켜 주세요!';
    return;
  }
  if (profile.name) {
    box.className = 'nick-status-box ready';
    box.innerHTML = `✅ <b>${escapeHtml(profile.name)}</b> 이름으로 대기 중이에요.<br>원하는 친구의 <b>대국 신청</b> 버튼을 눌러 시작하세요!`;
  } else {
    box.className = 'nick-status-box';
    box.innerHTML = '👆 먼저 내 이름을 입력하고 <b>이름 저장</b>을 눌러 주세요!';
  }
}

async function openLobby(noticeMsg = '') {
  const visit = ++lobbyVisit;
  const inArena = () => visit === lobbyVisit && (screen === 'lobby' || (screen === 'game' && mode === 'online'));
  const showConnection = (message, retry = false) => {
    $('lobbyConnection').hidden = !message;
    $('lobbyConnectionText').textContent = message;
    $('lobbyRetry').hidden = !retry;
  };
  show('lobby');
  $('nicknameInput').value = profile.name || '';
  $('lobbyMessage').textContent = noticeMsg || '';
  $('lobbyStatus').textContent = '🟡 연결 중…';
  $('lobbySubtitle').textContent = '';
  $('lobbyBody').hidden = true;
  $('onlineClosedBanner').hidden = true;
  $('teacherPanel').hidden = true;
  showConnection('온라인 대국장에 연결하고 있어요…');

  try {
    const [settings, teacherValid] = await Promise.all([fetchOnlineSettings(), checkTeacherSession()]);
    if (!inArena()) return;
    onlineSettings = settings;
    isTeacher = teacherValid;
  } catch (err) {
    if (!inArena()) return;
    $('lobbyStatus').textContent = '🔴 연결 실패';
    showConnection('대국장 정보를 가져오지 못했어요. 인터넷 연결을 확인해 주세요.', true);
    console.error(err);
    return;
  }

  showConnection('');
  renderLobbyAccess();

  // Check if player was mid-game on accidental page refresh
  if (onlineSettings.online_enabled && !noticeMsg) {
    try {
      const existing = await fetchMyActiveRoom(profile.id);
      if (inArena() && existing?.status === 'playing') {
        await launchOnlineGame(existing);
        return;
      }
    } catch {}
  }

  if (!inArena()) return;

  try {
    await ensureLobbySubscription(
      {
        playerId: profile.id,
        playerName: profile.name || '',
        role: isTeacher ? 'teacher' : 'student',
        state: 'lobby',
        hidden: Boolean(isTeacher && !teacherVisible),
      },
      {
        onPresence: (friends) => {
          lobbyFriends = friends;
          if (screen === 'lobby') renderRoster();
        },
        onRoomsChange: () => {
          clearTimeout(roomsRefreshTimer);
          roomsRefreshTimer = setTimeout(refreshActiveMatches, 250);
        },
        onInviteEvent: (evt) => handleIncomingInviteEvent(evt),
        onSettingsChange: (nextSettings) => {
          const wasClosed = !onlineSettings.online_enabled;
          onlineSettings = nextSettings;
          if (screen === 'lobby') {
            renderLobbyAccess();
            if (wasClosed && nextSettings.online_enabled) {
              tone(true);
              $('lobbyMessage').textContent = '🎉 선생님이 온라인 대국장을 열었어요! 이름을 적고 친구에게 대국을 신청해 보세요.';
              refreshActiveMatches();
              refreshPendingInvites();
            } else if (!nextSettings.online_enabled && !isTeacher) {
              pendingInvites = [];
              renderInviteAlerts();
            }
          }
        },
        onStatus: (status) => {
          if (!inArena()) return;
          if (status === 'SUBSCRIBED') {
            $('lobbyStatus').textContent = '🟢 실시간 연결됨';
            showConnection('');
          } else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
            $('lobbyStatus').textContent = '🔴 연결 재시도 중…';
            showConnection('친구 목록의 실시간 연결이 끊겼어요.', true);
          }
        },
      }
    );
    if (!inArena()) return;
  } catch (err) {
    if (!inArena()) return;
    $('lobbyStatus').textContent = '🔴 연결 실패';
    showConnection('친구 목록에 연결하지 못했어요. 잠시 뒤 다시 연결해 주세요.', true);
    console.error(err);
  }
  await Promise.all([refreshActiveMatches(), refreshPendingInvites()]);
}

async function refreshActiveMatches({ onlyIfChanged = false } = {}) {
  try {
    activeMatches = await listActiveRooms();
  } catch (err) {
    console.error(err);
  }
  const signature = activeMatches
    .map((r) => `${r.room_code}:${r.move_count}:${r.black_player_id}:${r.white_player_id}`)
    .join('|');
  const changed = signature !== matchesSignature;
  matchesSignature = signature;
  if (screen === 'lobby') {
    if (await autoJoinMyMatch()) return;
    if (!onlyIfChanged || changed) renderRoster();
  }
}

// Safety net: if a match I play in was started (e.g. my invite was accepted) but the realtime
// notice never reached this device, join it as soon as the room list shows it.
async function autoJoinMyMatch() {
  if (autoJoinInFlight || screen !== 'lobby' || !profile.id) return false;
  const mine = activeMatches.find(
    (r) =>
      r.status === 'playing' &&
      !leftRoomCodes.has(r.room_code) &&
      (r.black_player_id === profile.id || r.white_player_id === profile.id)
  );
  if (!mine) return false;
  autoJoinInFlight = true;
  try {
    const room = await fetchRoomByCode(mine.room_code);
    if (screen !== 'lobby' || !room || room.status !== 'playing') return false;
    pendingInvites = [];
    tone(true);
    await launchOnlineGame(room);
    return true;
  } catch (err) {
    console.error(err);
    return false;
  } finally {
    autoJoinInFlight = false;
  }
}

async function refreshPendingInvites({ onlyIfChanged = false } = {}) {
  const prevIncoming = new Set(
    pendingInvites.filter((x) => x.status === 'pending' && x.to_player_id === profile.id).map((x) => x.id)
  );
  try {
    pendingInvites = await fetchPendingInvites(profile.id);
  } catch (err) {
    console.error(err);
  }
  if (isTeacher && !teacherVisible) {
    pendingInvites = pendingInvites.filter((x) => x.to_player_id !== profile.id);
  }
  const signature = pendingInvites.map((x) => `${x.id}:${x.status}`).join('|');
  const changed = signature !== invitesSignature;
  invitesSignature = signature;
  if (screen === 'lobby' && (!onlyIfChanged || changed)) {
    // A new invite found by polling (its realtime notice was missed) still gets the chime
    if (onlyIfChanged && pendingInvites.some((x) => x.status === 'pending' && x.to_player_id === profile.id && !prevIncoming.has(x.id))) {
      tone(true);
    }
    renderInviteAlerts();
    renderRoster();
  }
}

// Fallback polling while the lobby is open, so a missed realtime notice never needs a page refresh
setInterval(() => {
  if (screen !== 'lobby' || document.visibilityState !== 'visible') return;
  if (!onlineSettings.online_enabled) return;
  refreshPendingInvites({ onlyIfChanged: true });
  refreshActiveMatches({ onlyIfChanged: true });
}, LOBBY_POLL_MS);

async function handleIncomingInviteEvent(evt) {
  const inv = evt?.invite;
  if (!inv) return;

  // If my outgoing invite was accepted -> jump straight into the game!
  if (inv.status === 'accepted' && inv.from_player_id === profile.id && inv.room_code) {
    pendingInvites = pendingInvites.filter((x) => x.id !== inv.id);
    if (screen === 'lobby') {
      tone(true);
      const room = evt.room || (await fetchRoomByCode(inv.room_code));
      if (screen === 'lobby' && room && room.status === 'playing') {
        await launchOnlineGame(room);
      }
    }
    return;
  }

  // If my outgoing invite was declined
  if (inv.status === 'declined' && inv.from_player_id === profile.id) {
    pendingInvites = pendingInvites.filter((x) => x.id !== inv.id);
    if (screen === 'lobby') {
      $('lobbyMessage').textContent = `💬 ${inv.to_name} 님이 대국 신청을 거절했어요. 다른 친구에게 신청해 보세요!`;
      renderInviteAlerts();
      renderRoster();
    }
    return;
  }

  // If an incoming invite was sent to me -> play chime & show banner!
  if (inv.status === 'pending' && inv.to_player_id === profile.id) {
    if (isTeacher && !teacherVisible) return;
    const alreadyHad = pendingInvites.some((x) => x.id === inv.id);
    if (!alreadyHad) {
      pendingInvites = [inv, ...pendingInvites];
      if (screen === 'lobby') {
        tone(true);
        renderInviteAlerts();
        renderRoster();
      }
    }
    return;
  }

  // Any other change involving me (cancelled/expired/etc.) -> refresh cleanly
  if (inv.from_player_id === profile.id || inv.to_player_id === profile.id) {
    clearTimeout(invitesRefreshTimer);
    invitesRefreshTimer = setTimeout(refreshPendingInvites, 150);
  }
}

function renderInviteAlerts() {
  const box = $('inviteAlerts');
  if (!box) return;
  const incoming = pendingInvites.filter((x) => x.status === 'pending' && x.to_player_id === profile.id);
  const outgoing = pendingInvites.filter((x) => x.status === 'pending' && x.from_player_id === profile.id);

  if (!incoming.length && !outgoing.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }

  box.hidden = false;
  const nodes = [];

  for (const inv of incoming) {
    const card = document.createElement('div');
    card.className = 'invite-card';

    const left = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'invite-text';
    const incomingGame = getGame(inv.game_type);
    title.textContent = `⚔️ ${inv.from_name} 님이 ${incomingGame.icon} ${incomingGame.label} 대국을 신청했어요!`;
    const sub = document.createElement('div');
    sub.className = 'invite-sub';
    sub.textContent = `수락하면 바로 ${incomingGame.label}판이 열리고 대국이 시작돼요.`;
    left.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'invite-actions';

    const noBtn = document.createElement('button');
    noBtn.className = 'taupe small-btn';
    noBtn.textContent = '❌ 거절';
    noBtn.onclick = () => handleDeclineInvite(inv);

    const yesBtn = document.createElement('button');
    yesBtn.className = 'green small-btn';
    yesBtn.textContent = '✅ 수락하기';
    yesBtn.onclick = () => handleAcceptInvite(inv, yesBtn);

    actions.append(noBtn, yesBtn);
    card.append(left, actions);
    nodes.push(card);
  }

  for (const inv of outgoing) {
    const card = document.createElement('div');
    card.className = 'invite-card outgoing';

    const left = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'invite-text';
    title.textContent = `⏳ ${inv.to_name} 님에게 ${getGame(inv.game_type).label} 대국을 신청했어요…`;
    const sub = document.createElement('div');
    sub.className = 'invite-sub';
    sub.textContent = '상대방이 수락하면 자동으로 대국 화면으로 이동해요.';
    left.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'invite-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'taupe small-btn';
    cancelBtn.textContent = '신청 취소';
    cancelBtn.onclick = () => handleCancelInvite(inv);

    actions.append(cancelBtn);
    card.append(left, actions);
    nodes.push(card);
  }

  box.replaceChildren(...nodes);
}

function buildEffectiveRoster() {
  // Map player_id -> active playing match from DB so "대국 중" is always 100% accurate
  const activeByPlayer = new Map();
  for (const r of activeMatches) {
    if (r.status !== 'playing') continue;
    if (r.black_player_id) {
      activeByPlayer.set(r.black_player_id, {
        roomCode: r.room_code,
        opponentName: r.white_name || '상대방',
        name: r.black_name,
      });
    }
    if (r.white_player_id) {
      activeByPlayer.set(r.white_player_id, {
        roomCode: r.room_code,
        opponentName: r.black_name || '상대방',
        name: r.white_name,
      });
    }
  }

  const byId = new Map();
  for (const f of lobbyFriends) {
    const active = activeByPlayer.get(f.player_id);
    const playing = Boolean(active || f.state === 'playing');
    byId.set(f.player_id, {
      player_id: f.player_id,
      name: f.name || active?.name || '',
      role: f.role || 'student',
      state: playing ? 'playing' : 'lobby',
      hidden: Boolean(f.hidden),
      opponent_name: active?.opponentName || f.opponent_name || null,
      room_code: active?.roomCode || f.room_code || null,
    });
  }

  // Ensure anyone currently playing in DB appears in roster as "대국 중" even if presence briefly drops
  for (const [pid, info] of activeByPlayer.entries()) {
    if (!byId.has(pid)) {
      byId.set(pid, {
        player_id: pid,
        name: info.name || '참가자',
        role: 'student',
        state: 'playing',
        hidden: false,
        opponent_name: info.opponentName,
        room_code: info.roomCode,
      });
    }
  }

  // Always include self if connected (hidden teachers will be filtered out by filterVisibleRoster)
  if (!byId.has(profile.id)) {
    byId.set(profile.id, {
      player_id: profile.id,
      name: profile.name || '',
      role: isTeacher ? 'teacher' : 'student',
      state: 'lobby',
      hidden: Boolean(isTeacher && !teacherVisible),
      opponent_name: null,
      room_code: null,
    });
  } else {
    byId.get(profile.id).hidden = Boolean(isTeacher && !teacherVisible);
  }

  return filterVisibleRoster([...byId.values()]).sort((a, b) => {
    const rank = (x) => (!x.name ? 2 : x.state === 'playing' ? 1 : 0);
    return rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '', 'ko');
  });
}

function renderRoster() {
  const grid = $('rosterGrid');
  if (!grid) return;

  const roster = buildEffectiveRoster();
  // Players of the same match share one card ("A vs B"), so the separate match list is no longer needed
  const { singles, matches, playerCount } = groupRosterByMatch(roster, activeMatches);
  const waiting = singles.filter((p) => p.name);
  const unnamed = singles.filter((p) => !p.name);

  $('rosterCounts').textContent =
    `전체 ${roster.length}명 · 🟢 대기 중 ${waiting.length}명 · 🔥 대국 중 ${matches.length}판(${playerCount}명)`;

  const asPlayer = (p) => ({ kind: 'player', p });
  const asMatch = (m) => ({ kind: 'match', m });
  let items;
  if (rosterFilter === 'waiting') items = waiting.map(asPlayer);
  else if (rosterFilter === 'playing') items = matches.map(asMatch);
  else items = [...waiting.map(asPlayer), ...matches.map(asMatch), ...unnamed.map(asPlayer)];

  if (!items.length) {
    grid.innerHTML =
      rosterFilter === 'playing'
        ? '<p class="muted">현재 대국 중인 친구가 없어요.</p>'
        : '<p class="muted">표시할 친구가 아직 없어요.</p>';
    return;
  }

  const outgoingToIds = new Set(
    pendingInvites
      .filter((x) => x.status === 'pending' && x.from_player_id === profile.id)
      .map((x) => x.to_player_id)
  );
  const incomingFromMap = new Map(
    pendingInvites
      .filter((x) => x.status === 'pending' && x.to_player_id === profile.id)
      .map((x) => [x.from_player_id, x])
  );

  grid.replaceChildren(
    ...items.map((it) =>
      it.kind === 'match' ? buildMatchCard(it.m) : buildPlayerCard(it.p, outgoingToIds, incomingFromMap)
    )
  );
}

function buildPlayerCard(p, outgoingToIds, incomingFromMap) {
  const isMe = p.player_id === profile.id;
  const hasName = Boolean(p.name);

  const card = document.createElement('div');
  card.className = 'roster-item' + (isMe ? ' me' : '');

  const top = document.createElement('div');
  top.className = 'roster-item-top';

  const nameEl = document.createElement('div');
  nameEl.className = 'roster-name';
  const rolePrefix = p.role === 'teacher' ? '👩‍🏫 ' : '';
  nameEl.textContent = hasName
    ? `${rolePrefix}${p.name}${isMe ? ' (나)' : ''}`
    : `${rolePrefix}이름 입력 중…${isMe ? ' (나)' : ''}`;

  const stateEl = document.createElement('span');
  stateEl.className = 'roster-state ' + (hasName ? 'waiting' : 'unnamed');
  stateEl.textContent = hasName ? '🟢 대기 중' : '이름 미입력';

  top.append(nameEl, stateEl);

  const sub = document.createElement('div');
  sub.className = 'roster-sub';
  if (isMe) {
    sub.textContent = hasName ? '친구들의 신청을 받을 수 있어요' : '위에서 이름을 저장해 주세요';
  } else if (!hasName) {
    sub.textContent = '친구가 이름을 입력하면 신청할 수 있어요';
  } else {
    sub.textContent = '대국 신청 가능';
  }

  const btnRow = document.createElement('div');
  btnRow.className = 'roster-btn-row';

  if (isMe) {
    const meBtn = document.createElement('button');
    meBtn.className = 'taupe tiny-btn';
    meBtn.disabled = true;
    meBtn.textContent = hasName ? '🟢 대기 중 (나)' : '이름 입력 필요';
    btnRow.append(meBtn);
  } else if (incomingFromMap.has(p.player_id)) {
    const inc = incomingFromMap.get(p.player_id);
    const accBtn = document.createElement('button');
    accBtn.className = 'green tiny-btn';
    accBtn.textContent = '✅ 신청 수락';
    accBtn.onclick = () => handleAcceptInvite(inc, accBtn);
    btnRow.append(accBtn);
  } else if (outgoingToIds.has(p.player_id)) {
    const waitBtn = document.createElement('button');
    waitBtn.className = 'blue tiny-btn';
    waitBtn.disabled = true;
    waitBtn.textContent = '⏳ 수락 대기 중…';
    btnRow.append(waitBtn);
  } else {
    const reqBtn = document.createElement('button');
    const hiddenTeacher = isTeacher && !teacherVisible;
    reqBtn.className = (hiddenTeacher ? 'taupe' : 'green') + ' tiny-btn';
    reqBtn.textContent = hiddenTeacher ? '🙈 보이기 켜고 신청' : `⚔️ ${getGame(inviteGame).label} 신청`;
    reqBtn.disabled = !hasName || !onlineSettings.online_enabled || hiddenTeacher;
    reqBtn.onclick = () => handleSendInvite(p, reqBtn);
    btnRow.append(reqBtn);
  }

  card.append(top, sub, btnRow);
  return card;
}

function buildMatchCard(m) {
  const roleById = new Map(m.players.map((p) => [p.player_id, p.role]));
  const isMine = m.players.some((p) => p.player_id === profile.id);

  const card = document.createElement('div');
  card.className = 'roster-item playing match-card' + (isMine ? ' me' : '');

  const top = document.createElement('div');
  top.className = 'roster-item-top';
  const stateEl = document.createElement('span');
  stateEl.className = 'roster-state playing';
  stateEl.textContent = '🔥 대국 중';
  const movesEl = document.createElement('span');
  movesEl.className = 'match-moves';
  movesEl.textContent = [gameBadge(m.game_type), m.move_count != null ? `${m.move_count}수째` : '']
    .filter(Boolean)
    .join(' · ');
  top.append(stateEl, movesEl);

  const label = (id, name, fallback) => {
    const prefix = id && roleById.get(id) === 'teacher' ? '👩‍🏫 ' : '';
    const me = id && id === profile.id ? ' (나)' : '';
    return `${prefix}${name || fallback}${me}`;
  };
  const names = document.createElement('div');
  names.className = 'match-names';
  const black = document.createElement('span');
  black.className = 'match-player';
  const seat1 = seatInfo(m.game_type, 1);
  const seat2 = seatInfo(m.game_type, 2);
  black.textContent = `${seat1.icon} ${label(m.black_player_id, m.black_name, seat1.name)}`;
  const vs = document.createElement('span');
  vs.className = 'match-vs';
  vs.textContent = 'vs';
  const white = document.createElement('span');
  white.className = 'match-player';
  white.textContent = `${seat2.icon} ${label(m.white_player_id, m.white_name, seat2.name)}`;
  names.append(black, vs, white);

  const btnRow = document.createElement('div');
  btnRow.className = 'roster-btn-row';
  if (m.room_code) {
    const watchBtn = document.createElement('button');
    watchBtn.className = 'blue tiny-btn';
    watchBtn.textContent = isMine ? '↩ 내 대국으로' : '👀 관전';
    watchBtn.onclick = () => spectateRoom(m.room_code);
    btnRow.append(watchBtn);
    if (isTeacher) {
      const closeBtn = document.createElement('button');
      closeBtn.className = 'danger tiny-btn';
      closeBtn.textContent = '종료';
      closeBtn.onclick = () => confirmTeacherCloseRoom(m);
      btnRow.append(closeBtn);
    }
  } else {
    const busyBtn = document.createElement('button');
    busyBtn.className = 'taupe tiny-btn';
    busyBtn.disabled = true;
    busyBtn.textContent = '현재 대국 진행 중';
    btnRow.append(busyBtn);
  }

  card.append(top, names, btnRow);
  return card;
}

function confirmTeacherCloseRoom(m) {
  dialog(
    '이 대국을 종료할까요?',
    `<p>${getGame(m.game_type).label}: <b>${escapeHtml(m.black_name || '선수 1')}</b> vs <b>${escapeHtml(
      m.white_name || '선수 2'
    )}</b> 대국이 종료되고, 두 학생 모두 대기실로 돌아가요.</p>`,
    [
      ['취소', () => {}],
      ['종료하기', () => handleTeacherCloseRoom(m.room_code)],
    ]
  );
}

async function handleSendInvite(targetPlayer, btn) {
  if (isTeacher && !teacherVisible) {
    $('lobbyMessage').textContent = '대국을 신청하려면 먼저 교사 관리에서 [🙋 학생에게 보이기]를 켜 주세요!';
    return;
  }
  const myName = sanitizeNickname($('nicknameInput').value) || profile.name;
  if (!myName) {
    $('lobbyMessage').textContent = '먼저 내 이름을 입력하고 저장해 주세요!';
    $('nicknameInput').focus();
    return;
  }
  if (myName !== profile.name) {
    profile = savePlayerNickname(myName);
    renderNickStatus();
    await syncPresenceState();
  }

  btn.disabled = true;
  const gameLabel = getGame(inviteGame).label;
  $('lobbyMessage').textContent = `${targetPlayer.name} 님에게 ${gameLabel} 대국을 신청하고 있어요…`;
  try {
    const created = await sendMatchInvite({
      fromId: profile.id,
      fromName: myName,
      toId: targetPlayer.player_id,
      toName: targetPlayer.name,
      gameType: inviteGame,
    });
    pendingInvites = [
      created,
      ...pendingInvites.filter((x) => x.from_player_id !== profile.id),
    ];
    $('lobbyMessage').textContent = `⚔️ ${targetPlayer.name} 님에게 ${gameLabel} 대국을 신청했어요! 수락하면 바로 시작해요.`;
    renderInviteAlerts();
    renderRoster();
  } catch (err) {
    $('lobbyMessage').textContent = err?.message || '대국 신청에 실패했어요.';
    btn.disabled = false;
    console.error(err);
  }
}

async function handleCancelInvite(inv) {
  try {
    await cancelMatchInvite(inv.id);
    pendingInvites = pendingInvites.filter((x) => x.id !== inv.id);
    $('lobbyMessage').textContent = '대국 신청을 취소했어요.';
    renderInviteAlerts();
    renderRoster();
  } catch (err) {
    console.error(err);
  }
}

async function handleDeclineInvite(inv) {
  try {
    await declineMatchInvite(inv.id);
    pendingInvites = pendingInvites.filter((x) => x.id !== inv.id);
    $('lobbyMessage').textContent = `${inv.from_name} 님의 대국 신청을 거절했어요.`;
    renderInviteAlerts();
    renderRoster();
  } catch (err) {
    console.error(err);
  }
}

async function handleAcceptInvite(inv, btn) {
  const myName = sanitizeNickname($('nicknameInput').value) || profile.name || inv.to_name;
  if (!myName) {
    $('lobbyMessage').textContent = '먼저 내 이름을 입력해 주세요!';
    $('nicknameInput').focus();
    return;
  }
  if (myName !== profile.name) {
    profile = savePlayerNickname(myName);
  }

  if (btn) btn.disabled = true;
  $('lobbyMessage').textContent = '대국을 시작하는 중…';
  try {
    const res = await acceptMatchInvite({
      inviteId: inv.id,
      accepterId: profile.id,
      accepterName: myName,
    });
    if (res?.ok && res.room) {
      pendingInvites = [];
      tone(true);
      await launchOnlineGame(res.room);
    } else {
      $('lobbyMessage').textContent = res?.error || '대국 수락에 실패했어요.';
      await refreshPendingInvites();
      await refreshActiveMatches();
    }
  } catch (err) {
    $('lobbyMessage').textContent = '대국 수락 중 오류가 발생했어요.';
    if (btn) btn.disabled = false;
    console.error(err);
  }
}

async function spectateRoom(roomCode) {
  try {
    const room = await fetchRoomByCode(roomCode);
    if (!room || room.status === 'abandoned') {
      $('lobbyMessage').textContent = '이미 종료된 대국이에요.';
      await refreshActiveMatches();
      return;
    }
    await launchOnlineGame(room);
  } catch (err) {
    $('lobbyMessage').textContent = '관전 연결에 실패했어요.';
    console.error(err);
  }
}

async function launchOnlineGame(room) {
  // Realtime notice and the polling safety net can both try to open the same match
  if (screen === 'game' && mode === 'online' && onlineRoom?.room_code === room?.room_code) return;
  cancelAI();
  mode = 'online';
  replayMatch = null;
  onlineRoom = null;
  exitingRoom = false;
  shownFinishKey = room.status === 'finished' ? `${room.room_code}:${room.round_no}` : null;
  show('game');
  applyOnlineRoomState(room);
  await syncPresenceState();

  try {
    await subscribeRoom(room.room_code, {
      playerId: profile.id,
      playerName: profile.name || '오목친구',
      onRoomUpdate: (updated) => applyOnlineRoomState(updated),
      onPresence: (list) => {
        onlinePresence = list;
        if (mode === 'online' && screen === 'game') renderOnlineSidebar();
      },
      onSettingsChange: (nextSettings) => {
        onlineSettings = nextSettings;
        if (mode === 'online' && screen === 'game' && !nextSettings.online_enabled) {
          if ($('dialog').open) $('dialog').close();
          returnToLobbyAfterMatch('🔒 선생님이 온라인 대국장을 닫았어요.');
        }
      },
    });
  } catch (err) {
    $('message').textContent = '실시간 연결이 불안정해요. 잠시 후 다시 시도해 주세요.';
    console.error(err);
  }
}

// ===== Match History & Replay =====
async function openHistory(tab = historyTab) {
  historyTab = tab;
  if (onlineRoom) await cleanupRoomLocalState();
  show('history');
  updateHistoryTabs();
  try {
    isTeacher = await checkTeacherSession();
  } catch {}
  await loadHistory();
}

function updateHistoryTabs() {
  document.querySelectorAll('[data-htab]').forEach((btn) => {
    const active = btn.dataset.htab === historyTab;
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

async function loadHistory() {
  const request = ++historyRequest;
  const box = $('historyContent');
  box.innerHTML = '<p class="muted">대국 기록을 불러오는 중…</p>';
  try {
    const modeFilter = historyTab === 'all' ? 'all' : 'online';
    const limit = historyTab === 'rank' ? 200 : 50;
    const records = await fetchMatchHistory({ mode: modeFilter, limit });
    if (screen !== 'history' || request !== historyRequest) return;
    historyCache = records;
    renderHistoryContent();
  } catch (err) {
    if (screen !== 'history' || request !== historyRequest) return;
    box.innerHTML = '<p class="muted">기록을 불러오지 못했어요. 새로고침을 눌러 주세요.</p>';
    console.error(err);
  }
}

function renderHistoryContent() {
  const box = $('historyContent');
  if (historyTab === 'rank') {
    // One ranking per game: chess results never mix into the omok ranking
    const picker = document.createElement('div');
    picker.className = 'rank-games game-picker';
    for (const id of GAME_ORDER) {
      const g = getGame(id);
      const b = document.createElement('button');
      b.textContent = `${g.icon} ${g.label} 랭킹`;
      b.classList.toggle('selected', id === rankGame);
      b.setAttribute('aria-pressed', String(id === rankGame));
      b.onclick = () => {
        rankGame = id;
        renderHistoryContent();
      };
      picker.append(b);
    }
    const rows = computeLeaderboard(historyCache.filter((m) => (m.game_type || 'omok') === rankGame));
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = `아직 저장된 온라인 ${getGame(rankGame).label} 기록이 없어요. 친구와 첫 판을 둬 보세요!`;
      box.replaceChildren(picker, empty);
      return;
    }
    const table = document.createElement('table');
    table.className = 'rank-table';
    table.innerHTML =
      '<thead><tr><th>순위</th><th>이름</th><th>승</th><th>패</th><th>무</th><th>승률</th></tr></thead><tbody></tbody>';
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
    box.replaceChildren(picker, table);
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
        ? `🌐 온라인 ${getGame(m.game_type).label}`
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
        : m.reason === 'checkmate'
        ? `${seatInfo(m.game_type, m.winner).icon} ${m.winner_name} ${m.game_type === 'janggi' ? '외통' : '체크메이트'} 승`
        : m.reason === 'score'
        ? `🧮 ${m.winner_name} 점수 승`
        : m.reason === 'goal'
        ? `🏁 ${m.winner_name} 승`
        : `🎉 ${m.winner_name} 승`;

    const timeSpan = document.createElement('span');
    timeSpan.className = 'match-meta';
    timeSpan.textContent = formatRelativeTime(m.played_at);

    top.append(pill, winBadge, timeSpan);

    const players = document.createElement('div');
    players.className = 'match-players';
    players.textContent = `${seatInfo(m.game_type, 1).icon} ${m.black_name} vs ${seatInfo(m.game_type, 2).icon} ${m.white_name}`;

    const meta = document.createElement('div');
    meta.className = 'match-meta';
    meta.textContent = `${m.move_count}수`;

    main.append(top, players, meta);

    const actions = document.createElement('div');
    actions.className = 'match-actions';

    const btn = document.createElement('button');
    btn.className = 'blue small-btn';
    btn.textContent = '▶ 기보 보기';
    btn.onclick = () => startReplay(m);

    const delBtn = document.createElement('button');
    delBtn.className = 'danger small-btn';
    delBtn.textContent = '🗑️ 삭제';
    delBtn.onclick = () => handleDeleteMatch(m);

    actions.append(btn, delBtn);
    item.append(main, actions);
    list.append(item);
  }
  box.replaceChildren(list);
}

function handleDeleteMatch(match) {
  if (!isTeacher) {
    openTeacherLoginDialog(
      () => confirmDeleteMatch(match),
      '대국 기록을 삭제하려면 교사 비밀번호를 입력해 주세요.'
    );
    return;
  }
  confirmDeleteMatch(match);
}

function confirmDeleteMatch(match) {
  dialog(
    '대국 기록을 삭제할까요?',
    `<p><b>⚫ ${escapeHtml(match.black_name)} vs ⚪ ${escapeHtml(match.white_name)}</b> (${match.move_count}수)<br>삭제한 기록은 복구할 수 없으며 랭킹에서도 제외돼요.</p>`,
    [
      ['취소', () => {}],
      [
        '삭제하기',
        async () => {
          try {
            const res = await teacherDeleteMatch(match.id);
            if (res?.ok) {
              historyCache = historyCache.filter((item) => item.id !== match.id);
              renderHistoryContent();
            } else {
              if (res?.error?.includes('인증') || res?.error?.includes('만료') || res?.error?.includes('로그인')) {
                isTeacher = false;
                openTeacherLoginDialog(
                  () => confirmDeleteMatch(match),
                  '교사 인증이 만료되었어요. 비밀번호를 다시 입력해 주세요.'
                );
              } else {
                dialog('삭제 실패', `<p>${escapeHtml(res?.error || '기록을 삭제하지 못했어요.')}</p>`);
              }
            }
          } catch (err) {
            console.error(err);
            dialog('삭제 실패', '<p>네트워크 오류로 기록을 삭제하지 못했어요.</p>');
          }
        },
      ],
    ]
  );
}

function startReplay(match) {
  cancelAI();
  mode = 'replay';
  replayMatch = match;
  moves = Array.isArray(match.moves) ? match.moves : [];
  winning = Array.isArray(match.winning_line) ? match.winning_line : [];
  replayStep = moves.length;
  gameType = match.game_type || 'omok';
  pieceFlip = false;
  pieceSelected = null;
  yutSelected = null;
  if (gameType === 'yut') yutState = yut.replay(moves, replayStep);
  else if (isPieceGame()) pieceState = gameRules().replay(moves, replayStep);
  board = gameType !== 'omok' ? fresh() : rebuildBoard(moves, replayStep);
  over = true;
  turn = 1;
  show('game');
  $('message').textContent = '◀ 이전 / 다음 ▶ 버튼으로 한 수씩 복기해 보세요.';
  render();
}

function setReplayStep(next) {
  if (mode !== 'replay') return;
  replayStep = Math.max(0, Math.min(moves.length, next));
  if (gameType === 'yut') yutState = yut.replay(moves, replayStep);
  else if (isPieceGame()) pieceState = gameRules().replay(moves, replayStep);
  else board = rebuildBoard(moves, replayStep);
  tone();
  render();
}

// ===== Event Wiring =====
$('onlineBtn').onclick = () => openLobby();
$('lobbyRetry').onclick = async () => {
  const visit = ++lobbyVisit;
  $('lobbyRetry').hidden = true;
  await unsubscribeLobby();
  if (screen === 'lobby' && visit === lobbyVisit) await openLobby();
};
function openSetup(playMode, type = localGame) {
  mode = playMode;
  localGame = type;
  show('setup');
}
$('ai').onclick = () => openSetup('ai');
$('pvp').onclick = () => openSetup('pvp');
$('continue').onclick = restore;
document.querySelectorAll('[data-home-game]').forEach((button) => {
  const type = button.dataset.homeGame;
  button.onclick = () => {
    dialog(`${getGame(type).label} · 어떻게 할까요?`, `<div class="mode-options" role="group" aria-label="대결 방법">
      <button type="button" class="gold" data-play="online">🌐 온라인 친구와 대결</button>
      <button type="button" class="blue" data-play="ai">🤖 컴퓨터와 대결</button>
      <button type="button" class="pink" data-play="pvp">👫 짝과 대결</button>
    </div>`, [['닫기', () => {}]]);
    $('dialogBody').querySelectorAll('[data-play]').forEach((choice) => {
      choice.onclick = () => {
        $('dialog').close();
        if (choice.dataset.play === 'online') {
          selectInviteGame(type);
          openLobby();
        } else {
          openSetup(choice.dataset.play, type);
        }
      };
    });
    $('dialogBody').querySelector('button').focus();
  };
});
$('historyBtn').onclick = () => openHistory('online');
$('lobbyHistoryBtn').onclick = () => openHistory('online');
$('historyOnlineBtn').onclick = () => openLobby();
$('refreshHistoryBtn').onclick = loadHistory;
$('rules').onclick = () => rules('omok');
$('rulesInLobby').onclick = () => rules(inviteGame);

// Teacher events
$('teacherAuthBtn').onclick = () => {
  if (isTeacher) {
    $('teacherPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else {
    openTeacherLoginDialog();
  }
};
$('teacherLogoutBtn').onclick = async () => {
  await teacherLogout();
  isTeacher = false;
  teacherVisible = false;
  renderLobbyAccess();
  await syncPresenceState();
};
$('teacherChangePinBtn').onclick = openTeacherChangePinDialog;
$('toggleOnlineBtn').onclick = () => handleToggleOnlineEnabled();
$('toggleTeacherVisibleBtn').onclick = handleToggleTeacherVisible;
$('teacherCloseAllBtn').onclick = handleTeacherCloseAllRooms;

// Nickname save
$('saveNickBtn').onclick = async () => {
  const clean = sanitizeNickname($('nicknameInput').value);
  if (!clean) {
    $('lobbyMessage').textContent = '이름을 입력해 주세요!';
    $('nicknameInput').focus();
    return;
  }
  profile = savePlayerNickname(clean);
  $('nicknameInput').value = profile.name;
  $('lobbyMessage').textContent = `✅ '${profile.name}' 이름으로 저장되었어요!`;
  renderNickStatus();
  await syncPresenceState();
  renderRoster();
};
$('nicknameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('saveNickBtn').click();
});

// Game picker for invites
function renderGamePicker() {
  document.querySelectorAll('[data-game]').forEach((b) => {
    const on = b.dataset.game === inviteGame;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
function selectInviteGame(type) {
  inviteGame = type;
  try {
    localStorage.setItem(INVITE_GAME_KEY, inviteGame);
  } catch {}
  renderGamePicker();
}
document.querySelectorAll('[data-game]').forEach((btn) => {
  btn.onclick = () => {
    selectInviteGame(btn.dataset.game);
    renderRoster();
  };
});
renderGamePicker();

// Roster filters
document.querySelectorAll('[data-rfilter]').forEach((btn) => {
  btn.onclick = () => {
    rosterFilter = btn.dataset.rfilter;
    document.querySelectorAll('[data-rfilter]').forEach((b) => {
      b.classList.toggle('selected', b.dataset.rfilter === rosterFilter);
    });
    renderRoster();
  };
});


const SETUP_FIRST = {
  omok: '먼저 두는 사람이 <b>검은 돌</b>',
  chess: '먼저 두는 사람이 <b>백(흰 말)</b>',
  janggi: '먼저 두는 쪽이 <b>초(초록 말)</b>',
  yut: '먼저 던지는 쪽이 <b>파랑 말</b>',
};
function updateSetup() {
  const ai = mode === 'ai';
  document.querySelectorAll('[data-sgame]').forEach((b) => {
    const on = b.dataset.sgame === localGame;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', String(on));
  });
  $('setupTitle').innerHTML = ai ? '어떤 게임, 어떤 컴퓨터와<br>겨뤄 볼까요?' : '짝과 어떤 게임을<br>해 볼까요?';
  $('setupEyebrow').textContent = ai ? '나에게 딱 맞는 도전' : '한 기기에서 둘이 번갈아';
  $('aiOptions').hidden = !ai;
  $('levels').hidden = !ai;
  $('pvpStart').hidden = ai;
  $('firstHint').innerHTML = `누가 먼저 할까요? ${SETUP_FIRST[localGame]}`;
  $('pvpHint').innerHTML = `${SETUP_FIRST[localGame]}예요. 차례가 되면 번갈아 가며 화면을 눌러요.`;
  $('humanFirst').textContent = `${seatInfo(localGame, 1).icon} 내가 먼저`;
  $('aiFirst').textContent = `${seatInfo(localGame, 2).icon} 컴퓨터 먼저`;
  updateFirst();
}
document.querySelectorAll('[data-sgame]').forEach((b) => {
  b.onclick = () => {
    localGame = b.dataset.sgame;
    updateSetup();
  };
});
$('pvpGo').onclick = startLocal;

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
      save();
      show('home');
      return;
    }
    if (screen === 'game' && mode === 'online' && onlineRoom) {
      if (onlineRole.color > 0 && onlineRoom.status === 'playing') {
        dialog(
          '처음으로 돌아갈까요?',
          '<p>진행 중인 대국에서 나가면 기권 처리되고 상대방도 대기실로 돌아가요.</p>',
          [
            ['계속 두기', () => {}],
            [
              '기권하고 나가기',
              async () => {
                try {
                  await exitOnlineRoom({
                    room: onlineRoom,
                    playerId: profile.id,
                    playerName: profile.name,
                  });
                } catch (err) {
                  console.error(err);
                }
                await cleanupRoomLocalState();
                show('home');
              },
            ],
          ]
        );
        return;
      }
      if (onlineRole.color > 0 && onlineRoom.status === 'finished') {
        try {
          await exitOnlineRoom({
            room: onlineRoom,
            playerId: profile.id,
            playerName: profile.name,
          });
        } catch (err) {
          console.error(err);
        }
      }
      await cleanupRoomLocalState();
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
      handleExitOnlineMatch(true);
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
    await handleExitOnlineMatch(false);
    return;
  }
  if (mode === 'pvp') {
    rules(gameType);
    return;
  }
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

// Reconcile state when returning to browser tab
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible') return;
  if (screen === 'game' && mode === 'online' && onlineRoom) {
    try {
      const [latest, settings] = await Promise.all([
        fetchRoomByCode(onlineRoom.room_code),
        fetchOnlineSettings(),
      ]);
      onlineSettings = settings;
      if (latest) applyOnlineRoomState(latest);
    } catch {}
  } else if (screen === 'lobby') {
    try {
      onlineSettings = await fetchOnlineSettings();
      renderLobbyAccess();
      await Promise.all([refreshActiveMatches(), refreshPendingInvites()]);
    } catch {}
  }
});

soundButton();
renderContinue();
