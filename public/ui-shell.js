// ui-shell.js — Minimalista UI shell (Sensei, 2026-11-04).
// UI-ONLY: chat FAB + panel toggle + unread badge + Escape to close.
// 2026-11-06 (Sensei): unread badge shows a count; a preview bubble
// shows the latest message briefly (sender + short excerpt, not full).
// Tidak menyentuh logika game, state S, atau protokol WS apa pun.
(function () {
  'use strict';
  var PAIRS = [
    ['fab-chat', 'chat-panel', 'chat-close', 'chat-box', 'fab-badge'],
    ['fab-chat-chess', 'chat-panel-chess', 'chat-close-chess', 'chat-box-chess', 'fab-badge-chess'],
    ['fab-chat-uno', 'chat-panel-uno', 'chat-close-uno', 'chat-box-uno', 'fab-badge-uno'],
    ['fab-chat-truth', 'chat-panel-truth', 'chat-close-truth', 'chat-box-truth', 'fab-badge-truth'],
    ['fab-chat-ludo', 'chat-panel-ludo', 'chat-close-ludo', 'chat-box-ludo', 'fab-badge-ludo'],
    ['fab-chat-rocket', 'chat-panel-rocket', 'chat-close-rocket', 'chat-box-rocket', 'fab-badge-rocket']
  ];
  var PREVIEW_MS = 5000; // bubble preview tampil 5 detik
  var PREVIEW_MAX = 70; // karakter isi pesan di preview (tidak full)
  var previewEl = null;
  var previewTimer = null;
  var scrimEl = null;
  var IDLE_MS = 5000; // chat idle 5 detik -> panel lebih transparan

  function forEachPanel(fn) {
    for (var i = 0; i < PAIRS.length; i++) {
      var panel = document.getElementById(PAIRS[i][1]);
      if (panel) fn(panel);
    }
  }

  function ensurePreview() {
    if (previewEl) return previewEl;
    previewEl = document.createElement('div');
    previewEl.id = 'chat-preview';
    previewEl.className = 'chat-preview hidden';
    document.body.appendChild(previewEl);
    return previewEl;
  }

  function hidePreview() {
    if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
    if (previewEl) previewEl.classList.add('hidden');
  }

  // Tap outside to close (Sensei 2026-11-09): an invisible scrim
  // covers the screen ONLY while a chat panel is open. Tapping it
  // closes the chat, and the tap is swallowed there, so no game
  // action underneath is triggered (standard click-outside-to-dismiss).
  // The scrim sits below the panel (z 70) so taps on the panel itself
  // are unaffected; it is hidden whenever no panel is open, so the
  // game stays fully interactive while the chat is closed.
  function ensureScrim() {
    if (scrimEl) return scrimEl;
    scrimEl = document.createElement('div');
    scrimEl.id = 'chat-scrim';
    scrimEl.className = 'chat-scrim hidden';
    scrimEl.addEventListener('click', function () {
      forEachPanel(function (p) { p.classList.add('hidden'); });
      hidePreview();
      syncScrim();
    });
    document.body.appendChild(scrimEl);
    return scrimEl;
  }

  function anyPanelOpen() {
    for (var i = 0; i < PAIRS.length; i++) {
      var panel = document.getElementById(PAIRS[i][1]);
      if (panel && !panel.classList.contains('hidden')) return true;
    }
    return false;
  }

  function syncScrim() {
    ensureScrim().classList.toggle('hidden', !anyPanelOpen());
  }

  // Dynamic transparent (Sensei 2026-11-09): any interaction with a
  // panel makes it opaque again (readable) + restarts the idle timer;
  // after IDLE_MS without interaction the panel fades to its idle,
  // more see-through state (theme.css .chat-idle). Reopening always
  // starts opaque via pokePanel in the FAB handler.
  function pokePanel(panel) {
    panel.classList.remove('chat-idle');
    if (panel._chatIdleTimer) clearTimeout(panel._chatIdleTimer);
    panel._chatIdleTimer = setTimeout(function () {
      panel.classList.add('chat-idle');
      panel._chatIdleTimer = null;
    }, IDLE_MS);
  }

  function showPreview(text, fab) {
    var el = ensurePreview();
    el.textContent = text;
    el.classList.remove('hidden');
    el.onclick = function () {
      hidePreview();
      if (fab) fab.click();
    };
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(hidePreview, PREVIEW_MS);
  }

  function shorten(text) {
    var t = (text || '').replace(/\s+/g, ' ').trim();
    return t.length > PREVIEW_MAX ? t.slice(0, PREVIEW_MAX) + '…' : t;
  }

  document.addEventListener('DOMContentLoaded', function () {
    ensureScrim();
    PAIRS.forEach(function (ids) {
      var fab = document.getElementById(ids[0]);
      var panel = document.getElementById(ids[1]);
      var closeBtn = document.getElementById(ids[2]);
      var box = document.getElementById(ids[3]);
      var badge = document.getElementById(ids[4]);
      if (!fab || !panel) return;
      var unread = 0;

      function clearUnread() {
        unread = 0;
        if (badge) { badge.textContent = ''; badge.classList.add('hidden'); }
        hidePreview();
      }

      fab.addEventListener('click', function () {
        var willOpen = panel.classList.contains('hidden');
        // Satu panel saja yang terbuka dalam satu waktu.
        forEachPanel(function (p) { p.classList.add('hidden'); });
        if (willOpen) {
          panel.classList.remove('hidden');
          clearUnread();
          pokePanel(panel);
          // REVISI (Sensei 2026-11-05): jangan auto-focus di mobile —
          // keyboard hanya muncul saat user tap input-nya langsung.
          // Desktop (pointer fine) tetap auto-focus biar langsung bisa ketik.
          var isFinePointer = window.matchMedia
            && window.matchMedia('(pointer: fine)').matches;
          if (isFinePointer) {
            var input = panel.querySelector('input');
            if (input) input.focus({ preventScroll: true });
          }
        }
        syncScrim();
      });

      if (closeBtn) {
        closeBtn.addEventListener('click', function () {
          panel.classList.add('hidden');
          syncScrim();
        });
      }

      // Dynamic transparent: hover, tap, fokus input, ketik, atau
      // scroll pesan membuat panel opak + me-reset timer idle.
      ['pointerenter', 'pointerdown', 'focusin', 'input'].forEach(function (ev) {
        panel.addEventListener(ev, function () { pokePanel(panel); });
      });
      if (box) box.addEventListener('scroll', function () { pokePanel(panel); }, { passive: true });

      // Badge unread + preview bubble: pesan baru masuk saat panel
      // tertutup & screen terlihat. Pesan sendiri + sistem dilewati
      // (addChat menandainya dataset.own / dataset.sys).
      if (box && badge && window.MutationObserver) {
        new MutationObserver(function (mutations) {
          // The chat box lives inside the (display:none) panel while it
          // is closed, so its offsetParent is always null then — the old
          // check made the badge + preview never fire. Check the SECTION
          // instead: the active screen is the one without .hidden.
          var section = box.closest('.screen');
          var screenVisible = !!section && !section.classList.contains('hidden');
          if (!screenVisible || !panel.classList.contains('hidden')) return;
          var last = null;
          mutations.forEach(function (mut) {
            mut.addedNodes.forEach(function (node) {
              if (node.nodeType !== 1) return;
              if (node.dataset && (node.dataset.own || node.dataset.sys)) return;
              last = node;
            });
          });
          if (!last) return;
          unread++;
          badge.textContent = unread > 99 ? '99+' : String(unread);
          badge.classList.remove('hidden');
          showPreview(shorten(last.textContent), fab);
        }).observe(box, { childList: true });
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        forEachPanel(function (p) { p.classList.add('hidden'); });
        hidePreview();
        syncScrim();
      }
    });
  });
})();
