'use strict';
/**
 * Lobby player grid tests (Sensei, 2026-11-07; transparent slots 2026-11-08):
 * - The player list is a grid of square TRANSPARENT slots, 4 per row
 *   (max 8 players = 2 rows), so many players fit without a long
 *   vertical list. No card any more: only avatar + frame, the name
 *   below, and the leader star are visible.
 * - Leader = a star on the avatar's top-right corner (no "Leader"
 *   text badge). Ready = a green ring around the avatar + a small
 *   green check dot on the avatar's top-left corner. Self = "(kamu)"
 *   after the name (the old ink outline died with the card).
 *   Kick = a small x on the avatar's top-right corner (leader only,
 *   never on your own slot or a bot).
 * - All lobby avatars are the same size per viewport (40px phones,
 *   84px desktop, 32px tiny phones) — including the animal-emoji
 *   avatars, whose font must scale with the circle.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('lobby players are a 4-column grid', () => {
  const m = css.match(/#lobby-players \{([^}]*)\}/);
  assert.ok(m, 'missing #lobby-players rule');
  assert.match(m[1], /display:\s*grid/);
  assert.match(m[1], /grid-template-columns:\s*repeat\(4,\s*1fr\)/);
});

test('lobby slots are square and transparent (no card)', () => {
  const m = css.match(/#lobby-players li \{([^}]*)\}/);
  assert.ok(m, 'missing #lobby-players li rule');
  assert.match(m[1], /aspect-ratio:\s*1/);
  assert.match(m[1], /background:\s*transparent/);
  assert.doesNotMatch(m[1], /border-radius/);
  assert.doesNotMatch(m[1], /position:\s*relative/);
  assert.doesNotMatch(m[1], /overflow/);
  assert.doesNotMatch(m[1], /#f3eefc/);
  // Dark mode keeps the slot transparent too (no painted card).
  const dark = theme.match(/body\.dark #lobby-players li \{([^}]*)\}/);
  assert.ok(dark, 'missing dark lobby slot rule');
  assert.match(dark[1], /background:\s*transparent/);
});

test('leader crown, ready dot and kick live on the avatar corners', () => {
  const star = css.match(/\.lobby-star \{([^}]*)\}/);
  assert.ok(star, 'missing .lobby-star rule');
  assert.match(star[1], /position:\s*absolute/);
  assert.match(star[1], /top:\s*-5px/);
  assert.match(star[1], /right:\s*-5px/);
  const dot = css.match(/\.lobby-ready-dot \{([^}]*)\}/);
  assert.ok(dot, 'missing .lobby-ready-dot rule');
  assert.match(dot[1], /position:\s*absolute/);
  assert.match(dot[1], /top:\s*-5px/);
  assert.match(dot[1], /left:\s*-5px/);
  assert.match(dot[1], /background:\s*#22c55e/);
  const kick = css.match(/\.lobby-kick \{([^}]*)\}/);
  assert.ok(kick, 'missing .lobby-kick rule');
  assert.match(kick[1], /position:\s*absolute/);
  assert.match(kick[1], /top:\s*-5px/);
  assert.match(kick[1], /right:\s*-5px/);
  const ready = css.match(/#lobby-players li\.is-ready \.avatar-wrap \{([^}]*)\}/);
  assert.ok(ready, 'missing ready ring rule');
  assert.match(ready[1], /box-shadow:\s*0 0 0 3px #22c55e/);
  // Self has no outline any more — the card it outlined is gone;
  // "(kamu)" after the name is the only self marker.
  assert.doesNotMatch(css, /#lobby-players li\.is-me/);
  assert.doesNotMatch(theme, /#lobby-players li\.is-me/);
});

test('lobby render uses transparent slots, no text badges', () => {
  // No "Leader" text badge and no "Siap" chip in the lobby any more.
  assert.doesNotMatch(appJs, /leader-badge/);
  assert.doesNotMatch(appJs, /ready-chip/);
  assert.doesNotMatch(appJs, /lobby-player-right/);
  // The slot is large (desktop) with the self marker as a name suffix.
  assert.match(appJs, /playerSlotHTML\(p, \{\s*size: 'lg',/);
  assert.match(appJs, /nameSuffix: p\.id === m\.you \? ' <span class="lobby-me">\(kamu\)<\/span>' : ''/);
  // Crown for the leader (inline SVG, no emoji), check dot for ready,
  // x-kick for the leader — all anchored to the avatar circle, not
  // to the bare cell.
  assert.match(appJs, /const badgeAnchor = li\.querySelector\('\.avatar-wrap'\) \|\| li;/);
  assert.match(appJs, /star\.className = 'lobby-star'/);
  assert.match(appJs, /star\.innerHTML = LOBBY_CROWN_SVG/);
  assert.match(appJs, /const LOBBY_CROWN_SVG = '<svg viewBox="0 0 24 24"/);
  assert.match(appJs, /badgeAnchor\.appendChild\(star\)/);
  assert.match(appJs, /check\.className = 'lobby-ready-dot'/);
  assert.match(appJs, /badgeAnchor\.appendChild\(check\)/);
  assert.match(appJs, /kick\.className = 'lobby-kick'; kick\.textContent = '×'/);
  assert.match(appJs, /badgeAnchor\.appendChild\(kick\)/);
  // Kick keeps its conditions: leader only, never self, never a bot.
  // Turnamen (Sensei 2026-11-21): in a tournament the leader_kick is
  // disabled and only the referee kicks, and only players (not
  // spectators, not bots) — the conditions live in `canKick` now.
  assert.match(appJs, /const canKick = !p\.isBot && p\.id !== m\.you/);
  assert.match(appJs, /\(\(isLeader && !m\.isTournament\) \|\| \(S\.referee && !p\.spectating\)\)/);
  assert.match(appJs, /if \(canKick\) \{/);
});

test('lobby avatars scale: small on phones, big on desktop', () => {
  const m = css.match(/#lobby-players \.avatar-wrap \{([^}]*)\}/);
  assert.ok(m, 'missing lobby avatar size');
  assert.match(m[1], /width:\s*40px/);
  const desk = theme.indexOf('@media (min-width: 1024px)');
  assert.ok(desk >= 0, 'missing desktop media query');
  const deskRule = theme.indexOf('#lobby-players .avatar-wrap { width: 84px;', desk);
  assert.ok(deskRule > desk, 'missing desktop lobby avatar size');
  // Emoji avatars scale with the circle too (55% of the diameter) —
  // without this the emoji sat at the slot-lg 40px on desktop and
  // looked small inside the 84px circle.
  const emoji = css.match(/#lobby-players \.avatar-emoji \{([^}]*)\}/);
  assert.ok(emoji, 'missing lobby emoji size');
  assert.match(emoji[1], /font-size:\s*22px/);
  const deskEmoji = theme.indexOf('#lobby-players .avatar-emoji { font-size: 46px;', desk);
  assert.ok(deskEmoji > desk, 'missing desktop lobby emoji size');
});

// v44 (2026-11-07): the Fase 6 title badge leaked into the lobby
// seat card, which is a fixed square designed for avatar + name only.
// On phones the stacked avatar + title + name was taller than the
// square, so the name line was clipped at the card's bottom edge
// (only the tops of the letters showed) and the name was unreadable.
// The lobby slot must skip the title; the title still shows in Me /
// profile / results, where the rows grow with the content.
test('lobby seat card shows avatar + name only (no title badge)', () => {
  // The lobby render passes noTitle to the slot.
  assert.match(appJs, /playerSlotHTML\(p, \{\s*size: 'lg',\s*noTitle: true,/);
  // playerSlotHTML honours it: the title pill is built only when
  // noTitle is absent — the badge is not removed from the slot.
  const slot = appJs.slice(appJs.indexOf('function playerSlotHTML'), appJs.indexOf('function playerSlotHTML') + 3200);
  assert.match(slot, /\(title && !opts\.noTitle\)/);
  assert.match(slot, /<span class="player-title">/);
});

test('lobby name line has a fixed height so it fits the square', () => {
  // A font-dependent `normal` line-height could push the name past
  // the square's bottom edge on small phones, where the stacked
  // content barely fits (56px of ~57.5px at 320px wide).
  const m = css.match(/#lobby-players \.player-name \{([^}]*)\}/);
  assert.ok(m, 'missing #lobby-players .player-name rule');
  assert.match(m[1], /line-height:\s*1\.3/);
  // The square itself is untouched, but it no longer clips: with no
  // card there is nothing to clip to, and overflow: hidden would
  // cut the aura glow / the scaled frame at the cell edge on narrow
  // phones (2026-11-08).
  const li = css.match(/#lobby-players li \{([^}]*)\}/);
  assert.ok(li, 'missing #lobby-players li rule');
  assert.match(li[1], /aspect-ratio:\s*1/);
  assert.doesNotMatch(li[1], /overflow/);
});
