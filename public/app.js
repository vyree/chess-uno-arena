'use strict';
/* Chess + UNO Arena — client. NO game rules here; only rendering + sending intents. */

// Coin event labels (Sensei 2026-12-27): Ludo x4 / UNO x2 until
// 10 Jan 2027 23:59 WIB. Server coinRules.js is authoritative for
// payouts; this only hides the card label after the window ends.
const COIN_EVENT_END_MS = Date.parse('2027-01-10T23:59:59+07:00');
if (Date.now() > COIN_EVENT_END_MS) {
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.gc-event').forEach((el) => el.remove());
  });
}

const S = {
  ws: null, playerId: null, nickname: '', game: 'chess',
  roomCode: null, players: [], leaderId: null,
  screen: 'screen-landing', // current screen id (set by showScreen; voice UI reads it)
  voiceEnabled: true, // Voice chat (Sensei 2026-11-19): server flag from welcome (VOICE_ENABLED env, default ON)
  myReady: false, countdownEndsAt: null, // Opsi B: dealer countdown
  zoneColor: null, // 2026-11-06: my lobby zone color (Ludo, Sensei)
  chess: null, uno: null, unoMeta: {}, truth: null,
  selected: null, legalMoves: [],
  saidUnoArmed: false, deadline: null, helloSent: false,
  welcomed: false, queue: [], // Misi 4B: outbound queue gated on 'welcome'
  lastFrameAt: 0, lastPingAt: 0, // Bug 1 fix B: heartbeat bookkeeping
  spectating: false, resultsOpen: false, pendingLobby: null, ngintip: false, // 2026-11-06: results -> confirm -> lobby; ngintip = watching via the Ngintip menu
  referee: false, isTournament: false, tournamentTitle: null, // Turnamen (Sensei 2026-11-21): wasit room turnamen — menonton + jeda/kick; bukan pemain
  t2List: null, t2Archive: null, t2Detail: null, t2DetailId: null, t2DetailFrom: 'list', // Turnamen v2 (Fase 1, 2026-11-25): pendaftaran + arsip — daftar/detail/arsip dari server; t2DetailFrom = 'list' | 'archive' (tombol kembali)
  t2History: null, _t2HistAt: 0, // Turnamen v2: riwayat turnamen saya (cache + throttle 1 menit, pola leaderboard)
  paused: false, pauseEndsAt: null, // Turnamen Fase 2: jeda wasit (maks 5 menit, lalu auto-resume)
  account: null, loggedIn: false, // Login WAJIB (Opsi A, Sensei 2026-11-19) — akun server (Coin/koleksi); tidak ada lagi tamu
  accountUpdatedAt: null, profileAwaiting: false, // Profile sync (2026-11-07): newest applied account version + whether a set_profile still waits for its account reply
  leaderboard: null, // Fase 5: ranking mingguan dari server (nickname + level + XP mingguan)
  inbox: null, inboxOpen: false, // Inbox (2026-11-07, Sensei): pesan developer + hadiah gratis
  maintenance: null, // Maintenance (2026-11-07, Sensei): last public state from GET /maintenance or WS
  maintenanceInfo: null, // Last maintenance notice pushed over WS; set only while the server rejects us
  fbUser: null, profileNickname: null,
  _authResolved: false, _authWaiters: null, // 2026-11-10: first Firebase Auth resolution; the rejoin waits for it (see waitForAuth)
  _rejoinPending: false, _rejoinRetried: false, // 2026-11-10: a rejoin in flight + its one token retry (see retryRejoinOnce)
  clientLogs: [], // 2026-11-06 (Fase 1): outbound client log queue
};

const PIECES = {
  wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙',
  bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟',
};
const UNO_LABEL = { skip: '⊘', reverse: '⇄', draw2: '+2', wild: 'W', wild4: '+4', reverseBlack: '⇄', nullWhite: '✕', reset: '↻', negate: '≠' };

const $ = (id) => document.getElementById(id);

// ---------- utils ----------
const toastQueue = [];
function toast(msg, ms) {
  const t = $('toast');
  if (!t.classList.contains('hidden') && toastQueue.length < 2) { toastQueue.push([msg, ms]); return; }
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => {
    t.classList.add('hidden');
    const next = toastQueue.shift();
    if (next) toast(next[0], next[1]);
  }, ms || 2600);
}
// The MABAR.io shell (header + tab bar) frames the three tab screens;
// game-flow screens (menu, lobby, arenas) run chrome-less and full-bleed.
const TAB_SCREENS = { 'screen-landing': 'home', 'screen-profile': 'profile', 'screen-settings': 'settings' };
const TAB_TITLES = { home: '', profile: '', settings: '' };

function showScreen(id) {
  S.screen = id;
  for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
  $(id).classList.remove('hidden');
  // No auto-scroll (Sensei 2026-11-10): switching screens must not yank the page.
  if (id !== 'screen-rocket' && typeof rocketStopAnims === 'function') rocketStopAnims();
  if (id !== 'screen-tower' && typeof tdBgmSync === 'function') tdBgmSync();
  if (id === 'screen-uno') layoutEmoteStrip();
  else closeEmotePopup();
  const tab = TAB_SCREENS[id];
  document.body.classList.toggle('on-tabs', !!tab);
  if (tab) {
    document.querySelectorAll('#tabbar .tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.tab === tab));
    $('hdr-title').textContent = TAB_TITLES[tab];
    if (id === 'screen-profile') renderProfile();
    if (id === 'screen-settings') syncSettings();
  }
  // Home interaktif: refresh the status strip when home shows, and
  // show the floating Arona companion only on home.
  if (id === 'screen-landing') renderHomeStatus();
  const homeArona = $('home-arona');
  if (homeArona) homeArona.classList.toggle('hidden', id !== 'screen-landing');
  syncShopFab();
  // Lobby interaktif: the fixed action bar + Arona companion live
  // outside #screen-lobby (the .screen fadein transform re-anchors
  // fixed descendants) and show only on the lobby screen.
  const lobbyBar = $('lobby-action-bar');
  if (lobbyBar) lobbyBar.classList.toggle('hidden', id !== 'screen-lobby');
  const lobbyArona = $('lobby-arona');
  if (lobbyArona) lobbyArona.classList.toggle('hidden', id !== 'screen-lobby');
  // Back guard: every screen change updates the navigation stack (the
  // stack is the source of truth for browser-back; see backGuardOnScreen).
  backGuardOnScreen(id);
  // Voice chat: the in-game mic FAB shows only on game screens, so a
  // screen change re-syncs the mic buttons (see syncVoiceUI).
  syncVoiceUI();
  // Turnamen: the referee bar + pause banner are fixed elements
  // outside the screens — re-sync them on every screen change.
  syncTournamentUI();
}
// Floating shop entry (Sensei 2026-12-17): visible only on the main
// menu after login — hidden on the login gate, in the lobby, and on
// every game screen. Called from showScreen and renderHomeStatus
// (the account can arrive while home is already showing). Arona
// keeps the shop: her bubble rotates shopkeeper lines while the
// pill is up, and the rotation stops the moment it hides.
function syncShopFab() {
  const fab = $('btn-shop-fab');
  const visible = S.screen === 'screen-landing' && S.loggedIn && S.account;
  if (fab) fab.classList.toggle('hidden', !visible);
  syncShopkeeperDialog(!!visible);
}
// Arona the shopkeeper (Sensei 2026-12-17): rotating shop greetings
// in her bubble while the Toko pill is up (pointer-events: none in
// CSS, so the bubble never blocks a tap).
const HOME_ARONA_SHOP_LINES = [
  'Mampir ke toko Arona yuk, Sensei~!',
  'Ada avatar baru lho, lihat-lihat dulu~!',
  'Coin-nya ditukar jadi gaya, Sensei~!',
];
let homeAronaShopIdx = 0;
let homeAronaShopTimer = null;
let homeAronaShopFadeTimer = null;
function syncShopkeeperDialog(visible) {
  if (!visible) {
    if (homeAronaShopTimer) { clearInterval(homeAronaShopTimer); homeAronaShopTimer = null; }
    if (homeAronaShopFadeTimer) { clearTimeout(homeAronaShopFadeTimer); homeAronaShopFadeTimer = null; }
    const b = $('home-arona-bubble');
    if (b) { b.classList.add('hidden'); b.classList.remove('fading'); }
    return;
  }
  if (homeAronaShopTimer) return; // already greeting
  showHomeAronaTip(HOME_ARONA_SHOP_LINES[homeAronaShopIdx], true);
  homeAronaShopTimer = setInterval(nextShopkeeperLine, 6500);
}
function nextShopkeeperLine() {
  const b = $('home-arona-bubble');
  if (!b) return;
  homeAronaShopIdx = (homeAronaShopIdx + 1) % HOME_ARONA_SHOP_LINES.length;
  b.classList.add('fading');
  if (homeAronaShopFadeTimer) clearTimeout(homeAronaShopFadeTimer);
  homeAronaShopFadeTimer = setTimeout(() => {
    b.textContent = HOME_ARONA_SHOP_LINES[homeAronaShopIdx];
    b.classList.remove('hidden', 'fading');
  }, 190);
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
// Modal confirm (e.g. exit confirmation) must NOT auto-close on game
// state updates (Sensei 2026-11-05): other players' actions re-render
// state, which used to kill the confirm dialog mid-click.
let modalIsConfirm = false;
let modalReturnFocus = null;
function showModal(title, bodyHTML, actions, cls) {
  modalReturnFocus = document.activeElement;
  modalIsConfirm = (cls === 'confirm');
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = bodyHTML;
  $('modal').querySelector('.modal-box').className = 'modal-box' + (cls ? ' ' + cls : '');
  const box = $('modal-actions');
  box.innerHTML = '';
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.cls || 'secondary');
    b.textContent = a.label;
    b.onclick = () => { modalIsConfirm = false; $('modal').classList.add('hidden'); a.onClick && a.onClick(); };
    box.appendChild(b);
  }
  $('modal').classList.remove('hidden');
  const first = box.querySelector('button'); if (first) first.focus();
}
function hideModal() { modalIsConfirm = false; $('modal').classList.add('hidden'); if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus(); modalReturnFocus = null; }
// Auto-hide only for non-confirm modals (game-over etc). Confirm dialogs
// stay until the user clicks Ya/Batal.
function hideModalUnlessConfirm() { if (!modalIsConfirm) hideModal(); }
// Themed exit confirmation (2026-11-01, Sensei): same look as the
// game-over box instead of the native browser confirm().
// `title` is optional ('Keluar?' by default). It MUST be a string:
// confirmLeaveGame is also wired directly as an onclick handler, so its
// first argument can be a click Event — a non-string title falls back
// to the default instead of rendering "[object PointerEvent]".
function confirmExit(message, onYes, title) {
  showModal(typeof title === 'string' && title ? title : 'Keluar?', `<p class="muted">${message}</p>`, [
    { label: 'Ya, keluar', cls: 'danger', onClick: onYes },
    { label: 'Batal', cls: 'secondary', onClick: null },
  ], 'confirm');
}
// Exit + surrender (2026-11-11, Sensei): two buttons on every game
// screen. "Keluar Game" hands the seat to a bot (rejoinable via
// "Masuk Lagi"); "Menyerah" disqualifies the player (0 points).
// Chess is the exception server-side: surrender ends the game at once.
function confirmLeaveGame(title) {
  confirmExit('Kursi kamu digantikan bot. Kamu bisa masuk lagi lewat tombol Masuk Lagi di daftar room.', () => send('leave_game'), title);
}
function confirmSurrender() {
  confirmExit('Kamu menyerah dan didiskualifikasi (0 poin). Pemain lain lanjut main. Tindakan ini tidak bisa dibatalkan.', () => send('surrender'));
}

// 2026-11-11 (Sensei, "tiba-tiba jadi penonton" bug): the "Keluar"
// button inside the spectate badge. Ngintip watchers go back to the
// watch list (unspectate); an ex-player leaves the game instead — the
// seat stays bot-held and rejoinable, like the normal Keluar Game.
function exitSpectating() {
  // Turnamen: the referee also leaves via unspectate (no seat to
  // leave_game from) — the room stands without them (scheme §3.5),
  // and left_room takes them back to the tournament list.
  if (S.ngintip || S.referee) send('unspectate');
  else send('leave_game');
}

// ---------- back guard (Sensei 2026-11-19) ----------
// Browser back / swipe-back must not throw the player out of the app:
// it navigates in-app (game -> lobby -> menu -> home) like the in-app
// <- button, and asks "Keluar game?" inside a live game or at home (the
// exit point). The app never used the History API before this; the
// design is a SINGLE trap entry, so the browser history can never
// accumulate stale screens:
//
//   [base entry] [trap entry]   <- the pointer normally sits on the trap
//
// Back always lands on the base entry (popstate); the handler navigates
// from the internal screen stack (the source of truth) and re-arms the
// trap at once. In-app navigation never touches the history — only the
// stack — so the <- buttons need no rewiring and can never desync it.
// BackGuardCore (public/backguard.js) holds the pure stack + decision
// logic and is unit-tested in Node; this section is the DOM wiring.
// Deliberately NO beforeunload (Sensei: only back/swipe is in scope).
const BackGuard = { started: false, exiting: false, stack: [] };

function backGuardCurrentScreen() {
  for (const s of document.querySelectorAll('.screen')) {
    if (!s.classList.contains('hidden')) return s.id;
  }
  return null;
}
function backGuardModalOpen() { return !$('modal').classList.contains('hidden'); }
function backGuardPickerOpen() {
  const p = $('picker-modal');
  return !!p && !p.classList.contains('hidden');
}
// Push a fresh trap entry. History can throw (e.g. sandboxed iframes):
// the guard then degrades to the in-app stack only — back just leaves
// the page, exactly like before this feature.
function backGuardRearm() {
  try { history.pushState({ bg: 'trap' }, ''); } catch (e) { /* history unavailable */ }
}
// Arm the guard as the gate opens into home: the current entry becomes
// the base, a trap is pushed on top, and the stack starts at home.
// Idempotent — a second welcome (reconnect) while already armed is a no-op.
function backGuardStart() {
  if (BackGuard.started) return;
  BackGuard.started = true;
  BackGuard.exiting = false;
  BackGuard.stack = ['screen-landing'];
  try {
    history.replaceState({ bg: 'base' }, '');
    history.pushState({ bg: 'trap' }, '');
  } catch (e) { /* history unavailable */ }
}
// Disarm (logout / session replaced / back to the gate): the gate has
// no history entries of its own, so back there behaves as before.
function backGuardReset() {
  BackGuard.started = false;
  BackGuard.exiting = false;
  BackGuard.stack = [];
}
// showScreen hook: keeps the stack in sync with what is actually shown.
// Runs after the rendering — it never changes what showScreen displays.
// The gate is never stacked (it disarms the guard instead).
function backGuardOnScreen(id) {
  if (!BackGuard.started) return;
  if (id === 'screen-login-gate') { backGuardReset(); return; }
  if (typeof BackGuardCore === 'undefined') return; // backguard.js failed to load — degrade gracefully
  BackGuard.stack = BackGuardCore.stackOnScreen(BackGuard.stack, id);
}
// Confirmed exit at home: go back past the base entry, leaving the app
// for whatever was before it. In a fresh tab there is no earlier entry —
// the traversal clamps to the base, popstate fires, and the handler
// below re-arms the trap instead of leaving (a browser limit, not a bug).
function backGuardExitApp() {
  BackGuard.exiting = true;
  try { history.go(-2); } catch (e) { BackGuard.exiting = false; }
}
function backGuardOnPopState() {
  if (!BackGuard.started) return;
  // A confirmed exit that could not leave the page (fresh tab: no entry
  // before the base) lands back here — re-arm and stay on home.
  if (BackGuard.exiting) { BackGuard.exiting = false; backGuardRearm(); return; }
  // Re-arm FIRST: the next back press (e.g. while a confirm modal is
  // open) must be caught again instead of leaving the page.
  backGuardRearm();
  const screen = backGuardCurrentScreen();
  if (!screen || screen === 'screen-login-gate') return;
  if (typeof BackGuardCore === 'undefined') return;
  const d = BackGuardCore.decideBack({
    screen,
    stack: BackGuard.stack,
    modalOpen: backGuardModalOpen(),
    pickerOpen: backGuardPickerOpen(),
    spectating: S.spectating,
    ngintip: S.ngintip,
    resultsOpen: S.resultsOpen,
  });
  if (d.action === 'close-overlay') {
    if (d.overlay === 'picker') closePicker(false);
    else hideModal();
    return;
  }
  if (d.action === 'confirm-exit-game') { confirmLeaveGame('Keluar game?'); return; }
  if (d.action === 'exit-spectating') { exitSpectating(); return; }
  // Back from the lobby leaves the room (like the Keluar button, minus
  // its confirm — Sensei: no modal outside a game). The server's
  // left_room reply navigates to the menu; leave_room is idempotent
  // server-side, so a stale lobby exits cleanly too.
  if (d.action === 'leave-lobby') { send('leave_room'); return; }
  if (d.action === 'confirm-results') {
    confirmResults();
    // No pending lobby snapshot (rare: it never arrived) — show the
    // lobby anyway; resultsOpen is clear now, so the next lobby_update
    // refreshes it.
    if (backGuardCurrentScreen() === screen) showScreen('screen-lobby');
    return;
  }
  if (d.action === 'navigate') { showScreen(d.screen); return; }
  // confirm-exit-app (home / root).
  confirmExit('Keluar dari MABAR.io?', backGuardExitApp, 'Keluar game?');
}

// ---------- voice chat (Sensei 2026-11-19, staging trial) ----------
// WebRTC mesh: audio flows peer-to-peer; the server only relays
// signaling (see game/voice.js). One channel per room, lobby through
// game end. VoiceChat (public/voice.js) holds the pure WebRTC manager
// and is unit-tested in Node; this section is the DOM + app wiring.
// Feature flag: the server sends voiceEnabled in the welcome payload
// (VOICE_ENABLED env, default ON). When OFF the mic buttons stay
// hidden and no voice message is ever sent. No recording anywhere.
const VOICE_GAME_SCREENS = (typeof BackGuardCore !== 'undefined' && BackGuardCore.GAME_SCREENS)
  ? BackGuardCore.GAME_SCREENS
  : ['screen-chess', 'screen-uno', 'screen-truth', 'screen-ludo'];
const EAR_HINT_KEY = 'cua-ear-hint-shown';
let voiceSheetPlayerId = null;

// Degraded manager (voice.js failed to load): every call is a safe
// no-op, so the game never breaks on a missing script.
const VOICE_STUB = {
  join: async () => false, rejoin: async () => {}, leaveRoom: () => {},
  toggleMic: async () => false, setLocalMuted: () => {},
  isLocalMuted: () => false, peerStates: () => ({}), handleMessage: () => {},
  isActive: () => false, isMicOn: () => false, isSpeaking: () => false,
};
const voiceMgr = (typeof VoiceChat !== 'undefined')
  ? VoiceChat.createVoiceManager(VoiceChat.browserDeps((t, d) => send(t, d), onVoiceEvent))
  : VOICE_STUB;

// Voice manager events -> UI. The manager never touches the DOM itself.
function onVoiceEvent(ev) {
  switch (ev.type) {
    case 'mic':
      if (ev.on && ev.first) maybeShowEarHint();
      toast(ev.on ? 'Mic kamu nyala — semua di room bisa dengar.' : 'Mic kamu mati.');
      syncVoiceUI();
      refreshVoiceSeats();
      break;
    case 'micDenied':
      toast('Mic tidak bisa diakses — periksa izin mic di browser ya');
      syncVoiceUI();
      break;
    case 'peer':
    case 'peerMuted':
    case 'speaking':
      refreshVoiceSeats();
      if (ev.type === 'peerMuted') refreshVoiceSheet();
      break;
    case 'localMuted':
      refreshVoiceSeats();
      break;
    case 'iceFailed':
      // Data for the later TURN decision (see the voice plan doc).
      clientLog('voice', 'ice failed with ' + ev.id);
      break;
  }
}

// Mic badge HTML for one seat: on (purple mic), off (grey mic-off),
// locally muted (red speaker-off). Null/empty state = no badge.
function voiceMicBadgeHTML(v) {
  if (!v || !v.mic) return '';
  const icon = v.mic === 'localmuted' ? '#i-vol-off' : (v.mic === 'on' ? '#i-mic' : '#i-mic-off');
  return `<span class="mic-badge ${v.mic}" data-mic="${v.mic}"><svg aria-hidden="true"><use href="${icon}"/></svg></span>`;
}

// Voice state for one snapshot player: null = no mic badge (bots, AI,
// taken-over seats, spectators — nobody with a microphone). Self reads
// the manager; others read the peer store (absent = voice off).
function voiceSeatState(p) {
  if (!S.voiceEnabled || !p || p.isBot || p.isAI || p.takenOver || p.spectating) return null;
  if (p.id === S.playerId) {
    return { mic: voiceMgr.isMicOn() ? 'on' : 'off', speaking: voiceMgr.isSpeaking(S.playerId) };
  }
  const st = voiceMgr.peerStates()[p.id];
  if (!st) return { mic: 'off', speaking: false };
  return { mic: st.localMuted ? 'localmuted' : (st.muted ? 'off' : 'on'), speaking: st.speaking };
}

// Updates every seat's mic badge + speaking ring in place (no
// re-render). Runs after every lobby/game render and on every voice
// event; seats are keyed by the data-pid attribute playerSlotHTML adds.
function refreshVoiceSeats() {
  document.querySelectorAll('[data-pid]').forEach((slot) => {
    const pid = slot.getAttribute('data-pid');
    const wrap = slot.querySelector('.avatar-wrap');
    if (!wrap) return;
    const p = (S.players || []).find((x) => x.id === pid);
    const v = p ? voiceSeatState(p) : null;
    const html = voiceMicBadgeHTML(v);
    const badge = wrap.querySelector('.mic-badge');
    if (!html) { if (badge) badge.remove(); }
    else if (!badge) { wrap.insertAdjacentHTML('beforeend', html); }
    else if (badge.getAttribute('data-mic') !== v.mic) { badge.outerHTML = html; }
    wrap.classList.toggle('speaking', !!(v && v.speaking));
  });
}

// Shows/hides the mic buttons and paints their on/off state. Called
// from showScreen (screen changed), welcome (flag arrived), and every
// voice event. The lobby bar button shows in a room; the in-game FAB
// only on game screens and never while spectating.
function syncVoiceUI() {
  const inRoom = !!S.roomCode;
  const showBar = S.voiceEnabled && inRoom;
  const barBtn = $('btn-voice');
  if (barBtn) barBtn.classList.toggle('hidden', !showBar);
  const fab = $('voice-mic-fab');
  const onGameScreen = VOICE_GAME_SCREENS.indexOf(S.screen) !== -1;
  if (fab) fab.classList.toggle('hidden', !showBar || !onGameScreen || S.spectating);
  const on = voiceMgr.isMicOn();
  if (barBtn) {
    barBtn.classList.toggle('on', on);
    barBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const use = barBtn.querySelector('use');
    if (use) use.setAttribute('href', on ? '#i-mic' : '#i-mic-off');
    const label = barBtn.querySelector('.mic-label');
    if (label) label.textContent = on ? 'Mic nyala' : 'Mic mati';
    const sub = barBtn.querySelector('.mic-sub');
    if (sub) sub.textContent = on ? 'Ketuk untuk mute' : 'Ketuk untuk bicara';
  }
  if (fab) {
    fab.classList.toggle('on', on);
    fab.setAttribute('aria-pressed', on ? 'true' : 'false');
    const use = fab.querySelector('use');
    if (use) use.setAttribute('href', on ? '#i-mic' : '#i-mic-off');
  }
}

// Mic button tap (lobby bar or in-game FAB): first tap asks for the
// microphone; later taps mute/unmute. The manager's 'mic' event
// repaints the buttons + seats.
async function toggleVoiceMic() {
  if (!S.voiceEnabled || !S.roomCode) return;
  await voiceMgr.toggleMic(S.playerId);
}

// Leaving a room (or signing out): close every peer connection, stop
// the local mic, close the sheet. The server learns from its own
// detach/leave hooks — no voice_leave message is sent in v1.
function voiceLeaveRoom() {
  voiceMgr.leaveRoom();
  closeVoiceSheet();
  syncVoiceUI();
}

// Server signaling relay -> manager (route() delegates the voice_*
// cases here; the manager's events refresh the UI).
function voiceHandleMessage(m) { voiceMgr.handleMessage(m); }

// A seat tap opens the mute sheet for that player (or a toast for my
// own seat). The player is read from the seat's data-pid at tap time,
// so re-renders can never stale the handler.
function voiceSeatTap(container) {
  const slot = container.querySelector('[data-pid]');
  const pid = slot && slot.getAttribute('data-pid');
  if (!pid || !S.voiceEnabled) return;
  const p = (S.players || []).find((x) => x.id === pid);
  if (!p || p.isBot || p.isAI || p.spectating) return;
  if (pid === S.playerId) { toast('Ini kursi kamu — pakai tombol mic besar di bawah ya.'); return; }
  openVoiceSheet(pid);
}

function openVoiceSheet(playerId) {
  const p = (S.players || []).find((x) => x.id === playerId);
  if (!p) return;
  voiceSheetPlayerId = playerId;
  const av = $('voice-sheet-avatar');
  if (av) {
    av.textContent = avatarInitials(p.nickname);
    av.style.background = avatarBg(p.nickname);
  }
  const name = $('voice-sheet-name');
  if (name) name.textContent = p.nickname || 'Pemain';
  refreshVoiceSheet();
  const bd = $('voice-sheet-backdrop');
  if (bd) bd.classList.remove('hidden');
}

function refreshVoiceSheet() {
  if (!voiceSheetPlayerId) return;
  const p = (S.players || []).find((x) => x.id === voiceSheetPlayerId);
  if (!p) { closeVoiceSheet(); return; }
  const st = voiceMgr.peerStates()[voiceSheetPlayerId];
  const status = $('voice-sheet-status');
  if (status) {
    const leader = p.id === S.leaderId ? 'Leader room · ' : '';
    status.textContent = leader + (st && !st.muted ? 'Mic nyala' : 'Mic mati');
  }
  const muted = voiceMgr.isLocalMuted(voiceSheetPlayerId);
  const label = $('voice-sheet-mute-label');
  if (label) label.textContent = muted ? 'Bunyikan lagi' : 'Bisukan (hanya di HP saya)';
  const sub = $('voice-sheet-mute-sub');
  if (sub) sub.textContent = muted ? 'Hanya berubah di HP saya' : 'Saya tidak dengar dia; pemain lain tetap dengar';
}

function closeVoiceSheet() {
  voiceSheetPlayerId = null;
  const bd = $('voice-sheet-backdrop');
  if (bd) bd.classList.add('hidden');
}

// Earphone hint: shown once (per device) when the mic is first turned on.
function maybeShowEarHint() {
  try { if (localStorage.getItem(EAR_HINT_KEY)) return; } catch (e) { /* storage unavailable — show once per load */ }
  const hint = $('voice-ear-hint');
  if (hint) hint.classList.remove('hidden');
}
function dismissEarHint() {
  const hint = $('voice-ear-hint');
  if (hint) hint.classList.add('hidden');
  try { localStorage.setItem(EAR_HINT_KEY, '1'); } catch (e) { /* ignore */ }
}

// ---------- websocket ----------
// Server switch: Railway is the PRIMARY server since 2026-12-27 (Sensei's
// call, after Fly.io suspended the org over an overdue invoice). The
// default endpoint from firebase-config.js already points at Railway;
// ?server=fly / ?server=staging keep the old Fly hosts for rollback.
function serverEndpoint(proto) {
  const pick = new URLSearchParams(location.search).get('server');
  if (pick === 'railway') return 'wss://mabar-io-production.up.railway.app';
  if (pick === 'fly') return 'wss://ayo-nge.fly.dev';
  if (pick === 'staging') return 'wss://ayo-nge-staging.fly.dev';
  // Rocket staging on Railway (Sensei 2026-12-27 "staging dulu"):
  // preview client opens with ?server=staging-railway.
  if (pick === 'staging-railway') return 'wss://mabar-io-staging-production.up.railway.app';
  return window.CUA_WS_ENDPOINT || (proto + '://' + location.host);
}
function connect() {
  // 2026-11-09 (Sensei): never open a second socket while one is
  // alive — onclose's 2.5s reconnect can race a manual connect()
  // (maintenance-lifted, retry button) and the room then sees two
  // sockets for one player.
  if (S.ws && (S.ws.readyState === WebSocket.OPEN || S.ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(serverEndpoint(proto));
  S.ws = ws;
  ws.onopen = async () => {
    // A fresh socket knows nobody yet: hello must be re-sent unless we
    // rejoin an existing room session (helloSent from a dead socket lies).
    S.helloSent = false; S.welcomed = false;
    const sess = loadSession();
    if (sess && sess.playerId && sess.code) {
      // 2026-11-09 (Sensei): a logged-in seat must PROVE its uid on
      // rejoin — the server rejects a uid seat without a matching
      // token, so a bare rejoin always failed and the client fell
      // back to a fresh identity (the "double" in the room).
      // 2026-11-10 (Sensei): on a cold refresh onopen can fire BEFORE
      // Firebase Auth restores the session — S.fbUser is still null,
      // the rejoin goes out without idToken, and the same fallback
      // mints one duplicate identity per refresh (3 Kumakuns in Red
      // Room, 10 Nov 06:00 WIB). Wait for the first auth resolution
      // (max 3s) so the token is attached when the rejoin goes out.
      await waitForAuth(3000);
      const payload = { playerId: sess.playerId, code: sess.code };
      if (S.fbUser) {
        const token = await getIdToken();
        if (token) payload.idToken = token;
      }
      S._rejoinPending = true; S._rejoinRetried = false;
      send('rejoin', payload);
    } else {
      // Login wajib (Opsi A): no saved session — wait for the first
      // auth resolution, then hello only when signed in. Without a
      // user the gate stays up and no hello is sent at all.
      await waitForAuth(3000);
      if (S.fbUser) sendHello();
    }
  };
  ws.onmessage = (ev) => {
    S.lastFrameAt = Date.now(); // Bug 1 fix B: any frame proves life
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    route(m);
  };
  ws.onclose = () => {
    S.welcomed = false; // queued messages wait for the next socket's welcome
    // A deliberate close after sign-out (login wajib): stay quiet —
    // the gate is up, and the next login reconnects on its own.
    if (S._logoutClose) { S._logoutClose = false; return; }
    // Maintenance cutoff: the server closed us because maintenance is
    // active — show the maintenance screen instead of reconnecting
    // (reconnecting would just be rejected again).
    if (S.maintenanceInfo && S.maintenanceInfo.enabled) { showMaintenanceScreen(); return; }
    clientLog('ws', 'socket closed — reconnecting');
    toast('Koneksi putus — mencoba ulang…');
    setTimeout(connect, 2500);
  };
}

// ---------- maintenance (2026-11-07, Sensei) ----------
// HTTP(S) origin of the game server, derived from the WS endpoint:
// the public /maintenance poll runs over plain HTTPS, not the socket.
function serverHttpOrigin() {
  return serverEndpoint('https').replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
}
// "HH:MM WIB", with the date prepended when it is not today (WIB).
function formatMaintTime(ms) {
  const d = new Date(ms);
  const time = d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
  const today = new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
  const day = d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
  return day === today ? time : day + ' ' + time;
}
function showMaintenanceScreen() {
  const m = S.maintenanceInfo || S.maintenance;
  $('maint-screen-text').textContent = (m && m.announcement) || 'server will be maintenance';
  const ret = $('maint-screen-return');
  if (m && typeof m.estimatedReturnAt === 'number' && m.estimatedReturnAt > Date.now()) {
    ret.textContent = 'Diperkirakan kembali jam ' + formatMaintTime(m.estimatedReturnAt);
    ret.classList.remove('hidden');
  } else ret.classList.add('hidden');
  $('maint-screen').classList.remove('hidden');
}
function hideMaintenanceScreen() { $('maint-screen').classList.add('hidden'); }
// Apply a public maintenance state: drive the police-line marquee and,
// when maintenance was just lifted while the screen is up, close the
// screen and reconnect. The announcement is rendered via textContent
// (never innerHTML) — it comes from an admin.
function applyMaintenance(m) {
  S.maintenance = m || null;
  const now = Date.now();
  const scheduled = m && typeof m.scheduledAt === 'number' && m.scheduledAt > now ? m.scheduledAt : null;
  const bar = $('maint-marquee');
  if (!m || (!m.enabled && !scheduled)) {
    bar.classList.add('hidden');
  } else {
    let text = m.announcement || 'server will be maintenance';
    if (scheduled) text += ' — server akan mati jam ' + formatMaintTime(scheduled);
    $('maint-marquee-text').textContent = text;
    $('maint-marquee-text2').textContent = text;
    bar.classList.remove('hidden');
  }
  if (m && m.enabled === false && !$('maint-screen').classList.contains('hidden')) {
    hideMaintenanceScreen();
    connect();
  }
}
// Public poll: WS is the main channel (push + cutoff), HTTP only backs
// it up — a failed poll is ignored silently.
async function fetchMaintenance() {
  try {
    const res = await fetch(serverHttpOrigin() + '/maintenance');
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.maintenance) applyMaintenance(data.maintenance);
  } catch { /* WS remains the main channel */ }
}

// Bug 1 fix B (Sensei, 2026-10-23): heartbeat. A mobile socket can die
// silently (frozen tab, network switch) — no close event ever fires and
// the old client sat deaf until a manual refresh. Now the client pings
// every 15s (the server's pong, like every inbound frame, refreshes
// S.lastFrameAt); if nothing at all arrives for 35s the socket is
// force-closed, which runs the normal reconnect + rejoin path. Waking
// the tab re-checks at once instead of waiting for the next tick.
const HEARTBEAT_MS = 15 * 1000;
const STALE_MS = 35 * 1000;
function socketStale() {
  return S.ws && S.ws.readyState === 1 && S.lastFrameAt > 0
    && Date.now() - S.lastFrameAt > STALE_MS;
}
setInterval(() => {
  if (!S.ws || S.ws.readyState !== 1) return;
  if (socketStale()) {
    try { S.ws.close(); } catch { /* already gone */ }
    return;
  }
  if (S.welcomed && Date.now() - S.lastPingAt >= HEARTBEAT_MS) {
    S.lastPingAt = Date.now();
    send('ping');
  }
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && socketStale()) {
    try { S.ws.close(); } catch { /* already gone */ }
  }
});
// Misi 9: while spectating, game actions are blocked client-side too
// (the server rejects them as well) — watching is watch-only.
// 2026-11-11 (Sensei, "tiba-tiba jadi penonton" bug): 'leave_game' is
// NOT blocked anymore — the spectate badge's "Keluar" button sends it
// for an ex-player (seat stays bot-held, rejoinable). A pure spectator
// can never reach it (ngintip sends 'unspectate' instead), and the
// server still rejects leave_game when inSession is false, so this is
// safe. 'surrender' stays blocked: a spectator must never surrender.
const SPECTATE_BLOCKED = ['chess_move', 'chess_resign', 'chess_moves_for',
  'uno_play', 'uno_draw', 'uno_pass', 'truth_answer', 'uno_new_round', 'chess_new_round',
  'uno_negate', 'uno_gift', 'uno_reset', 'surrender',
  'rocket_roll', 'rocket_reclaim', 'rocket_emote', 'set_rocket_size'];
function send(type, data) {
  if (S.spectating && SPECTATE_BLOCKED.includes(type)) {
    toast('Kamu sedang menonton — kalau mau main, masuk room yang slotnya masih available ya');
    return;
  }
  // Misi 4B: identity first. Until this socket is welcomed, game messages
  // wait in a queue — no action can ever outrun the hello/rejoin, so the
  // server can never reject one with 'Kirim hello dulu ya'.
  if (type !== 'hello' && type !== 'rejoin' && !S.welcomed) {
    S.queue.push({ type, data: data || {} });
    return;
  }
  // Fase 1 logging: key intents (not ping) so "I tapped roll but
  // nothing happened" can be traced on the server side too.
  const LOG_INTENTS = ['ready', 'set_ludo_color', 'ludo_roll', 'ludo_move', 'ludo_next',
    'ludo_reclaim', 'ludo_card_draw', 'ludo_card_save', 'ludo_card_return', 'ludo_card_use',
    'ludo_card_discard', 'ludo_card_defense',
    'uno_play', 'uno_draw', 'uno_pass', 'chess_move', 'chess_resign',
    'rocket_roll', 'rocket_reclaim', 'rocket_next', 'set_rocket_size', 'create_rocket_bot_room',
    'join_room', 'leave_room', 'leave_game', 'surrender', 'rejoin_game'];
  if (LOG_INTENTS.includes(type)) clientLog('send:' + type, JSON.stringify(data || {}));
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type, data: data || {} }));
}
function flushQueue() {
  const pending = S.queue;
  S.queue = [];
  for (const m of pending) send(m.type, m.data);
}
// 2026-11-06 (Sensei, Fase 1): client-side log — window errors +
// unhandled rejections + key intents, batched to the server every 5s
// (max 20/batch) so a game can be traced from both sides. The queue
// is capped at 50 (oldest dropped) — logging must never break play,
// and a dead socket just holds its logs until the next welcome.
function clientLog(type, msg) {
  S.clientLogs.push({ type, msg: String(msg == null ? '' : msg).slice(0, 300), ts: Date.now() });
  if (S.clientLogs.length > 50) S.clientLogs.splice(0, S.clientLogs.length - 50);
}
window.addEventListener('error', (e) => {
  clientLog('error', (e.message || 'unknown error')
    + (e.filename ? ' @ ' + String(e.filename).split('/').pop() : ''));
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  clientLog('error', 'unhandledrejection: ' + (r && r.message ? r.message : String(r)));
});
setInterval(() => {
  if (!S.clientLogs.length) return;
  if (!S.ws || S.ws.readyState !== 1 || !S.welcomed) return;
  send('client_log', { entries: S.clientLogs.splice(0, 20) });
}, 5000);
// Misi 4B: localStorage, not sessionStorage — the session must survive a
// closed tab or a killed browser so reopening the app rejoins the game.
// A session whose room is gone self-heals via the 'error' route below.
function saveSession() {
  // Bug 1 fix (Sensei, 2026-10-23): storage CAN throw (quota, private
  // mode, WebView) and this runs on the render path — a throw here used
  // to kill the game_state/welcome handler and freeze the board while
  // the socket stayed alive. Saving the session is best-effort, always.
  try {
    localStorage.setItem('cua', JSON.stringify({
      playerId: S.playerId, code: S.roomCode, nickname: S.nickname,
    }));
  } catch { /* storage unavailable: play on without a saved session */ }
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem('cua')); } catch { return null; }
}
function clearSession() { try { localStorage.removeItem('cua'); } catch { /* ignore */ } }

// The nickname lives in localStorage (cua-nick) + S.nickname; the
// server account is the source of truth for logged-in players, and
// Settings can change it later (set_profile).
function currentNick() {
  if (S.nickname) return S.nickname;
  try { return (localStorage.getItem(NICK_KEY) || '').trim(); } catch { return ''; }
}
// Login wajib (Opsi A): nothing past this point works without a
// Firebase user — the gate is the only way forward.
function ensureHello() {
  if (!S.fbUser) { showLoginGate(); return false; }
  if (!S.helloSent) sendHello();
  return true;
}

// 2026-11-10 (Sensei): a rejoin rejected for its token (auth was still
// settling, or the token went stale) gets ONE retry with a
// force-refreshed token before the session is dropped — dropping it
// mints a duplicate identity while the old seat sits in grace. Returns
// true when a retry was started (the caller must not fall back yet).
// When no fresh token can be minted, the fallback runs at once.
function retryRejoinOnce() {
  if (!S._rejoinPending || S._rejoinRetried || !S.fbUser) return false;
  const sess = loadSession();
  if (!sess || !sess.playerId || !sess.code) return false;
  S._rejoinRetried = true;
  getIdToken(true).then((token) => {
    if (token) { send('rejoin', { playerId: sess.playerId, code: sess.code, idToken: token }); return; }
    clearSession(); S.queue = []; S.helloSent = false; ensureHelloQuiet();
  });
  return true;
}

// ---------- router ----------
function route(m) {
  switch (m.type) {
    case 'welcome':
      S._rejoinPending = false;
      S.playerId = m.playerId; S.nickname = m.nickname; saveSession(); saveLocalNick();
      S.welcomed = true; flushQueue();
      // Fase 1: the server's account rides the welcome (owner only).
      S.loggedIn = !!m.loggedIn;
      S.account = (m.loggedIn && m.account) ? m.account : null;
      // Profile sync (2026-11-07, Sensei): the server account is
      // the single source of truth — FULL adoption replaces the v41
      // avatar-only rule. Every profile field the account carries
      // overwrites the local cache (avatar, frame, nickname, bio,
      // UNO back, Ludo accent); score/progress already render from
      // S.account in renderProfile, so there is no local score to
      // keep. Fields the account does not carry yet (old server)
      // leave the local value alone. One re-hello when anything
      // moved, so the room sees the adopted profile too. No toast
      // here — sync status lives quietly in Settings.
      if (S.loggedIn && S.account) {
        if (typeof S.account.updatedAt === 'number') S.accountUpdatedAt = S.account.updatedAt;
        const moved = applyAccountToLocal(S.account);
        // Login rule (a) (Sensei, 2026-11-08): ALWAYS render the
        // profile from the server account — never gate it on a
        // cosmetic field having moved, or the progress (Coin/Level/
        // stats) stays invisible until a manual refresh. This mirrors
        // the logout rule, which always re-renders as a guest.
        renderProfile();
        if (moved && S.helloSent) sendHello();
        replayPendingProfile();
        // Login loading lock: the account is loaded and shown — unlock.
        S._loginRetryCount = 0;
        hideLoginLoading();
        // Login wajib (Opsi A): the welcome with an account is the
        // moment the gate opens — show the real home.
        enterHomeFromGate();
      } else if (S.fbUser) {
        // Login rule (b) (Sensei, 2026-11-08): the login hello went
        // out without a token (token fetch failed/slow) — the server
        // answered as guest even though Firebase has a user. Re-hello
        // with the token, bounded backoff (800ms → 1.6s → 3.2s → 6s →
        // 12s, max 5x) so it can never loop. The loading lock stays
        // up while the retry runs. Once the budget is spent, do NOT
        // leave the user as a silent guest — show the manual
        // "Coba lagi" button instead (2026-11-09, Sensei).
        const delay = nextLoginRetryDelay();
        if (delay === null) showLoginRetry();
        else setTimeout(() => { if (S.fbUser) sendHello(); }, delay);
      }
      // Account-switch detection (Cacat 2 Fix 1, 2026-11-07, Sensei):
      // A welcome can bring a DIFFERENT account than the previous
      // session (re-login with another Google identity). Detect it
      // and clear stale UI (the cooldown message from the old
      // account). Fingerprint: [createdAt || updatedAt, nickname,
      // avatar] (per the investigation report), stored in
      // S._accountSig. The warning fires only when the ACCOUNT
      // identity (createdAt) provably changed — nickname/avatar/
      // updatedAt move on legitimate set_profile updates, so
      // comparing the whole fingerprint would false-positive on
      // every profile change followed by a reconnect. createdAt
      // never moves for the same account. (publicAccount now
      // exposes createdAt for this purpose.)
      // NOTE: console.warn alone does NOT reach the server log
      // (clientLog only captures window error/unhandledrejection),
      // so the event is also sent via clientLog('warn', ...) —
      // that is the channel the server records as client:warn.
      if (S.loggedIn && S.account) {
        const prevSig = S._accountSig;
        const sig = [S.account.createdAt || S.account.updatedAt, S.account.nickname, S.account.avatar].join('|');
        const prevCreated = S._accountCreatedAt;
        const newCreated = S.account.createdAt;
        if (prevSig && prevCreated && newCreated && prevCreated !== newCreated) {
          clearCooldownMessage();
          console.warn('[account] akun berganti saat welcome');
          clientLog('warn', '[account] akun berganti saat welcome');
        }
        S._accountSig = sig;
        if (newCreated) S._accountCreatedAt = newCreated;
      }
      // Inbox (2026-11-07, Sensei): the message list rides the welcome
      // (guests and logged-in players alike) so the header badge is
      // correct at once.
      if (Array.isArray(m.inbox)) { S.inbox = m.inbox; renderInboxBadge(); }
      // Maintenance: a welcome means this client is allowed in — clear
      // any maintenance screen and apply the announced state.
      if (m.maintenance) { S.maintenanceInfo = null; hideMaintenanceScreen(); applyMaintenance(m.maintenance); }
      renderAuthUI();
      // Voice chat: the server flag (VOICE_ENABLED env, default ON).
      // Missing on old servers = enabled (backwards compatible).
      S.voiceEnabled = m.voiceEnabled !== false;
      if (m.rejoined) {
        toast('Kembali tersambung!');
        // Voice peers are P2P and may survive a socket drop; if my mic
        // was on, re-sync the peer list so newcomers still reach me.
        if (voiceMgr.isMicOn()) voiceMgr.rejoin();
      }
      syncVoiceUI();
      break;
    case 'maintenance':
      // The server pushed a new state. Do NOT show the screen here:
      // the screen appears only when the socket closes (cutoff), so a
      // whitelisted player who stays connected never sees it.
      S.maintenanceInfo = m.maintenance;
      applyMaintenance(m.maintenance);
      break;
    case 'account':
      // Profile sync: ignore a stale account push (an updatedAt
      // older than the one already applied) — a delayed reply must
      // never overwrite newer values.
      if (m.account && typeof m.account.updatedAt === 'number'
        && typeof S.accountUpdatedAt === 'number' && m.account.updatedAt < S.accountUpdatedAt) break;
      // Fase 2: the server just banked this game's coins/XP — refresh
      // the profile numbers without a reload. This message is sent to
      // the owner's socket only, never broadcast to other players.
      if (m.account) {
        S.account = m.account;
        S.loggedIn = true;
        if (typeof m.account.updatedAt === 'number') S.accountUpdatedAt = m.account.updatedAt;
        // The fresh account is the source of truth: mirror its
        // profile into the local cache (no toast — sync status lives
        // quietly in Settings) and clear outbox entries it confirms.
        applyAccountToLocal(m.account);
        confirmPendingProfile(m.account);
        renderProfile();
        if (m.earnedCoins > 0) {
          toast(`+${m.earnedCoins} Coin!${m.leveledUpTo ? ` Naik Level ${m.leveledUpTo}!` : ''}`);
        }
        // Fase 5: achievement baru (server yang memberi, sekali per
        // akun) — satu toast gabungan supaya dua achievement dalam
        // satu game tidak saling menimpa. Spin: angka hadiah SELALU
        // dari server (m.spinPrize); animasi putar dihentikan dan
        // teks hasil ditimpa dengan hadiah asli.
        if (Array.isArray(m.achievementsUnlocked) && m.achievementsUnlocked.length) {
          const total = m.achievementsUnlocked.reduce((s, a) => s + (a.coins || 0), 0);
          toast(`🏆 Achievement terbuka: ${m.achievementsUnlocked.map((a) => a.name).join(', ')} (+${total} Coin!)`);
        }
        if (m.spinPrize) {
          stopSpinAnim();
          $('spin-result').textContent = `🎉 +${m.spinPrize} Coin!`;
          toast(`🎡 Spin: +${m.spinPrize} Coin!`);
        }
        // Fase 4: pembelian dikonfirmasi server — akun segar sudah
        // memperbarui S.account di atas; toast + render ulang toko
        // dan picker supaya item baru langsung bisa dipakai, tanpa reload.
        if (m.purchased) {
          toast(`Berhasil membeli ${shopItemName(m.purchased.kind, m.purchased.id)}!`);
          renderShop();
          renderAvatarPicker();
          renderFramePicker();
        }
        // Inbox (2026-11-07, Sensei): a gift claim the server just
        // paid — toast what was granted and re-render the open inbox
        // panel (and the pickers, when an item was granted).
        if (m.inboxClaim) {
          toast(`🎁 ${inboxGiftText(m.inboxClaim.gift)}`);
          renderAvatarPicker(); renderFramePicker();
          if (S.inboxOpen && !$('modal').classList.contains('hidden')) renderInboxModal();
        }
        renderInboxBadge();
      }
      break;
    case 'pong': onPong(); break;
    case 'room_list': renderRoomList(m.rooms); break;
    case 'watch_list': renderWatchList(m.rooms); break;
    case 'tournament_list': renderTournamentList(m.rooms); break;
    // Turnamen v2 (Fase 1, 2026-11-25): pendaftaran + arsip. The
    // server owns every list/detail; the client only renders.
    case 'tournament_v2_list': S.t2List = m.tournaments; renderTournamentV2List(m.tournaments); break;
    case 'tournament_archive_list': S.t2Archive = m.tournaments; renderTournamentArchive(m.tournaments); break;
    case 'tournament_v2_detail': {
      S.t2Detail = m.tournament; renderTournamentV2Detail(m.tournament);
      // A pending host action (close/cancel) just succeeded: confirm
      // with a toast and reload the detail fresh from the server.
      if (S.t2PendingConfirm && m.tournament && m.tournament.id === S.t2PendingConfirm.id) {
        toast(S.t2PendingConfirm.action === 'cancel' ? 'Turnamen dibatalkan.' : 'Pendaftaran ditutup.');
        clearT2PendingConfirm();
        refreshTournamentV2Detail();
      }
      break;
    }
    case 'tournament_v2_created': onTournamentV2Created(m); break;
    case 'tournament_v2_registered': onTournamentV2Registered(m); break;
    case 'tournament_v2_cancelled': toast('Pendaftaran dibatalkan'); refreshTournamentV2Detail(); break;
    case 'tournament_v2_started': toast('Turnamen dimulai!'); break;
    case 'tournament_my_history': S.t2History = m.history; renderTournamentHistory(); break;
    // Fase 5: leaderboard mingguan (server yang hitung) — render ulang
    // bagian peringkat di layar Me (tamu pun boleh melihatnya).
    case 'leaderboard': S.leaderboard = m; renderLeaderboard(); break;
    // Inbox (2026-11-07, Sensei): refreshed message list from the
    // server — re-render the badge and the open panel, if any.
    case 'inbox':
      S.inbox = Array.isArray(m.messages) ? m.messages : [];
      renderInboxBadge();
      if (S.inboxOpen && !$('modal').classList.contains('hidden')) renderInboxModal();
      break;
    case 'lobby_update': onLobby(m); break;
    case 'game_state': onGameState(m); break;
    case 'ludo_announce': break; // removed (Sensei 2026-11-05) - use board notice instead
    case 'uno_events': handleUnoEvents(m.events); break;
    case 'truth_event': handleTruthEvents(m.events); break;
    case 'chess_legal': onChessLegal(m); break;
    case 'game_over': onGameOver(m); break;
    case 'left_game':
      // Exit + surrender (2026-11-11, Sensei): the seat is now bot-held —
      // back to the game menu, where the old room offers "Masuk Lagi".
      S.spectating = false;
      S.roomCode = null; S.resultsOpen = false; S.pendingLobby = null;
      voiceLeaveRoom(); // voice channel closes with the room
      hideModal();
      openGameMenu();
      toast(m.reason === 'surrender'
        ? 'Kamu menyerah — 0 poin untuk game ini'
        : 'Kursi kamu digantikan bot — bisa masuk lagi lewat tombol Masuk Lagi di daftar room');
      break;
    // Opsi B: leader takeover (request harus di-accept leader, auto-accept 30 detik)
    case 'leader_takeover_request':
      showModal('Ambil Alih Leader',
        `<p><strong>${escapeHtml(m.requesterNickname || 'Seseorang')}</strong> ingin menjadi leader room ini.</p>` +
        `<p class="muted">Kalau kamu tidak menjawab dalam 30 detik, kepemimpinan pindah otomatis.</p>`,
        [
          { label: 'Terima', cls: 'primary', onClick: () => send('leader_takeover_response', { accept: true }) },
          { label: 'Tolak', cls: 'ghost', onClick: () => send('leader_takeover_response', { accept: false }) },
        ]);
      break;
    // Opsi B: the request resolved (accept / decline / 30s auto-accept) —
    // close any takeover modal still open (it never closed on auto-accept).
    case 'leader_takeover_resolved': hideModalUnlessConfirm(); break;
    case 'leader_takeover_sent': toast('Permintaan dikirim ke leader — auto-accept 30 detik'); break;
    // 2026-11-06 (Sensei, P2): the leader invited Arona — she joins shortly.
    case 'ai_invited': toast('Arona diundang — dia sedang bergabung...'); break;
    case 'leader_takeover_declined':
      $('btn-takeover').disabled = false;
      toast('Leader menolak permintaan ambil alih');
      break;
    case 'chat': addChat(m.from, m.text, m.fromSpectator, m.fromIsAI); break;
    case 'emote': showEmote(m.seat, m.emote); break;
    case 'ludo_emote': showLudoEmote(m.seat, m.emote); break;
    case 'rocket_emote': showRocketEmote(m.seat, m.emote); break;
    case 'card_reveal': ludoShowReveal(m.card); break;
    // Voice chat: signaling relayed by the server; the manager owns
    // every peer connection (see public/voice.js).
    case 'voice_peers':
    case 'voice_peer_joined':
    case 'voice_peer_left':
    case 'voice_offer':
    case 'voice_answer':
    case 'voice_ice':
    case 'voice_state':
      voiceHandleMessage(m);
      break;
    case 'left_room':
      hideModal();
      S.spectating = false;
      $('spectate-badge').classList.add('hidden');
      S.spectators = []; renderSpectatorList();
      S.resultsOpen = false;
      S.pendingLobby = null;
      // Turnamen: reset referee/pause state on EVERY leave — a stale
      // flag must never show the referee bar in a later normal game.
      const wasReferee = S.referee;
      S.referee = false; S.isTournament = false; S.tournamentTitle = null;
      S.paused = false; S.pauseEndsAt = null;
      S.roomCode = null; clearSession();
      voiceLeaveRoom(); // voice channel closes with the room
      if (m.reason === 'kicked') toast('Kamu dikeluarkan dari room oleh leader');
      if (m.reason === 'kicked_by_referee') toast('Kamu di-kick wasit dari turnamen');
      if (m.reason === 'room_destroyed') toast('Room turnamen dihancurkan wasit');
      if (m.reason === 'host_gone') toast('Host turnamen putus koneksi terlalu lama — room ditutup');
      if (m.reason === 'idle') toast('Room dibersihkan karena tidak ada aktivitas selama 1 menit');
      // Misi 4A: never trust that the server still knows us after a leave —
      // drop queued room intents and re-hello at once, so the next
      // create/join can never be rejected with 'Kirim hello dulu ya'.
      S.queue = [];
      S.helloSent = false;
      ensureHello();
      // 2026-11-06 (Sensei): a Ngintip watcher returns to the watch list,
      // not to a game menu (this also covers being kicked while watching).
      if (S.ngintip) { S.ngintip = false; openNgintip(); }
      // Turnamen (Sensei 2026-11-21): a referee returns to the tournament
      // list, not to a game menu (same for a kicked player / destroyed room).
      else if (wasReferee || m.reason === 'kicked_by_referee' || m.reason === 'room_destroyed' || m.reason === 'host_gone') {
        openTournamentList();
      }
      else openGameMenu();
      break;
    case 'error':
      // A failed host action must not toast success later: an error
      // while a close/cancel confirmation is pending clears it (the
      // error itself is toasted below as usual).
      if (S.t2PendingConfirm) clearT2PendingConfirm();
      // Profile sync: a rejected set_profile arrives as a plain
      // error — revert to the server values + show the cooldown
      // (handled inside; returns false for unrelated errors).
      if (handleProfileError(m)) break;
      if (/Sesi tidak ditemukan/.test(m.message)) {
        // 2026-11-10 (Sensei): a token rejection is retried once with
        // a force-refreshed token (see retryRejoinOnce) — a genuinely
        // dead session fails the retry too and falls through below.
        if (retryRejoinOnce()) break;
        // Misi 4A: the saved session is genuinely dead (room gone, server
        // restarted). Drop it, drop its queued intents, and take a fresh
        // identity — never retry a corpse on every refresh. This is a
        // routine restore failure: recovered silently, no toast.
        clearSession();
        S.queue = [];
        S.helloSent = false;
        ensureHelloQuiet();
        // 2026-11-19 (Sensei): the session died because the server
        // forgot the room (restart / idle-kick / grace expiry) — a
        // lobby still on screen is stale. Leave it gracefully
        // instead of stranding the player on a dead room (their next
        // Keluar would only answer 'Kamu tidak di room mana pun').
        if (S.roomCode && !$('screen-lobby').classList.contains('hidden')) {
          S.roomCode = null;
          toast('Kamu sudah tidak di room itu');
          openGameMenu();
        }
        break;
      }
      // 2026-11-10 (Sensei): the token itself was rejected (invalid /
      // expired) — same one-retry rule as above while a rejoin is in
      // flight; otherwise just a toast, never a session drop.
      if (/Login tidak valid/.test(m.message)) {
        if (retryRejoinOnce()) break;
        toast(m.message);
        break;
      }
      // Login wajib (Opsi A): the hello went out without a token.
      // With a Firebase user this is the token race (fetch
      // failed/slow) — re-hello with the token, same bounded
      // backoff as login rule (b). Without a user the gate is
      // already up: drop the saved session (its seat cannot be
      // reclaimed without a login) and stay on the gate.
      if (/Masuk dengan Google dulu untuk main/.test(m.message)) {
        if (S.fbUser) {
          const delay = nextLoginRetryDelay();
          if (delay === null) showLoginRetry();
          else setTimeout(() => { if (S.fbUser) sendHello(); }, delay);
        } else {
          clearSession();
        }
        break;
      }
      // 2026-11-19 (Sensei): the server just proved we are in no room —
      // a lobby still on screen is stale. Leave it gracefully instead
      // of toasting an error at a dead room. (leave_room itself is
      // idempotent server-side now, so this fires for other actions —
      // chat, ready, mode changes — sent from a stale lobby.)
      if (m.message === 'Kamu tidak di room mana pun'
        && !$('screen-lobby').classList.contains('hidden')) {
        S.roomCode = null;
        toast('Kamu sudah tidak di room itu');
        openGameMenu();
        break;
      }
      if (/FULL|tidak bisa ditonton|belum mulai main/i.test(m.message)) {
        const w = $('watch-error');
        if (w && !$('screen-ngintip').classList.contains('hidden')) w.textContent = m.message;
        else toast(m.message);
      } else if (/room|kode/i.test(m.message)) {
        // 2026-11-18 (Sensei): a "room" error belongs to the join box
        // ONLY while the game menu is on screen. The old code wrote
        // every such error there unconditionally — an invite rejection
        // ("Arona sedang bermain di room lain") arrived while the
        // leader sat in the lobby, so they saw NOTHING, and the stale
        // line haunted the room list afterwards. Off-menu: toast it.
        const j = $('join-error');
        if (j && !$('screen-gamemenu').classList.contains('hidden')) j.textContent = m.message;
        else toast(m.message);
      } else toast(m.message);
      break;
    // Single session (2026-11-07, Sensei): this account just logged
    // in on another device — this session is over. The server closes
    // the socket right after this message; the room cleanup follows
    // the normal disconnect path, like any dropped connection.
    case 'session_replaced':
      handleSessionReplaced();
      break;
  }
}

// ---------- landing ----------
function refreshRooms() {
  if (!ensureHelloQuiet()) return;
  send('list_rooms');
}
function ensureHelloQuiet() {
  // Login wajib (Opsi A): no Firebase user, no hello — and false,
  // so callers that check the return value stop quietly.
  if (!S.fbUser) return false;
  if (!S.helloSent) sendHello();
  return true;
}
// ---------- two-level menu: game menu + nickname gate + settings ----------
// Coming-soon games (Sensei, 2026-11-09): home cards that are
// marketing only — they never start a game or a room. Clicking one
// shakes the card and Arona says "Segera hadir~!" (Sensei 2026-11-19:
// the old "sedang dibuat" modal was replaced by the bubble). The
// descriptions below stay as the data source for a future info view.
const COMING_SOON_GAMES = {
  getbroke: ['Get Broke', 'Monopoli unik — kalau monopoli biasa tujuannya jadi kaya, di sini tujuannya jadi bangkrut! Gamenya dirancang setelah Ludo selesai.'],
  ular: ['Ular Tangga', 'Game board ular tangga dengan keunikannya sendiri. Masih dibahas.'],
  mystery: ['???', 'Game ini belum ditentukan — masih dirahasiakan.'],
};
function enterGame(game) {
  // Home interaktif: "See more game" expands the extra cards.
  if (game === 'seemore') { toggleHomeMore(); return; }
  const cs = COMING_SOON_GAMES[game];
  if (cs) { homeComingSoon(game); return; }
  S.game = game;
  if (!S.fbUser) { showLoginGate(); return; }
  openGameMenu();
}

// ---------- home interaktif (Sensei 2026-11-19) ----------
// See more: main grid order (Sensei 2026-12-30) is UNO, Ludo,
// Catur, Tower Defense, Rocket & Black Holes, then See more;
// the other 4 games live in a collapsed second grid.
let homeMoreOpen = false;
function toggleHomeMore() {
  homeMoreOpen = !homeMoreOpen;
  $('home-grid-more').classList.toggle('hidden', !homeMoreOpen);
  $('btn-hide-more').classList.toggle('hidden', !homeMoreOpen);
  $('pick-seemore').setAttribute('aria-expanded', homeMoreOpen ? 'true' : 'false');
  $('seemore-go').textContent = homeMoreOpen ? 'Sembunyikan ↑' : 'Lihat ↓';
}
// Coming-soon card tap: gentle shake + Arona's "Segera hadir~!" bubble.
// Never opens a menu or a room.
function homeComingSoon(game) {
  const card = document.querySelector(`.game-card[data-game="${game}"]`);
  if (card) {
    card.classList.remove('uc-shake');
    void card.offsetWidth;
    card.classList.add('uc-shake');
    setTimeout(() => card.classList.remove('uc-shake'), 450);
  }
  showHomeAronaTip('Segera hadir~!');
}
// Arona companion tips (plain text only — rendered via textContent).
const HOME_ARONA_TIPS = [
  'Hai, Sensei~! Mau main apa hari ini?',
  'Jangan lupa klaim Coin harian ya~!',
  'UNO lagi rame lho, gas main bareng!',
  'Streak-mu dijaga ya, klaim tiap hari!',
  'Ketuk kartunya buat mulai main~!',
];
let homeAronaTipIdx = 0;
let homeAronaBubbleTimer = null;
function showHomeAronaTip(text, sticky) {
  const b = $('home-arona-bubble');
  if (!b) return;
  b.textContent = text;
  b.classList.remove('hidden', 'fading');
  if (homeAronaBubbleTimer) clearTimeout(homeAronaBubbleTimer);
  // Sticky = shopkeeper greeting: rotation replaces it, no auto-hide.
  homeAronaBubbleTimer = sticky ? null
    : setTimeout(() => b.classList.add('hidden'), 4500);
}
// Tap Arona: she hops (squash & stretch). As shopkeeper she cycles
// shop greetings; otherwise the generic companion tips.
function tapHomeArona() {
  const btn = $('home-arona-btn');
  if (btn) { btn.classList.remove('hop'); void btn.offsetWidth; btn.classList.add('hop'); }
  if (homeAronaShopTimer) {
    clearInterval(homeAronaShopTimer);
    nextShopkeeperLine();
    homeAronaShopTimer = setInterval(nextShopkeeperLine, 6500);
    return;
  }
  homeAronaTipIdx = (homeAronaTipIdx + 1) % HOME_ARONA_TIPS.length;
  showHomeAronaTip(HOME_ARONA_TIPS[homeAronaTipIdx]);
}
// Player status strip: real data from S.account (same source as the
// Me screen). Refreshed from renderDaily (every account render) and
// from showScreen (home shown). The coin value pops when it grows.
let homeLastCoins = null;
function renderHomeStatus() {
  syncShopFab();
  const strip = $('home-status');
  const daily = $('home-daily');
  if (!S.loggedIn || !S.account) {
    strip.classList.add('hidden');
    daily.classList.add('hidden');
    return;
  }
  strip.classList.remove('hidden');
  daily.classList.remove('hidden');
  const av = $('home-avatar');
  const meta = avatarMeta(getAvatarId());
  if (meta) {
    av.innerHTML = meta.emoji
      ? `<span class="avatar-emoji" style="background:${meta.bg || ''}">${meta.emoji}</span>`
      : `<img class="home-avatar-img" src="assets/avatars/${meta.file}" alt="">`;
    av.style.background = meta.emoji ? (meta.bg || '') : '';
  } else {
    av.textContent = avatarInitials(currentNick());
    av.style.background = avatarBg(currentNick());
  }
  $('home-name').textContent = currentNick() || 'Pemain';
  $('home-level').textContent = 'Lv ' + S.account.level;
  const xpInLevel = S.account.xp % 500;
  $('home-xp-bar').style.width = Math.min(100, Math.round((xpInLevel / 500) * 100)) + '%';
  $('home-xp-text').textContent = xpInLevel + '/500 XP';
  const coins = S.account.coins || 0;
  const coinsEl = $('home-coins');
  coinsEl.textContent = coins.toLocaleString('id-ID');
  if (homeLastCoins !== null && coins > homeLastCoins) {
    coinsEl.classList.remove('coin-pop');
    void coinsEl.offsetWidth;
    coinsEl.classList.add('coin-pop');
  }
  homeLastCoins = coins;
  $('home-streak').textContent = S.account.streak;
}
const GAME_MENU = {
  chess: ['Catur', 'VS AI · Meriam Kaca'],
  uno: ['UNO', '2–8 pemain · Chaos/Hell'],
  truth: ['Truth or Truth', '2–8 pemain · roda acak, jawab jujur, kumpulkan reaksi!'],
  ludo: ['Ludo Jahat', '4 pemain · Normal/Jahat'],
  rocket: ['Rocket & Black Holes', '2–8 pemain · Classic · balapan menara 240 kotak'],
  tower: ['Protect The Guild', 'Co-op 4 role · lindungi Guild dari 15 gelombang'],
};

function openGameMenu() {
  // 2026-11-18 (Sensei): a join error refers to a past attempt — never
  // let it survive onto a fresh visit of the menu.
  $('join-error').textContent = '';
  const [title, sub] = GAME_MENU[S.game] || GAME_MENU.chess;
  $('gm-title').textContent = title;
  $('gm-sub').textContent = sub;
  $('bot-card').classList.toggle('hidden', S.game !== 'uno');
  $('ai-card').classList.toggle('hidden', S.game !== 'chess');
  $('ludo-card').classList.toggle('hidden', S.game !== 'ludo');
  $('rocket-card').classList.toggle('hidden', S.game !== 'rocket');
  $('tower-card').classList.toggle('hidden', S.game !== 'tower');
  $('room-card').classList.toggle('hidden', false); // Ludo juga punya room list (Sensei 2026-11-04)
  $('gm-beta').classList.toggle('hidden', S.game !== 'truth');
  // Sensei's playtest door (2026-10-22): a quiet "( test bot )" entry in
  // the Truth menu footer — solo Truth against simulated bot answers.
  $('truth-testbot-row').classList.toggle('hidden', S.game !== 'truth');
  // Lobby interaktif (Sensei 2026-11-19): per-game accent + header
  // icon follow the current game; the bot stepper mirrors #bot-size.
  const menu = $('screen-gamemenu');
  menu.dataset.game = S.game;
  menu.querySelectorAll('#gm-icon .gm-ic').forEach((el) => {
    el.classList.toggle('hidden', el.dataset.game !== S.game);
  });
  syncBotSizeStepper();
  showScreen('screen-gamemenu');
  refreshRooms();
  if (S.game === 'tower') tdMaybeOfferTutorial();
}

function openTestBot() {
  showModal('Test Bot — Truth or Truth',
    '<p class="muted">Main Truth sendirian: kursi lain diisi bot yang menjawab dengan simulasi, supaya Sensei bisa uji coba alur gamenya.</p>' +
    '<label for="testbot-size">Total pemain (termasuk kamu)</label>' +
    '<select id="testbot-size"><option value="2">2 pemain</option>' +
    '<option value="4" selected>4 pemain</option><option value="6">6 pemain</option>' +
    '<option value="8">8 pemain</option></select>',
    [
      {
        label: 'Mulai', cls: 'primary',
        onClick: () => {
          if (ensureHello()) {
            send('create_truth_bot_room', { size: parseInt($('testbot-size').value, 10) });
          }
        },
      },
      { label: 'Batal', cls: 'ghost' },
    ]);
}
// Edit profil (Sensei 2026-11-10): satu menu edit — warna nama + gelar +
// nickname + bio — dibuka dari icon pensil di baris nama Me. Re-sync
// dulu supaya picker + isian selalu menampilkan nilai terbaru.
function openProfileEdit() {
  renderProfile();
  $('profile-edit-modal').classList.remove('hidden');
}
function closeProfileEdit() { $('profile-edit-modal').classList.add('hidden'); }
// Nickname rule (Sensei 2026-11-08, baku): max 8 karakter, huruf +
// angka + spasi saja. Mirrors the server validator (validate.js) so
// the user sees the error before the round trip. Returns the error
// message, or null when the nickname is fine.
function nickClientError(v) {
  if (!v) return 'Isi nickname dulu ya';
  if (v.length > 8) return 'Maksimal 8 karakter';
  if (!/^[\p{L}\p{N} ]+$/u.test(v)) return 'Nickname hanya boleh huruf, angka, dan spasi';
  return null;
}

// ---------- release announce "Yang Baru" (Sensei, 2026-11-08) ----------
// Every release ships a short outline of the new features. Content
// lives in public/announce.json so the next release is a JSON edit
// only (see the _howto field there): bump version to
// 1.<release>.<day>.<month>, update date + items, deploy.
// The popup is the FIRST thing a player sees on open after an update:
// it fires at boot, on the home screen, before any interaction —
// never gated on login, hello, or welcome. Once per version, then
// never again for that version (re-open from Settings > Yang Baru).
// A missing/offline JSON or an open modal means silently skip this
// boot; the next open tries again. Nothing here blocks the app.
const ANNOUNCE_SEEN_KEY = 'mabar-announce-seen';
const ANNOUNCE = { data: null, loading: null };

// Pure decision, kept testable: show only when the stored version
// differs from the current one. A null/empty stored version (never
// seen) shows; an empty current version never shows.
function shouldShowAnnounce(seenVersion, currentVersion) {
  if (!currentVersion || typeof currentVersion !== 'string') return false;
  return seenVersion !== currentVersion;
}
function readSeenAnnounceVersion() {
  try { return localStorage.getItem(ANNOUNCE_SEEN_KEY); } catch { return null; }
}
function saveSeenAnnounceVersion(version) {
  try { localStorage.setItem(ANNOUNCE_SEEN_KEY, version); } catch { /* private mode */ }
}
function loadAnnounce() {
  if (ANNOUNCE.data) return Promise.resolve(ANNOUNCE.data);
  if (ANNOUNCE.loading) return ANNOUNCE.loading;
  // Same no-store pattern as the cosmetics manifests (v40): a stale
  // announce must never ship — the file is under 1 KB.
  ANNOUNCE.loading = fetch('announce.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const ok = d && typeof d.version === 'string' && d.version
        && typeof d.title === 'string' && d.title
        && Array.isArray(d.items) && d.items.length > 0;
      ANNOUNCE.data = ok ? d : null;
      const vEl = $('announce-version');
      if (vEl && ANNOUNCE.data) vEl.textContent = 'v' + ANNOUNCE.data.version;
      return ANNOUNCE.data;
    })
    .catch(() => null);
  return ANNOUNCE.loading;
}
function announceBodyHTML(data) {
  const items = data.items.map((it) => `<li>${escapeHtml(it)}</li>`).join('');
  return `<div class="announce-head"><span class="announce-badge">v${escapeHtml(data.version)}</span>`
    + `<span class="muted announce-date">${escapeHtml(data.date || '')}</span></div>`
    + `<ul class="announce-list">${items}</ul>`;
}
function showAnnounceModal(data) {
  showModal(data.title || 'Yang Baru di MABAR.io', announceBodyHTML(data), [
    { label: 'Siap, mengerti', cls: 'primary', onClick: () => saveSeenAnnounceVersion(data.version) },
  ], 'announce');
}
async function maybeShowAnnounce() {
  const data = await loadAnnounce();
  if (!data) return;
  if (!shouldShowAnnounce(readSeenAnnounceVersion(), data.version)) return;
  // Never over another modal (confirm, game-over) and never outside
  // the home screen: if the player already tapped into a game while
  // the fetch was in flight, skip this boot. (The login gate is not
  // home — the announce waits until the player is actually in.)
  if (!$('modal').classList.contains('hidden')) return;
  if ($('screen-landing').classList.contains('hidden')) return;
  showAnnounceModal(data);
}
// Re-read from Settings > Yang Baru. Same modal, same content; the
// version is already seen, so closing only re-saves it.
async function openAnnounce() {
  const data = await loadAnnounce();
  if (!data) { toast('Belum ada pengumuman baru'); return; }
  showAnnounceModal(data);
}
// Single sound switch: the Settings tab toggle and the in-game button
// both call this; the nickname now lives in the Profile tab.
function setSound(on) {
  soundOn = on;
  try { localStorage.setItem('cua-sound', on ? 'on' : 'off'); } catch { /* private mode */ }
  if (!on && 'speechSynthesis' in window) speechSynthesis.cancel();
  const b = $('btn-sound'); if (b) b.textContent = on ? 'ON' : 'OFF';
  const t = $('set-sound'); if (t) t.checked = on;
  if (typeof tdBgmSync === 'function') tdBgmSync();
}
const GAME_LABEL = { chess: 'Catur', uno: 'UNO', truth: 'Truth', ludo: 'Ludo', rocket: 'Rocket', tower: 'Protect The Guild' };
const GAME_NAME = { chess: 'catur', uno: 'UNO', truth: 'Truth or Truth', ludo: 'Ludo', rocket: 'Rocket & Black Holes', tower: 'Protect The Guild' };

// ---------- lobby interaktif (Sensei 2026-11-19) ----------
// Room color: the server names rooms Red/Blue/Green/Yellow — the
// color class comes from a whitelist, never from the raw name, so a
// hostile room name cannot inject a class. Self-contained: the room
// list test extracts this function alone (see room_list_names).
function roomColorClass(name) {
  const colors = { red: 'room-red', blue: 'room-blue', green: 'room-green', yellow: 'room-yellow' };
  const n = String(name || '').toLowerCase();
  for (const key of Object.keys(colors)) {
    if (n.includes(key)) return colors[key];
  }
  return '';
}
// Occupancy dots: one dot per play seat, filled for each player in
// the room. Pure HTML — counts only, no user content inside.
// Self-contained (see roomColorClass).
function roomOccupancyDots(filled, total) {
  const t = Math.max(1, total || 1);
  const f = Math.max(0, Math.min(t, filled || 0));
  let dots = '';
  for (let i = 0; i < t; i++) {
    dots += `<span class="occ-dot${i < f ? ' filled' : ''}"></span>`;
  }
  return `<span class="room-dots" aria-hidden="true">${dots}</span>`;
}
// UNO bot size stepper: the stepper walks the same values the old
// <select> offered (2/4/6/8); the select stays in the DOM as the
// value store so the bot-room flow reads it unchanged.
const BOT_SIZES = [2, 4, 6, 8];
function syncBotSizeStepper() {
  const sel = $('bot-size');
  const val = $('bot-size-value');
  if (!sel || !val) return;
  const size = parseInt(sel.value, 10) || 4;
  val.textContent = size + ' pemain';
  const minus = $('bot-size-minus');
  const plus = $('bot-size-plus');
  if (minus) minus.disabled = size <= BOT_SIZES[0];
  if (plus) plus.disabled = size >= BOT_SIZES[BOT_SIZES.length - 1];
}
function stepBotSize(dir) {
  const sel = $('bot-size');
  if (!sel) return;
  const cur = BOT_SIZES.indexOf(parseInt(sel.value, 10));
  const next = BOT_SIZES[Math.min(BOT_SIZES.length - 1, Math.max(0, cur + dir))];
  sel.value = String(next);
  syncBotSizeStepper();
}
// Lobby Arona companion: same hop + rotating-tips pattern as home.
const LOBBY_ARONA_TIPS = [
  'Tekan Siap Main kalau udah siap~!',
  'Ajak temanmu pakai kode room ya!',
  'Leader bisa atur mode gamenya lho~',
  'Arona siap main kapan aja, undang ya!',
];
let lobbyAronaTipIdx = 0;
let lobbyAronaBubbleTimer = null;
function showLobbyAronaTip(text) {
  const b = $('lobby-arona-bubble');
  if (!b) return;
  b.textContent = text;
  b.classList.remove('hidden');
  if (lobbyAronaBubbleTimer) clearTimeout(lobbyAronaBubbleTimer);
  lobbyAronaBubbleTimer = setTimeout(() => b.classList.add('hidden'), 4500);
}
function tapLobbyArona() {
  const btn = $('lobby-arona-btn');
  if (btn) { btn.classList.remove('hop'); void btn.offsetWidth; btn.classList.add('hop'); }
  lobbyAronaTipIdx = (lobbyAronaTipIdx + 1) % LOBBY_ARONA_TIPS.length;
  showLobbyAronaTip(LOBBY_ARONA_TIPS[lobbyAronaTipIdx]);
}
// Leader crown (inline SVG, no emoji): gold crown on the avatar's
// top-right corner, replacing the old ⭐ star.
const LOBBY_CROWN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 8.5 6 5.5l3 2.5L12 3l3 5 3-2.5 3.5 3L19.5 19h-15z" fill="#f3d149" stroke="#b8860b" stroke-width="1" stroke-linejoin="round"/></svg>';
// Copy the room code with a visible "Disalin ✓" on the button itself
// — the clipboard API can fail (non-secure context, denied
// permission), so a textarea + execCommand fallback runs and the
// button feedback shows either way.
function copyLobbyCode() {
  const code = $('lobby-code').textContent;
  const done = () => {
    const b = $('btn-copy');
    if (b) {
      b.textContent = 'Disalin ✓';
      setTimeout(() => { b.textContent = 'Salin'; }, 2000);
    }
    toast('Kode disalin!');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(done, () => fallbackCopyText(code, done));
  } else {
    fallbackCopyText(code, done);
  }
}
function fallbackCopyText(text, done) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch { /* clipboard unavailable — the toast still shows the code */ }
  done();
}

function renderRoomList(rooms) {
  const box = $('room-list');
  box.innerHTML = '';
  const mine = rooms.filter((r) => r.game === S.game);
  if (!mine.length) {
    box.innerHTML = `<p class="muted">Belum ada room ${GAME_NAME[S.game] || ''} yang menunggu. Buat satu yuk!</p>`;
    return;
  }
  for (const r of mine) {
    const div = document.createElement('div');
    // Lobby interaktif (Sensei 2026-11-19): room cards carry their
    // color + occupancy dots. The text line keeps its exact format
    // (name · LABEL · n/seats + badges + muted name line) — see
    // test/room_list_names.test.js.
    const color = roomColorClass(r.name);
    div.className = color ? 'room-item ' + color : 'room-item';
    const label = GAME_LABEL[r.game] || r.game;
    // 2026-11-06 (Sensei): a playing room can no longer be joined —
    // watching is only possible through the Ngintip menu.
    const statusLabel = r.status === 'playing' ? ' · sedang bermain' : '';
    // 2026-11-06 (Sensei, P3): Ludo rooms with bot fill off show it.
    const botBadge = (r.game === 'ludo' || r.game === 'rocket') && r.fillBots === false ? ' · Tanpa Bot' : '';
    const rocketBadge = r.game === 'rocket' && r.rocketSize ? ` · meja ${r.rocketSize} pemain` : '';
    // Ludo Jahat (Sensei 2026-11-09, Part 4): Jahat rooms show their mode.
    const modeBadge = r.game === 'ludo' && r.ludoMode === 'jahat' ? ' · Jahat 😈' : '';
    // Opsi B: rooms have names (Red/Blue/Green/Yellow Room) — show the
    // name first, the code is the join key.
    const nameLabel = r.name ? `<span class="code">${escapeHtml(r.name)}</span> · ` : '';
    // 2026-11-09 (Sensei, staging bug): the room list never showed WHO
    // is in a room — only the headcount. The server already sends the
    // nicknames (rooms.list), so render them on a second muted line,
    // same as the Ngintip list; an empty room shows no name line.
    // filter(Boolean): a playing Ludo room with fillBots=false carries
    // inactive placeholders with nickname '' — they must not leave
    // stray commas on the name line.
    const names = (r.players || []).filter(Boolean).map((n) => escapeHtml(n)).join(', ');
    const seats = r.seats || r.maxPlayers;
    div.innerHTML = `<span class="room-item-main"><span class="room-item-line">${nameLabel}${label} · ${r.players.length}/${seats}${statusLabel}${botBadge}${modeBadge}${rocketBadge}</span>${roomOccupancyDots(r.players.length, seats)}${names ? `<br><span class="muted">${names}</span>` : ''}</span>`;
    const b = document.createElement('button');
    // Exit + surrender (2026-11-11, Sensei): a room with my bot-held
    // seat offers "Masuk Lagi" instead of "Gabung" — the game is
    // already playing, so a normal join is impossible.
    if (r.rejoinable) {
      b.className = 'btn primary small'; b.textContent = 'Masuk Lagi';
      b.onclick = () => { if (ensureHello()) send('rejoin_game', { code: r.code }); };
    } else if (r.status === 'playing') {
      b.className = 'btn ghost small'; b.textContent = 'Bermain…'; b.disabled = true;
    } else {
      b.className = 'btn secondary small'; b.textContent = 'Gabung';
      b.onclick = () => { if (ensureHello()) send('join_room', { code: r.code }); };
    }
    div.appendChild(b);
    box.appendChild(div);
  }
}

// ---------- Ngintip (2026-11-06, Sensei) ----------
// Watching a running game lives on its own menu: a list of the rooms
// that are playing right now. Login wajib (Opsi A): watching needs
// an account too. The cap (10) is never shown — a full room only
// reports FULL.
function openNgintip() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-ngintip');
  refreshWatchList();
}
function refreshWatchList() {
  if (!ensureHelloQuiet()) return;
  send('watch_list');
}
function renderWatchList(rooms) {
  const box = $('watch-list');
  box.innerHTML = '';
  if (!rooms.length) {
    box.innerHTML = '<p class="muted">Belum ada game yang sedang berlangsung. Coba lagi nanti ya!</p>';
    return;
  }
  for (const r of rooms) {
    const div = document.createElement('div');
    div.className = 'room-item';
    const label = GAME_LABEL[r.game] || r.game;
    // 2026-11-09 (staging bug fix, same class as the room list):
    // filter(Boolean) so an inactive placeholder's empty nickname
    // never leaves a stray comma on the name line.
    const names = (r.players || []).filter(Boolean).map((n) => escapeHtml(n)).join(', ');
    // Ludo Jahat (Sensei 2026-11-09, Part 4): Ngintip shows the mode.
    const modeBadge = r.game === 'ludo' && r.ludoMode === 'jahat' ? ' · Jahat 😈' : '';
    div.innerHTML = `<span><span class="code">${escapeHtml(r.name || r.code)}</span> · ${label}${modeBadge}<br><span class="muted">${names}</span></span>`;
    const b = document.createElement('button');
    if (r.spectatorFull) {
      b.className = 'btn ghost small'; b.textContent = 'FULL'; b.disabled = true;
    } else {
      b.className = 'btn secondary small'; b.textContent = 'Tonton';
      b.onclick = () => { S.ngintip = true; send('spectate', { code: r.code }); };
    }
    div.appendChild(b);
    box.appendChild(div);
  }
}

// ---------- Turnamen (Sensei 2026-11-21) ----------
// A tournament room has a title, a locked game/mode, and a referee
// who watches (never plays) and can pause (max 5 min, auto-resume)
// and kick players. The referee's uid is never sent to clients —
// only presence — so re-entry as referee is gated server-side by
// refereeId; this device only REMEMBERS which rooms I refereed, to
// show the Wasit button (a wrong tap gets a clear server error).
const TOURNAMENT_REF_KEY = 'cua-referee-rooms';
function refereeRoomCodes() {
  try { const v = JSON.parse(localStorage.getItem(TOURNAMENT_REF_KEY) || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function rememberRefereeRoom(code) {
  const codes = refereeRoomCodes().filter((c) => c !== code);
  codes.unshift(code);
  try { localStorage.setItem(TOURNAMENT_REF_KEY, JSON.stringify(codes.slice(0, 20))); }
  catch { /* storage full/blocked — the Wasit button just won't remember */ }
}
function forgetRefereeRoom(code) {
  try { localStorage.setItem(TOURNAMENT_REF_KEY, JSON.stringify(refereeRoomCodes().filter((c) => c !== code))); }
  catch { /* ignore */ }
}
function openTournamentList() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-tournament-list');
  refreshTournamentList();
}
function refreshTournamentList() {
  if (!ensureHelloQuiet()) return;
  send('list_tournament_rooms');
}
function tournamentModeLabel(r) {
  if (r.game === 'uno') return (r.unoMode && r.unoMode !== 'normal' ? ' · ' + r.unoMode : '') + (r.unoUnlimited ? ' · ∞' : '');
  if (r.game === 'ludo') return r.ludoMode === 'jahat' ? ' · Jahat 😈' : '';
  return '';
}
function renderTournamentList(rooms) {
  const box = $('tournament-list');
  box.innerHTML = '';
  if (!rooms.length) {
    box.innerHTML = '<p class="muted">Belum ada turnamen. Buat sendiri dan jadi wasitnya!</p>';
    return;
  }
  const myRefCodes = refereeRoomCodes();
  for (const r of rooms) {
    const div = document.createElement('div');
    div.className = 'room-item';
    const label = GAME_LABEL[r.game] || r.game;
    const names = (r.players || []).filter(Boolean).map((n) => escapeHtml(n)).join(', ');
    const status = r.status === 'playing' ? 'Sedang main' : 'Lobby';
    const refMark = r.refereePresent ? ' · Wasit ada' : ' · Wasit belum masuk';
    div.innerHTML = `<span><span class="tournament-title">${escapeHtml(r.title || r.code)}</span><br><span class="tournament-meta">${label}${tournamentModeLabel(r)} · ${status} · ${r.playerCount}/${r.seats} pemain${refMark}</span><br><span class="muted">${names}</span></span>`;
    const btns = document.createElement('div');
    btns.className = 'tournament-row-btns';
    // Ikut (join as a player): lobby only, seats left.
    if (r.status === 'lobby' && r.playerCount < r.seats) {
      const join = document.createElement('button');
      join.className = 'btn secondary small'; join.textContent = 'Ikut';
      join.onclick = () => { if (ensureHello()) send('join_room', { code: r.code }); };
      btns.appendChild(join);
    }
    // Wasit (re-enter as referee): when no referee is present, or
    // when this device remembers me as this room's referee.
    if (!r.refereePresent || myRefCodes.includes(r.code)) {
      const ref = document.createElement('button');
      ref.className = 'btn ghost small'; ref.textContent = 'Wasit';
      ref.onclick = () => { if (ensureHello()) send('ref_join', { code: r.code }); };
      btns.appendChild(ref);
    }
    div.appendChild(btns);
    box.appendChild(div);
  }
}
let tournamentGame = 'uno'; // selected game on the create screen
function openTournamentCreate() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-tournament-create');
  $('tournament-title-error').textContent = '';
}
function selectTournamentGame(game) {
  tournamentGame = game;
  $('tournament-game').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.game === game));
  $('tournament-mode-uno').classList.toggle('hidden', game !== 'uno');
  $('tournament-mode-ludo').classList.toggle('hidden', game !== 'ludo');
  $('tournament-mode-truth').classList.toggle('hidden', game !== 'truth');
  $('tournament-mode-chess').classList.toggle('hidden', game !== 'chess');
}
function submitTournamentCreate() {
  const title = $('tournament-title').value.trim();
  const err = $('tournament-title-error');
  if (!title) { err.textContent = 'Judul turnamen wajib diisi.'; return; }
  if (title.length > 40) { err.textContent = 'Judul maksimal 40 karakter.'; return; }
  err.textContent = '';
  const data = { title, game: tournamentGame };
  // Field names MUST match game/validate.js create_tournament_room:
  // the mode rides `mode` (validMode/validLudoMode read it — `unoMode`
  // / `ludoMode` would be silently dropped and the tournament would
  // always be Normal), Truth explicit rides `explicitMode`.
  if (tournamentGame === 'uno') {
    data.mode = $('tournament-uno-mode').value;
    data.unlimited = $('tournament-uno-unlimited').checked;
  } else if (tournamentGame === 'ludo') {
    data.mode = $('tournament-ludo-mode').value;
  } else if (tournamentGame === 'truth') {
    const total = $('tournament-truth-total').value;
    if (total) data.totalQuestions = Number(total);
    data.explicitMode = $('tournament-truth-explicit').checked;
  }
  if (!ensureHello()) return;
  send('create_tournament_room', data);
}

// ---------- Turnamen v2 — pendaftaran + arsip (Fase 1, 2026-11-25) ----------
// Unlike v1 (a room you join and play at once), a v2 tournament opens
// with REGISTRATION: players sign up into capped slots (a full list
// spills into a FIFO waitlist), the host closes registration and starts
// the tournament, the server records every game result, and the
// finished tournament lands in the archive + each player's history.
// The server never sends account identifiers to clients — the host is
// recognised by nickname only (S.nickname === hostNickname), and that
// only hides/shows buttons; the server authorizes every host action.

// Max-slot choices per game (contract): chess 2, ludo 2/4, uno 2/4/8,
// truth 2/4/8. Default = the largest option for the chosen game.
const T2_SLOT_OPTIONS = { chess: [2], ludo: [2, 4], uno: [2, 4, 8], truth: [2, 4, 8] };
function t2SlotOptions(game) {
  return T2_SLOT_OPTIONS[game] || [2];
}
function t2StatusLabel(status) {
  return { pendaftaran: 'Pendaftaran dibuka', berjalan: 'Sedang berjalan',
    selesai: 'Selesai', dibatalkan: 'Dibatalkan' }[status] || status || '';
}
// Single source of truth for "registration closed while the
// tournament is still open" (2026-11-25): the detail subtitle and
// the info chip both derive from this — they can never disagree
// (before: the subtitle read status only, the chip read
// registrationClosed, so they showed opposite states).
function t2IsRegistrationClosed(meta) {
  return !!meta && meta.status === 'pendaftaran' && !!meta.registrationClosed;
}
function t2MetaStatusLabel(meta) {
  if (t2IsRegistrationClosed(meta)) return 'Pendaftaran ditutup';
  return t2StatusLabel(meta && meta.status);
}
// Mode suffix for a v2 meta/list entry (game + mode + unlimited +
// truth options). Dynamic parts are escaped — the result is safe to
// drop into innerHTML at every call site.
function t2ModeLabel(meta) {
  if (!meta) return '';
  if (meta.game === 'uno') {
    return (meta.mode && meta.mode !== 'normal' ? ' · ' + escapeHtml(meta.mode) : '')
      + (meta.unlimited ? ' · ∞' : '');
  }
  if (meta.game === 'ludo') return meta.mode === 'jahat' ? ' · Jahat 😈' : '';
  if (meta.game === 'truth') {
    return (meta.totalQuestions ? ` · ${Number(meta.totalQuestions) || ''} soal` : '')
      + (meta.explicitMode ? ' · Eksplisit' : '');
  }
  return '';
}
// Short local date ("25 Nov 2026") for archive + history rows.
function t2FormatDate(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
}
// Host check — nickname only (see the block header). Display gating
// only; the server re-checks the host on every host message.
function t2IsHost(meta) {
  return !!meta && S.nickname === meta.hostNickname;
}
// My registration status in this tournament ('terdaftar' | 'waitlist'
// | 'batal' | null when not registered).
function t2MyRegistration(t) {
  const regs = (t && Array.isArray(t.registrants)) ? t.registrants : [];
  const me = regs.find((r) => r.nickname === S.nickname);
  return me ? me.status : null;
}
// First room code across all rounds (Fase 1: a single game, one room).
function t2DetailRoomCode(t) {
  const rounds = (t && t.rounds) || {};
  for (const rn of Object.keys(rounds).sort((a, b) => Number(a) - Number(b))) {
    const matches = (rounds[rn] && rounds[rn].matches) || {};
    for (const mid of Object.keys(matches)) {
      if (matches[mid] && matches[mid].roomCode) return matches[mid].roomCode;
    }
  }
  return null;
}

// ----- v2 list -----
function openTournamentV2List() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-tournament-v2-list');
  refreshTournamentV2List();
}
function refreshTournamentV2List() {
  if (!ensureHelloQuiet()) return;
  send('list_tournaments_v2');
}
function renderTournamentV2List(tournaments) {
  const box = $('t2-list');
  box.innerHTML = '';
  const list = Array.isArray(tournaments) ? tournaments : [];
  if (!list.length) {
    box.innerHTML = '<p class="muted">Belum ada turnamen v2. Buat sendiri dan buka pendaftaran!</p>';
    return;
  }
  for (const t of list) {
    const div = document.createElement('div');
    div.className = 'room-item tournament-v2-row';
    const label = GAME_LABEL[t.game] || t.game;
    const closes = t.registrationClosesAt
      ? ` · Tutup ${formatMaintTime(t.registrationClosesAt)}` : '';
    div.innerHTML = `<span><span class="tournament-title">${escapeHtml(t.title || t.id)}</span><br>` +
      `<span class="tournament-meta">${escapeHtml(label)}${t2ModeLabel(t)} · Wasit ${escapeHtml(t.hostNickname || '?')} · ${Number(t.registeredCount) || 0}/${Number(t.maxSlots) || '?'} slot${closes}</span><br>` +
      `<span class="tournament-v2-status">${escapeHtml(t2StatusLabel(t.status))}</span></span>`;
    div.onclick = () => openTournamentV2Detail(t.id, 'list');
    box.appendChild(div);
  }
}

// ----- v2 create -----
let t2Game = 'uno'; // selected game on the v2 create screen
let t2Slots = 8; // selected max slots (default = largest for the game)
function openTournamentV2Create() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-tournament-v2-create');
  $('t2-title-error').textContent = '';
  selectTournamentV2Game(t2Game);
}
function selectTournamentV2Game(game) {
  t2Game = game;
  $('t2-game').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.game === game));
  $('t2-mode-uno').classList.toggle('hidden', game !== 'uno');
  $('t2-mode-ludo').classList.toggle('hidden', game !== 'ludo');
  $('t2-mode-truth').classList.toggle('hidden', game !== 'truth');
  $('t2-mode-chess').classList.toggle('hidden', game !== 'chess');
  renderT2SlotOptions();
}
function renderT2SlotOptions() {
  const opts = t2SlotOptions(t2Game);
  if (!opts.includes(t2Slots)) t2Slots = opts[opts.length - 1]; // default = largest
  const box = $('t2-slots');
  box.innerHTML = '';
  for (const n of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seg-btn' + (n === t2Slots ? ' active' : '');
    b.textContent = String(n);
    b.onclick = () => { t2Slots = n; renderT2SlotOptions(); };
    box.appendChild(b);
  }
}
function submitTournamentV2Create() {
  const title = $('t2-title').value.trim();
  const err = $('t2-title-error');
  if (!title) { err.textContent = 'Judul turnamen wajib diisi.'; return; }
  if (title.length > 40) { err.textContent = 'Judul maksimal 40 karakter.'; return; }
  err.textContent = '';
  const reg = $('t2-registration').value;
  const data = { title, game: t2Game, maxSlots: t2Slots,
    registrationMinutes: reg ? Number(reg) : null };
  // Field names MUST match the v2 contract (game/validate.js
  // create_tournament_v2): the mode rides `mode`, Truth explicit
  // rides `explicitMode`, chess/truth send mode 'normal'.
  if (t2Game === 'uno') {
    data.mode = $('t2-uno-mode').value;
    data.unlimited = $('t2-uno-unlimited').checked;
  } else if (t2Game === 'ludo') {
    data.mode = $('t2-ludo-mode').value;
  } else if (t2Game === 'truth') {
    data.mode = 'normal';
    const total = $('t2-truth-total').value;
    data.totalQuestions = total ? Number(total) : null;
    data.explicitMode = $('t2-truth-explicit').checked;
  } else {
    data.mode = 'normal';
  }
  if (!ensureHello()) return;
  send('create_tournament_v2', data);
}
function onTournamentV2Created(m) {
  const id = m.tournamentId || (m.tournament && m.tournament.id);
  toast('Turnamen dibuat!');
  if (id) openTournamentV2Detail(id, 'list');
  else openTournamentV2List();
}

// ----- v2 detail / registration -----
function openTournamentV2Detail(id, from) {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  S.t2DetailFrom = from || 'list';
  S.t2DetailId = id;
  S.t2Detail = null;
  showScreen('screen-tournament-v2-detail');
  $('t2-detail-title').textContent = 'Detail Turnamen';
  $('t2-detail-subtitle').textContent = 'Memuat…';
  $('t2-detail-info').innerHTML = '';
  $('t2-detail-registrants').innerHTML = '<p class="muted">Memuat…</p>';
  $('t2-detail-matches').innerHTML = '';
  $('t2-detail-standings').innerHTML = '';
  $('t2-detail-actions').innerHTML = '';
  send('get_tournament_v2', { tournamentId: id });
}
function refreshTournamentV2Detail() {
  if (!S.t2DetailId || !ensureHelloQuiet()) return;
  send('get_tournament_v2', { tournamentId: S.t2DetailId });
}
// Pending host-action confirmation (2026-11-25): closing
// registration / cancelling has no dedicated reply type — the pushed
// tournament_v2_detail IS the success signal, so the router toasts +
// reloads when it arrives for the pending tournament. The fallback
// timer covers a lost push: it re-requests the detail instead of
// leaving the host staring at a stale screen with no confirmation.
function armT2PendingConfirm(action, id) {
  S.t2PendingConfirm = { action, id };
  clearTimeout(S._t2ConfirmTimer);
  S._t2ConfirmTimer = setTimeout(() => {
    if (!S.t2PendingConfirm || S.t2PendingConfirm.id !== id) return;
    refreshTournamentV2Detail();
  }, 2500);
}
function clearT2PendingConfirm() {
  S.t2PendingConfirm = null;
  clearTimeout(S._t2ConfirmTimer);
}
function onTournamentV2Registered(m) {
  toast(m.status === 'waitlist' ? 'Slot penuh — kamu masuk waitlist' : 'Pendaftaran berhasil!');
  refreshTournamentV2Detail();
}
function renderTournamentV2Detail(t) {
  if (!t || !t.meta) return;
  const meta = t.meta;
  $('t2-detail-title').textContent = meta.title || 'Turnamen';
  $('t2-detail-subtitle').textContent =
    `${GAME_LABEL[meta.game] || meta.game}${t2ModeLabel(meta)} · Wasit ${meta.hostNickname || '?'} · ${t2MetaStatusLabel(meta)}`;
  const regs = Array.isArray(t.registrants) ? t.registrants : [];
  const joined = regs.filter((r) => r.status === 'terdaftar').length;
  const wait = regs.filter((r) => r.status === 'waitlist').length;
  const closes = meta.registrationClosesAt
    ? `Pendaftaran tutup ${formatMaintTime(meta.registrationClosesAt)}`
    : 'Pendaftaran ditutup manual oleh host';
  $('t2-detail-info').innerHTML =
    `<span class="tournament-v2-info-item">${joined}/${Number(meta.maxSlots) || '?'} terdaftar</span>` +
    (wait ? `<span class="tournament-v2-info-item">${wait} waitlist</span>` : '') +
    `<span class="tournament-v2-info-item">${closes}</span>` +
    (t2IsRegistrationClosed(meta)
      ? '<span class="tournament-v2-info-item">Pendaftaran ditutup</span>' : '');
  renderT2Registrants(t);
  renderT2Matches(t);
  renderT2Standings(t);
  renderT2Actions(t);
}
function renderT2Registrants(t) {
  const box = $('t2-detail-registrants');
  box.innerHTML = '';
  const regs = Array.isArray(t.registrants) ? t.registrants : [];
  const active = regs.filter((r) => r.status !== 'batal');
  if (!active.length) {
    box.innerHTML = '<p class="muted">Belum ada peserta.</p>';
    return;
  }
  let waitNo = 0;
  for (const r of active) {
    const row = document.createElement('div');
    row.className = 'tournament-v2-registrant';
    const tag = r.status === 'waitlist'
      ? `<span class="tournament-v2-waitlist-tag">Waitlist #${++waitNo}</span>`
      : '<span class="tournament-v2-joined-tag">Terdaftar</span>';
    row.innerHTML = `<span class="tournament-v2-registrant-name">${escapeHtml(r.nickname)}</span>${tag}`;
    box.appendChild(row);
  }
}
function renderT2Matches(t) {
  const box = $('t2-detail-matches');
  box.innerHTML = '';
  const rounds = (t && t.rounds) || {};
  const roundNos = Object.keys(rounds).sort((a, b) => Number(a) - Number(b));
  let any = false;
  for (const rn of roundNos) {
    const matches = (rounds[rn] && rounds[rn].matches) || {};
    for (const mid of Object.keys(matches)) {
      const m = matches[mid];
      if (!m) continue;
      any = true;
      const row = document.createElement('div');
      row.className = 'tournament-v2-match';
      const players = Array.isArray(m.players)
        ? m.players.map((n) => escapeHtml(n)).join(' vs ') : '';
      const winner = m.result && m.result.winnerNickname
        ? ` · Juara: ${escapeHtml(m.result.winnerNickname)}` : '';
      const dur = m.result && typeof m.result.durationMs === 'number'
        ? ` · ${Math.max(1, Math.round(m.result.durationMs / 60000))} mnt` : '';
      row.innerHTML = `<span class="tournament-v2-match-round">Ronde ${escapeHtml(String(rn))}</span>` +
        `<span class="tournament-v2-match-players">${players}</span>` +
        `<span class="tournament-meta">${escapeHtml(m.status || '')}${winner}${dur}</span>`;
      box.appendChild(row);
    }
  }
  if (any) {
    const h = document.createElement('h4');
    h.className = 'picker-label';
    h.textContent = 'Pertandingan';
    box.prepend(h);
  }
}
function renderT2Standings(t) {
  const box = $('t2-detail-standings');
  box.innerHTML = '';
  const st = Array.isArray(t.standings) ? t.standings : [];
  if (!st.length) return;
  const h = document.createElement('h4');
  h.className = 'picker-label';
  h.textContent = 'Klasemen Akhir';
  box.appendChild(h);
  const sorted = st.slice().sort((a, b) => (Number(a.place) || 99) - (Number(b.place) || 99));
  for (const s of sorted) {
    const row = document.createElement('div');
    row.className = 'tournament-v2-standing';
    const place = Number(s.place) || 0;
    const medal = place === 1 ? '🥇' : place === 2 ? '🥈' : place === 3 ? '🥉'
      : (place ? `#${place}` : '');
    row.innerHTML = `<span class="tournament-v2-standing-place">${medal}</span><span>${escapeHtml(s.nickname)}</span>`;
    box.appendChild(row);
  }
}
function addT2Action(box, label, cls, onClick) {
  const b = document.createElement('button');
  b.className = 'btn ' + cls;
  b.textContent = label;
  b.onclick = onClick;
  box.appendChild(b);
}
function renderT2Actions(t) {
  const box = $('t2-detail-actions');
  box.innerHTML = '';
  const meta = t.meta;
  const tid = t.id;
  const status = meta.status;
  const host = t2IsHost(meta);
  const myStatus = t2MyRegistration(t);
  const open = status === 'pendaftaran' && !meta.registrationClosed;
  // Player actions (registration open only). The host/referee never
  // sees the register button on their own tournament (2026-11-25).
  if (open && !myStatus && !host) {
    addT2Action(box, 'Daftar Turnamen', 'primary', () => {
      if (ensureHello()) send('register_tournament', { tournamentId: tid });
    });
  } else if (open && (myStatus === 'terdaftar' || myStatus === 'waitlist')) {
    addT2Action(box, 'Batal Daftar', 'ghost', () => {
      if (ensureHello()) send('cancel_registration', { tournamentId: tid });
    });
  }
  // Running: join the match room (same join flow as the v1 list).
  if (status === 'berjalan') {
    const code = t2DetailRoomCode(t);
    if (code) {
      addT2Action(box, `Masuk Room (${code})`, 'secondary', () => {
        if (ensureHello()) send('join_room', { code });
      });
    }
  }
  // Host actions — display gating only; the server authorizes.
  if (host && status === 'pendaftaran' && !meta.registrationClosed) {
    addT2Action(box, 'Tutup Pendaftaran', 'secondary', () => {
      if (ensureHello()) { armT2PendingConfirm('close', tid); send('close_tournament_registration', { tournamentId: tid }); }
    });
  }
  if (host && status === 'pendaftaran' && meta.registrationClosed) {
    addT2Action(box, 'Mulai Turnamen', 'primary', () => {
      if (ensureHello()) send('start_tournament_v2', { tournamentId: tid });
    });
  }
  if (host && (status === 'pendaftaran' || status === 'berjalan')) {
    addT2Action(box, 'Batalkan Turnamen', 'danger', () => confirmCancelTournamentV2(tid));
  }
  // Finished / cancelled: read-only note (archive entries land here).
  if (status === 'selesai') {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Turnamen selesai — hasil tersimpan di arsip.';
    box.appendChild(p);
  } else if (status === 'dibatalkan') {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Turnamen ini dibatalkan.';
    box.appendChild(p);
  }
}
function confirmCancelTournamentV2(id) {
  showModal('Batalkan turnamen?',
    '<p class="muted">Turnamen dibatalkan dan dicatat di arsip tanpa juara. Tindakan ini tidak bisa dibatalkan.</p>',
    [
      { label: 'Ya, batalkan', cls: 'danger', onClick: () => { if (ensureHello()) { armT2PendingConfirm('cancel', id); send('cancel_tournament_v2', { tournamentId: id }); } } },
      { label: 'Tidak', cls: 'ghost', onClick: null },
    ], 'confirm');
}

// ----- v2 archive -----
function openTournamentArchive() {
  if (!S.fbUser) { showLoginGate(); return; }
  if (!ensureHello()) return;
  showScreen('screen-tournament-archive');
  refreshTournamentArchive();
}
function refreshTournamentArchive() {
  if (!ensureHelloQuiet()) return;
  send('list_tournament_archive');
}
function renderTournamentArchive(tournaments) {
  const box = $('t2-archive-list');
  box.innerHTML = '';
  const list = Array.isArray(tournaments) ? tournaments : [];
  if (!list.length) {
    box.innerHTML = '<p class="muted">Belum ada turnamen yang selesai.</p>';
    return;
  }
  for (const t of list) {
    const div = document.createElement('div');
    div.className = 'room-item tournament-v2-row';
    const label = GAME_LABEL[t.game] || t.game;
    const winner = t.winnerNickname ? ` · 🏆 ${escapeHtml(t.winnerNickname)}` : '';
    const when = t.finishedAt ? ` · ${escapeHtml(t2FormatDate(t.finishedAt))}` : '';
    div.innerHTML = `<span><span class="tournament-title">${escapeHtml(t.title || t.id)}</span><br>` +
      `<span class="tournament-meta">${escapeHtml(label)}${winner}${when}</span><br>` +
      `<span class="tournament-v2-status">${escapeHtml(t2StatusLabel(t.status))}</span></span>`;
    div.onclick = () => openTournamentV2Detail(t.id, 'archive');
    box.appendChild(div);
  }
}

// ----- my tournament history (Me screen) -----
// Mirrors requestLeaderboard: one request per minute unless forced.
function requestTournamentHistory(force) {
  if (!S.loggedIn) return;
  const nowMs = Date.now();
  if (!force && S._t2HistAt && nowMs - S._t2HistAt < 60000) return;
  S._t2HistAt = nowMs;
  send('my_tournament_history');
}
function renderTournamentHistory() {
  const list = $('t2-history-list');
  if (!list) return;
  if (!S.loggedIn) {
    list.innerHTML = '<p class="muted">Masuk dengan Google untuk melihat riwayat turnamenmu.</p>';
    return;
  }
  const hist = S.t2History;
  if (!hist) {
    list.innerHTML = '<p class="muted">Memuat riwayat…</p>';
    return;
  }
  list.innerHTML = '';
  if (!hist.length) {
    list.innerHTML = '<p class="muted">Belum pernah ikut turnamen.</p>';
    return;
  }
  for (const h of hist) {
    const row = document.createElement('div');
    row.className = 'tournament-history-row';
    const label = GAME_LABEL[h.game] || h.game;
    const place = Number(h.place) || '?';
    const field = Number(h.fieldSize) || '?';
    row.innerHTML = `<span><span class="tournament-title">${escapeHtml(h.title || '')}</span><br>` +
      `<span class="tournament-meta">${escapeHtml(label)} · Juara ${place} dari ${field} · ${escapeHtml(t2FormatDate(h.finishedAt))}</span></span>`;
    list.appendChild(row);
  }
}
// Sync referee/pause state from any lobby/game snapshot (called
// from onLobby + onGameState). The server is the source of truth:
// isReferee is a top-level self-flag on both snapshots (Fase 3).
function updateTournamentState(m) {
  S.isTournament = !!m.isTournament;
  S.tournamentTitle = m.tournamentTitle || null;
  S.referee = !!m.isReferee;
  if (S.referee && m.code) rememberRefereeRoom(m.code);
  if (m.paused != null) { S.paused = !!m.paused; S.pauseEndsAt = m.pauseEndsAt || null; }
}
const TOURNAMENT_GAME_SCREENS = ['screen-chess', 'screen-uno', 'screen-ludo', 'screen-truth', 'screen-rocket'];
// Show/hide the fixed referee + pause UI. Called from showScreen,
// onLobby and onGameState — the pause banner shows on game screens
// only (a stale paused flag must never leak onto the lobby), the
// referee bar only for the referee on game screens.
function syncTournamentUI() {
  const onGame = TOURNAMENT_GAME_SCREENS.includes(S.screen);
  const banner = $('pause-banner');
  const showBanner = onGame && S.paused;
  banner.classList.toggle('hidden', !showBanner);
  $('btn-pause-resume').classList.toggle('hidden', !S.referee);
  const bar = $('ref-action-bar');
  const showBar = onGame && S.referee;
  bar.classList.toggle('hidden', !showBar);
  $('btn-ref-pause').textContent = S.paused ? '▶ Lanjutkan' : '⏸ Jeda Game';
  document.body.classList.toggle('ref-bar-on', showBar);
  if (!onGame) closeRefSheet();
  const cur = $(S.screen);
  if (cur) cur.classList.toggle('is-paused', onGame && S.paused);
  if (showBanner) updatePauseCountdown();
}
function updatePauseCountdown() {
  const el = $('pause-countdown');
  if (!el || !S.pauseEndsAt) return;
  const left = Math.max(0, Math.ceil((S.pauseEndsAt - Date.now()) / 1000));
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  el.textContent = `${mm}:${ss}`;
}
// Referee player sheet: the kick list during a game (mirrors the
// voice sheet shell). Only live players can be kicked — bots and
// already-kicked seats are shown but not kickable.
function openRefSheet() {
  renderRefPlayerList();
  $('ref-sheet-backdrop').classList.remove('hidden');
}
function closeRefSheet() {
  $('ref-sheet-backdrop').classList.add('hidden');
}
function renderRefPlayerList() {
  const box = $('ref-player-list');
  box.innerHTML = '';
  const players = S.players.filter((p) => !p.spectating);
  if (!players.length) {
    box.innerHTML = '<p class="muted">Belum ada pemain.</p>';
    return;
  }
  for (const p of players) {
    const row = document.createElement('div');
    row.className = 'ref-player-row' + (p.kicked ? ' is-kicked' : '');
    const seat = p.seat != null && p.seat >= 0 ? ` · Kursi ${p.seat + 1}` : '';
    const tag = p.kicked ? '<span class="kicked-tag">di-kick</span>' : '';
    row.innerHTML = `<span class="ref-player-name">${escapeHtml(p.nickname)}${tag}</span><span class="ref-player-seat">${p.isBot ? 'Bot' : 'Pemain'}${seat}</span>`;
    const kick = document.createElement('button');
    kick.className = 'btn danger small';
    kick.textContent = 'Kick';
    kick.disabled = !!p.isBot || !!p.kicked;
    kick.onclick = () => confirmRefKick(p);
    row.appendChild(kick);
    box.appendChild(row);
  }
}
function confirmRefKick(p) {
  showModal('Kick pemain?',
    `<p class="muted">Kick <strong>${escapeHtml(p.nickname)}</strong> dari turnamen? Kartu/pionnya dikembalikan, dan dia tidak dapat Coin/XP.</p>`,
    [
      { label: 'Ya, kick', cls: 'danger', onClick: () => { send('ref_kick', { playerId: p.id }); closeRefSheet(); } },
      { label: 'Batal', cls: 'ghost', onClick: null },
    ], 'confirm');
}

// Bug #3 (Sensei 2026-11-11): Ludo MP needs at least 2 humans to
// start (server allHumansReady) — a lone player readies forever with
// no countdown and no explanation. Pure: humans = non-bot,
// non-inactive lobby members (Arona AI counts, like the server).
function ludoHumanCount(players) {
  return (players || []).filter((p) => !p.isBot && !p.inactive).length;
}
function ludoNeedsMorePlayers(m) {
  return !!m && (m.game === 'ludo' || m.game === 'rocket') && ludoHumanCount(m.players) < 2;
}
function renderLudoMinPlayersHint(m) {
  const el = $('lobby-min-players-hint');
  if (!el) return;
  el.classList.toggle('hidden', !ludoNeedsMorePlayers(m));
}

// Bug #8 hardening (Sensei 2026-11-11): the Ready button sent
// `!S.myReady` on every tap, and S.myReady only updates on the next
// lobby snapshot — a double-tap before the snapshot arrived sent
// ready:true then ready:false, silently un-readying the player. One
// tap at a time: further taps wait for the snapshot (or a 3s
// fallback, so a lost snapshot never wedges the button).
let ludoReadyPending = false;

// ---------- lobby (Opsi B) ----------
function onLobby(m) {
  // BUG #1 (2026-11-07): a stale broadcast from a room the player
  // already left must never drag them back — the server sends a room's
  // snapshots only to its members/spectators, and a player holds one
  // roomCode at a time, so an update for another room is stale by
  // definition. Ignore it instead of overwriting S.roomCode (which
  // also re-saved the stale room into the session).
  if (S.roomCode && m.code !== S.roomCode) return;
  // 2026-11-06 (Sensei): the room returns to its lobby right after game
  // over, but the player reads the results first — hold the lobby until
  // they confirm (see confirmResults).
  if (S.resultsOpen) { S.pendingLobby = m; return; }
  S.roomCode = m.code; S.players = m.players; S.leaderId = m.leaderId; S.game = m.game;
  S.spectating = false; S.spectators = []; renderSpectatorList();
  S.myReady = !!m.ready && m.ready.includes(m.you);
  // Turnamen: sync referee state — must run before the player loop
  // (the referee kick × depends on S.referee). The lobby is never
  // paused: a stale pause flag from a finished game dies here.
  updateTournamentState(m);
  S.paused = false; S.pauseEndsAt = null;
  // Bug #8: a lobby snapshot answers the pending Ready tap.
  ludoReadyPending = false;
  // 2026-11-06 (Sensei): my lobby zone color (Ludo).
  S.zoneColor = (m.players.find((p) => p.id === m.you) || {}).zoneColor || null;
  S.countdownEndsAt = m.countdownEndsAt || null;
  S.countdownSecs = m.countdownSecs || 5;
  $('spectate-badge').classList.add('hidden');
  saveSession();
  showScreen('screen-lobby');
  $('screen-lobby').dataset.game = m.game;
  // Turnamen: the title is the lobby name (a tournament room has no
  // 'Red Room' name — m.name is null for ad-hoc rooms).
  $('lobby-name').textContent = (m.isTournament && m.tournamentTitle) ? m.tournamentTitle : (m.name || 'Room');
  $('lobby-code').textContent = m.code;
  $('lobby-count').textContent = m.players.length;
  const isLeader = m.you === m.leaderId;
  const ul = $('lobby-players');
  ul.innerHTML = '';
  // 2026-11-08 (Sensei): Ludo lobby is a 2x2 grid with big avatars
  // (max 4 players) — other games keep the 4-column lobby grid.
  ul.classList.toggle('lobby-grid-2x2', m.game === 'ludo');
  // 2026-11-08 (Sensei): Chess lobby is a 1-row x 2-column "versus"
  // grid with big avatars (max 2 players) — Ludo keeps 2x2, UNO and
  // Truth keep the 4-column lobby grid.
  ul.classList.toggle('lobby-grid-1x2', m.game === 'chess');
  // 2026-11-08 (Sensei): UNO lobby is a 3x3 grid with big avatars
  // (max 8 players) — Ludo keeps 2x2, Chess keeps 1x2, Truth keeps
  // the 4-column lobby grid.
  ul.classList.toggle('lobby-grid-3x3', m.game === 'uno' || m.game === 'rocket');
  for (const p of m.players) {
    const li = document.createElement('li');
    // 2026-11-08 (Sensei): transparent slots — avatar + frame and
    // name only, no card. Leader = a star, ready = green ring +
    // check dot, self = "(kamu)" after the name. The star/dot/kick
    // anchor to the avatar circle (.avatar-wrap, position:
    // relative) so they sit on its corners whatever the cell size
    // is; on the bare cell they would float at the corners of an
    // invisible square, far from the avatar.
    li.className = 'lobby-player-card'
      + (p.ready ? ' is-ready' : '')
      + (p.id === m.you ? ' is-me' : '')
      // Turnamen: the referee's seat gets a purple ring (no text
      // badge — lobby slots are avatar + name only, Sensei's rule).
      + (p.isReferee ? ' is-referee' : '');
    if (p.isReferee) li.title = 'Wasit turnamen';
    // 2026-11-06 (Sensei): the player's claimed zone color, if any.
    const dot = p.zoneColor
      ? `<span class="zone-dot zone-${p.zoneColor}" title="Zona ${ZONE_NAMES[p.zoneColor]}"></span>` : '';
    // 2026-11-08 (Sensei): Chess lobby shows each player's color —
    // seat 0 = White, seat 1 = Black (server chessColor) — so the
    // first-move color is obvious before the game starts.
    const chessColorSub = m.game === 'chess' && typeof p.seat === 'number'
      ? (p.seat === 0
        ? '<span class="chess-dot w"></span> Putih'
        : '<span class="chess-dot b"></span> Hitam')
      : '';
    // 2026-11-07 (Sensei): player slot — avatar + frame, name below.
    // Arona's identity rides the slot (her photo + light-blue "[ ai ]").
    // noTitle: the lobby slot is avatar + name only — the title badge
    // would add a third row and clip the name on phones (v44).
    li.innerHTML = playerSlotHTML(p, {
      size: 'lg',
      noTitle: true,
      namePrefix: dot,
      nameSuffix: p.id === m.you ? ' <span class="lobby-me">(kamu)</span>' : '',
      sub: chessColorSub,
    });
    const badgeAnchor = li.querySelector('.avatar-wrap') || li;
    if (p.id === m.leaderId) {
      const star = document.createElement('span');
      star.className = 'lobby-star';
      star.innerHTML = LOBBY_CROWN_SVG;
      star.title = 'Leader';
      badgeAnchor.appendChild(star);
    }
    if (p.ready) {
      const check = document.createElement('span');
      check.className = 'lobby-ready-dot';
      check.textContent = '✓';
      check.title = 'Siap';
      badgeAnchor.appendChild(check);
    }
    // Opsi B: the leader kicks members by hand (no automatic kick).
    // Themed confirm (like the exit dialog) — native confirm() is
    // auto-dismissed by automated browsers, so kick could never be
    // tested end-to-end (Sensei, 2026-11-05).
    // Turnamen: leader_kick is disabled server-side in a tournament —
    // only the referee kicks, and only PLAYERS (not spectators, not
    // bots). The referee's kick is ref_kick (cards/pawns returned).
    const canKick = !p.isBot && p.id !== m.you
      && ((isLeader && !m.isTournament) || (S.referee && !p.spectating));
    if (canKick) {
      const kick = document.createElement('button');
      kick.className = 'lobby-kick'; kick.textContent = '×';
      kick.title = 'Kick';
      kick.onclick = () => {
        if (S.referee) { confirmRefKick(p); return; }
        showModal('Kick member?',
          `<p class="muted">Kick <strong>${escapeHtml(p.nickname)}</strong> dari room?</p>`,
          [
            { label: 'Ya, kick', cls: 'danger', onClick: () => send('leader_kick', { playerId: p.id }) },
            { label: 'Batal', cls: 'ghost', onClick: null },
          ], 'confirm');
      };
      badgeAnchor.appendChild(kick);
    }
    // Voice chat: tapping another human player's seat opens the mute
    // sheet (own seat -> toast, bots/AI/spectators -> nothing; see
    // voiceSeatTap). The kick button keeps its own handler — a kick
    // tap must not open the sheet.
    if (S.voiceEnabled && !p.isBot && !p.isAI && !p.spectating) {
      li.classList.add('voice-tappable');
      li.onclick = (ev) => {
        if (ev.target.closest('.lobby-kick')) return;
        voiceSeatTap(li);
      };
    }
    ul.appendChild(li);
  }
  // 2026-11-08 (Sensei): Ludo lobby pads with empty seats up to
  // the per-game play seats (m.seats = 4), so the 2x2 grid is always
  // full and free seats are visible — cells never shift when players
  // join or leave. m.maxPlayers is the ROOM capacity (8 for every
  // game) and must not size the grid.
  if (m.game === 'ludo') {
    const seats = m.seats || 4;
    for (let i = m.players.length; i < seats; i++) {
      const li = document.createElement('li');
      li.className = 'lobby-player-card lobby-empty';
      li.innerHTML = '<span class="player-slot slot-lg"><span class="avatar-wrap lobby-empty-circle"><span class="lobby-empty-plus">+</span></span><span class="player-name lobby-empty-name">Menunggu pemain…</span></span>';
      ul.appendChild(li);
    }
  }
  // 2026-11-08 (Sensei): Chess lobby pads with the empty seat up to
  // the per-game play seats (m.seats = 2), so the 1-row grid is always
  // 2 cells and the free seat is visible — cells never shift when the
  // second player joins. m.maxPlayers is the ROOM capacity (8 for
  // every game) and must not size the grid.
  if (m.game === 'chess') {
    const seats = m.seats || 2;
    for (let i = m.players.length; i < seats; i++) {
      const li = document.createElement('li');
      li.className = 'lobby-player-card lobby-empty';
      li.innerHTML = '<span class="player-slot slot-lg"><span class="avatar-wrap lobby-empty-circle"><span class="lobby-empty-plus">+</span></span><span class="player-name lobby-empty-name">Menunggu pemain…</span></span>';
      ul.appendChild(li);
    }
  }
  // 2026-11-08 (Sensei): UNO lobby pads with empty seats up to the
  // per-game play seats (m.seats = 8), so free seats are visible and
  // cells never shift when players join or leave. The grid is 3x3
  // (9 positions) but the play seats are 8 — a full room shows 8
  // filled cells, never a misleading "empty seat" that cannot be
  // taken.
  if (m.game === 'uno' || m.game === 'rocket') {
    const seats = m.seats || 8;
    for (let i = m.players.length; i < seats; i++) {
      const li = document.createElement('li');
      li.className = 'lobby-player-card lobby-empty';
      li.innerHTML = '<span class="player-slot slot-lg"><span class="avatar-wrap lobby-empty-circle"><span class="lobby-empty-plus">+</span></span><span class="player-name lobby-empty-name">Menunggu pemain…</span></span>';
      ul.appendChild(li);
    }
  }
  // Ready button: the dealer starts the game once everyone is Ready.
  const btnReady = $('btn-ready');
  btnReady.textContent = S.myReady ? 'Batal Siap' : 'Siap Main ✓';
  btnReady.classList.toggle('primary', !S.myReady);
  btnReady.classList.toggle('ghost', S.myReady);
  // 2026-11-06 (Sensei): Ludo — color first, then Ready. The button
  // stays disabled until you pick a zone color (the server enforces
  // the same rule, so a forged message cannot skip it).
  btnReady.disabled = m.game === 'ludo' && !S.zoneColor;
  // Turnamen: the referee never plays — no Ready button. The referee
  // panel (title + destroy) shows instead of the leader note.
  btnReady.classList.toggle('hidden', S.referee);
  const refPanel = $('tournament-ref-panel');
  refPanel.classList.toggle('hidden', !S.referee);
  if (S.referee) $('tournament-ref-title').textContent = m.tournamentTitle || 'Turnamen';
  renderLudoColorRow(m);
  renderLudoBotRow(m);
  renderLudoModeRow(m);
  renderRocketLobbyRows(m);
  renderLudoMinPlayersHint(m);
  // Leader panel: mode + rules are leader-only; changing a setting
  // resets everyone's Ready (server-side), so the picker reflects the
  // room's current values. The note only mentions a mode for games
  // that have one (UNO mode, Truth rules).
  const leaderNote = $('lobby-leader-note');
  leaderNote.textContent = m.game === 'uno'
    ? 'Kamu leader room ini — atur mode UNO di bawah, dan kick member bila perlu.'
    : m.game === 'truth'
      ? 'Kamu leader room ini — atur aturan Truth di bawah, dan kick member bila perlu.'
      : m.game === 'rocket'
        ? 'Kamu leader room ini — atur ukuran meja di bawah, dan kick member bila perlu.'
        : 'Kamu leader room ini — kick member bila perlu.';
  leaderNote.classList.toggle('hidden', !isLeader);
  const btnTakeover = $('btn-takeover');
  btnTakeover.classList.toggle('hidden', isLeader);
  // 2026-11-06 (Sensei, P2): Invite Arona AI — leader-only, only when
  // she is online and not already in the room (and the room has space).
  const btnInvite = $('btn-invite-arona');
  const aronaIn = m.players.some((p) => p.isAI);
  btnInvite.classList.toggle('hidden',
    !(isLeader && m.aiOnline && !aronaIn && m.game !== 'truth' && m.game !== 'rocket'
      && m.players.length < m.maxPlayers));
  // 2026-11-06 (Sensei): daily invite limit — at 0 the button says so
  // but stays clickable, so the server's message still shows on tap.
  btnInvite.textContent = m.aiInvitesLeft === 0
    ? '✨ Undang Arona AI · habis hari ini' : '✨ Undang Arona AI';
  $('lobby-extreme-row').classList.toggle('hidden', m.game !== 'uno');
  if (m.game === 'uno') {
    $('lobby-mode').value = m.unoMode || 'normal';
    $('lobby-unlimited').checked = !!m.unoUnlimited;
    // Turnamen: the mode is locked at creation — the leader's controls
    // are disabled too (the server rejects changes as well).
    $('lobby-mode').disabled = !isLeader || !!m.isTournament;
    $('lobby-unlimited').disabled = !isLeader || !!m.isTournament;
    const exNote = $('lobby-extreme-note');
    exNote.textContent = m.isTournament
      ? 'Mode turnamen terkunci sejak room dibuat.'
      : 'Hanya leader yang bisa mengubah ini';
    exNote.classList.toggle('hidden', isLeader && !m.isTournament);
  }
  // Truth only: the leader's Set Aturan panel (Sensei's spec, 2026-10-22)
  $('truth-rules-row').classList.toggle('hidden', m.game !== 'truth');
  if (m.game === 'truth' && m.truthSettings) {
    $('truth-total').value = m.truthSettings.totalQuestions == null
      ? '' : String(m.truthSettings.totalQuestions);
    $('truth-explicit').checked = !!m.truthSettings.explicitMode;
    // Turnamen: rules locked at creation (same as the UNO mode above).
    $('truth-total').disabled = !isLeader || !!m.isTournament;
    $('truth-explicit').disabled = !isLeader || !!m.isTournament;
    const trNote = $('truth-rules-note');
    trNote.textContent = m.isTournament
      ? 'Aturan turnamen terkunci sejak room dibuat.'
      : 'Hanya leader yang bisa mengubah aturan';
    trNote.classList.toggle('hidden', isLeader && !m.isTournament);
  }
  updateLobbyCountdown();
  // Voice chat: the seats were just re-rendered — repaint mic badges
  // + speaking rings from the voice store.
  refreshVoiceSeats();
  // Turnamen: a lobby never shows the pause banner or referee bar
  // (syncTournamentUI hides them off game screens).
  syncTournamentUI();
}

// 2026-11-06 (Sensei): Ludo lobby zone colors — engine order
// red/green/yellow/blue, Indonesian names for the swatches.
const ZONE_COLORS = ['red', 'green', 'yellow', 'blue'];
const ZONE_NAMES = { red: 'Merah', green: 'Hijau', yellow: 'Kuning', blue: 'Biru' };

// 2026-11-06 (Sensei): lobby zone color picker (Ludo only). Four
// swatches in engine order; a taken color shows its owner's name and
// is disabled; your claimed color shows ✓ — tap it again to cancel
// and free it for someone else.
function renderLudoColorRow(m) {
  const row = $('ludo-color-row');
  if (m.game !== 'ludo') { row.classList.add('hidden'); return; }
  row.classList.remove('hidden');
  const box = $('ludo-color-swatches');
  box.innerHTML = '';
  for (const color of ZONE_COLORS) {
    const holder = m.players.find((p) => p.zoneColor === color);
    const mine = holder && holder.id === m.you;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'zone-swatch zone-' + color + (mine ? ' mine' : '') + (holder && !mine ? ' taken' : '');
    b.disabled = !!(holder && !mine);
    b.textContent = (mine ? '✓ ' : '') + ZONE_NAMES[color]
      + (holder && !mine ? ` — ${holder.nickname}` : '') + (mine ? ' ✕' : '');
    b.title = mine ? 'Tap untuk batalkan warna' : (holder ? `Diambil ${holder.nickname}` : 'Tap untuk pilih warna ini');
    b.onclick = () => send('set_ludo_color', { color: mine ? null : color });
    box.appendChild(b);
  }
  $('ludo-color-hint').textContent = S.zoneColor
    ? `Warnamu: ${ZONE_NAMES[S.zoneColor]} — tap warnamu lagi untuk batal.`
    : 'Pilih warna dulu ya — tombol Siap Main aktif setelah kamu pilih warna.';
}

// 2026-11-06 (Sensei, P3): Ludo bot fill toggle — leader-only; the
// checkbox reflects the room's current value (a setting change resets
// everyone's Ready server-side, same as the UNO mode picker).
function renderLudoBotRow(m) {
  const row = $('ludo-bot-row');
  if (m.game !== 'ludo') { row.classList.add('hidden'); return; }
  row.classList.remove('hidden');
  const box = $('lobby-bot-fill');
  box.checked = m.fillBots !== false;
  // Turnamen: bot fill is forced off server-side — the toggle is
  // locked for everyone (the hint below already explains it).
  box.disabled = m.you !== m.leaderId || !!m.isTournament;
  $('ludo-bot-hint').classList.toggle('hidden', m.fillBots !== false);
}

// Ludo Jahat (Sensei 2026-11-09, Part 4): lobby mode picker — mirrors
// the UNO mode select (leader-only, lobby-only; a change resets Ready
// server-side). Normal = classic Ludo, Jahat = 4 attack blocks.
// 2026-11-11 (Sensei): tabs, not a dropdown — Normal/Jahat must be
// visible at a glance.
function renderLudoModeRow(m) {
  const row = $('lobby-ludo-mode-row');
  if (m.game !== 'ludo') { row.classList.add('hidden'); return; }
  row.classList.remove('hidden');
  const isLeader = m.you === m.leaderId;
  const cur = m.ludoMode || 'normal';
  // Turnamen: the mode is locked at creation — disabled for the
  // leader too (the server rejects changes as well).
  row.querySelectorAll('#lobby-ludo-mode .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === cur);
    b.disabled = !isLeader || !!m.isTournament;
  });
  const note = $('lobby-ludo-mode-note');
  note.textContent = m.isTournament
    ? 'Mode turnamen terkunci sejak room dibuat.'
    : 'Hanya leader yang bisa mengubah ini';
  note.classList.toggle('hidden', isLeader && !m.isTournament);
}

// Dealer countdown line (Opsi B): "Game mulai dalam 5…" — refreshed by
// the 1s timer below from S.countdownEndsAt.
function updateLobbyCountdown() {
  const el = $('lobby-countdown');
  if (!el) return;
  if (!S.countdownEndsAt) { el.classList.add('hidden'); return; }
  const left = Math.max(0, Math.min(S.countdownSecs || 5, Math.ceil((S.countdownEndsAt - Date.now()) / 1000)));
  if (left <= 0) {
    el.classList.add('hidden');
    // 2026-11-08 (Sensei, bug countdown-stuck): the countdown ran out
    // but no game_state arrived — the client is stuck in the lobby
    // (its game_state was lost). Re-sync once, after a short grace,
    // so the server re-sends the current room state (game_state if
    // the game started). The grace lets a slow game_state land first;
    // the flag keeps this to one re-sync per countdown.
    if (!S._countdownSyncAt) S._countdownSyncAt = Date.now();
    if (Date.now() - S._countdownSyncAt > 3000 && !S._countdownSynced) {
      S._countdownSynced = true;
      sendHello();
    }
    return;
  }
  S._countdownSyncAt = null;
  S._countdownSynced = false;
  el.classList.remove('hidden');
  $('lobby-countdown-n').textContent = String(left);
}

// ---------- chess ----------
// 2026-11-11 (Sensei, "tiba-tiba jadi penonton" bug): a stale/duplicate
// spectator entry for a real player must never flip them to spectating.
// The players list wins over the spectators list and over m.spectating
// (the server can send both snapshots for one id; the player one is
// the truth). Pure function — no app globals, only m + isNgintip.
function resolveSpectating(m, isNgintip) {
  const you = m ? m.you : undefined;
  const players = m && Array.isArray(m.players) ? m.players : [];
  const spectators = m && Array.isArray(m.spectators) ? m.spectators : [];
  if (you !== undefined && players.some((p) => p && p.id === you)) return false;
  if (isNgintip || (you !== undefined && spectators.some((p) => p && p.id === you))) return true;
  return !!(m && m.spectating);
}
function onGameState(m) {
  // BUG #1 (2026-11-07): ignore a stale game state for another room
  // (see onLobby). A spectate stream is exempt — it is the stream the
  // user asked for, and it legitimately re-points S.roomCode at the
  // room being watched.
  if (S.roomCode && m.code !== S.roomCode && !m.spectating) return;
  // Bug 1 hardening (Sensei, 2026-10-23): a fresh game state always
  // retires any stale modal (e.g. the game-over dialog of the previous
  // round) — the new round must never render hidden behind it.
  // EXCEPT confirm dialogs (Sensei 2026-11-05): exit confirmation must
  // survive other players' actions.
  hideModalUnlessConfirm();
  S.roomCode = m.code; S.players = m.players; S.leaderId = m.leaderId;
  S.deadline = m.deadline; saveSession();
  // 2026-11-06 (Fase 4): keep the chat spectator list live.
  S.spectators = m.spectators || [];
  renderSpectatorList();
  // Misi 9: spectate mode lifecycle — resolved, not raw: a duplicate
  // spectator entry must never flip a real player (see resolveSpectating).
  S.spectating = resolveSpectating(m, S.ngintip);
  $('spectate-badge').classList.toggle('hidden', !(S.spectating && m.status === 'playing'));
  // Turnamen: sync referee/pause state before rendering (renderUno
  // shows all hands for the referee; syncTournamentUI at the end
  // shows the referee bar + pause banner).
  updateTournamentState(m);
  // 2026-11-06: a fresh game state retires any open results (e.g. the
  // player never confirmed and the others started without them).
  // 2026-11-08 (Sensei, bug countdown-stuck): a fresh game state also
  // retires the lobby countdown (and resets the self-heal below) — the
  // game started, so the lobby countdown must never linger.
  if (m.status === 'playing') { S.resultsOpen = false; S.pendingLobby = null; S.countdownEndsAt = null; S._countdownSyncAt = null; S._countdownSynced = false; }
  // Exit + surrender (2026-11-11, Sensei): the old "leave to spectate"
  // rule hid these buttons whenever a bot sat at the table — the new
  // semantics is a bot takeover (valid vs bots, solo included; the
  // server ends a solo game), so only spectators hide them.
  const canLeaveGame = !S.spectating;
  for (const id of ['btn-leavegame-chess', 'btn-leavegame-uno', 'btn-leavegame-truth', 'btn-leavegame-ludo', 'btn-leavegame-rocket', 'btn-surrender-uno', 'btn-surrender-truth', 'btn-surrender-ludo', 'btn-surrender-rocket']) {
    const b = $(id); if (b) b.classList.toggle('hidden', !canLeaveGame);
  }
  const resignBtn = $('btn-resign');
  if (resignBtn) resignBtn.classList.toggle('hidden', S.spectating);
  if (m.game === 'chess') {
    const prevBoard = S.chess && S.chess.board;
    const prevChess = S.chess;
    S.chess = m.state; S.game = 'chess';
    if (prevBoard && m.state && m.state.board && prevChess && !prevChess.over) {
      const mv = diffChessBoards(prevBoard, m.state.board);
      if (mv.length) {
        if (m.state.over && m.state.over.reason === 'checkmate') sfx('chess-checkmate');
        else if (mv.some((x) => x.promo)) sfx('chess-promote');
        else if (mv.some((x) => x.captured)) sfx('chess-capture');
        else if (mv.some((x) => x.piece[1] === 'k' && Math.abs(x.from - x.to) === 2)) sfx('chess-castle');
        else sfx('chess-move');
        if (m.state.inCheck && !m.state.over) setTimeout(() => sfx('chess-check'), 180);
      }
    }
    showScreen('screen-chess');
    renderChess(m, prevBoard);
  } else if (m.game === 'truth') {
    S.truth = m.state; S.game = 'truth';
    showScreen('screen-truth');
    renderTruth(m);
  } else if (m.game === 'ludo') {
    S.ludo = m.state; S.ludoMeta = m; S.game = 'ludo';
    showScreen('screen-ludo');
    renderLudo(m);
  } else if (m.game === 'rocket') {
    S.rocket = m.state; S.rocketMeta = m; S.game = 'rocket';
    showScreen('screen-rocket');
    renderRocket(m);
  } else if (m.game === 'tower') {
    S.tower = m.state; S.towerMeta = m; S.game = 'tower';
    showScreen('screen-tower');
    renderTower(m);
  } else {
    if (!S.uno && m.state && !m.state.over) sfx('uno-deal');
    S.uno = m.state; S.unoMeta = m; S.game = 'uno';
    showScreen('screen-uno');
    renderUno(m);
  }
  // Voice chat: the seats were just re-rendered — repaint mic badges
  // + speaking rings from the voice store.
  refreshVoiceSeats();
  // Turnamen: show the referee bar / pause banner for this state.
  syncTournamentUI();
}

function myColor(m) {
  const me = m.players.find((p) => p.id === m.you);
  return me && me.seat === 1 ? 'b' : 'w';
}

// ---------- chess: animasi bidak + log langkah (Sensei, 2026-11-04) ----------
const CHESS_PIECE_ID = { p: 'Pion', n: 'Kuda', b: 'Gajah', r: 'Benteng', q: 'Menteri', k: 'Raja' };
function chessSqName(idx) { return 'abcdefgh'[idx % 8] + (Math.floor(idx / 8) + 1); }

// Bandingkan papan lama vs baru -> [{from, to, piece, captured, promo}]
function diffChessBoards(prev, next) {
  const moves = [];
  if (!prev || !next) return moves;
  const gone = [];
  for (let i = 0; i < 64; i++) if (prev[i] && prev[i] !== next[i]) gone.push(i);
  const used = new Set();
  const takeGone = (pred) => {
    const g = gone.find((x) => !used.has(x) && pred(x));
    if (g !== undefined) used.add(g);
    return g;
  };
  for (let i = 0; i < 64; i++) {
    if (!next[i] || prev[i] === next[i]) continue;
    const p = next[i];
    let from = takeGone((g) => prev[g] === p);
    let promo = null;
    if (from === undefined && 'qrbn'.includes(p[1])) {
      from = takeGone((g) => prev[g] === p[0] + 'p');
      if (from !== undefined) promo = p[1];
    }
    if (from === undefined) continue;
    let captured = prev[i] && prev[i][0] !== p[0] ? prev[i] : null;
    if (!captured && p[1] === 'p' && (i % 8) !== (from % 8)) {
      // en passant: pion yang dimakan ada di file tujuan, rank asal
      const ep = (i % 8) + Math.floor(from / 8) * 8;
      if (prev[ep] && prev[ep][0] !== p[0] && prev[ep][1] === 'p' && !next[ep]) captured = prev[ep];
    }
    moves.push({ from, to: i, piece: p, captured, promo });
  }
  return moves;
}

// Bidak "terbang" pelan dari petak asal ke tujuan, ala animasi Ludo.
function animateChessMoves(moves) {
  const board = $('board');
  if (!board || !moves.length) return;
  const br = board.getBoundingClientRect();
  moves.forEach((mv, k) => {
    const fromEl = board.querySelector(`[data-sq="${chessSqName(mv.from)}"]`);
    const toEl = board.querySelector(`[data-sq="${chessSqName(mv.to)}"]`);
    if (!fromEl || !toEl) return;
    const fr = fromEl.getBoundingClientRect(), tr = toEl.getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'chess-ghost';
    ghost.style.width = fr.width + 'px';
    ghost.style.height = fr.height + 'px';
    ghost.style.left = (fr.left - br.left) + 'px';
    ghost.style.top = (fr.top - br.top) + 'px';
    const span = document.createElement('span');
    span.className = mv.piece[0] === 'w' ? 'piece-w' : 'piece-b';
    span.textContent = PIECES[mv.piece];
    ghost.appendChild(span);
    board.appendChild(ghost);
    const destSpan = toEl.querySelector('span');
    if (destSpan) destSpan.style.visibility = 'hidden';
    const dx = tr.left - fr.left, dy = tr.top - fr.top;
    setTimeout(() => { ghost.style.transform = `translate(${dx}px, ${dy}px)`; }, 40 + k * 90);
    setTimeout(() => { ghost.remove(); if (destSpan) destSpan.style.visibility = ''; }, 660 + k * 90);
  });
}

function logChessMoves(moves, st) {
  const box = $('chess-log');
  if (!box || !moves.length) return;
  const rows = [];
  const isCastle = (mv) => mv.piece[1] === 'k' && Math.abs(mv.from - mv.to) === 2;
  const castle = moves.find(isCastle);
  const skip = new Set();
  if (castle) {
    const colorName = castle.piece[0] === 'w' ? 'Putih' : 'Hitam';
    const num = castle.piece[0] === 'w' ? `${st.fullmove}.` : `${st.fullmove}…`;
    const short = (castle.to % 8) > (castle.from % 8);
    rows.push(`${num} ${colorName}: Rokade ${short ? 'pendek' : 'panjang'}`);
    moves.forEach((m2, j) => {
      if (m2 !== castle && m2.piece[1] === 'r' && m2.piece[0] === castle.piece[0]) skip.add(j);
    });
  }
  moves.forEach((mv, j) => {
    if (skip.has(j) || isCastle(mv)) return;
    const colorName = mv.piece[0] === 'w' ? 'Putih' : 'Hitam';
    const num = mv.piece[0] === 'w' ? `${st.fullmove}.` : `${st.fullmove}…`;
    let t = `${num} ${colorName}: ${CHESS_PIECE_ID[mv.piece[1]]} ${chessSqName(mv.from)} → ${chessSqName(mv.to)}`;
    if (mv.captured) t += ` — makan ${CHESS_PIECE_ID[mv.captured[1]]}`;
    if (mv.promo) t += ` — promosi jadi ${CHESS_PIECE_ID[mv.promo]}`;
    rows.push(t);
  });
  if (st.inCheck && !st.over && rows.length) rows[rows.length - 1] += ' — Skak!';
  if (st.over) {
    const r = st.over;
    const winner = r.result === '1-0' ? 'Putih' : (r.result === '0-1' ? 'Hitam' : null);
    let end;
    if (r.reason === 'checkmate') end = `${winner} menang — Skakmat!`;
    else if (r.reason === 'stalemate') end = 'Seri — Stalemate.';
    else if (r.reason === 'resign') end = `${winner} menang — lawan menyerah.`;
    else if (r.reason === 'kicked') end = `${winner} menang — lawan di-kick wasit.`;
    else end = `Seri — ${r.reason}.`;
    rows.push(end);
  }
  rows.forEach((t) => {
    const div = document.createElement('div');
    div.className = 'log-row' + (/menang|Seri/.test(t) ? ' log-end' : '');
    div.textContent = t;
    box.appendChild(div);
  });
  box.scrollTop = box.scrollHeight;
}

function renderChess(m, prevBoard) {
  const st = m.state;
  // Skakmat interstitial: reset bar saat game baru dimulai.
  if (!st.over) {
    const mbar = $('chess-matebar');
    if (mbar) mbar.classList.add('hidden');
    S.pendingMateModal = null;
  }
  const color = myColor(m);
  // 2026-11-06 (verifikasi Ngintip): a spectator has no seat, so they are
  // never "Giliranmu!" — show whose turn it actually is instead.
  const isMyTurn = !S.spectating && st.turn === color && !st.over;
  const me = m.players.find((p) => p.id === m.you);
  const opp = m.players.find((p) => p.id !== m.you);
  // 2026-11-08 (Sensei): header 3 kolom — saya di kiri, "vs" + giliran +
  // timer di tengah, lawan di kanan. Penonton: kiri = Putih (seat 0),
  // kanan = Hitam (seat 1). Teks giliran di bawah tidak berubah.
  const left = S.spectating
    ? (m.players.find((p) => p.seat === 0) || m.players[0])
    : me;
  const right = S.spectating
    ? (m.players.find((p) => p.seat === 1) || m.players[1])
    : opp;
  $('chess-me').innerHTML = left ? playerSlotHTML(left, { size: 'sm' }) : '';
  $('chess-opponent').innerHTML = right ? playerSlotHTML(right, { size: 'sm' }) : '?';
  const badge = $('chess-turn');
  if (st.over) { badge.textContent = 'Selesai'; badge.className = 'turn-badge'; }
  else if (S.spectating) { badge.textContent = st.turn === 'w' ? 'Giliran Putih' : 'Giliran Hitam'; badge.className = 'turn-badge'; }
  else if (isMyTurn) { badge.textContent = 'Giliranmu!'; badge.className = 'turn-badge mine'; }
  else if (opp && (opp.isBot || opp.takenOver)) { badge.textContent = opp.nickname + ' is thinking'; badge.className = 'turn-badge thinking'; }
  else { badge.textContent = 'Giliran lawan'; badge.className = 'turn-badge'; }

  $('chess-status').textContent = st.inCheck && !st.over
    ? (S.spectating ? `Raja ${st.turn === 'w' ? 'Putih' : 'Hitam'} sedang diskak!`
      : (isMyTurn ? 'Rajamu sedang diskak!' : 'Raja lawan diskak!')) : '';

  const board = $('board');
  board.innerHTML = '';
  const last = st.lastMove || {};
  const legalTo = new Set(S.legalMoves.map((x) => x.to));
  const legalFrom = S.selected;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const rr = color === 'w' ? 7 - r : r;
      const ff = color === 'w' ? f : 7 - f;
      const idx = rr * 8 + ff;
      const sq = $('board').appendChild(document.createElement('div'));
      const name = 'abcdefgh'[ff] + (rr + 1);
      sq.className = 'square ' + ((rr + ff) % 2 === 0 ? 'dark' : 'light');
      sq.dataset.sq = name;
      const piece = st.board[idx];
      if (piece) {
        const span = document.createElement('span');
        span.className = piece[0] === 'w' ? 'piece-w' : 'piece-b';
        span.textContent = PIECES[piece];
        sq.appendChild(span);
      }
      if (last.from === name) sq.classList.add('last-from');
      if (last.to === name) sq.classList.add('last-to');
      if (legalFrom === name) sq.classList.add('selected');
      if (legalTo.has(name)) sq.classList.add(piece ? 'capture' : 'legal');
      sq.onclick = () => onChessClick(name, piece, color, isMyTurn);
    }
  }
  // Animasi + log langkah dari selisih papan (Sensei, 2026-11-04).
  const moves = diffChessBoards(prevBoard, st.board);
  if (prevBoard && moves.length > 4) {
    const lb = $('chess-log'); // game baru / state asing: reset log, tanpa animasi
    if (lb) lb.innerHTML = '';
  } else if (moves.length) {
    animateChessMoves(moves);
    logChessMoves(moves, st);
  }
}

function onChessClick(name, piece, color, isMyTurn) {
  if (!isMyTurn || S.chess.over) return;
  // if clicked a legal target -> move
  const mv = S.legalMoves.find((x) => x.to === name);
  if (mv && S.selected) {
    const from = S.selected;
    const doSend = (promo) => {
      send('chess_move', { from, to: name, promotion: promo });
      S.selected = null; S.legalMoves = [];
    };
    if (mv.promo) {
      showModal('Promosi pion jadi…', '<div class="promo-pick">' +
        ['q', 'r', 'b', 'n'].map((p) =>
          `<button data-p="${p}">${PIECES[color + p]}</button>`).join('') + '</div>',
        []);
      document.querySelectorAll('.promo-pick button').forEach((b) => {
        b.onclick = () => { hideModal(); doSend(b.dataset.p); };
      });
    } else doSend(undefined);
    return;
  }
  // select own piece
  if (piece && piece[0] === color) {
    S.selected = name;
    send('chess_moves_for', { square: name });
  } else {
    S.selected = null; S.legalMoves = [];
    renderChess({ players: S.players, you: S.playerId, state: S.chess });
  }
}

function onChessLegal(m) {
  S.legalMoves = m.moves;
  renderChess({ players: S.players, you: S.playerId, state: S.chess });
}

// ---------- uno ----------
const UNO_COLORS = { red: 'Merah', yellow: 'Kuning', green: 'Hijau', blue: 'Biru', purple: 'Ungu' };
// Legal wild colors for the current UNO mode (2026-10-30, Sensei:
// normal/hard drop purple; chaos/hell keep all 5).
function unoModeColors() {
  const m = S.uno && S.uno.mode;
  return (m === 'normal' || m === 'hard')
    ? ['red', 'yellow', 'green', 'blue']
    : ['red', 'yellow', 'green', 'blue', 'purple'];
}

function cardLabel(c) {
  if (c.kind === 'number') return String(c.value);
  return UNO_LABEL[c.kind] || '?';
}
function cardClass(c) {
  if (c.kind === 'wild' || c.kind === 'wild4') return 'wild';
  if (c.kind === 'reverseBlack') return 'blackrev';
  if (c.kind === 'nullWhite') return 'nullwhite';
  if (c.kind === 'reset') return 'reset';
  if (c.kind === 'negate') return 'negate';
  return c.color || '';
}

// Minimalista card faces (Sensei, 2026-10-30): flat color, white glyph
// centered, small corner pips; wild = thin 4-color ring, wild4 = 4 outlined
// color chips, draw2 = 2 outlined white rects.
function cardHTML(c) {
  const label = cardLabel(c);
  const pips = (inner) => `<i class="cnr tl">${inner}</i><i class="cnr br">${inner}</i>`;
  if (c.kind === 'wild') {
    const ring = '<span class="miniring"></span>';
    return pips(ring) + '<span class="ring"></span>';
  }
  if (c.kind === 'wild4') {
    return pips('+4') + '<span class="rects4"><i></i><i></i><i></i><i></i></span>';
  }
  if (c.kind === 'draw2') {
    return pips('+2') + '<span class="rects2"><i></i><i></i></span>';
  }
  return pips(label) + `<span class="glyph">${label}</span>`;
}

// ---------- uno turn marker (2026-10-27, Sensei) ----------
// Playing time is server-owned (playStartedAt / playDurationMs in the
// game_state); the client only formats it (results panel + Ludo info).
function fmtPlayTime(ms) {
  if (ms == null || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
// 2026-11-07 (Sensei): the playing duration is NO LONGER shown in the
// header — it ticked every second and, in the proportional Nunito font,
// made the header pill change width every second (and "Turn 9 → Turn
// 10" / "1:01:13" grew it further). The header shows only the turn
// number now, in a fixed-width pill (see #uno-play-meta). The duration
// is still shown frozen in the results panel (fmtPlayTime there).
// Turn shown during play = the turn in progress (turnCount + 1); at
// game over it is the finished total (turnCount).
function updateUnoPlayMeta() {
  const el = $('uno-play-meta');
  if (!el || !S.uno) return;
  const st = S.uno;
  const turn = st.over ? (st.turnCount || 0) : (st.turnNumber || ((st.turnCount || 0) + 1));
  el.textContent = `Turn ${turn}`;
}

// Turnamen (Sensei 2026-11-21, keputusan no. 3): the referee's UNO
// view — all players' hands face-up, grouped per player. Cards are
// NOT clickable (the referee never plays); a kicked seat shows its
// emptied hand. Hands are indexed by seat (p.seat), not roster order.
function renderRefereeUnoHands(m, handEl) {
  const st = m.state;
  const wrap = document.createElement('div');
  wrap.className = 'ref-hands';
  const title = document.createElement('p');
  title.className = 'muted';
  title.textContent = 'Kartu semua pemain (wasit):';
  wrap.appendChild(title);
  for (const p of m.players) {
    const group = document.createElement('div');
    group.className = 'ref-hand-group';
    const cards = st.hands[p.seat] || [];
    const kicked = p.kicked ? ' <span class="kicked-tag">di-kick</span>' : '';
    const name = document.createElement('div');
    name.className = 'ref-hand-name';
    name.innerHTML = `${escapeHtml(p.nickname)} <span class="slot-count">(${cards.length} kartu)</span>${kicked}`;
    group.appendChild(name);
    const row = document.createElement('div');
    row.className = 'ref-hand-cards';
    for (const c of cards) {
      const el = document.createElement('div');
      el.className = 'uno-card ' + cardClass(c);
      el.innerHTML = cardHTML(c);
      row.appendChild(el);
    }
    if (!cards.length) {
      const none = document.createElement('span');
      none.className = 'muted';
      none.textContent = p.kicked ? 'Kartu dikembalikan ke deck.' : 'Tidak ada kartu.';
      row.appendChild(none);
    }
    group.appendChild(row);
    wrap.appendChild(group);
  }
  handEl.appendChild(wrap);
}

function renderUno(m) {
  const st = m.state;
  updateUnoPlayMeta();
  const me = m.players.find((p) => p.id === m.you);
  // Resolved in onGameState before this runs (renderUno is only called
  // from there) — never read raw m.spectating here, or a duplicate
  // spectator snapshot would hide the player's own hand.
  const spectating = S.spectating;
  const mySeat = me ? me.seat : -1;
  const isMyTurn = !spectating && st.turn === mySeat && !st.over;

  // seat ring: every player in seat order, you at the bottom
  // (spectators anchor the ring on seat 0 — they have no seat)
  renderUnoRing(m, spectating ? 0 : mySeat);

  let status = '';
  const turnPlayer = m.players[st.turn];
  const botThinking = !st.over && !isMyTurn && turnPlayer && (turnPlayer.isBot || turnPlayer.takenOver);
  if (spectating && !st.over) status = `👀 Menonton — giliran ${turnPlayer ? turnPlayer.nickname : ''}`;
  else if (st.over) status = 'Ronde selesai!';
  else if (st.giftPhase) status = st.giftPhase.amPending
    ? 'Pilih 1 kartu untuk diberikan ke korban! (maks 10 detik)'
    : 'Menunggu hadiah Negate…';
  else if (st.negateWindow) status = (st.canNegate && st.canReset)
    ? '≠⏻ Kamu pegang Negate & Reset! Pakai atau lewati (5 detik)'
    : st.canReset
    ? '⏻ Kamu pegang Reset! Pakai atau lewati (5 detik)'
    : st.canNegate
    ? '≠ Kamu pegang Negate! Pakai atau lewati (5 detik)'
    : '⏳ Tunggu respons UNO!… (5 detik)';
  else if (st.pendingDraw > 0 && isMyTurn) status = `Kamu kena +${st.pendingDraw}! Ambil kartunya`;
  else if (isMyTurn) status = st.drewThisTurn ? 'Kartu diambil — mainkan atau lewati' : 'Giliranmu!';
  else if (botThinking) status = `${turnPlayer.nickname} is thinking`;
  else status = `Menunggu ${turnPlayer ? turnPlayer.nickname : ''}…`;
  $('uno-status').textContent = status;
  $('uno-status').classList.toggle('thinking', !!botThinking);
  // red pill only while YOU face a pending +N penalty (Sensei, 2026-10-22)
  $('uno-status').classList.toggle('penalty', !st.over && st.pendingDraw > 0 && isMyTurn);

  // table
  const disc = $('uno-discard');
  disc.className = 'uno-card ' + cardClass(st.top);
  disc.innerHTML = cardHTML(st.top);
  $('deck-count').textContent = st.deckCount + ' kartu';
  $('deck-hint').classList.toggle('hidden', !isMyTurn);
  $('uno-color-badge').style.background = colorHex(st.currentColor);
  const dirEl = $('uno-dir');
  dirEl.classList.toggle('ccw', st.dir === -1);
  dirEl.title = st.dir === -1 ? 'Arah: berlawanan jarum jam' : 'Arah: searah jarum jam';
  const modeBadge = $('uno-mode-badge');
  const badgeParts = [];
  if (st.mode === 'hell') badgeParts.push('HELL');
  else if (st.mode === 'chaos') badgeParts.push('CHAOS');
  else if (st.mode === 'hard') badgeParts.push('HARD');
  if (st.unlimited) badgeParts.push('∞ UNLIMITED');
  modeBadge.classList.toggle('hidden', badgeParts.length === 0);
  modeBadge.textContent = badgeParts.join(' · ');

  // hand
  const hand = $('uno-hand');
  hand.innerHTML = '';
  const myHand = spectating ? [] : (st.hands[mySeat] || []);
  // Turnamen: the referee's hand area shows ALL hands — the title
  // and count follow (total cards, not "Kartumu").
  $('hand-title-text').textContent = S.referee ? 'Kartu pemain' : 'Kartumu';
  $('hand-count').textContent = S.referee
    ? m.players.reduce((n, p) => n + (st.hands[p.seat] || []).length, 0)
    : myHand.length;
  if (S.referee) {
    renderRefereeUnoHands(m, hand);
  } else if (spectating) {
    hand.innerHTML = '<p class="muted">Kamu menonton game ini — kartu pemain hanya terlihat sebagai angka di ring.</p>';
  }
  myHand.forEach((c, i) => {
    const el = document.createElement('div');
    el.className = 'uno-card ' + cardClass(c)
      + (st.playable && st.playable[i] ? ' playable' : '')
      + (st.giftPhase && st.giftPhase.amPending ? ' giftable' : '');
    el.innerHTML = cardHTML(c);
    el.onclick = () => onUnoCardClick(c);
    hand.appendChild(el);
  });

  // uno button auto-arm at 2 cards
  if (myHand.length === 2) S.saidUnoArmed = true;
  $('btn-uno-say').classList.toggle('armed', S.saidUnoArmed);
  $('btn-uno-say').classList.toggle('hidden', spectating);
  $('btn-uno-pass').classList.toggle('hidden', !(isMyTurn && st.drewThisTurn));

  // Misi 10: UNO! window dialogs. Holders of a window card get a
  // use-or-skip modal (a dismissed window is never re-shown:
  // negateSeq identifies windows); everyone else gets one toast per
  // window + the status line above. (onGameState hides modals first,
  // so showing here is safe.) Revised 2026-10-26: Reset is a window
  // card too — a holder of both sees both buttons, first response wins.
  if (!spectating && !st.over && st.negateWindow) {
    const victim = m.players[st.negateWindow.victim];
    if ((st.canNegate || st.canReset) && S.negateDismissed !== st.negateSeq) {
      const held = [];
      if (st.canNegate) held.push('<strong>Negate!</strong>');
      if (st.canReset) held.push('<strong>Reset!</strong>');
      const actions = [];
      if (st.canNegate) actions.push({ label: '≠ Pakai Negate!', cls: 'primary', onClick: () => {
        const c = myHand.find((x) => x.kind === 'negate');
        if (c) send('uno_negate', { cardId: c.id });
      } });
      if (st.canReset) actions.push({ label: '↻ Pakai Reset!', cls: 'primary', onClick: () => {
        const c = myHand.find((x) => x.kind === 'reset');
        if (c) send('uno_reset', { cardId: c.id });
      } });
      actions.push({ label: 'Lewati', cls: 'ghost', onClick: () => { S.negateDismissed = st.negateSeq; } });
      showModal('Ada yang teriak UNO!', `<p>${victim ? victim.nickname : 'Seseorang'} tinggal 1 kartu! Kamu pegang ${held.join(' dan ')} — respons UNO-nya?</p><p class="muted">Jendela ini hanya 5 detik. Siapa cepat dia dapat.</p>`, actions);
    } else if (!st.canNegate && !st.canReset && S.negateToasted !== st.negateSeq) {
      S.negateToasted = st.negateSeq;
      toast('⏳ Tunggu respons UNO!… (5 detik)');
    }
  }
}

function colorHex(c) {
  return { red: '#c43c2a', yellow: '#f3d149', green: '#9cbf46', blue: '#4177b5', purple: '#9b59b6' }[c] || '#999';
}

function onUnoCardClick(card) {
  // Misi 10 phases route clicks before normal play:
  const st = S.uno;
  if (st && st.giftPhase) {
    if (st.giftPhase.amPending) send('uno_gift', { cardId: card.id });
    return;
  }
  if (st && st.negateWindow) {
    if (st.canNegate && card.kind === 'negate') send('uno_negate', { cardId: card.id });
    else if (st.canReset && card.kind === 'reset') send('uno_reset', { cardId: card.id });
    return;
  }
  // 2026-10-30 (Sensei): tapping a Negate!/Reset! outside a window opens a
  // short info popup (effect + how to use) instead of playing it at once.
  if (card.kind === 'negate' || card.kind === 'reset') {
    showSpecialInfo(card);
    return;
  }
  const doPlay = (wildColor) => {
    send('uno_play', { cardId: card.id, saidUno: S.saidUnoArmed, wildColor });
    S.saidUnoArmed = false;
  };
  if (card.kind === 'wild' || card.kind === 'wild4' || card.kind === 'nullWhite') {
    showModal('Pilih warna…', '<div class="color-pick">' +
      unoModeColors().map((c) =>
        `<button data-c="${c}" style="background:${colorHex(c)}" title="${c}"></button>`).join('') +
      '</div>', [{ label: 'Batal', cls: 'ghost' }]);
    document.querySelectorAll('.color-pick button').forEach((b) => {
      b.onclick = () => { hideModal(); doPlay(b.dataset.c); };
    });
  } else doPlay(undefined);
}

// 2026-10-30 (Sensei): info popup for Negate!/Reset! — short effect +
// usage explanation. The [Pakai kartu] button only appears when the card
// is actually playable as the last card (own turn, sole card in hand,
// no window/gift phase running); the server remains the authority.
function showSpecialInfo(card) {
  const st = S.uno;
  const me = (S.players || []).find((p) => p.id === S.playerId);
  const mySeat = me ? me.seat : -1;
  const myHand = st && mySeat >= 0 && Array.isArray(st.hands[mySeat]) ? st.hands[mySeat] : [];
  const isNegate = card.kind === 'negate';
  const canLast = !!st && !st.over && !st.negateWindow && !st.giftPhase
    && st.turn === mySeat && myHand.length === 1;
  const title = isNegate ? '≠ Negate!' : '↻ Reset';
  const effect = isNegate
    ? 'Batalkan teriakan UNO! lawan — setiap pemain lain memberi 1 kartu ke korban, lalu korban ambil +2.'
    : 'Kocok ulang SEMUA kartu di meja (semua tangan + tumpukan buang), bagi ulang 7 kartu ke tiap pemain, kamu jalan duluan.';
  const body = '<div class="special-info">'
    + `<div class="special-glyph ${card.kind}">${isNegate ? '≠' : '↻'}</div>`
    + `<p><strong>Efek:</strong> ${effect}</p>`
    + '<p><strong>Cara pakai:</strong> klik saat jendela UNO! terbuka (tangan ≥2 kartu),'
    + ' atau mainkan sebagai kartu <strong>TERAKHIR</strong> di giliranmu — efek nonaktif, kamu pilih warna lalu finis.</p>'
    + (canLast ? '' : '<p class="muted">Belum bisa dipakai sekarang — tunggu giliranmu dengan kartu ini sebagai satu-satunya kartumu.</p>')
    + '</div>';
  const actions = [{ label: 'Tutup', cls: 'ghost' }];
  if (canLast) {
    actions.unshift({
      label: 'Pakai kartu', cls: 'primary',
      onClick: () => {
        showModal('Pilih warna…', '<div class="color-pick">' +
          unoModeColors().map((c) =>
            `<button data-c="${c}" style="background:${colorHex(c)}" title="${c}"></button>`).join('') +
          '</div>', [{ label: 'Batal', cls: 'ghost' }]);
        document.querySelectorAll('.color-pick button').forEach((b) => {
          b.onclick = () => {
            hideModal();
            send('uno_play', { cardId: card.id, saidUno: S.saidUnoArmed, wildColor: b.dataset.c });
            S.saidUnoArmed = false;
          };
        });
      },
    });
  }
  showModal(title, body, actions);
}

// Seat ring around the table. Seats ascend clockwise; your seat sits at the
// bottom, so the moving turn highlight reads as the actual play order.
function renderUnoRing(m, mySeat) {
  const st = m.state;
  const ring = $('uno-ring');
  ring.innerHTML = '';
  const n = m.players.length;
  for (let k = 0; k < n; k++) {
    const seat = (mySeat + k) % n;
    const p = m.players[seat];
    const ang = (90 + (k * 360) / n) * Math.PI / 180;
    const chip = document.createElement('div');
    chip.className = 'seat-chip'
      + (seat === mySeat ? ' me' : '')
      + (st.turn === seat && !st.over ? ' turn' : '')
      + (p.connected === false ? ' offline' : '')
      // Turnamen: a kicked seat is dimmed + tagged (the kick itself
      // is also announced in chat by the server).
      + (p.kicked ? ' is-kicked' : '');
    chip.dataset.seat = seat;
    chip.style.left = (50 + 40 * Math.cos(ang)).toFixed(1) + '%';
    // 2026-11-07 (Sensei): UNO seats are box-free with a bigger avatar
    // (41px), so the chips are taller — pull the ring in (38% -> 36%)
    // so the top and bottom chips (plus UNO!/FINIS badges) stay inside
    // the arena.
    chip.style.top = (50 + 36 * Math.sin(ang)).toFixed(1) + '%';
    const raw = st.hands[seat];
    const count = typeof raw === 'number' ? raw : (Array.isArray(raw) ? raw.length : '?');
    // 2026-11-08 (Sensei): UNO seat — no title badge; name + card count
    // on ONE line ("Neko (6)") to save space. The count rides in
    // nameSuffix as its own span so its color stays the theme text
    // color, never the (possibly colored) name.
    chip.innerHTML = playerSlotHTML(p, {
      size: 'sm', botTag: true, offlineMark: true, noTitle: true,
      nameSuffix: ' <span class="slot-count">(' + count + ')</span>'
        + (p.kicked ? ' <span class="kicked-tag">di-kick</span>' : ''),
    });
    // Voice chat: tapping another player's seat opens the mute sheet.
    if (S.voiceEnabled && !p.isBot && !p.isAI) {
      chip.classList.add('voice-tappable');
      chip.onclick = () => voiceSeatTap(chip);
    }
    if (count === 1 && !st.over) {
      const b = document.createElement('span');
      b.className = 'uno-badge';
      b.textContent = 'UNO!';
      chip.appendChild(b);
    }
    const fin = (st.finished || []).find((f) => f.player === seat);
    if (fin) {
      const b = document.createElement('span');
      b.className = 'uno-badge finished';
      b.textContent = `FINIS #${fin.rank}`;
      chip.appendChild(b);
      chip.classList.add('finished');
    }
    // Emote yang masih dalam masa tampil ditempel ulang (Sensei, 2026-11-04).
    const em = S.emoteShown && S.emoteShown[seat];
    if (em && em.expiresAt > Date.now()) {
      const pop = document.createElement('div');
      // Re-attached after a re-render (player action): no entrance
      // animation, or the sticker visibly "pops" again on every action
      // and looks like its timer just reset (bug 6 Nov, room RN42F2).
      pop.className = 'emote-pop reattached';
      const img = document.createElement('img');
      img.src = em.src; img.alt = em.label;
      pop.appendChild(img);
      chip.appendChild(pop);
    }
    ring.appendChild(chip);
  }
}

// ---------- uno fx: synthesized sound + card flights from server events ----------
let audioCtx = null;
let soundOn = true;
try { soundOn = localStorage.getItem('cua-sound') !== 'off'; } catch { /* keep default */ }

function ac() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function tone(freq, dur, type, vol, delay, slideTo) {
  const ctx = ac(); if (!ctx) return;
  const t0 = ctx.currentTime + (delay || 0);
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol || 0.12, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

function noiseSweep(dur, from, to) {
  const ctx = ac(); if (!ctx) return;
  const len = Math.max(1, (ctx.sampleRate * dur) | 0);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.1;
  const t0 = ctx.currentTime;
  f.frequency.setValueAtTime(from, t0);
  f.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.22, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(t0); src.stop(t0 + dur);
}

function speakUno() {
  try {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance('Uno!');
    u.rate = 1.05; u.pitch = 1.25; u.volume = 0.9;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch { /* speech is a bonus; the tones still play */ }
}

// Free CC0 sound effects per game event (Sensei 2027-01-01).
// Sources + licenses: docs/SFX_CREDITS.md. Files are lazy-loaded on
// first use, throttled per event so busy boards never turn noisy,
// and silent while the tab is hidden or the sound switch is off.
const SFX_FILES = {
  'uno-play': 'card-play', 'uno-draw': 'card-draw', 'uno-deal': 'card-fan',
  'uno-penalty': 'whoosh-down', 'uno-skip': 'switch', 'uno-reverse': 'whoosh-up',
  'uno-wild': 'summon', 'uno-call': 'achievement', 'uno-stack': 'chips',
  'uno-shuffle': 'card-shuffle', 'uno-negate': 'forcefield',
  'dice-shake': 'dice-shake', 'dice-throw': 'dice-throw', 'die-throw': 'die-throw',
  'ludo-step': 'pawn-step', 'ludo-capture': 'punch', 'ludo-home': 'achievement',
  'ludo-turn': 'select', 'ludo-fire': 'fire', 'ludo-ice': 'ice',
  'ludo-poison': 'debuff', 'ludo-bolt': 'laser', 'ludo-card': 'card-fan',
  'chess-move': 'wood-move', 'chess-capture': 'wood-capture', 'chess-check': 'bell',
  'chess-checkmate': 'gate', 'chess-promote': 'level-up', 'chess-castle': 'metal',
  'chess-tick': 'tick',
  'rocket-step': 'pawn-step', 'rocket-launch': 'rocket-launch',
  'rocket-blackhole': 'blackhole', 'rocket-bump': 'punch',
  'rocket-finish': 'achievement', 'rocket-extra': 'powerup', 'rocket-turn': 'select',
  'td-arrow': 'td-archer-b', 'td-fire': 'td-mage-fire-b', 'td-explosion': 'td-sorcerer-boom-a',
  'td-sword': 'td-slash-c', 'td-shield': 'td-paladin-block-a', 'td-heal': 'heal',
  'td-debuff': 'td-enchanter-slow-a', 'td-deploy': 'td-deploy-c', 'td-upgrade': 'td-upgrade-c',
  'td-sell': 'coin', 'td-kill': 'td-monster-die-a', 'td-boss': 'td-boss-come-a',
  'td-bossdie': 'td-boss-die-a', 'td-warcry': 'td-warcry-c', 'td-freeze': 'td-freeze-c',
  'td-surge': 'td-surge-a', 'td-forge': 'td-forge-b', 'td-crit': 'td-crit-b', 'td-dull': 'td-dull-a',
  'td-leak': 'td-guild-hurt-b', 'td-wave': 'td-wave-start-b', 'td-unitdown': 'slime-die',
  'td-move': 'select', 'td-ready': 'confirm',
  win: 'win-c', lose: 'lose-b', coin: 'coin', click: 'click',
  // legacy names from the synthesized era
  play: 'card-play', draw: 'card-draw', penalty: 'whoosh-down',
  stack: 'chips', uno: 'achievement',
};
const SFX_THROTTLE = {
  'td-arrow': 160, 'td-fire': 240, 'td-sword': 160, 'td-heal': 700,
  'td-kill': 260, 'td-crit': 300, 'td-dull': 400, 'td-debuff': 500,
  'ludo-step': 130, 'rocket-step': 130, 'chess-tick': 900,
};
const sfxLastAt = {};
function sfx(name, key) {
  if (!soundOn || document.hidden) return;
  const file = SFX_FILES[name];
  if (!file) return;
  const now = Date.now();
  const tKey = key != null ? name + ':' + key : name;
  if (now - (sfxLastAt[tKey] || 0) < (SFX_THROTTLE[name] || 90)) return;
  sfxLastAt[tKey] = now;
  try {
    if (name === 'uno-call' || name === 'uno') speakUno();
    const a = new Audio('assets/sfx/' + file + '.mp3');
    a.volume = 0.75;
    const pr = a.play();
    if (pr && pr.catch) pr.catch(() => { /* autoplay locked until first tap */ });
  } catch { /* audio must never break the game */ }
}


// BGM + VO Arona Protect The Guild (Sensei 2027-01-01 18:30).
// BGM musik Sensei (Suno), loop, volume latar rendah; VO Arona
// pendek per event, volume jelas di atas BGM/SFX. Ikut toggle suara,
// jeda saat tab tidak aktif / keluar game.
const TD_BGM_FILE = 'assets/bgm/guild-town-loop.mp3';
const TD_BGM_VOLUME = 0.35;
let tdBgm = null;
let tdBgmArmed = false; // P0: BGM baru dibuat/stream setelah tap pertama di TD
function tdBgmSync() {
  try {
    if (!tdBgmArmed) return;
    if (!soundOn || document.hidden || S.game !== 'tower' || S.screen !== 'screen-tower') {
      if (tdBgm) tdBgm.pause();
      return;
    }
    if (!tdBgm) {
      tdBgm = new Audio(TD_BGM_FILE);
      tdBgm.loop = true;
      tdBgm.volume = TD_BGM_VOLUME;
      tdBgm.preload = 'none';
    }
    if (tdBgm.paused) { const pr = tdBgm.play(); if (pr && pr.catch) pr.catch(() => {}); }
  } catch { /* audio must never break the game */ }
}
const TD_VO_FILES = {
  heal: '01-heal', warcry: '02-war-cry', freeze: '03-holy-freeze',
  surge: '04-arcane-surge', forge: '05-golden-forge', win: '06-menang',
  lose: '07-kalah', boss: '08-boss-datang', crit: '09-critical',
};
const TD_VO_COOLDOWN = { crit: 8000, heal: 12000 };
const tdVoLastAt = {};
function tdVo(name) {
  if (!soundOn || document.hidden) return;
  const file = TD_VO_FILES[name];
  if (!file) return;
  const now = Date.now();
  if (now - (tdVoLastAt[name] || 0) < (TD_VO_COOLDOWN[name] || 1500)) return;
  tdVoLastAt[name] = now;
  try {
    const a = new Audio('assets/vo/' + file + '.mp3');
    a.volume = 1;
    const pr = a.play(); if (pr && pr.catch) pr.catch(() => {});
  } catch { /* audio must never break the game */ }
}
document.addEventListener('visibilitychange', () => tdBgmSync());
document.addEventListener('pointerdown', () => { if (S.game === 'tower') tdBgmArmed = true; tdBgmSync(); }, { passive: true });

const reducedMotion = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

function seatAnchor(seat) {
  const me = (S.players || []).find((p) => p.id === S.playerId);
  if (me && me.seat === seat) return $('uno-hand');
  return document.querySelector(`.seat-chip[data-seat="${seat}"]`);
}

// Animate a ghost card flying between two elements (Web Animations API).
function flyCard(fromEl, toEl, card, back) {
  if (reducedMotion || document.body.classList.contains('low-gfx') || !fromEl || !toEl) return;
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'uno-card fly ' + (back ? 'deck' : cardClass(card || {}));
  ghost.innerHTML = back ? '<div class="unologo"><span>UNO</span></div>' : (card ? cardHTML(card) : '?');
  ghost.style.left = (a.left + a.width / 2 - 24) + 'px';
  ghost.style.top = (a.top + a.height / 2 - 34) + 'px';
  document.body.appendChild(ghost);
  const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
  const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
  const anim = ghost.animate([
    { transform: 'translate(0, 0) rotate(0deg) scale(.65)', opacity: 0.95 },
    { transform: `translate(${dx}px, ${dy}px) rotate(${(Math.random() * 18 - 9).toFixed(0)}deg) scale(1)`, opacity: 1 },
  ], { duration: 380, easing: 'cubic-bezier(.2,.7,.3,1)' });
  anim.onfinish = () => ghost.remove();
}

function unoFlash(text) {
  const f = $('uno-flash');
  if (!f) return;
  f.textContent = text;
  f.classList.remove('hidden', 'pop');
  void f.offsetWidth; // restart the CSS animation
  f.classList.add('pop');
  clearTimeout(f._t);
  f._t = setTimeout(() => f.classList.add('hidden'), 1200);
}

// Server events (play/draw/drawPenalty/stack/uno) drive all FX, so every
// client sees and hears the same action at the same moment.
function handleUnoEvents(events) {
  if (!events || !events.length || S.game !== 'uno') return;
  for (const ev of events) {
    const anchor = seatAnchor(ev.player);
    if (ev.type === 'play') {
      flyCard(anchor, $('uno-discard'), S.uno ? S.uno.top : null, false);
      if (ev.kind === 'draw2' || ev.kind === 'wild4') sfx('uno-penalty');
      else if (ev.kind === 'skip') sfx('uno-skip');
      else if (ev.kind === 'reverse' || ev.kind === 'reverseBlack') sfx('uno-reverse');
      else if (ev.kind === 'wild' || ev.kind === 'nullWhite') sfx('uno-wild');
      else sfx('uno-play');
      // a 'play' carrying a negate/reset kind can only be the 2026-10-30
      // last-card path (window plays emit their own event types)
      if (ev.kind === 'negate') unoFlash('≠ NEGATE! keluar sebagai kartu terakhir');
      else if (ev.kind === 'reset') unoFlash('↻ RESET keluar sebagai kartu terakhir');
    } else if (ev.type === 'draw') {
      flyCard($('uno-deck'), anchor, null, true);
      sfx('uno-draw');
    } else if (ev.type === 'drawPenalty') {
      const times = Math.min(ev.n || 1, 6);
      for (let i = 0; i < times; i++) {
        setTimeout(() => flyCard($('uno-deck'), anchor, null, true), i * 95);
      }
      sfx('uno-penalty');
      unoFlash(`+${ev.n}`);
    } else if (ev.type === 'stack') {
      sfx('uno-stack');
      unoFlash(`STACK +${ev.total}!`);
    } else if (ev.type === 'bounce') {
      sfx('uno-reverse');
      unoFlash('↩ PANTUL!');
    } else if (ev.type === 'nullify') {
      sfx('uno-negate');
      unoFlash('✕ NULL! Semua +2');
      for (const p of ev.affected || []) {
        const target = seatAnchor(p);
        for (let i = 0; i < 2; i++) {
          setTimeout(() => flyCard($('uno-deck'), target, null, true), i * 95);
        }
      }
    } else if (ev.type === 'uno') {
      sfx('uno-call');
    } else if (ev.type === 'finish') {
      sfx('win');
      unoFlash(`🏁 FINIS #${ev.rank}!`);
    } else if (ev.type === 'reset') {
      sfx('uno-shuffle');
      unoFlash('↻ RESET! Semua kartu dikocok ulang');
    } else if (ev.type === 'negate') {
      sfx('uno-negate');
      unoFlash('≠ NEGATE! Uno dibatalkan');
    } else if (ev.type === 'negateResolved') {
      sfx('uno-penalty');
      unoFlash(`🎁 Korban +${ev.given} kartu & +${ev.drawn}`);
    }
  }
}

// ---------- game over ----------
const REASONS_ID = {
  checkmate: 'Skakmat!', stalemate: 'Remis — stalemate', fifty: 'Remis — aturan 50 langkah',
  repetition: 'Remis — repetisi 3x', timeout: 'Waktu habis', resign: 'Menyerah',
  kicked: 'Lawan di-kick wasit',
  forfeit: 'Lawan keluar dari permainan', habis: 'Kartu habis!', semua_keluar: 'Semua lawan keluar',
  deck_habis: 'Seri — deck habis! Skor dari kartu tersedikit.',
  unlimited: 'Unlimited selesai! Satu pemain tersisa',
};

// Fase 6 (2026-11-07): victory confetti — client-only decoration.
// Fired only when THIS player takes rank 1 / wins (winnerNickname
// or the rank-1 ranking row matches my nickname); draws, losses and
// spectating never show it. Skipped on low-gfx (animations off).
function didIWin(m) {
  if (S.ngintip) return false;
  if (m.winnerNickname) return m.winnerNickname === S.nickname;
  const top = (m.ranking || []).find((r) => r.rank === 1);
  return !!top && top.nickname === S.nickname;
}
function showConfettiIfWon(m) {
  if (!didIWin(m)) return;
  if (gfxMode() === 'low') return;
  if (document.querySelector('.confetti-layer')) return;
  const layer = document.createElement('div');
  layer.className = 'confetti-layer';
  const colors = ['#c43c2a', '#4177b5', '#9cbf46', '#f3d149', '#9b59b6', '#ff5da2'];
  for (let i = 0; i < 48; i++) {
    const p = document.createElement('i');
    p.className = 'confetti-piece';
    p.style.left = (Math.random() * 100) + '%';
    p.style.background = colors[i % colors.length];
    p.style.animationDelay = (Math.random() * 0.6) + 's';
    p.style.animationDuration = (2.2 + Math.random() * 1.2) + 's';
    layer.appendChild(p);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 4200);
}

// Exit + surrender (2026-11-11, Sensei): a surrendered seat scores 0
// and is tagged "menyerah" in the results — the server sends
// surrendered per player and already zeroes the points; the client
// only renders it (defensive zero here in case a payload still
// carries the pre-surrender score).
function surrenderTag(p) {
  // Turnamen: a kicked player is also marked surrendered server-side
  // (0 points) — the kick tag wins, checked first.
  if (p && p.kicked) return '<span class="kicked-tag">di-kick wasit</span>';
  return p && p.surrendered ? '<span class="surrender-tag">menyerah</span>' : '';
}
function resultPoints(p) { return p && (p.surrendered || p.kicked) ? 0 : p.points; }

function onGameOver(m) {
  if (m.game === 'truth') { onTruthGameOver(m); return; }
  S.deadline = null;
  recordStats(m);
  if (m.game === 'uno') handleUnoEvents(m.events);
  sfx(didIWin(m) ? 'win' : 'lose');
  let reason = REASONS_ID[m.result.reason] || m.reasonText || m.result.reason;
  // 2026-11-06: the forfeit line is written from the winner's point of
  // view — the player who left reads "Kamu keluar...", everyone else
  // (winner, spectators) keeps "Lawan keluar...".
  if (m.result.reason === 'forfeit' && m.leaverId && S.playerId === m.leaverId) {
    reason = 'Kamu keluar dari permainan';
  }
  let body = `<p style="font-size:18px">${reason}</p>`;
  if (m.game === 'uno' && m.ranking && m.ranking.length) {
    // Compact results (2026-11-01, Sensei): static time line on top,
    // scrollable rank list, sticky action buttons. No duplicate winner
    // lines, no totals table.
    const durMs = m.playDurationMs != null ? m.playDurationMs
      : (S.unoMeta ? S.unoMeta.playDurationMs : null);
    const totalTurns = m.turnCount != null ? m.turnCount
      : (S.uno ? (S.uno.turnCount || 0) : null);
    const meta = [durMs != null ? fmtPlayTime(durMs) : null,
      totalTurns != null ? `${totalTurns} turn` : null].filter(Boolean).join(' · ');
    if (meta) body += `<div class="results-meta">${meta}</div>`;
    body += '<div class="results-list">'
      + m.ranking.map((r) => {
        const badge = r.rank <= 3
          ? `<span class="rank-badge r${r.rank}">${r.rank}</span>`
          : `<span class="rank-num">${r.rank}.</span>`;
        return `<div class="rank-row${r.rank === 1 ? ' first' : ''}">` + badge
          + playerSlotHTML(r, { size: 'sm' })
          + surrenderTag(r)
          + `<span class="rank-pts">${resultPoints(r)}</span></div>`;
      }).join('') + '</div>';
  } else if (m.game === 'ludo' && m.ranking && m.ranking.length) {
    // P5 (2026-11-06, Sensei): the game stops at the first winner.
    // 2026-11-07 (Sensei, Bug #13): the home counter ("X/4") is deleted
    // everywhere — the main view shows the winner only. Duration,
    // captures and progress live in each row's clickable detail.
    if (m.winnerNickname) body += `<p>🏆 Pemenang: <strong>${escapeHtml(m.winnerNickname)}</strong></p>`;
    const dur = m.playDurationMs != null ? fmtPlayTime(m.playDurationMs) : '—';
    body += '<div class="results-list">'
      + m.ranking.map((r) => {
        const badge = r.rank <= 3
          ? `<span class="rank-badge r${r.rank}">${r.rank}</span>`
          : `<span class="rank-num">${r.rank}.</span>`;
        const row = `<div class="rank-row ludo-rank-row${r.rank === 1 ? ' first' : ''}">` + badge
          + playerSlotHTML(r, { size: 'sm' }) + surrenderTag(r) + `</div>`;
        const detail = `<div class="ludo-rank-detail hidden">`
          + `<div>🕐 Durasi game: <strong>${dur}</strong></div>`
          + `<div>🍽️ Memakan bidak musuh: <strong>${r.captures}×</strong></div>`
          + `<div>👣 Progres total: <strong>${r.progress}</strong></div>`
          + `</div>`;
        return row + detail;
      }).join('') + '</div>'
      + '<p class="muted">Ketuk peringkat untuk melihat detail.</p>';
  } else if (m.game === 'rocket' && m.ranking && m.ranking.length) {
    // Rocket & Black Holes (Sensei, 2026-12-27): full 1-8 ranking —
    // finishers by rank, the rest by final tile (server order).
    if (m.winnerNickname) body += `<p>🏆 Pemenang: <strong>${escapeHtml(m.winnerNickname)}</strong></p>`;
    if (m.playDurationMs != null) body += `<div class="results-meta">${fmtPlayTime(m.playDurationMs)}</div>`;
    body += '<div class="results-list">'
      + m.ranking.map((r) => {
        const badge = r.rank <= 3
          ? `<span class="rank-badge r${r.rank}">${r.rank}</span>`
          : `<span class="rank-num">${r.rank}.</span>`;
        const pos = r.finished ? 'Finis · kotak 240 👑' : `Kotak ${r.position}`;
        return `<div class="rank-row${r.rank === 1 ? ' first' : ''}">` + badge
          + playerSlotHTML(r, { size: 'sm' })
          + surrenderTag(r)
          + `<span class="rank-pts">${pos}</span></div>`;
      }).join('') + '</div>';
  } else {
    if (m.winnerNickname) body += `<p>🏆 Pemenang: <strong>${escapeHtml(m.winnerNickname)}</strong></p>`;
    // UNO playing time + turn total (2026-10-27): server-frozen values
    // from the game_over payload, falling back to the last game_state.
    if (m.game === 'uno') {
      const durMs = m.playDurationMs != null ? m.playDurationMs
        : (S.unoMeta ? S.unoMeta.playDurationMs : null);
      const totalTurns = m.turnCount != null ? m.turnCount
        : (S.uno ? (S.uno.turnCount || 0) : null);
      if (durMs != null) body += `<p>🕐 Waktu bermain: <strong>${fmtPlayTime(durMs)}</strong></p>`;
      if (totalTurns != null) body += `<p>🔄 Total turn: <strong>${totalTurns}</strong></p>`;
    }
    // "Seri!" only when nobody won (stalemate / fifty-move / repetition):
    // a timeout or resign names a winner, so showing both lines together
    // is a contradiction (Sensei, 2026-11-05).
    else if (m.game !== 'ludo' && !m.winnerNickname) body += '<p>Seri!</p>';
    if (m.finished && m.finished.length) {
      body += '<p><strong>Peringkat finis:</strong></p><table class="score-table">'
        + m.finished.map((f) => `<tr><td>${playerSlotHTML(f, { size: 'xs', namePrefix: `#${f.rank} ` })}${surrenderTag(f)}</td><td><strong>${resultPoints(f)}</strong></td></tr>`).join('')
        + '</table>';
    }
    if (m.loserNickname) body += `<p>😢 Terakhir: <strong>${escapeHtml(m.loserNickname)}</strong></p>`;
    if (m.scores && m.scores.length) {
      body += '<table class="score-table">' + m.scores
        .map((s) => `<tr><td>${playerSlotHTML(s, { size: 'xs' })}${surrenderTag(s)}</td><td><strong>${resultPoints(s)}</strong></td></tr>`).join('') + '</table>';
    }
    if (m.points) body += `<p>+${m.points} poin!</p>`;
  }
  if (m.note) body += `<p class="muted">${m.note}</p>`;
  // 2026-11-06 (Sensei): no decision phase — results, confirm, back to
  // the room lobby. Rematch ("Main Lagi") survives only in solo bot
  // rooms (the server sends allowRematch).
  const actions = [];
  if (S.ngintip) {
    // 2026-11-06 (Sensei): a Ngintip watcher is not a room member — the
    // results panel only offers the way back to the watch list.
    actions.push({ label: 'Cari tontonan lain', cls: 'primary', onClick: () => send('unspectate') });
  } else if (m.allowRematch) {
    if (m.game === 'uno') {
      actions.push({ label: 'Main Lagi', cls: 'primary', onClick: () => send('uno_new_round') });
    }
    if (m.game === 'chess') {
      actions.push({ label: 'Main Lagi', cls: 'primary', onClick: () => send('chess_new_round') });
    }
  } else {
    actions.push({ label: 'Konfirmasi', cls: 'primary', onClick: () => confirmResults() });
  }
  if (!S.ngintip) actions.push({ label: 'Keluar Room', cls: 'ghost', onClick: () => send('leave_room') });
  // The results are open from here on (the lobby snapshot that follows
  // is held back until confirm) — this also covers the checkmate bar,
  // which shows the modal only after the player looks at the board.
  S.resultsOpen = true;
  // Chess checkmate (Sensei, 2026-11-04): jangan langsung tampilkan modal —
  // biarkan pemain melihat posisi papan terakhir dulu, baru konfirmasi
  // lewat bar untuk membuka kotak hasil.
  if (m.game === 'chess' && m.result && m.result.reason === 'checkmate') {
    S.pendingMateModal = { body, actions };
    const bar = $('chess-matebar');
    if (bar) bar.classList.remove('hidden');
    showConfettiIfWon(m);
    return;
  }
  showConfettiIfWon(m);
  showModal('Permainan Selesai', body, actions, (m.game === 'uno' || m.game === 'rocket') ? 'results' : null);
  // P5 (2026-11-06, Sensei): tapping a Ludo rank row toggles its detail
  // (duration, captures, pawns, progress).
  if (m.game === 'ludo' && m.ranking && m.ranking.length) {
    document.querySelectorAll('.ludo-rank-row').forEach((row) => {
      row.onclick = () => {
        const d = row.nextElementSibling;
        if (d && d.classList.contains('ludo-rank-detail')) d.classList.toggle('hidden');
      };
    });
  }
}

// 2026-11-06 (Sensei): after confirming the results, return to the room
// lobby. The lobby snapshot usually already arrived (the server sends it
// right after game_over) and was held back while the results were open.
function confirmResults() {
  S.resultsOpen = false;
  const pending = S.pendingLobby;
  S.pendingLobby = null;
  if (pending) onLobby(pending);
}

// ---------- uno emotes (Sensei, 2026-11-04) ----------
// Manifest aset: placeholder SVG di public/assets/emotes/. Kalau Sensei
// mengirim video, ekstrak jadi GIF/WebP lalu ganti `src` di sini saja.
const UNO_EMOTES = [
  { id: 'cry', src: 'assets/emotes/cry.webp', label: 'Nangis' },
  { id: 'like', src: 'assets/emotes/like.webp', label: 'Suka' },
  { id: 'dizzy', src: 'assets/emotes/dizzy.webp', label: 'Pusing' },
  { id: 'makan', src: 'assets/emotes/makan.webp', label: 'Makan' },
  { id: 'balik', src: 'assets/emotes/balik.webp', label: 'Balik Badan' },
  { id: 'ketawa', src: 'assets/emotes/ketawa.webp', label: 'Ketawa' },
  { id: 'gembira', src: 'assets/emotes/gembira.webp', label: 'Gembira' },
  { id: 'ngantuk', src: 'assets/emotes/ngantuk.webp', label: 'Ngantuk' },
  { id: 'sedih', src: 'assets/emotes/sedih.webp', label: 'Sedih' },
  { id: 'semangat', src: 'assets/emotes/semangat.webp', label: 'Semangat' },
  { id: 'nyemil', src: 'assets/emotes/nyemil.webp', label: 'Nyemil' },
  { id: 'kaget', src: 'assets/emotes/kaget.webp', label: 'Kaget' },
  { id: 'berbinar', src: 'assets/emotes/berbinar.webp', label: 'Berbinar' },
  { id: 'kedip', src: 'assets/emotes/kedip.webp', label: 'Kedip' },
  { id: 'malu', src: 'assets/emotes/malu.webp', label: 'Malu' },
  { id: 'peach', src: 'assets/emotes/peach.webp', label: 'Peach' },
  { id: 'genit', src: 'assets/emotes/genit.webp', label: 'Genit' },
  { id: 'keren', src: 'assets/emotes/keren.webp', label: 'Keren' },
  { id: 'senang', src: 'assets/emotes/senang.webp', label: 'Senang' },
  { id: 'tidur', src: 'assets/emotes/tidur.webp', label: 'Tidur' },
  { id: 'ngakak', src: 'assets/emotes/ngakak.webp', label: 'Ngakak' },
  { id: 'tunjuk', src: 'assets/emotes/tunjuk.webp', label: 'Tunjuk' },
  { id: 'pening', src: 'assets/emotes/pening.webp', label: 'Pening' },
  { id: 'merajuk', src: 'assets/emotes/merajuk.webp', label: 'Merajuk' },
];
// Arona-exclusive stickers (Sensei, 2026-11-06): Sigstick pack
// "Blue Archive - Arona" (15 stickers, assets/stickers/arona/).
// NOT in the picker — the strip/popup render UNO_EMOTES only, so no
// human ever sees them there. They only RENDER when Arona sends one
// (findEmote below). Server list in game/validate.js
// (ARONA_STICKER_IDS) mirrors the ids; the server rejects them
// from anyone but the AI.
const ARONA_STICKERS = [
  { id: 'arona-1', src: 'assets/stickers/arona/arona-01.webp', label: 'Arona 1' },
  { id: 'arona-2', src: 'assets/stickers/arona/arona-02.webp', label: 'Arona 2' },
  { id: 'arona-3', src: 'assets/stickers/arona/arona-03.webp', label: 'Arona 3' },
  { id: 'arona-4', src: 'assets/stickers/arona/arona-04.webp', label: 'Arona 4' },
  { id: 'arona-5', src: 'assets/stickers/arona/arona-05.webp', label: 'Arona 5' },
  { id: 'arona-6', src: 'assets/stickers/arona/arona-06.webp', label: 'Arona 6' },
  { id: 'arona-7', src: 'assets/stickers/arona/arona-07.webp', label: 'Arona 7' },
  { id: 'arona-8', src: 'assets/stickers/arona/arona-08.webp', label: 'Arona 8' },
  { id: 'arona-9', src: 'assets/stickers/arona/arona-09.webp', label: 'Arona 9' },
  { id: 'arona-10', src: 'assets/stickers/arona/arona-10.webp', label: 'Arona 10' },
  { id: 'arona-11', src: 'assets/stickers/arona/arona-11.webp', label: 'Arona 11' },
  { id: 'arona-12', src: 'assets/stickers/arona/arona-12.webp', label: 'Arona 12' },
  { id: 'arona-13', src: 'assets/stickers/arona/arona-13.webp', label: 'Arona 13' },
  { id: 'arona-14', src: 'assets/stickers/arona/arona-14.webp', label: 'Arona 14' },
  { id: 'arona-15', src: 'assets/stickers/arona/arona-15.webp', label: 'Arona 15' },
];
const EMOTE_COOLDOWN_MS = 8000; // sesuai perintah Sensei
const EMOTE_SHOW_MS = 5000; // emote tampil di chip pemain 5 detik
const EMOTE_BTN = 46, EMOTE_GAP = 8; // px — sinkron dengan CSS .emote-btn

function emoteBtnEl(e) {
  const b = document.createElement('button');
  b.className = 'emote-btn';
  b.dataset.emote = e.id;
  b.title = e.label;
  b.setAttribute('aria-label', 'Kirim emote ' + e.label);
  const img = document.createElement('img');
  // BUG #7 (2026-11-07): lazy delayed the fetch until intersection —
  // the strip is built on demand, so the first paint was empty. Eager
  // starts the fetch at once (the stickers are also preloaded).
  img.src = e.src; img.alt = e.label; img.draggable = false; img.loading = 'eager';
  const dim = document.createElement('span');
  dim.className = 'cd-dim';
  const bar = document.createElement('span');
  bar.className = 'cd-bar';
  b.appendChild(img); b.appendChild(dim); b.appendChild(bar);
  b.onclick = () => sendEmote(e.id);
  return b;
}

function emoteMoreBtnEl(label, mini) {
  const b = document.createElement('button');
  b.className = 'emote-more' + (mini ? ' mini' : '');
  b.textContent = label;
  b.setAttribute('aria-label', 'Lihat semua stiker');
  b.onclick = (ev) => { ev.stopPropagation(); toggleEmotePopup(); };
  return b;
}

// Desktop (>=1024px): isi strip sampai mentok deck + tombol (more sticker).
// Mobile: 3 emote + kotak see more.
function layoutEmoteStrip() {
  const strip = $('emote-strip');
  if (!strip) return;
  strip.innerHTML = '';
  const desktop = window.innerWidth >= 1024;
  let n;
  if (desktop) {
    const avail = strip.clientWidth || 640;
    const moreW = 128;
    n = Math.max(1, Math.floor((avail - moreW - EMOTE_GAP) / (EMOTE_BTN + EMOTE_GAP)));
    n = Math.min(n, UNO_EMOTES.length);
  } else {
    n = Math.min(3, UNO_EMOTES.length);
  }
  for (let i = 0; i < n; i++) strip.appendChild(emoteBtnEl(UNO_EMOTES[i]));
  strip.appendChild(emoteMoreBtnEl(desktop ? '(more sticker)' : 'see more', !desktop));
  refreshEmoteCooling();
}

// Popup semua stiker — diposisikan agar tidak menutupi meja UNO.
function buildEmotePopup() {
  let pop = $('emote-popup');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'emote-popup';
    pop.className = 'emote-popup hidden';
    pop.innerHTML = '<div class="emote-popup-head"><span>Stiker</span>' +
      '<button class="emote-popup-x" aria-label="Tutup">✕</button></div>' +
      '<div class="emote-grid"></div>';
    $('screen-uno').appendChild(pop);
    pop.querySelector('.emote-popup-x').onclick = closeEmotePopup;
    pop.addEventListener('click', (ev) => ev.stopPropagation());
  }
  const grid = pop.querySelector('.emote-grid');
  grid.innerHTML = '';
  for (const e of UNO_EMOTES) grid.appendChild(emoteBtnEl(e));
  refreshEmoteCooling();
}
function toggleEmotePopup() {
  const pop = $('emote-popup');
  if (!pop || pop.classList.contains('hidden')) { buildEmotePopup(); $('emote-popup').classList.remove('hidden'); }
  else closeEmotePopup();
}
function closeEmotePopup() {
  const pop = $('emote-popup');
  if (pop) pop.classList.add('hidden');
}

// ===== LUDO STICKERS (Sensei 2026-11-04) =====
// Same 24 dragon stickers, 5s display, 8s global cooldown as UNO.
// Stickers appear stacked on the sender's yard name.
// UI: button below the board (like UNO's emote strip).
let ludoEmoteCdUntil = 0;
function ludoEmoteBtnEl(meta) {
  const b = document.createElement('button');
  b.className = 'emote-btn';
  b.dataset.emote = meta.id;
  b.title = meta.label;
  const img = document.createElement('img');
  img.src = meta.src; img.alt = meta.label; img.loading = 'eager'; // BUG #7 (2026-11-07): sama seperti emote UNO — lazy membuat first paint kosong
  b.appendChild(img);
  b.onclick = () => sendLudoEmote(meta.id);
  return b;
}
// Quick sticker strip (Sensei 2026-11-05): 3 stickers + 'more' box,
// same 3 as UNO mobile. Desktop & mobile: same layout.
function buildLudoQuickEmotes() {
  const wrap = $('ludo-quick-emotes');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (let i = 0; i < Math.min(3, UNO_EMOTES.length); i++) {
    wrap.appendChild(ludoEmoteBtnEl(UNO_EMOTES[i]));
  }
  const more = document.createElement('button');
  more.className = 'emote-btn emote-more';
  more.textContent = 'more';
  more.title = 'Stiker lainnya';
  more.onclick = (ev) => { ev.stopPropagation(); toggleLudoEmotePopup(); };
  wrap.appendChild(more);
  refreshLudoEmoteCooling();
}
function buildLudoEmotePopup() {
  let pop = $('ludo-emote-popup');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'ludo-emote-popup';
    pop.className = 'hidden';
    pop.innerHTML = '<div class="emote-popup-head"><span>Stiker</span>' +
      '<button class="emote-popup-x" aria-label="Tutup">\u2715</button></div>' +
      '<div class="emote-grid"></div>';
    $('screen-ludo').appendChild(pop);
    pop.querySelector('.emote-popup-x').onclick = closeLudoEmotePopup;
    pop.addEventListener('click', (ev) => ev.stopPropagation());
  }
  const grid = pop.querySelector('.emote-grid');
  grid.innerHTML = '';
  for (const e of UNO_EMOTES) grid.appendChild(ludoEmoteBtnEl(e));
  refreshLudoEmoteCooling();
}
function toggleLudoEmotePopup() {
  const pop = $('ludo-emote-popup');
  if (!pop || pop.classList.contains('hidden')) { buildLudoEmotePopup(); $('ludo-emote-popup').classList.remove('hidden'); }
  else closeLudoEmotePopup();
}
function closeLudoEmotePopup() {
  const pop = $('ludo-emote-popup');
  if (pop) pop.classList.add('hidden');
}
function sendLudoEmote(id) {
  const now = Date.now();
  if (now < ludoEmoteCdUntil) { toast('Tunggu cooldown dulu ya~'); return; }
  send('ludo_emote', { emote: id });
  ludoEmoteCdUntil = now + EMOTE_COOLDOWN_MS;
  refreshLudoEmoteCooling();
  closeLudoEmotePopup();
  setTimeout(refreshLudoEmoteCooling, EMOTE_COOLDOWN_MS + 60);
}
function refreshLudoEmoteCooling() {
  const active = Date.now() < ludoEmoteCdUntil;
  document.querySelectorAll('#ludo-emote-popup .emote-btn[data-emote]').forEach((b) => {
    b.classList.toggle('cooling', active);
  });
}
// Display the sticker at the CENTER of the sender's yard (Sensei 2026-11-04).
// Previously on the yard name — got cut off at the yard edge.
function showLudoEmote(seat, emoteId) {
  const meta = findEmote(emoteId);
  if (!meta || seat === undefined || seat === null) return;
  const color = LUDO_COLORS[seat];
  if (!color) return;
  const board = $('ludo-board');
  if (!board) return;
  board.querySelectorAll(`.ludo-emote-pop[data-seat="${seat}"]`).forEach((el) => el.remove());
  const pos = LUDO_YARD_DICE_POS[seat]; // yard center
  const pop = document.createElement('div');
  pop.className = 'ludo-emote-pop';
  pop.dataset.seat = seat;
  pop.style.left = `${pos.left}%`;
  pop.style.top = `${pos.top}%`;
  const img = document.createElement('img');
  img.src = meta.src; img.alt = meta.label;
  pop.appendChild(img);
  board.appendChild(pop);
  setTimeout(() => {
    const live = board.querySelector(`.ludo-emote-pop[data-seat="${seat}"]`);
    if (live) live.remove();
  }, EMOTE_SHOW_MS);
}

// Cooldown GLOBAL 8 dtk untuk SEMUA stiker (Sensei, 2026-11-04):
// satu timestamp + id pemicu (animasi hanya di stiker yang dipakai).
let emoteCdUntil = 0;
let emoteCdId = null;
function sendEmote(id) {
  const now = Date.now();
  if (now < emoteCdUntil) { toast('Tunggu cooldown dulu ya~'); return; }
  send('uno_emote', { emote: id });
  emoteCdUntil = now + EMOTE_COOLDOWN_MS;
  emoteCdId = id;
  refreshEmoteCooling();
  closeEmotePopup();
  setTimeout(refreshEmoteCooling, EMOTE_COOLDOWN_MS + 60);
}
function refreshEmoteCooling() {
  const now = Date.now();
  const active = now < emoteCdUntil;
  document.querySelectorAll('#screen-uno .emote-btn[data-emote]').forEach((b) => {
    b.classList.toggle('cooling', active && b.dataset.emote === emoteCdId);
  });
}

// Emote tampil di chip nama pemain pengirim (bukan tengah meja).
// 2026-11-06 (Sensei): emote lookup covers the dragon stickers AND
// Arona's exclusive stickers (render-only — the picker never lists
// Arona's, see UNO_EMOTES above).
function findEmote(id) {
  return UNO_EMOTES.find((e) => e.id === id) || ARONA_STICKERS.find((e) => e.id === id);
}
function showEmote(seat, emoteId) {
  const meta = findEmote(emoteId);
  if (!meta || seat === undefined || seat === null) return;
  S.emoteShown = S.emoteShown || {};
  S.emoteShown[seat] = { src: meta.src, label: meta.label, expiresAt: Date.now() + EMOTE_SHOW_MS };
  const chip = document.querySelector(`#uno-ring .seat-chip[data-seat="${seat}"]`);
  if (!chip) return;
  chip.querySelectorAll('.emote-pop').forEach((el) => el.remove());
  const pop = document.createElement('div');
  pop.className = 'emote-pop';
  const img = document.createElement('img');
  img.src = meta.src; img.alt = meta.label;
  pop.appendChild(img);
  chip.appendChild(pop);
  // FIX (Sensei, 2026-11-04): hapus pop yang SEDANG tampil saat ini (query
  // ulang dari DOM), bukan elemen lama yang tertangkap closure — elemen itu
  // sudah dibuang tiap renderUnoRing di-render ulang saat ada action pemain.
  setTimeout(() => {
    if (S.emoteShown) delete S.emoteShown[seat];
    const liveChip = document.querySelector(`#uno-ring .seat-chip[data-seat="${seat}"]`);
    if (liveChip) liveChip.querySelectorAll('.emote-pop').forEach((el) => el.remove());
  }, EMOTE_SHOW_MS);
}

// ---------- chat ----------
function wireChat(inputId, btnId, boxId) {
  const sendChat = () => {
    const inp = $(inputId);
    if (!inp.value.trim()) return;
    send('chat', { text: inp.value });
    inp.value = '';
  };
  $(btnId).onclick = sendChat;
  $(inputId).onkeydown = (e) => { if (e.key === 'Enter') sendChat(); };
}
function addChat(from, text, fromSpectator, fromIsAI) {
  for (const id of ['chat-box', 'chat-box-chess', 'chat-box-uno', 'chat-box-truth', 'chat-box-ludo', 'chat-box-rocket']) {
    const box = $(id);
    if (!box) continue;
    const div = document.createElement('div');
    // 2026-11-06 (Sensei): mark own + system lines so the unread
    // badge / preview bubble (ui-shell.js) skips them.
    if (from === 'Sistem') div.dataset.sys = '1';
    else if (from === S.nickname) div.dataset.own = '1';
    if (from === 'Sistem') { div.className = 'sys'; div.textContent = text; }
    else if (fromSpectator) {
      // 2026-11-06 (Fase 4): a spectator's chat wears an eye badge and a
      // tinted bubble, so players can tell watchers apart at a glance.
      div.className = 'chat-spectator';
      div.innerHTML = `<strong>👁 ${escapeHtml(from)}:</strong> `;
      div.appendChild(document.createTextNode(text));
    }
    else { div.innerHTML = `<strong>${escapeHtml(from)}${fromIsAI ? ' <span class="ai-badge">[ ai ]</span>' : ''}:</strong> `; div.appendChild(document.createTextNode(text)); }
    box.appendChild(div);
    while (box.children.length > 100) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }
}

// ---------- spectator list in the chat panel (2026-11-06, Fase 4) ----------
// Sensei: the list lives in the chat area only (eye icon in the FAB
// menu), because chat is the only place players and spectators meet.
// The leader kicks a spectator by tapping their name — themed confirm,
// same pattern as the lobby kick.
function renderSpectatorList() {
  const isLeader = S.playerId && S.playerId === S.leaderId;
  for (const list of document.querySelectorAll('.spectator-list')) {
    list.innerHTML = '';
    if (!S.spectators.length) {
      list.innerHTML = '<p class="muted">Belum ada yang menonton.</p>';
      continue;
    }
    const head = document.createElement('p');
    head.className = 'muted'; head.style.margin = '4px 0';
    head.innerHTML = '<strong>Menonton:</strong>';
    list.appendChild(head);
    for (const spec of S.spectators) {
      const row = document.createElement('div');
      row.className = 'spectator-row';
      // 2026-11-07 (Sensei): spectator slot — avatar + frame, name below.
      row.innerHTML = playerSlotHTML(spec, { size: 'xs', namePrefix: '👁 ', nameSuffix: spec.id === S.playerId ? ' (kamu)' : '' });
      if (isLeader && spec.id !== S.playerId) {
        const kick = document.createElement('button');
        kick.className = 'btn-kick'; kick.textContent = 'Kick';
        kick.onclick = () => {
          showModal('Kick penonton?',
            `<p class="muted">Kick <strong>${escapeHtml(spec.nickname)}</strong> dari tontonan?</p>`,
            [
              { label: 'Ya, kick', cls: 'danger', onClick: () => send('leader_kick', { playerId: spec.id }) },
              { label: 'Batal', cls: 'ghost' },
            ]);
        };
        row.appendChild(kick);
      }
      list.appendChild(row);
    }
  }
}
function toggleSpectatorList(panel) {
  if (!panel) return;
  const showing = panel.classList.toggle('showing-spectators');
  if (showing) renderSpectatorList();
}

// ---------- timer ----------
setInterval(() => {
  // Turnamen: the pause banner counts down to the auto-resume moment.
  if (S.paused) updatePauseCountdown();
  // Opsi B: dealer countdown in the lobby
  if (S.countdownEndsAt) updateLobbyCountdown();
  for (const id of ['chess-timer', 'uno-timer', 'truth-timer', 'ludo-timer', 'rocket-timer']) {
    const el = $(id);
    if (!el) continue;
    if (!S.deadline) { el.textContent = '--'; el.classList.remove('low'); continue; }
    const left = Math.max(0, Math.ceil((S.deadline - Date.now()) / 1000));
    el.textContent = '' + left;
    el.classList.toggle('low', left <= 15 && left > 0);
    if (id === 'chess-timer' && S.game === 'chess' && left <= 10 && left > 0) sfx('chess-tick');
  }
  // UNO turn marker ticks locally between server snapshots; once the
  // game is over the server-frozen duration is shown in the results
  // panel instead. 2026-11-07: the ticker calls updateUnoPlayMeta()
  // (single format — it used to write its own "mm:ss · Turn N" string,
  // different from updateUnoPlayMeta's "🕐 mm:ss · 🔄 Turn N", so the
  // pill jumped between two widths on every snapshot).
  if (S.game === 'uno' && S.uno && !(S.unoMeta && S.unoMeta.playDurationMs != null && S.uno.over)) {
    updateUnoPlayMeta();
  }
  // Ludo playing time (2026-11-06, Sensei P5): same pattern — the Info
  // box row ticks locally; the results panel uses the frozen duration.
  if (S.game === 'ludo' && S.ludo && !S.ludo.over) {
    if (S.ludoMeta && S.ludoMeta.playStartedAt) {
      const el = $('ludo-playtime');
      if (el) el.textContent = fmtPlayTime(Date.now() - S.ludoMeta.playStartedAt);
    }
  }
}, 500);

// ---------- local progress (guests) + server account (logged in) ----------
// Guests: the nickname is collected once by the gate modal (or via
// Settings) and the player's
// progress (games played / won / points) lives in this device's
// localStorage only. Logged-in players (Fase 1): the server account
// (S.account, from the welcome) is the source of truth instead.
// order; the server-side verifier stays parked behind REQUIRE_AUTH.
const STATS_KEY = 'cua-stats';
const NICK_KEY = 'cua-nick';

function loadLocalStats() {
  try {
    const s = JSON.parse(localStorage.getItem(STATS_KEY));
    if (s && typeof s.played === 'number') return s;
  } catch { /* corrupted storage falls through to a fresh record */ }
  return { played: 0, won: 0, points: 0 };
}

// Record one finished game into the local stats (best-effort only).
// The local stats feed the Me profile (guest: pf-stat-played/won) —
// the home pill that used to display them was removed 2026-11-08.
function recordStats(m) {
  const s = loadLocalStats();
  const won = !!m.winnerNickname && m.winnerNickname === S.nickname;
  s.played += 1;
  if (won) { s.won += 1; s.points += m.points || 0; }
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

function saveLocalNick() {
  try { localStorage.setItem(NICK_KEY, S.nickname || ''); } catch { /* ignore */ }
}
function prefillLocalNick() {
  try {
    const nick = localStorage.getItem(NICK_KEY);
    if (nick) S.nickname = nick;
  } catch { /* ignore */ }
}

// ---------- settings tab: ping + graphics ----------
let pingWaiter = null;
function onPong() {
  if (pingWaiter) { const f = pingWaiter; pingWaiter = null; f(performance.now()); }
}

// Three samples over the live game socket; the average is what a player
// would actually feel in a match.
async function runPing() {
  const out = $('ping-result');
  if (!S.ws || S.ws.readyState !== 1) {
    out.textContent = 'Belum terhubung ke server — tunggu sebentar, lalu coba lagi.';
    return;
  }
  ensureHelloQuiet();
  out.textContent = 'Mengukur…';
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const done = new Promise((res) => {
      pingWaiter = res;
      setTimeout(() => { if (pingWaiter) { pingWaiter = null; res(null); } }, 3000);
    });
    send('ping');
    const t1 = await done;
    if (t1 === null) { out.textContent = 'Ping gagal — server tidak membalas. Coba lagi ya.'; return; }
    samples.push(Math.round(t1 - t0));
    await new Promise((r) => setTimeout(r, 250));
  }
  const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
  const quality = avg < 80 ? 'Sangat lancar' : avg < 150 ? 'Lancar'
    : avg < 300 ? 'Cukup' : 'Berat — cek koneksimu';
  out.textContent = `🏓 ${avg} ms (sampel: ${samples.join(' · ')} ms) — ${quality}`;
}

const GFX_KEY = 'cua-gfx';
function gfxMode() {
  try { return localStorage.getItem(GFX_KEY) === 'low' ? 'low' : 'high'; } catch { return 'high'; }
}
// "Graphic" for this web arena = visual effects & animation quality.
// Low freezes CSS animation/shadows and card flights — kind to old phones.
function applyGfx() {
  const low = gfxMode() === 'low';
  document.body.classList.toggle('low-gfx', low);
  document.querySelectorAll('#set-gfx .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.gfx === (low ? 'low' : 'high')));
}
function setGfx(mode) {
  try { localStorage.setItem(GFX_KEY, mode); } catch { /* private mode */ }
  applyGfx();
}
function syncSettings() {
  const t = $('set-sound'); if (t) t.checked = soundOn;
  applyGfx();
  applyDarkMode();
  applyUnoBack();
  applyLudoAccent();
  renderProfileSyncStatus();
  // Release announce: show the loaded version next to "Yang Baru"
  // (filled by loadAnnounce when it lands; empty until then).
  const av = $('announce-version');
  if (av && ANNOUNCE.data) av.textContent = 'v' + ANNOUNCE.data.version;
  try {
    $('server-info').textContent = 'Server: ' + new URL(serverEndpoint('wss')).host;
  } catch { /* endpoint label is decorative */ }
}

// ---------- Fase 6 (2026-11-07): dark mode + local-only skins ----------
// Dark mode is a DEVICE preference (localStorage, like GFX): it works
// for guests too, and it is never sent to the server — the server
// never needs to know how a device renders. Default is dark
// (Sensei 2026-11-08); an explicit '0' still means light.
const DARK_KEY = 'cua-dark-mode';
function darkModeOn() {
  try { return localStorage.getItem(DARK_KEY) !== '0'; } catch { return true; }
}
function applyDarkMode() {
  document.body.classList.toggle('dark', darkModeOn());
  const t = $('set-dark'); if (t) t.checked = darkModeOn();
}
// 2026-11-19 (dark-mode self-toggle investigation): setDarkMode is
// the ONLY writer of DARK_KEY in the whole app — the Settings switch
// (#set-dark onchange) is its only caller besides the boot default
// below. Every change is logged to the client ring buffer
// (/debug/logs) so a future "it flipped by itself" leaves evidence.
function setDarkMode(on) {
  try { localStorage.setItem(DARK_KEY, on ? '1' : '0'); } catch { /* private mode */ }
  clientLog('theme', 'dark mode ' + (on ? 'on' : 'off'));
  applyDarkMode();
}
// Boot only: a missing key means dark (Sensei 2026-11-08) — persist
// that default explicitly instead of re-deriving it on every read,
// so "no preference stored" can never again look like a silent flip.
// A fresh device still opens dark; nothing observable changes.
function ensureDarkPreference() {
  try {
    if (localStorage.getItem(DARK_KEY) === null) {
      clientLog('theme', 'no stored preference — persisting default dark');
      setDarkMode(true);
    }
  } catch { /* private mode: darkModeOn() already defaults to dark */ }
}

// Local skins (Fase 6): the UNO deck back and the Ludo board
// accent are visible to the player alone (the deck/board are shared,
// so a per-player theme would fight over one surface). Stored in
// localStorage, applied as a class on the game screen. Logged-in
// players also sync the choice to the server (set_profile); guests
// stay local-only. The id lists mirror
// game/skins.js (UNO_BACKS / LUDO_ACCENTS); an unknown stored id
// falls back to 'klasik'.
const UNO_BACK_KEY = 'cua-uno-back';
const LUDO_ACCENT_KEY = 'cua-ludo-accent';
const UNO_BACKS = [
  { id: 'klasik', label: 'Klasik' },
  { id: 'bintang', label: 'Bintang' },
  { id: 'pelangi', label: 'Pelangi' },
];
const LUDO_ACCENTS = [
  { id: 'klasik', label: 'Klasik' },
  { id: 'pink', label: 'Pink' },
  { id: 'laut', label: 'Laut' },
];
function storedSkin(key, list) {
  try {
    const v = localStorage.getItem(key);
    if (list.some((x) => x.id === v)) return v;
  } catch { /* private mode */ }
  return 'klasik';
}
function applyUnoBack() {
  const el = $('screen-uno'); if (!el) return;
  el.classList.remove(...UNO_BACKS.map((x) => 'uno-back-' + x.id));
  el.classList.add('uno-back-' + storedSkin(UNO_BACK_KEY, UNO_BACKS));
  document.querySelectorAll('#set-uno-back .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.unoBack === storedSkin(UNO_BACK_KEY, UNO_BACKS)));
}
function setUnoBack(id) {
  if (!UNO_BACKS.some((x) => x.id === id)) return;
  const apply = () => {
    try { localStorage.setItem(UNO_BACK_KEY, id); } catch { /* private mode */ }
    applyUnoBack();
  };
  if (!sendProfileUpdate({ unoBack: id }, { confirm: true, onConfirmed: apply })) apply();
}
function applyLudoAccent() {
  const el = $('screen-ludo'); if (!el) return;
  el.classList.remove(...LUDO_ACCENTS.map((x) => 'ludo-accent-' + x.id));
  el.classList.add('ludo-accent-' + storedSkin(LUDO_ACCENT_KEY, LUDO_ACCENTS));
  document.querySelectorAll('#set-ludo-accent .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.ludoAccent === storedSkin(LUDO_ACCENT_KEY, LUDO_ACCENTS)));
}
function setLudoAccent(id) {
  if (!LUDO_ACCENTS.some((x) => x.id === id)) return;
  const apply = () => {
    try { localStorage.setItem(LUDO_ACCENT_KEY, id); } catch { /* private mode */ }
    applyLudoAccent();
  };
  if (!sendProfileUpdate({ ludoAccent: id }, { confirm: true, onConfirmed: apply })) apply();
}

// ---------- avatar + frame cosmetics (Sensei, 2026-11-07) ----------
// The catalogs live in the asset manifests (fetched once, cached).
// Ownership is local (login parked): owned ids in localStorage; the
// picker ONLY shows owned items. A new player owns starter avatar m1
// (Kaito) and no frame. Paid items appear in the picker only after
// they are bought (the shop comes in a later phase).
const OWNED_AVATARS_KEY = 'cua-owned-avatars';
const OWNED_FRAMES_KEY = 'cua-owned-frames';
const FRAME_KEY = 'cua-frame';
const OWNED_CARDS_KEY = 'cua-owned-cards';
const CARD_KEY = 'cua-card';
const COSMETICS = { avatars: null, frames: null, cards: null, loading: null, done: false };
// Premium aura glow color, per avatar id (Sensei's approved palette).
const AURA_COLORS = { m5: '#4cc9f0', m6: '#ff5a5a', f5: '#ff5da2', f6: '#ffd700', m7: '#6366f1', m8: '#ff8c00', m9: '#a78bfa', m10: '#00d084', m11: '#e040fb', m12: '#facc15', f7: '#8b5cf6', f8: '#ff2d55', f9: '#2dd4bf', f10: '#ff9a76', f11: '#f0abfc', f12: '#ffb703', f13: '#c4b5fd', m18: '#2f9bff' };

function loadCosmetics() {
  if (COSMETICS.done) return Promise.resolve(COSMETICS);
  if (COSMETICS.loading) return COSMETICS.loading;
  // v40 (2026-11-07): fetch with cache:'no-store'. firebase.json
  // sets no-cache only for html/js/css — the JSON manifests get
  // Firebase's default max-age=3600, so a browser that loaded v38
  // kept serving the pre-v39 manifests for an hour: the shop showed
  // the frames WITHOUT their scale (rings floating inside the face)
  // and the picker never saw the animal avatars. A stale manifest
  // must never silently ship again; the files are a few KB, so a
  // fresh fetch on every load is cheap.
  COSMETICS.loading = Promise.all([
    fetch('assets/avatars/avatars.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
    fetch('assets/frames/frames.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
    fetch('assets/cards/cards.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
  ]).then(([a, f, c]) => {
    COSMETICS.avatars = (a && a.avatars) || [];
    COSMETICS.frames = (f && f.frames) || [];
    COSMETICS.cards = (c && c.cards) || [];
    // Hardening (2027-01-01): a failed manifest must not mark the shop
    // done forever — leave done=false so the next open retries.
    COSMETICS.done = !!(a && f && c);
    if (!COSMETICS.done) COSMETICS.loading = null;
    return COSMETICS;
  });
  return COSMETICS.loading;
}
// P0 optimasi (Sensei 2027-01-01): preload kosmetik massal DIMATIKAN.
// Dulu katalog mendarat langsung menghangatkan +-25MB avatar/frame/
// card/emote, berebut bandwidth dengan asset game (lemot). Sekarang
// gambar hanya dimuat saat shop/profil dibuka, per tab, loading lazy.
function avatarMeta(id) {
  return (COSMETICS.avatars || []).find((a) => a.id === id) || null;
}
function frameMeta(id) {
  return (COSMETICS.frames || []).find((f) => f.id === id) || null;
}
function cardMeta(id) {
  return (COSMETICS.cards || []).find((c) => c.id === id) || null;
}
function readIdList(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(v)) return v.filter((x) => typeof x === 'string');
  } catch { /* corrupted storage -> fallback */ }
  return fallback.slice();
}
function writeIdList(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* private mode */ }
}
// Free animal avatars (v39, Sensei 7 Nov 14:17): emoji entries in the
// manifest — owned by everyone, guests included, never bought.
function animalAvatarIds() {
  return (COSMETICS.avatars || []).filter((a) => a && a.emoji).map((a) => a.id);
}
// Free guest-default avatars (Sensei, 2026-11-08): Mira (g1) + Raka
// (g2) — always owned, like the free animals. Never Kaito (m1).
const GUEST_AVATAR_IDS = ['g1', 'g2'];
function ownedAvatarIds() {
  // Fase 4: saat login, akun SERVER adalah sumber kebenaran — entri
  // localStorage palsu tidak bisa menampilkan item premium yang belum
  // dibeli di picker. Tamu tetap pakai daftar lokal, seperti dulu.
  // 2026-11-08 (Sensei): Kaito (m1, 1999 Coin) DIHAPUS dari tamu —
  // tamu hanya memiliki hewan gratis + Mira/Raka. Akun login TIDAK
  // diubah: server masih menganggap m1 starter gratis.
  let ids;
  if (S.loggedIn && S.account && Array.isArray(S.account.ownedAvatars)) {
    ids = S.account.ownedAvatars.filter((x) => typeof x === 'string');
    if (!ids.includes('m1')) ids.unshift('m1'); // starter avatar is always owned (login)
  } else {
    // Tamu: daftar lokal tanpa Kaito — buang 'm1' yang mungkin masih
    // tersimpan di cua-owned-avatars dari saat Kaito masih starter.
    ids = readIdList(OWNED_AVATARS_KEY, []).filter((x) => x !== 'm1');
  }
  for (const a of animalAvatarIds()) if (!ids.includes(a)) ids.push(a);
  for (const a of GUEST_AVATAR_IDS) if (!ids.includes(a)) ids.push(a);
  return ids;
}
function ownedFrameIds() {
  if (S.loggedIn && S.account && Array.isArray(S.account.ownedFrames)) {
    return S.account.ownedFrames.filter((x) => typeof x === 'string');
  }
  return readIdList(OWNED_FRAMES_KEY, []);
}
function ownedCardIds() {
  if (S.loggedIn && S.account && Array.isArray(S.account.ownedCards)) {
    return S.account.ownedCards.filter((x) => typeof x === 'string');
  }
  return readIdList(OWNED_CARDS_KEY, []);
}
// Active avatar id. The old emoji-picker stored a number here — a
// numeric or unknown value falls back to a free guest-default avatar
// (Sensei, 2026-11-08): Mira (g1) or Raka (g2), picked at random once
// and stored, so a guest keeps the same default instead of Kaito
// (m1 — a paid item). Never changes an avatar already set. The
// in-memory pick keeps private-mode sessions stable when localStorage
// cannot be written.
let guestDefaultPick = null;
function getAvatarId() {
  let id = null;
  try { id = localStorage.getItem(AVATAR_KEY); } catch { /* default */ }
  if (typeof id === 'string' && ownedAvatarIds().includes(id)) return id;
  if (!guestDefaultPick) {
    guestDefaultPick = GUEST_AVATAR_IDS[Math.floor(Math.random() * GUEST_AVATAR_IDS.length)];
  }
  setAvatarId(guestDefaultPick);
  return guestDefaultPick;
}
function getFrameId() {
  let id = null;
  try { id = localStorage.getItem(FRAME_KEY); } catch { /* default */ }
  if (typeof id === 'string' && id && ownedFrameIds().includes(id)) return id;
  return '';
}
function setAvatarId(id) {
  try { localStorage.setItem(AVATAR_KEY, id); } catch { /* private mode */ }
}
function setFrameId(id) {
  try { localStorage.setItem(FRAME_KEY, id); } catch { /* private mode */ }
}
function getCardId() {
  let id = null;
  try { id = localStorage.getItem(CARD_KEY); } catch { /* default */ }
  if (typeof id === 'string' && id && ownedCardIds().includes(id)) return id;
  return '';
}
function setCardId(id) {
  try { localStorage.setItem(CARD_KEY, id); } catch { /* private mode */ }
}

// ---------- profile sync (2026-11-07, Sensei) ----------
// One account, one profile, one session: the RTDB account is the
// single source of truth and localStorage is only its cache.
// Guests stay local-only (no account, no sync, no cooldown).
const SESSION_KEY = 'cua-session';
const PENDING_PROFILE_KEY = 'cua-pending-profile';
const PROFILE_FIELDS = ['nickname', 'avatar', 'frame', 'card', 'bio', 'unoBack', 'ludoAccent'];

// One random UUID per device, created once and reused forever.
// localStorage is shared by tabs, so two tabs on the same device
// are one device and never kick each other.
function getSessionId() {
  try {
    let id = localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : 's-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch { return null; }
}
function readStored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}
// Normalize a server profile value for comparison with the local
// cache (server null == local '' for frame/bio).
function profileNorm(field, value) {
  if (value == null) return (field === 'frame' || field === 'card' || field === 'bio') ? '' : null;
  return String(value);
}
function localProfileValue(field) {
  if (field === 'nickname') return S.nickname || readStored(NICK_KEY) || '';
  if (field === 'avatar') return readStored(AVATAR_KEY) || '';
  if (field === 'frame') return readStored(FRAME_KEY) || '';
  if (field === 'card') return readStored(CARD_KEY) || '';
  if (field === 'bio') return readStored(BIO_KEY) || '';
  if (field === 'unoBack') return storedSkin(UNO_BACK_KEY, UNO_BACKS);
  if (field === 'ludoAccent') return storedSkin(LUDO_ACCENT_KEY, LUDO_ACCENTS);
  return '';
}
function writeLocalProfile(field, value) {
  const v = profileNorm(field, value);
  if (field === 'nickname') { if (v) { S.nickname = v; saveLocalNick(); } return; }
  if (field === 'avatar') { if (v) setAvatarId(v); return; }
  if (field === 'frame') { setFrameId(v || ''); return; }
  if (field === 'card') { setCardId(v || ''); return; }
  if (field === 'bio') { writeStored(BIO_KEY, v || ''); return; }
  if (field === 'unoBack' && UNO_BACKS.some((x) => x.id === v)) { writeStored(UNO_BACK_KEY, v); return; }
  if (field === 'ludoAccent' && LUDO_ACCENTS.some((x) => x.id === v)) writeStored(LUDO_ACCENT_KEY, v);
}
// Write every profile field the account carries into the local
// cache. Fields the account does not carry (old server) leave the
// local value alone. Returns true when anything moved.
function applyAccountToLocal(account) {
  if (!account || typeof account !== 'object') return false;
  let changed = false;
  for (const f of PROFILE_FIELDS) {
    if (account[f] === undefined) continue;
    if (profileNorm(f, account[f]) !== localProfileValue(f)) {
      writeLocalProfile(f, account[f]);
      changed = true;
    }
  }
  if (changed) { applyUnoBack(); applyLudoAccent(); }
  return changed;
}
// Human label per profile field, for the "Yakin?" confirm + the
// per-field cooldown message.
const PROFILE_FIELD_LABELS = {
  nickname: 'Nama', avatar: 'Avatar', frame: 'Bingkai', card: 'Card',
  bio: 'Bio', unoBack: 'Skin UNO', ludoAccent: 'Aksen Ludo',
};
// One-line summary of a pending change, for the confirm dialog.
function profileChangeSummary(changed) {
  return Object.keys(changed).map((f) => {
    if (f === 'nickname') return `Ubah nickname menjadi "${escapeHtml(changed[f])}"?`;
    return `Ubah ${PROFILE_FIELD_LABELS[f] || f}?`;
  }).join('<br>');
}
// The actual send, split out so the confirm dialog can gate it:
// queue the offline outbox, mark the save awaiting, send it.
function doSendProfileUpdate(changed) {
  queuePendingProfile(changed);
  S.profileAwaiting = true;
  send('set_profile', changed);
  return true;
}
// Revert ONLY the given fields to the server truth — used when the
// user cancels a confirmed change, so the UI never shows a value
// the server refused. Other pending fields are untouched.
function revertProfileFields(changed) {
  if (!S.account) return;
  for (const f of Object.keys(changed)) {
    if (S.account[f] === undefined) continue;
    writeLocalProfile(f, S.account[f]);
  }
  stagedAvatarId = null;
  stagedFrameId = null;
  applyUnoBack(); applyLudoAccent();
  renderProfile(); renderAvatarPicker(); renderFramePicker();
}
// Send only the fields that actually changed vs the server truth.
// The local write already happened at the call site (the UI stays
// responsive); this only syncs it. Guests never send anything.
// With opts.confirm (Sensei, 2026-11-08) the change first asks
// "Yakin?" — a save burns that field's cooldown (nickname 1 hour,
// the rest 5 minutes — Sensei 2026-11-10), so a
// misclick must never send it. The offline outbox replay calls
// this WITHOUT confirm: the user already confirmed when they made
// the change. Returns true when a send (or a pending confirm)
// happened, false when there was nothing to send.
function sendProfileUpdate(fields, opts) {
  if (!S.loggedIn || !S.account) return false;
  const changed = {};
  for (const f of PROFILE_FIELDS) {
    if (fields[f] === undefined) continue;
    const acc = S.account[f];
    if (acc === undefined || profileNorm(f, fields[f]) !== profileNorm(f, acc)) changed[f] = fields[f];
  }
  if (!Object.keys(changed).length) return false;
  if (opts && opts.confirm) {
    const hasNick = changed.nickname !== undefined;
    const hasOther = Object.keys(changed).some((f) => f !== 'nickname');
    const coolNote = hasNick && hasOther
      ? 'Nickname baru bisa diganti lagi 1 jam kemudian, yang lain 5 menit kemudian.'
      : hasNick
        ? 'Perubahan ini baru bisa diganti lagi 1 jam kemudian.'
        : 'Perubahan ini baru bisa diganti lagi 5 menit kemudian.';
    showModal('Yakin?',
      `<p class="muted">${profileChangeSummary(changed)}</p><p class="muted">${coolNote}</p>`,
      [
        { label: 'Ya', cls: 'primary', onClick: () => { doSendProfileUpdate(changed); if (opts.onConfirmed) opts.onConfirmed(); } },
        { label: 'Batal', cls: 'secondary', onClick: () => revertProfileFields(changed) },
      ], 'confirm');
    return true;
  }
  return doSendProfileUpdate(changed);
}
// Offline outbox: changes saved while the socket was down (or
// before a reload) wait here until the server confirms them.
function readPendingProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_PROFILE_KEY));
    if (p && typeof p === 'object') return p;
  } catch { /* corrupted storage -> drop */ }
  return null;
}
function writePendingProfile(p) {
  try {
    const hasField = p && PROFILE_FIELDS.some((f) => p[f] !== undefined);
    if (!hasField) localStorage.removeItem(PENDING_PROFILE_KEY);
    else localStorage.setItem(PENDING_PROFILE_KEY, JSON.stringify(p));
  } catch { /* private mode */ }
}
function queuePendingProfile(fields) {
  const p = readPendingProfile() || {};
  for (const f of PROFILE_FIELDS) if (fields[f] !== undefined) p[f] = fields[f];
  p.at = Date.now();
  writePendingProfile(p);
}
// Drop pending fields the server has confirmed (the account now
// carries the exact value we sent). Anything still pending stays.
function confirmPendingProfile(account) {
  const p = readPendingProfile();
  if (!p || !account) return;
  for (const f of PROFILE_FIELDS) {
    if (p[f] !== undefined && account[f] !== undefined
      && profileNorm(f, p[f]) === profileNorm(f, account[f])) delete p[f];
  }
  const left = PROFILE_FIELDS.filter((f) => p[f] !== undefined);
  if (!left.length) { writePendingProfile(null); S.profileAwaiting = false; }
  else writePendingProfile(p);
}
// Re-send the outbox after the next welcome — AFTER the server
// adoption, and only for fields that still differ from the adopted
// account, so an already-applied change is never re-sent (a
// re-send would only burn the 1-hour cooldown).
function replayPendingProfile() {
  if (!S.loggedIn || !S.account) return;
  const p = readPendingProfile();
  if (!p) return;
  const resend = {};
  for (const f of PROFILE_FIELDS) {
    if (p[f] === undefined) continue;
    if (S.account[f] === undefined) { resend[f] = p[f]; continue; }
    if (profileNorm(f, p[f]) !== profileNorm(f, S.account[f])) resend[f] = p[f];
  }
  if (!Object.keys(resend).length) { writePendingProfile(null); S.profileAwaiting = false; return; }
  for (const f of Object.keys(resend)) writeLocalProfile(f, resend[f]);
  applyUnoBack(); applyLudoAccent();
  renderProfile();
  sendProfileUpdate(resend);
}
// A rejected set_profile: the local cache goes back to the last
// server truth (S.account), so the UI never shows a value the
// server refused. Returns true when anything actually moved.
function revertProfileToAccount() {
  if (!S.account) return false;
  const moved = applyAccountToLocal(S.account);
  writePendingProfile(null);
  S.profileAwaiting = false;
  // The shop "Pakai" applies optimistically (like the picker save),
  // so a rejected save must re-render the shop too — otherwise it
  // keeps showing the refused item as "Dipakai ✓" until the next
  // manual render.
  if (moved) { renderProfile(); renderShop(); }
  return moved;
}
function formatCooldownMs(ms) {
  const mins = Math.max(1, Math.ceil(ms / 60000));
  if (mins < 60) return `${mins} menit`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} jam ${m} menit` : `${h} jam`;
}
// Which on-screen message element shows a field's cooldown. The
// nickname keeps its own line; bio and the skin toggles got theirs;
// avatar/frame show it inside the picker modal (the toast covers
// the rest). The toast always shows it too.
const PROFILE_COOLDOWN_MSG_EL = {
  nickname: 'profile-nick-msg',
  bio: 'profile-bio-msg',
  avatar: 'picker-msg',
  frame: 'picker-msg',
  unoBack: 'profile-skin-msg',
  ludoAccent: 'profile-skin-msg',
};
// Cooldown text comes from the SERVER's message (Sensei's wording:
// "Anda hanya bisa merubah tiap 1 jam / 5 menit sekali", per field) — never the device
// clock (the user can wind their own clock forward). Shown at the
// field it belongs to, plus the toast. The Save buttons stay
// visible; they just report the wait when hit.
function showProfileCooldown(field, retryAfterMs, message) {
  const wait = typeof retryAfterMs === 'number' && retryAfterMs > 0
    ? ` — bisa diubah lagi dalam ${formatCooldownMs(retryAfterMs)}` : '';
  const text = (typeof message === 'string' && message)
    ? message : `Anda hanya bisa merubah tiap ${field === 'nickname' ? '1 jam' : '5 menit'} sekali${wait}`;
  const elId = PROFILE_COOLDOWN_MSG_EL[field] || 'profile-nick-msg';
  const msg = $(elId);
  if (msg) { msg.className = 'field-error'; msg.textContent = text; }
  toast(text);
}
// Clear a stale profile-cooldown message (Cacat 2 Fix 1, 2026-11-07,
// Sensei): the persistent red text under the field + the toast.
// Only clears when the message shown IS a cooldown message —
// a validation error or a "Tersimpan ✓" must never be wiped. The
// toast is transient (auto-hides in 2600ms), so the persistent text
// is the one that usually goes stale.
function clearCooldownMessage() {
  const isCooldownText = (t) => /hanya bisa merubah tiap (1 jam|5 menit) sekali|Bisa diubah lagi|Profil belum bisa diubah/i.test(t || '');
  const clearEl = (msg) => {
    if (msg && isCooldownText(msg.textContent)) { msg.textContent = ''; msg.className = ''; }
  };
  clearEl($('profile-nick-msg'));
  clearEl($('profile-bio-msg'));
  clearEl($('picker-msg'));
  clearEl($('profile-skin-msg'));
  const t = $('toast');
  if (t && isCooldownText(t.textContent)) {
    clearTimeout(t._t);
    t.classList.add('hidden');
  }
}
// A set_profile rejection arrives as a plain 'error' message.
// Only consume it when a profile save is actually awaiting an
// answer — every other error keeps its existing route (room codes,
// full rooms, dead sessions). Unknown-command errors (an old
// server that never learned set_profile) are ignored here: the
// outbox keeps the change for the next welcome.
function handleProfileError(m) {
  if (!S.profileAwaiting) return false;
  const msg = typeof m.message === 'string' ? m.message : '';
  const isCooldown = m.error === 'cooldown' || m.code === 'cooldown' || /cooldown/i.test(msg);
  // Server validation strings for set_profile (accounts.js):
  // 'Nickname …', 'Avatar …', 'Bingkai …', 'Bio …', 'Skin UNO …',
  // 'Aksen Ludo …', 'Akun …', '… profil …'.
  const isProfile = isCooldown || /profil|nickname|avatar|bingkai|bio|skin|aksen|akun/i.test(msg);
  if (!isProfile) return false;
  // The value may already be on the server (the account push was
  // lost when the socket died): then there is nothing to revert
  // and no need to alarm the user.
  const p = readPendingProfile();
  if (p && S.account) {
    const already = PROFILE_FIELDS.every((f) => p[f] === undefined
      || (S.account[f] !== undefined && profileNorm(f, p[f]) === profileNorm(f, S.account[f])));
    if (already) { writePendingProfile(null); S.profileAwaiting = false; return true; }
  }
  revertProfileToAccount();
  if (isCooldown) showProfileCooldown(m.field, m.retryAfterMs, m.message);
  else toast(msg || 'Gagal menyimpan profil — coba lagi ya');
  return true;
}
// Profile-sync status line (Sensei, 2026-11-07): one small row
// inside Settings — no toast, no popup, no badge anywhere else.
// Guests see that their profile lives on this device only.
function renderProfileSyncStatus() {
  let el = $('profile-sync-status');
  if (!el) {
    const card = document.querySelector('#screen-settings .card');
    if (!card) return;
    el = document.createElement('p');
    el.id = 'profile-sync-status';
    el.className = 'muted';
    card.appendChild(el);
  }
  if (S.loggedIn && S.account) {
    let text = 'Sinkronisasi profil · Aktif ✓';
    const at = S.account.updatedAt;
    if (typeof at === 'number' && at > 0) {
      const d = new Date(at);
      text += ` · terakhir ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    el.textContent = text;
  } else {
    el.textContent = 'Sinkronisasi profil · Tamu — profil hanya di perangkat ini';
  }
}
// Single session: this account just logged in on another device.
// Drop the local login at once — otherwise the auto-reconnect
// would re-hello with the same Firebase token and kick the OTHER
// device back. The profile cache stays untouched; only the room
// session is cleared, so a later re-login adopts the server
// profile like any fresh login.
function handleSessionReplaced() {
  S.loggedIn = false;
  S.account = null;
  S.accountUpdatedAt = null;
  S.profileAwaiting = false;
  S.fbUser = null;
  try {
    if (typeof firebase !== 'undefined' && firebase.auth) firebase.auth().signOut().catch(() => {});
  } catch { /* auth unavailable: guest-only already */ }
  clearSession();
  showModal('Akunmu login di perangkat lain',
    '<p class="muted">Akun ini baru saja masuk di perangkat lain, jadi sesi di perangkat ini sudah berakhir. Kamu bisa masuk lagi kapan saja.</p>',
    [{ label: 'OK', cls: 'primary', onClick: () => { showLoginGate(); renderAuthUI(); } }],
    'confirm');
}
// ---------- Google login (Fase 1, 2026-11-07; login WAJIB Opsi A, Sensei 2026-11-19) ----------
// Firebase Auth SDK (compat, pinned) + window.CUA_FIREBASE_CONFIG.
// The Google display name / email / photo are shown ONLY to their
// owner, in this device's own UI — they are NEVER sent over WS to
// other players (in-game identity stays the self-made nickname).
// There is no guest path anymore: the login gate is the only way
// in, and a sign-out returns to it.
// Ready when the Auth SDK is loaded AND an app exists (auto-init
// from Firebase Hosting's /__/firebase/init.js) or the config
// carries a real apiKey. The repo placeholder (apiKey ": ") is
// never ready — that was the v38 login bug: the button called
// signInWithPopup on a garbage app and failed silently.
function firebaseReady() {
  if (typeof firebase === 'undefined' || !firebase.apps) return false;
  if (firebase.apps.length > 0) return true;
  const cfg = window.CUA_FIREBASE_CONFIG;
  return !!(cfg && typeof cfg.apiKey === 'string' && cfg.apiKey.length > 10);
}
function initFirebaseAuth() {
  if (!firebaseReady()) return; // SDK offline / blocked: stay guest-only
  try {
    if (!firebase.apps.length) firebase.initializeApp(window.CUA_FIREBASE_CONFIG);
    // A redirect sign-in (mobile popup fallback) completes here.
    firebase.auth().getRedirectResult().then((res) => {
      // A redirect login just completed — lock the screen until the
      // account is loaded (same as the popup flow). showLoginLoading
      // is a no-op if the account is already adopted.
      if (res && res.user) showLoginLoading();
    }).catch((err) => {
      hideLoginLoading();
      if (err && err.code && err.code !== 'auth/popup-closed-by-user') toast('Login gagal — coba lagi ya');
    });
    firebase.auth().onAuthStateChanged((user) => {
      // 2026-11-10 (Sensei): first auth resolution — a cold refresh can
      // open the socket BEFORE this fires; the rejoin waits for it
      // (see waitForAuth) so it never goes out without its idToken.
      if (!S._authResolved) {
        S._authResolved = true;
        (S._authWaiters || []).splice(0).forEach((fn) => fn());
        S._authWaiters = null;
        if (S._gateLoadingTimer) { clearTimeout(S._gateLoadingTimer); S._gateLoadingTimer = null; }
      }
      const wasLoggedIn = !!S.fbUser;
      S.fbUser = user || null;
      renderAuthUI();
      // Login wajib (Opsi A): the first auth resolution decides the
      // gate — a restored session moves to "connecting" (waiting
      // for the welcome), no session shows the login state.
      if (gateVisible()) setGateState(user ? 'connecting' : 'login');
      // Sign-out cleanup (Sensei 2026-11-08): shared with doSignOut's
      // promise path — see handleSignedOut below.
      if (!user && wasLoggedIn) {
        handleSignedOut();
      }
      // A fresh sign-in re-hellos so the server can attach the account.
      // At boot with a restored session (no hello yet in this tab)
      // the local cache is left alone — the welcome re-adopts it;
      // a re-login (a hello went out before) wipes it first, so no
      // stale profile survives into the new account. No hello yet
      // and no open socket -> connect() opens one and its onopen
      // path sends the hello with a fresh token.
      if (!!user !== wasLoggedIn) {
        if (user && S.helloSent) clearGuestProfileCache();
        S.helloSent = false;
        // Login loading lock (Sensei, 2026-11-08): a fresh Google
        // sign-in locks the screen until the account is loaded and
        // shown (the Google popup is already closed by now).
        if (user) showLoginLoading();
        if (user) {
          if (S.ws && S.ws.readyState === 1) sendHello();
          else connect();
        }
      }
    });
  } catch { /* auth unavailable: the gate shows its error state */ }
}
// 2026-11-10 (Sensei): resolves when Firebase Auth first reports the
// restored session (user or null), or after `ms` — never blocks the
// rejoin forever. On a cold refresh onopen can fire before auth
// restores; waiting keeps the rejoin's idToken attached (see onopen).
function waitForAuth(ms) {
  if (S._authResolved) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(done, ms);
    (S._authWaiters = S._authWaiters || []).push(done);
  });
}
// Sign-out cleanup, shared by the auth listener and doSignOut's
// promise (Sensei 2026-11-19): wipe the local profile cache so the
// old account never lingers on this device, reset the in-memory
// account + nickname, and re-render Me — otherwise the Me page
// keeps showing the logged-out account. Login wajib (Opsi A): no
// guest fallback — drop the old session + socket so the next login
// starts fresh (a re-hello with a different uid would be refused
// as an account switch), and show the gate. Idempotent: both
// callers can run it (the listener usually fires first, the
// promise resolves right after) — the second pass is a harmless
// re-show of the gate. Placed here deliberately: logout_settings
// pins these statements inside the onAuthStateChanged region.
function handleSignedOut() {
  clearGuestProfileCache();
  S.account = null;
  S.loggedIn = false;
  S.nickname = 'Tamu';
  S._loginRetryCount = 0;
  hideLoginLoading();
  renderProfile();
  S.welcomed = false;
  S.queue = [];
  clearSession();
  voiceLeaveRoom(); // voice channel closes with the session
  if (S.ws) { S._logoutClose = true; try { S.ws.close(); } catch { /* already gone */ } S.ws = null; }
  showLoginGate();
}
// Fresh ID token for the hello (short-lived; never stored). Null when
// logged out or when the token cannot be refreshed — the hello then
// goes out as guest and the server refuses nothing silently.
// 2026-11-09 (Sensei): the LOGIN hello forces a refresh, so a stale
// cached token can never turn a fresh sign-in into a guest welcome.
async function getIdToken(forceRefresh) {
  if (!S.fbUser) return null;
  try {
    return await S.fbUser.getIdToken(forceRefresh === true);
  } catch { return null; }
}
// Login loading lock (Sensei, 2026-11-08): a full-screen overlay that
// LOCKS the screen while the account loads after a successful Google
// sign-in — nothing behind it can be tapped or clicked until the
// profile is shown. It appears right after the login is detected
// (onAuthStateChanged brings a user, the Google popup already closed),
// never while the Google popup itself is open. It ALWAYS hides: when
// the welcome brings the account (profile rendered), on login
// failure/cancel, and on a 10s timeout fallback — never stuck, never
// trapping the user. On failure the existing "Login gagal" toast shows
// and the user lands back on the page as a guest, free to retry.
const LOGIN_LOADING_TIMEOUT_MS = 10000;
const LOGIN_RETRY_MAX = 5;
const LOGIN_RETRY_DELAYS_MS = [800, 1600, 3200, 6000, 12000];
// 2026-11-09 (Sensei): bounded login backoff — each guest welcome
// while Firebase has a user consumes one retry and returns its
// delay; null once the budget is spent (caller shows "Coba lagi").
function nextLoginRetryDelay() {
  const n = S._loginRetryCount || 0;
  if (n >= LOGIN_RETRY_MAX) return null;
  S._loginRetryCount = n + 1;
  return LOGIN_RETRY_DELAYS_MS[n] || 12000;
}
function showLoginLoading() {
  // Never cover an already-loaded profile (e.g. a redirect result
  // resolving after the welcome already adopted the account).
  if (S.loggedIn && S.account) return;
  // A fresh login attempt starts here (popup, redirect, or a manual
  // retry) — reset the retry counter so an earlier exhausted run
  // can never trap this login as a guest.
  S._loginRetryCount = 0;
  S._loginLoadingRearms = 0;
  const el = $('login-loading');
  if (!el) return;
  el.classList.remove('hidden');
  hideLoginRetry();
  if (S._loginLoadingTimer) clearTimeout(S._loginLoadingTimer);
  S._loginLoadingTimer = setTimeout(onLoginLoadingTimeout, LOGIN_LOADING_TIMEOUT_MS);
}
// Timeout fallback: never trap the user. While retries are still
// running, keep waiting a little longer — but never forever: at most
// 3 re-arms (~30s) cover the whole backoff budget. Once the budget
// is spent, offer the manual "Coba lagi" button instead of silently
// landing as a guest; otherwise drop the lock and say the login
// failed, so the user can try again from the normal page.
function onLoginLoadingTimeout() {
  S._loginLoadingTimer = null;
  if (S.fbUser && !S.loggedIn && (S._loginRetryCount || 0) < LOGIN_RETRY_MAX
    && (S._loginLoadingRearms || 0) < 3) {
    S._loginLoadingRearms = (S._loginLoadingRearms || 0) + 1;
    S._loginLoadingTimer = setTimeout(onLoginLoadingTimeout, LOGIN_LOADING_TIMEOUT_MS);
    return;
  }
  if (S.fbUser && !S.loggedIn) { showLoginRetry(); return; }
  hideLoginLoading();
  toast('Login gagal — coba lagi ya');
}
function hideLoginLoading() {
  if (S._loginLoadingTimer) { clearTimeout(S._loginLoadingTimer); S._loginLoadingTimer = null; }
  hideLoginRetry();
  const el = $('login-loading');
  if (el) el.classList.add('hidden');
}
// Manual retry (2026-11-09, Sensei): shown when the automatic
// backoff gave up — the user is never left as a silent guest.
function showLoginRetry() {
  const el = $('login-loading');
  if (!el) return;
  el.classList.remove('hidden');
  const text = el.querySelector('.login-loading-text');
  if (text) text.textContent = 'Login belum berhasil';
  const sub = el.querySelector('.login-loading-sub');
  if (sub) sub.textContent = 'Profilmu belum termuat — ketuk di bawah untuk coba lagi';
  const btn = $('login-retry');
  if (btn) btn.classList.remove('hidden');
}
function hideLoginRetry() {
  const btn = $('login-retry');
  if (btn) btn.classList.add('hidden');
  const el = $('login-loading');
  if (!el) return;
  const text = el.querySelector('.login-loading-text');
  if (text) text.textContent = 'Memuat profil…';
  const sub = el.querySelector('.login-loading-sub');
  if (sub) sub.textContent = 'Mohon tunggu sebentar';
}
// Manual "Coba lagi": a fresh login attempt — counter reset, lock
// back to the loading state, re-hello with a fresh token.
function retryLogin() {
  S._loginRetryCount = 0;
  hideLoginLoading();
  showLoginLoading();
  sendHello();
}
// Local profile cache, wiped on login AND on logout (Sensei
// 2026-11-08): a new login must never inherit guest state, and a
// logout must never leave the old account behind — so the local
// profile (nickname, avatar, frame, bio, skins, owned lists,
// pending outbox, local stats) is cleared. The account profile
// then comes purely from the server (welcome adoption). The device
// session id (cua-session) is NOT cleared — it identifies the
// device for single session — and neither are user preferences
// (sound, dark mode, graphics).
function clearGuestProfileCache() {
  try {
    for (const k of [NICK_KEY, AVATAR_KEY, FRAME_KEY, BIO_KEY,
      UNO_BACK_KEY, LUDO_ACCENT_KEY, OWNED_AVATARS_KEY,
      OWNED_FRAMES_KEY, PENDING_PROFILE_KEY, STATS_KEY, 'cua-migrated']) {
      localStorage.removeItem(k);
    }
  } catch { /* private mode */ }
}
// Google sign-in (v39): popup first (fast on desktop + Android
// Chrome); when the popup is blocked or unsupported (in-app
// browsers, strict popup blockers) fall back to a full redirect,
// which always works. A user-closed popup returns to the gate —
// no nagging redirect. Config errors (invalid key, domain,
// provider) are NOT retried as a redirect: they would fail the
// same way.
// Login-only: the logout action lives ONLY in Settings, behind a
// Yes/No confirm (Sensei 2026-11-08) — no other button signs out.
function signInWithGoogle() {
  if (!firebaseReady()) { toast('Login belum tersedia — periksa koneksi lalu muat ulang'); setGateState('error'); return; }
  if (S.fbUser) return; // already logged in: nothing to do here
  const provider = new firebase.auth.GoogleAuthProvider();
  firebase.auth().signInWithPopup(provider).catch((err) => {
    const code = (err && err.code) || '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported' || code === 'auth/cancelled-popup-request') {
      firebase.auth().signInWithRedirect(provider).catch(() => { hideLoginLoading(); setGateState('login'); toast('Login gagal — coba lagi ya'); });
    } else if (code === 'auth/popup-closed-by-user') {
      // User closed the popup — back to the gate, no toast,
      // no loading left behind.
      hideLoginLoading();
      setGateState('login');
    } else {
      hideLoginLoading();
      setGateState('login');
      toast('Login gagal — coba lagi ya');
    }
  });
}
// (The 1x/day login nudge popup is gone with login wajib — the
// gate itself is the login prompt, so there is nothing to nudge.)
// Logout (Sensei 2026-11-08): the only sign-out path, from Settings.
// Yes/No confirm via the shared modal (class 'confirm' so game state
// updates never auto-close it mid-click, same as confirmExit).
function confirmLogout() {
  showModal('Keluar dari akun?',
    '<p class="muted">Progres, Coin &amp; koleksimu tersimpan di akunmu — kamu bisa masuk lagi kapan saja.</p>',
    [
      { label: 'Ya, keluar', cls: 'danger', onClick: doSignOut },
      { label: 'Batal', cls: 'secondary', onClick: null },
    ], 'confirm');
}
function doSignOut() {
  if (typeof firebase === 'undefined' || !firebase.auth) return;
  // Belt-and-braces (Sensei 2026-11-19): the gate must not depend
  // on the auth listener alone — show it (with the same cleanup)
  // as soon as signOut resolves. A rejected sign-out wipes nothing
  // (only the toast fires), so a failed logout never strands the
  // user on the gate while still signed in.
  firebase.auth().signOut()
    .then(() => { handleSignedOut(); })
    .catch(() => toast('Gagal keluar — coba lagi ya'));
}
// Header chips (mobile header + desktop top nav). Only the owner's
// own name is shown, on their own screen — never broadcast to
// other players. Login wajib (Opsi A): the chips only ever render
// for a signed-in player — a logged-out user never leaves the
// gate, so there is no "Masuk" label anymore. Tap opens Me; the
// only logout lives in Settings (Sensei 2026-11-08).
function renderAuthUI() {
  const name = S.fbUser && S.fbUser.displayName
    ? S.fbUser.displayName.split(' ')[0] : '';
  for (const chip of document.querySelectorAll('.hdr-account')) {
    chip.textContent = name || 'Google';
    chip.classList.toggle('logged-in', !!S.fbUser);
  }
  const row = $('settings-logout-row');
  if (row) row.classList.toggle('hidden', !S.fbUser);
}
// One hello carrying nickname + cosmetics. Every hello send goes through
// here, so a nick-only save can never wipe the stored cosmetics.
// Login wajib (Opsi A): no Firebase user, no hello — a tokenless
// hello would be refused by the server anyway. The nickname is only
// a payload filler for the validator: the server overwrites it with
// the account nickname at once, so a fresh login without a stored
// nickname falls back to 'Pemain' instead of stalling the hello.
async function sendHello(nickOverride) {
  if (S._helloPending) return false;
  if (!S.fbUser) return false;
  // 2026-11-10 (Sensei): a hello supersedes any rejoin in flight —
  // the rejoin's error must never retry it back to the old session.
  S._rejoinPending = false;
  const nick = nickOverride || currentNick() || 'Pemain';
  S._helloPending = true;
  const payload = { nickname: nick, avatar: getAvatarId(), frame: getFrameId() };
  // Profile sync (single session): one id per device, so the
  // server can tell a new device apart from a reconnect.
  const sessionId = getSessionId();
  if (sessionId) payload.sessionId = sessionId;
  const token = await getIdToken(true);
  // A hello without a token is refused by the server (login wajib)
  // — never send it tokenless. Schedule a bounded retry (same
  // budget as login rule (b)) instead of stalling silently; once
  // the budget is spent, the manual "Coba lagi" button appears.
  if (!token) {
    S._helloPending = false;
    const delay = nextLoginRetryDelay();
    if (delay === null) showLoginRetry();
    else setTimeout(() => { if (S.fbUser) sendHello(); }, delay);
    return false;
  }
  payload.idToken = token;
  send('hello', payload);
  S._helloPending = false;
  S.helloSent = true;
  S.nickname = nick;
  return true;
}

// ---------- Login gate "PRESS START" (login wajib Opsi A, Sensei 2026-11-19) ----------
// The gate is a game title screen, not a login form (design ACC
// 19 Nov 2026; spec: mabar-login-gate-design-spec.md). One START
// button is the only action; Google auth is what happens when it
// is pressed. States: loading (auth resolving) / login (default) /
// connecting (sign-in in flight) / error (auth unavailable).
// The gate replaces the nickname modal as the entry point, and
// showLoginGate() is the only way back to it (logout, session
// replaced, or any hello attempt without a Firebase user).
const GATE_STATES = ['loading', 'login', 'connecting', 'error'];
const GATE_GREETINGS = [
  'Hai, Sensei~! Masuk dulu yuk, gamenya udah <span class="pink">nungguin!</span>',
  'Arona udah siapin room buat Sensei!',
  'Jangan lupa klaim Coin harian ya~!',
];
const GATE_LOADING_TIMEOUT_MS = 10000;
let gateGreetingIdx = 0;
function gateVisible() {
  const el = $('screen-login-gate');
  return !!el && !el.classList.contains('hidden');
}
function setGateState(state) {
  if (!GATE_STATES.includes(state)) return;
  S.gateState = state;
  for (const s of GATE_STATES) {
    const el = $('gate-view-' + s);
    if (el) el.classList.toggle('active', s === state);
  }
  // Loading must never hang: if auth still has not resolved after
  // the timeout, the gate shows its error card (never a dead end).
  if (S._gateLoadingTimer) { clearTimeout(S._gateLoadingTimer); S._gateLoadingTimer = null; }
  if (state === 'loading') {
    S._gateLoadingTimer = setTimeout(() => {
      if (!S._authResolved && S.gateState === 'loading') setGateState('error');
    }, GATE_LOADING_TIMEOUT_MS);
  }
}
function showLoginGate() {
  // Back guard: the gate has no history of its own — disarm (logout /
  // session replaced); the guard re-arms on the next enterHomeFromGate.
  backGuardReset();
  // Full-screen title screen: the app header + tab bar stay hidden
  // while the gate is up (body.gate-mode).
  document.body.classList.add('gate-mode');
  showScreen('screen-login-gate');
  if (!firebaseReady()) setGateState('error');
  else if (!S._authResolved) setGateState('loading');
  else setGateState('login');
}
// Called from the welcome branch: the welcome with an account is
// the moment the gate opens — show the real home, then the release
// announce (it fires at boot only when home is already up).
function enterHomeFromGate() {
  if (!gateVisible()) return;
  if (S._gateLoadingTimer) { clearTimeout(S._gateLoadingTimer); S._gateLoadingTimer = null; }
  document.body.classList.remove('gate-mode');
  showScreen('screen-landing');
  // Back guard: the history stack starts here, after login — never
  // before home (back during the gate must not touch the gate).
  backGuardStart();
  maybeShowAnnounce();
}
// START button: the gate enters "connecting" while the Google
// popup is open; a closed popup returns it to "login" (see
// signInWithGoogle), a sign-in flows to the welcome.
function gateStart() {
  setGateState('connecting');
  signInWithGoogle();
}
// Tap Arona: she hops (squash & stretch) and cycles greetings.
function tapGateMascot() {
  const btn = $('gate-mascot-btn');
  if (btn) { btn.classList.remove('hop'); void btn.offsetWidth; btn.classList.add('hop'); }
  gateGreetingIdx = (gateGreetingIdx + 1) % GATE_GREETINGS.length;
  const b = $('gate-bubble');
  if (b) b.innerHTML = GATE_GREETINGS[gateGreetingIdx];
}
// Interactive die (delight, no game effect): tap to roll 1–6.
const GATE_DIE_FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function renderGateDie(n) {
  const btn = $('gate-die-btn');
  if (!btn) return;
  btn.innerHTML = '';
  for (let i = 0; i < 9; i++) {
    const s = document.createElement('span');
    s.className = 'pip' + (GATE_DIE_FACES[n].includes(i) ? ' on' : '');
    btn.appendChild(s);
  }
}
function rollGateDie() {
  const btn = $('gate-die-btn');
  const label = $('gate-die-label');
  if (!btn) return;
  btn.classList.remove('rolling'); void btn.offsetWidth; btn.classList.add('rolling');
  let spins = 0;
  const iv = setInterval(() => {
    renderGateDie(1 + Math.floor(Math.random() * 6));
    if (++spins > 5) {
      clearInterval(iv);
      const final = 1 + Math.floor(Math.random() * 6);
      renderGateDie(final);
      if (label) label.innerHTML = 'Kamu dapat <b>' + final + '</b>! Ketuk lagi buat lempar ulang.';
    }
  }, 90);
}
function wireGate() {
  const start = $('gate-start-btn');
  if (start) start.onclick = gateStart;
  const retry = $('gate-retry-btn');
  if (retry) retry.onclick = () => location.reload();
  const mascot = $('gate-mascot-btn');
  if (mascot) mascot.onclick = tapGateMascot;
  const die = $('gate-die-btn');
  if (die) die.onclick = rollGateDie;
  const bgDie = $('gate-bg-die');
  if (bgDie) bgDie.onclick = rollGateDie;
  renderGateDie(5);
  // Loading die face shuffle (420ms, only while the loading view
  // is up — the interval itself is cheap and always on).
  const loadDie = $('gate-load-die');
  if (loadDie) {
    const faces = [5, 3, 6, 2, 4, 1];
    let li = 0;
    setInterval(() => {
      const view = $('gate-view-loading');
      if (!view || !view.classList.contains('active')) return;
      const n = faces[li++ % faces.length];
      loadDie.querySelectorAll('.pip').forEach((p, idx) => {
        p.classList.toggle('on', GATE_DIE_FACES[n].includes(idx));
      });
    }, 420);
  }
}

// Fase 6 (2026-11-07): display identity manifests — mirrors
// game/skins.js (NAME_COLORS / TITLES). The server sends ids only;
// the client maps them here, so a forged id that is not in these
// lists renders as plain default text (never raw server text, never
// a client-built class from an unchecked value).
const NAME_COLORS = [
  { id: 'default', label: 'Default', minLevel: 1 },
  { id: 'merah', label: 'Merah', minLevel: 1 },
  { id: 'biru', label: 'Biru', minLevel: 1 },
  { id: 'hijau', label: 'Hijau', minLevel: 3 },
  { id: 'ungu', label: 'Ungu', minLevel: 3 },
  { id: 'emas', label: 'Emas', minLevel: 5 },
];
const SKIN_TITLES = [
  { id: 'pemula', label: 'Pemula', icon: '🌱', minLevel: 1 },
  { id: 'juara', label: 'Juara', icon: '🏆', achievement: 'first-win', achLabel: 'Menang Pertama' },
  { id: 'veteran', label: 'Veteran', icon: '🎮', achievement: 'games-10', achLabel: 'Sepuluh Game' },
  { id: 'legenda', label: 'Legenda', icon: '⭐', minLevel: 5 },
  { id: 'sultan', label: 'Sultan', icon: '🛍️', achievement: 'first-buy', achLabel: 'Belanja Pertama' },
  { id: 'rajin', label: 'Rajin', icon: '🔥', achievement: 'streak-7', achLabel: 'Streak 7 Hari' },
];
function titleMeta(id) {
  return SKIN_TITLES.find((t) => t.id === id) || null;
}

// Frame fit (v39): per-frame scale + vertical shift from the
// manifest, so every ring hugs the avatar circle. scale/dy come
// from the server snapshot or the local manifest; untrusted values
// fall back to 1 / 0 (no scaling, no shift).
function frameStyle(frame) {
  if (!frame) return '';
  const s = typeof frame.scale === 'number' && Number.isFinite(frame.scale) && frame.scale > 0 && frame.scale <= 2 ? frame.scale : 1;
  const dy = typeof frame.dy === 'number' && Number.isFinite(frame.dy) && frame.dy >= -20 && frame.dy <= 20 ? frame.dy : 0;
  if (s === 1 && dy === 0) return '';
  return ` style="transform:translateY(${dy}%) scale(${s})"`;
}

// Player slot (Sensei, 2026-11-07): circular avatar + frame image on top
// + name EXACTLY below the avatar. Used in the lobby, all four games,
// results/leaderboard and the spectator list.
// p carries the server-resolved avatar/frame objects:
//   avatar: {id, file, tier} | null, frame: {id, file} | null.
// Arona AI keeps her photo (assets/arona.gif — GIF sticker Arona
// dari Pinterest, khusus Arona AI saja, Sensei 7 Nov 2026; latar
// putihnya sudah dibuat transparan supaya menyatu di lingkaran).
// Her slot wears the Arona frame (light-blue rim + dark slate-blue-gray
// background, Sensei 2026-11-08) via the arona-ai class on avatar-wrap.
// No avatar (bots, old
// clients) -> initials in a colored circle. A broken image hides itself
// (global capture-phase error listener below) so a ruined picture
// never shows. Premium avatars get the approved shimmer + aura (no
// floaty, no sparkle, no particle orb).
function avatarInitials(nickname) {
  const t = (nickname || '?').trim();
  return (t.charAt(0) || '?').toUpperCase();
}
function avatarBg(nickname) {
  // Stable pastel background from the name (deterministic, no random).
  const colors = ['#f6d365', '#fbc2eb', '#a6c1ee', '#9fd3a8', '#ffd29d', '#b3a1e0'];
  let h = 0;
  for (const ch of (nickname || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}
function slotNameHtml(p, opts) {
  let name = escapeHtml(p.nickname || '?');
  if (opts.botTag && p.isBot) name += ' (BOT)';
  if (p.isAI) name += ' <span class="ai-badge">[ ai ]</span>';
  if (opts.offlineMark && p.connected === false) name = '○ ' + name;
  return (opts.namePrefix || '') + name + (opts.nameSuffix || '');
}
function playerSlotHTML(p, opts) {
  opts = opts || {};
  const size = opts.size || 'md';
  // Glory avatars (Vivian, f13 — Sensei, 7 Nov 2026) get the same
  // premium treatment: shimmer + aura, no floaty, no sparkle.
  // Supreme (Noir, m18 — Sensei, 23 Dec 2026) is the highest tier:
  // premium treatment plus a stronger blue aura/shimmer and the
  // gentle live breathe/sway (no blink frame, no petals).
  const isSupreme = !!(p.avatar && p.avatar.tier === 'supreme');
  const isPremium = !!(p.avatar && (p.avatar.tier === 'premium' || p.avatar.tier === 'glory' || isSupreme));
  const aura = isPremium ? (AURA_COLORS[p.avatar.id] || '#ffd700') : null;
  const imgSrc = p.isAI ? 'assets/arona.gif' : (p.avatar ? p.avatar.file : null);
  // Live 2D (tier glory): napas + goyang halus + kedip + kelopak.
  // Kedip = crossfade ke frame mata-tertutup (konvensi: file yang sama
  // dengan akhiran -eyes-closed.webp, tercatat di manifest sebagai
  // field blink). Bukan video dan bukan rig Live2D Cubism — video
  // generation tidak tersedia di region ini (403).
  const isGlory = !!(p.avatar && p.avatar.tier === 'glory');
  const blinkSrc = (isGlory && imgSrc) ? imgSrc.replace(/\.webp$/, '-eyes-closed.webp') : null;
  const initials = avatarInitials(p.nickname);
  const bg = avatarBg(p.nickname);
  // Free animal avatars (v39): emoji on their gradient, no image.
  // The gradient comes from the server-resolved manifest entry; a
  // forged bg that is not a linear-gradient falls back to the name color.
  const animalBg = (p.avatar && p.avatar.bg && p.avatar.bg.indexOf('linear-gradient(') === 0) ? p.avatar.bg : bg;
  const inner = (p.avatar && p.avatar.emoji)
    ? `<span class="avatar-emoji" style="background:${animalBg}">${p.avatar.emoji}</span>`
    : imgSrc
      ? `<span class="avatar-initials" style="background:${bg};display:none">${initials}</span>`
        + `<img class="avatar-img" src="${imgSrc}" alt="">`
        + (blinkSrc ? `<img class="avatar-blink-img" src="${blinkSrc}" alt="">` : '')
      : `<span class="avatar-initials" style="background:${bg}">${initials}</span>`;
  const frame = p.frame ? `<img class="frame-img" src="${p.frame.file}" alt=""${frameStyle(p.frame)}>` : '';
  const auraOpen = aura ? `<span class="aura" style="--aura:${aura}">` : '';
  const auraClose = aura ? '</span>' : '';
  // Fase 6: name color + title from the server snapshot — both are
  // allowlist ids, mapped through the local manifests above. An
  // unknown id renders as default (no class, no badge).
  const colorCls = (p.nameColor && p.nameColor !== 'default'
    && NAME_COLORS.some((c) => c.id === p.nameColor))
    ? ' name-color-' + p.nameColor : '';
  const title = titleMeta(p.title);
  // Lobby seat cards are fixed squares designed for avatar + name only
  // (Sensei, 2026-11-07): the title badge adds a third row, so on
  // phones the stacked content is taller than the square and the name
  // line gets clipped at the card's bottom edge (v44). Lobby cards
  // pass noTitle — the title still shows in Me / profile / results.
  const titleHtml = (title && !opts.noTitle)
    ? `<span class="player-title">${title.icon} ${title.label}</span>` : '';
  const petals = isGlory ? '<span class="live2d-petals"><i></i><i></i><i></i></span>' : '';
  // Voice chat: data-pid lets refreshVoiceSeats() find every seat of a
  // player across screens (lobby + in-game) without re-rendering.
  return `<span class="player-slot slot-${size}${isPremium ? ' premium' : ''}${isSupreme ? ' supreme' : ''}" data-pid="${p.id}">`
    + auraOpen
    + `<span class="avatar-wrap${isPremium ? ' premium' : ''}${isGlory ? ' live2d' : ''}${isSupreme ? ' supreme' : ''}${p.isAI ? ' arona-ai' : ''}"><span class="avatar-clip">${inner}`
    + (isPremium ? '<span class="shimmer"></span>' : '')
    + `</span>${frame}</span>`
    + petals
    + auraClose
    + titleHtml
    + `<span class="player-name${colorCls}">${slotNameHtml(p, opts)}</span>`
    + (opts.sub ? `<span class="player-sub">${opts.sub}</span>` : '')
    + '</span>';
}

// A broken avatar/frame image never shows as a ruined picture — the
// avatar falls back to initials, a broken frame just disappears.
// `error` does not bubble, so this listens in the capture phase.
document.addEventListener('error', (e) => {
  const t = e.target;
  if (!t || !t.classList) return;
  if (t.classList.contains('avatar-img')) {
    t.style.display = 'none';
    const init = t.parentElement && t.parentElement.querySelector('.avatar-initials');
    if (init) init.style.display = 'flex';
  } else if (t.classList.contains('avatar-blink-img')) {
    t.remove(); // frame kedip hilang -> avatar biasa tetap tampil
  } else if (t.classList.contains('frame-img')) {
    t.remove();
  }
}, true);

// ---------- profile tab ----------
const AVATAR_KEY = 'cua-avatar';
const BIO_KEY = 'cua-bio';
// Level grows from XP: points carry most weight, wins and games add up.
function levelOf(s) {
  const xp = s.points + s.won * 20 + s.played * 5;
  const level = 1 + Math.floor(Math.sqrt(xp / 60));
  const cur = 60 * (level - 1) * (level - 1);
  const next = 60 * level * level;
  return { xp, level, pct: Math.min(100, Math.round(((xp - cur) / (next - cur)) * 100)) };
}
const MISSION_GAME_NAMES = { ludo: 'Ludo', uno: 'UNO', chess: 'Catur' };
function missionLabel(m) {
  if (m.type === 'play') return 'Main 1 game apa saja';
  if (m.type === 'win') return 'Menang 1 game';
  if (m.type === 'rotate') return `Main 1 game ${MISSION_GAME_NAMES[m.game] || ''}`.trim();
  return 'Misi harian';
}
// Fase 3 (2026-11-07): daily login + missions on the Me screen.
// Display-only: claimedToday, rewardToday and every mission state
// come from the server (S.account); the client never computes dates,
// streaks or rewards. Buttons are fixed-width (see style.css) and
// the status lines keep a minimum height, so a state change never
// shifts the layout. Guests see one login invitation line instead.
function renderDaily() {
  // The home strip + daily card share this refresh: every account
  // render keeps home in sync with Me (renderDaily runs in both
  // renderProfile branches).
  renderHomeStatus();
  const box = $('daily-box');
  if (!S.loggedIn || !S.account) {
    box.classList.add('hidden');
    $('daily-guest-note').classList.remove('hidden');
    return;
  }
  $('daily-guest-note').classList.add('hidden');
  box.classList.remove('hidden');
  const d = S.account.daily || {};
  const btn = $('btn-claim-daily');
  if (d.claimedToday) {
    btn.disabled = true;
    btn.textContent = 'Sudah diklaim ✓';
    $('daily-status').textContent = `Streak ${d.streak || 0} hari — kembali besok ya!`;
  } else {
    btn.disabled = false;
    btn.textContent = `Klaim +${d.rewardToday || 0} Coin`;
    $('daily-status').textContent = `Streak ${d.streak || 0} hari — klaim sebelum 00:00 WIB.`;
  }
  // Home claim button mirrors the Me button (same claimedToday) —
  // one server decision, two buttons, never a second claim flow.
  const homeBtn = $('btn-claim-daily-home');
  if (homeBtn) {
    $('home-daily-reward').textContent = `+${d.rewardToday || 0} Coin`;
    if (d.claimedToday) {
      homeBtn.disabled = true;
      homeBtn.textContent = 'Diklaim ✓';
    } else {
      homeBtn.disabled = false;
      homeBtn.textContent = 'Klaim';
    }
  }
  const list = $('mission-list');
  list.innerHTML = '';
  const missions = (S.account.missions && S.account.missions.list) || [];
  for (const m of missions) {
    const row = document.createElement('div');
    row.className = 'mission-row';
    const name = document.createElement('span');
    name.className = 'mission-name';
    name.textContent = missionLabel(m);
    const prog = document.createElement('span');
    prog.className = 'mission-prog';
    prog.textContent = `${m.progress || 0}/${m.target || 1}`;
    const b = document.createElement('button');
    b.className = 'btn small mission-claim-btn' + (m.claimed ? '' : ' primary');
    b.disabled = !m.done || m.claimed;
    b.textContent = m.claimed ? 'Diklaim ✓' : (m.done ? 'Klaim +100' : 'Belum selesai');
    b.onclick = () => {
      b.disabled = true;
      send('claim_mission', { missionId: m.id });
      setTimeout(() => renderProfile(), 1500);
    };
    row.append(name, prog, b);
    list.appendChild(row);
  }
  $('mission-bonus-note').textContent =
    (S.account.missions && S.account.missions.bonusClaimed)
      ? 'Bonus clear semua misi sudah diklaim (+200 Coin).'
      : 'Selesaikan ketiganya untuk bonus +200 Coin!';
  // Fase 5: spin gratis — state tombol dari server (S.account.spin).
  // Animasi angka yang sedang jalan dibiarkan; render ulang setelah
  // balasan spin masuk akan menimpa teks hasil dengan hadiah asli.
  const spinBtn = $('btn-spin');
  const spinRes = $('spin-result');
  if (S.account.spin && S.account.spin.usedToday) {
    stopSpinAnim();
    spinBtn.disabled = true;
    spinBtn.textContent = 'Sudah dipakai ✓';
    spinRes.textContent = 'Sudah dipakai hari ini — kembali besok ya!';
  } else {
    spinBtn.disabled = false;
    spinBtn.textContent = 'Putar';
    if (!spinAnim) spinRes.textContent = '';
  }
}
// Fase 5 (2026-11-07): achievement + leaderboard mingguan + spin di
// layar Me. Tampilan saja: daftar achievement + hadiah spin + ranking
// semuanya datang dari server; klien tidak pernah menghitung angka
// hadiah, tanggal, atau peringkat sendiri.
const ACHIEVEMENTS = [
  { id: 'first-win', icon: '🏆', name: 'Menang Pertama', desc: 'Menang 1 game' },
  { id: 'win-5', icon: '🥇', name: 'Lima Kemenangan', desc: 'Menang 5 game' },
  { id: 'games-10', icon: '🎮', name: 'Sepuluh Game', desc: 'Main 10 game' },
  { id: 'first-buy', icon: '🛍️', name: 'Belanja Pertama', desc: 'Beli 1 item di toko' },
  { id: 'streak-7', icon: '🔥', name: 'Streak 7 Hari', desc: 'Login 7 hari berturut-turut' },
  { id: 'level-5', icon: '⭐', name: 'Level 5', desc: 'Capai Level 5' },
];
// Achievement list (Me screen). The unlocked ids come from the server
// (S.account.achievements); the names/descs below mirror
// game/achievements.js. Guests see the same list all locked, plus the
// login invitation line — no error, no change to their game flow.
function renderAchievements() {
  const list = $('achievement-list');
  list.innerHTML = '';
  const owned = (S.loggedIn && S.account && Array.isArray(S.account.achievements))
    ? S.account.achievements : [];
  for (const a of ACHIEVEMENTS) {
    const has = owned.includes(a.id);
    const row = document.createElement('div');
    row.className = 'ach-row' + (has ? '' : ' ach-locked');
    const icon = document.createElement('span');
    icon.className = 'ach-icon';
    icon.textContent = has ? a.icon : '🔒';
    const name = document.createElement('span');
    name.className = 'mission-name';
    name.textContent = `${a.name} — ${a.desc}`;
    const badge = document.createElement('span');
    badge.className = 'ach-badge';
    badge.textContent = has ? '+100 ✓' : '+100';
    row.append(icon, name, badge);
    list.appendChild(row);
  }
  $('achievement-guest-note').classList.toggle('hidden', !!(S.loggedIn && S.account));
}
// Weekly leaderboard (Me screen). Public data (nickname + level +
// weekly XP only) — guests see it too. The server computes the
// ranking; the client only renders it. Refresh is throttled to one
// request per minute unless forced (tap Refresh).
function requestLeaderboard(force) {
  const nowMs = Date.now();
  if (!force && S._lbAt && nowMs - S._lbAt < 60000) return;
  S._lbAt = nowMs;
  send('leaderboard', {});
}
function renderLeaderboard() {
  const lb = S.leaderboard;
  const list = $('leaderboard-list');
  if (!lb || !Array.isArray(lb.rows)) {
    list.innerHTML = '<p class="muted">Memuat peringkat…</p>';
    $('leaderboard-mine').textContent = '';
    return;
  }
  $('leaderboard-week').textContent = lb.weekId ? `Minggu ${lb.weekId}` : '';
  list.innerHTML = '';
  if (lb.rows.length === 0) {
    list.innerHTML = '<p class="muted">Belum ada yang main minggu ini — jadilah yang pertama!</p>';
  }
  lb.rows.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'lb-row';
    const rank = document.createElement('span');
    rank.className = 'lb-rank';
    rank.textContent = `#${i + 1}`;
    const name = document.createElement('span');
    name.className = 'mission-name';
    name.textContent = r.nickname;
    const meta = document.createElement('span');
    meta.className = 'lb-meta';
    meta.textContent = `Lv ${r.level} · ${r.weeklyXp} XP`;
    row.append(rank, name, meta);
    list.appendChild(row);
  });
  $('leaderboard-mine').textContent = lb.myRank
    ? `Peringkatmu: #${lb.myRank} (${lb.myWeeklyXp} XP minggu ini)`
    : (S.loggedIn ? 'Main game minggu ini untuk masuk peringkat!' : 'Masuk dengan Google untuk melihat peringkatmu.');
}
// Spin animation (display only): cycles prize values while waiting
// for the server's reply. The number finally shown ALWAYS comes from
// the server's 'account' message (spinPrize), never from this cycle.
let spinAnim = null;
function startSpinAnim() {
  stopSpinAnim();
  const vals = [20, 30, 50, 100, 200];
  let i = 0;
  spinAnim = setInterval(() => {
    $('spin-result').textContent = `🎡 ${vals[i++ % vals.length]} Coin…`;
  }, 90);
}
function stopSpinAnim() {
  if (spinAnim) { clearInterval(spinAnim); spinAnim = null; }
}
// Fase 6 (2026-11-07): name color + title picker on the Me screen.
// Display state comes from the server (S.account: nameColor, title,
// level, achievements); the unlock rule mirrors game/skins.js.
// Guests see the login note with the pickers hidden — their game
// flow does not change. A tap sends BOTH current values via
// set_skins; the server re-validates the unlock before storing or
// broadcasting anything.
function skinTitleUnlocked(t) {
  if (!S.account) return false;
  if (t.minLevel && S.account.level < t.minLevel) return false;
  if (t.achievement && !(S.account.achievements || []).includes(t.achievement)) return false;
  return true;
}
function renderSkins() {
  const guest = !!(S.loggedIn && S.account);
  $('skin-guest-note').classList.toggle('hidden', guest);
  $('skin-box').classList.toggle('hidden', !guest);
  if (!guest) return;
  const curColor = S.account.nameColor || 'default';
  const curTitle = S.account.title || null;
  const colorLabel = (NAME_COLORS.find((c) => c.id === curColor) || {}).label || curColor;
  const colorRow = $('name-color-row');
  colorRow.innerHTML = '';
  for (const c of NAME_COLORS) {
    const unlocked = (S.account.level || 1) >= c.minLevel;
    const b = document.createElement('button');
    b.className = 'skin-swatch name-color-' + c.id + (curColor === c.id ? ' active' : '');
    b.textContent = c.label;
    b.disabled = !unlocked;
    b.title = unlocked ? c.label : `Terbuka di Level ${c.minLevel}`;
    b.onclick = () => send('set_skins', { nameColor: c.id, title: curTitle });
    colorRow.appendChild(b);
  }
  const titleRow = $('title-row');
  titleRow.innerHTML = '';
  for (const t of SKIN_TITLES) {
    const unlocked = skinTitleUnlocked(t);
    const b = document.createElement('button');
    b.className = 'skin-title-btn' + (curTitle === t.id ? ' active' : '');
    b.disabled = !unlocked;
    b.textContent = unlocked ? `${t.icon} ${t.label}` : `🔒 ${t.label}`;
    b.title = unlocked ? t.label
      : (t.achievement ? `Raih achievement "${t.achLabel}" dulu` : `Terbuka di Level ${t.minLevel}`);
    b.onclick = () => send('set_skins', { nameColor: curColor, title: t.id });
    titleRow.appendChild(b);
  }
  const none = document.createElement('button');
  none.className = 'skin-title-btn' + (!curTitle ? ' active' : '');
  none.textContent = 'Tanpa gelar';
  none.onclick = () => send('set_skins', { nameColor: curColor, title: null });
  titleRow.appendChild(none);
  $('skin-status').textContent = curTitle
    ? `Tampilanmu: ${(titleMeta(curTitle) || {}).label || curTitle} · warna ${colorLabel}`
    : `Warna namamu: ${colorLabel}`;
}

function renderProfile() {
  const s = loadLocalStats();
  // BUG #7 (2026-11-07): start the catalog + image warm-up as soon as
  // Me opens (cheap no-op once loaded) — the shop lives one tap away,
  // so its images are cached by the time the user opens it.
  loadCosmetics();
  // Profile avatar button: the chosen avatar image + frame overlay
  // (initials while the catalog loads, then re-rendered once it lands).
  const av = $('profile-avatar');
  // Profile card (Sensei 2026-12-27): equipped card artwork replaces
  // the default gradient banner; no card = banner lama.
  const banner = $('pf-banner');
  if (banner) {
    const cmeta = getCardId() ? cardMeta(getCardId()) : null;
    banner.style.backgroundImage = cmeta ? `url("assets/cards/${cmeta.file}")` : '';
    banner.classList.toggle('has-card', !!cmeta);
  }
  const meta = avatarMeta(getAvatarId());
  const fmeta = getFrameId() ? frameMeta(getFrameId()) : null;
  if (meta) {
    const frameHtml = fmeta ? `<img class="frame-img" src="assets/frames/${fmeta.file}" alt=""${frameStyle(fmeta)}>` : '';
    av.innerHTML = meta.emoji
      ? `<span class="avatar-emoji" style="background:${meta.bg || ''}">${meta.emoji}</span>${frameHtml}`
      : `<img class="avatar-img" src="assets/avatars/${meta.file}" alt="">${frameHtml}`;
    av.style.background = meta.emoji ? (meta.bg || '') : '';
  } else {
    av.textContent = avatarInitials(currentNick());
    av.style.background = avatarBg(currentNick());
    if (!COSMETICS.done) {
      loadCosmetics().then(() => { renderProfile(); renderAvatarPicker(); renderFramePicker(); });
    }
  }
  $('profile-name').textContent = currentNick() || 'Tamu';
  // Fase 6: the profile name wears the account's chosen color
  // (allowlist class only; guests keep the default ink).
  const profileName = $('profile-name');
  profileName.className = 'pf-name'
    + ((S.loggedIn && S.account && S.account.nameColor && S.account.nameColor !== 'default'
      && NAME_COLORS.some((c) => c.id === S.account.nameColor))
      ? ' name-color-' + S.account.nameColor : '');
  const lv = levelOf(s);
  // Logged in (Fase 1): the server account is the source of truth —
  // guests keep the local numbers above. Streak comes from the
  // account (daily.streak); guests have no streak tracked, so the
  // row stays hidden for them instead of showing a fake 0.
  if (S.loggedIn && S.account) {
    $('profile-level').textContent = S.account.level;
    $('profile-coins').textContent = (S.account.coins || 0).toLocaleString('id-ID');
    $('profile-streak').textContent = S.account.streak;
    $('pf-stat-played').textContent = S.account.stats.played;
    $('pf-stat-won').textContent = S.account.stats.won;
    // v40: gelar tampil sebagai badge di samping nama (bukan hanya
    // di baris status skin).
    const titleBadge = $('profile-title-badge');
    const tmeta = S.account.title ? titleMeta(S.account.title) : null;
    if (tmeta) { titleBadge.textContent = `${tmeta.icon} ${tmeta.label}`; titleBadge.classList.remove('hidden'); }
    else titleBadge.classList.add('hidden');
    $('xp-bar').style.width = Math.min(100, Math.round(((S.account.xp % 500) / 500) * 100)) + '%';
    $('profile-substats').textContent =
      `Level ${S.account.level} — ${S.account.xp % 500}/500 XP · ${S.account.stats.played} main · ${S.account.stats.won} menang`;
    $('profile-nick-input').value = currentNick();
    const bio = $('profile-bio');
    if (document.activeElement !== bio) {
      try { bio.value = localStorage.getItem(BIO_KEY) || ''; } catch { bio.value = ''; }
    }
    renderDaily();
    renderAchievements();
    renderSkins();
    requestLeaderboard();
    requestTournamentHistory();
    return;
  }
  $('profile-level').textContent = lv.level;
  $('profile-coins').textContent = '0'; // guests always see 0, never "—"
  $('profile-streak').textContent = '0'; // tamu: streak tidak dilacak
  $('pf-stat-played').textContent = s.played;
  $('pf-stat-won').textContent = s.won;
  $('profile-title-badge').classList.add('hidden');
  $('xp-bar').style.width = lv.pct + '%';
  $('profile-substats').textContent =
    `${s.played} main · ${s.won} menang · ${lv.xp} XP menuju level ${lv.level + 1}`;
  renderSkins(); // tamu: hanya baris ajakan login, picker disembunyikan
  $('profile-nick-input').value = currentNick();
  const bio = $('profile-bio');
  if (document.activeElement !== bio) {
    try { bio.value = localStorage.getItem(BIO_KEY) || ''; } catch { bio.value = ''; }
  }
  renderDaily();
  renderAchievements();
  requestLeaderboard();
  renderTournamentHistory(); // tamu: baris ajakan login, tanpa request
}
// Avatar picker (v39): two sections — free animals, then anime.
// A tap only STAGES a choice (highlighted); nothing applies until
// "Simpan Avatar" is pressed, so an unsaved pick never leaks to
// the board or lobby.
let stagedAvatarId = null; // null = follow the saved avatar
function renderAvatarPicker() {
  const box = $('avatar-picker');
  box.innerHTML = '';
  const cur = stagedAvatarId !== null ? stagedAvatarId : getAvatarId();
  const owned = ownedAvatarIds();
  renderAvatarSection(box, owned.filter((id) => (avatarMeta(id) || {}).emoji), '🐾 Hewan — Gratis', cur);
  renderAvatarSection(box, owned.filter((id) => !(avatarMeta(id) || {}).emoji), '🎨 Anime', cur);
  const saveBtn = $('btn-save-avatar');
  if (saveBtn) saveBtn.disabled = !(stagedAvatarId !== null && stagedAvatarId !== getAvatarId());
  // v40 (2026-11-07): schedule the post-load re-render whenever
  // the catalog is still loading — not only when nothing rendered.
  // The Anime section can already render with just the starter m1
  // before the manifest lands (box non-empty), so the old
  // "only when empty" guard never fired and the animal section
  // never appeared after a slow manifest fetch.
  if (!COSMETICS.done) {
    loadCosmetics().then(() => { renderAvatarPicker(); renderFramePicker(); });
  }
  if (!box.children.length) {
    box.innerHTML = '<p class="muted">Memuat avatar…</p>';
  }
  renderPickerPreview();
}
function renderAvatarSection(box, ids, label, cur) {
  const shown = ids.map((id) => avatarMeta(id)).filter(Boolean);
  if (!shown.length) return;
  const h = document.createElement('div');
  h.className = 'picker-section-label';
  h.textContent = label;
  box.appendChild(h);
  const grid = document.createElement('div');
  grid.className = 'picker-grid';
  for (const meta of shown) {
    const b = document.createElement('button');
    b.className = 'avatar-pick' + (meta.id === cur ? ' active' : '');
    b.title = meta.name + (['premium', 'glory', 'supreme'].includes(meta.tier) ? ' · ' + tierLabel(meta.tier) : '');
    b.innerHTML = '<span class="pick-thumb">' + (meta.emoji
      ? `<span class="avatar-emoji" style="background:${meta.bg || ''}">${meta.emoji}</span>`
      : `<img loading="lazy" decoding="async" src="assets/avatars/${meta.file}" alt="${escapeHtml(meta.name)}">`) + '</span>';
    b.onclick = () => { stagedAvatarId = meta.id; renderAvatarPicker(); };
    grid.appendChild(b);
  }
  box.appendChild(grid);
}
// Confirm the staged avatar: only now does it apply (localStorage
// for guests, re-hello when logged in so the room sees it too).
function saveAvatarPick() {
  if (stagedAvatarId === null || stagedAvatarId === getAvatarId()) return;
  const id = stagedAvatarId;
  // Local write + picker close only after the user confirms (a
  // save burns the nickname's 1-hour cooldown, so it must never
  // happen on a misclick). On Batal the picker stays open with
  // the staged choice discarded by the revert in sendProfileUpdate.
  const apply = () => {
    setAvatarId(id);
    stagedAvatarId = null;
    renderProfile(); renderAvatarPicker();
    if (S.helloSent) sendHello();
    closePicker(true);
    toast('Avatar tersimpan ✓');
  };
  if (!sendProfileUpdate({ avatar: id }, { confirm: true, onConfirmed: apply })) apply();
}
// Frame picker: owned frames only, each previewed on the current avatar
// ("Tanpa bingkai" first). Paid frames appear here only after purchase.
// Like the avatar picker, a tap only stages; "Simpan Bingkai" applies
// it. The preview base follows the staged avatar, so the frame is
// previewed on the avatar about to be picked.
let stagedFrameId = null; // null = follow the saved frame
function renderFramePicker() {
  const box = $('frame-picker');
  box.innerHTML = '';
  const cur = stagedFrameId !== null ? stagedFrameId : getFrameId();
  const ameta = avatarMeta(stagedAvatarId !== null ? stagedAvatarId : getAvatarId());
  const avBase = avatarBaseHtml(ameta);
  const grid = document.createElement('div');
  grid.className = 'picker-grid';
  const none = document.createElement('button');
  none.className = 'avatar-pick frame-pick' + (cur === '' ? ' active' : '');
  none.title = 'Tanpa bingkai';
  none.innerHTML = avBase ? '<span class="pick-thumb">' + avBase + '</span>' : '<span class="frame-none">—</span>';
  none.onclick = () => { stagedFrameId = ''; renderFramePicker(); };
  grid.appendChild(none);
  for (const id of ownedFrameIds()) {
    const meta = frameMeta(id);
    if (!meta) continue;
    const b = document.createElement('button');
    b.className = 'avatar-pick frame-pick' + (id === cur ? ' active' : '');
    b.title = meta.name + (meta.tier === 'free' ? ' · Gratis' : ` · ${meta.price} coin`);
    b.innerHTML = '<span class="pick-thumb">' + avBase
      + `<img loading="lazy" decoding="async" class="frame-img" src="assets/frames/${meta.file}" alt="${escapeHtml(meta.name)}"${frameStyle(meta)}>` + '</span>';
    b.onclick = () => { stagedFrameId = id; renderFramePicker(); };
    grid.appendChild(b);
  }
  box.appendChild(grid);
  const saveBtn = $('btn-save-frame');
  if (saveBtn) saveBtn.disabled = !(stagedFrameId !== null && stagedFrameId !== getFrameId());
  if (grid.children.length <= 1 && !COSMETICS.done) {
    loadCosmetics().then(() => { renderAvatarPicker(); renderFramePicker(); });
  }
  renderPickerPreview();
}
// The avatar base (image or animal emoji) under a frame preview.
function avatarBaseHtml(ameta) {
  if (!ameta) return '';
  if (ameta.emoji) return `<span class="avatar-emoji" style="background:${ameta.bg || ''}">${ameta.emoji}</span>`;
  return `<img src="assets/avatars/${ameta.file}" alt="">`;
}
// Confirm the staged frame: only now does it apply.
function saveFramePick() {
  if (stagedFrameId === null || stagedFrameId === getFrameId()) return;
  const id = stagedFrameId;
  const apply = () => {
    setFrameId(id);
    stagedFrameId = null;
    renderProfile(); renderFramePicker();
    if (S.helloSent) sendHello();
    closePicker(true);
    toast('Bingkai tersimpan ✓');
  };
  if (!sendProfileUpdate({ frame: id }, { confirm: true, onConfirmed: apply })) apply();
}
// ---------- v40: menu klik-avatar + picker modal HoYoLAB ----------
// Me/Profile tabs (Sensei 7 Nov 15:16): Profil / Achievement /
// Peringkat — semua fitur lama, hanya dikelompokkan. Tab aktif
// bertahan saat renderProfile jalan (render tidak menyentuh tab).
function showPfTab(name) {
  for (const b of document.querySelectorAll('.pf-tab')) {
    b.classList.toggle('active', b.dataset.pftab === name);
  }
  for (const p of document.querySelectorAll('.pf-tab-panel')) {
    p.classList.toggle('hidden', p.id !== 'pf-tab-' + name);
  }
}
function initProfileTabs() {
  for (const b of document.querySelectorAll('.pf-tab')) {
    b.onclick = () => showPfTab(b.dataset.pftab);
  }
}
// Ketuk avatar di Me -> menu pilihan (Avatar / Bingkai). Opsi
// dibuka di modal bersama (#modal); pilihannya membuka picker modal.
function openAvatarMenu() {
  showModal('Ubah Foto Profil',
    '<div class="avatar-menu">'
    + '<button class="avatar-menu-opt" data-kind="avatar"><span class="menu-ic">🖼️</span><span>Avatar<small>Pilih avatar kamu — hewan gratis &amp; anime</small></span></button>'
    + '<button class="avatar-menu-opt" data-kind="frame"><span class="menu-ic">🖼️</span><span>Bingkai<small>Pilih bingkai avatar kamu</small></span></button>'
    + '</div>',
    [{ label: 'Batal', cls: 'secondary' }]);
  document.querySelectorAll('#modal-body .avatar-menu-opt').forEach((b) => {
    b.onclick = () => { hideModal(); openPicker(b.dataset.kind); };
  });
}
// Which picker the modal shows ('avatar' | 'frame').
let pickerKind = null;
function openPicker(kind) {
  pickerKind = kind;
  $('picker-title').textContent = kind === 'frame' ? 'Ganti Bingkai Avatar' : 'Ganti Avatar';
  $('avatar-picker').classList.toggle('hidden', kind !== 'avatar');
  $('frame-picker').classList.toggle('hidden', kind !== 'frame');
  $('btn-save-avatar').classList.toggle('hidden', kind !== 'avatar');
  $('btn-save-frame').classList.toggle('hidden', kind !== 'frame');
  renderAvatarPicker();
  renderFramePicker();
  renderPickerPreview();
  $('picker-modal').classList.remove('hidden');
}
// Close the picker modal. Without Save = cancel: the staged choice
// is discarded, nothing changes. After a Save the staged ids are
// already null, so the reset below is a no-op.
function closePicker(saved) {
  $('picker-modal').classList.add('hidden');
  if (!saved) {
    stagedAvatarId = null;
    stagedFrameId = null;
    renderAvatarPicker();
    renderFramePicker();
    renderProfile();
  }
  pickerKind = null;
}
// Big preview on top of the picker (ala HoYoLAB): the staged avatar
// with the staged frame, large and clear. Detail line under it names
// the staged item (tier + price + owned state).
function pickerDetailText() {
  if (pickerKind === 'frame') {
    const cur = stagedFrameId !== null ? stagedFrameId : getFrameId();
    if (!cur) return 'Tanpa bingkai — avatar tampil polos.';
    const m = frameMeta(cur);
    if (!m) return '';
    // Free tier already says "Gratis" — don't repeat the price segment.
    const price = m.price > 0 ? m.price.toLocaleString('id-ID') + ' Coin' : null;
    return [m.name, tierLabel(m.tier), price, 'Dimiliki'].filter(Boolean).join(' · ');
  }
  const cur = stagedAvatarId !== null ? stagedAvatarId : getAvatarId();
  const m = avatarMeta(cur);
  if (!m) return '';
  const price = m.emoji ? null : (m.price > 0 ? m.price.toLocaleString('id-ID') + ' Coin' : null);
  return [m.name, tierLabel(m.tier), price, 'Dimiliki'].filter(Boolean).join(' · ');
}
function renderPickerPreview() {
  const box = $('picker-preview');
  if (!box) return;
  const avId = stagedAvatarId !== null ? stagedAvatarId : getAvatarId();
  const frId = stagedFrameId !== null ? stagedFrameId : getFrameId();
  const ameta = avatarMeta(avId);
  const fmeta = frId ? frameMeta(frId) : null;
  const avHtml = ameta
    ? (ameta.emoji
      ? `<span class="avatar-emoji" style="background:${ameta.bg || ''}">${ameta.emoji}</span>`
      : `<img class="avatar-img" src="assets/avatars/${ameta.file}" alt="">`)
    : `<span class="avatar-initials">${avatarInitials(currentNick())}</span>`;
  const frHtml = fmeta ? `<img class="frame-img" src="assets/frames/${fmeta.file}" alt=""${frameStyle(fmeta)}>` : '';
  box.innerHTML = `<span class="avatar-big">${avHtml}${frHtml}</span>`;
  const detail = $('picker-detail');
  if (detail) detail.textContent = pickerDetailText();
}
// ---------- shop (Fase 4, 2026-11-07) ----------
// Gallery of all AVAILABLE avatars + frames (unlike the picker, which shows
// only owned items). Entries with available:false are assets only —
// they never appear here (Sensei, 7 Nov 2026: 12 avatar premium baru
// m7-m12/f7-f12 menunggu debut toko). Prices here are DISPLAY ONLY, from the asset
// manifests; the server charges its own manifest price and never
// reads a price from the client. Buy buttons are fixed-width with
// tabular figures, so a balance change never shifts the layout
// (anti layout-shift, v31/v32).
function shopItemName(kind, id) {
  const meta = kind === 'avatar' ? avatarMeta(id) : kind === 'frame' ? frameMeta(id) : cardMeta(id);
  return meta ? meta.name : id;
}
function tierLabel(tier) {
  return { standard: 'Standar', premium: 'Premium', basic: 'Basic', glory: 'Glory', supreme: 'SUPREME', free: 'Gratis' }[tier] || tier || '';
}
let shopReturnScreen = 'screen-profile';
function openShop(fromScreen) {
  shopReturnScreen = fromScreen === 'screen-landing' ? 'screen-landing' : 'screen-profile';
  $('btn-back-shop').title = shopReturnScreen === 'screen-landing'
    ? 'Kembali ke menu utama' : 'Kembali ke Me';
  showScreen('screen-shop');
  renderShop();
}
function renderShop() {
  const coinsEl = $('shop-coins');
  if (S.loggedIn && S.account) {
    coinsEl.textContent = (S.account.coins || 0).toLocaleString('id-ID');
    $('shop-guest-note').classList.add('hidden');
    $('btn-shop-login').classList.add('hidden');
  } else {
    coinsEl.textContent = '—';
    $('shop-guest-note').classList.remove('hidden');
    $('btn-shop-login').classList.remove('hidden');
  }
  if (!COSMETICS.done) {
    $('shop-loading').classList.remove('hidden');
    $('shop-content').classList.add('hidden');
    loadCosmetics().then(() => renderShop());
    return;
  }
  $('shop-loading').classList.add('hidden');
  $('shop-content').classList.remove('hidden');
  // P0: render hanya tab aktif; tab lain dirender saat diketuk.
  renderShopGrid(shopTab, $(shopTab === 'avatar' ? 'shop-avatars' : shopTab === 'frame' ? 'shop-frames' : 'shop-cards'),
    shopTab === 'avatar' ? (COSMETICS.avatars || []) : shopTab === 'frame' ? (COSMETICS.frames || []) : (COSMETICS.cards || []));
  applyShopTab();
}
// Shop kind tabs (Sensei 2026-12-27): Avatar / Bingkai / Card are
// separate shelves; grouping + rarity order lives inside each shelf.
let shopTab = 'avatar';
function applyShopTab() {
  for (const kind of ['avatar', 'frame', 'card']) {
    const tab = $('shop-tab-' + kind);
    const grid = $(kind === 'avatar' ? 'shop-avatars' : kind === 'frame' ? 'shop-frames' : 'shop-cards');
    if (tab) tab.classList.toggle('active', shopTab === kind);
    if (grid) grid.classList.toggle('hidden', shopTab !== kind);
  }
}
// Password-locked purchase (Sensei 2026-12-17, avatar Rin;
// 2026-12-23, avatar Noir): tapping
// Beli opens this prompt first; the typed password rides along with
// buy_item and is verified server-side (game/shop.js). A wrong
// password comes back as a generic error toast and no coins move.
// The value is never stored client-side.
function openPasswordBuy(kind, meta, charge) {
  showModal(`Beli ${meta.name}`,
    `<p class="muted">Avatar ini terkunci password. Masukkan password untuk membeli seharga ${charge.toLocaleString('id-ID')} Coin.</p>`
    + '<input id="shop-password-input" type="password" inputmode="numeric" autocomplete="off" placeholder="Password" style="width:100%;padding:12px;font-size:16px;font-family:inherit;border:2px solid #dfe6f2;border-radius:var(--radius-md);box-sizing:border-box;text-align:center;letter-spacing:4px">',
    [
      { label: 'Batal', cls: 'secondary' },
      {
        label: 'Beli', cls: 'primary',
        onClick: () => {
          const input = $('shop-password-input');
          const password = input ? input.value : '';
          send('buy_item', { kind, id: meta.id, password });
          setTimeout(() => renderShop(), 1500);
        },
      },
    ], 'confirm');
  const input = $('shop-password-input');
  if (input) {
    input.focus();
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const actions = $('modal-actions');
      const buyBtn = actions && actions.children[actions.children.length - 1];
      if (buyBtn) buyBtn.click();
    });
  }
}
// Shop grouping (Sensei 2026-12-27): theme sections (Hewan, Chibi
// Tidur, Event, ...) ordered from normal to highest rarity; inside
// a section items sort by tier rank then price.
const SHOP_TIER_RANK = { free: 0, standard: 1, basic: 1, premium: 2, glory: 3, supreme: 4 };
function shopSection(kind, meta) {
  if (meta.tier === 'free') return [0, '🎁 Gratis'];
  if (meta.pack === 'Furr Pack') return [1, '🐾 Hewan — Furr Pack'];
  if (meta.pack === 'Chibi Tidur') return [2, '🌙 Chibi Tidur'];
  if (kind === 'frame' && typeof meta.id === 'string' && meta.id.startsWith('event-')) return [3, '🎉 Event'];
  if (meta.pack === 'Noir Supreme') return [8, '🖤 Eksklusif Noir'];
  if (meta.tier === 'premium') return [5, '💎 Premium'];
  if (meta.tier === 'glory') return [6, '👑 Glory'];
  if (meta.tier === 'supreme') return [7, '🖤 Supreme'];
  return [4, kind === 'avatar' ? '✨ Anime Standar' : '🎨 Standar'];
}
function renderShopGrid(kind, box, items) {
  box.innerHTML = '';
  const owned = kind === 'avatar' ? ownedAvatarIds() : kind === 'frame' ? ownedFrameIds() : ownedCardIds();
  const active = kind === 'avatar' ? getAvatarId() : kind === 'frame' ? getFrameId() : getCardId();
  const coins = (S.loggedIn && S.account) ? (S.account.coins || 0) : 0;
  const ameta = avatarMeta(getAvatarId());
  const avBase = avatarBaseHtml(ameta);
  const sorted = [...items].sort((a, b) =>
    shopSection(kind, a)[0] - shopSection(kind, b)[0]
    || (SHOP_TIER_RANK[a.tier] ?? 1) - (SHOP_TIER_RANK[b.tier] ?? 1)
    || (a.price || 0) - (b.price || 0)
    || String(a.name).localeCompare(String(b.name)));
  let curSection = null;
  for (const meta of sorted) {
    if (kind === 'avatar' && meta.emoji) continue; // animals are free, never sold
    // 2026-11-09 (Sensei): unreleased items (available:false) are
    // SHOWN as locked "Segera Hadir" previews instead of hidden —
    // players can see what's coming, but cannot buy (the server
    // still rejects: itemPrice is null for them). An account that
    // already owns one (gifted pre-debut) can still wear it via
    // "Pakai", exactly like any owned item.
    // 2026-12-17 (Sensei): the 12 premium avatars are released;
    // Vivian is available but buyable:false — shown as an exclusive
    // that is never sold (server refuses buy_item for her), while a
    // gifted owner still gets "Pakai" like any owned item.
    const locked = meta.available === false;
    const exclusive = meta.buyable === false;
    const price = Number.isFinite(meta.price) ? meta.price : 0;
    // Furr Pack (2026-11-08, Sensei): a valid salePrice below the list
    // price is what the player pays; the list price shows struck
    // through with a discount badge. The server charges itemPrice,
    // which applies the same rule — this display never decides it.
    const sale = Number.isFinite(meta.salePrice) && meta.salePrice >= 0 && meta.salePrice < price ? meta.salePrice : null;
    const charge = sale !== null ? sale : price;
    const card = document.createElement('div');
    card.className = 'shop-card' + (locked || exclusive ? ' is-locked' : '')
      + (meta.tier === 'supreme' ? ' is-supreme' : '');
    const thumb = document.createElement('div');
    thumb.className = 'shop-thumb';
    // Frame cards preview the frame over the current avatar, like the
    // picker does; avatar cards show the avatar itself.
    thumb.innerHTML = kind === 'avatar'
      ? `<img loading="lazy" decoding="async" src="assets/avatars/${meta.file}" alt="${escapeHtml(meta.name)}">`
      : kind === 'card'
        ? `<img loading="lazy" decoding="async" class="card-thumb-img" src="assets/cards/${meta.file}" alt="${escapeHtml(meta.name)}">`
        : avBase + `<img loading="lazy" decoding="async" class="frame-img" src="assets/frames/${meta.file}" alt="${escapeHtml(meta.name)}"${frameStyle(meta)}>`;
    const name = document.createElement('div');
    name.className = 'shop-name';
    name.textContent = meta.name;
    const tier = document.createElement('div');
    tier.className = 'shop-tier muted' + (meta.tier === 'supreme' ? ' shop-tier-supreme' : '');
    tier.textContent = tierLabel(meta.tier) + (meta.pack ? ' · ' + meta.pack : '');
    const priceEl = document.createElement('div');
    priceEl.className = 'shop-price';
    if (sale !== null) {
      const pct = Math.round((1 - sale / price) * 100);
      priceEl.innerHTML = `<s class="muted">${price.toLocaleString('id-ID')}</s> ${sale.toLocaleString('id-ID')} Coin <span style="background:#ff2d55;color:#fff;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:800">-${pct}%</span>`;
    } else {
      priceEl.textContent = price > 0 ? `${price.toLocaleString('id-ID')} Coin` : 'Gratis';
    }
    const btn = document.createElement('button');
    btn.className = 'btn small shop-buy-btn';
    const isOwned = owned.includes(meta.id);
    if (isOwned && meta.id === active) {
      btn.disabled = true;
      btn.textContent = 'Dipakai ✓';
    } else if (isOwned) {
      btn.classList.add('secondary');
      btn.textContent = 'Pakai';
      btn.onclick = () => {
        // Sync with the Me/Profile picker (Sensei, 2026-11-08):
        // wearing from the shop goes through set_profile exactly
        // like a picker save — "Yakin?" confirm + the same 1-hour
        // per-field cooldown. The stamp lives on the account, so
        // the shop and the main menu share it: wearing here locks
        // the same field in the menu for 1 hour, and vice versa.
        const field = kind === 'avatar' ? { avatar: meta.id } : kind === 'frame' ? { frame: meta.id } : { card: meta.id };
        const apply = () => {
          if (kind === 'avatar') setAvatarId(meta.id);
          else if (kind === 'frame') setFrameId(meta.id);
          else setCardId(meta.id);
          renderProfile(); renderAvatarPicker(); renderFramePicker(); renderShop();
          if (S.helloSent && kind !== 'card') sendHello();
          toast(kind === 'avatar' ? 'Avatar tersimpan ✓' : kind === 'frame' ? 'Bingkai tersimpan ✓' : 'Card tersimpan ✓');
        };
        if (!sendProfileUpdate(field, { confirm: true, onConfirmed: apply })) apply();
      };
    } else if (exclusive) {
      // Released exclusive (Vivian): visible, never sold — no buy
      // handler at all. The server enforces the same (buyable:false
      // makes itemPrice null), so a forged buy_item is refused too.
      btn.disabled = true;
      btn.textContent = 'Eksklusif — tidak dijual';
    } else if (locked) {
      // Unreleased: visible preview, not for sale yet — the button
      // stays disabled even for a logged-in player with enough coin.
      // (The server enforces the same: itemPrice is null for it.)
      btn.disabled = true;
      btn.textContent = 'Segera Hadir';
    } else if (!S.loggedIn || !S.account) {
      btn.disabled = true;
      btn.textContent = 'Masuk untuk membeli';
    } else if (coins < charge) {
      btn.disabled = true;
      btn.textContent = 'Coin tidak cukup';
    } else {
      btn.classList.add('primary');
      btn.textContent = charge > 0 ? `Beli · ${charge.toLocaleString('id-ID')}` : 'Beli · Gratis';
      btn.onclick = () => {
        // Password-locked (Rin/Noir): prompt first, buy only from the modal.
        if (meta.passwordLocked) { openPasswordBuy(kind, meta, charge); return; }
        btn.disabled = true; // a double tap cannot send two buys
        send('buy_item', { kind, id: meta.id });
        setTimeout(() => renderShop(), 1500);
      };
    }
    card.append(thumb, name, tier, priceEl, btn);
    const section = shopSection(kind, meta)[1];
    if (section !== curSection) {
      curSection = section;
      const h = document.createElement('div');
      h.className = 'shop-section-label';
      h.textContent = section;
      box.appendChild(h);
    }
    box.appendChild(card);
  }
}
// ---------- inbox (2026-11-07, Sensei) ----------
// Developer broadcasts + free gifts. The message list comes from the
// server (welcome / 'inbox'); the per-message read/claimed state for
// a logged-in player comes from S.account.inbox. Guests keep their
// read state in localStorage (cua-inbox-read) — they can read every
// message but must log in to claim a gift.
const INBOX_READ_KEY = 'cua-inbox-read';
function inboxReadIds() {
  if (S.loggedIn && S.account && S.account.inbox) {
    return new Set(Object.keys(S.account.inbox)
      .filter((id) => S.account.inbox[id] && S.account.inbox[id].read));
  }
  try {
    const v = JSON.parse(localStorage.getItem(INBOX_READ_KEY));
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function inboxClaimedIds() {
  if (S.loggedIn && S.account && S.account.inbox) {
    return new Set(Object.keys(S.account.inbox)
      .filter((id) => S.account.inbox[id] && S.account.inbox[id].claimed));
  }
  return new Set();
}
function inboxUnreadCount() {
  if (!Array.isArray(S.inbox)) return 0;
  const read = inboxReadIds();
  return S.inbox.filter((m) => !read.has(m.id)).length;
}
function renderInboxBadge() {
  const n = inboxUnreadCount();
  for (const b of document.querySelectorAll('.inbox-badge')) {
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', n === 0);
  }
}
function inboxGiftParts(gift) {
  if (!gift) return [];
  const parts = [];
  if (gift.coins > 0) parts.push(`+${gift.coins.toLocaleString('id-ID')} Coin`);
  if (gift.avatarId) parts.push(`avatar ${shopItemName('avatar', gift.avatarId)}`);
  if (gift.frameId) parts.push(`bingkai ${shopItemName('frame', gift.frameId)}`);
  return parts;
}
function inboxGiftText(gift) {
  const parts = inboxGiftParts(gift);
  return parts.length ? `Kamu mendapat ${parts.join(' + ')}!` : 'Hadiah diklaim!';
}
function inboxDate(ms) {
  if (!ms) return '';
  try { return new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }); }
  catch { return ''; }
}
function openInbox() {
  S.inboxOpen = true;
  send('inbox'); // refresh the list; the reply re-renders the panel
  renderInboxModal();
  // Opening the inbox marks everything shown as read: the badge
  // clears at once. Logged-in players persist it server-side;
  // guests store it locally instead.
  const ids = (S.inbox || []).map((m) => m.id);
  if (!ids.length) return;
  if (S.loggedIn && S.account) {
    send('inbox_read', { msgIds: ids });
    // Optimistic: the badge clears now; the next account/inbox
    // message confirms it.
    if (!S.account.inbox) S.account.inbox = {};
    for (const id of ids) {
      const prev = S.account.inbox[id] || {};
      S.account.inbox[id] = { read: true, claimed: !!prev.claimed, claimedAt: prev.claimedAt || null };
    }
  } else {
    try {
      const cur = inboxReadIds();
      for (const id of ids) cur.add(id);
      localStorage.setItem(INBOX_READ_KEY, JSON.stringify([...cur]));
    } catch { /* private mode */ }
  }
  renderInboxBadge();
}
function renderInboxModal() {
  const list = Array.isArray(S.inbox) ? S.inbox : [];
  const read = inboxReadIds();
  const claimed = inboxClaimedIds();
  const rows = list.map((m) => {
    const isGift = m.type === 'gift';
    const isClaimed = claimed.has(m.id);
    const isUnread = !read.has(m.id);
    const parts = isGift ? inboxGiftParts(m.gift) : [];
    const giftLine = parts.length ? `<div class="inbox-gift">🎁 ${parts.join(' + ')}</div>` : '';
    const btn = !isGift ? ''
      : isClaimed ? '<button class="btn small" disabled>Sudah diklaim ✓</button>'
      : `<button class="btn small primary inbox-claim-btn" data-msg="${escapeHtml(m.id)}">Klaim</button>`;
    return `<div class="inbox-item${isUnread ? ' unread' : ''}">
      <div class="inbox-ic">${isGift ? '🎁' : '📢'}</div>
      <div class="inbox-main">
        <div class="inbox-title">${escapeHtml(m.title)}${isUnread ? ' <span class="inbox-new">Baru</span>' : ''} <span class="inbox-date muted">${inboxDate(m.createdAt)}</span></div>
        <div class="inbox-body">${escapeHtml(m.body)}</div>
        ${giftLine}
      </div>
      <div class="inbox-side">${btn}</div>
    </div>`;
  }).join('');
  showModal('Kotak Masuk', list.length ? rows : '<p class="muted">Belum ada pesan. Kalau developer mengirim hadiah atau pengumuman, muncul di sini ya!</p>', [
    { label: 'Tutup', cls: 'secondary', onClick: () => { S.inboxOpen = false; } },
  ], 'inbox');
  // Claim buttons live inside the modal body (showModal only wires
  // the footer actions), so bind them here. A guest tap opens the
  // Google login instead — a gift needs an account to land in.
  for (const b of document.querySelectorAll('.inbox-claim-btn')) {
    b.onclick = () => {
      if (!S.loggedIn || !S.account) {
        toast('Masuk dengan Google dulu untuk klaim hadiah');
        signInWithGoogle();
        return;
      }
      b.disabled = true;
      b.textContent = 'Mengklaim…';
      send('claim_gift', { msgId: b.dataset.msg });
    };
  }
}

function saveNickFromProfile() {
  const v = $('profile-nick-input').value.trim();
  const msg = $('profile-nick-msg');
  const err = nickClientError(v);
  if (err) { msg.className = 'field-error'; msg.textContent = err; return; }
  // Local write + "Tersimpan ✓" only after the user confirms (a
  // save burns the nickname's 1-hour cooldown, so it must never
  // happen on a misclick).
  const apply = () => {
    S.nickname = v;
    saveLocalNick();
    if (S.helloSent) sendHello(); // server renames us for future rooms
    msg.className = 'field-ok'; msg.textContent = 'Tersimpan ✓';
    renderProfile();
  };
  if (!sendProfileUpdate({ nickname: v }, { confirm: true, onConfirmed: apply })) apply();
}

// Profile bio: local write first (UI stays responsive), then sync
// to the server for logged-in players. Empty bio clears it.
function saveBioFromProfile() {
  const v = $('profile-bio').value.trim();
  // Local write + UI only after the user confirms (a save burns
  // the nickname's 1-hour cooldown, so it must never happen on a
  // misclick).
  const apply = () => {
    try { localStorage.setItem(BIO_KEY, v); } catch { /* private mode */ }
    $('profile-bio').disabled = true;
    $('bio-actions').classList.add('hidden');
    toast('Bio tersimpan ✓');
  };
  if (!sendProfileUpdate({ bio: v }, { confirm: true, onConfirmed: apply })) apply();
}

// ---------- truth or truth arena ----------
const REACT_DEFS = [
  ['lucu', '😆', 'Lucu', 10], ['nangis', '😭', 'Nangis', 15],
  ['lovely', '🥰', 'Lovely', 10], ['marah', '😤', 'Marah', 15],
];
const WHEEL_COLORS = ['#ff8f6b', '#ffd29d', '#a6c1ee', '#9fd3a8', '#fbc2eb', '#fddb92', '#b3a1e0', '#ff9fb2'];
let truthUi = { turn: -1, myReacts: 0, greget: false };

function truthNick(id) {
  const p = S.players.find((x) => x.id === id);
  return p ? p.nickname : '?';
}

function renderTruth(m) {
  const st = m.state;
  S.truth = st;
  S.truthStage = m.truthStage;
  if (truthUi.turn !== st.turnNumber) truthUi = { turn: st.turnNumber, myReacts: 0, greget: false };
  $('truth-round').textContent = `PUTARAN ${st.round}/${st.totalTurns}`;
  $('truth-banner').textContent = {
    spin: 'Rodanya berputar… siapa yang kena?',
    ask: st.explicitMode ? 'Mode Eksplisit — pertanyaan keluar acak' : 'Jendela ASK terbuka!',
    answer: 'Saatnya menjawab!',
    react: 'Beri reaksi!',
  }[S.truthStage] || 'Truth or Truth';
  renderTruthWheel(m, st);
  renderTruthPanel(m, st);
}

// Player chips sit around a segmented disc (Sensei's sketch: an adaptive
// 2–8 player circle with a needle on top); the disc spins during 'spin'.
function renderTruthWheel(m, st) {
  const n = m.players.length;
  const seg = 360 / n;
  const stops = m.players.map((p, i) =>
    `${WHEEL_COLORS[p.seat % WHEEL_COLORS.length]} ${(i * seg).toFixed(1)}deg ${((i + 1) * seg).toFixed(1)}deg`).join(', ');
  const disc = $('truth-disc');
  disc.style.background = `conic-gradient(${stops})`;
  disc.classList.toggle('spinning', S.truthStage === 'spin');
  const ring = $('truth-ring');
  ring.innerHTML = '';
  const me = m.players.find((p) => p.id === m.you);
  const mySeat = me ? me.seat : 0;
  const pointsOf = (id) => {
    const sp = st.players.find((x) => x.id === id);
    return sp ? sp.points : 0;
  };
  for (let k = 0; k < n; k++) {
    const seat = (mySeat + k) % n;
    const p = m.players[seat];
    const ang = (90 + (k * 360) / n) * Math.PI / 180;
    const chip = document.createElement('div');
    chip.className = 'seat-chip'
      + (p.id === m.you ? ' me' : '')
      + (st.current.answererId === p.id ? ' turn' : '')
      + (p.connected === false ? ' offline' : '');
    chip.style.left = (50 + 40 * Math.cos(ang)).toFixed(1) + '%';
    // 2026-11-07 (Sensei): seat chips now carry an avatar + name, so
    // they are taller — pull the ring in (44% -> 40%) so the chips stay
    // inside the wheel and clear of the disc.
    chip.style.top = (50 + 40 * Math.sin(ang)).toFixed(1) + '%';
    // 2026-11-07 (Sensei): seat slot — avatar + frame, name below.
    chip.innerHTML = playerSlotHTML(p, { size: 'sm', botTag: true, offlineMark: true });
    // Voice chat: tapping another player's seat opens the mute sheet.
    if (S.voiceEnabled && !p.isBot && !p.isAI) {
      chip.classList.add('voice-tappable');
      chip.onclick = () => voiceSeatTap(chip);
    }
    const pts = document.createElement('span');
    pts.className = 'cnt';
    pts.textContent = `⭐ ${pointsOf(p.id)}`;
    chip.appendChild(pts);
    ring.appendChild(chip);
  }
}

function renderTruthPanel(m, st) {
  const panel = $('truth-panel');
  const cur = st.current;
  const me = st.players.find((p) => p.id === m.you);
  const iAmAnswerer = cur.answererId === m.you;
  const answererNick = escapeHtml(truthNick(cur.answererId));
  const deckLine = `<p class="muted">🃏 Sisa kartu: ${st.deckLeft} · yang menjawab: <strong>${answererNick}</strong></p>`;

  if (S.truthStage === 'spin' || !cur.answererId) {
    panel.innerHTML = `<p class="truth-big">🎡 Rodanya berputar…</p>${deckLine}`;
    return;
  }
  if (S.truthStage === 'ask') {
    if (st.explicitMode) {
      panel.innerHTML = `<p class="truth-big">🔞 Pertanyaan eksplisit akan keluar secara acak…</p>${deckLine}`;
      return;
    }
    if (cur.askerId === m.you) {
      panel.innerHTML = `<p class="truth-big">✋ Kamu yang bertanya!</p>
        <input id="ask-q-input" maxlength="200" placeholder="Tulis pertanyaanmu…" autocomplete="off">
        <button id="btn-ask-send" class="btn primary big">Kirim Pertanyaan</button>
        <p class="muted">Cepat ya — kalau kelamaan, pertanyaanmu hangus!</p>`;
      $('btn-ask-send').onclick = () => {
        const q = $('ask-q-input').value.trim();
        if (q) send('truth_ask_question', { question: q });
      };
      $('ask-q-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-ask-send').click(); });
      // No auto-focus (Sensei 2026-11-10): tapping the input is the player's choice.
      return;
    }
    if (cur.askerId) {
      panel.innerHTML = `<p class="truth-big">✋ ${escapeHtml(truthNick(cur.askerId))} sedang menyiapkan pertanyaan…</p>${deckLine}`;
      return;
    }
    let html = `<p class="truth-big">✋ Siapa mau bertanya ke ${answererNick}?</p>`;
    if (!iAmAnswerer && me && me.askLeft > 0) {
      html += `<button id="btn-ask" class="btn primary big">✋ ASK! (sisa ${me.askLeft}x)</button>`;
    } else if (iAmAnswerer) {
      html += '<p class="muted">Kamu yang menjawab putaran ini — bersiap ya!</p>';
    } else {
      html += '<p class="muted">Jatah ASK kamu habis — kartu akan terbuka otomatis.</p>';
    }
    panel.innerHTML = html + deckLine;
    const b = $('btn-ask');
    if (b) b.onclick = () => send('truth_ask');
    return;
  }
  if (S.truthStage === 'answer') {
    const srcLabel = cur.source === 'ask'
      ? `❓ Pertanyaan dari ${escapeHtml(truthNick(cur.askerId))}` : '🃏 Kartu pertanyaan';
    let html = `<p class="muted">${srcLabel}</p><p class="truth-question">${cur.question || ''}</p>`;
    if (iAmAnswerer) {
      html += `<textarea id="ans-input" maxlength="500" rows="3" placeholder="Tulis jawaban jujurmu…"></textarea>
        <div class="row"><button id="btn-ans-send" class="btn primary big">Kirim Jawaban</button>
        ${me && me.passLeft > 0 ? `<button id="btn-pass" class="btn warning">⏭️ PASS (sisa ${me.passLeft}x)</button>` : ''}</div>`;
    } else {
      html += `<p class="muted">⏳ Menunggu ${answererNick} menjawab…</p>`;
    }
    panel.innerHTML = html;
    const sendBtn = $('btn-ans-send');
    if (sendBtn) sendBtn.onclick = () => {
      const t = $('ans-input').value.trim();
      if (t) send('truth_answer', { text: t });
    };
    const passBtn = $('btn-pass');
    if (passBtn) passBtn.onclick = () => {
      if (confirm('Pakai jatah PASS untuk pertanyaan ini?')) send('truth_pass');
    };
    return;
  }
  if (S.truthStage === 'react') {
    let html = `<p class="muted">🃏 ${cur.question || ''}</p>`;
    if (cur.passed) html += `<p class="truth-big">⏭️ ${answererNick} skip pertanyaan ini!</p>`;
    else html += `<p class="truth-answer">💬 “${cur.answer || ''}”</p>`;
    html += '<div class="react-row">' + REACT_DEFS.map(([kind, emoji, label, pts]) =>
      `<button class="react-btn" data-kind="${kind}" ${iAmAnswerer || cur.passed ? 'disabled' : ''}>` +
      `<span class="react-emoji">${emoji}</span><span>${label}</span>` +
      `<strong>${cur.reactionCounts[kind]}</strong><small>+${pts}</small></button>`).join('') + '</div>';
    if (cur.kurangGreget > 0) {
      html += `<p class="truth-greget">😤 Kurang Greget! ×${cur.kurangGreget} (−${cur.kurangGreget * 5} poin untuk ${answererNick})</p>`;
    }
    if (!iAmAnswerer && !cur.passed && !truthUi.greget) {
      html += '<div class="row"><button id="btn-greget" class="btn danger small">Kurang Greget! −5</button></div>';
    }
    if (truthUi.myReacts > 0 && !iAmAnswerer) {
      html += `<p class="muted">Reaksimu terkirim: ${truthUi.myReacts}/2</p>`;
    }
    if (iAmAnswerer) html += '<button id="btn-next" class="btn primary big">⏭️ Lanjut Putaran</button>';
    panel.innerHTML = html;
    panel.querySelectorAll('.react-btn').forEach((b) => {
      b.onclick = () => {
        if (truthUi.myReacts >= 2) { toast('Maksimal 2 reaksi per jawaban'); return; }
        truthUi.myReacts += 1;
        send('truth_react', { kind: b.dataset.kind });
        if (truthUi.myReacts >= 2) {
          panel.querySelectorAll('.react-btn').forEach((x) => { x.disabled = true; });
        }
      };
    });
    const g = $('btn-greget');
    if (g) g.onclick = () => { truthUi.greget = true; send('truth_kurang_greget'); };
    const nx = $('btn-next');
    if (nx) nx.onclick = () => send('truth_next');
    return;
  }
  panel.innerHTML = '<p class="truth-big">Permainan selesai!</p>';
}

// Mandatory on-screen popups for game events (Sensei's spec).
const TRUTH_POPUPS = {
  ask_claimed: (e) => `✋ ${truthNick(e.playerId)} bertanya!`,
  question_ready: (e) => `❓ Pertanyaan dari ${truthNick(e.playerId)} sudah siap!`,
  card_opened: () => '🃏 Kartu pertanyaan terbuka!',
  answer_submitted: (e) => `💬 ${truthNick(e.playerId)} sudah menjawab!`,
  passed: (e) => `⏭️ ${truthNick(e.playerId)} skip!!`,
  ask_expired: (e) => `⌛ ${truthNick(e.playerId)} kelamaan — pertanyaannya hangus!`,
  answer_timeout: (e) => `⌛ Waktu habis — ${truthNick(e.playerId)} dianggap skip`,
  kurang_greget: (e) => `😤 ${truthNick(e.playerId)}: “Kurang Greget!”`,
};
let popupTimer = null;
function truthPopup(text) {
  const el = $('truth-popup');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden', 'pop');
  void el.offsetWidth; // restart the animation
  el.classList.add('pop');
  clearTimeout(popupTimer);
  popupTimer = setTimeout(() => el.classList.add('hidden'), 2100);
}
function handleTruthEvents(events) {
  if (!events) return;
  for (const e of events) {
    if (e.type === 'turn_started') {
      truthPopup(`🎡 Putaran ke ${e.round} — giliran ${truthNick(e.playerId)} menjawab!`);
    } else if (TRUTH_POPUPS[e.type]) {
      truthPopup(TRUTH_POPUPS[e.type](e));
    }
  }
}

function onTruthGameOver(m) {
  S.deadline = null;
  const s = loadLocalStats();
  const myScore = (m.scores || []).find((x) => x.playerId === S.playerId);
  const top = m.awards && m.awards.topScorer;
  s.played += 1;
  if (top && top.playerId === S.playerId) s.won += 1;
  if (myScore) s.points += myScore.points;
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* private mode */ }
  let body = '';
  if (top) body += `<p style="font-size:18px">🏆 Juara Poin: <strong>${escapeHtml(truthNick(top.playerId))}</strong> (${top.points} poin)</p>`;
  const awardLines = [
    ['funniest', '😆 Paling Lucu'], ['saddest', '😭 Paling Sedih'],
    ['loveliest', '🥰 Paling Lovely'], ['mostEmotional', '😤 Paling Emosional'],
  ];
  for (const [key, label] of awardLines) {
    const a = m.awards && m.awards[key];
    if (a) body += `<p>${label}: <strong>${escapeHtml(truthNick(a.playerId))}</strong> (${a.count} reaksi)<br><span class="muted">“${a.answer}”</span></p>`;
  }
  if (m.scores && m.scores.length) {
    const sorted = [...m.scores].sort((a, b) => b.points - a.points);
    body += '<table class="score-table">' + sorted
      .map((x) => `<tr><td>${escapeHtml(x.nickname)}${surrenderTag(x)}</td><td><strong>${resultPoints(x)}</strong></td></tr>`).join('') + '</table>';
  }
  // 2026-11-06 (Sensei): no decision phase — results, confirm, back to
  // the room lobby (solo bot rooms keep only "Keluar Room", as before).
  const actions = [];
  if (S.ngintip) {
    actions.push({ label: 'Cari tontonan lain', cls: 'primary', onClick: () => send('unspectate') });
  } else {
    if (!m.allowRematch) {
      actions.push({ label: 'Konfirmasi', cls: 'primary', onClick: () => confirmResults() });
    }
    actions.push({ label: 'Keluar Room', cls: m.allowRematch ? 'primary' : 'ghost', onClick: () => send('leave_room') });
  }
  S.resultsOpen = true;
  showModal('Truth or Truth Selesai!', body, actions);
}

// ---------- Ludo Jahat (display only — rules live on the server) ----------
// Board geometry for rendering: main-track squares in clockwise order
// starting at the red start, then each color's home column (6 cells).
const LUDO_PATH = [[6,1],[6,2],[6,3],[6,4],[6,5],[5,6],[4,6],[3,6],[2,6],[1,6],[0,6],[0,7],[0,8],[1,8],[2,8],[3,8],[4,8],[5,8],[6,9],[6,10],[6,11],[6,12],[6,13],[6,14],[7,14],[8,14],[8,13],[8,12],[8,11],[8,10],[8,9],[9,8],[10,8],[11,8],[12,8],[13,8],[14,8],[14,7],[14,6],[13,6],[12,6],[11,6],[10,6],[9,6],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0],[7,0],[6,0]];
const LUDO_HOME = {
  red: [[7,1],[7,2],[7,3],[7,4],[7,5]],
  green: [[1,7],[2,7],[3,7],[4,7],[5,7]],
  yellow: [[7,13],[7,12],[7,11],[7,10],[7,9]],
  blue: [[13,7],[12,7],[11,7],[10,7],[9,7]],
};
const LUDO_BASE = {
  red: [[2,2],[2,4],[4,2],[4,4]],
  green: [[2,10],[2,12],[4,10],[4,12]],
  yellow: [[10,10],[10,12],[12,10],[12,12]],
  blue: [[10,2],[10,4],[12,2],[12,4]],
};
const LUDO_COLORS = ['red', 'green', 'yellow', 'blue'];
function ludoCellFor(player, progress, tokenIdx) {
  if (progress === -1) return [LUDO_BASE[LUDO_COLORS[player]][tokenIdx]];
  if (progress >= 0 && progress <= 50) {
    const start = [0, 13, 26, 39][player];
    return [LUDO_PATH[(start + progress) % 52]];
  }
  if (progress >= 51 && progress <= 55) return [LUDO_HOME[LUDO_COLORS[player]][progress - 51]];
  // 56 = home (Sensei 2026-11-06): centre of the triangle, gathering point.
  return [[7, 7]];
}
// Display-only base slots, symmetric by design (see TASK_INSTRUCTION.md).
// Engine base cells (2,2),(2,4)... average toward the board centre, so
// they are NOT symmetric inside a yard. Display slots instead use a
// concentric inner box: yard 0-360, inner 60-300 (margin 60 all sides),
// slots at 1/4 and 3/4 of the inner box (120 and 240, yard-relative).
// Values below are board coordinates (0-900), per colour, tokenIdx order.
const LUDO_BASE_DISPLAY = {
  red: [[120, 120], [240, 120], [120, 240], [240, 240]],
  green: [[660, 120], [780, 120], [660, 240], [780, 240]],
  yellow: [[660, 660], [780, 660], [660, 780], [780, 780]],
  blue: [[120, 660], [240, 660], [120, 780], [240, 780]],
};
// Yard labels are zero-size anchors pinned to the OUTER corner of each
// yard (avatar centre): red top-left, green top-right, yellow
// bottom-right, blue bottom-left. The avatar is centred on the anchor
// and the name sits beside it, inside the yard band (see .ludo-base-name
// in style.css). Values are % of board width/height.
const LUDO_BASE_NAME_POS = {
  red: { left: 0, top: 0 },
  green: { left: 100, top: 0 },
  yellow: { left: 100, top: 100 },
  blue: { left: 0, top: 100 },
};
function ludoTokenPos(player, progress, tokenIdx) {
  if (progress === -1) {
    const [x, y] = LUDO_BASE_DISPLAY[LUDO_COLORS[player]][tokenIdx];
    return { left: x / 9, top: y / 9 };
  }
  const [r, c] = ludoCellFor(player, progress, tokenIdx)[0];
  return { left: (c + 0.5) / 15 * 100, top: (r + 0.5) / 15 * 100 };
}
function ludoMySeat(m) {
  // 2026-11-06 (bug Ludo tanpa bot): m.players hanya berisi pemain
  // aktif (kursi kosong disaring server), jadi indeks array TIDAK sama
  // dengan seat. Pakai p.seat (color index) supaya cocok dengan st.turn.
  const me = m.players.find((p) => p.id === m.you);
  return me && typeof me.seat === 'number' ? me.seat : -1;
}
// 2026-11-06 (bug nama Ludo): m.players hanya berisi pemain aktif,
// jadi JANGAN indeks dengan seat/color index — cari berdasarkan p.seat.
function ludoPlayerBySeat(m, seat) {
  return m.players.find((p) => p.seat === seat) || null;
}
// UNO-style face for a Ludo skill card: corner index + tilted oval
// with the big symbol + card name below (same language as cardHTML
// for UNO). Group colours live in CSS; this only supplies the face.
// ============ Ludo client: animation system (rebuilt 2026-11-04, Sensei) ============
// Impeccable sequencing: the server emits ordered one-shot animEvents;
// the client plays them strictly one-by-one through a promise chain —
// an animation always runs to completion before the next starts.
// Token elements persist across renders so pawns glide/hop instead of
// teleporting. Every identifier here is ludo-prefixed; nothing touches
// chess/uno/truth variables.
const LUDO_STEP_MS = 260;
const LUDO_DICE_MS_MINE = 2200;
const LUDO_DICE_MS_OTHER = 700;
const LUDO_FRESH_THRESHOLD = 10;
const LUDO_REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

let ludoPrevSnap = null;
let ludoAnimChain = Promise.resolve();
let ludoAnimGen = 0;
let ludoTokenEls = {};
let ludoDiceEls = {};
let ludoDiceSeq = {};
// Intro opening animation (Sensei 2026-11-05): traces each color's path
// from base to finish before the first roll. Blocks input while playing.
let ludoIntroPlaying = false;
let ludoIntroPlayedFor = null;
// Next button auto-timer (Sensei 2026-11-05): when Next becomes enabled,
// 3s countdown. Auto-clicks if not pressed. Cleared on manual click or disable.
let ludoNextTimer = null;
let ludoNextCountdown = 0;
let ludoNextWasEnabled = false;
let ludoDiceGen = 0;
let ludoLastAnimId = 0;
let ludoJobsPending = 0;
let ludoCenterNumTimer = null;
// Tokens with a queued or running move/capture job. The stacking glide
// must NEVER touch these — their DOM position is owned exclusively by
// their animation job (mandatory animation, no teleport pre-emption).
const ludoAnimTokens = new Set();
function ludoTrackJob(key, jobFn) {
  ludoAnimTokens.add(key);
  ludoEnqueue(async () => {
    try { await jobFn(); }
    finally { ludoAnimTokens.delete(key); }
  });
}

function ludoTokenKey(pi, ti) { return `p${pi}t${ti}`; }
function ludoWait(ms) { return new Promise((res) => setTimeout(res, ms)); }
let ludoQueueStuckSince = 0;
function ludoAnimBusy() {
  if (ludoJobsPending <= 0) return false;
  // Watchdog: if the queue has been non-empty for >10s, assume stuck
  // and force-reset. Prevents permanent disabled inputs.
  if (ludoQueueStuckSince && Date.now() - ludoQueueStuckSince > 10000) {
    ludoJobsPending = 0;
    ludoQueueStuckSince = 0;
    ludoAnimChain = Promise.resolve();
    ludoRefreshInputs();
    return false;
  }
  return true;
}
function ludoSetBusy() {
  const board = $('ludo-board');
  if (board) board.classList.toggle('ludo-animating', ludoAnimBusy());
}
// Enqueue one animation job. Jobs run strictly in order; a newer game
// (generation bump) silently drops jobs that are now obsolete.
function ludoEnqueue(job) {
  const gen = ludoAnimGen;
  ludoJobsPending++;
  // Watchdog: track when the queue became non-empty. If jobs get stuck
  // (orphaned by a chain reset, or a job that never resolves), force
  // reset after 10s so the game never deadlocks with disabled inputs.
  if (ludoJobsPending === 1) ludoQueueStuckSince = Date.now();
  ludoSetBusy();
  const run = async () => {
    // FIX (Sensei 2026-11-04): decrement SELALU dilakukan, tanpa guard
    // generasi. Guard hanya untuk skip eksekusi job basi — bukan untuk
    // skip cleanup counter. Jika tidak, counter bisa stuck > 0 dan
    // tombol dadu disabled permanen ("dipencet2 ga mau").
    try { if (gen === ludoAnimGen) await job(); }
    finally {
      ludoJobsPending--;
      if (ludoJobsPending <= 0) {
        ludoJobsPending = 0; ludoQueueStuckSince = 0; ludoRefreshInputs();
        // Effect visuals (Sensei 2026-11-11): the queue just drained,
        // so any effect whose action finished can now show.
        ludoSyncEffectVisuals();
      }
      ludoSetBusy();
    }
  };
  ludoAnimChain = ludoAnimChain.then(run, run);
}
// Re-enable inputs after the animation queue drains. RenderLudo may have
// disabled them while animations were playing; the state itself did not
// change, so only the input gating is refreshed (no animation restart).
let ludoLastM = null;
// Next button countdown badge (Sensei 2026-11-07): the 3s auto-press
// timer shows as a small number badge pinned to the button's top-right
// corner — never written into the button label, so the button never
// changes size while the timer runs. n == null hides the badge.
function ludoNextBadge(n) {
  const badge = $('ludo-next-timer');
  if (!badge) return;
  if (n == null) { badge.classList.add('hidden'); badge.textContent = ''; return; }
  badge.textContent = String(n);
  badge.classList.remove('hidden');
}
function ludoNextTimerUpdate(canNext) {
  // Clear timer if button disabled or game not in next phase.
  if (!canNext) {
    if (ludoNextTimer) { clearInterval(ludoNextTimer); ludoNextTimer = null; }
    ludoNextWasEnabled = false;
    ludoNextBadge(null);
    return;
  }
  // Just became enabled: start 3s countdown.
  if (!ludoNextWasEnabled) {
    ludoNextWasEnabled = true;
    ludoNextCountdown = 3;
    if (ludoNextTimer) clearInterval(ludoNextTimer);
    const tick = () => {
      const b = $('btn-ludo-next');
      if (!b || b.disabled) {
        clearInterval(ludoNextTimer); ludoNextTimer = null;
        ludoNextWasEnabled = false;
        ludoNextBadge(null);
        return;
      }
      if (ludoNextCountdown <= 0) {
        clearInterval(ludoNextTimer); ludoNextTimer = null;
        ludoNextWasEnabled = false;
        ludoNextBadge(null);
        if (!b.disabled) b.click(); // auto-press
        return;
      }
      ludoNextBadge(ludoNextCountdown);
      ludoNextCountdown--;
    };
    tick(); // show (3) immediately
    ludoNextTimer = setInterval(tick, 1000);
  }
}
function ludoRefreshInputs() {
  if (!ludoLastM) return;
  const m = ludoLastM;
  const st = m.state;
  const board = $('ludo-board');
  if (!board || !board.dataset.built) return;
  const mySeat = ludoMySeat(m);
  // AFK overlay (Sensei 2026-11-05): if the bot took over my seat after
  // 30s idle, dim the board and offer "Ambil Alih" to reclaim it.
  ludoRenderAfkOverlay(m, mySeat);
  const isMyTurn = st.turn === mySeat;
  const myPhase = st.myPhase || (isMyTurn ? st.phase : 'waiting');
  const legal = new Set((st.legalMoves || []).map((x) => x.token));
  const canRoll = isMyTurn && myPhase === 'roll' && !ludoAnimBusy() && !st.over && !ludoIntroPlaying;
  for (let pi = 0; pi < 4; pi++) {
    const btn = ludoDiceEls[pi];
    if (!btn) continue;
    const mine = pi === mySeat;
    btn.classList.toggle('active', canRoll && mine);
    btn.classList.toggle('dim', !mine || st.over);
    btn.onclick = (mine && canRoll) ? () => send('ludo_roll') : null;
    btn.disabled = !(mine && canRoll);
  }
  board.querySelectorAll('.ludo-token-wrap').forEach((wrap) => {
    wrap.classList.remove('clickable');
    wrap.onclick = null;
  });
  if (isMyTurn && myPhase === 'move' && !ludoAnimBusy() && !ludoIntroPlaying) {
    st.players.forEach((pl, pi) => {
      if (pi !== mySeat) return;
      pl.tokens.forEach((t, ti) => {
        if (!legal.has(ti)) return;
        const el = ludoTokenEls[ludoTokenKey(pi, ti)];
        if (el) {
          el.classList.add('clickable');
          el.onclick = () => send('ludo_move', { token: ti });
        }
      });
    });
  }
  // Ludo Jahat: re-apply the attack target picker after the queue
  // drains (this function clears all token clickables above).
  ludoApplyAttackClickables(m, mySeat);
  // Capture choice (Sensei 2026-11-10, fix 2): same re-apply.
  ludoApplyCaptureClickables(m, mySeat);
  // Next button: also refresh here (called when anim queue drains).
  // renderLudo sets it on state updates, but if the phase changed while
  // animations were playing, the button needs a refresh when they finish.
  const nextBtn = $('btn-ludo-next');
  if (nextBtn) {
    // Ludo Jahat: a stunned turn passes with Next after the Confirm.
    const stunOk = myPhase === 'stun' && ludoStunConfirmedSeq === st.stunSeq;
    const canNext = isMyTurn && (myPhase === 'next' || stunOk) && !ludoAnimBusy() && !st.over && !ludoIntroPlaying;
    nextBtn.disabled = !canNext;
    nextBtn.classList.toggle('dim', !canNext);
    ludoNextTimerUpdate(canNext);
  }
}
function ludoSnap(st) {
  return {
    phase: st.phase,
    turn: st.turn,
    tokens: st.players.map((pl) => pl.tokens.map((t) => t.progress)),
    playerRolls: (st.playerRolls || [null, null, null, null]).slice(),
  };
}
function ludoCountChanged(a, b) {
  let n = 0;
  a.tokens.forEach((toks, pi) => toks.forEach((p, ti) => { if (b.tokens[pi][ti] !== p) n++; }));
  return n;
}
function ludoPlaceInstant(el, pos) {
  el.classList.add('no-anim');
  el.style.left = `${pos.left}%`;
  el.style.top = `${pos.top}%`;
  void el.offsetWidth;
  el.classList.remove('no-anim');
}
function ludoHopOnce(el) {
  el.classList.remove('hopping');
  void el.offsetWidth;
  el.classList.add('hopping');
}
function ludoCellCenter(pi, progress, ti) {
  const [r, c] = ludoCellFor(pi, progress, ti || 0)[0];
  return { left: ((c + 0.5) / 15) * 100, top: ((r + 0.5) / 15) * 100 };
}
function ludoStepPositions(pi, from, to, ti) {
  if (from === -1) return [ludoCellCenter(pi, to, ti)];
  const pts = [];
  for (let p = from + 1; p <= to; p++) pts.push(ludoCellCenter(pi, p, ti));
  return pts;
}
// Dice shake: rapid in-place vibration while faces flicker, then settle
// on the final face. Once started it runs to completion; only a
// fresh-game reset may kill it mid-flight. Own roll gets the long
// dramatic shake, others get a quick one so the queue never piles up.
async function ludoAnimDice(pi, face, ms) {
  const btn = ludoDiceEls[pi];
  const img = btn && btn.querySelector('img');
  if (!img) return;
  const genAtStart = ludoDiceGen;
  const finish = (final) => {
    if (btn) {
      btn.classList.remove('shaking');
      if (final) btn.classList.toggle('six', face === 6);
    }
    if (final) img.src = `/assets/ludo-clean/dice-${face}.svg`;
  };
  if (LUDO_REDUCED_MOTION) {
    finish(true);
  } else {
    if (btn) btn.classList.add('shaking');
    const frames = Math.max(3, Math.round(ms / 150));
    for (let i = 0; i < frames; i++) {
      if (ludoDiceGen !== genAtStart) { finish(false); return; }
      img.src = `/assets/ludo-clean/dice-${1 + Math.floor(Math.random() * 6)}.svg`;
      await ludoWait(ms / frames);
    }
    finish(true);
  }
  img.alt = `Dadu ${face}`;
  ludoShowCenterNumber(face);
}
// Big result number at the board center (Sensei 2026-11-04): visible to
// every player after each roll.
function ludoShowCenterNumber(face) {
  const el = $('ludo-center-number');
  if (!el) return;
  el.textContent = face;
  el.classList.remove('hidden');
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  clearTimeout(ludoCenterNumTimer);
  ludoCenterNumTimer = setTimeout(() => el.classList.add('hidden'), 2500);
}
// Pawn walk: hop square by square from `from` to `to`. Exit (from -1)
// gets a pop; reaching home (to 56) gets a celebration bounce.
async function ludoAnimMove(key, pi, ti, from, to, finalPos) {
  const el = ludoTokenEls[key];
  if (!el) return;
  if (LUDO_REDUCED_MOTION) { ludoPlaceInstant(el, finalPos); return; }
  if (from === -1) el.classList.add('popping');
  const steps = ludoStepPositions(pi, from, to, ti);
  for (let i = 0; i < steps.length; i++) {
    const p = i === steps.length - 1 ? finalPos : steps[i];
    el.style.left = `${p.left}%`;
    el.style.top = `${p.top}%`;
    ludoHopOnce(el);
    await ludoWait(LUDO_STEP_MS);
  }
  el.classList.remove('hopping', 'popping');
  if (to === 56) {
    el.classList.add('homing');
    await ludoWait(500);
    el.classList.remove('homing');
  }
}
// Capture: victim flashes, then flies home to its base slot.
async function ludoAnimCapture(key, pi, ti) {
  const el = ludoTokenEls[key];
  if (!el) return;
  const home = ludoTokenPos(pi, -1, ti);
  if (LUDO_REDUCED_MOTION) { ludoPlaceInstant(el, home); return; }
  el.classList.remove('hopping');
  el.classList.add('captured');
  await ludoWait(380);
  el.classList.remove('captured');
  ludoPlaceInstant(el, home);
}
// Yard geometry (percent of board): red TL, green TR, yellow BR, blue BL.
const LUDO_YARD_RECT = {
  red: { left: 0, top: 0 }, green: { left: 60, top: 0 },
  yellow: { left: 60, top: 60 }, blue: { left: 0, top: 60 },
};
const LUDO_YARD_DICE_POS = [
  { left: 20, top: 20 }, { left: 80, top: 20 },
  { left: 80, top: 80 }, { left: 20, top: 80 },
];
// Sets the turn ring around the given player's yard (position only).
// Called from the animation queue for 'turn' events (mandatory ordering),
// or immediately on fresh reset / game over.
// FIX (2026-11-04): must be top-level — was accidentally nested inside
// ludoBuildBoard, causing ReferenceError in renderLudo.
function ludoSetTurnRing(pi) {
  const ring = $('ludo-turn-ring');
  if (!ring) return;
  const rect = LUDO_YARD_RECT[LUDO_COLORS[pi]];
  if (!rect) return;
  ring.style.display = '';
  ring.style.left = `${rect.left}%`;
  ring.style.top = `${rect.top}%`;
}
// ---------- Ludo Jahat (Sensei 2026-11-09, Part 4) ----------
// Attack blocks, projectiles, hit effects and status overlays. Every
// visual is a real image asset (SVG / WebP sprite) — never a CSS shape
// or emoji as the effect itself.
const LUDO_ATTACK_TILES = [
  { track: 4, kind: 'fire', src: '/assets/ludo-attacks/tile-fire.svg' },
  { track: 17, kind: 'poison', src: '/assets/ludo-attacks/tile-poison.svg' },
  { track: 30, kind: 'bolt', src: '/assets/ludo-attacks/tile-bolt.svg' },
  { track: 43, kind: 'ice', src: '/assets/ludo-attacks/tile-ice.svg' },
];
const LUDO_ATTACK_PROJECTILES = {
  fire: '/assets/ludo-attacks/proj-fireball.svg',
  ice: '/assets/ludo-attacks/proj-ice-pillar.svg',
  poison: '/assets/ludo-attacks/proj-poison.svg',
};
// Attack labels (Sensei 2026-11-10): "Name — Archetype", shown in the
// attack trigger status (the caster's target picker) + defense modal.
const LUDO_ATTACK_NAMES = { fire: '🔥 Api — Knockback', ice: '❄️ Es — Petrified', poison: '☠️ Racun — Debuff', bolt: '⚡ Petir — Disabler' };
const LUDO_COLOR_ID = { red: 'merah', green: 'hijau', yellow: 'kuning', blue: 'biru' };
// ---------- Ludo cards (Sensei 2026-11-10, staging only) ----------
// Client side only: rendering + modals. Deck, hands and prompts are
// server-owned; the snapshot shape is state.cards (see docs/ludo-cards-plan.md §5.2).
const LUDO_CARD_INFO = {
  'anti-bakar': { name: 'Anti-Bakar', effect: 'Batalkan efek serangan Api.' },
  'anti-beku': { name: 'Anti-Beku', effect: 'Batalkan efek serangan Es.' },
  'anti-racun': { name: 'Anti-Racun', effect: 'Batalkan efek serangan Racun.' },
  'anti-petir': { name: 'Anti-Petir', effect: 'Null-kan stun Petir. Pemain lain tanpa kartu tetap kena.' },
  'absolute-defense': { name: 'Absolute Defense', effect: 'Batalkan SEMUA efek serangan.' },
  'anti-step': { name: 'Anti-Step', effect: 'Bidak lain tidak bisa menginjak bidakmu.' },
  'booster-x2': { name: 'Booster ×2', effect: 'Kocok dadu lagi, hasil ×2 di putaran berikut. Dapat 6 tidak trigger bonus roll.' },
  shield: { name: 'Shield', effect: 'Kebal serangan target. (Tidak berlaku untuk Petir & Racun.) Hilang: diserang 1× / gerak 3×.' },
};
const LUDO_CARD_ATTACK_NAMES = { fire: '🔥 Api — Knockback', ice: '❄️ Es — Petrified', poison: '☠️ Racun — Debuff', bolt: '⚡ Petir — Disabler', step: 'Injakan 👣' };
let ludoLastShuffleSeq = -1; // last shuffleSeq seen (deck animates on increase)
let ludoCardRevealShown = null; // card id in the open reveal modal, if any
let ludoCardDefenseSeq = null; // attack|options key of the shown defense prompt
let ludoCardModalKind = null; // 'reveal' | 'discard' | 'defense' | 'detail'
// Kartu panel HTML: 3 hand slots + divider + deck, no remaining count.
// Pure (string in, string out) so it can be smoke-tested without a DOM.
function renderLudoCards(cards) {
  const hand = (cards && Array.isArray(cards.hand)) ? cards.hand : [];
  let html = '<div class="ludo-card-row">';
  for (let i = 0; i < 3; i++) {
    const id = hand[i];
    if (id && LUDO_CARD_INFO[id]) {
      html += `<button type="button" class="ludo-card-slot" onclick="ludoShowHandCard('${id}')" aria-label="Kartu ${escapeHtml(LUDO_CARD_INFO[id].name)}"><img src="/assets/ludo-cards/${id}.svg" alt="${escapeHtml(LUDO_CARD_INFO[id].name)}"></button>`;
    } else {
      html += '<div class="ludo-card-slot empty" aria-hidden="true"></div>';
    }
  }
  const ready = !!(cards && cards.deckReady);
  html += '<div class="ludo-card-divider" aria-hidden="true"></div>'
    + '<div class="ludo-deck-wrap"><button type="button" id="ludo-deck" class="ludo-deck'
    + (ready ? ' ready' : '') + '"'
    + (ready ? ' onclick="ludoCardDraw()"' : ' disabled')
    + ' aria-label="Deck kartu"><span class="ludo-deck-under"></span>'
    + '<span class="ludo-deck-face">🃏</span>'
    + (ready ? '<span class="ludo-draw-badge">DRAW!</span>' : '')
    + '</button><div class="ludo-deck-label">DECK</div></div>'
    + '<div class="ludo-card-hint">Maks 3 kartu.<br>Ketuk kartu<br>untuk detail.</div></div>';
  return html;
}
function ludoCardDraw() {
  const cards = ludoLastM && ludoLastM.state && ludoLastM.state.cards;
  if (!cards || !cards.deckReady || cards.pendingReveal) return;
  send('ludo_card_draw', {});
}
function ludoCardImg(id, cls) {
  return `<img class="${cls}" src="/assets/ludo-cards/${id}.svg" alt="${escapeHtml(LUDO_CARD_INFO[id].name)}">`;
}
function ludoShowCardModal(html, kind) {
  const ov = $('ludo-card-modal');
  const box = $('ludo-card-modal-box');
  if (!ov || !box) return;
  box.innerHTML = html;
  ov.classList.remove('hidden');
  ludoCardModalKind = kind;
}
function ludoHideCardModal(kind) {
  if (kind && ludoCardModalKind !== kind) return;
  const ov = $('ludo-card-modal');
  if (ov) ov.classList.add('hidden');
  ludoCardModalKind = null;
}
function ludoShowReveal(card) {
  if (!card || !LUDO_CARD_INFO[card]) return;
  if (ludoCardRevealShown === card) return; // re-render safe, never re-show
  ludoCardRevealShown = card;
  const info = LUDO_CARD_INFO[card];
  let actions = '';
  if (card === 'booster-x2') {
    actions = '<button type="button" class="btn ludo-use" data-act="use">🎲 Kocok dadu lagi (hasil ×2)</button>';
  } else if (card === 'shield') {
    actions = '<button type="button" class="btn ludo-use" data-act="use">Pasang Shield</button>';
  } else {
    actions = '<button type="button" class="btn ludo-save" data-act="save">💾 Simpan ke tangan</button>'
      + '<button type="button" class="btn ghost" data-act="return">↩️ Kembalikan ke deck</button>';
  }
  ludoShowCardModal('<div class="ludo-card-priv">🔒 Hanya kamu yang melihat kartu ini</div>'
    + ludoCardImg(card, 'ludo-reveal-img')
    + `<h2 class="ludo-card-title">Kamu dapat kartu ${escapeHtml(info.name)}!</h2>`
    + `<p class="ludo-card-text">${escapeHtml(info.effect)}</p>`
    + (card === 'booster-x2' ? '<p class="ludo-card-text"><strong>Booster wajib langsung dipakai!</strong></p>' : '')
    + actions, 'reveal');
  const box = $('ludo-card-modal-box');
  const useBtn = box.querySelector('[data-act="use"]');
  if (useBtn) useBtn.onclick = () => { send('ludo_card_use', { card }); ludoHideCardModal('reveal'); };
  const saveBtn = box.querySelector('[data-act="save"]');
  if (saveBtn) saveBtn.onclick = () => {
    const hand = (ludoLastM && ludoLastM.state && ludoLastM.state.cards && ludoLastM.state.cards.hand) || [];
    if (hand.length >= 3) ludoShowDiscard(hand, card);
    else { send('ludo_card_save', {}); ludoHideCardModal('reveal'); }
  };
  const retBtn = box.querySelector('[data-act="return"]');
  if (retBtn) retBtn.onclick = () => { send('ludo_card_return', {}); ludoHideCardModal('reveal'); };
}
function ludoShowDiscard(hand, revealed) {
  const cards = [...hand, revealed].filter((id) => LUDO_CARD_INFO[id]);
  let minis = '';
  for (const id of cards) {
    minis += `<button type="button" class="ludo-disc" data-card="${id}">`
      + (id === revealed ? '<span class="baru">BARU</span>' : '')
      + ludoCardImg(id, 'ludo-disc-img') + '</button>';
  }
  ludoShowCardModal('<h2 class="ludo-card-title">🗑️ Tangan penuh (3/3)!</h2>'
    + '<p class="ludo-card-text">Pilih <strong>1 kartu</strong> untuk dikembalikan ke deck. Deck langsung di-shuffle.</p>'
    + `<div class="ludo-disc-row">${minis}</div>`
    + '<p class="ludo-card-text small">Ketuk salah satu kartu di atas untuk membuangnya.</p>', 'discard');
  const box = $('ludo-card-modal-box');
  let sent = false;
  box.querySelectorAll('.ludo-disc').forEach((b) => {
    b.onclick = () => {
      if (sent) return;
      sent = true;
      send('ludo_card_discard', { card: b.dataset.card });
      ludoHideCardModal('discard');
    };
  });
}
function ludoShowDefense(attack, options, timeoutMs) {
  const secs = Math.max(1, Math.round((timeoutMs || 7000) / 1000));
  const name = LUDO_CARD_ATTACK_NAMES[attack] || attack;
  let picks = '';
  for (const id of options) {
    if (!LUDO_CARD_INFO[id]) continue;
    picks += `<div class="ludo-pick">${ludoCardImg(id, 'ludo-pick-img')}`
      + `<button type="button" class="btn ${id === 'absolute-defense' ? 'ludo-gold' : 'ludo-use'}" data-card="${id}">🛡️ Pakai ${escapeHtml(LUDO_CARD_INFO[id].name)}</button></div>`;
  }
  ludoShowCardModal(`<h2 class="ludo-card-title">Kamu diserang ${escapeHtml(name)}!</h2>`
    + `<p class="ludo-card-text">Kamu punya <strong>${options.length} kartu</strong> yang bisa menangkisnya — pilih satu, atau biarkan kena.</p>`
    + `<div class="ludo-countbar"><i style="animation-duration:${secs}s"></i></div>`
    + `<div class="ludo-duel">${picks}</div>`
    + `<button type="button" class="btn ghost" data-act="let">Biarkan kena (${secs} detik)</button>`, 'defense');
  const box = $('ludo-card-modal-box');
  let answered = false;
  const answer = (use) => {
    if (answered) return; // exactly one defense answer per prompt
    answered = true;
    send('ludo_card_defense', { use });
    ludoHideCardModal('defense');
  };
  box.querySelectorAll('[data-card]').forEach((b) => { b.onclick = () => answer(b.dataset.card); });
  const letBtn = box.querySelector('[data-act="let"]');
  if (letBtn) letBtn.onclick = () => answer(null);
}
function ludoShowHandCard(id) {
  if (!LUDO_CARD_INFO[id]) return;
  const info = LUDO_CARD_INFO[id];
  ludoShowCardModal(ludoCardImg(id, 'ludo-reveal-img')
    + `<h2 class="ludo-card-title">${escapeHtml(info.name)}</h2>`
    + `<p class="ludo-card-text">${escapeHtml(info.effect)}</p>`
    + '<button type="button" class="btn ghost" data-act="close">Tutup</button>', 'detail');
  const box = $('ludo-card-modal-box');
  const b = box.querySelector('[data-act="close"]');
  if (b) b.onclick = () => ludoHideCardModal('detail');
}
// Sync the card modals from the snapshot: reveal / defense appear when
// the server says so, and close when the snapshot no longer carries them.
function ludoSyncCardModals(st, mySeat) {
  const cards = st.cards || null;
  const revealed = cards && cards.pendingReveal ? cards.pendingReveal.card : null;
  if (revealed) ludoShowReveal(revealed);
  else if (ludoCardRevealShown) {
    ludoCardRevealShown = null;
    ludoHideCardModal('reveal');
    ludoHideCardModal('discard');
  }
  const pd = cards && cards.pendingDefense;
  const mine = pd && pd.victims && pd.victims[mySeat];
  const options = mine && Array.isArray(mine.options)
    ? mine.options.filter((id) => LUDO_CARD_INFO[id]) : [];
  const key = pd && options.length ? `${pd.attack}|${options.join(',')}` : null;
  if (key && key !== ludoCardDefenseSeq) {
    ludoCardDefenseSeq = key;
    ludoShowDefense(pd.attack, options, pd.timeoutMs);
  } else if (!key) {
    ludoCardDefenseSeq = null;
    ludoHideCardModal('defense');
  }
}
// Relocated Info rows: mode + playtime + effect status, under the
// status line. The ludo-playtime id is kept so the 500ms ticker still works.
// Burning + chill (Sensei 2026-11-11): per-token counters, mirroring
// st.effects.frozen. Tim Server sends them under st.effects; a
// top-level st.burning / st.chill is accepted as a fallback.
function ludoEffectRows(st, key) {
  if (st.effects && Array.isArray(st.effects[key])) return st.effects[key];
  if (Array.isArray(st[key])) return st[key];
  return [];
}
function ludoTokenEffect(st, key, pi, ti) {
  const row = ludoEffectRows(st, key)[pi];
  return (row && row[ti]) || 0;
}
function ludoEffectsHTML(st, m, playMs) {
  const eff = st.effects || { frozen: [], poisoned: [], stunned: [], boltLuck: [] };
  // BUG (Sensei 2026-11-10, B4): the labels and values ran together
  // ("Modevs Komputer", "Waktu00:13") — every label now carries its
  // own ": " separator, like the results panel ("Waktu bermain: …").
  let html = `<span>Mode: ${m.players.some((p) => p.isBot) ? 'vs Komputer' : 'Multiplayer'}</span> · ⏱ Waktu: <strong id="ludo-playtime">${fmtPlayTime(playMs)}</strong>`;
  for (let pi = 0; pi < 4; pi++) {
    const epl = ludoPlayerBySeat(m, pi);
    if (!epl) continue;
    if (eff.poisoned[pi] > 0) {
      // Rework (Sensei 2026-11-10): every debuffed seat shows -20%;
      // the picked target additionally shows the halved dice (÷2).
      // Icon split (Sensei 2026-11-10): target keeps the skull (full
      // poison), splash seats show a droplet (cipratan, -20% only).
      const halv = eff.poisonHalved && eff.poisonHalved[pi] > 0;
      html += halv
        ? ` · <span class="ludo-effect-badge">☠️ ${escapeHtml(epl.nickname)} diracun ÷2, −20% (${eff.poisoned[pi]})</span>`
        : ` · <span class="ludo-effect-badge">💧 ${escapeHtml(epl.nickname)} kena cipratan −20% (${eff.poisoned[pi]})</span>`;
    }
    if (eff.stunned[pi]) html += ` · <span class="ludo-effect-badge">⚡ ${escapeHtml(epl.nickname)} stun (${eff.stunned[pi]})</span>`;
    if (eff.boltLuck && eff.boltLuck[pi] > 0) html += ` · <span class="ludo-effect-badge">⚡ ${escapeHtml(epl.nickname)} hoki +${((st.effectTurns && st.effectTurns.boltLuckBonusPct) || 10)}% (${eff.boltLuck[pi]})</span>`;
    (eff.frozen[pi] || []).forEach((n, ti) => {
      if (n > 0) html += ` · <span class="ludo-effect-badge">❄️ ${escapeHtml(epl.nickname)} #${ti + 1} beku (${n})</span>`;
    });
    // Burning (Sensei 2026-11-11): a pawn sent home by fire burns in
    // base for 2 turns and cannot exit on a 6.
    (eff.burning && eff.burning[pi] ? eff.burning[pi] : []).forEach((n, ti) => {
      if (n > 0) html += ` · <span class="ludo-effect-badge">🔥 ${escapeHtml(epl.nickname)} #${ti + 1} terbakar (${n})</span>`;
    });
    // Chill (Sensei 2026-11-11): the 2 neighbours of an ice target
    // catch a 2-turn freeze — same lock as frozen, different look.
    (eff.chill && eff.chill[pi] ? eff.chill[pi] : []).forEach((n, ti) => {
      if (n > 0) html += ` · <span class="ludo-effect-badge">❄️ ${escapeHtml(epl.nickname)} #${ti + 1} chill (${n})</span>`;
    });
  }
  return html;
}
// Avatar-corner status icons (Sensei 2026-11-10, fix 6): each icon is
// wrapped in a fixed 18px box with a small remaining-turn number
// overlaid on its corner — an overlay, never a layout change, so the
// yard slot never resizes when the number ticks down. Bolt luck has
// no icon (its count already shows in the info line), so only poison
// and stun render here. Poison splits by target: the picked target
// keeps the skull, splash seats get the dark-purple bubble icon
// (Sensei 2026-11-10). Pure (string in, string out) for testing.
function ludoStatusBadgesHTML(pi, effects) {
  if (!effects) return '';
  const badges = [];
  if (effects.poisoned && effects.poisoned[pi] > 0) {
    // Missing poisonHalved (old snapshots) reads as splash, never target.
    const halv = effects.poisonHalved && effects.poisonHalved[pi] > 0;
    const icon = halv ? 'icon-poison-status.svg' : 'icon-splash-status.svg';
    const cls = halv ? 'badge-poison' : 'badge-splash';
    const alt = halv ? 'Racun' : 'Cipratan';
    badges.push(`<span class="ludo-status-badge-wrap"><img class="ludo-status-badge ${cls}" src="/assets/ludo-attacks/${icon}" alt="${alt}"><span class="ludo-status-num">${effects.poisoned[pi]}</span></span>`);
  }
  if (effects.stunned && effects.stunned[pi] > 0) {
    badges.push(`<span class="ludo-status-badge-wrap"><img class="ludo-status-badge badge-bolt" src="/assets/ludo-attacks/icon-bolt-status.svg" alt="Stun"><span class="ludo-status-num">${effects.stunned[pi]}</span></span>`);
  }
  // Burning + chill (Sensei 2026-11-11): per-token badges, one per
  // affected pawn — same fixed 18px wrap, so the yard slot never
  // resizes when the number ticks down.
  (effects.burning && effects.burning[pi] ? effects.burning[pi] : []).forEach((n) => {
    if (n > 0) badges.push(`<span class="ludo-status-badge-wrap"><img class="ludo-status-badge badge-burning" src="/assets/ludo-attacks/icon-burning-status.svg" alt="Terbakar"><span class="ludo-status-num">${n}</span></span>`);
  });
  (effects.chill && effects.chill[pi] ? effects.chill[pi] : []).forEach((n) => {
    if (n > 0) badges.push(`<span class="ludo-status-badge-wrap"><img class="ludo-status-badge badge-chill" src="/assets/ludo-attacks/icon-chill-status.svg" alt="Chill"><span class="ludo-status-num">${n}</span></span>`);
  });
  return badges.length ? `<span class="ludo-status-badges">${badges.join('')}</span>` : '';
}
// Effect-visual sequencing (Sensei 2026-11-11): an effect visual must
// not appear before its action finishes. The animation queue is the
// sequencer — a NEW effect (absent in the last synced state) stays
// hidden while the queue is busy, and appears when the queue drains.
// Effects that were already showing stay; effects that ended hide at
// once. ludoShownEffects mirrors what the visuals currently show.
let ludoShownEffects = {
  stunned: [0, 0, 0, 0], poisoned: [0, 0, 0, 0], poisonHalved: [0, 0, 0, 0],
  frozen: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
  // Burning + chill (Sensei 2026-11-11): per-token, like frozen.
  burning: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
  chill: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
};
// Sequenced effect state: a copy of the attack effects with fresh
// effects hidden while the animation queue is busy (their action
// hasn't finished). Records what is shown, so a later render keeps
// showing it. Used by the status badges; the stun and ice overlays
// use the same rule inline.
function ludoSequencedEffects(effects) {
  if (!effects) return effects;
  const out = { poisoned: [], poisonHalved: [], stunned: [] };
  for (const key of ['poisoned', 'poisonHalved', 'stunned']) {
    const arr = effects[key] || [0, 0, 0, 0];
    out[key] = arr.map((v, i) => {
      const prev = (ludoShownEffects[key] && ludoShownEffects[key][i]) || 0;
      const vis = v > 0 && (prev > 0 || !ludoAnimBusy());
      ludoShownEffects[key][i] = vis ? v : 0;
      return vis ? v : 0;
    });
  }
  // Burning + chill (Sensei 2026-11-11): per-token, sequenced exactly
  // like frozen — a fresh effect stays hidden while the attack
  // animation is still playing. Absent keys (old snapshots) stay
  // absent and never crash the sequencer.
  for (const key of ['burning', 'chill']) {
    const arr = effects[key];
    const shown = ludoShownEffects[key];
    if (!arr || !shown) continue;
    out[key] = arr.map((row, pi) => (row || [0, 0, 0, 0]).map((v, ti) => {
      const prev = (shown[pi] && shown[pi][ti]) || 0;
      const vis = v > 0 && (prev > 0 || !ludoAnimBusy());
      shown[pi][ti] = vis ? v : 0;
      return vis ? v : 0;
    }));
  }
  return out;
}
// Stun yard overlay sync (Sensei 2026-11-11): show the kesetrum overlay
// on a stunned seat's yard, tremble its pawns + yard slot. Called from
// renderLudo on every state — the overlay follows live stun state, and
// reduced-motion clients never see it. Sequenced: a fresh stun stays
// hidden while the bolt animation is still playing.
function ludoSyncStunOverlays(st) {
  const board = $('ludo-board');
  if (!board || !st.effects) return;
  for (let pi = 0; pi < 4; pi++) {
    const cur = (st.effects.stunned && st.effects.stunned[pi]) || 0;
    const prev = (ludoShownEffects.stunned && ludoShownEffects.stunned[pi]) || 0;
    const show = cur > 0 && (prev > 0 || !ludoAnimBusy()) && !LUDO_REDUCED_MOTION;
    ludoShownEffects.stunned[pi] = show ? cur : 0;
    const ov = board.querySelector(`.ludo-stun-yard[data-seat="${pi}"]`);
    if (ov) ov.classList.toggle('hidden', !show);
    for (let ti = 0; ti < 4; ti++) {
      const el = ludoTokenEls[ludoTokenKey(pi, ti)];
      if (el) el.classList.toggle('stun-shake', show);
    }
    const slot = board.querySelector(`.ludo-base-name[data-color="${LUDO_COLORS[pi]}"]`);
    if (slot) slot.classList.toggle('stun-shake', show);
  }
}
// Re-sync the sequenced effect visuals from the last state, now that
// the animation queue is idle (their actions have finished). Called
// when the queue drains — the visuals appear the moment the action
// ends, without waiting for the next state update.
function ludoSyncEffectVisuals() {
  if (!ludoLastM) return;
  const st = ludoLastM.state;
  ludoSyncStunOverlays(st);
  const board = $('ludo-board');
  if (!board || !st.effects) return;
  Object.keys(ludoTokenEls).forEach((k) => {
    const km = /^p(\d+)t(\d+)$/.exec(k);
    if (!km) return;
    const pi = Number(km[1]);
    const ti = Number(km[2]);
    const el = ludoTokenEls[k];
    if (!el) return;
    const frozenN = (st.effects.frozen[pi] && st.effects.frozen[pi][ti]) || 0;
    const frozenPrev = (ludoShownEffects.frozen[pi] && ludoShownEffects.frozen[pi][ti]) || 0;
    const frozenShow = frozenN > 0 && (frozenPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.frozen[pi][ti] = frozenShow ? frozenN : 0;
    ludoRenderIce(el, frozenShow ? frozenN : 0);
    // Burning + chill (Sensei 2026-11-11): same sequencer rule as
    // frozen — a fresh effect stays hidden while the attack animation
    // is still playing, and appears when the queue drains.
    const burnN = ludoTokenEffect(st, 'burning', pi, ti);
    const burnPrev = (ludoShownEffects.burning[pi] && ludoShownEffects.burning[pi][ti]) || 0;
    const burnShow = burnN > 0 && (burnPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.burning[pi][ti] = burnShow ? burnN : 0;
    ludoRenderBurning(el, burnShow ? burnN : 0);
    const chillN = ludoTokenEffect(st, 'chill', pi, ti);
    const chillPrev = (ludoShownEffects.chill[pi] && ludoShownEffects.chill[pi][ti]) || 0;
    const chillShow = chillN > 0 && (chillPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.chill[pi][ti] = chillShow ? chillN : 0;
    ludoRenderChill(el, chillShow ? chillN : 0);
    el.classList.toggle('chill-shiver', chillShow);
  });
  const seqEff = ludoSequencedEffects(st.effects);
  board.querySelectorAll('.ludo-base-name').forEach((el) => {
    const pi = LUDO_COLORS.indexOf(el.dataset.color);
    const slot = el.querySelector('.player-slot');
    if (!slot) return;
    slot.querySelectorAll('.ludo-status-badges').forEach((b) => b.remove());
    const pl = ludoPlayerBySeat(ludoLastM, pi);
    if (pl) {
      const badgesHTML = ludoStatusBadgesHTML(pi, seqEff);
      if (badgesHTML) slot.insertAdjacentHTML('beforeend', badgesHTML);
    }
  });
}
// Shield bubble on the pawn wrap: transparent circle + moves-left badge.
function ludoRenderShield(wrap, n) {
  let bubble = wrap.querySelector('.ludo-shield-bubble');
  if (!n || n <= 0) { if (bubble) bubble.remove(); return; }
  if (!bubble) {
    bubble = document.createElement('span');
    bubble.className = 'ludo-shield-bubble';
    bubble.innerHTML = '<span class="ludo-shield-count"></span>';
    wrap.appendChild(bubble);
  }
  const count = bubble.querySelector('.ludo-shield-count');
  if (count) count.textContent = String(n);
}
let ludoStunConfirmedSeq = -1; // stunSeq the player confirmed
let ludoQuakeAttackSeq = -1; // attack seq the warning quake fired for
let ludoIceSvgText = null; // cached fx-ice-block.svg source (inline)
let ludoIceSvgPromise = null;

function ludoCellPos(r, c) { return { left: (c + 0.5) / 15 * 100, top: (r + 0.5) / 15 * 100 }; }
function ludoTrackPos(track) {
  const [r, c] = LUDO_PATH[track];
  return ludoCellPos(r, c);
}
// Pure + testable: the rotation (deg) a right-facing projectile needs
// to fly from `from` to `to` (board % coords).
function ludoAttackAngle(from, to) {
  return Math.atan2(to.top - from.top, to.left - from.left) * 180 / Math.PI;
}
function ludoPlaceFx(el, pos) {
  el.style.left = `${pos.left}%`;
  el.style.top = `${pos.top}%`;
}
// Projectile flight (fire/ice/poison): an <img> glides from the red
// block to its target, rotated to face the flight direction. The
// projectile art faces right (0 deg), so no flip is ever needed.
async function ludoAnimProjectile(kind, from, to) {
  const board = $('ludo-board');
  if (!board) return;
  if (LUDO_REDUCED_MOTION) return;
  const img = document.createElement('img');
  img.className = 'ludo-projectile';
  img.src = LUDO_ATTACK_PROJECTILES[kind];
  img.alt = '';
  img.draggable = false;
  ludoPlaceFx(img, from);
  img.style.transform = `translate(-50%,-50%) rotate(${ludoAttackAngle(from, to)}deg)`;
  board.appendChild(img);
  void img.offsetWidth; // force reflow so the transition starts from `from`
  img.style.left = `${to.left}%`;
  img.style.top = `${to.top}%`;
  await ludoWait(600);
  img.remove();
}
// Sprite-strip hit effects: the explosion (16 frames, ~640ms) and the
// freeze (8 frames, ice rising bottom-to-top, ~480ms). The strip is
// stepped frame-by-frame in JS (background-position i/(n-1)) — exact,
// no CSS-steps rounding.
async function ludoAnimSpriteFx(cls, pos, ms, frames) {
  const board = $('ludo-board');
  if (!board) return;
  if (LUDO_REDUCED_MOTION) return;
  const el = document.createElement('div');
  el.className = cls;
  ludoPlaceFx(el, pos);
  board.appendChild(el);
  for (let i = 0; i < frames; i++) {
    el.style.backgroundPosition = `0 ${(i / (frames - 1)) * 100}%`;
    // eslint-disable-next-line no-await-in-loop
    await ludoWait(ms / frames);
  }
  el.remove();
}
// Bolt flash over a yard (fx-bolt.svg, flicker via CSS).
async function ludoAnimBoltFx(pos) {
  const board = $('ludo-board');
  if (!board) return;
  if (LUDO_REDUCED_MOTION) return;
  const el = document.createElement('div');
  el.className = 'ludo-bolt-fx';
  ludoPlaceFx(el, pos);
  board.appendChild(el);
  await ludoWait(600);
  el.remove();
}
// Board quake (Sensei 2026-11-11, versi konsep): radial offset of one
// board cell from a list of epicentres (grid coords, fractions allowed
// for yard centres). Near the epicentre the jump is biggest (~9px),
// far cells still move (>= 3px) so the whole board spreads, and the
// delay grows with distance so the wave travels outward. The strongest
// epicentre wins per cell. Pure for testing.
function ludoQuakeOffset(r, c, epicenters) {
  let best = { x: 0, y: 0, delay: 0, mag: 0 };
  for (const e of (epicenters || [])) {
    const dx = c - e.c, dy = r - e.r;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d === 0) {
      if (9 > best.mag) best = { x: 0, y: -9, delay: 0, mag: 9 };
      continue;
    }
    const mag = 3 + Math.max(0, 6 - d * 0.8);
    if (mag > best.mag) best = { x: dx / d * mag, y: dy / d * mag, delay: d * 45, mag };
  }
  return { x: best.x, y: best.y, delay: best.delay };
}
// Yard centre in grid coords (fractions), from the dice position.
function ludoYardCenter(seat) {
  const p = LUDO_YARD_DICE_POS[seat];
  return { r: p.top / 100 * 15 - 0.5, c: p.left / 100 * 15 - 0.5 };
}
// Hit epicentres (Sensei 2026-11-11): targeted attacks centre on the
// victim pawn; AOE attacks centre on each victim's yard.
function ludoAttackHitEpicenters(ev) {
  if (ev.attack === 'fire' || ev.attack === 'ice') {
    const [r, c] = ludoCellFor(ev.toPlayer, ev.toProgress, ev.toToken)[0];
    return [{ r, c }];
  }
  if (ev.attack === 'poison') return [ludoYardCenter(ev.toSeat)];
  if (ev.attack === 'bolt') return (ev.victims || []).map((s) => ludoYardCenter(s));
  return [{ r: 7, c: 7 }];
}
let ludoQuakeTimer = 0;
// Play the board quake from the given epicentres (grid coords). The
// grid layer is built once in ludoBuildBoard; this sets each cell's
// jump, adds the classes, expands a ring per epicentre, and cleans up
// on a timer — the call itself resolves at once, so the quake never
// blocks the attack flow or the animation queue.
function ludoQuake(epicenters) {
  const board = $('ludo-board');
  if (!board || LUDO_REDUCED_MOTION) return;
  const grid = board.querySelector('.ludo-quake-grid');
  if (!grid) return;
  const eps = (epicenters && epicenters.length) ? epicenters : [{ r: 7, c: 7 }];
  grid.querySelectorAll('.ludo-quake-cell').forEach((cell) => {
    const o = ludoQuakeOffset(Number(cell.dataset.r), Number(cell.dataset.c), eps);
    cell.style.setProperty('--dx', `${o.x.toFixed(1)}px`);
    cell.style.setProperty('--dy', `${o.y.toFixed(1)}px`);
    cell.style.animationDelay = `${o.delay}ms`;
  });
  grid.classList.remove('quake-on');
  board.classList.remove('quake-on');
  void grid.offsetWidth;
  grid.classList.add('quake-on');
  board.classList.add('quake-on');
  for (const e of eps) {
    const ring = document.createElement('div');
    ring.className = 'ludo-quake-ring go';
    ring.style.left = `${(e.c + 0.5) / 15 * 100}%`;
    ring.style.top = `${(e.r + 0.5) / 15 * 100}%`;
    board.appendChild(ring);
    setTimeout(() => ring.remove(), 900);
  }
  clearTimeout(ludoQuakeTimer);
  ludoQuakeTimer = setTimeout(() => {
    grid.classList.remove('quake-on');
    board.classList.remove('quake-on');
  }, 1400);
}
async function ludoAnimAttackCast(ev, m) {
  if (ev.attack === 'bolt') {
    // Lightning comes from the sky, not from the block: flash each
    // victim yard in turn, then the hit job posts the notice.
    for (const seat of (ev.victims || [])) {
      // eslint-disable-next-line no-await-in-loop
      await ludoAnimBoltFx(LUDO_YARD_DICE_POS[seat]);
    }
    return;
  }
  const from = ludoTrackPos(ev.fromTrack);
  let to = null;
  if (ev.attack === 'poison') to = LUDO_YARD_DICE_POS[ev.toSeat];
  else {
    const [r, c] = ludoCellFor(ev.toPlayer, ev.toProgress, ev.toToken)[0];
    to = ludoCellPos(r, c);
  }
  await ludoAnimProjectile(ev.attack, from, to);
}
async function ludoAnimAttackHit(ev, m) {
  const nameOf = (seat) => {
    const pl = ludoPlayerBySeat(m, seat);
    return pl ? pl.nickname : (LUDO_COLOR_ID[LUDO_COLORS[seat]] || '');
  };
  // Board quake on hit (Sensei 2026-11-11): targeted attacks centre on
  // the victim pawn, AOE attacks on each victim's yard. Blocked hits
  // (defense card) never land, so they never quake.
  if (!ev.blocked) ludoQuake(ludoAttackHitEpicenters(ev));
  if (ev.attack === 'fire') {
    const [r, c] = ludoCellFor(ev.toPlayer, ev.toProgress, ev.toToken)[0];
    const pos = ludoCellPos(r, c);
    await ludoAnimSpriteFx('ludo-explosion', pos, 640, 16);
    // Blocked (fix 4): the hit lands visually, but the token stays and
    // no notice shows — the card banner that follows tells the story.
    if (ev.blocked) return;
    // The victim flies home only AFTER the explosion (its render glide
    // was skipped via movedKeys) — place it at its base slot now.
    const el = ludoTokenEls[ludoTokenKey(ev.toPlayer, ev.toToken)];
    if (el) ludoPlaceInstant(el, ludoTokenPos(ev.toPlayer, -1, ev.toToken));
    ludoShowBoardNotice(`🔥 Bidak ${nameOf(ev.toPlayer)} terbakar!`, 2200);
  } else if (ev.attack === 'ice') {
    const [r, c] = ludoCellFor(ev.toPlayer, ev.toProgress, ev.toToken)[0];
    await ludoAnimSpriteFx('ludo-freeze-fx', ludoCellPos(r, c), 480, 8);
    if (!ev.blocked) ludoShowBoardNotice(`❄️ Bidak ${nameOf(ev.toPlayer)} membeku!`, 2200);
  } else if (ev.attack === 'poison') {
    if (!ev.blocked) ludoShowBoardNotice(`☠️ ${nameOf(ev.toSeat)} diracun!`, 2500);
  } else if (ev.attack === 'bolt') {
    const names = (ev.victims || []).map(nameOf).join(', ');
    ludoShowBoardNotice(`⚡ Petir menyambar ${names}!`, 2500);
  }
}
// Frozen-token overlay: the real fx-ice-block.svg inlined (so JS can
// switch its 3 crack stages) + a fixed-size turn counter badge.
// Counter 4 = intact, 3 = cracks-1, 2 = cracks-2, 1 = cracks-3.
function ludoIceSvg() {
  if (ludoIceSvgText) return Promise.resolve(ludoIceSvgText);
  if (!ludoIceSvgPromise) {
    ludoIceSvgPromise = fetch('/assets/ludo-attacks/fx-ice-block.svg')
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => { ludoIceSvgText = t; return t; })
      .catch(() => null);
  }
  return ludoIceSvgPromise;
}
function ludoApplyIceCracks(overlay, counter) {
  const svg = overlay.querySelector('svg');
  if (!svg) return;
  const show = (id, on) => {
    const g = svg.querySelector('#' + id);
    if (g) g.style.display = on ? '' : 'none';
  };
  show('cracks-1', counter <= 3);
  show('cracks-2', counter <= 2);
  show('cracks-3', counter <= 1);
}
function ludoRenderIce(wrap, counter) {
  let overlay = wrap.querySelector('.ludo-ice-overlay');
  if (counter <= 0) {
    if (overlay) overlay.remove();
    return;
  }
  if (!overlay) {
    overlay = document.createElement('span');
    overlay.className = 'ludo-ice-overlay';
    overlay.innerHTML = '<img src="/assets/ludo-attacks/fx-ice-block.svg" alt="">'
      + `<span class="ludo-ice-count">${counter}</span>`;
    wrap.appendChild(overlay);
    // Upgrade to the inline SVG (crack stages) when it loads.
    ludoIceSvg().then((text) => {
      if (!text || !overlay.isConnected) return;
      overlay.innerHTML = text + `<span class="ludo-ice-count">${counter}</span>`;
      ludoApplyIceCracks(overlay, counter);
    });
  }
  const count = overlay.querySelector('.ludo-ice-count');
  if (count) count.textContent = String(counter);
  ludoApplyIceCracks(overlay, counter);
}
// Burning-token overlay (Sensei 2026-11-11): flames over a pawn stuck
// in base + a fixed-size turn counter, like the ice overlay. The SVG
// is inlined (so the page CSS can flicker its .flame groups and raise
// its .ember dots) after a plain <img> first paint.
let ludoBurningSvgText = null; // cached fx-burning.svg source (inline)
let ludoBurningSvgPromise = null;
function ludoBurningSvg() {
  if (ludoBurningSvgText) return Promise.resolve(ludoBurningSvgText);
  if (!ludoBurningSvgPromise) {
    ludoBurningSvgPromise = fetch('/assets/ludo-attacks/fx-burning.svg')
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => { ludoBurningSvgText = t; return t; })
      .catch(() => null);
  }
  return ludoBurningSvgPromise;
}
function ludoRenderBurning(wrap, counter) {
  let overlay = wrap.querySelector('.ludo-burning-overlay');
  if (counter <= 0) {
    if (overlay) overlay.remove();
    return;
  }
  if (!overlay) {
    overlay = document.createElement('span');
    overlay.className = 'ludo-burning-overlay';
    overlay.innerHTML = '<img src="/assets/ludo-attacks/fx-burning.svg" alt="">'
      + `<span class="ludo-burning-count">${counter}</span>`;
    wrap.appendChild(overlay);
    // Upgrade to the inline SVG (flame flicker) when it loads. The
    // count is re-read live — the counter may have ticked since.
    ludoBurningSvg().then((text) => {
      if (!text || !overlay.isConnected) return;
      const cur = overlay.querySelector('.ludo-burning-count');
      const n = cur ? cur.textContent : String(counter);
      overlay.innerHTML = text + `<span class="ludo-burning-count">${n}</span>`;
    });
  }
  const count = overlay.querySelector('.ludo-burning-count');
  if (count) count.textContent = String(counter);
}
// Chill-token overlay (Sensei 2026-11-11): pale frost + drifting
// snowflakes, NO cracks — visibly different from the frozen ice
// block. Same inline-SVG upgrade as burning (for the .flake drift).
let ludoChillSvgText = null; // cached fx-chill.svg source (inline)
let ludoChillSvgPromise = null;
function ludoChillSvg() {
  if (ludoChillSvgText) return Promise.resolve(ludoChillSvgText);
  if (!ludoChillSvgPromise) {
    ludoChillSvgPromise = fetch('/assets/ludo-attacks/fx-chill.svg')
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => { ludoChillSvgText = t; return t; })
      .catch(() => null);
  }
  return ludoChillSvgPromise;
}
function ludoRenderChill(wrap, counter) {
  let overlay = wrap.querySelector('.ludo-chill-overlay');
  if (counter <= 0) {
    if (overlay) overlay.remove();
    return;
  }
  if (!overlay) {
    overlay = document.createElement('span');
    overlay.className = 'ludo-chill-overlay';
    overlay.innerHTML = '<img src="/assets/ludo-attacks/fx-chill.svg" alt="">'
      + `<span class="ludo-chill-count">${counter}</span>`;
    wrap.appendChild(overlay);
    // Upgrade to the inline SVG (flake drift) when it loads. The
    // count is re-read live — the counter may have ticked since.
    ludoChillSvg().then((text) => {
      if (!text || !overlay.isConnected) return;
      const cur = overlay.querySelector('.ludo-chill-count');
      const n = cur ? cur.textContent : String(counter);
      overlay.innerHTML = text + `<span class="ludo-chill-count">${n}</span>`;
    });
  }
  const count = overlay.querySelector('.ludo-chill-count');
  if (count) count.textContent = String(counter);
}
// Target picker for fire/ice: the server's legal targets pulse and are
// clickable (same pattern as legal moves). Called from renderLudo AND
// from ludoRefreshInputs (which re-applies inputs when the queue drains).
function ludoApplyAttackClickables(m, mySeat) {
  const st = m.state;
  const passBtn = $('btn-ludo-attack-pass');
  const isAttack = st.myPhase === 'attack' && st.turn === mySeat && st.attack;
  if (passBtn) passBtn.classList.toggle('hidden', !isAttack);
  if (!isAttack) return false;
  if (st.attack.kind === 'fire' || st.attack.kind === 'ice') {
    for (const t of (st.attack.targets || [])) {
      const el = ludoTokenEls[ludoTokenKey(t.player, t.token)];
      if (!el) continue;
      el.classList.add('clickable');
      el.onclick = () => send('ludo_attack', { target: { player: t.player, token: t.token } });
    }
  }
  return true;
}
// Capture choice (Sensei 2026-11-10, fix 2): when several enemy pawns
// share the landing square, the mover picks exactly one victim — the
// victim pawns pulse and are clickable (same pattern as legal moves
// and attack targets). Called from renderLudo AND ludoRefreshInputs.
function ludoApplyCaptureClickables(m, mySeat) {
  const st = m.state;
  const pc = st.pendingCapture;
  if (!pc || pc.seat !== mySeat) return false;
  for (const v of (pc.victims || [])) {
    const el = ludoTokenEls[ludoTokenKey(v.player, v.token)];
    if (!el) continue;
    el.classList.add('clickable');
    el.onclick = () => send('ludo_capture_choose', { target: { player: v.player, token: v.token } });
  }
  return true;
}
function ludoBuildBoard(board) {
  board.innerHTML = '';
  const bg = document.createElement('img');
  bg.className = 'ludo-board-bg';
  bg.src = '/assets/ludo-clean/board-full.svg';
  bg.alt = 'Papan Ludo';
  board.appendChild(bg);
  LUDO_COLORS.forEach((color) => {
    const pos = LUDO_BASE_NAME_POS[color];
    const name = document.createElement('div');
    name.className = 'ludo-base-name';
    name.dataset.color = color;
    name.style.left = `${pos.left}%`;
    name.style.top = `${pos.top}%`;
    board.appendChild(name);
  });
// Turn ring: square outline with marching dashes around the turn
  // holder's yard.
  const ring = document.createElement('div');
  ring.id = 'ludo-turn-ring';
  ring.className = 'ludo-turn-ring';
  ring.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none">'
    + '<rect x="2.5" y="2.5" width="95" height="95" fill="none" stroke="#ffffff" stroke-width="4"/>'
    + '<rect x="2.5" y="2.5" width="95" height="95" fill="none" stroke="#a855f7" stroke-width="4"'
    + ' stroke-dasharray="11 9" class="ring-dashes"/></svg>';
  board.appendChild(ring);
  // Yard dice: one dice per player; each player clicks only their own.
  LUDO_COLORS.forEach((color, pi) => {
    const d = document.createElement('button');
    d.id = `ludo-dice-${pi}`;
    d.className = `ludo-yard-dice dice-${color}`;
    d.title = 'Kocok dadu';
    d.dataset.pi = pi;
    const pos = LUDO_YARD_DICE_POS[pi];
    d.style.left = `${pos.left}%`;
    d.style.top = `${pos.top}%`;
    d.innerHTML = '<img src="/assets/ludo-clean/dice-blank.svg" alt="Dadu belum dikocok">';
    board.appendChild(d);
    ludoDiceEls[pi] = d;
  });
  // Center result number (Sensei 2026-11-04).
  const centerNum = document.createElement('div');
  centerNum.id = 'ludo-center-number';
  centerNum.className = 'ludo-center-number hidden';
  board.appendChild(centerNum);
  // Ludo Jahat (Sensei 2026-11-09, Part 4): 4 red attack tiles overlaid
  // on the board (positions from LUDO_PATH, like tokens). They stay in
  // the DOM always; CSS shows them only when the board has .ludo-jahat
  // (mode Normal never shows them, and board-full.svg is untouched).
  for (const t of LUDO_ATTACK_TILES) {
    const [r, c] = LUDO_PATH[t.track];
    const img = document.createElement('img');
    img.className = 'ludo-attack-tile';
    img.dataset.kind = t.kind;
    img.src = t.src;
    img.alt = `Block ${t.kind}`;
    img.draggable = false;
    img.style.left = `${(c + 0.5) / 15 * 100}%`;
    img.style.top = `${(r + 0.5) / 15 * 100}%`;
    board.appendChild(img);
  }
  // Ludo cards: purple draw-block highlight ring (hidden until a
  // pending draw; positioned from LUDO_PATH in renderLudo).
  const drawRing = document.createElement('div');
  drawRing.id = 'ludo-draw-ring';
  drawRing.className = 'ludo-draw-ring hidden';
  board.appendChild(drawRing);
  // Stun yard overlays (Sensei 2026-11-11): one per seat, toggled by
  // renderLudo while that seat is stunned — flash + bolts cover the
  // whole yard (kesetrum). Built once, hidden by default.
  for (let pi = 0; pi < 4; pi++) {
    const rect = LUDO_YARD_RECT[LUDO_COLORS[pi]];
    const ov = document.createElement('div');
    ov.className = 'ludo-stun-yard hidden';
    ov.dataset.seat = String(pi);
    ov.style.left = `${rect.left}%`;
    ov.style.top = `${rect.top}%`;
    ov.innerHTML = '<div class="ludo-stun-flash"></div>'
      + '<div class="ludo-stun-bolt b1"></div>'
      + '<div class="ludo-stun-bolt b2"></div>'
      + '<div class="ludo-stun-bolt b3"></div>';
    board.appendChild(ov);
  }
  // Board quake layer (Sensei 2026-11-11, versi konsep): 15x15 cells
  // over the board. Built once; ludoQuake sets each cell's jump and
  // adds .quake-on when a quake plays.
  const qgrid = document.createElement('div');
  qgrid.className = 'ludo-quake-grid';
  for (let r = 0; r < 15; r++) {
    for (let c = 0; c < 15; c++) {
      const cell = document.createElement('div');
      cell.className = 'ludo-quake-cell';
      cell.dataset.r = String(r);
      cell.dataset.c = String(c);
      qgrid.appendChild(cell);
    }
  }
  board.appendChild(qgrid);
  board.dataset.built = '1';
}
// Board notice (Sensei 2026-11-05): centered text overlay on the board,
// auto-hides after 2s. Used for captures, wins, etc. Same visual language
// as the "Game Start" intro label. Desktop & mobile: centered, responsive.
// Inject notice pop keyframes once.
if (!document.getElementById('ludo-notice-css')) {
  const st = document.createElement('style');
  st.id = 'ludo-notice-css';
  st.textContent = '@keyframes ludoNoticePop{0%{transform:translate(-50%,-50%) scale(.7);opacity:0}100%{transform:translate(-50%,-50%) scale(1);opacity:1}}';
  document.head.appendChild(st);
}
let ludoNoticeTimer = null;
function ludoShowBoardNotice(text, ms) {
  const board = $('ludo-board');
  if (!board) return;
  // A card banner and a board notice never share the screen.
  ludoHideCardBanner();
  // Remove existing notice if any.
  const old = $('ludo-board-notice');
  if (old) old.remove();
  if (ludoNoticeTimer) { clearTimeout(ludoNoticeTimer); ludoNoticeTimer = null; }
  const el = document.createElement('div');
  el.id = 'ludo-board-notice';
  el.textContent = text;
  el.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);'
    + 'font-family:Nunito,sans-serif;font-weight:800;font-size:clamp(14px,3.2vw,22px);'
    + 'color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.6);'
    + 'background:rgba(43,43,51,.78);padding:8px 16px;border-radius:10px;'
    + 'pointer-events:none;z-index:32;white-space:nowrap;max-width:92%;'
    + 'overflow:hidden;text-overflow:ellipsis;'
    + 'animation:ludoNoticePop .25s ease-out;';
  board.appendChild(el);
  ludoNoticeTimer = setTimeout(() => {
    el.style.transition = 'opacity .3s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 320);
    ludoNoticeTimer = null;
  }, ms || 2000);
}
// Card banner (Sensei 2026-11-10, fixes 4+5): centre-screen banner for
// a public card event. A use shows the card visual (SVG) + text; a
// draw shows the category text only (the face stays private to the
// drawing player). The banner job awaits the full 2s in the animation
// queue, so a draw banner is always readable before the use banner
// that follows it — and the turn timer (server-side) never stalls.
function ludoShowCardBanner(ev) {
  const board = $('ludo-board');
  if (!board) return;
  ludoHideCardBanner();
  const old = $('ludo-board-notice');
  if (old) old.remove();
  if (ludoNoticeTimer) { clearTimeout(ludoNoticeTimer); ludoNoticeTimer = null; }
  const el = document.createElement('div');
  el.id = 'ludo-card-banner';
  el.className = 'ludo-card-banner';
  const img = ev.card && LUDO_CARD_INFO[ev.card]
    ? `<img class="ludo-card-banner-img" src="/assets/ludo-cards/${ev.card}.svg" alt="">` : '';
  el.innerHTML = `${img}<span>${escapeHtml(ev.text || '')}</span>`;
  board.appendChild(el);
}
function ludoHideCardBanner() {
  const el = $('ludo-card-banner');
  if (el) el.remove();
}
// Opening animation: for each color (red->green->yellow->blue), draw a
// line from the base following the pawn path to the finish. Then blink
// "Game Start" 1.5s. Purely visual, no server interaction.
async function ludoPlayIntro(board) {
  if (ludoIntroPlaying) return;
  ludoIntroPlaying = true;
  ludoRefreshInputs();
  const COLORS = ['#c43c2a', '#9cbf46', '#f3d149', '#4177b5'];
  // SVG overlay covering the board (viewBox 0 0 100 100 = % coords).
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'ludo-intro-svg';
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:30;';
  board.appendChild(svg);
  // REVISI (Sensei 2026-11-05): garis mulai dari block pertama di luar
  // sangkar (progress 0), durasi 2 detik per warna, dan garis sebelumnya
  // DIHAPUS sebelum garis berikutnya digambar (tidak menumpuk).
  const drawColor = (pi) => new Promise((resolve) => {
    // Clear previous color's path — only one line visible at a time.
    svg.innerHTML = '';
    // Pawn path: progress 0 (first block outside yard) .. 56 (home end).
    const pts = [];
    for (let pr = 0; pr <= 56; pr++) {
      const c = ludoCellCenter(pi, pr, 0);
      pts.push(`${c.left.toFixed(2)},${c.top.toFixed(2)}`);
    }
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    path.setAttribute('points', pts.join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', COLORS[pi]);
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    const len = path.getTotalLength();
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
    // Force reflow so the transition starts from the offset.
    void path.getBoundingClientRect();
    const ms = 2000;
    path.style.transition = `stroke-dashoffset ${ms}ms linear`;
    path.style.strokeDashoffset = '0';
    setTimeout(resolve, ms + 120);
  });
  for (let pi = 0; pi < 4; pi++) {
    // eslint-disable-next-line no-await-in-loop
    await drawColor(pi);
  }
  // Clear the last line before showing "Game Start".
  svg.innerHTML = '';
  // "Game Start" blinking text, no frame — 1.5s.
  const label = document.createElement('div');
  label.id = 'ludo-intro-label';
  label.textContent = 'Game Start';
  label.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);'
    + 'font-family:Nunito,sans-serif;font-weight:900;font-size:clamp(28px,7vw,54px);'
    + 'color:#fff;text-shadow:0 2px 12px rgba(0,0,0,.55),0 0 2px rgba(0,0,0,.8);'
    + 'pointer-events:none;z-index:31;white-space:nowrap;';
  board.appendChild(label);
  // Blink: 3 on/off cycles over 1.5s.
  for (let i = 0; i < 3; i++) {
    // eslint-disable-next-line no-await-in-loop
    await ludoWait(250);
    label.style.opacity = '0';
    // eslint-disable-next-line no-await-in-loop
    await ludoWait(250);
    label.style.opacity = '1';
  }
  svg.remove();
  label.remove();
  ludoIntroPlaying = false;
  ludoRefreshInputs();
}
// AFK overlay (Sensei 2026-11-05): dim the board + "Ambil Alih" button
// when the bot has taken over my seat. Desktop & mobile: overlay covers
// the board only, button big enough to tap.
function ludoRenderAfkOverlay(m, mySeat) {
  const me = mySeat >= 0 ? ludoPlayerBySeat(m, mySeat) : null;
  // Resolved spectating (see resolveSpectating): raw m.spectating may
  // carry a duplicate spectator entry for a real player.
  const imAfk = !!me && !!me.takenOver && !me.leftPermanently && !S.spectating;
  let overlay = $('ludo-afk-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'ludo-afk-overlay';
    overlay.className = 'ludo-afk-overlay hidden';
    overlay.innerHTML = '<div class="ludo-afk-card">'
      + '<p class="ludo-afk-text">Kamu AFK — bot mengambil alih giliranmu.</p>'
      + '<button id="btn-ludo-reclaim" class="btn primary">Ambil Alih</button>'
      + '</div>';
    $('ludo-board').appendChild(overlay);
    $('btn-ludo-reclaim').onclick = () => { send('ludo_reclaim'); };
  }
  overlay.classList.toggle('hidden', !imAfk);
}

function renderLudo(m) {
  ludoLastM = m;
  const st = m.state;
  const board = $('ludo-board');
  if (!board.dataset.built) ludoBuildBoard(board);
  // Ludo Jahat: the red tiles show only in Jahat mode; the header badge
  // shows the room's mode (Normal / Jahat).
  board.classList.toggle('ludo-jahat', st.mode === 'jahat');
  const modeBadge = $('ludo-mode-badge');
  if (modeBadge) {
    modeBadge.textContent = st.mode === 'jahat' ? 'Jahat 😈' : 'Normal';
    modeBadge.classList.toggle('jahat', st.mode === 'jahat');
  }
  const mySeat = ludoMySeat(m);
  // BUG #7 (2026-11-05): the AFK overlay was only refreshed from
  // ludoRefreshInputs, so after reclaim it stayed visible ~20s until
  // the next input refresh. Refresh it on every game_state.
  ludoRenderAfkOverlay(m, mySeat);
  const isMyTurn = st.turn === mySeat;
  const myPhase = st.myPhase || (isMyTurn ? st.phase : 'waiting');
  const legal = new Set((st.legalMoves || []).map((x) => x.token));
  // Collect final token positions; tokens sharing a cell get a small
  // symmetric offset instead of overlapping exactly.
  const tokenList = [];
  st.players.forEach((pl, pi) => {
    // 2026-11-06 (Sensei): kursi tanpa pemain/bot (inactive) tidak
    // menampilkan bidak — zonanya dibiarkan kosong supaya jelas.
    if (pl.active === false) return;
    pl.tokens.forEach((t, ti) => {
      tokenList.push({ pl, pi, ti, pos: ludoTokenPos(pi, t.progress, ti) });
    });
  });
  const stackAt = {};
  tokenList.forEach((item) => {
    const key = `${item.pos.left.toFixed(3)},${item.pos.top.toFixed(3)}`;
    stackAt[key] = (stackAt[key] || 0) + 1;
  });
  const stackSeen = {};
  const finalPos = {};
  const seenKeys = new Set();
  tokenList.forEach((item) => {
    const key = `${item.pos.left.toFixed(3)},${item.pos.top.toFixed(3)}`;
    const n = stackAt[key];
    const idx = stackSeen[key] || 0;
    stackSeen[key] = idx + 1;
    const dx = n > 1 ? (idx - (n - 1) / 2) * 1.4 : 0;
    const tkey = ludoTokenKey(item.pi, item.ti);
    seenKeys.add(tkey);
    finalPos[tkey] = { left: item.pos.left + dx, top: item.pos.top };
    const finished = item.pl.tokens[item.ti].progress === 56;
    let wrap = ludoTokenEls[tkey];
    if (!wrap) {
      wrap = document.createElement('span');
      const img = document.createElement('img');
      img.className = 'ludo-token-img';
      img.src = `/assets/ludo-clean/pawn-${item.pl.color}.svg`;
      img.alt = `Bidak ${item.pl.color}`;
      // BUG #4 (2026-11-07): a native-draggable img swallows the first
      // touch on the yard token (drag detection eats the tap) — the
      // wrap's onclick only fires on the second tap. Same pattern as
      // the emote images (draggable=false + pointer-events none).
      img.draggable = false;
      wrap.appendChild(img);
      ludoTokenEls[tkey] = wrap;
      board.appendChild(wrap);
      wrap.style.left = `${finalPos[tkey].left}%`;
      wrap.style.top = `${finalPos[tkey].top}%`;
    }
    // Preserve in-flight animation classes across renders.
    const flying = ['hopping', 'captured', 'popping', 'homing'].filter((c) => wrap.classList.contains(c));
    wrap.className = `ludo-token-wrap tok-${item.pl.color}`
      + (finished ? ' finished' : '')
      + (flying.length ? ` ${flying.join(' ')}` : '');
    wrap.style.zIndex = item.pi === st.turn ? '3' : '';
    const titlePl = ludoPlayerBySeat(m, item.pi);
    wrap.title = `${titlePl ? titlePl.nickname : item.pl.color} #${item.ti + 1}`;
    wrap.onclick = null;
    // Input gate: clickable only on my move phase, legal token, and
    // only when no animation is playing (impeccable sequencing).
    if (isMyTurn && myPhase === 'move' && !ludoAnimBusy() && legal.has(item.ti) && item.pi === mySeat) {
      wrap.classList.add('clickable');
      wrap.onclick = () => send('ludo_move', { token: item.ti });
    }
    // Ludo Jahat: attack target picker (fire/ice) — the server's legal
    // targets pulse; a tap sends the attack. The pass button lives in
    // ludoApplyAttackClickables (also called when the queue drains).
    if (isMyTurn && myPhase === 'attack' && st.attack
      && (st.attack.kind === 'fire' || st.attack.kind === 'ice')
      && (st.attack.targets || []).some((t) => t.player === item.pi && t.token === item.ti)) {
      wrap.classList.add('clickable');
      wrap.onclick = () => send('ludo_attack', { target: { player: item.pi, token: item.ti } });
    }
    // Ludo Jahat: frozen-token overlay (ice block + turn counter).
    // Sequenced like the stun overlay: a fresh freeze stays hidden
    // while the attack animation is still playing.
    const frozenN = (st.effects && st.effects.frozen[item.pi] && st.effects.frozen[item.pi][item.ti]) || 0;
    const frozenPrev = (ludoShownEffects.frozen[item.pi] && ludoShownEffects.frozen[item.pi][item.ti]) || 0;
    const frozenShow = frozenN > 0 && (frozenPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.frozen[item.pi][item.ti] = frozenShow ? frozenN : 0;
    ludoRenderIce(wrap, frozenShow ? frozenN : 0);
    // Burning (Sensei 2026-11-11): flames over a pawn stuck in base.
    // Same sequencer rule as frozen — never ahead of its action.
    const burnN = ludoTokenEffect(st, 'burning', item.pi, item.ti);
    const burnPrev = (ludoShownEffects.burning[item.pi] && ludoShownEffects.burning[item.pi][item.ti]) || 0;
    const burnShow = burnN > 0 && (burnPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.burning[item.pi][item.ti] = burnShow ? burnN : 0;
    ludoRenderBurning(wrap, burnShow ? burnN : 0);
    // Chill (Sensei 2026-11-11): pale frost + drifting snowflakes, no
    // cracks — visibly different from the frozen ice block. The pawn
    // itself shivers (same centring-preserving pattern as stun-shake).
    const chillN = ludoTokenEffect(st, 'chill', item.pi, item.ti);
    const chillPrev = (ludoShownEffects.chill[item.pi] && ludoShownEffects.chill[item.pi][item.ti]) || 0;
    const chillShow = chillN > 0 && (chillPrev > 0 || !ludoAnimBusy());
    ludoShownEffects.chill[item.pi][item.ti] = chillShow ? chillN : 0;
    ludoRenderChill(wrap, chillShow ? chillN : 0);
    wrap.classList.toggle('chill-shiver', chillShow);
    // Ludo cards: shield bubble + moves-left counter on the pawn.
    const shieldN = (st.effects && st.effects.shield && st.effects.shield[item.pi] && st.effects.shield[item.pi][item.ti]) || 0;
    ludoRenderShield(wrap, shieldN);
  });
  Object.keys(ludoTokenEls).forEach((k) => {
    if (!seenKeys.has(k)) { ludoTokenEls[k].remove(); delete ludoTokenEls[k]; }
  });
  // ---- animation sequencing ----
  const snap = ludoSnap(st);
  const prev = ludoPrevSnap;
  ludoPrevSnap = snap;
  const setDiceFace = (pi, face) => {
    const btn = ludoDiceEls[pi];
    if (!btn) return;
    const img = btn.querySelector('img');
    img.src = face ? `/assets/ludo-clean/dice-${face}.svg` : '/assets/ludo-clean/dice-blank.svg';
    img.alt = face ? `Dadu ${face}` : 'Dadu belum dikocok';
    btn.classList.toggle('six', face === 6);
  };
  if (!prev || ludoCountChanged(prev, snap) >= LUDO_FRESH_THRESHOLD) {
    // Fresh game / rejoin: place everything instantly, drop the queue.
    ludoAnimGen++;
    ludoDiceGen++;
    ludoAnimTokens.clear();
    ludoSetTurnRing(st.turn);
    for (const ev of (st.animEvents || [])) ludoLastAnimId = Math.max(ludoLastAnimId, ev.id);
    Object.values(ludoDiceEls).forEach((b) => b.classList.remove('shaking'));
    ludoAnimChain = Promise.resolve();
    ludoJobsPending = 0;
    ludoQueueStuckSince = 0;
    ludoSetBusy();
    Object.keys(finalPos).forEach((k) => {
      const el = ludoTokenEls[k];
      el.classList.remove('hopping', 'captured', 'popping', 'homing');
      ludoPlaceInstant(el, finalPos[k]);
    });
    for (let pi = 0; pi < 4; pi++) setDiceFace(pi, snap.playerRolls[pi]);
    // Opening animation: brand-new game (nobody rolled, all tokens in base).
    const isBrandNew = (st.playerRolls || []).every((r) => r == null)
      && st.players.every((pl) => pl.tokens.every((t) => t.progress === -1));
    if (isBrandNew && !ludoIntroPlaying) {
      // Fire and forget — intro blocks input via ludoIntroPlaying flag.
      ludoPlayIntro(board);
    }
  } else {
    // Play the server's one-shot animation events strictly in order.
    // Events already seen (re-sent state) are skipped by id.
    const freshEvents = (st.animEvents || []).filter((ev) => ev.id > ludoLastAnimId);
    for (const ev of freshEvents) ludoLastAnimId = Math.max(ludoLastAnimId, ev.id);
    const movedKeys = new Set();
    for (const ev of freshEvents) {
      if (ev.kind === 'dice') {
        sfx('dice-shake'); setTimeout(() => sfx('dice-throw'), 350);
        const roller = ev.player;
        const seq = (ludoDiceSeq[roller] || 0) + 1;
        ludoDiceSeq[roller] = seq;
        const ms = roller === mySeat ? LUDO_DICE_MS_MINE : LUDO_DICE_MS_OTHER;
        ludoEnqueue(async () => {
          if (ludoDiceSeq[roller] !== seq) return; // superseded
          await ludoAnimDice(roller, ev.realValue || ev.value, ms);
          // Ludo Jahat: poisoned roll — the real face shows first, then
          // the poison icon on the number, then the halved value + the
          // "6 → 3" notice. The yard dice settles on the effective value.
          if (ev.realValue && ev.realValue !== ev.value) {
            const numEl = $('ludo-center-number');
            if (numEl) numEl.classList.add('dice-poisoned');
            await ludoWait(500);
            if (numEl) numEl.classList.remove('dice-poisoned');
            ludoShowCenterNumber(ev.value);
            setDiceFace(roller, ev.value);
            const rollerPl = ludoPlayerBySeat(ludoLastM, roller);
            ludoShowBoardNotice(`${rollerPl ? rollerPl.nickname : ''} mengocok ${ev.realValue} → ☠️ jadi ${ev.value}!`, 2500);
          }
        });
      } else if (ev.kind === 'attack_cast') {
        sfx(ev.attack === 'fire' ? 'ludo-fire' : ev.attack === 'ice' ? 'ludo-ice' : ev.attack === 'poison' ? 'ludo-poison' : 'ludo-bolt');
        // Ludo Jahat: projectile flight (fire/ice/poison) or bolt flashes.
        ludoEnqueue(() => ludoAnimAttackCast(ev, m));
      } else if (ev.kind === 'attack_hit') {
        sfx(ev.blocked ? 'td-shield' : 'ludo-capture');
        // Ludo Jahat: the hit effect. Fire: the victim's render glide is
        // skipped (movedKeys) — the hit job places the token home only
        // after the explosion plays.
        if (ev.attack === 'fire') movedKeys.add(ludoTokenKey(ev.toPlayer, ev.toToken));
        ludoEnqueue(() => ludoAnimAttackHit(ev, m));
      } else if (ev.kind === 'move') {
        sfx(ev.to >= 56 ? 'ludo-home' : 'ludo-step');
        const key = ludoTokenKey(ev.player, ev.token);
        movedKeys.add(key);
        ludoTrackJob(key, () => ludoAnimMove(key, ev.player, ev.token, ev.from, ev.to, finalPos[key]));
      } else if (ev.kind === 'capture') {
        sfx('ludo-capture');
        for (const v of (ev.victims || [])) {
          const key = ludoTokenKey(v.player, v.token);
          movedKeys.add(key);
          ludoTrackJob(key, () => ludoAnimCapture(key, v.player, v.token));
        }
        // Board notice simple: "biru memakan kuning" (Sensei 2026-11-05)
        // Format disiapkan untuk fitur kartu: "biru sniper kuning" -> "kuning bertahan"
        ludoEnqueue(() => {
          const COLOR_ID = { red: 'merah', green: 'hijau', yellow: 'kuning', blue: 'biru' };
          const capColor = COLOR_ID[LUDO_COLORS[ev.player]] || '';
          const vicColors = [...new Set((ev.victims || []).map((v) => COLOR_ID[LUDO_COLORS[v.player]]))].join(', ');
          ludoShowBoardNotice(`${capColor} memakan ${vicColors}`);
        });
      } else if (ev.kind === 'card_announce') {
        sfx('ludo-card');
        // Card banner (Sensei 2026-11-10, fixes 4+5): 2s centre-screen,
        // in queue order — after the attack/capture it answers. The job
        // awaits the full display so consecutive banners (draw, then
        // use) never overlap or cut each other short.
        ludoEnqueue(async () => {
          ludoShowCardBanner(ev);
          await ludoWait(2000);
          ludoHideCardBanner();
        });
      } else if (ev.kind === 'nomove') {
        ludoEnqueue(() => ludoWait(600)); // beat so the dice result reads
      } else if (ev.kind === 'turn') {
    if (RK.lastMeta && ev.to === RK.lastMeta.seat) sfx('rocket-turn');
        if (ev.to === mySeat) sfx('ludo-turn');
        // MANDATORY (Sensei 2026-11-04): the ring moves ONLY via the queue,
        // AFTER all prior animations complete. Never jumps ahead.
        // FIX (2026-11-04): server sends {kind:'turn', from, to} — NOT
        // ev.player. Using ev.player gave undefined, ring never moved.
        ludoEnqueue(async () => {
          ludoSetTurnRing(ev.to);
          const ring = $('ludo-turn-ring');
          if (ring) {
            ring.classList.remove('pulse');
            void ring.offsetWidth;
            ring.classList.add('pulse');
            await ludoWait(450);
            ring.classList.remove('pulse');
          }
        });
      } else if (ev.kind === 'win') {
        sfx(ev.player === mySeat ? 'win' : 'lose');
        // Board notice simple: "biru menang!" (Sensei 2026-11-05)
        ludoEnqueue(() => {
          const COLOR_ID = { red: 'merah', green: 'hijau', yellow: 'kuning', blue: 'biru' };
          ludoShowBoardNotice(`${COLOR_ID[LUDO_COLORS[ev.player]]} menang!`, 2500);
        });
        ludoEnqueue(async () => {
          const el = $('ludo-center-number');
          if (el) {
            el.textContent = '🏆';
            el.classList.remove('hidden');
            await ludoWait(2000);
          }
        });
      }
    }
    // Non-moving tokens glide to their final spot (stacking shuffle).
    // Tokens with a pending/in-flight animation are NEVER touched here:
    // their job owns the DOM position until it completes (mandatory).
    Object.keys(finalPos).forEach((k) => {
      if (!movedKeys.has(k) && !ludoAnimTokens.has(k)) {
        const el = ludoTokenEls[k];
        el.style.left = `${finalPos[k].left}%`;
        el.style.top = `${finalPos[k].top}%`;
      }
    });
    // Keep each yard dice showing its player's last roll — except dice
    // with a fresh shake animation queued; those set their face when the
    // shake settles, otherwise the result would pop in before the drama.
    const diceAnimated = new Set(freshEvents.filter((ev) => ev.kind === 'dice').map((ev) => ev.player));
    for (let pi = 0; pi < 4; pi++) {
      if (!diceAnimated.has(pi) && snap.playerRolls[pi] !== prev.playerRolls[pi]) {
        setDiceFace(pi, snap.playerRolls[pi]);
      }
    }
  }
  // Player names in yards (live roster, never hardcoded).
  // Sequenced effects (Sensei 2026-11-11): fresh poison/stun badges
  // stay hidden while the attack animation is still playing.
  const seqEff = ludoSequencedEffects(st.effects);
  board.querySelectorAll('.ludo-base-name').forEach((el) => {
    const pi = LUDO_COLORS.indexOf(el.dataset.color);
    const pl = ludoPlayerBySeat(m, pi);
    // 2026-11-07 (Sensei): yard slot — big avatar centred on the yard's
    // outer corner, name beside it inside the yard band.
    // 2026-11-08 (Sensei): no title badge in the yard — name only.
    el.innerHTML = pl ? playerSlotHTML(pl, { size: 'ludo', noTitle: true }) : '';
    el.classList.toggle('turn', pi === st.turn);
    // Ludo Jahat: status icons on the avatar corner (fixed 18px badges
    // — poison top-right, bolt top-left when both apply). The badges
    // are rebuilt from state on every render, like the name itself.
    // Fix 6 (Sensei 2026-11-10): each icon carries its remaining-turn
    // number as an overlay (ludoStatusBadgesHTML) — the yard slot
    // never changes size when the number ticks down.
    if (pl && st.effects) {
      const badgesHTML = ludoStatusBadgesHTML(pi, seqEff);
      if (badgesHTML) {
        const slot = el.querySelector('.player-slot');
        if (slot) slot.insertAdjacentHTML('beforeend', badgesHTML);
      }
    }
    // Ludo cards: hand count on the player chip (count only, never faces).
    if (pl && st.mode === 'jahat' && st.cards && Array.isArray(st.cards.handCounts)) {
      const nameEl = el.querySelector('.player-name');
      if (nameEl) nameEl.insertAdjacentHTML('beforeend', ` <span class="ludo-hand-count">🃏×${st.cards.handCounts[pi] || 0}</span>`);
    }
  });
  // Stun yard overlays (Sensei 2026-11-11): kesetrum follows live stun state.
  ludoSyncStunOverlays(st);
  // Turn ring visibility: hidden when game over. POSITION is owned by
  // the animation queue (see 'turn' event) — never set synchronously here,
  // otherwise it jumps ahead of unfinished animations (Sensei 2026-11-04).
  const ring = $('ludo-turn-ring');
  if (ring && st.over) ring.style.display = 'none';
  const turnPlayer = ludoPlayerBySeat(m, st.turn);
  $('ludo-turn-badge').textContent = turnPlayer ? `Giliran: ${turnPlayer.nickname}` : '';
  // Yard dice interactivity: only my own dice, only in my roll phase,
  // never while an animation is playing.
  const canRoll = isMyTurn && myPhase === 'roll' && !ludoAnimBusy() && !st.over;
  for (let pi = 0; pi < 4; pi++) {
    const btn = ludoDiceEls[pi];
    if (!btn) continue;
    const mine = pi === mySeat;
    btn.classList.toggle('active', canRoll && mine);
    btn.classList.toggle('dim', !mine || st.over);
    btn.onclick = (mine && canRoll) ? () => send('ludo_roll') : null;
    btn.disabled = !(mine && canRoll);
  }
  // Next button (Sensei 2026-11-04): enabled only when my turn actions
  // are done (rolled + moved, or rolled with no moves). Prevents next
  // player from rolling before I finish my turn.
  // 2026-11-07 (Sensei): canNext + isSolo are the ground truth for the
  // status line too — in a solo vs-computer room Next is never
  // pressable (the turn auto-advances), so the status must never tell
  // the player to tap Next there.
  const canNext = isMyTurn && (myPhase === 'next' || (myPhase === 'stun' && ludoStunConfirmedSeq === st.stunSeq)) && !ludoAnimBusy() && !st.over && !ludoIntroPlaying;
  const isSolo = m.players.every((p) => p.id === m.you || p.isBot);
  const nextBtn = $('btn-ludo-next');
  if (nextBtn) {
    nextBtn.disabled = !canNext;
    nextBtn.classList.toggle('dim', !canNext);
    ludoNextTimerUpdate(canNext);
  }
  // Board quake warning (Sensei 2026-11-11): a pawn landing on an
  // attack block shakes the board from that block — the attack is
  // coming. Edge-detected on st.attack.seq (one quake per attack);
  // enqueued so it plays after the pawn's move glide, and the job
  // resolves fast so the attack flow is never blocked.
  if (st.attack && st.attack.seq !== ludoQuakeAttackSeq) {
    ludoQuakeAttackSeq = st.attack.seq;
    const [br, bc] = LUDO_PATH[st.attack.block];
    ludoEnqueue(async () => {
      ludoQuake([{ r: br, c: bc }]);
      await ludoWait(120);
    });
  }
  // Ludo Jahat: pass-button visibility + poison picker (color buttons).
  // The target clickables are applied in the token loop above and in
  // ludoRefreshInputs; this call only (re)syncs the pass button.
  ludoApplyAttackClickables(m, mySeat);
  // Capture choice (Sensei 2026-11-10, fix 2): victim pawns pulse.
  ludoApplyCaptureClickables(m, mySeat);
  const picker = $('ludo-attack-picker');
  if (picker) {
    if (isMyTurn && myPhase === 'attack' && st.attack && st.attack.kind === 'poison') {
      picker.classList.remove('hidden');
      picker.innerHTML = '<span class="ludo-attack-label">Racun siapa?</span>';
      for (const t of (st.attack.targets || [])) {
        const tpl = ludoPlayerBySeat(m, t.player);
        const b = document.createElement('button');
        b.className = `ludo-poison-btn poison-${LUDO_COLORS[t.player]}`;
        b.textContent = `☠️ ${tpl ? tpl.nickname : LUDO_COLOR_ID[LUDO_COLORS[t.player]]}`;
        b.onclick = () => send('ludo_attack', { target: { player: t.player } });
        picker.appendChild(b);
      }
    } else {
      picker.classList.add('hidden');
      picker.innerHTML = '';
    }
  }
  // Ludo Jahat: stun Confirm (once per stun turn). A 'confirm' modal
  // survives fresh game states (hideModalUnlessConfirm) until the
  // player taps OK — only then does Next become enabled. Re-show it
  // if another confirm (e.g. Keluar?) dismissed it without confirming.
  // Stun text (Sensei 2026-11-10): the full duration comes from
  // st.effectTurns.stun, the remaining turns live from
  // st.effects.stunned — never hardcoded.
  const stunTotal = (st.effectTurns && st.effectTurns.stun) || 2;
  const stunLeft = (st.effects && st.effects.stunned && st.effects.stunned[mySeat]) || 0;
  if (isMyTurn && myPhase === 'stun' && ludoStunConfirmedSeq !== st.stunSeq
    && $('modal').classList.contains('hidden')) {
    showModal('Kamu kena petir! ⚡',
      `<p class="muted">Kamu terkena stun ${stunTotal} turn (sisa ${stunLeft} turn) — tidak bisa kocok dadu atau bergerak. Konfirmasi dulu, lalu ketuk Next.</p>`,
      [{ label: 'OK, paham', cls: 'primary', onClick: () => {
        ludoStunConfirmedSeq = st.stunSeq;
        ludoRefreshInputs();
      } }], 'confirm');
  }
  // Status line.
  let status = '';
  if (st.over) {
    const winPl = st.winner !== null ? ludoPlayerBySeat(m, st.winner) : null;
    status = winPl ? `🏆 Pemenang: ${winPl.nickname}` : 'Game selesai.';
  } else if (st.pendingCapture) {
    // Capture choice (Sensei 2026-11-10, fix 2): the mover picks one
    // victim among the pawns sharing the landing square.
    status = isMyTurn
      ? 'Pilih 1 bidak musuh yang diinjak — ketuk bidak korban yang menyala.'
      : `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} memilih bidak yang diinjak…`;
  } else if (myPhase === 'attack') {
    // Ludo Jahat: the caster picks a target (or passes); the others wait.
    if (isMyTurn) {
      status = st.attack.kind === 'poison'
        ? 'Serangan ☠️ Racun — Debuff! Pilih warna lawan di bawah — atau Lewati serangan.'
        : `Serangan ${LUDO_ATTACK_NAMES[st.attack.kind]}! Ketuk bidak musuh yang menyala — atau Lewati serangan.`;
    } else {
      status = `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} memilih target serangan…`;
    }
  } else if (myPhase === 'stun') {
    // Ludo Jahat: Confirm first, then Next (the button stays disabled
    // until the player confirms — see canNext above).
    if (isMyTurn) {
      status = (ludoStunConfirmedSeq === st.stunSeq)
        ? 'Giliranmu selesai (stun) — ketuk Next untuk lanjut.'
        : `Anda terkena stun ${stunTotal} turn (sisa ${stunLeft} turn) ⚡ — konfirmasi dulu, lalu ketuk Next.`;
    } else {
      status = `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} (stun)…`;
    }
  } else if (myPhase === 'roll') {
    status = isMyTurn ? 'Giliranmu — kocok dadumu di kandang.' : `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} mengocok dadu…`;
  } else if (myPhase === 'move') {
    status = isMyTurn ? `Dadu: ${st.dice} — ketuk bidakmu yang menyala.` : `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} jalan ${st.steps} langkah…`;
  } else if (myPhase === 'next') {
    if (isMyTurn) {
      // Solo: the turn auto-advances, Next is never pressable — never
      // mention it. Multiplayer: mention it only while the button is
      // actually enabled (during the animation beat it is not yet).
      status = (!isSolo && canNext) ? 'Giliranmu selesai — ketuk Next untuk lanjut.' : 'Giliranmu selesai.';
    } else if (turnPlayer && (turnPlayer.isBot || turnPlayer.takenOver)) {
      // Bots auto-click Next on the server (1.5s delay) — they never
      // "tap" anything, so don't say "ketuk Next" for them.
      status = `Menunggu ${turnPlayer.nickname}…`;
    } else {
      status = `Menunggu ${turnPlayer ? turnPlayer.nickname : ''} ketuk Next…`;
    }
  } else {
    status = `Menunggu ${turnPlayer ? turnPlayer.nickname : ''}…`;
  }
  $('ludo-status').textContent = status;
  // Kartu panel (Ludo Jahat): the former Info box is now the hand +
  // deck panel; in Normal mode there are no cards at all.
  const infoEl = $('ludo-info');
  const infoCard = infoEl ? infoEl.closest('.ludo-info-card') : null;
  const isJahat = st.mode === 'jahat';
  if (infoCard) infoCard.classList.toggle('hidden', !isJahat);
  if (infoEl && isJahat) {
    const cards = st.cards || null;
    const handN = cards && Array.isArray(cards.hand) ? cards.hand.length : 0;
    const titleEl = $('ludo-cards-title');
    if (titleEl) titleEl.textContent = `🃏 Kartu (${handN}/3)`;
    infoEl.innerHTML = renderLudoCards(cards);
    if (cards && typeof cards.shuffleSeq === 'number') {
      if (ludoLastShuffleSeq >= 0 && cards.shuffleSeq > ludoLastShuffleSeq) {
        const deck = $('ludo-deck');
        if (deck) {
          deck.classList.add('shuffling');
          setTimeout(() => deck.classList.remove('shuffling'), 1000);
        }
      }
      ludoLastShuffleSeq = cards.shuffleSeq;
    }
  }
  // Info rows (Giliran/Mode/Waktu) moved to the turn line + header:
  // Giliran lives in the header turn badge; Mode, Waktu and the effect
  // status rows live in the line below the status text.
  const effectsEl = $('ludo-effects');
  if (effectsEl) {
    const playMs = S.ludoMeta && S.ludoMeta.playStartedAt
      ? Date.now() - S.ludoMeta.playStartedAt : 0;
    effectsEl.innerHTML = ludoEffectsHTML(st, m, playMs);
  }
  // Purple draw-block ring: positioned from LUDO_PATH, like the
  // attack tiles — never hardcoded pixels.
  const drawRing = $('ludo-draw-ring');
  if (drawRing) {
    const cards = st.cards || null;
    const abs = cards && cards.deckReady ? cards.drawBlock : null;
    if (typeof abs === 'number' && LUDO_PATH[abs]) {
      const pos = ludoTrackPos(abs);
      drawRing.style.left = `${pos.left}%`;
      drawRing.style.top = `${pos.top}%`;
      drawRing.classList.remove('hidden');
    } else {
      drawRing.classList.add('hidden');
    }
  }
  ludoSyncCardModals(st, mySeat);
  // Action log (latest last).
  const logBox = $('ludo-log');
  if (logBox) {
    logBox.innerHTML = '';
    for (const entry of (st.log || [])) {
      const p = document.createElement('p');
      p.className = 'ludo-log-entry';
      p.textContent = entry;
      logBox.appendChild(p);
    }
    logBox.scrollTop = logBox.scrollHeight;
  }
}

// ---------- Rocket & Black Holes (Sensei, 2026-12-27) ----------
// Tower race 6x40 = 240 tiles, boustrophedon from the bottom
// (Sensei, 2026-12-27 23:52: enlarged from 120 + puzzle scenery).
// The server owns every rule; this section only renders
// state.board (cols/rows/tiles/rockets/blackHoles) / state.players
// and plays state.animEvents in order (deduped by id). Board dims
// come from the server board; 6x40/240 is only the fallback.
// Camera: POV only — zoom-out is clamped so at most ~12 rows show,
// never the whole 40-row tower. Pan by drag, zoom by pinch/wheel/+/-.
const ROCKET_TILE_PX = 92; // world tile size; CSS .rocket-world mirrors it (6x92 x 40x92)
const ROCKET_DEFAULT_DIMS = { cols: 6, rows: 40, tiles: 240 };
const ROCKET_COLORS = ['pink', 'purple', 'blue', 'mint', 'yellow', 'orange', 'red', 'teal'];
const ROCKET_ZONE_NAMES = { bumi: 'Zona Bumi', awan: 'Zona Awan', orbit: 'Zona Orbit', galaksi: 'Zona Galaksi' };

// Sanitized board dims from the server board (fallback 6x40=240).
// tiles is always cols*rows so geometry can never disagree.
function rocketBoardDims(board) {
  const ok = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  const cols = board && ok(board.cols, 12) ? board.cols : ROCKET_DEFAULT_DIMS.cols;
  const rows = board && ok(board.rows, 80) ? board.rows : ROCKET_DEFAULT_DIMS.rows;
  return { cols, rows, tiles: cols * rows };
}
// Tile -> board cell. Row 0 is the bottom (1-6 left-to-right), row 1
// runs right-to-left (7 at col 5), tile 240 sits at row 39 col 0.
function rocketTilePos(tile, cols, tiles) {
  const c = cols || ROCKET_DEFAULT_DIMS.cols;
  const t = Math.max(1, Math.min(tiles || ROCKET_DEFAULT_DIMS.tiles, Math.floor(tile) || 1));
  const row = Math.floor((t - 1) / c);
  const inRow = (t - 1) % c;
  return { row, col: row % 2 === 0 ? inRow : c - 1 - inRow };
}
// Four zones of 60 tiles each on the 240 board, matching the puzzle
// scenery bands: forest (bumi) -> clouds (awan) -> sunset (orbit)
// -> starry planets (galaksi).
function rocketZone(tile, tiles) {
  const q = (tiles || ROCKET_DEFAULT_DIMS.tiles) / 4;
  if (tile <= q) return 'bumi';
  if (tile <= q * 2) return 'awan';
  if (tile <= q * 3) return 'orbit';
  return 'galaksi';
}
// Zoom clamp: the minimum scale shows exactly 12 rows of the tower,
// so the full 40 rows can never fit on screen at once (POV rule).
function rocketClampScale(scale, viewH, tilePx) {
  const min = viewH / (12 * (tilePx || 92));
  const max = 2.6;
  if (!Number.isFinite(scale)) return Math.min(max, Math.max(min, 1));
  return Math.min(max, Math.max(min, scale));
}
function rocketVisibleRows(viewH, scale, tilePx) {
  return viewH / ((tilePx || 92) * scale);
}
function rocketCamCenterRow(camY, scale, viewH, tilePx, rows) {
  const r = rows || ROCKET_DEFAULT_DIMS.rows;
  const centerY = ((viewH || 480) / 2 - camY) / (scale || 1);
  return Math.max(0, Math.min(r - 1,
    r - 1 - Math.floor(centerY / (tilePx || 92))));
}
// Camera ensure-visible (Sensei 2026-12-28): "shifting hanya jika
// memang diperlukan, jangan bikin user pusing." The old dead-zone
// (3 fixed rows) shifted for a comfortably visible pawn when zoomed
// out and left the pawn off-screen when zoomed in, and every shift
// re-centred the pawn. This pure helper works in viewport pixels at
// any scale: inside the comfort margins (top 72 / bottom 88 for the
// cam tools + Next pill, sides 48) the camera does not move at all;
// outside, ONLY the violating axis shifts, the minimum that lands
// the pawn on the near comfort target (py 0.30/0.70 viewH,
// px 0.22/0.78 viewW) — never the centre. The shifted axis is
// clamped to the board bounds, so a pawn at a clamped corner is a
// no-op instead of a tween to the same place.
function rocketCamEnsureTarget(camX, camY, scale, viewW, viewH, tile, cols, rows, tiles, tilePx) {
  const tp = tilePx || 92;
  const pos = rocketTilePos(tile, cols, tiles);
  const px = camX + (pos.col + 0.5) * tp * scale;
  const py = camY + (rows - 1 - pos.row + 0.5) * tp * scale;
  let tx = camX;
  let ty = camY;
  if (px < 48 || px > viewW - 48) {
    const targetPx = px < 48
      ? Math.min(viewW - 48, Math.max(48, 0.22 * viewW))
      : Math.max(48, Math.min(viewW - 48, 0.78 * viewW));
    tx = camX + (targetPx - px);
    const worldW = cols * tp * scale;
    tx = worldW <= viewW ? (viewW - worldW) / 2
      : Math.min(0, Math.max(viewW - worldW, tx));
  }
  if (py < 72 || py > viewH - 88) {
    const targetPy = py < 72
      ? Math.min(viewH - 88, Math.max(72, 0.30 * viewH))
      : Math.max(72, Math.min(viewH - 88, 0.70 * viewH));
    ty = camY + (targetPy - py);
    const worldH = rows * tp * scale;
    ty = worldH <= viewH ? (viewH - worldH) / 2
      : Math.min(0, Math.max(viewH - worldH, ty));
  }
  const moved = Math.abs(tx - camX) >= 0.5 || Math.abs(ty - camY) >= 0.5;
  return { x: moved ? tx : camX, y: moved ? ty : camY, moved, px, py };
}
// Tween pacing (Sensei 2026-12-28): duration grows with distance
// (a 55px nudge and a 1094px flight used to share one 520ms
// ease-out, peaking at ~5936px/s). Ease-in-out-cubic starts and
// lands gently. Reduced motion keeps the same minimal shift at a
// short 140ms — never a teleport.
function rocketCamTweenMs(distancePx, reduced) {
  if (reduced) return 140;
  return Math.min(760, Math.max(340, 300 + Math.abs(distancePx || 0) * 0.9));
}
function rocketCamEase(t) {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
// Resize/orientation (Sensei 2026-12-28): the scale NEVER changes on
// its own (clamp only at init + user zoom); the world point at the
// viewport centre stays anchored and only the position is clamped.
function rocketCamResizeTarget(camX, camY, scale, oldW, oldH, newW, newH, cols, rows, tilePx) {
  const tp = tilePx || 92;
  const wx = (oldW / 2 - camX) / scale;
  const wy = (oldH / 2 - camY) / scale;
  let tx = newW / 2 - wx * scale;
  let ty = newH / 2 - wy * scale;
  const worldW = cols * tp * scale;
  const worldH = rows * tp * scale;
  tx = worldW <= newW ? (newW - worldW) / 2
    : Math.min(0, Math.max(newW - worldW, tx));
  ty = worldH <= newH ? (newH - worldH) / 2
    : Math.min(0, Math.max(newH - worldH, ty));
  return { x: tx, y: ty };
}
// Pawns sharing a tile fan out sideways, clamped so the pawn box
// (58px wide, half 29) never leaves the board: 8 pawns on tile 1
// used to fan past the left edge and get clipped (Sensei 2026-12-28).
function rocketPawnFanOffset(index, count, col, cols, tilePx) {
  const tp = tilePx || 92;
  const raw = (index - (count - 1) / 2) * 17;
  const centerX = (col + 0.5) * tp;
  const lo = 29 - centerX;
  const hi = cols * tp - 29 - centerX;
  return Math.min(hi, Math.max(lo, raw));
}
// Off-screen pawn hint (Sensei 2026-12-28): during a rocket flight /
// black-hole drop the camera stays frozen at the portal entrance, so
// the pawn can land outside the viewport; a bump victim gets the
// same hint. This pure helper returns null while the pawn is
// visible — margin = pawn radius (29 world px, scaled), so a pawn
// near the edge no longer false-positives a hint on top of itself —
// else where to pin the edge hint (clamped inside the viewport,
// clear of the cam tools on top and the Next pill at the bottom).
function rocketOffscreenHint(camX, camY, scale, viewW, viewH, tile, cols, rows, tiles, tilePx) {
  const pos = rocketTilePos(tile, cols, tiles);
  const px = camX + (pos.col + 0.5) * (tilePx || 92) * scale;
  const py = camY + (rows - 1 - pos.row + 0.5) * (tilePx || 92) * scale;
  const margin = 29 * scale;
  if (px >= margin && px <= viewW - margin
    && py >= margin && py <= viewH - margin) return null;
  const dir = py < margin ? 'up'
    : py > viewH - margin ? 'down' : px < margin ? 'left' : 'right';
  return {
    dir, tile,
    x: Math.max(70, Math.min(viewW - 70, px)),
    y: dir === 'up' ? 66
      : dir === 'down' ? viewH - 96
        : Math.max(66, Math.min(viewH - 96, py)),
  };
}
// One-shot anim events: keep only ids never seen before (the server
// re-sends the last roll's events on every snapshot).
function rocketFreshEvents(events, seenIds) {
  return (Array.isArray(events) ? events : [])
    .filter((e) => e && typeof e.id === 'number' && !seenIds.has(e.id));
}
// Portal badge (R1-R12 gold/pink, B1-B12 purple). The id is validated
// against the allowlist shape before it ever reaches HTML.
function rocketPortalBadgeHTML(kind, id, role) {
  const safe = /^[RB]\d{1,2}$/.test(String(id || '')) ? String(id) : '';
  if (!safe) return '';
  return `<span class="rk-badge rk-badge-${kind}-${role}">${safe}</span>`;
}
function rocketPortalHTML(kind, portal, role) {
  const badge = rocketPortalBadgeHTML(kind, portal && portal.id, role);
  if (kind === 'rocket' && role === 'from') {
    return `<span class="rk-portal"><img class="rk-portal-img rk-rocket-img" src="assets/rocket/rocket.webp" alt="">${badge}</span>`;
  }
  if (kind === 'blackhole' && role === 'from') {
    return `<span class="rk-portal"><img class="rk-portal-img rk-hole-img" src="assets/rocket/blackhole.webp" alt="">${badge}</span>`;
  }
  const ring = kind === 'rocket' ? 'rk-ring-gold' : 'rk-ring-purple';
  return `<span class="rk-portal"><span class="rk-ring ${ring}"></span>${badge}</span>`;
}
// Deterministic sparkles above the Earth zone (no Math.random, so
// re-renders never reshuffle the stars).
function rocketSparklesHTML(tile, tiles) {
  if (tile <= (tiles || ROCKET_DEFAULT_DIMS.tiles) / 4) return '';
  let out = '';
  for (let i = 0; i < 3; i++) {
    const x = 18 + ((tile * 37 + i * 29) % 64);
    const y = 16 + ((tile * 53 + i * 41) % 62);
    out += `<i class="rk-star" style="left:${x}%;top:${y}%"></i>`;
  }
  return out;
}
// Whole board as one HTML string: 240 semi-transparent rounded
// tiles over the one-piece puzzle scenery, zone pastels, portal art
// + badges from the server board, flag on 1, crown on the finish.
function rocketBoardHTML(board) {
  const dims = rocketBoardDims(board);
  const fromMap = {};
  const toMap = {};
  for (const r of (board && board.rockets) || []) { fromMap[r.from] = ['rocket', r]; toMap[r.to] = ['rocket', r]; }
  for (const b of (board && board.blackHoles) || []) { fromMap[b.from] = ['blackhole', b]; toMap[b.to] = ['blackhole', b]; }
  let out = '';
  for (let tile = 1; tile <= dims.tiles; tile++) {
    const pos = rocketTilePos(tile, dims.cols, dims.tiles);
    const left = (pos.col * 100) / dims.cols;
    const top = ((dims.rows - 1 - pos.row) * 100) / dims.rows;
    const alt = (pos.row + pos.col) % 2 ? ' alt' : '';
    let inner = `<span class="rk-num">${tile}</span>` + rocketSparklesHTML(tile, dims.tiles);
    if (tile === 1) inner += '<span class="rk-flag" aria-hidden="true"><i></i></span>';
    if (tile === dims.tiles) inner += '<span class="rk-crown" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M2.5 8.5 6 5.5l3 2.5L12 3l3 5 3-2.5 3.5 3L19.5 19h-15z" fill="#f5b301" stroke="#b8860b" stroke-width="1" stroke-linejoin="round"/></svg></span>';
    if (fromMap[tile]) inner += rocketPortalHTML(fromMap[tile][0], fromMap[tile][1], 'from');
    if (toMap[tile]) inner += rocketPortalHTML(toMap[tile][0], toMap[tile][1], 'to');
    out += `<div class="rk-tile zone-${rocketZone(tile, dims.tiles)}${alt}${tile === dims.tiles ? ' finish' : ''}" data-tile="${tile}" style="left:${left}%;top:${top}%">${inner}</div>`;
  }
  return out;
}
// Dice face: 3x3 pip grid, value clamped to 1-6 (0 = blank face).
function rocketDiceHTML(value) {
  const faces = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const on = faces[value] || [];
  let out = '';
  for (let i = 0; i < 9; i++) out += `<i class="rk-pip${on.includes(i) ? ' on' : ''}"></i>`;
  return out;
}
// Two-dice contract (Sensei, 2026-12-27): roll event carries
// dice:[a,b] + value:total; state carries dice:[a,b]|null and
// lastRoll:total. Normalize defensively — a stale single-die payload
// degrades to one face + its total instead of breaking the render.
function rocketDicePair(dice, total) {
  const ok = (v) => Number.isInteger(v) && v >= 1 && v <= 6;
  if (Array.isArray(dice) && ok(dice[0]) && ok(dice[1])) {
    return { a: dice[0], b: dice[1], total: dice[0] + dice[1] };
  }
  if (ok(total)) return { a: total, b: null, total };
  if (Number.isInteger(total) && total >= 2 && total <= 12) {
    return { a: null, b: null, total };
  }
  return null;
}
// Yard/status dice: both faces + the total, e.g. [5][6] = 11.
function rocketDicePairHTML(pair) {
  if (!pair) {
    return '<span class="rk-die-face"></span><span class="rk-die-face"></span>';
  }
  let out = `<span class="rk-die-face">${rocketDiceHTML(pair.a || 0)}</span>`;
  if (pair.b != null) out += `<span class="rk-die-face">${rocketDiceHTML(pair.b)}</span>`;
  out += `<span class="rk-dice-sum">= ${pair.total}</span>`;
  return out;
}
// Pre-animation display positions from a fresh event batch: the FIRST
// `from` per seat wins. A roll batch is roll -> move(from=start) ->
// rocket/blackhole(from=portal entrance) -> bump -> ...; taking the
// LAST `from` (the old seeding loop) teleported the pawn onto the
// portal entrance before the dice/walk animation even started, so it
// appeared at its landing tile and only then "walked" (Sensei report
// 2026-12-27 23:41). First-from keeps the pawn at its true pre-roll
// tile until the queue itself moves it step by step.
function rocketAnimSeedPos(events) {
  const seed = {};
  for (const e of events || []) {
    if (!e || e.seat == null || typeof e.from !== 'number') continue;
    if (!(e.seat in seed)) seed[e.seat] = e.from;
  }
  return seed;
}

const RK = {
  sessionKey: '', boardKey: '', seen: new Set(), queue: [], playing: false, gen: 0,
  displayPos: {}, pawnEls: {}, pawnSig: {}, lastMeta: null, lastState: null,
  cam: { x: 0, y: 0, scale: 1 }, camTween: null, camReady: false,
  view: { w: 0, h: 0 },
  // Effect camera hold: holdSeat != null from portal entry until
  // Next / next roll; holdLanded arms the off-screen hint.
  // bumpSeat: bump victim owed an edge hint (no camera follow).
  holdSeat: null, holdLanded: false, bumpSeat: null,
  userHoldUntil: 0, emoteCdUntil: 0, rollPending: false,
  nextSeat: null, nextTimer: null, nextDeadline: 0,
  dims: { cols: 6, rows: 40, tiles: 240 },
};
function rocketReduced() {
  return reducedMotion || document.body.classList.contains('low-gfx');
}
function rocketWait(ms) {
  const wait = rocketReduced() ? Math.min(60, ms) : ms;
  return new Promise((res) => setTimeout(res, wait));
}
function rocketMetaPlayer(m, seat) {
  return ((m && m.players) || []).find((p) => p.seat === seat) || null;
}
function rocketName(m, seat) {
  const p = rocketMetaPlayer(m, seat);
  return p ? (p.nickname || 'Pemain') : 'Pemain';
}
function rocketMySeat(m) {
  const me = ((m && m.players) || []).find((p) => p.id === m.you);
  return me ? me.seat : null;
}
// Leaving the rocket screen stops the animation queue where it stands;
// the next game_state re-syncs pawns to the server truth.
function rocketStopAnims() {
  RK.gen += 1;
  RK.queue = [];
  RK.playing = false;
  rocketClearNext();
  rocketEndEffectHold();
  RK.bumpSeat = null;
  rocketHideDiceOverlay();
  rocketCancelCamTween();
}
function rocketResetSession(key) {
  rocketStopAnims();
  RK.sessionKey = key;
  RK.boardKey = '';
  RK.seen = new Set();
  RK.displayPos = {};
  RK.pawnSig = {};
  RK.camReady = false;
  RK.rollPending = false;
  const pawns = $('rocket-pawns');
  if (pawns) pawns.innerHTML = '';
  RK.pawnEls = {};
}

// Lobby rows: table size 2-8 (leader) + bot-fill toggle. Both mirror
// the Ludo lobby controls; the server resets Ready on any change.
function renderRocketLobbyRows(m) {
  const tdRow = $('tower-role-row');
  if (tdRow) {
    tdRow.classList.toggle('hidden', m.game !== 'tower');
    if (m.game === 'tower') {
      const me = (m.players || []).find((p) => p.id === m.you);
      tdRow.querySelectorAll('#lobby-tower-role .seg-btn').forEach((b) => {
        b.classList.toggle('active', !!me && me.tdRole === b.dataset.role);
        b.disabled = (m.players || []).some((p) => p.id !== m.you && p.tdRole === b.dataset.role);
      });
    }
  }
  const sizeRow = $('rocket-size-row');
  const botRow = $('rocket-bot-row');
  if (!sizeRow || !botRow) return;
  if (m.game !== 'rocket') { sizeRow.classList.add('hidden'); botRow.classList.add('hidden'); return; }
  sizeRow.classList.remove('hidden');
  botRow.classList.remove('hidden');
  const isLeader = m.you === m.leaderId;
  const size = Math.max(2, Math.min(8, m.rocketSize || 4));
  sizeRow.querySelectorAll('#lobby-rocket-size .seg-btn').forEach((b) => {
    b.classList.toggle('active', parseInt(b.dataset.size, 10) === size);
    b.disabled = !isLeader || !!m.isTournament;
  });
  $('rocket-size-note').classList.toggle('hidden', isLeader);
  const box = $('rocket-bot-fill');
  box.checked = m.fillBots !== false;
  box.disabled = !isLeader || !!m.isTournament;
  $('rocket-bot-hint').classList.toggle('hidden', m.fillBots !== false);
}

function renderRocket(m) {
  const st = m.state || {};
  const key = `${m.code}:${m.playStartedAt || ''}`;
  if (key !== RK.sessionKey) rocketResetSession(key);
  RK.lastMeta = m;
  RK.lastState = st;
  RK.rollPending = false;
  rocketSyncBoard(st);
  // Pawns must exist before the first animation plays (rejoin mid-game
  // carries animEvents but no display positions yet): seed missing
  // positions from the events' `from`, else the server position.
  for (const p of st.players || []) {
    rocketEnsurePawn(m, p);
    if (RK.displayPos[p.seat] == null) RK.displayPos[p.seat] = p.position || 1;
  }
  const freshEvents = rocketFreshEvents(st.animEvents, RK.seen);
  const animBusy = RK.playing || RK.queue.length > 0;
  if (!animBusy) {
    // Idle queue: park every pawn that is about to animate at its
    // pre-roll tile (first `from` per seat — see rocketAnimSeedPos).
    const seed = rocketAnimSeedPos(freshEvents);
    for (const seat of Object.keys(seed)) RK.displayPos[seat] = seed[seat];
    rocketPlacePawns(0);
  } else {
    // Mid-animation snapshot (next bot roll, join/leave, reclaim...):
    // the queue owns displayPos and the pawns' CSS transitions.
    // Re-placing with transition 0 here snapped a flying pawn straight
    // onto its rocket/black-hole destination (displayPos is set to
    // ev.to when the flight starts), so the pawn appeared at the
    // destination before the walk animation played. Only brand-new
    // pawn elements (no position yet) get placed.
    rocketPlacePawns(0, true);
  }
  // While animations play, the player list + log would spoil the
  // outcome (final positions / result lines) — hold them until the
  // queue drains (rocketPlayQueue re-renders both at the end).
  if (!RK.playing && !freshEvents.length && RK.nextSeat == null && !RK.queue.length) {
    rocketRenderPlayers(m, st);
    rocketRenderLog(st);
  } else if (!$('rocket-players').children.length) {
    rocketRenderPlayers(m, st);
    rocketRenderLog(st);
  }
  const fresh = rocketEnqueue(st.animEvents);
  if (!RK.playing && !fresh) rocketSyncPawnsToServer();
  if (!RK.camReady) rocketInitCamera(m, st);
  if (!RK.playing) rocketRenderControls(m, st);
  refreshVoiceSeats();
}
function rocketSyncBoard(st) {
  const board = st.board || { rockets: [], blackHoles: [] };
  RK.dims = rocketBoardDims(board);
  const key = JSON.stringify([RK.dims, board.rockets || [], board.blackHoles || []]);
  if (key === RK.boardKey) return;
  RK.boardKey = key;
  const world = $('rocket-world');
  if (world) {
    world.style.width = `${RK.dims.cols * ROCKET_TILE_PX}px`;
    world.style.height = `${RK.dims.rows * ROCKET_TILE_PX}px`;
  }
  $('rocket-tiles').innerHTML = rocketBoardHTML(board);
}
// Player list: tap a row to fly the camera to that pawn.
function rocketRenderPlayers(m, st) {
  const box = $('rocket-players');
  box.innerHTML = '';
  const bySeat = {};
  for (const p of st.players || []) bySeat[p.seat] = p;
  for (const meta of m.players || []) {
    const p = bySeat[meta.seat] || {};
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'rk-player-row'
      + (st.turn === meta.seat && !st.over ? ' is-turn' : '')
      + (meta.id === m.you ? ' is-me' : '');
    row.dataset.seat = meta.seat;
    const color = ROCKET_COLORS.includes(p.color) ? p.color : ROCKET_COLORS[meta.seat % 8];
    const tags = [meta.isBot ? 'BOT' : '', meta.surrendered ? 'menyerah' : '',
      meta.kicked ? 'di-kick' : '', meta.leftPermanently ? 'keluar' : '',
      meta.takenOver ? 'diambil alih bot' : ''].filter(Boolean).join(' · ');
    const posText = p.finished ? `Finis #${p.rank || ''} 👑` : `Kotak ${p.position || 1}`;
    row.innerHTML = `<span class="rk-seat-dot rk-color-${color}"></span>`
      + playerSlotHTML(meta, { size: 'xs', noTitle: true })
      + `<span class="rk-player-meta">${posText}${tags ? `<br><span class="muted">${escapeHtml(tags)}</span>` : ''}</span>`;
    row.onclick = () => { RK.userHoldUntil = 0; rocketEnsureSeat(meta.seat, true); };
    box.appendChild(row);
  }
}
function rocketRenderLog(st) {
  const box = $('rocket-log');
  box.innerHTML = '';
  for (const entry of (st.log || []).slice(-50)) {
    const p = document.createElement('p');
    p.className = 'rocket-log-entry';
    p.textContent = entry;
    box.appendChild(p);
  }
  box.scrollTop = box.scrollHeight;
}
function rocketStatusText(m, st) {
  if (st.over || st.phase === 'over') return 'Permainan selesai! Lihat peringkat akhir ya.';
  if (st.myPhase === 'roll') return 'Giliranmu! Lempar dadunya 🎲';
  return `Giliran ${rocketName(m, st.turn)}…`;
}
function rocketRenderControls(m, st) {
  st = st || RK.lastState || {};
  m = m || RK.lastMeta || {};
  const badge = $('rocket-turn-badge');
  badge.textContent = st.over ? 'Selesai'
    : st.myPhase === 'roll' ? 'Giliranmu' : `Giliran ${rocketName(m, st.turn)}`;
  $('rocket-status').textContent = RK.nextSeat != null && !st.over
    ? `Giliran ${rocketName(m, RK.nextSeat)} — tekan Next ya`
    : rocketStatusText(m, st);
  $('rocket-dice').innerHTML =
    rocketDicePairHTML(rocketDicePair(st.dice, st.lastRoll));
  const me = (m.players || []).find((p) => p.id === m.you);
  const taken = !!(me && me.takenOver && !me.leftPermanently);
  const rollBtn = $('btn-rocket-roll');
  const canRoll = st.myPhase === 'roll' && !st.over && !S.spectating && !taken
    && !RK.playing && RK.nextSeat == null;
  rollBtn.disabled = !canRoll || RK.rollPending;
  rollBtn.textContent = st.myPhase === 'roll' ? '🎲 Lempar Dadu!' : 'Lempar Dadu';
  rollBtn.classList.toggle('rk-roll-ready', canRoll);
  $('btn-rocket-focus').textContent = S.spectating ? 'Fokus giliran' : 'Fokus bidakku';
  const reclaim = $('rocket-reclaim');
  if (taken && !S.spectating) {
    reclaim.innerHTML = '<span>Kursimu sedang dimainkan bot (AFK).</span>'
      + '<button id="btn-rocket-reclaim" class="btn primary small" type="button">Ambil Alih</button>';
    reclaim.classList.remove('hidden');
    $('btn-rocket-reclaim').onclick = () => send('rocket_reclaim');
  } else {
    reclaim.classList.add('hidden');
    reclaim.innerHTML = '';
  }
  rocketMarkTurnPawn(st);
}
function rocketMarkTurnPawn(st) {
  for (const seat of Object.keys(RK.pawnEls)) {
    const el = RK.pawnEls[seat];
    el.classList.toggle('is-turn', Number(seat) === st.turn && !st.over);
    const p = (st.players || []).find((x) => x.seat === Number(seat));
    el.classList.toggle('is-finished', !!(p && p.finished));
  }
}

// Pawns: round avatar head (existing slot helper) + triangle body in
// the seat color, tip pointing at the tile, ellipse shadow, sparkles.
function rocketPawnSignature(meta) {
  return [meta.nickname || '', meta.isAI ? 'ai' : '',
    meta.avatar ? meta.avatar.file || meta.avatar.emoji || meta.avatar.id : '',
    meta.frame ? meta.frame.file || meta.frame.id : ''].join('|');
}
function rocketEnsurePawn(m, stPlayer) {
  const seat = stPlayer.seat;
  const meta = rocketMetaPlayer(m, seat) || { nickname: 'Pemain', seat };
  let el = RK.pawnEls[seat];
  if (!el) {
    el = document.createElement('div');
    el.dataset.seat = seat;
    el.innerHTML = '<span class="rk-pawn-shadow"></span>'
      + '<span class="rk-pawn-inner"><span class="rk-pawn-body"></span>'
      + '<span class="rk-pawn-head"></span>'
      + '<span class="rk-flame"></span><span class="rk-smoke"></span>'
      + '<i class="rk-spark s1"></i><i class="rk-spark s2"></i>'
      + '<span class="rk-pawn-crown">👑</span></span>';
    $('rocket-pawns').appendChild(el);
    RK.pawnEls[seat] = el;
    RK.pawnSig[seat] = '';
  }
  const color = ROCKET_COLORS.includes(stPlayer.color) ? stPlayer.color : ROCKET_COLORS[seat % 8];
  el.className = `rk-pawn rk-color-${color}`
    + (el.classList.contains('is-turn') ? ' is-turn' : '')
    + (el.classList.contains('is-finished') ? ' is-finished' : '')
    + (el.classList.contains('rk-flying') ? ' rk-flying' : '')
    + (el.classList.contains('rk-bumped') ? ' rk-bumped' : '');
  const sig = rocketPawnSignature(meta);
  if (RK.pawnSig[seat] !== sig) {
    RK.pawnSig[seat] = sig;
    el.querySelector('.rk-pawn-head').innerHTML =
      playerSlotHTML(meta, { size: 'xs', noTitle: true });
    el.title = meta.nickname || 'Pemain';
  }
  return el;
}
// Place every pawn from RK.displayPos; pawns sharing a tile fan out
// sideways (up to 8) so every head stays visible.
function rocketPlacePawns(transitionMs, onlyUnplaced) {
  const groups = {};
  for (const seat of Object.keys(RK.displayPos)) {
    const tile = RK.displayPos[seat];
    (groups[tile] = groups[tile] || []).push(Number(seat));
  }
  for (const tile of Object.keys(groups)) {
    const seats = groups[tile].sort((a, b) => a - b);
    const pos = rocketTilePos(Number(tile), RK.dims.cols, RK.dims.tiles);
    seats.forEach((seat, i) => {
      const el = RK.pawnEls[seat];
      if (!el) return;
      if (onlyUnplaced && el.style.left) return;
      const offset = rocketPawnFanOffset(i, seats.length, pos.col, RK.dims.cols, ROCKET_TILE_PX);
      el.style.left = `${((pos.col + 0.5) * 100) / RK.dims.cols}%`;
      el.style.top = `${((RK.dims.rows - 1 - pos.row + 0.62) * 100) / RK.dims.rows}%`;
      el.style.transform = `translate(calc(-50% + ${offset}px), -100%)`;
      el.style.transitionDuration = `${rocketReduced() ? Math.min(60, transitionMs) : transitionMs}ms`;
      el.style.zIndex = 10 + pos.row;
    });
  }
}
function rocketSyncPawnsToServer() {
  // Never sync to the server's final positions while the queue still
  // has animation to play — that is exactly the destination teleport.
  if (RK.playing || RK.queue.length) return;
  const m = RK.lastMeta;
  const st = RK.lastState;
  if (!m || !st) return;
  for (const p of st.players || []) {
    rocketEnsurePawn(m, p);
    RK.displayPos[p.seat] = p.position || 1;
  }
  rocketPlacePawns(320);
  rocketMarkTurnPawn(st);
}

// ---------- camera ----------
// Manual pan/zoom hold: automatic ensure may not override the
// player's own framing for 10s after their last interaction
// (refreshed on every pan/zoom input), unless the pawn is fully
// outside the viewport. Explicit focus (Fokus, tap player, tap
// hint) clears it; Next never does (Sensei 2026-12-28).
const ROCKET_USER_HOLD_MS = 10000;
function rocketViewport() { return $('rocket-viewport'); }
// Position clamp only — the scale is clamped at init + user zoom,
// never on its own (resize used to re-clamp it via this path).
function rocketClampCamPos() {
  const vp = rocketViewport();
  if (!vp) return;
  const vw = vp.clientWidth || 360;
  const vh = vp.clientHeight || 480;
  const worldW = RK.dims.cols * ROCKET_TILE_PX * RK.cam.scale;
  const worldH = RK.dims.rows * ROCKET_TILE_PX * RK.cam.scale;
  RK.cam.x = worldW <= vw ? (vw - worldW) / 2
    : Math.min(0, Math.max(vw - worldW, RK.cam.x));
  RK.cam.y = worldH <= vh ? (vh - worldH) / 2
    : Math.min(0, Math.max(vh - worldH, RK.cam.y));
}
function rocketApplyCam() {
  const vp = rocketViewport();
  const vw = vp ? vp.clientWidth : 0;
  const vh = vp ? vp.clientHeight : 0;
  if (vw && vh) {
    // Viewport changed size since the last apply (rotation while
    // the resize handler could not run, e.g. screen hidden): anchor
    // the world point at the centre, keep the scale exactly.
    if (RK.view.w && (RK.view.w !== vw || RK.view.h !== vh)) {
      const t = rocketCamResizeTarget(RK.cam.x, RK.cam.y, RK.cam.scale,
        RK.view.w, RK.view.h, vw, vh, RK.dims.cols, RK.dims.rows, ROCKET_TILE_PX);
      RK.cam.x = t.x;
      RK.cam.y = t.y;
    }
    RK.view = { w: vw, h: vh };
  }
  rocketClampCamPos();
  const world = $('rocket-world');
  if (world) {
    world.style.transform = `translate(${RK.cam.x}px, ${RK.cam.y}px) scale(${RK.cam.scale})`;
  }
  const label = $('rocket-zone-label');
  if (vp && label) {
    const row = rocketCamCenterRow(RK.cam.y, RK.cam.scale,
      vp.clientHeight || 480, ROCKET_TILE_PX, RK.dims.rows);
    const tile = row * RK.dims.cols + 1;
    label.textContent = ROCKET_ZONE_NAMES[rocketZone(tile, RK.dims.tiles)];
  }
  rocketRenderOffscreenHint();
}
// Cancelling a tween resolves its promise — a cancelled walk-follow
// must never leave an await hanging (Sensei 2026-12-28).
function rocketCancelCamTween() {
  const tw = RK.camTween;
  if (!tw) return;
  RK.camTween = null;
  cancelAnimationFrame(tw.raf);
  tw.resolve();
}
function rocketCamTo(tx, ty) {
  const running = RK.camTween;
  // A new target within 8px of the running target keeps the running
  // tween (and its easing) instead of restarting it — this kills
  // the Next -> roll-follow double-shift stutter.
  if (running && Math.hypot(tx - running.tx, ty - running.ty) <= 8) {
    return running.promise;
  }
  rocketCancelCamTween();
  const fromX = RK.cam.x;
  const fromY = RK.cam.y;
  const distance = Math.hypot(tx - fromX, ty - fromY);
  if (distance < 0.5) return Promise.resolve();
  const dur = rocketCamTweenMs(distance, rocketReduced());
  const start = performance.now();
  let resolveTween;
  const promise = new Promise((resolve) => { resolveTween = resolve; });
  const tw = { tx, ty, raf: 0, promise, resolve: resolveTween };
  RK.camTween = tw;
  const step = (now) => {
    if (RK.camTween !== tw) return;
    const t = Math.min(1, (now - start) / dur);
    const ease = rocketCamEase(t);
    RK.cam.x = fromX + (tx - fromX) * ease;
    RK.cam.y = fromY + (ty - fromY) * ease;
    rocketApplyCam();
    if (t < 1) tw.raf = requestAnimationFrame(step);
    else { RK.camTween = null; tw.resolve(); }
  };
  tw.raf = requestAnimationFrame(step);
  return promise;
}
// The one camera primitive (Sensei 2026-12-28): shift only if the
// pawn is outside the comfort zone, only on the violating axis,
// only to the near comfort target. Automatic calls (walk, roll,
// Next, finish) respect the effect hold (frozen exactly) and the
// manual-pan hold (shift only if the pawn is fully outside the
// viewport). Explicit user focus (Fokus, tap player, tap hint)
// always ensures.
function rocketEnsureVisible(tile, explicit) {
  if (!tile) return Promise.resolve();
  if (!explicit && RK.holdSeat != null) return Promise.resolve();
  const vp = rocketViewport();
  if (!vp) return Promise.resolve();
  const viewW = vp.clientWidth || 360;
  const viewH = vp.clientHeight || 480;
  const target = rocketCamEnsureTarget(RK.cam.x, RK.cam.y, RK.cam.scale,
    viewW, viewH, tile, RK.dims.cols, RK.dims.rows, RK.dims.tiles, ROCKET_TILE_PX);
  if (!target.moved) return Promise.resolve();
  if (!explicit && Date.now() < RK.userHoldUntil) {
    const radius = 29 * RK.cam.scale;
    const fullyOutside = target.px < -radius || target.px > viewW + radius
      || target.py < -radius || target.py > viewH + radius;
    if (!fullyOutside) return Promise.resolve();
  }
  return rocketCamTo(target.x, target.y);
}
function rocketEnsureSeat(seat, explicit) {
  const tile = RK.displayPos[seat];
  if (tile) return rocketEnsureVisible(tile, explicit);
  return Promise.resolve();
}
// Freeze the camera exactly where it is when the pawn enters the
// portal: cancel any walk tween still in flight so not even its
// tail can shift the screen during the effect.
function rocketBeginEffectHold(seat) {
  RK.holdSeat = seat;
  RK.holdLanded = false;
  rocketCancelCamTween();
  rocketRenderOffscreenHint();
}
function rocketEndEffectHold() {
  RK.holdSeat = null;
  RK.holdLanded = false;
  rocketRenderOffscreenHint();
}
// Edge hint to a pawn outside the viewport: the effect-landed pawn
// (after it lands) or a bump victim (most recent first). Tapping it
// is the player's own focus move; nothing shifts on its own. A bump
// victim who becomes visible drops the hint for good.
function rocketRenderOffscreenHint() {
  const btn = $('rocket-offscreen');
  if (!btn) return;
  const vp = rocketViewport();
  const candidates = [RK.bumpSeat,
    RK.holdSeat != null && RK.holdLanded ? RK.holdSeat : null];
  for (const seat of candidates) {
    if (seat == null) continue;
    const tile = RK.displayPos[seat];
    const hint = (vp && tile)
      ? rocketOffscreenHint(RK.cam.x, RK.cam.y, RK.cam.scale,
        vp.clientWidth || 360, vp.clientHeight || 480, tile,
        RK.dims.cols, RK.dims.rows, RK.dims.tiles, ROCKET_TILE_PX)
      : null;
    if (!hint) {
      if (seat === RK.bumpSeat) RK.bumpSeat = null;
      continue;
    }
    const arrow = { up: '▲', down: '▼', left: '◀', right: '▶' }[hint.dir];
    btn.dataset.seat = seat;
    btn.textContent = `${arrow} Kotak ${hint.tile}`;
    btn.setAttribute('aria-label', `Lihat bidak di kotak ${hint.tile}`);
    btn.style.left = `${hint.x}px`;
    btn.style.top = `${hint.y}px`;
    btn.classList.remove('hidden');
    return;
  }
  btn.classList.add('hidden');
}
function rocketZoomAt(cx, cy, factor) {
  const vp = rocketViewport();
  if (!vp) return;
  const vh = vp.clientHeight || 480;
  const old = RK.cam.scale;
  const next = rocketClampScale(old * factor, vh, ROCKET_TILE_PX);
  if (next === old) return;
  const wx = (cx - RK.cam.x) / old;
  const wy = (cy - RK.cam.y) / old;
  RK.cam.scale = next;
  RK.cam.x = cx - wx * next;
  RK.cam.y = cy - wy * next;
  rocketApplyCam();
}
function rocketInitCamera(m, st) {
  const vp = rocketViewport();
  if (!vp || !vp.clientWidth) return;
  RK.camReady = true;
  RK.cam.scale = rocketClampScale(
    Math.min(1.1, vp.clientWidth / (RK.dims.cols * ROCKET_TILE_PX)), vp.clientHeight, ROCKET_TILE_PX);
  const mySeat = rocketMySeat(m);
  const seat = (mySeat != null && RK.displayPos[mySeat]) ? mySeat : st.turn;
  const tile = RK.displayPos[seat] || 1;
  const pos = rocketTilePos(tile, RK.dims.cols, RK.dims.tiles);
  RK.cam.x = vp.clientWidth / 2 - (pos.col + 0.5) * ROCKET_TILE_PX * RK.cam.scale;
  RK.cam.y = vp.clientHeight / 2 - (RK.dims.rows - 1 - pos.row + 0.5) * ROCKET_TILE_PX * RK.cam.scale;
  RK.view = { w: vp.clientWidth, h: vp.clientHeight };
  rocketApplyCam();
}

// ---------- animation queue ----------
function rocketEnqueue(events) {
  const fresh = rocketFreshEvents(events, RK.seen);
  for (const e of fresh) RK.seen.add(e.id);
  if (!fresh.length) return 0;
  RK.queue.push(...fresh);
  rocketPlayQueue();
  return fresh.length;
}
async function rocketPlayQueue() {
  if (RK.playing || RK.nextSeat != null) return;
  RK.playing = true;
  const gen = RK.gen;
  rocketRenderControls(RK.lastMeta, RK.lastState);
  while (RK.queue.length && gen === RK.gen) {
    const ev = RK.queue.shift();
    await rocketPlayEvent(ev, gen);
    if (gen !== RK.gen) return;
    // Turn passed: pause here. The Next button owns what happens
    // next; events already queued behind it (gate cap opened, bot
    // rolled) stay held until Next resolves on THIS client.
    if (ev.kind === 'turn') { rocketArmNext(ev.to); break; }
  }
  if (gen !== RK.gen) return;
  RK.playing = false;
  if (RK.nextSeat == null && !RK.queue.length) {
    rocketSyncPawnsToServer();
    if (RK.lastMeta && RK.lastState) {
      rocketRenderPlayers(RK.lastMeta, RK.lastState);
      rocketRenderLog(RK.lastState);
    }
  }
  rocketRenderControls(RK.lastMeta, RK.lastState);
}
// Next button (Sensei 2026-12-28): after a player's animation the
// camera does NOT jump to the next player. Next appears; focus moves
// only on press, or automatically after 4s. Resolving also acks the
// server gate ('rocket_next'), which is what starts the next
// player's turn timer / bot think / AFK clock — nobody loses time
// to this pause. The countdown bar is a single transform animation;
// the seconds number updates 4x/s.
const ROCKET_NEXT_MS = 4000;
function rocketArmNext(seat) {
  rocketClearNext();
  RK.nextSeat = seat;
  RK.nextDeadline = Date.now() + ROCKET_NEXT_MS;
  const btn = $('btn-rocket-next');
  if (btn) {
    btn.classList.remove('hidden');
    const fill = $('rocket-next-bar-fill');
    if (fill) {
      fill.classList.remove('rk-next-counting');
      void fill.offsetWidth; // restart the 4s bar
      fill.classList.add('rk-next-counting');
    }
  }
  rocketNextTick();
  RK.nextTimer = setInterval(rocketNextTick, 250);
  rocketRenderControls(RK.lastMeta, RK.lastState);
}
function rocketNextTick() {
  if (RK.nextSeat == null) return;
  const leftMs = RK.nextDeadline - Date.now();
  const count = $('rocket-next-count');
  if (count) count.textContent = String(Math.max(0, Math.ceil(leftMs / 1000)));
  if (leftMs <= 0) rocketResolveNext();
}
function rocketClearNext() {
  RK.nextSeat = null;
  RK.nextDeadline = 0;
  if (RK.nextTimer) { clearInterval(RK.nextTimer); RK.nextTimer = null; }
  const btn = $('btn-rocket-next');
  if (btn) btn.classList.add('hidden');
}
function rocketResolveNext() {
  if (RK.nextSeat == null) return;
  const seat = RK.nextSeat;
  rocketClearNext();
  rocketEndEffectHold(); // Next releases the effect camera hold
  RK.bumpSeat = null;
  // Ensure-visible only: a visible next player means zero shift,
  // and a manual pan hold is NOT cleared — auto-Next must never
  // override the player's own framing (Sensei 2026-12-28).
  rocketEnsureSeat(seat);
  send('rocket_next');
  rocketRenderControls(RK.lastMeta, RK.lastState);
  rocketPlayQueue(); // release any held events
}
// Center-screen dice (Sensei, 2026-12-27): every roll event plays
// two big tumbling dice in the middle of the screen for ALL players
// (same server event), lands on faces a and b, then pops the total
// "a + b = total". The pawn only starts walking after this resolves,
// because the move event is next in the queue. The overlay never
// intercepts taps (pointer-events:none in CSS) and is hidden on
// finish, on leaving the screen, and on session reset.
function rocketHideDiceOverlay() {
  const ov = $('rocket-dice-overlay');
  if (ov) ov.classList.add('hidden');
}
async function rocketAnimDiceOverlay(pair, gen) {
  const ov = $('rocket-dice-overlay');
  if (!ov || !pair) { await rocketWait(680); return; }
  const dieA = $('rk-die-a');
  const dieB = $('rk-die-b');
  const totalEl = $('rk-dice-total');
  ov.classList.remove('hidden');
  ov.classList.remove('rk-dice-done');
  totalEl.textContent = '';
  totalEl.classList.remove('rk-total-pop');
  dieB.classList.toggle('hidden', pair.b == null);
  const reduced = rocketReduced();
  if (reduced) {
    dieA.innerHTML = rocketDiceHTML(pair.a || 0);
    dieB.innerHTML = rocketDiceHTML(pair.b || 0);
    totalEl.textContent = pair.b != null
      ? `${pair.a} + ${pair.b} = ${pair.total}` : `${pair.total}`;
    await rocketWait(420);
    if (gen === RK.gen) rocketHideDiceOverlay();
    return;
  }
  dieA.classList.remove('rk-tumble-a');
  dieB.classList.remove('rk-tumble-b');
  void ov.offsetWidth; // restart the tumble keyframes
  dieA.classList.add('rk-tumble-a');
  dieB.classList.add('rk-tumble-b');
  // Faces flicker while tumbling, then settle on the real a and b.
  const flicker = setInterval(() => {
    dieA.innerHTML = rocketDiceHTML(1 + Math.floor(Math.random() * 6));
    dieB.innerHTML = rocketDiceHTML(1 + Math.floor(Math.random() * 6));
  }, 90);
  await rocketWait(880);
  clearInterval(flicker);
  if (gen !== RK.gen) { rocketHideDiceOverlay(); return; }
  dieA.innerHTML = rocketDiceHTML(pair.a || 0);
  dieB.innerHTML = rocketDiceHTML(pair.b || 0);
  dieA.classList.remove('rk-tumble-a');
  dieB.classList.remove('rk-tumble-b');
  dieA.classList.add('rk-die-land');
  dieB.classList.add('rk-die-land');
  totalEl.textContent = pair.b != null
    ? `${pair.a} + ${pair.b} = ${pair.total}` : `${pair.total}`;
  totalEl.classList.add('rk-total-pop');
  await rocketWait(720);
  dieA.classList.remove('rk-die-land');
  dieB.classList.remove('rk-die-land');
  if (gen === RK.gen) {
    ov.classList.add('rk-dice-done');
    await rocketWait(220);
    if (gen === RK.gen) rocketHideDiceOverlay();
  }
}
function rocketSetStatus(text) {
  const el = $('rocket-status');
  if (el) el.textContent = text;
}
async function rocketPlayEvent(ev, gen) {
  const m = RK.lastMeta;
  const name = rocketName(m, ev.seat);
  if (ev.kind === 'roll') {
    sfx('dice-shake'); setTimeout(() => sfx('dice-throw'), 400);
    const pair = rocketDicePair(ev.dice, ev.value);
    const dice = $('rocket-dice');
    dice.innerHTML = rocketDicePairHTML(pair);
    dice.classList.remove('rk-dice-shake');
    void dice.offsetWidth;
    dice.classList.add('rk-dice-shake');
    rocketSetStatus(pair && pair.b != null
      ? `${name} melempar dadu: ${pair.a} + ${pair.b} = ${pair.total} 🎲`
      : `${name} melempar dadu: ${ev.value} 🎲`);
    // A new roll (incl. double-six extra turn, which has no Next)
    // ends any effect hold; ensure-visible resumes here. A pawn
    // already comfortable on screen means no shift at all, so the
    // dice overlay is not played over a moving camera.
    rocketEndEffectHold();
    RK.bumpSeat = null;
    rocketEnsureVisible(RK.displayPos[ev.seat] || 1);
    // Big center-screen dice first; the walk (next event) starts
    // only after the total has landed.
    await rocketAnimDiceOverlay(pair, gen);
  } else if (ev.kind === 'move') {
    for (const tile of ev.path || []) {
      if (gen !== RK.gen) return;
      sfx('rocket-step');
      RK.displayPos[ev.seat] = tile;
      rocketPlacePawns(270);
      rocketEnsureVisible(tile);
      await rocketWait(300);
    }
  } else if (ev.kind === 'rocket') {
    sfx('rocket-launch');
    rocketSetStatus(`🚀 ${name} naik Rocket ${ev.portalId || ''} ke kotak ${ev.to}!`);
    await rocketAnimRocket(ev);
  } else if (ev.kind === 'blackhole') {
    sfx('rocket-blackhole');
    rocketSetStatus(`🌀 ${name} tersedot Black Hole ${ev.portalId || ''} ke kotak ${ev.to}!`);
    await rocketAnimBlackHole(ev);
  } else if (ev.kind === 'bump') {
    sfx('rocket-bump');
    rocketSetStatus(`💥 ${rocketName(m, ev.by)} menabrak ${name} — kembali ke kotak ${ev.to}!`);
    RK.displayPos[ev.seat] = ev.to;
    const el = RK.pawnEls[ev.seat];
    if (el) el.classList.add('rk-bumped');
    rocketPlacePawns(460);
    // No camera follow to the victim (it used to centre them, then
    // Next shifted again): an edge hint points at them instead.
    RK.bumpSeat = ev.seat;
    rocketRenderOffscreenHint();
    await rocketWait(520);
    if (el) el.classList.remove('rk-bumped');
  } else if (ev.kind === 'finish') {
    sfx('rocket-finish');
    rocketSetStatus(`👑 ${name} finis peringkat ${ev.rank}!`);
    RK.displayPos[ev.seat] = RK.dims.tiles;
    rocketPlacePawns(400);
    rocketEnsureVisible(RK.dims.tiles);
    await rocketWait(720);
  } else if (ev.kind === 'extraTurn') {
    sfx('rocket-extra');
    rocketSetStatus(`🎲 Double enam! ${name} dapat giliran lagi!`);
    await rocketWait(420);
  } else if (ev.kind === 'turn') {
    // No camera jump here: rocketPlayQueue arms the Next button
    // right after this event; focus moves on Next / 4s auto.
    rocketSetStatus(`Giliran ${rocketName(m, ev.to)} — tekan Next ya`);
    await rocketWait(160);
  }
}
async function rocketAnimRocket(ev) {
  // Camera frozen at the portal entrance for the whole flight
  // (Sensei 2026-12-28) — no follow to the landing tile.
  rocketBeginEffectHold(ev.seat);
  const el = RK.pawnEls[ev.seat];
  RK.displayPos[ev.seat] = ev.to;
  if (el) {
    el.classList.add('rk-flying');
    const inner = el.querySelector('.rk-pawn-inner');
    if (inner && inner.animate && !rocketReduced()) {
      inner.animate([
        { transform: 'translateY(0) rotate(0deg)' },
        { transform: 'translateY(-64px) rotate(-7deg)', offset: 0.45 },
        { transform: 'translateY(0) rotate(0deg)' },
      ], { duration: 980, easing: 'ease-in-out' });
    }
  }
  rocketPlacePawns(980);
  await rocketWait(1040);
  if (el) el.classList.remove('rk-flying');
  RK.holdLanded = true;
  rocketRenderOffscreenHint();
}
async function rocketAnimBlackHole(ev) {
  // Camera frozen at the portal entrance while the pawn is sucked
  // in and reappears at the drop tile (Sensei 2026-12-28).
  rocketBeginEffectHold(ev.seat);
  const el = RK.pawnEls[ev.seat];
  const inner = el ? el.querySelector('.rk-pawn-inner') : null;
  if (inner && inner.animate && !rocketReduced()) {
    inner.animate([
      { transform: 'rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'rotate(540deg) scale(0)', opacity: 0.2 },
    ], { duration: 540, easing: 'ease-in', fill: 'forwards' });
  }
  await rocketWait(560);
  RK.displayPos[ev.seat] = ev.to;
  rocketPlacePawns(0);
  if (inner && inner.animate && !rocketReduced()) {
    inner.animate([
      { transform: 'rotate(-360deg) scale(0)', opacity: 0.2 },
      { transform: 'rotate(0deg) scale(1)', opacity: 1 },
    ], { duration: 540, easing: 'ease-out', fill: 'forwards' });
  }
  await rocketWait(580);
  if (inner) inner.getAnimations().forEach((a) => a.cancel());
  RK.holdLanded = true;
  rocketRenderOffscreenHint();
}

// ---------- rocket emotes (same stickers/cooldown as Ludo) ----------
function rocketEmoteBtnEl(meta) {
  const b = document.createElement('button');
  b.className = 'emote-btn';
  b.dataset.emote = meta.id;
  b.title = meta.label;
  const img = document.createElement('img');
  img.src = meta.src; img.alt = meta.label; img.loading = 'eager';
  b.appendChild(img);
  b.onclick = () => sendRocketEmote(meta.id);
  return b;
}
function buildRocketQuickEmotes() {
  const wrap = $('rocket-quick-emotes');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (let i = 0; i < Math.min(3, UNO_EMOTES.length); i++) {
    wrap.appendChild(rocketEmoteBtnEl(UNO_EMOTES[i]));
  }
  const more = document.createElement('button');
  more.className = 'emote-btn emote-more';
  more.textContent = 'more';
  more.title = 'Stiker lainnya';
  more.onclick = (ev) => { ev.stopPropagation(); toggleRocketEmotePopup(); };
  wrap.appendChild(more);
}
function toggleRocketEmotePopup() {
  let pop = $('rocket-emote-popup');
  if (pop && !pop.classList.contains('hidden')) { pop.classList.add('hidden'); return; }
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'rocket-emote-popup';
    pop.className = 'hidden';
    pop.innerHTML = '<div class="emote-popup-head"><span>Stiker</span>'
      + '<button class="emote-popup-x" aria-label="Tutup">✕</button></div>'
      + '<div class="emote-grid"></div>';
    $('screen-rocket').appendChild(pop);
    pop.querySelector('.emote-popup-x').onclick = () => pop.classList.add('hidden');
    pop.addEventListener('click', (ev) => ev.stopPropagation());
  }
  const grid = pop.querySelector('.emote-grid');
  grid.innerHTML = '';
  for (const e of UNO_EMOTES) grid.appendChild(rocketEmoteBtnEl(e));
  pop.classList.remove('hidden');
}
function sendRocketEmote(id) {
  if (Date.now() < RK.emoteCdUntil) { toast('Tunggu cooldown dulu ya~'); return; }
  send('rocket_emote', { emote: id });
  RK.emoteCdUntil = Date.now() + EMOTE_COOLDOWN_MS;
  const pop = $('rocket-emote-popup');
  if (pop) pop.classList.add('hidden');
}
function showRocketEmote(seat, emoteId) {
  const meta = findEmote(emoteId);
  const el = RK.pawnEls[seat];
  if (!meta || !el) return;
  el.querySelectorAll('.rk-emote-pop').forEach((n) => n.remove());
  const pop = document.createElement('span');
  pop.className = 'rk-emote-pop';
  const img = document.createElement('img');
  img.src = meta.src; img.alt = meta.label;
  pop.appendChild(img);
  el.appendChild(pop);
  setTimeout(() => {
    const live = RK.pawnEls[seat];
    if (live) live.querySelectorAll('.rk-emote-pop').forEach((n) => n.remove());
  }, EMOTE_SHOW_MS);
}

// ---------- camera input + buttons (wired once at boot) ----------
function initRocketUI() {
  buildRocketQuickEmotes();
  $('btn-rocket-next').onclick = () => rocketResolveNext();
  $('rocket-offscreen').onclick = () => {
    const seat = Number($('rocket-offscreen').dataset.seat);
    rocketEndEffectHold();
    RK.bumpSeat = null;
    RK.userHoldUntil = 0;
    if (Number.isInteger(seat)) rocketEnsureSeat(seat, true);
  };
  $('btn-rocket-roll').onclick = () => {
    if (RK.rollPending || RK.playing || RK.nextSeat != null) return;
    RK.rollPending = true;
    $('btn-rocket-roll').disabled = true;
    send('rocket_roll');
    setTimeout(() => {
      if (RK.rollPending) { RK.rollPending = false; rocketRenderControls(RK.lastMeta, RK.lastState); }
    }, 3000);
  };
  const vp = rocketViewport();
  $('btn-rocket-zoom-in').onclick = () => {
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
    rocketZoomAt(vp.clientWidth / 2, vp.clientHeight / 2, 1.25);
  };
  $('btn-rocket-zoom-out').onclick = () => {
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
    rocketZoomAt(vp.clientWidth / 2, vp.clientHeight / 2, 0.8);
  };
  $('btn-rocket-focus').onclick = () => {
    RK.userHoldUntil = 0;
    const m = RK.lastMeta;
    const mySeat = m ? rocketMySeat(m) : null;
    const seat = (mySeat != null && !S.spectating) ? mySeat
      : (RK.lastState ? RK.lastState.turn : null);
    if (seat != null) rocketEnsureSeat(seat, true);
  };
  vp.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
    const rect = vp.getBoundingClientRect();
    rocketZoomAt(ev.clientX - rect.left, ev.clientY - rect.top,
      Math.exp(-ev.deltaY * 0.0015));
  }, { passive: false });
  const pointers = new Map();
  let pinchDist = 0;
  vp.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.rocket-cam-tools, .rocket-next-btn, .rocket-offscreen-btn')) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    vp.setPointerCapture(ev.pointerId);
    rocketCancelCamTween(); // grabbing the board stops any tween
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });
  vp.addEventListener('pointermove', (ev) => {
    const prev = pointers.get(ev.pointerId);
    if (!prev) return;
    const dx = ev.clientX - prev.x;
    const dy = ev.clientY - prev.y;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
    if (pointers.size === 1) {
      RK.cam.x += dx;
      RK.cam.y += dy;
      rocketApplyCam();
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const rect = vp.getBoundingClientRect();
      const mx = (pts[0].x + pts[1].x) / 2 - rect.left;
      const my = (pts[0].y + pts[1].y) / 2 - rect.top;
      if (pinchDist > 0) rocketZoomAt(mx, my, dist / pinchDist);
      pinchDist = dist;
      RK.cam.x += dx / 2;
      RK.cam.y += dy / 2;
      rocketApplyCam();
    }
  });
  const endPointer = (ev) => {
    pointers.delete(ev.pointerId);
    pinchDist = 0;
    RK.userHoldUntil = Date.now() + ROCKET_USER_HOLD_MS;
  };
  vp.addEventListener('pointerup', endPointer);
  vp.addEventListener('pointercancel', endPointer);
  // Resize/orientation: anchor the world point at the viewport
  // centre, scale untouched, position clamped only. Runs even off
  // the rocket screen when the viewport has a size; a hidden
  // viewport (size 0) is caught by rocketApplyCam on return.
  window.addEventListener('resize', () => {
    const w = vp.clientWidth;
    const h = vp.clientHeight;
    if (!w || !h) return;
    if (RK.view.w && (RK.view.w !== w || RK.view.h !== h)) {
      rocketCancelCamTween();
      const t = rocketCamResizeTarget(RK.cam.x, RK.cam.y, RK.cam.scale,
        RK.view.w, RK.view.h, w, h, RK.dims.cols, RK.dims.rows, ROCKET_TILE_PX);
      RK.cam.x = t.x;
      RK.cam.y = t.y;
      RK.view = { w, h };
    }
    rocketApplyCam();
  });
}

// ---------- wire up ----------
document.addEventListener('DOMContentLoaded', () => {
  for (const b of document.querySelectorAll('.game-card')) {
    b.onclick = () => enterGame(b.dataset.game);
  }
  $('btn-back-menu').onclick = () => showScreen('screen-landing');
  // 2026-11-09 (Sensei): manual login retry — shown when the
  // automatic backoff gave up, so the user is never a silent guest.
  $('login-retry').onclick = retryLogin;
  // 2026-11-06 (Fase 4): eye icon in every chat panel head.
  document.querySelectorAll('.chat-eye').forEach((b) => {
    b.onclick = () => toggleSpectatorList(b.closest('.chat-panel'));
  });
  $('btn-ngintip').onclick = () => openNgintip();
  // Home interaktif (Sensei 2026-11-19): See more collapse button,
  // Arona companion tap, status-strip avatar -> Me screen.
  $('btn-hide-more').onclick = () => toggleHomeMore();
  $('home-arona-btn').onclick = tapHomeArona;
  $('home-avatar').onclick = () => showScreen('screen-profile');
  $('btn-spectate-exit').onclick = exitSpectating;
  $('btn-back-ngintip').onclick = () => showScreen('screen-landing');
  $('btn-watch-refresh').onclick = () => refreshWatchList();
  // Turnamen (Sensei 2026-11-21).
  $('btn-tournament').onclick = () => openTournamentList();
  $('btn-back-tournament-list').onclick = () => showScreen('screen-landing');
  $('btn-tournament-refresh').onclick = () => refreshTournamentList();
  $('btn-tournament-create').onclick = () => openTournamentCreate();
  $('btn-back-tournament-create').onclick = () => openTournamentList();
  document.querySelectorAll('#tournament-game .seg-btn').forEach((b) => {
    b.onclick = () => selectTournamentGame(b.dataset.game);
  });
  $('btn-tournament-submit').onclick = () => submitTournamentCreate();
  // Turnamen v2 — pendaftaran + arsip (Fase 1, 2026-11-25).
  $('btn-tournament-v2').onclick = () => openTournamentV2List();
  $('btn-back-t2-list').onclick = () => openTournamentList();
  $('btn-t2-refresh').onclick = () => refreshTournamentV2List();
  $('btn-t2-create').onclick = () => openTournamentV2Create();
  $('btn-t2-archive').onclick = () => openTournamentArchive();
  $('btn-back-t2-create').onclick = () => openTournamentV2List();
  document.querySelectorAll('#t2-game .seg-btn').forEach((b) => {
    b.onclick = () => selectTournamentV2Game(b.dataset.game);
  });
  $('btn-t2-submit').onclick = () => submitTournamentV2Create();
  $('btn-back-t2-archive').onclick = () => openTournamentV2List();
  $('btn-t2-archive-refresh').onclick = () => refreshTournamentArchive();
  $('btn-back-t2-detail').onclick = () => (S.t2DetailFrom === 'archive' ? openTournamentArchive() : openTournamentV2List());
  $('btn-t2-detail-refresh').onclick = () => refreshTournamentV2Detail();
  $('btn-destroy-tournament').onclick = () => {
    showModal('Hancurkan room turnamen?',
      '<p class="muted">Semua pemain dikeluarkan dan room ditutup. Tindakan ini tidak bisa dibatalkan.</p>',
      [
        { label: 'Ya, hancurkan', cls: 'danger', onClick: () => { if (S.roomCode) forgetRefereeRoom(S.roomCode); send('ref_destroy'); } },
        { label: 'Batal', cls: 'ghost', onClick: null },
      ], 'confirm');
  };
  // Referee bar + pause banner (in-game, referee only). Pause/resume
  // both route through ref_pause/ref_resume — the server owns the
  // 5-minute cap + auto-resume, so a double-tap is harmless.
  $('btn-ref-pause').onclick = () => send(S.paused ? 'ref_resume' : 'ref_pause');
  $('btn-pause-resume').onclick = () => send('ref_resume');
  $('btn-ref-players').onclick = () => openRefSheet();
  $('ref-sheet-close').onclick = () => closeRefSheet();
  $('ref-sheet-backdrop').onclick = (e) => { if (e.target.id === 'ref-sheet-backdrop') closeRefSheet(); };
  // MABAR.io tab bar
  document.querySelectorAll('#tabbar .tab').forEach((b) => {
    b.onclick = () => showScreen(
      { home: 'screen-landing', profile: 'screen-profile', settings: 'screen-settings' }[b.dataset.tab]);
  });
  $('set-sound').onchange = (e) => setSound(e.target.checked);
  document.querySelectorAll('#set-gfx .seg-btn').forEach((b) => {
    b.onclick = () => setGfx(b.dataset.gfx);
  });
  // Fase 6: dark mode + skin lokal (UNO back / aksen Ludo).
  $('set-dark').onchange = (e) => setDarkMode(e.target.checked);
  document.querySelectorAll('#set-uno-back .seg-btn').forEach((b) => {
    b.onclick = () => setUnoBack(b.dataset.unoBack);
  });
  document.querySelectorAll('#set-ludo-accent .seg-btn').forEach((b) => {
    b.onclick = () => setLudoAccent(b.dataset.ludoAccent);
  });
  $('btn-ping').onclick = runPing;
  // Logout (Sensei 2026-11-08): the ONLY logout button, in Settings,
  // behind a Yes/No confirm (confirmLogout).
  $('btn-logout-settings').onclick = confirmLogout;
  // Release announce: re-read the current "Yang Baru" from Settings.
  $('btn-announce').onclick = () => openAnnounce();
  $('btn-testbot').onclick = openTestBot;
  $('btn-ludo-bot').onclick = () => {
    if (!ensureHello()) return;
    // Ludo Jahat (Sensei 2026-11-09, Part 4): solo mode from the picker.
    send('create_ludo_bot_room', { mode: $('ludo-bot-mode').value });
  };

  $('btn-leavegame-ludo').onclick = confirmLeaveGame;
  $('btn-surrender-ludo').onclick = confirmSurrender;
  $('btn-rocket-bot').onclick = () => {
    if (!ensureHello()) return;
    const size = Math.max(2, Math.min(8, parseInt($('rocket-bot-size').value, 10) || 4));
    send('create_rocket_bot_room', { size });
  };
  $('btn-leavegame-rocket').onclick = confirmLeaveGame;
  $('btn-surrender-rocket').onclick = confirmSurrender;
  initRocketUI();
  buildLudoQuickEmotes();
  const nextBtnInit = $('btn-ludo-next');
  if (nextBtnInit) nextBtnInit.onclick = () => {
    if (ludoNextTimer) { clearInterval(ludoNextTimer); ludoNextTimer = null; }
    ludoNextWasEnabled = false;
    ludoNextBadge(null);
    send('ludo_next');
  };
  document.querySelectorAll('.ai-btn').forEach((b) => {
    b.onclick = () => send('create_chess_ai_room', { persona: b.dataset.persona });
  });
  // v40: ketuk avatar di Me -> menu pilihan (Avatar / Bingkai) ->
  // picker modal (bukan lagi picker inline). Tutup tanpa Simpan = batal.
  $('profile-avatar').onclick = () => openAvatarMenu();
  $('btn-picker-back').onclick = () => closePicker(false);
  $('btn-picker-close').onclick = () => closePicker(false);
  initProfileTabs();
  // v39: picker choices only apply on Save (staged until then).
  $('btn-save-avatar').onclick = saveAvatarPick;
  $('btn-save-frame').onclick = saveFramePick;
  $('btn-profile-save-nick').onclick = saveNickFromProfile;
  $('btn-profile-edit').onclick = openProfileEdit;
  $('btn-profile-edit-close').onclick = closeProfileEdit;
  // Fase 4: toko — Me -> tombol toko -> toko -> kembali ke Me.
  // Sensei 2026-12-17: floating Toko di menu utama membuka toko yang
  // sama dan kembali ke menu utama. Tamu yang mengetuk tombol login
  // di toko masuk dengan Google seperti dari landing.
  $('btn-open-shop').onclick = () => openShop('screen-profile');
  $('btn-shop-fab').onclick = () => openShop('screen-landing');
  $('btn-back-shop').onclick = () => showScreen(shopReturnScreen);
  $('btn-shop-login').onclick = () => signInWithGoogle();
  for (const kind of ['avatar', 'frame', 'card']) {
    const tab = $('shop-tab-' + kind);
    if (tab) tab.onclick = () => { shopTab = kind; renderShop(); };
  }
  // Fase 3: daily login claim — the button is disabled at once so a
  // double tap cannot send two claims; the server's 'account' reply
  // re-renders the profile (or the error toast + timed re-render on
  // failure). The server decides eligibility + reward, never the client.
  $('btn-claim-daily').onclick = () => {
    const b = $('btn-claim-daily');
    b.disabled = true;
    send('claim_daily', {});
    setTimeout(() => renderProfile(), 1500);
  };
  // Same claim from home: one claim_daily flow, both buttons sync
  // via renderDaily() when the server's 'account' reply lands.
  $('btn-claim-daily-home').onclick = () => {
    const b = $('btn-claim-daily-home');
    b.disabled = true;
    send('claim_daily', {});
    setTimeout(() => renderProfile(), 1500);
  };
  // Fase 5: spin gratis + refresh leaderboard — tombol spin nonaktif
  // seketika supaya double tap tidak mengirim dua spin; hadiah selalu
  // dari balasan server (animasi angka hanya hiasan).
  $('btn-spin').onclick = () => {
    const b = $('btn-spin');
    b.disabled = true;
    startSpinAnim();
    send('spin', {});
    setTimeout(() => renderProfile(), 1500);
  };
  $('btn-leaderboard-refresh').onclick = () => requestLeaderboard(true);
  $('btn-bio-edit').onclick = () => {
    $('profile-bio').disabled = false;
    $('bio-actions').classList.remove('hidden');
    $('profile-bio').focus();
  };
  $('btn-bio-save').onclick = saveBioFromProfile;
  $('btn-surrender-truth').onclick = confirmSurrender;
  // Opsi B: tidak ada lagi "Buat Room" — room disediakan server.
  $('btn-bot').onclick = () => {
    if (!ensureHello()) return;
    send('create_bot_room', {
      size: parseInt($('bot-size').value, 10),
      mode: $('bot-mode').value,
      unlimited: $('bot-unlimited').checked,
    });
  };
  $('btn-join').onclick = () => {
    if (!ensureHello()) return;
    const code = $('room-code').value.trim().toUpperCase();
    $('join-error').textContent = '';
    send('join_room', { code });
  };
  $('btn-refresh').onclick = refreshRooms;
  $('btn-copy').onclick = copyLobbyCode;
  // Lobby interaktif (Sensei 2026-11-19): bot size stepper + lobby
  // Arona companion.
  $('bot-size-minus').onclick = () => stepBotSize(-1);
  $('bot-size-plus').onclick = () => stepBotSize(1);
  $('lobby-arona-btn').onclick = tapLobbyArona;
  // Voice chat (Sensei 2026-11-19): mic buttons (lobby bar + in-game
  // FAB), earphone hint close, mute sheet (backdrop tap + Escape close).
  // The chess header seats are wired once here (their containers persist
  // across renders; voiceSeatTap reads data-pid at tap time).
  $('btn-voice').onclick = toggleVoiceMic;
  $('voice-mic-fab').onclick = toggleVoiceMic;
  $('chess-me').onclick = () => voiceSeatTap($('chess-me'));
  $('chess-opponent').onclick = () => voiceSeatTap($('chess-opponent'));
  $('voice-ear-hint-close').onclick = dismissEarHint;
  $('voice-sheet-close').onclick = closeVoiceSheet;
  $('voice-sheet-backdrop').onclick = (ev) => {
    if (ev.target === $('voice-sheet-backdrop')) closeVoiceSheet();
  };
  $('voice-sheet-mute').onclick = () => {
    if (!voiceSheetPlayerId) return;
    const p = (S.players || []).find((x) => x.id === voiceSheetPlayerId);
    const name = p ? (p.nickname || 'Pemain') : 'Pemain';
    const muted = !voiceMgr.isLocalMuted(voiceSheetPlayerId);
    voiceMgr.setLocalMuted(voiceSheetPlayerId, muted);
    toast(muted ? `${name} dibisukan di HP kamu saja.` : `${name} bisa kamu dengar lagi.`);
    refreshVoiceSheet();
    refreshVoiceSeats();
  };
  // Opsi B: Ready toggle — dealer mulai game saat semua Ready.
  $('btn-ready').onclick = () => {
    // Bug #3 (Sensei 2026-11-11): a lone Ludo MP player can Ready
    // forever without the game ever starting — say so at tap time.
    // The Ready itself still sends: the server keeps it, and the
    // countdown fires the moment a second human joins + readies.
    if ((S.game === 'ludo' || S.game === 'rocket') && !S.myReady && ludoHumanCount(S.players) < 2) {
      toast('Minimal 2 pemain untuk mulai — ajak 1 teman lagi ya.');
    }
    // Bug #8 hardening: ignore a second tap until the lobby snapshot
    // answers the first (see ludoReadyPending). A lost snapshot never
    // wedges the button — the flag clears itself after 3s.
    if (ludoReadyPending) return;
    ludoReadyPending = true;
    setTimeout(() => { ludoReadyPending = false; }, 3000);
    send('ready', { ready: !S.myReady });
  };
  // 2026-11-06 (Sensei, P2): invite Arona AI (leader-only; the button
  // itself is hidden unless she is online and the room has space).
  $('btn-invite-arona').onclick = () => { send('invite_arona', {}); toast('Mengundang Arona...'); };
  // Opsi B: minta jadi leader — leader harus accept (auto-accept 30 detik).
  $('btn-takeover').onclick = () => {
    if (!ensureHello()) return;
    send('leader_takeover');
    $('btn-takeover').disabled = true;
    setTimeout(() => { $('btn-takeover').disabled = false; }, 30000);
  };
  // Opsi B: leader mengatur mode UNO di lobby (reset Ready semua pemain).
  const sendUnoMode = () => {
    if (S.playerId !== S.leaderId) return;
    send('set_uno_mode', {
      mode: $('lobby-mode').value,
      unlimited: $('lobby-unlimited').checked,
    });
  };
  $('lobby-mode').onchange = sendUnoMode;
  $('lobby-unlimited').onchange = sendUnoMode;
  // 2026-11-06 (Sensei, P3): leader toggles Ludo bot fill in the lobby.
  $('lobby-bot-fill').onchange = () => {
    if (S.playerId !== S.leaderId) return;
    send('set_bot_fill', { fill: $('lobby-bot-fill').checked });
  };
  // Ludo Jahat (Sensei 2026-11-09, Part 4; tabs 2026-11-11): leader
  // sets the Ludo mode by tapping a tab.
  document.querySelectorAll('#lobby-ludo-mode .seg-btn').forEach((b) => {
    b.onclick = () => {
      if (S.playerId !== S.leaderId) return;
      send('set_ludo_mode', { mode: b.dataset.mode });
    };
  });
  // Rocket lobby: leader sets table size (2-8) + bot fill; both reset
  // Ready server-side, same as the Ludo/UNO lobby controls.
  document.querySelectorAll('#lobby-rocket-size .seg-btn').forEach((b) => {
    b.onclick = () => {
      if (S.playerId !== S.leaderId) return;
      const size = parseInt(b.dataset.size, 10);
      if (size >= 2 && size <= 8) send('set_rocket_size', { size });
    };
  });
  $('rocket-bot-fill').onchange = () => {
    if (S.playerId !== S.leaderId) return;
    send('set_bot_fill', { fill: $('rocket-bot-fill').checked });
  };
  // Ludo Jahat (Sensei 2026-11-09, Part 4): decline a pending attack.
  $('btn-ludo-attack-pass').onclick = () => send('ludo_attack', { pass: true });
  const btnSound = $('btn-sound');
  btnSound.textContent = soundOn ? 'ON' : 'OFF';
  btnSound.onclick = () => {
    setSound(!soundOn);
    if (soundOn) sfx('draw');
  };
  // browsers unlock audio only after a user gesture; warm the context up early
  document.addEventListener('pointerdown', () => { if (soundOn) ac(); });
  // "Keluar Room" stays ONLY in the lobby (btn-leave-lobby) — the game
  // screens now offer "Keluar Game" + "Menyerah" instead (2026-11-11).
  $('btn-leave-lobby').onclick = () => confirmExit('Keluar dari room?', () => send('leave_room'));
  // Misi 9: keluar GAME (ke menu utama, kursi diganti bot) is a
  // different act from keluar ROOM.
  for (const id of ['btn-leavegame-chess', 'btn-leavegame-uno', 'btn-leavegame-truth']) {
    const b = $(id);
    if (b) b.onclick = confirmLeaveGame;
  }
  $('btn-surrender-uno').onclick = confirmSurrender;
  // Chess "Menyerah" (btn-resign) now sends the shared surrender
  // message — the server ends a chess game at once on surrender.
  $('btn-resign').onclick = confirmSurrender;
  // Skakmat interstitial (Sensei, 2026-11-04): konfirmasi untuk buka hasil.
  $('btn-mate-ok').onclick = () => {
    $('chess-matebar').classList.add('hidden');
    const p = S.pendingMateModal;
    S.pendingMateModal = null;
    if (p) showModal('Permainan Selesai', p.body, p.actions);
  };
  $('uno-deck').onclick = () => send('uno_draw');
  $('btn-uno-pass').onclick = () => send('uno_pass');
  $('btn-uno-say').onclick = () => {
    S.saidUnoArmed = !S.saidUnoArmed;
    $('btn-uno-say').classList.toggle('armed', S.saidUnoArmed);
    toast(S.saidUnoArmed ? 'UNO disiapkan!' : 'UNO dibatalkan');
  };
  wireChat('chat-input', 'btn-chat', 'chat-box');
  wireChat('chat-input-chess', 'btn-chat-chess', 'chat-box-chess');
  wireChat('chat-input-uno', 'btn-chat-uno', 'chat-box-uno');
  wireChat('chat-input-ludo', 'btn-chat-ludo', 'chat-box-ludo');
  wireChat('chat-input-truth', 'btn-chat-truth', 'chat-box-truth');
  wireChat('chat-input-rocket', 'btn-chat-rocket', 'chat-box-rocket');
  const sendTruthRules = () => {
    if (S.playerId !== S.leaderId) return;
    send('truth_set_rules', {
      totalQuestions: $('truth-total').value === '' ? null : Number($('truth-total').value),
      explicitMode: $('truth-explicit').checked,
    });
  };
  $('truth-total').onchange = sendTruthRules;
  $('truth-explicit').onchange = sendTruthRules;
  prefillLocalNick();
  applyGfx();
  // Fase 6: dark mode + skin lokal diterapkan sebelum layar pertama
  // tampil, supaya tidak ada kedip tema terang saat load.
  ensureDarkPreference();
  applyDarkMode();
  applyUnoBack();
  applyLudoAccent();
  // Login wajib (Opsi A, Sensei 2026-11-19): the gate is the only
  // sign-in path. The header chips open Me for logged-in players —
  // never a sign-in, never a logout. Logout lives only in Settings,
  // behind a Yes/No confirm (Sensei 2026-11-08).
  initFirebaseAuth();
  renderAuthUI();
  wireGate();
  // Both header chips (inner header + desktop top nav) open Me —
  // a logged-out user never leaves the gate, so they are only
  // reachable while signed in.
  document.querySelectorAll('.hdr-account').forEach((b) => {
    b.onclick = () => showScreen('screen-profile');
  });
  // Inbox (2026-11-07, Sensei): the 📬 button in the header (mobile)
  // and the desktop top nav both open the same panel.
  document.querySelectorAll('.hdr-inbox').forEach((b) => { b.onclick = openInbox; });
  renderInboxBadge();
  // Login wajib (Opsi A): the gate is the first screen — the home
  // only opens after the welcome brings the account (see
  // enterHomeFromGate). The announce fires at boot too, but it
  // waits for home (see maybeShowAnnounce).
  showLoginGate();
  maybeShowAnnounce();
  connect();
  // Maintenance: one public poll at load, then every 60s; while the
  // maintenance screen is up, poll every 30s so a lifted maintenance
  // is noticed and the client reconnects on its own.
  fetchMaintenance();
  setInterval(fetchMaintenance, 60000);
  setInterval(() => {
    if (!$('maint-screen').classList.contains('hidden')) fetchMaintenance();
  }, 30000);
  const retryBtn = $('maint-retry');
  if (retryBtn) retryBtn.onclick = () => {
    S.maintenanceInfo = null;
    hideMaintenanceScreen();
    connect();
  };
  // Relayout strip emote saat viewport berubah (desktop: isi sampai mentok).
  let emoteRzT = null;
  window.addEventListener('resize', () => {
    clearTimeout(emoteRzT);
    emoteRzT = setTimeout(() => {
      if (!$('screen-uno').classList.contains('hidden')) layoutEmoteStrip();
    }, 200);
  });
  // Back guard (Sensei 2026-11-19): browser back / swipe-back navigates
  // in-app instead of leaving the page (see backGuardOnPopState). The
  // handler ignores presses before the guard arms (gate phase).
  window.addEventListener('popstate', backGuardOnPopState);
  // 2026-11-19 (dark-mode self-toggle investigation): the preference
  // lives in localStorage, shared by every tab of this origin. Until
  // now a change made in another tab only surfaced on the next reload
  // or Settings-open — exactly the "flipped by itself" shape seen on
  // staging v108. Apply it live + log it; the Settings switch stays
  // the only writer (this listener only reads).
  window.addEventListener('storage', (e) => {
    if (e.key !== DARK_KEY) return;
    clientLog('theme', 'synced from another tab: ' + (e.newValue === '0' ? 'light' : 'dark'));
    applyDarkMode();
  });
  // Klik di luar popup menutupnya; Escape juga.
  document.addEventListener('click', (ev) => {
    const pop = $('emote-popup');
    if (pop && !pop.classList.contains('hidden') && !pop.contains(ev.target)) closeEmotePopup();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { closeEmotePopup(); closeVoiceSheet(); }
  });
});

// ---------- Tower Defense co-op (Sensei, 2026-12-28) ----------
// Portrait grid 7x14, zones berlapis, popup vertikal di samping
// (sisi berlawanan petak), alur ketuk petak -> popup item role
// sendiri -> bayangan + lingkaran jangkauan -> ✓ deploy.
const TD_ROLE_LABEL = { dps: '⚔️ DPS', defense: '🛡️ Defense', builder: '⛏️ Builder', nuker: '🚀 Nuker' };
const TD_ZONE_LABEL = { monster: 'Monster', white: 'White', front: 'Front', mid: 'Mid', rear: 'Rear / Building' };
// Short deploy-popup descriptions (Sensei 2026-12-30): 5-10 words
// each, role + strength only. Price/stats render separately; the
// tutorial summary keeps the long explanations.
const TD_DEPLOY_DESC = {
  warrior: 'Menerjang depan, tahan monster, sekali pakai.',
  archer: 'Tembak jauh, damage besar, HP tipis.',
  paladin: 'Tank terdepan, HP tebal, lindungi rekan.',
  enchanter: 'Slow dan weaken monster di sekitarnya.',
  healer_hero: 'Heal rekan sekitar, radius membesar per level.',
  mage: 'Casting lama, burst besar khusus boss.',
  sorcerer: 'Casting lambat, ledakan area damage besar.',
  assassin_hero: 'Menerjang cepat, damage besar, sekali pakai.',
  blacksmith: 'Forge naikkan damage tim, hasilkan gold.',
  alchemist: 'Lab heal tim, gold, skill cepat.',
};
// Short monster descriptions (Sensei 2026-12-30 18:51): 5-10 words
// each, threat + counter, mirroring TD_DEPLOY_DESC for heroes.
// Stats are base values from the engine datasheet; HP/ATK scale
// up per wave in game.
const TD_MONSTER_INFO = {
  slime: { name: 'Slime', wave: 1, hp: 60, atk: 14, speed: 0.34, bounty: 19, desc: 'Monster dasar lambat, cicil pakai DPS.' },
  goblin: { name: 'Goblin', wave: 2, hp: 40, atk: 10, speed: 0.62, bounty: 22, desc: 'Swarm cepat zigzag, bereskan pakai area.' },
  slime_p: { name: 'Slime Pink', wave: 3, hp: 90, atk: 17, speed: 0.31, bounty: 24, desc: 'Slime lebih tebal, tetap lambat, cicil terus.' },
  fox: { name: 'Fox', wave: 4, hp: 45, atk: 12, speed: 0.72, bounty: 29, desc: 'Lari cepat HP tipis, tembak dari jauh.' },
  kobold: { name: 'Kobold', wave: 4, hp: 105, atk: 15, speed: 0.27, bounty: 41, desc: 'Hajar building Builder, jauhkan dari jalur.' },
  boss_green: { name: 'Boss Hijau', wave: 5, hp: 14000, atk: 193, speed: 0.16, bounty: 960, desc: 'Boss hijau 3x3, fokus semua DPS.' },
  bat: { name: 'Bat', wave: 6, hp: 55, atk: 0, speed: 0.55, bounty: 34, desc: 'Terbang lurus ke Guild, butuh anti-udara.' },
  spider: { name: 'Spider', wave: 6, hp: 135, atk: 12, speed: 0.26, bounty: 50, desc: 'Jaring perlambat serangan unit, bunuh jauh.' },
  tank: { name: 'Tank', wave: 7, hp: 650, atk: 65, speed: 0.20, bounty: 108, desc: 'Armor tebal lambat, fokus burst Mage.' },
  orc: { name: 'Orc', wave: 7, hp: 300, atk: 44, speed: 0.28, bounty: 70, desc: 'Mini-tank pukulan sakit, tahan Paladin.' },
  healer: { name: 'Healer Monster', wave: 8, hp: 160, atk: 9, speed: 0.30, bounty: 84, desc: 'Heal monster lain, bunuh paling dulu.' },
  skeleton: { name: 'Skeleton', wave: 8, hp: 80, atk: 17, speed: 0.37, bounty: 36, desc: 'Bangkit sekali setelah mati, jangan boros burst.' },
  assassin: { name: 'Shadow Assassin', wave: 8, hp: 260, atk: 38, speed: 0.50, bounty: 82, desc: 'Spawn zona aman, jaga kolom pinggir.' },
  wolf: { name: 'Wolf', wave: 9, hp: 92, atk: 23, speed: 0.82, bounty: 41, desc: 'Tercepat, lompati tank, incar unit belakang.' },
  boss_purple: { name: 'Boss Ungu', wave: 10, hp: 42000, atk: 264, speed: 0.16, bounty: 960, desc: 'Boss ungu 3x3 lebih tebal, simpan skill.' },
  ghost: { name: 'Ghost', wave: 11, hp: 68, atk: 15, speed: 0.43, bounty: 46, desc: 'Melayang kebal melee, tembak jarak jauh.' },
  troll: { name: 'Troll', wave: 12, hp: 480, atk: 50, speed: 0.22, bounty: 101, desc: 'Regenerasi HP terus, burst fokus habiskan.' },
  boss_red: { name: 'Boss Merah', wave: 15, hp: 100000, atk: 362, speed: 0.16, bounty: 960, desc: 'Boss merah 5x5 aura jahat, all-in!' },
};
function tdMonsterInfo(type, wave) {
  if (type === 'boss') return TD_MONSTER_INFO[wave >= 15 ? 'boss_red' : wave >= 10 ? 'boss_purple' : 'boss_green'];
  return TD_MONSTER_INFO[type] || null;
}
let tdSelected = null; // {x,y}
let tdGhost = null; // {item,x,y}
let tdMoveMode = null; // {id} hero yang sedang dipindah (Sensei: hero bisa dipindah)
function tdZoneOf(state, y) {
  return (state.zones || []).find((z) => y >= z.rows[0] && y <= z.rows[1]) || null;
}
function tdCellPct(v, total) { return (v / total * 100) + '%'; }
// 2.5D tilt, a bit stronger (Sensei 2026-12-30 19:48) but every block
// stays SQUARE 1:1: row height is derived from cell width, board aspect
// A = W/H = 0.7463 makes px width == px height on every row.
const TD_W0 = 0.40, TD_W1 = 0.22, TD_ASPECT = 0.7463; // atas 40% -> bawah 62%: miring lagi, menempel jalan batu (Sensei 20:36)
function tdRowScale(y) { const t = Math.max(0, Math.min(1, y / 14)); return 0.66 + 0.44 * t; }
function tdProjY(y) { const c = Math.max(0, Math.min(14, y)); return TD_ASPECT / 7 * (TD_W0 * c + TD_W1 * c * c / 28) * 100; }
// Board spans 40% width at far/top to 62% at near/bottom, aligned to
// the flagstone street in field-guild-town-p1.webp (Sensei 2026-12-30
// 20:10 reference): buildings stand outside the 7 columns.
function tdProjX(x, y) { const t = Math.max(0, Math.min(1, y / 14)); const w = TD_W0 + TD_W1 * t; return (0.5 + (x / 7 - 0.5) * w) * 100; }
function tdTileClass(x, y) {
  if (x >= 2 && x <= 4) return 'tile-road';
  if ((x + y) % 5 === 0) return 'tile-market';
  return (x * 3 + y) % 3 === 0 ? 'tile-garden' : 'tile-plaza';
}
// Guild placement recommendation (Sensei 19:48): green outline cells
// for the player's own role during build, following red warning columns.
function tdRecommendCells(role, warnCols, buildings) {
  const cols = (warnCols && warnCols.length ? warnCols : [3]).filter((x) => x >= 0 && x <= 6);
  const occupied = new Set((buildings || []).map((b) => b.x + ',' + Math.round(b.y)));
  const out = new Set();
  const add = (x, y) => { if (x >= 0 && x <= 6 && y >= 0 && y <= 13) out.add(x + ',' + y); };
  if (role === 'dps') for (const x of cols) { add(x, 10); add(x, 11); add(x, 6); }
  else if (role === 'defense') for (const x of cols) { add(x, 8); add(x, 10); add(x - 1, 9); add(x + 1, 9); }
  else if (role === 'nuker') for (const x of cols) { add(x, 10); add(x, 11); add(x, 6); }
  else if (role === 'builder') { add(1, 12); add(5, 12); add(1, 13); add(5, 13); }
  return [...out].filter((c) => !occupied.has(c));
}
// Red warning line: exact SVG segment through the projected column
// centre, top to bottom (Sensei 19:26: rotated span drifted off-column).
function tdWarnSvg(x, faded) {
  const topX = tdProjX(x + 0.5, 0), botX = tdProjX(x + 0.5, 14);
  // Glowing red line + downward chevrons down the column centre,
  // like Sensei's 20:10 reference art.
  let chevrons = '';
  for (let i = 1; i <= 6; i++) {
    const cy = i * 200 / 7, cx = topX + (botX - topX) * i / 7;
    chevrons += '<polyline class="td-warn-chevron" points="' + (cx - 2.4).toFixed(2) + ',' + (cy - 3).toFixed(1)
      + ' ' + cx.toFixed(2) + ',' + cy.toFixed(1) + ' ' + (cx + 2.4).toFixed(2) + ',' + (cy - 3).toFixed(1) + '"></polyline>';
  }
  return '<svg class="td-warn-svg' + (faded ? ' faded' : '') + '" viewBox="0 0 100 200" preserveAspectRatio="none" aria-hidden="true">'
    + '<line class="td-warn-stroke" x1="' + topX.toFixed(2) + '" y1="0" x2="' + botX.toFixed(2) + '" y2="200"></line>'
    + chevrons
    + '<polygon class="td-warn-head" points="' + (topX - 2.2).toFixed(2) + ',0 ' + (topX + 2.2).toFixed(2) + ',0 ' + topX.toFixed(2) + ',4.5"></polygon></svg>';
}
function tdProj(x, y) { return { x: tdProjX(x, y), y: tdProjY(y) }; }
// Inverse of tdProj for taps: screen fraction -> logical cell (or null).
function tdCellFromPoint(px, py) {
  if (px < 0 || px > 1 || py < 0 || py > 1) return null;
  const a = TD_W1 / 28, b = TD_W0, c = -7 * py / TD_ASPECT;
  const y = (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  const t = y / 14; const w = TD_W0 + TD_W1 * t;
  const x = ((px - 0.5) / w + 0.5) * 7;
  if (x < 0 || x >= 7 || y < 0 || y >= 14) return null;
  return { x: Math.floor(x), y: Math.floor(y) };
}
// Place an entity upright: feet at logical (cx, footY), size in cells.
function tdPlaceEnt(el, cx, footY, sizeCells) {
  const scale = tdRowScale(footY - 0.5);
  const t = Math.max(0, Math.min(1, (footY - 0.5) / 14));
  const width = (sizeCells || 1) * (TD_W0 + TD_W1 * t) * 100 / 7 * 1.08;
  const height = width * TD_ASPECT; // square px on the 0.7463-aspect board
  el.style.left = (tdProjX(cx, footY) - width / 2) + '%';
  el.style.top = (tdProjY(footY) - height) + '%';
  el.style.width = width + '%';
  el.style.height = height + '%';
  el.style.setProperty('--td-row-scale', scale.toFixed(3));
}
function tdCellStyle(x, y) {
  const tl = tdProj(x, y), tr = tdProj(x + 1, y), br = tdProj(x + 1, y + 1), bl = tdProj(x, y + 1);
  const left = Math.min(tl.x, bl.x), top = tl.y;
  const width = Math.max(tr.x, br.x) - left, height = bl.y - top;
  const pt = (p) => ((p.x - left) / width * 100).toFixed(2) + '% ' + ((p.y - top) / height * 100).toFixed(2) + '%';
  return 'left:' + left.toFixed(3) + '%;top:' + top.toFixed(3) + '%;width:' + width.toFixed(3)
    + '%;height:' + height.toFixed(3) + '%;clip-path:polygon(' + pt(tl) + ',' + pt(tr) + ',' + pt(br) + ',' + pt(bl) + ')';
}
function tdPopupTop(y) { return Math.max(4, Math.min(56, tdProjY(y) - 8)) + '%'; }
// Asset file per type: monster type 'slime' ships as slime_g.webp
// (the old code requested slime.webp -> 404, Sensei playtest).
const TD_ASSET = { slime: 'slime_g', wall: 'wall_h' }; // unit hero: nama file = nama unit
function tdAsset(type) { return 'assets/tower/' + (TD_ASSET[type] || type) + '.webp'; }
// Animation frames (Sensei 2026-12-29): real generated pose frames per
// hero role + monster, selected from server state. Frame files live in
// atlas88/<type>-p1.webp (P1 Sensei 2027-01-01).
const TD_ANIM = {
  warrior: ['idle', 'attack', 'defend', 'down'], archer: ['idle', 'draw', 'release', 'down'],
  paladin: ['idle', 'attack', 'defend', 'down'], enchanter: ['idle', 'attack', 'cast', 'down'],
  healer_hero: ['idle', 'cast', 'defend', 'down'],
  mage: ['idle', 'cast1', 'cast2', 'down'], sorcerer: ['idle', 'cast1', 'cast2', 'down'],
  assassin_hero: ['idle', 'run', 'attack', 'down'],
  blacksmith: ['idle', 'work', 'skill', 'damaged'], alchemist: ['idle', 'pour', 'skill', 'damaged'],
  slime: ['walk1', 'walk2', 'attack', 'down'], slime_p: ['walk1', 'walk2', 'attack', 'down'],
  fox: ['walk1', 'walk2', 'attack', 'down'], bat: ['walk1', 'walk2', 'attack', 'down'],
  tank: ['walk1', 'walk2', 'attack', 'down'], healer: ['walk1', 'walk2', 'cast', 'down'],
  boss: ['walk1', 'attack', 'skill', 'down'],
  goblin: ['walk1', 'walk2', 'attack', 'down'], kobold: ['walk1', 'walk2', 'attack', 'down'],
  orc: ['walk1', 'walk2', 'attack', 'down'], skeleton: ['walk1', 'walk2', 'attack', 'down', 'revive'],
  wolf: ['walk1', 'walk2', 'attack', 'down'], spider: ['walk1', 'walk2', 'attack', 'down'],
  ghost: ['walk1', 'walk2', 'attack', 'down'], troll: ['walk1', 'walk2', 'attack', 'down'],
  assassin: ['walk1', 'walk2', 'attack', 'down'],
};
// P1 (Sensei 2027-01-01): one 88px atlas per character instead of
// 109 frame requests. Heroes + wave 1-5 monsters preload on entry;
// later monsters/boss load as their wave approaches (background
// still loads on demand if an entity appears first, never blank
// for long and never blocks the board).
function tdAtlasAsset(type) { return 'assets/tower/atlas88/' + type + '-p1.webp'; }
const TD_ATLAS_EARLY = ['warrior', 'archer', 'paladin', 'enchanter', 'healer_hero', 'mage',
  'sorcerer', 'assassin_hero', 'blacksmith', 'alchemist',
  'slime', 'goblin', 'slime_p', 'fox', 'kobold', 'fx'];
const TD_ATLAS_WAVE = { boss: 3, bat: 4, spider: 4, tank: 5, orc: 5,
  healer: 6, skeleton: 6, assassin: 6, wolf: 7, ghost: 9, troll: 10 };
const tdAtlasLoaded = new Set();
function tdLoadAtlas(type) {
  if (tdAtlasLoaded.has(type)) return; tdAtlasLoaded.add(type);
  const i = new Image(); i.decoding = 'async'; i.src = tdAtlasAsset(type);
}
function tdPreloadAnim(wave, nextWave) {
  for (const type of TD_ATLAS_EARLY) tdLoadAtlas(type);
  const w = wave || 1;
  for (const [type, from] of Object.entries(TD_ATLAS_WAVE)) if (w >= from) tdLoadAtlas(type);
  for (const n of nextWave || []) if (TD_ANIM[n.type]) tdLoadAtlas(n.type);
}
function tdSetFrame(el, type, state) {
  const states = TD_ANIM[type] || (type === 'fx' ? ['slash', 'shield', 'arcane', 'heal'] : null);
  if (!states || !states.includes(state)) return;
  const key = type + '_' + state;
  if (el.dataset.frame === key) return;
  el.dataset.frame = key;
  tdLoadAtlas(type);
  const idx = states.indexOf(state);
  el.style.backgroundImage = "url('" + tdAtlasAsset(type) + "')";
  el.style.backgroundSize = (states.length * 100) + '% 100%';
  el.style.backgroundPosition = (states.length > 1 ? idx / (states.length - 1) * 100 : 0) + '% 0%';
}
function tdBuildingFrame(b) {
  const t = b.type;
  if (t === 'mage' || t === 'sorcerer') return (b.castPct || 0) >= 55 ? 'cast2' : (b.castPct || 0) > 2 ? 'cast1' : 'idle';
  if (b.hit && (t === 'warrior' || t === 'paladin' || t === 'healer_hero')) return 'defend';
  if (b.hit && (t === 'blacksmith' || t === 'alchemist')) return 'damaged';
  if (b.firing) return t === 'archer' ? 'release' : t === 'blacksmith' ? 'work' : t === 'alchemist' ? 'pour' : 'attack';
  if (b.charging && t === 'assassin_hero') return 'run';
  if (b.charging && t === 'warrior') return Math.floor(Date.now() / 260) % 2 ? 'attack' : 'idle';
  if (t === 'archer') return 'draw';
  if (t === 'enchanter') return Math.floor(Date.now() / 1400) % 2 ? 'cast' : 'idle';
  if (t === 'healer_hero') return b.healing ? 'cast' : Math.floor(Date.now() / 1600) % 2 ? 'cast' : 'idle';
  if (t === 'blacksmith') return Math.floor(Date.now() / 1600) % 2 ? 'work' : 'idle';
  if (t === 'alchemist') return Math.floor(Date.now() / 1600) % 2 ? 'pour' : 'idle';
  if (t === 'paladin' && b.hp < b.maxHp) return 'defend';
  return 'idle';
}
function tdMonsterFrame(mon, frozen) {
  if (frozen) return 'walk1';
  if (mon.attacking) return mon.type === 'healer' ? 'cast' : 'attack';
  if (mon.type === 'boss') return Math.floor(Date.now() / 900) % 4 === 3 ? 'skill' : 'walk1';
  if (mon.type === 'healer' && Math.floor(Date.now() / 1800) % 3 === 2) return 'cast';
  const speed = ['fox', 'bat', 'wolf', 'assassin'].includes(mon.type) ? 150
    : mon.type === 'goblin' ? 180
    : ['tank', 'troll', 'orc', 'spider', 'kobold'].includes(mon.type) ? 400 : 280;
  return Math.floor(Date.now() / speed + (mon.id || 0)) % 2 ? 'walk2' : 'walk1';
}
function tdFxImg(x, y, fx, cls) {
  const ent = $('td-entities'); if (!ent) return;
  const layer = tdLayer(ent, 'td-fx');
  const el = document.createElement('span');
  el.className = 'td-fx-img ' + (cls || ''); tdSetFrame(el, 'fx', fx);
  const fp = tdProj(x + 0.5, y + 1); el.style.left = fp.x + '%'; el.style.top = fp.y + '%';
  el.style.setProperty('--td-row-scale', tdRowScale(y + 0.5).toFixed(3));
  layer.appendChild(el); setTimeout(() => el.remove(), 800);
  while (layer.children.length > 60) layer.firstChild.remove();
}
function tdDownFx(x, y, type, size, color) {
  if (!TD_ANIM[type]) return;
  const ent = $('td-entities'); if (!ent) return;
  const layer = tdLayer(ent, 'td-fx');
  const el = document.createElement('span');
  el.className = 'td-down-img' + (color ? ' boss-' + color : '');
  tdSetFrame(el, type, TD_ANIM[type].includes('down') ? 'down' : 'damaged');
  const sz = size || 1; const r = (sz - 1) / 2;
  tdPlaceEnt(el, x + 0.5, y + r + 1, sz);
  layer.appendChild(el); setTimeout(() => el.remove(), 1100);
}
// Turret head rotation toward target. Sprite barrels point up-right
// (rapid/scatter) or up (silo); rotate the whole sprite, clamped so
// buildings never look flipped. aimDeg: -90 = straight up (monster side).
// Hero facing: flip horizontally toward the target side and lean
// slightly toward it (sprites are front-facing chibi heroes).
function tdAimRotation(type, aimDeg) {
  const deg = aimDeg == null ? -90 : aimDeg;
  const lean = Math.max(-14, Math.min(14, Math.cos(deg * Math.PI / 180) * 14));
  return lean;
}
function tdAimFlip(aimDeg) {
  const deg = aimDeg == null ? -90 : aimDeg;
  return Math.cos(deg * Math.PI / 180) < -0.25 ? -1 : 1;
}
const tdEls = { buildings: new Map(), monsters: new Map(), obstacleKey: '', lastEventSeq: 0, aim: new Map(), cells: null, htmlCache: {} };
function tdSetHtml(id, html) { if (tdEls.htmlCache[id] === html) return; tdEls.htmlCache[id] = html; const el = $(id); if (el) el.innerHTML = html; }
function tdLayer(ent, id) {
  let el = ent.querySelector('#' + id);
  if (!el) { el = document.createElement('div'); el.id = id; el.className = 'td-layer'; ent.appendChild(el); }
  return el;
}
function tdFx(x, y, cls, text) {
  const ent = $('td-entities'); if (!ent) return;
  const fx = tdLayer(ent, 'td-fx');
  const el = document.createElement('span');
  el.className = 'td-fx ' + cls;
  const tp = tdProj(x + 0.5, y + 0.5);
  el.style.left = (tp.x + (Math.random() * 4 - 2)) + '%'; el.style.top = tp.y + '%';
  el.style.fontSize = Math.max(12, 17 * tdRowScale(y + 0.5)) + 'px';
  if (text) el.textContent = text;
  fx.appendChild(el);
  setTimeout(() => el.remove(), 1100);
  while (fx.children.length > 80) fx.firstChild.remove();
}
function tdShotFx(ev) {
  const ent = $('td-entities'); if (!ent) return;
  const layer = tdLayer(ent, 'td-projectiles');
  const el = document.createElement('span');
  el.className = 'td-proj proj-' + ev.type;
  const dur = ev.type === 'mage' || ev.type === 'sorcerer' ? 420 : 260;
  const pp = tdProj(ev.x + 0.5, ev.y + 0.5); el.style.left = pp.x + '%'; el.style.top = pp.y + '%';
  el.style.transition = 'left ' + dur + 'ms linear, top ' + dur + 'ms linear';
  layer.appendChild(el);
  requestAnimationFrame(() => {
    const pq = tdProj((ev.tx != null ? ev.tx : ev.x) + 0.5, (ev.ty != null ? ev.ty : ev.y) + 0.5);
    el.style.left = pq.x + '%'; el.style.top = pq.y + '%';
  });
  setTimeout(() => {
    el.remove();
    const tx = ev.tx != null ? ev.tx : ev.x; const ty = ev.ty != null ? ev.ty : ev.y;
    if (ev.type === 'mage') { tdFx(tx, ty, 'fx-nuke', '🔥'); tdFxImg(tx, ty, 'arcane', 'fx-big'); }
    else if (ev.type === 'sorcerer') { tdFx(tx, ty, 'fx-nuke', '💥'); tdFxImg(tx, ty, 'arcane', 'fx-big'); }
    else tdFx(tx, ty, 'fx-impact', '');
  }, dur + 20);
  while (layer.children.length > 80) layer.firstChild.remove();
}
function tdHandleEvents(st) {
  for (const ev of st.events || []) {
    if (ev.seq && ev.seq <= tdEls.lastEventSeq) continue;
    if (ev.seq) tdEls.lastEventSeq = ev.seq;
    if (ev.kind === 'kill') { sfx(ev.size > 1 ? 'td-bossdie' : 'td-kill'); tdDownFx(ev.x, ev.y, ev.type, ev.size, ev.color); tdFx(ev.x, ev.y, 'fx-poof', '💨'); }
    else if (ev.kind === 'hit') {
      if (ev.crit) { sfx('td-crit'); tdVo('crit'); } else if (ev.dull) sfx('td-dull');
      const mon = tdEls.monsters.get(ev.mid);
      if (mon) { mon.classList.remove('hit'); void mon.offsetWidth; mon.classList.add('hit'); }
      tdFx(ev.x, ev.y, ev.crit ? 'fx-crit' : ev.dull ? 'fx-dull' : 'fx-dmg',
        (ev.crit ? 'CRIT ' : ev.dull ? 'DULL ' : '') + '-' + ev.dmg);
    } else if (ev.kind === 'monhit') {
      const b = tdEls.buildings.get(ev.bid);
      if (b) { b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit'); }
      tdFx(ev.x, ev.y, ev.crit ? 'fx-crit' : ev.dull ? 'fx-dull' : 'fx-monhit',
        (ev.crit ? 'CRIT ' : ev.dull ? 'DULL ' : '') + '-' + ev.dmg);
    } else if (ev.kind === 'shot') {
      // SFX per hero (throttle per bid) supaya serangan hero lain
      // tidak menelan suara hero ini (Sensei 2027-01-01 18:22).
      if (ev.type === 'archer') sfx('td-arrow', ev.bid);
      else if (ev.type === 'mage') sfx('td-fire', ev.bid);
      else if (ev.type === 'sorcerer') sfx('td-explosion', ev.bid);
      else if (ev.type === 'warrior' || ev.type === 'assassin_hero') sfx('td-sword', ev.bid);
      else if (ev.type === 'paladin') sfx('td-shield', ev.bid);
      else if (ev.type === 'enchanter') sfx('td-debuff', ev.bid);
      else if (ev.type === 'healer_hero') sfx('td-heal', ev.bid);
      else if (ev.type === 'blacksmith' || ev.type === 'alchemist') sfx('td-forge', ev.bid);
      const b = tdEls.buildings.get(ev.bid);
      if (b) { b.classList.remove('firing'); void b.offsetWidth; b.classList.add('firing'); }
      tdFx(ev.x, ev.y - 0.25, 'fx-muzzle', '✦');
      const tx = ev.tx != null ? ev.tx : ev.x; const ty = ev.ty != null ? ev.ty : ev.y;
      if (ev.type === 'warrior' || ev.type === 'assassin_hero' || ev.type === 'paladin') tdFxImg(tx, ty, ev.type === 'paladin' ? 'shield' : 'slash');
      if (ev.type === 'enchanter') tdFxImg(tx, ty, 'arcane', 'fx-small');
      if (ev.type === 'healer_hero') tdFxImg(tx, ty, 'heal', 'fx-small');
      // Proyektil + ledakan di target dijamin dari event shot itu
      // sendiri, tidak tergantung state projectiles yang bisa
      // terlewat broadcast (Mage api, Archer panah, Sorcerer).
      if (['archer', 'mage', 'sorcerer', 'enchanter', 'healer_hero'].includes(ev.type)) tdShotFx(ev);
    } else if (ev.kind === 'nuke') {
      sfx('td-explosion');
      tdFx(ev.x, ev.y, 'fx-nuke', '💥'); tdFxImg(ev.x, ev.y, 'arcane', 'fx-big');
      const board = $('td-board');
      if (board && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        board.classList.remove('td-shake'); void board.offsetWidth; board.classList.add('td-shake');
      }
    } else if (ev.kind === 'boss') { sfx('td-boss'); tdVo('boss'); tdFx(ev.x, ev.y, 'fx-boss', '👑 BOSS!'); }
    else if (ev.kind === 'skill' && ev.skill === 'freeze') { sfx('td-freeze'); tdVo('freeze'); tdFx(3, 6, 'fx-freeze', '❄️'); tdFxImg(3, 6, 'shield', 'fx-big'); }
    else if (ev.kind === 'skill' && ev.skill === 'goldrush') { sfx('td-forge'); tdVo('forge'); tdFx(3, 12, 'fx-heal-plus', '🪙+ ✚30%'); tdFxImg(3, 12, 'heal', 'fx-big'); }
    else if (ev.kind === 'leak') { sfx('td-leak'); tdFx(ev.x, ev.y, 'fx-leak', '💥'); }
    else if (ev.kind === 'unitdown') { sfx('td-unitdown'); tdDownFx(ev.x, ev.y, ev.type); tdFx(ev.x, ev.y, 'fx-poof', '💀'); }
    else if (ev.kind === 'skill' && ev.skill === 'overdrive') { sfx('td-warcry'); tdVo('warcry'); }
    else if (ev.kind === 'phase') sfx('td-wave');
    else if (ev.kind === 'expire') { tdFx(ev.x, ev.y, 'fx-poof', '💨'); }
    else if (ev.kind === 'healaura') { sfx('td-heal', ev.bid); tdVo('heal'); tdFx(ev.x, ev.y - 0.3, 'fx-heal-plus', '✚ +' + (ev.amount || '')); tdFxImg(ev.x, ev.y, 'heal', 'fx-small'); }
    else if (ev.kind === 'skill' && ev.skill === 'surge') { sfx('td-surge'); tdVo('surge'); tdFx(3, 10, 'fx-nuke', '🔮'); tdFxImg(3, 10, 'arcane', 'fx-big'); }
  }
}
function ent0() { return $('td-entities'); }
// Pesan besar perubahan fase (Sensei 2026-12-29 22:23): banner dari
// server broadcast, tampil sekali per seq ke semua player, 2,6 detik,
// tap untuk tutup. Warna per kind di CSS.
let tdBannerSeq = 0; let tdBannerTimer = null;
function tdShowPhaseBanner(banner) {
  if (!banner || !banner.seq || banner.seq === tdBannerSeq) return;
  tdBannerSeq = banner.seq;
  const el = $('td-phase-banner'); if (!el) return;
  $('td-banner-title').textContent = banner.title || '';
  $('td-banner-sub').textContent = banner.sub || '';
  el.className = 'td-phase-banner kind-' + (banner.kind || 'build') + (banner.kind === 'boss' ? ' boss-wave-' + banner.wave : '');
  el.onclick = () => el.classList.add('hidden');
  clearTimeout(tdBannerTimer);
  tdBannerTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}
// Timer fase besar (Sensei 22:23): angka besar + ring progres,
// sinkron dari state server tiap broadcast (tidak drift lokal).
function tdRenderTimer(st) {
  const num = $('td-timer-num'); const label = $('td-timer-label');
  const ring = $('td-timer-ring'); const box = $('td-timer');
  if (!num || !ring || !box) return;
  const C = 2 * Math.PI * 31;
  let secs; let frac; let urgent = false; let warn = false;
  if (st.over) { secs = st.won ? '🏆' : '💥'; frac = 1; label.textContent = st.won ? 'MENANG' : 'KALAH'; }
  else if (st.phase === 'build') {
    secs = Math.ceil(st.buildEndsInMs / 1000);
    frac = st.buildTotalMs ? Math.max(0, Math.min(1, st.buildEndsInMs / st.buildTotalMs)) : 0;
    label.textContent = 'BUILD';
    urgent = secs <= 5; warn = secs <= 10;
  } else {
    secs = Math.floor((st.waveElapsedMs || 0) / 1000);
    const left = (st.monsters || []).length;
    frac = st.waveTotal ? Math.max(0, Math.min(1, 1 - left / st.waveTotal)) : 0;
    label.textContent = 'BATTLE';
  }
  num.textContent = secs;
  ring.style.strokeDasharray = C.toFixed(1);
  ring.style.strokeDashoffset = (C * (1 - frac)).toFixed(1);
  box.className = 'td-timer phase-' + (st.over ? 'over' : st.phase) + (urgent ? ' urgent' : warn ? ' warn' : '');
}
// Tooltip skill saat hold (Sensei 23:37): efek singkat + jelas.
const TD_SKILL_INFO = {
  dps: '⚔️ War Cry — kecepatan serang dan damage DPS naik 100% (×2) selama 5 detik. Cooldown 60 detik.',
  defense: '❄️ Holy Freeze — semua monster beku 3 detik, setelah defreeze kena slow 70% selama 7 detik. Cooldown 70 detik.',
  builder: '⚒️ Golden Forge — kamu +300 gold, rekan +100 gold, semua unit heal 30% HP. Cooldown 70 detik.',
  nuker: '🔮 Arcane Surge — bar casting Mage & Sorcerer penuh 100% terus selama 3,5 detik, spam burst berkali-kali! Cooldown 90 detik.',
};
let tdSkillReady = false; let tdSkillHold = false; let tdSkillHoldTimer = null;
function tdShowSkillTip(show) {
  const tip = $('td-skill-tip'); if (!tip) return;
  tip.classList.toggle('hidden', !show);
}
let tdVoOverPlayed = false;
function renderTower(m) {
  tdPreloadAnim(m.state && m.state.wave, m.state && m.state.nextWave);
  tdBgmSync();
  const st = m.state;
  if (!st) return;
  if (st.over && !tdVoOverPlayed) { tdVoOverPlayed = true; tdVo(st.won ? 'win' : 'lose'); }
  if (!st.over) tdVoOverPlayed = false;
  // Formation lock (Sensei): battle cancels any pending deploy
  // ghost / move mode; deploy/move/upgrade/sell are build-only.
  if (st.phase !== 'build') { tdGhost = null; tdMoveMode = null; }
  $('td-wave').textContent = 'Wave ' + st.wave + '/' + st.maxWave;
  $('td-gold').textContent = '🪙 ' + st.gold;
  $('td-gate').textContent = '🏰 Guild ' + st.gateHp + '/' + st.gateMax;
  const gateFill = $('td-gate-fill');
  if (gateFill) gateFill.style.width = Math.max(0, Math.min(100, st.gateMax ? (st.gateHp / st.gateMax) * 100 : 0)) + '%';
  tdRenderTimer(st);
  tdShowPhaseBanner(st.phaseBanner);
  $('td-role-badge').textContent = st.myRole ? TD_ROLE_LABEL[st.myRole] : 'Penonton';
  const bb = st.builderBonus || {};
  const nw = st.nextWave || [];
  // Info ringkas chip kecil (Sensei 23:37): tanpa blok teks panjang.
  // Preview wave: tahan/hover nama monster = deskripsi singkat + stats.
  const chips = [];
  if (tdMoveMode) chips.push({ text: '↔️ Ketuk petak hijau = pindah' });
  else if (st.phase === 'build' && st.myRole) chips.push({ text: '🟩 Garis hijau = rekomendasi Guild' });
  if (st.phase === 'build' && nw.length) {
    chips.push({ text: '👀 Wave ' + (st.wave + 1) + ':' });
    for (const n of nw) {
      const info = tdMonsterInfo(n.type, st.wave + 1);
      chips.push(info
        ? { text: info.name + '×' + n.count, title: info.desc + ' HP ' + info.hp + ' · ATK ' + info.atk + ' · speed ' + info.speed + ' · bounty ' + info.bounty + 'G' }
        : { text: n.type + '×' + n.count });
    }
  }
  if (bb.goldPerSec > 0 || bb.generators > 0) chips.push({ text: '⚒️ Builder +' + bb.goldPerSec + ' gold/dtk semua role' });
  tdSetHtml('td-info-chips', chips.map((c) => '<span class="td-chip"'
    + (c.title ? ' title="' + escapeHtml(c.title) + '"' : '') + '>' + escapeHtml(c.text) + '</span>').join(''));
  const skill = (st.skills || []).find((s) => s.role === st.myRole);
  const skillBtn = $('btn-td-skill');
  if (skill) {
    tdSkillReady = skill.readyInMs <= 0 && !st.over;
    const skillHtml = '✨ ' + escapeHtml(skill.name)
      + (skill.readyInMs > 0 ? ' <span class="td-skill-cd">' + Math.ceil(skill.readyInMs / 1000) + 's</span>' : '');
    if (tdEls.htmlCache.skill !== skillHtml) { tdEls.htmlCache.skill = skillHtml; skillBtn.innerHTML = skillHtml; }
    skillBtn.classList.toggle('td-skill-cooling', !tdSkillReady);
    skillBtn.setAttribute('aria-disabled', tdSkillReady ? 'false' : 'true');
    $('td-skill-tip').textContent = (TD_SKILL_INFO[st.myRole] || skill.name)
      + (skill.readyInMs > 0 ? ' Siap lagi ' + Math.ceil(skill.readyInMs / 1000) + ' detik.' : ' Tahan untuk lihat efek, ketuk untuk pakai.');
  }
  $('btn-td-ready').disabled = st.phase !== 'build' || st.over;
  // Grid cells (transparent over map art).
  const grid = $('td-grid');
  if (!grid.dataset.built) {
    grid.dataset.built = '1';
    let html = '';
    for (let y = 0; y < 14; y++) {
      for (let x = 0; x < 7; x++) {
        html += '<button type="button" class="td-cell ' + tdTileClass(x, y) + '" data-x="' + x + '" data-y="' + y + '" style="' + tdCellStyle(x, y) + '" aria-label="Petak ' + x + ',' + y + '"></button>';
      }
    }
    grid.innerHTML = html;
    tdEls.cells = [...grid.querySelectorAll('.td-cell')];
    tdEls.cells.forEach((c) => {
      c.onclick = () => tdTapCell(parseInt(c.dataset.x, 10), parseInt(c.dataset.y, 10));
    });
  }
  const warnCols = new Set(st.warningColumns || []);
  const recommend = new Set(st.phase === 'build' && st.myRole ? tdRecommendCells(st.myRole, st.warningColumns || [], st.buildings || []) : []);
  const moveHero = tdMoveMode ? (st.buildings || []).find((b) => b.id === tdMoveMode.id) : null;
  (tdEls.cells || []).forEach((c) => {
    const x = parseInt(c.dataset.x, 10); const y = parseInt(c.dataset.y, 10);
    const zone = tdZoneOf(st, y);
    const moveSpec = moveHero ? (st.catalog || {})[moveHero.type] : null;
    const moveValid = moveHero && zone && (moveSpec && moveSpec.deployZone ? zone.id === moveSpec.deployZone : zone.roles.includes(moveHero.role))
      && (!!(moveSpec && moveSpec.overlay) || !(st.buildings || []).some((b) => b.x === x && b.y === y));
    const cellClass = 'td-cell ' + tdTileClass(x, y) + ' zone-' + (zone ? zone.id : 'monster')
      + (x === 0 || x === 6 ? ' safe-col' : '')
      + (warnCols.has(x) ? ' warn-col' : '')
      + (recommend.has(x + ',' + y) ? ' td-recommend' : '')
      + (moveValid ? ' td-move-valid' : '')
      + (tdSelected && tdSelected.x === x && tdSelected.y === y ? ' is-selected' : '');
    if (c.className !== cellClass) c.className = cellClass;
  });
  // Red warning lines on the columns the next wave attacks (Sensei).
  const warnLayer = tdLayer(ent0(), 'td-warn');
  const warnKey = (st.phase || '') + ':' + (st.warningColumns || []).join(',');
  if (tdEls.warnKey !== warnKey) {
    tdEls.warnKey = warnKey;
    warnLayer.innerHTML = (st.warningColumns || []).map((x) => tdWarnSvg(x, st.phase === 'wave')).join('');
  }
  // Entities layer: persistent DOM nodes keyed by id so CSS
  // transitions/animations run smoothly instead of restarting
  // every 100ms state broadcast (the old innerHTML rebuild).
  const ent = $('td-entities');
  const staticLayer = tdLayer(ent, 'td-static');
  const buildLayer = tdLayer(ent, 'td-buildings');
  const monLayer = tdLayer(ent, 'td-monsters');
  const projLayer = tdLayer(ent, 'td-projectiles');
  tdLayer(ent, 'td-fx');
  const ghostLayer = tdLayer(ent, 'td-ghost-layer');
  if (tdEls.obstacleKey !== 'field-town') {
    tdEls.obstacleKey = 'field-town';
    // Field art (Sensei 20:10): portal, town buildings and Guild Hall
    // are painted into field-guild-town-p1.webp; no pasted decor sprites.
    staticLayer.innerHTML = '';
  }
  const seenB = new Set();
  // Overlay stack (Sensei 18:34): hero numpuk di petak sama digeser
  // kecil + badge jumlah, lapis belakang semi-transparan.
  const tdStackGroups = {};
  for (const b of st.buildings || []) {
    const k = b.x + ',' + Math.round(b.y);
    (tdStackGroups[k] = tdStackGroups[k] || []).push(b.id);
  }
  const tdStackOff = [[0, 0], [7, -5], [-7, -9], [11, 3], [-11, 2], [0, -13]];
  for (const b of st.buildings || []) {
    seenB.add(b.id);
    let el = tdEls.buildings.get(b.id);
    if (!el) {
      el = document.createElement('span');
      el.className = 'td-ent td-building type-' + b.type;
      el.innerHTML = '<span class="td-shadow"></span><span class="td-heal-ring"></span><span class="td-unit-aura"></span><img class="td-sprite" src="' + tdAsset(b.type) + '" alt="' + b.type + '">'
        + '<span class="td-hp td-unit-hp"><em></em><i></i></span><span class="td-cast"><i></i><b></b></span><span class="td-lv"></span><span class="td-stack"></span>';
      buildLayer.appendChild(el);
      tdEls.buildings.set(b.id, el);
    }
    tdPlaceEnt(el, b.x + 0.5, b.y + 1, 1); // kaki di petak, skala ikut baris (2.5D)
    const stackIds = tdStackGroups[b.x + ',' + Math.round(b.y)] || [b.id];
    const stackIdx = stackIds.indexOf(b.id);
    // Bug posisi (Sensei 18:58): hanya hero overlay (Warrior/Assassin)
    // yang digeser visual; hero biasa selalu offset 0 supaya tidak
    // terlihat pindah sendiri saat charger numpuk/melewati petaknya.
    const chargerIds = stackIds.filter((id) => { const u = (st.buildings || []).find((v) => v.id === id); return u && (st.catalog[u.type] || {}).overlay; });
    const chargerIdx = chargerIds.indexOf(b.id);
    const stackOff = chargerIdx >= 0 ? tdStackOff[(chargerIdx + 1) % tdStackOff.length] : [0, 0];
    el.style.setProperty('--td-stack-x', stackOff[0] + 'px');
    el.style.setProperty('--td-stack-y', stackOff[1] + 'px');
    el.style.zIndex = 10 + Math.round(b.y) * 2 + stackIdx; // baris bawah di depan
    el.classList.toggle('td-stack-back', chargerIdx >= 0 && chargerIdx < chargerIds.length - 1);
    const stackBadge = el.querySelector('.td-stack');
    if (stackBadge) stackBadge.textContent = (stackIds.length > 1 && stackIdx === stackIds.length - 1) ? '×' + stackIds.length : '';
    const bSpec = (st.catalog || {})[b.type] || {};
    const lvBadge = el.querySelector('.td-lv');
    lvBadge.textContent = bSpec.noLevel ? '' : 'Lv' + b.level; // Sensei 20:02: badge sekali-pakai di field dihapus, mengganggu
    lvBadge.style.display = bSpec.noLevel ? 'none' : '';
    el.classList.toggle('aura-lv5', !bSpec.noLevel && b.level >= 5 && b.level < 7);
    el.classList.toggle('aura-lv7', !bSpec.noLevel && b.level >= 7);
    el.classList.toggle('td-moving', !!(tdMoveMode && tdMoveMode.id === b.id));
    const img = el.querySelector('.td-sprite');
    tdSetFrame(img, b.type, tdBuildingFrame(b));
    const target = tdAimRotation(b.type, b.aimDeg);
    const cur = tdEls.aim.get(b.id) || 0;
    const next = cur + (target - cur) * 0.45; // smooth lerp toward target
    tdEls.aim.set(b.id, next);
    img.style.setProperty('--td-lean', next.toFixed(1) + 'deg');
    img.style.setProperty('--td-flip', tdAimFlip(b.aimDeg));
    el.classList.toggle('firing', !!b.firing);
    el.classList.toggle('webbed', !!b.webbed);
    el.classList.toggle('healing', !!b.healing);
    el.classList.toggle('charging', !!b.charging);
    el.classList.toggle('healed', !!b.healed);
    const healRing = el.querySelector('.td-heal-ring');
    if (b.healRadius) {
      const cells = b.healRadius * 2 + 1;
      healRing.style.display = '';
      healRing.style.width = (cells * 100) + '%';
      healRing.style.height = (cells * 100) + '%';
      healRing.style.left = ((1 - cells) / 2 * 100) + '%';
      healRing.style.top = ((1 - cells) / 2 * 100) + '%';
    } else healRing.style.display = 'none';
    el.classList.toggle('hit', !!b.hit);
    const isCaster = b.type === 'mage' || b.type === 'sorcerer';
    el.classList.toggle('casting', isCaster);
    el.classList.toggle('surging', !!b.surging);
    el.style.setProperty('--td-cast', (b.castPct || 0) + '%');
    const hpPct = b.maxHp ? Math.max(0, Math.min(100, b.hp / b.maxHp * 100)) : 100;
    const hpBar = el.querySelector('.td-unit-hp i');
    hpBar.style.width = hpPct + '%'; const hpGhost = el.querySelector('.td-unit-hp em'); if (hpGhost) hpGhost.style.width = hpPct + '%';
    hpBar.style.background = hpPct > 50 ? '#57e389' : hpPct > 25 ? '#ffd93c' : '#ff6b6b';
    const castEl = el.querySelector('.td-cast');
    castEl.style.display = isCaster ? '' : 'none';
    if (isCaster) {
      castEl.querySelector('i').style.width = (b.castPct || 0) + '%';
      castEl.querySelector('b').textContent = (b.castPct || 0) + '%';
    }
  }
  for (const [id, el] of tdEls.buildings) if (!seenB.has(id)) { el.remove(); tdEls.buildings.delete(id); tdEls.aim.delete(id); }
  const seenM = new Set();
  for (const mon of st.monsters || []) {
    seenM.add(mon.id);
    let el = tdEls.monsters.get(mon.id);
    if (!el) {
      el = document.createElement('span');
      el.className = 'td-ent td-mon type-' + mon.type + ((mon.size || 1) > 1 ? ' td-boss-big boss-size-' + mon.size : '')
        + (mon.color ? ' boss-' + mon.color : '');
      el.innerHTML = '<span class="td-shadow"></span>' + (mon.type === 'boss' ? '<span class="td-boss-aura"></span>' : '')
        + '<span class="td-sprite" role="img" aria-label="' + mon.type + '"></span>'
        + (mon.type === 'healer' ? '<span class="td-aura"></span>' : '')
        + '<span class="td-hp"><em></em><i></i></span>';
      monLayer.appendChild(el);
      tdEls.monsters.set(mon.id, el);
    }
    // Boss footprint 3x3 (w5/10) / 5x5 (w15) Sensei 17:10: sprite
    // membesar menutupi footprint, mon.x/mon.y = titik tengahnya.
    const mSize = mon.size || 1; const mRad = (mSize - 1) / 2;
    tdPlaceEnt(el, mon.x + 0.5, mon.y + mRad + 1, mSize);
    el.style.zIndex = 10 + Math.round(mon.y + mRad) * 2;
    tdSetFrame(el.querySelector('.td-sprite'), mon.type, tdMonsterFrame(mon, !!st.frozen));
    el.classList.toggle('attacking', !!mon.attacking);
    el.classList.toggle('flying', !!mon.flying);
    el.classList.toggle('slowed', !!mon.slowed);
    el.classList.toggle('zigzag', !!mon.zigzag);
    el.classList.toggle('revived', !!mon.revived);
    el.classList.toggle('frozen', !!st.frozen);
    const pct = Math.max(0, Math.min(100, mon.hp / mon.maxHp * 100));
    const bar = el.querySelector('.td-hp i');
    bar.style.width = pct + '%'; const monGhost = el.querySelector('.td-hp em'); if (monGhost) monGhost.style.width = pct + '%';
    bar.style.background = pct > 50 ? '#57e389' : pct > 25 ? '#ffd93c' : '#ff6b6b';
  }
  for (const [id, el] of tdEls.monsters) if (!seenM.has(id)) { el.remove(); tdEls.monsters.delete(id); }
  // Projectiles: animate from muzzle to target over their ttl.
  for (const p of st.projectiles || []) {
    if (projLayer.querySelector('[data-pid="' + p.id + '"]')) continue;
    const el = document.createElement('span');
    el.className = 'td-proj proj-' + p.type;
    el.dataset.pid = p.id;
    const dur = Math.max(90, p.ttlMs || 200);
    const pp = tdProj(p.x + 0.5, p.y + 0.5); el.style.left = pp.x + '%'; el.style.top = pp.y + '%';
    el.style.transition = 'left ' + dur + 'ms linear, top ' + dur + 'ms linear';
    projLayer.appendChild(el);
    requestAnimationFrame(() => {
      const pq = tdProj(p.tx + 0.5, p.ty + 0.5); el.style.left = pq.x + '%'; el.style.top = pq.y + '%';
    });
    setTimeout(() => { tdFx(p.tx, p.ty, 'fx-impact', ''); el.remove(); }, dur + 30);
  }
  tdHandleEvents(st);
  // Ghost preview layer (rebuilt; it is transient by design).
  let ghtml = '';
  if (tdGhost) {
    const spec = (st.catalog || {})[tdGhost.item] || {};
    const range = spec.healAura ? 1.5 : (spec.range || 0); // Healer: lingkaran = radius heal Lv1 (1 kotak)
    const gp = tdProj(tdGhost.x + 0.5, tdGhost.y + 0.5);
    const gScale = tdRowScale(tdGhost.y + 0.5);
    const cp = tdProj(Math.min(6, tdGhost.x + 1.6), tdGhost.y);
    ghtml += '<span class="td-range" style="left:' + gp.x + '%;top:' + gp.y + '%'
      + ';width:' + (range * 2 / 7 * 100 * gScale) + '%;aspect-ratio:1.7"></span>'
      + '<span class="td-ent td-ghost" id="td-ghost-ent">'
      + '<img class="td-sprite" src="' + tdAsset(tdGhost.item) + '" alt=""></span>'
      + '<span class="td-confirm" style="left:' + Math.min(72, cp.x) + '%;top:' + cp.y + '%">'
      + '<button type="button" id="td-yes" aria-label="Deploy">✓</button>'
      + '<button type="button" id="td-no" aria-label="Batal">✕</button></span>';
  }
  ghostLayer.innerHTML = ghtml;
  const ghostEnt = $('td-ghost-ent');
  if (ghostEnt && tdGhost) tdPlaceEnt(ghostEnt, tdGhost.x + 0.5, tdGhost.y + 1, 1);
  const yes = $('td-yes'); const no = $('td-no');
  if (yes) yes.onclick = () => { sfx('td-deploy'); send('td_deploy', { item: tdGhost.item, x: tdGhost.x, y: tdGhost.y }); tdGhost = null; tdSelected = null; };
  if (no) no.onclick = () => { tdGhost = null; if (S.towerMeta) renderTower(S.towerMeta); };
  // Role bar: who holds what.
  tdSetHtml('td-roles', (m.players || []).map((p, i) => {
    const role = (st.roles || [])[i];
    const cap = (st.deployCap || {})[role] || 0;
    const quota = (st.deployQuota || {})[role] || 0;
    const used = (st.deployUsed || [])[i] || 0;
    const count = (st.deployedCount || [])[i] || 0;
    return '<span class="td-role-chip' + (p.id === m.you ? ' me' : '') + '">'
      + (TD_ROLE_LABEL[role] || '') + ' · ' + escapeHtml(p.nickname) + (p.isBot ? ' 🤖' : '')
      + ' · 🪙' + ((st.goldAll || [])[i] || 0) + ' · 🏗️ ' + count + '/' + cap + ' · kuota sisa ' + Math.max(0, quota - used) + '</span>';
  }).join(''));
}
function tdClosePopup() { $('td-popup').classList.add('hidden'); }
function tdTapCell(x, y) {
  const st = S.tower;
  if (!st || st.over) return;
  if (st.phase !== 'build') {
    // Battle: info only, no formation actions (Sensei lock).
    tdGhost = null; tdMoveMode = null; tdSelected = { x, y };
    const zoneB = tdZoneOf(st, y);
    const popB = $('td-popup');
    const stackB = (st.buildings || []).filter((b) => b.x === x && Math.round(b.y) === y);
    const exB = stackB[0];
    let htmlB = '<button type="button" class="td-pop-x" id="td-pop-x" aria-label="Tutup menu">✕</button>'
      + '<div class="td-pop-title">' + (zoneB ? TD_ZONE_LABEL[zoneB.id] : '') + ' Zone</div>';
    if (exB) {
      const specB = st.catalog[exB.type];
      htmlB += '<div class="td-pop-sub">' + stackB.map((u) => st.catalog[u.type].name + (st.catalog[u.type].noLevel ? '' : ' Lv' + u.level)).join(' + ')
        + (stackB.length > 1 ? ' (numpuk ×' + stackB.length + ')' : '') + ' · HP ' + exB.hp + '/' + exB.maxHp + '</div>';
    } else {
      htmlB += '<div class="td-pop-sub">Petak kosong' + (x === 0 || x === 6 ? ' · zona aman' : '') + '</div>';
    }
    htmlB += '<div class="td-pop-sub">🔒 Deploy/pindah/upgrade/jual hanya di fase building — formasi terkunci saat battle.</div>';
    popB.innerHTML = htmlB;
    popB.classList.toggle('td-pop-left', x >= 4); popB.style.top = tdPopupTop(y);
    popB.classList.remove('hidden');
    const popXB = $('td-pop-x');
    if (popXB) popXB.onclick = (ev) => { ev.stopPropagation(); tdClosePopup(); tdSelected = null; };
    renderTower(S.towerMeta);
    popB.classList.remove('hidden');
    return;
  }
  if (tdGhost) { tdGhost.x = x; tdGhost.y = y; tdSelected = { x, y }; renderTower(S.towerMeta); return; }
  if (tdMoveMode) {
    const hero = (st.buildings || []).find((b) => b.id === tdMoveMode.id);
    tdMoveMode = null; tdSelected = null;
    if (hero && !(hero.x === x && hero.y === y)) send('td_move', { id: hero.id, x, y });
    renderTower(S.towerMeta); return;
  }
  tdSelected = { x, y };
  const zone = tdZoneOf(st, y);
  const pop = $('td-popup');
  const occupants = (st.buildings || []).filter((b) => b.x === x && Math.round(b.y) === y);
  const existing = occupants.find((b) => b.seat === ((S.towerMeta.players || []).findIndex((p) => p.id === S.towerMeta.you))) || occupants[0];
  const mySeat = (S.towerMeta.players || []).findIndex((p) => p.id === S.towerMeta.you);
  let html = '<button type="button" class="td-pop-x" id="td-pop-x" aria-label="Tutup menu">✕</button>'
    + '<div class="td-pop-title">' + (zone ? TD_ZONE_LABEL[zone.id] : '') + ' Zone</div>';
  if (existing) {
    const spec = st.catalog[existing.type];
    html += '<div class="td-pop-sub">' + occupants.map((u) => st.catalog[u.type].name + (st.catalog[u.type].noLevel ? '' : ' Lv' + u.level)).join(' + ')
      + (occupants.length > 1 ? ' (numpuk ×' + occupants.length + ')' : '') + ' — ' + TD_ROLE_LABEL[existing.role] + ' · HP ' + existing.hp + '/' + existing.maxHp + '</div>';
    if (existing.seat === mySeat) {
      const maxLv = st.maxLevel || 7;
      if (!spec.noLevel && existing.level < maxLv) {
        const upCost = ((st.upgradeCosts || {})[existing.type] || [])[existing.level - 1] || Math.round(spec.cost * 0.8 * existing.level);
        html += '<button type="button" class="td-pop-item" id="td-up">⬆️ Upgrade Lv' + (existing.level + 1) + ' (' + upCost + 'G)'
          + (existing.level + 1 === 5 ? ' ✨ aura!' : existing.level + 1 === 7 ? ' 🌟 aura besar!' : '') + '</button>';
      } else if (!spec.noLevel) html += '<div class="td-pop-sub">🌟 Level maksimum Lv' + maxLv + '</div>';
      html += '<button type="button" class="td-pop-item" id="td-move">↔️ Pindah hero</button>';
      html += '<button type="button" class="td-pop-item" id="td-sell">💰 Jual</button>';
    } else html += '<div class="td-pop-sub">Hero rekan timmu</div>';
    // Overlay deploy (Sensei 18:34): Warrior/Assassin boleh numpuk
    // di petak terisi ini, selama zona sah untuk role kamu.
    if (st.myRole && zone && (zone.roles.includes(st.myRole) || zone.id === 'white')) {
      const mySeatO = (S.towerMeta.players || []).findIndex((p) => p.id === S.towerMeta.you);
      const quotaLeftO = Math.max(0, ((st.deployQuota || {})[st.myRole] || 0) - ((st.deployUsed || [])[mySeatO] || 0));
      const myCountO = (st.deployedCount || [])[mySeatO] || 0;
      const myCapO = (st.deployCap || {})[st.myRole] || 0;
      for (const [item, ospec] of Object.entries(st.catalog)) {
        if (ospec.role !== st.myRole || !ospec.overlay || zone.id !== ospec.deployZone) continue;
        // Maks 1 Warrior/Assassin per pemain di field (Sensei 19:54).
        const alreadyO = ospec.maxField && (st.buildings || []).some((b) => b.seat === mySeatO && b.type === item);
        const affordO = !alreadyO && st.gold >= ospec.cost && quotaLeftO > 0 && myCountO < myCapO;
        html += '<button type="button" class="td-pop-item" data-item="' + item + '"' + (affordO ? '' : ' disabled') + '>'
          + '<img src="' + tdAsset(item) + '" alt="">'
          + '<span class="td-pop-text"><strong>' + ospec.name + ' numpuk</strong> <span class="td-price">' + ospec.cost + 'G</span>'
          + '<span class="td-pop-desc">' + TD_DEPLOY_DESC[item] + '</span><span class="td-pop-stats">HP ' + ospec.hp + ' · dmg ' + ospec.dmg
          + (alreadyO ? ' · ⚠️ sudah ada 1 di field' : '') + '</span></span></button>';
      }
    }
  } else if (!st.myRole || !zone || (!zone.roles.includes(st.myRole)
      && !(zone.id === 'white' && Object.values(st.catalog).some((sp) => sp.role === st.myRole && sp.deployZone === 'white')))) {
    html += '<div class="td-pop-sub">' + (zone && zone.id === 'white'
      ? 'White Zone khusus Warrior & Assassin.'
      : 'Zona ini tidak available untuk role kamu' + (st.myRole ? ' (' + TD_ROLE_LABEL[st.myRole] + ')' : '')) + '</div>';
  } else {
    const mySeatIdx = (S.towerMeta.players || []).findIndex((p) => p.id === S.towerMeta.you);
    const quotaLeft = Math.max(0, ((st.deployQuota || {})[st.myRole] || 0) - ((st.deployUsed || [])[mySeatIdx] || 0));
    const myCount = (st.deployedCount || [])[mySeatIdx] || 0;
    const myCap = (st.deployCap || {})[st.myRole] || 0;
    html += '<div class="td-pop-sub">' + TD_ROLE_LABEL[st.myRole] + ' · ' + myCount + '/' + myCap + ' · kuota ' + quotaLeft + '</div>';
    if (myCount >= myCap) html += '<div class="td-pop-sub">⚠️ Cap penuh — jual dulu untuk tambah.</div>';
    else if (quotaLeft <= 0) html += '<div class="td-pop-sub">⚠️ Kuota habis — tunggu building berikutnya.</div>';
    for (const [item, spec] of Object.entries(st.catalog)) {
      if (spec.role !== st.myRole) continue;
      if (spec.deployZone ? zone.id !== spec.deployZone : zone.id === 'white') continue;
      // Maks 1 Warrior/Assassin per pemain di field (Sensei 19:54).
      const alreadyField = spec.maxField && (st.buildings || []).some((b) => b.seat === mySeatIdx && b.type === item);
      const afford = !alreadyField && st.gold >= spec.cost && quotaLeft > 0 && myCount < myCap;
      html += '<button type="button" class="td-pop-item" data-item="' + item + '"' + (afford ? '' : ' disabled') + '>'
        + '<img src="' + tdAsset(item) + '" alt="">'
        + '<span class="td-pop-text"><strong>' + spec.name + '</strong> <span class="td-price">' + spec.cost + 'G</span>'
        + '<span class="td-pop-desc">' + TD_DEPLOY_DESC[item] + '</span><span class="td-pop-stats">HP ' + spec.hp
        + (spec.castMs ? ' · cast ' + (spec.castMs / 1000) + 'dtk · dmg ' + spec.dmg : spec.dmg ? ' · dmg ' + spec.dmg + ' · range ' + spec.range : '')
        + (alreadyField ? ' · ⚠️ sudah ada 1 di field' : '') + '</span></span></button>';
    }
  }
  html += '<div class="td-pop-sub">Ketuk item · luar = batal</div>';
  pop.innerHTML = html;
  // Popup di sisi berlawanan petak terpilih, list vertikal.
  pop.classList.toggle('td-pop-left', x >= 4); pop.style.top = tdPopupTop(y);
  pop.classList.remove('hidden');
  const popX = $('td-pop-x');
  if (popX) popX.onclick = (ev) => { ev.stopPropagation(); tdClosePopup(); tdSelected = null; };
  pop.querySelectorAll('[data-item]').forEach((b) => {
    b.onclick = () => { tdGhost = { item: b.dataset.item, x, y }; tdClosePopup(); renderTower(S.towerMeta); };
  });
  const up = $('td-up'); const sellBtn = $('td-sell'); const moveBtn = $('td-move');
  if (up) up.onclick = () => { sfx('td-upgrade'); send('td_upgrade', { id: existing.id }); tdClosePopup(); };
  if (sellBtn) sellBtn.onclick = () => { sfx('td-sell'); send('td_sell', { id: existing.id }); tdClosePopup(); };
  if (moveBtn) moveBtn.onclick = () => { tdMoveMode = { id: existing.id }; tdClosePopup(); renderTower(S.towerMeta); };
  renderTower(S.towerMeta);
  pop.classList.remove('hidden'); // renderTower tidak menyentuh popup, pastikan tetap tampil
}
document.addEventListener('DOMContentLoaded', () => {
  const botBtn = $('btn-tower-bot');
  if (botBtn) botBtn.onclick = () => {
    if (!ensureHello()) return;
    send('create_tower_bot_room', { role: $('tower-bot-role').value });
  };
  const leave = $('btn-leavegame-tower');
  if (leave) leave.onclick = confirmLeaveGame;
  const skill = $('btn-td-skill');
  if (skill) {
    // Hold = tooltip efek, tap = pakai skill; hold tidak memicu skill.
    skill.addEventListener('pointerdown', () => {
      tdSkillHold = false;
      clearTimeout(tdSkillHoldTimer);
      tdSkillHoldTimer = setTimeout(() => { tdSkillHold = true; tdShowSkillTip(true); }, 350);
    });
    const endHold = () => { clearTimeout(tdSkillHoldTimer); tdShowSkillTip(false); };
    skill.addEventListener('pointerup', endHold);
    skill.addEventListener('pointerleave', endHold);
    skill.addEventListener('pointercancel', endHold);
    skill.addEventListener('contextmenu', (ev) => ev.preventDefault());
    skill.addEventListener('mouseenter', () => tdShowSkillTip(true));
    skill.addEventListener('mouseleave', () => tdShowSkillTip(false));
    skill.addEventListener('focus', () => tdShowSkillTip(true));
    skill.addEventListener('blur', () => tdShowSkillTip(false));
    skill.onclick = () => {
      if (tdSkillHold) { tdSkillHold = false; return; }
      if (tdSkillReady) send('td_skill', {});
    };
  }
  const ready = $('btn-td-ready');
  if (ready) ready.onclick = () => { sfx('td-ready'); send('td_ready_wave', {}); };
  document.querySelectorAll('#lobby-tower-role .seg-btn').forEach((b) => {
    b.onclick = () => send('td_pick_role', { role: b.dataset.role });
  });
  const board = $('td-board');
  if (board) board.addEventListener('click', (ev) => {
    const pop = $('td-popup');
    if (pop && !pop.classList.contains('hidden') && !pop.contains(ev.target)) {
      // Tap anywhere outside closes the popup and is swallowed, so it
      // never selects another cell or deploys by accident (Sensei).
      ev.stopPropagation(); ev.preventDefault();
      tdClosePopup(); tdSelected = null;
      return;
    }
    // 2.5D tap: inverse-project the tap point to the logical cell.
    // Confirm buttons / banner / popup handle their own clicks;
    // keyboard Enter on a focused cell (detail 0) uses its onclick.
    if (ev.detail === 0) return;
    if (ev.target.closest && ev.target.closest('#td-popup,.td-confirm,#td-phase-banner')) return;
    const rect = board.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const cell = tdCellFromPoint((ev.clientX - rect.left) / rect.width, (ev.clientY - rect.top) / rect.height);
    if (cell) tdTapCell(cell.x, cell.y);
  }, true);
});

// ---------- Tower Defense tutorial (Sensei, 2026-12-29) ----------
// Interactive step-by-step tutorial on a sandbox board + a summary
// page. Client-only: practice deploy never touches the real game,
// gold, or server. Done/skipped state lives in localStorage so
// returning players are not nagged; Cara Main stays available.
const TD_TUTORIAL_KEY = 'mabar_td_tutorial_v1';
const TD_TUT_UNITS = [
  { id: 'warrior', role: 'dps', name: 'Warrior', desc: 'Deploy KHUSUS di White Zone. Menerjang maju pelan di kolomnya melewati hero rekan sampai Monster Zone, dan hanya bertahan 1 wave — hilang setelah wave selesai, bisa diserang dan kena damage monster. HP 450, damage 110. Bisa deploy numpuk (overlay) dengan hero lain, tapi MAKSIMAL 1 Warrior per pemain di field. Harga murah 50G, hero sekali pakai — TIDAK bisa naik level.', price: '50G' },
  { id: 'archer', role: 'dps', name: 'Archer', desc: 'Tembak jarak jauh 3,6 petak, damage 60, tapi HP tipis (340). Taruh di belakang Warrior/Paladin.', price: '160G' },
  { id: 'paladin', role: 'defense', name: 'Paladin', desc: 'HP paling tebal 2.400. Berdiri tepat di kolom serangan monster, ia menahan lebih lama; aura-nya melindungi rekan di sekitar.', price: '180G' },
  { id: 'enchanter', role: 'defense', name: 'Enchanter', desc: 'HP tipis 230, fokus debuff: slow 45% + weaken (serangan monster turun, monster menerima damage lebih besar).', price: '150G' },
  { id: 'healer_hero', role: 'defense', name: 'Healer', desc: 'Hero Defense termahal (260G). Heal hero/building rekan di sekitarnya radius 1 kotak — Lv5 radius 2 block, Lv7 radius 3 block. HP 540, damage kecil, tidak heal diri sendiri. Taruh di depan (Front Zone) supaya Assassin yang menerjang tetap dalam radius heal-nya.', price: '260G' },
  { id: 'mage', role: 'nuker', name: 'Mage', desc: 'Casting 0-100% selama 7 detik, lalu burst 450 khusus mengincar boss/tank terbesar. HP tipis 210.', price: '300G' },
  { id: 'sorcerer', role: 'nuker', name: 'Sorcerer', desc: 'Casting 0-100% lebih lambat (10,5 detik), lalu area damage 400 ke kerumunan. HP tipis 230.', price: '340G' },
  { id: 'assassin_hero', role: 'nuker', name: 'Assassin', desc: 'Hero Nuker termurah (90G). Deploy KHUSUS di White Zone. Menerjang CEPAT di satu garis/kolomnya melewati hero rekan sampai Monster Zone, dan hanya bertahan 1 wave — hilang setelah wave selesai, bisa diserang dan kena damage monster. HP tipis 400 tapi serangan besar 340. Bisa deploy numpuk (overlay) dengan hero lain, tapi MAKSIMAL 1 Assassin per pemain di field. Hero sekali pakai — TIDAK bisa naik level; kombinasikan dengan Healer agar tahan lama.', price: '90G' },
  { id: 'blacksmith', role: 'builder', name: 'Blacksmith', desc: 'Building Forge: damage semua unit tim naik + gold berkala ke semua role.', price: '200G' },
  { id: 'alchemist', role: 'builder', name: 'Alchemist', desc: 'Building Lab: heal unit tim + gold ke semua role + skill semua lebih cepat siap.', price: '180G' },
];
const TD_TUT_MONSTERS = Object.entries(TD_MONSTER_INFO).map(([id, m]) => ({
  id: id.startsWith('boss_') ? 'boss' : id, name: m.name, wave: m.wave, desc: m.desc,
  stats: 'HP ' + m.hp + ' · ATK ' + m.atk + ' · speed ' + m.speed + ' · bounty ' + m.bounty + 'G',
}));
const TD_TUTORIAL_STEPS = [
  { title: '🎯 Tujuan: lindungi Guild!',
    body: 'Monster turun <strong>lurus ke bawah</strong> dari atas menuju <strong>Guild Hall</strong>, menyerang hero yang menghalangi kolomnya. Bertahanlah <strong>15 wave</strong> — ada <strong>boss raksasa</strong> di wave 5, 10, dan 15 — ukurannya <strong>3×3 block</strong>, boss terakhir wave 15 <strong>5×5 block</strong>! Warnanya beda tiap boss: wave 5 <strong>hijau</strong>, wave 10 <strong>ungu</strong>, wave 15 <strong>merah beraura jahat</strong>! Tank juga lebih banyak di wave 5, 10, dan 11–15. Monster yang lolos mengurangi HP Guild (1.200). HP Guild habis = kalah; wave 15 bersih = menang!',
    highlight: [[3, 0], [3, 1], [3, 13]], sprites: [['boss', 3, 1], ['slime', 3, 3], ['core', 3, 13]] },
  { title: '🔴 Garis merah & zona aman',
    body: 'Papan punya <strong>7 kolom</strong>. Monster darat hanya muncul di <strong>5 kolom tengah</strong> dan jalan lurus — kolom <strong>paling kiri dan kanan adalah zona aman</strong>. Wave awal hanya <strong>1 line</strong> serangan, lalu naik bertahap: 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5 line. Sebelum wave, <strong>garis merah</strong> menunjukkan persis kolom mana yang akan diserang — taruh tank di kolom itu! Hati-hati: <strong>Shadow Assassin</strong> (wave 8+) muncul di zona aman, dan monster terbang (bat, ghost) belakangan bisa muncul di kolom mana saja termasuk zona aman.',
    highlight: [[3, 0], [3, 4], [3, 8], [0, 6], [6, 6]], sprites: [['slime', 3, 2], ['assassin', 0, 5], ['bat', 6, 3], ['core', 3, 13]] },
  { title: '🗺️ Zona berlapis + White Zone',
    body: 'Zona dari atas: <strong>Monster Zone</strong> (monster spawn, tidak bisa deploy) → <strong>White Zone</strong> (putih — area deploy <strong>KHUSUS Warrior & Assassin</strong> sekali pakai; hero lain tidak bisa deploy di sini) → <strong>Front Zone</strong> (hanya <strong>Defense & DPS</strong> — garis depan tank) → <strong>Mid Zone</strong> (<strong>DPS, Defense, Nuker</strong>) → <strong>Rear Zone</strong> (khusus <strong>Building/Builder</strong> di belakang, dekat Guild Hall).',
    highlight: 'zones', sprites: [['warrior', 3, 6], ['paladin', 2, 8], ['core', 3, 13]] },
  { title: '⚔️🛡️ Role DPS & Defense',
    body: '<strong>DPS</strong> mencicil monster: <strong>Warrior</strong> melee HP tebal deploy khusus White Zone lalu menerjang maju dan cuma bertahan 1 wave lalu hilang setelah wave selesai, <strong>Archer</strong> jarak jauh HP tipis di Mid Zone. <strong>Defense</strong> menahan + melemahkan + menyembuhkan: <strong>Paladin</strong> tank HP 2.400 di Front Zone jalur monster, <strong>Enchanter</strong> debuff slow + weaken, <strong>Healer</strong> (300G, termahal di Defense) heal rekan di sekitarnya radius 1 kotak, Lv5 radius 2, Lv7 radius 3. Satu pemain = satu role.',
    highlight: [[1, 6], [5, 10], [3, 8], [2, 10], [4, 10]],
    sprites: [['warrior', 1, 6], ['archer', 5, 10], ['paladin', 3, 8], ['enchanter', 2, 10], ['healer_hero', 4, 10]] },
  { title: '🚀⛏️ Role Nuker & Builder',
    body: '<strong>Nuker</strong> burst besar: <strong>Mage</strong> casting 0-100% lalu menghajar boss, <strong>Sorcerer</strong> casting lebih lambat tapi area damage besar, <strong>Assassin</strong> murah (90G) deploy khusus White Zone, menerjang cepat di kolomnya melewati hero rekan sampai Monster Zone, serangan besar — hero sekali pakai cuma bertahan 1 wave, hilang setelah wave selesai, bisa diserang dan kena damage monster, tidak bisa naik level, bisa deploy numpuk (overlay) dengan hero lain tapi <strong>maksimal 1 Assassin per pemain di field</strong>, kombinasikan dengan <strong>Healer</strong> supaya tahan lama. <strong>Warrior</strong> DPS juga deploy khusus White Zone dan menerjang maju sampai Monster Zone, tapi lebih lambat, harganya murah 50G, sama-sama sekali pakai cuma bertahan 1 wave lalu hilang setelah wave selesai, bisa diserang dan kena damage monster, tidak bisa naik level, bisa numpuk overlay dengan hero lain tapi <strong>maksimal 1 Warrior per pemain di field</strong>. <strong>Builder</strong> mempercepat semua: <strong>Blacksmith</strong> Forge menaikkan damage tim, <strong>Alchemist</strong> Lab heal unit + skill cepat. Nuker di Mid Zone. Building Builder di Rear Zone.',
    highlight: [[3, 10], [5, 11], [1, 12], [5, 13]],
    sprites: [['mage', 3, 10], ['sorcerer', 5, 11], ['assassin_hero', 3, 6], ['healer_hero', 4, 10], ['blacksmith', 1, 12], ['alchemist', 5, 13], ['core', 3, 13]] },
  { title: '👆 Praktik: deploy unit',
    body: 'Coba sendiri! Kamu role <strong>DPS</strong>. Ketuk petak kuning menyala di White Zone, pilih Warrior di popup samping, lihat bayangan + lingkaran jangkauan, lalu ketuk <strong>✓</strong> untuk deploy (✕ batal, popup bisa ditutup tombol X atau tap di luar). Item hanya bisa dideploy <strong>role pemiliknya</strong> ke zona yang available — Warrior & Assassin khusus White Zone.',
    practice: true, highlight: [[2, 6]], sprites: [['core', 3, 13]] },
  { title: '🪙 Uang masing-masing',
    body: 'Gold itu <strong>uang masing-masing</strong> role — fokus kelola kantongmu sendiri. Gold masuk dari bounty kill yang <strong>besar</strong> (pembunuh dapat porsi terbesar, sisanya dibagi rekan) + bonus tiap wave yang <strong>naik terus</strong> — ekonominya deras supaya hero <strong>cepat naik level</strong> sampai aura Lv5/Lv7. Sebagai gantinya HP monster <strong>makin tebal tiap wave</strong> (serangannya tetap), jadi jangan pelit upgrade! <strong>Builder mempercepat semua player</strong> (gold berkala, damage, heal, cooldown) tapi <strong>uang tetap masing-masing</strong>, masuk ke kantong tiap role.',
    highlight: [[1, 12], [5, 13]], sprites: [['blacksmith', 1, 12], ['alchemist', 5, 13], ['core', 3, 13]] },
  { title: '🏗️ Cap 5, level 7, pindah hero',
    body: 'Batas maksimal deploy <strong>5 item per role</strong>, berlaku semua role — penuh? <strong>Jual dulu</strong> yang lama (refund 70%). Kuota deploy per wave: DPS 2, Defense 2, Builder 1, Nuker 1. Hero bisa <strong>di-upgrade sampai Lv7</strong>: HP/damage/range/casting naik tiap level, di <strong>Lv5 hero beraura</strong>, di <strong>Lv7 auranya lebih besar lagi</strong> — kecuali <strong>Warrior & Assassin</strong>: hero sekali pakai harga murah, <strong>tidak bisa naik level</strong>, tapi deploy <strong>khusus di White Zone</strong>, bisa <strong>numpuk (overlay)</strong> dengan hero lain, menerjang melewati hero di depannya sampai <strong>Monster Zone</strong>, tapi <strong>cuma bertahan 1 wave — hilang setelah wave selesai, dan bisa diserang serta kena damage monster</strong>. <strong>Maksimal 1 Warrior dan 1 Assassin per pemain di field</strong> — sudah ada 1, tidak bisa deploy lagi sampai yang ada mati/dijual. Hero juga bisa <strong>dipindah</strong>: ketuk hero → Pindah → ketuk petak hijau menyala, gratis. <strong>Deploy, pindah, upgrade, dan jual HANYA bisa di fase building</strong> — saat battle formasi terkunci, jadi rencanakan baik-baik sebelum wave mulai!',
    highlight: [[1, 6], [3, 6], [5, 10]], sprites: [['warrior', 1, 6], ['warrior', 3, 6], ['archer', 5, 10]] },
  { title: '🛡️ Monster menyerang unit',
    body: 'Monster jalan <strong>lurus di kolomnya</strong> dan menyerang hero yang <strong>menghalangi kolom itu</strong> — tidak berbelok mengejar hero di kolom sebelah. Taruh tank (Warrior, Paladin) <strong>tepat di kolom garis merah</strong>, unit HP tipis di kolom sebelahnya atau zona aman. Unit penghalang tumbang = monster lanjut lurus. Monster terbang tidak berhenti menyerang — butuh unit anti-udara. Waspadai wolf yang melompati tank di kolomnya, kobold yang menghajar building penghalang, dan Shadow Assassin di zona aman — daftar lengkapnya di Ringkasan Cara Main.',
    highlight: [[3, 8], [3, 10], [3, 11]], sprites: [['tank', 3, 5], ['paladin', 3, 8], ['archer', 3, 10], ['mage', 3, 11]] },
  { title: '🔮 Casting & skill',
    body: 'Mage/Sorcerer mengisi bar <strong>casting 0-100%</strong> di atas kepalanya, tahan di 100% sampai target masuk jangkauan, lalu burst. Jangan buang burst ke monster kecil — simpan untuk boss/kerumunan. Tiap role juga punya <strong>skill</strong>: DPS War Cry (kecepatan serang + damage naik 100% selama 5 detik), Defense Holy Freeze (beku 3 detik, lalu slow 70% selama 7 detik), Builder Golden Forge, Nuker Arcane Surge (bar casting penuh 100% terus selama 3,5 detik, spam burst berkali-kali). Tiap serangan hero/monster bisa <strong>CRIT 35%</strong> (damage +25-75%, angka emas) atau <strong>DULL 25%</strong> bila tidak crit (damage -10-20%, angka abu).',
    highlight: [[3, 10], [5, 11]], sprites: [['boss', 3, 5], ['mage', 3, 10], ['sorcerer', 5, 11]] },
  { title: '🤝 Fase build & kerja sama',
    body: 'Tiap wave dimulai <strong>fase building</strong> (wave 1–5: <strong>25 detik</strong>, wave 6–10: <strong>35 detik</strong>, wave 11–15: <strong>45 detik</strong>): lihat <strong>garis merah</strong> kolom serangan wave berikutnya, deploy/pindah/upgrade/jual hero, lalu tekan <strong>Siap</strong> kalau tim sudah beres. Begitu <strong>battle</strong> mulai, <strong>formasi terkunci</strong> — tidak bisa deploy/pindah/upgrade/jual, hanya <strong>skill</strong> yang tetap bisa dipakai. Jumlah line naik bertahap dari 1 sampai 5, jadi formasi harus ikut melebar. Role kosong diisi <strong>bot</strong>, jadi solo pun bisa. Komunikasi itu kunci: siapa menahan kolom mana, kapan Nuker burst. Selamat melindungi Guild!',
    highlight: [[3, 13]], sprites: [['warrior', 1, 6], ['paladin', 3, 8], ['mage', 5, 10], ['blacksmith', 1, 12], ['core', 3, 13]] },
];
let tdTut = { step: 0, practiceStage: 0, practiceItem: null, offered: false };
function tdTutorialSeen() {
  try { return !!localStorage.getItem(TD_TUTORIAL_KEY); } catch (e) { return tdTut.offered; }
}
function tdTutorialDone(state) {
  try { localStorage.setItem(TD_TUTORIAL_KEY, state); } catch (e) { /* private mode */ }
}
function tdTutZoneClass(y) {
  return y <= 5 ? 'zone-monster' : y <= 7 ? 'zone-white' : y <= 9 ? 'zone-front'
    : y <= 11 ? 'zone-mid' : 'zone-rear';
}
function tdTutBoardHtml(step) {
  const hl = new Set((step.highlight === 'zones' ? [] : step.highlight || []).map((c) => c[0] + ',' + c[1]));
  let html = '<div class="td-tut-grid">';
  for (let y = 0; y < 14; y++) for (let x = 0; x < 7; x++) {
    const zoneHl = step.highlight === 'zones' && x === 0;
    html += '<button type="button" class="td-cell ' + tdTutZoneClass(y)
      + (hl.has(x + ',' + y) ? ' td-tut-highlight' : '') + (zoneHl ? ' td-tut-zone-hl' : '')
      + '" data-tx="' + x + '" data-ty="' + y + '" aria-label="Petak contoh ' + x + ',' + y + '"></button>';
  }
  html += '</div><div class="td-zone-labels" aria-hidden="true">'
    + '<span style="top:0%">MONSTER ZONE</span><span style="top:42.85%">WHITE ZONE</span>'
    + '<span style="top:57.14%">FRONT ZONE</span><span style="top:71.42%">MID ZONE</span>'
    + '<span style="top:85.71%">REAR ZONE</span></div>';
  for (const [type, x, y] of step.sprites || []) {
    html += '<img class="td-tut-sprite" src="' + tdAsset(type) + '" alt="" style="left:' + tdCellPct(x, 7) + ';top:' + tdCellPct(y, 14) + '">';
  }
  if (step.practice && tdTut.practiceStage >= 2 && tdTut.practiceItem) {
    const range = tdTut.practiceItem === 'archer' ? 3.6 : 1.2;
    html += '<span class="td-range td-tut-range" style="left:' + tdCellPct(2.5, 7) + ';top:' + tdCellPct(6.5, 14)
      + ';width:' + (range * 2 / 7 * 100) + '%;aspect-ratio:1"></span>'
      + '<img class="td-tut-sprite' + (tdTut.practiceStage === 2 ? ' td-tut-ghost' : '') + '" src="' + tdAsset(tdTut.practiceItem)
      + '" alt="" style="left:' + tdCellPct(2, 7) + ';top:' + tdCellPct(6, 14) + '">';
    if (tdTut.practiceStage === 2) {
      html += '<span class="td-confirm td-tut-confirm" style="left:' + tdCellPct(3, 7) + ';top:' + tdCellPct(6, 14) + '">'
        + '<button type="button" id="td-tut-yes" aria-label="Deploy contoh">✓</button>'
        + '<button type="button" id="td-tut-no" aria-label="Batal contoh">✕</button></span>';
    }
  }
  if (step.practice && tdTut.practiceStage === 1) {
    html += '<div class="td-popup td-tut-popup" role="dialog" aria-label="Pilih unit contoh">'
      + '<button type="button" class="td-pop-x" id="td-tut-pop-x" aria-label="Tutup menu contoh">✕</button>'
      + '<div class="td-pop-title">White Zone</div><div class="td-pop-sub">⚔️ DPS · contoh</div>'
      + ['warrior'].map((id) => {
        const u = TD_TUT_UNITS.find((v) => v.id === id);
        return '<button type="button" class="td-pop-item" data-tut-item="' + id + '"><img src="' + tdAsset(id) + '" alt="">'
          + '<span class="td-pop-text"><strong>' + u.name + '</strong> <span class="td-price">' + u.price + '</span>'
          + '<span class="td-pop-desc">' + TD_DEPLOY_DESC[id] + '</span></span></button>';
      }).join('')
      + '<div class="td-pop-sub">Ketuk item · luar = batal</div></div>';
  }
  return html;
}
function tdRenderTutorial() {
  const step = TD_TUTORIAL_STEPS[tdTut.step];
  $('td-tut-title').textContent = step.title;
  $('td-tut-step').textContent = 'Langkah ' + (tdTut.step + 1) + '/' + TD_TUTORIAL_STEPS.length;
  $('td-tut-board').innerHTML = tdTutBoardHtml(step);
  let body = '<p>' + step.body + '</p>';
  if (step.practice) {
    body += '<p class="td-tut-practice" id="td-tut-practice-hint">'
      + (tdTut.practiceStage === 0 ? '👉 Ketuk petak kuning di White Zone.'
        : tdTut.practiceStage === 1 ? '👉 Popup terbuka — ketuk Warrior (atau ✕ / tap luar untuk batal).'
        : tdTut.practiceStage === 2 ? '👉 Itu bayangan + lingkaran jangkauannya. Ketuk ✓ untuk deploy, ✕ untuk batal.'
        : '✅ Berhasil! Unit contoh terdeploy. Di game asli ini hanya bisa di fase building — gold berkurang dan kuota fase building terpakai. Tekan Lanjut.')
      + '</p>';
  }
  $('td-tut-body').innerHTML = body;
  $('td-tut-prev').disabled = tdTut.step === 0;
  $('td-tut-next').textContent = tdTut.step === TD_TUTORIAL_STEPS.length - 1 ? 'Selesai ✓' : 'Lanjut →';
  // Practice interactions (sandbox only).
  $('td-tut-board').querySelectorAll('[data-tx]').forEach((c) => {
    c.onclick = () => {
      if (!step.practice) return;
      if (tdTut.practiceStage === 0 && c.dataset.tx === '2' && c.dataset.ty === '6') {
        tdTut.practiceStage = 1; tdRenderTutorial();
      } else if (tdTut.practiceStage === 1) { tdTut.practiceStage = 0; tdRenderTutorial(); }
    };
  });
  $('td-tut-board').querySelectorAll('[data-tut-item]').forEach((b) => {
    b.onclick = () => { tdTut.practiceItem = b.dataset.tutItem; tdTut.practiceStage = 2; tdRenderTutorial(); };
  });
  const px = $('td-tut-pop-x');
  if (px) px.onclick = () => { tdTut.practiceStage = 0; tdRenderTutorial(); };
  const yes = $('td-tut-yes'); const no = $('td-tut-no');
  if (yes) yes.onclick = () => { tdTut.practiceStage = 3; tdRenderTutorial(); };
  if (no) no.onclick = () => { tdTut.practiceStage = 0; tdTut.practiceItem = null; tdRenderTutorial(); };
}
function tdTutSummaryHtml() {
  const monRows = TD_TUT_MONSTERS.map((u) => '<tr><td><img src="' + tdAsset(u.id) + '" alt=""> <strong>' + u.name + '</strong><br>muncul wave ' + u.wave + '</td><td>' + u.desc + '<br><small>' + u.stats + ' (HP/ATK naik per wave)</small></td></tr>').join('');
  const rows = TD_TUT_UNITS.map((u) => '<tr><td><img src="' + tdAsset(u.id) + '" alt=""> <strong>' + u.name + '</strong><br>'
    + TD_ROLE_LABEL[u.role] + ' · ' + u.price + '</td><td>' + u.desc + '</td></tr>').join('');
  return '<h3>📖 Ringkasan Cara Main</h3>'
    + '<p><strong>Tujuan:</strong> lindungi Guild Hall di bawah dari monster yang turun dari atas, 15 wave, boss raksasa 3×3 block di wave 5 (hijau) dan 10 (ungu), 5×5 block merah beraura jahat di wave 15. Tank lebih banyak di wave 5, 10, dan 11–15. HP Guild habis = kalah.</p>'
    + '<p><strong>Kolom & garis merah:</strong> monster darat spawn di 5 kolom tengah, jalan lurus menyerang hero penghalang kolomnya; kolom kiri-kanan zona aman. Line serangan naik bertahap 1→5 (wave 1-2: 1, 3-5: 2, 6-9: 3, 10-12: 4, 13-15: 5). Garis merah sebelum wave = kolom yang akan diserang. Shadow Assassin (wave 8+) spawn di zona aman; monster terbang wave 11+ bisa spawn di kolom mana saja.</p>'
    + '<p><strong>Zona:</strong> Monster Zone (spawn, tidak bisa deploy) → White Zone (deploy khusus Warrior & Assassin sekali pakai; hero lain tidak bisa) → Front Zone (Defense & DPS) → Mid Zone (DPS, Defense, Nuker) → Rear Zone (Building/Builder saja). Item hanya bisa dideploy role pemiliknya ke zona available. <strong>Healer</strong> (Defense, 300G) heal rekan radius 1 kotak, Lv5 radius 2, Lv7 radius 3.</p>'
    + '<p><strong>Deploy (fase building saja):</strong> ketuk petak kosong → popup samping → ketuk item → bayangan + lingkaran jangkauan → ✓ deploy, ✕ batal. Popup ditutup tombol X atau tap di luar. <strong>Saat battle formasi terkunci:</strong> deploy/pindah/upgrade/jual tidak bisa, hanya skill yang bisa dipakai.</p>'
    + '<p><strong>Uang masing-masing:</strong> gold sendiri dari bounty besar + bonus wave yang naik terus — cepat naik level sampai aura Lv5/Lv7. HP monster makin tebal tiap wave (atk tetap), jadi rajin upgrade. Builder mempercepat semua player tapi uang tetap masing-masing.</p>'
    + '<p><strong>Batasan:</strong> cap maksimal <strong>5 item per role</strong> semua role; penuh = jual dulu (refund 70%). Kuota deploy per fase building DPS 2, Defense 2, Builder 1, Nuker 1.</p>'
    + '<p><strong>Level & pindah:</strong> upgrade hero sampai <strong>Lv7</strong> (HP/damage/range/casting naik; <strong>Lv5 beraura, Lv7 aura lebih besar</strong>). Pengecualian <strong>Warrior & Assassin</strong>: hero sekali pakai harga murah, <strong>tidak bisa naik level</strong>, deploy <strong>khusus di White Zone</strong> dan bisa <strong>numpuk (overlay)</strong> dengan hero lain, menerjang melewati hero di depannya sampai <strong>Monster Zone</strong>, tapi <strong>cuma bertahan 1 wave — hilang setelah wave selesai, dan bisa diserang serta kena damage monster</strong>. <strong>Maksimal 1 Warrior dan 1 Assassin per pemain di field.</strong> Hero lain tidak pernah pindah posisi sendiri. Hero bisa dipindah gratis di fase building: ketuk hero → Pindah → ketuk petak hijau. Deploy/pindah/upgrade/jual terkunci saat battle.</p>'
    + '<p><strong>Formasi:</strong> monster lurus di kolomnya menyerang penghalang — taruh tank di kolom garis merah, unit HP tipis di kolom sebelah/zona aman. Mage/Sorcerer casting 0-100% lalu burst; simpan untuk boss/kerumunan.</p>'
    + '<p><strong>Fase:</strong> building wave 1–5 = 25 detik, 6–10 = 35 detik, 11–15 = 45 detik (deploy/pindah/upgrade/jual + baca garis merah) + tombol Siap, lalu battle berjalan dengan formasi terkunci — hanya skill yang bisa dipakai. Setiap perubahan fase muncul pesan besar untuk semua player. Role kosong diisi bot.</p>'
    + '<table class="td-tut-table"><tbody>' + rows + '</tbody></table>'
    + '<h3>👹 Monster baru</h3><table class="td-tut-table"><tbody>' + monRows + '</tbody></table>'
    + '<div class="td-tut-nav"><button id="td-tut-summary-back" class="btn secondary" type="button">← Kembali</button>'
    + '<button id="td-tut-summary-start" class="btn primary" type="button">Mulai Tutorial</button></div>';
}
function tdOpenTutorial(mode) {
  const ov = $('td-tutorial'); if (!ov) return;
  ov.classList.remove('hidden');
  $('td-tut-offer').classList.toggle('hidden', mode !== 'offer');
  $('td-tut-main').classList.toggle('hidden', mode === 'offer' || mode === 'summary');
  $('td-tut-summary').classList.toggle('hidden', mode !== 'summary');
  if (mode === 'summary') {
    $('td-tut-title').textContent = '📖 Cara Main Protect The Guild';
    $('td-tut-step').textContent = '';
    $('td-tut-summary').innerHTML = tdTutSummaryHtml();
    $('td-tut-summary-back').onclick = () => tdOpenTutorial('steps');
    $('td-tut-summary-start').onclick = () => { tdTut.step = 0; tdTut.practiceStage = 0; tdOpenTutorial('steps'); };
  } else if (mode === 'steps') tdRenderTutorial();
  else { $('td-tut-title').textContent = '📖 Cara Main Protect The Guild'; $('td-tut-step').textContent = ''; }
}
function tdCloseTutorial(state) {
  if (state) tdTutorialDone(state);
  $('td-tutorial').classList.add('hidden');
}
function tdMaybeOfferTutorial() {
  if (tdTut.offered || tdTutorialSeen()) return;
  tdTut.offered = true;
  tdOpenTutorial('offer');
}
document.addEventListener('DOMContentLoaded', () => {
  const open = (mode) => () => { tdTut.step = 0; tdTut.practiceStage = 0; tdTut.practiceItem = null; tdOpenTutorial(mode); };
  const cm = $('btn-td-cara-main'); if (cm) cm.onclick = open('steps');
  const cml = $('btn-td-cara-main-lobby'); if (cml) cml.onclick = open('steps');
  const help = $('btn-td-help'); if (help) help.onclick = open('summary');
  const close = $('td-tut-close'); if (close) close.onclick = () => tdCloseTutorial(null);
  const skip = $('td-tut-skip'); if (skip) skip.onclick = () => tdCloseTutorial('skipped');
  const offerSkip = $('td-tut-offer-skip'); if (offerSkip) offerSkip.onclick = () => tdCloseTutorial('skipped');
  const offerStart = $('td-tut-offer-start');
  if (offerStart) offerStart.onclick = () => { tdTut.step = 0; tdOpenTutorial('steps'); };
  const prev = $('td-tut-prev');
  if (prev) prev.onclick = () => { if (tdTut.step > 0) { tdTut.step--; tdRenderTutorial(); } };
  const next = $('td-tut-next');
  if (next) next.onclick = () => {
    if (tdTut.step < TD_TUTORIAL_STEPS.length - 1) { tdTut.step++; tdRenderTutorial(); }
    else tdCloseTutorial('done');
  };
  const sum = $('td-tut-summary-btn'); if (sum) sum.onclick = () => tdOpenTutorial('summary');
  const ov = $('td-tutorial');
  if (ov) ov.addEventListener('click', (ev) => { if (ev.target === ov) tdCloseTutorial(null); });
});
