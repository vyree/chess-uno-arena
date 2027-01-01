'use strict';
// Back guard core (Sensei 2026-11-19): pure navigation-stack + back-button
// decision logic for MABAR.io. NO DOM, NO history, NO network access —
// this file is required by the Node test suite (test/back_guard.test.js)
// and loaded as a plain <script> before app.js in the browser. The DOM
// wiring (popstate listener, showScreen hook, gate start/reset) lives in
// app.js next to showScreen and only calls into this module.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BackGuardCore = factory();
}(typeof window !== 'undefined' ? window : globalThis, function () {
  const HOME_SCREEN = 'screen-landing';
  const GATE_SCREEN = 'screen-login-gate';
  const GAME_SCREENS = ['screen-chess', 'screen-uno', 'screen-truth', 'screen-ludo', 'screen-rocket'];
  const LOBBY_SCREEN = 'screen-lobby';

  // The stack mirrors the screens the player walked through. Navigating
  // to a screen already in the stack truncates everything above it
  // (going back); a new screen is pushed; re-showing the top screen
  // (a re-render) is a no-op. Returns a NEW array; the input is untouched.
  function stackOnScreen(stack, id) {
    const next = stack.slice();
    if (next[next.length - 1] === id) return next;
    const idx = next.indexOf(id);
    if (idx !== -1) next.length = idx + 1;
    else next.push(id);
    return next;
  }

  // What one browser-back press (or swipe-back) means on `screen`.
  // Actions:
  //   'close-overlay'    — a modal/picker is on top; close it first
  //                        (overlay: 'picker' | 'modal').
  //   'confirm-exit-game'— playing a live game — ask before the seat
  //                        goes to a bot.
  //   'exit-spectating'  — watching only (Ngintip or ex-player) — no
  //                        seat at stake, leave quietly.
  //   'confirm-results'  — game over, results already in — go to the
  //                        lobby via the existing confirmResults flow.
  //   'leave-lobby'      — leave the room; the server's left_room reply
  //                        navigates to the game menu.
  //   'navigate'         — plain in-app back to `screen`.
  //   'confirm-exit-app' — home / root — leaving the app itself.
  function decideBack(input) {
    const screen = input.screen;
    const stack = input.stack || [];
    if (input.pickerOpen) return { action: 'close-overlay', overlay: 'picker' };
    if (input.modalOpen) return { action: 'close-overlay', overlay: 'modal' };
    if (GAME_SCREENS.indexOf(screen) !== -1) {
      // Ngintip watchers go back to the watch list, never into the
      // watched room's lobby — even after the results are in.
      if (input.ngintip) return { action: 'exit-spectating' };
      // A finished game has no live seat: the results are already in,
      // so back follows the existing results -> lobby flow instead of
      // asking about a bot-held seat that no longer exists.
      if (input.resultsOpen) return { action: 'confirm-results' };
      if (input.spectating) return { action: 'exit-spectating' };
      return { action: 'confirm-exit-game' };
    }
    if (screen === LOBBY_SCREEN) return { action: 'leave-lobby' };
    const prev = stack.length >= 2 ? stack[stack.length - 2] : null;
    if (prev) return { action: 'navigate', screen: prev };
    return { action: 'confirm-exit-app' };
  }

  return {
    HOME_SCREEN: HOME_SCREEN,
    GATE_SCREEN: GATE_SCREEN,
    GAME_SCREENS: GAME_SCREENS,
    LOBBY_SCREEN: LOBBY_SCREEN,
    stackOnScreen: stackOnScreen,
    decideBack: decideBack,
  };
}));
