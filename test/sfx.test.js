// SFX assets (Sensei 2027-01-01): free CC0 sounds per game event.
// Guards: every mapped file exists, is credited, total stays light,
// and each game actually hooks its events to sounds.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const credits = fs.readFileSync(path.join(root, 'docs/SFX_CREDITS.md'), 'utf8');

function sfxMap() {
  const m = app.match(/const SFX_FILES = \{([\s\S]*?)\n\};/);
  assert.ok(m, 'SFX_FILES map exists in app.js');
  const entries = {};
  for (const e of m[1].matchAll(/'?([\w-]+)'?:\s*'([\w-]+)'/g)) entries[e[1]] = e[2];
  return entries;
}

test('every mapped sfx file exists, is credited CC0, total < 3MB', () => {
  const map = sfxMap();
  const names = Object.keys(map);
  assert.ok(names.length >= 40, `expected >=40 events mapped, got ${names.length}`);
  let total = 0;
  for (const file of new Set(Object.values(map))) {
    const p = path.join(root, 'public/assets/sfx', file + '.mp3');
    assert.ok(fs.existsSync(p), `missing public/assets/sfx/${file}.mp3`);
    total += fs.statSync(p).size;
    assert.ok(credits.includes(file + '.mp3'), `${file}.mp3 not in docs/SFX_CREDITS.md`);
  }
  assert.ok(total < 3 * 1024 * 1024, `sfx total ${total} bytes too heavy`);
  assert.match(credits, /CC0/);
});

test('audio engine: mute switch, throttle, hidden tab, lazy load', () => {
  assert.match(app, /function sfx\(name, key\)/); // throttle per hero (Sensei 18:22)
  assert.match(app, /if \(!soundOn \|\| document\.hidden\) return;/);
  assert.match(app, /SFX_THROTTLE/);
  assert.match(app, /assets\/sfx\//);
});

test('each game hooks its events to related sounds', () => {
  const need = [
    // UNO
    "sfx('uno-play')", "sfx('uno-draw')", "sfx('uno-penalty')", "sfx('uno-skip')",
    "sfx('uno-reverse')", "sfx('uno-wild')", "sfx('uno-call')",
    // Ludo
    "sfx('dice-shake')", "'ludo-step'", "sfx('ludo-capture')", "'ludo-home'",
    // Chess
    "sfx('chess-move')", "sfx('chess-capture')", "sfx('chess-check')", "sfx('chess-promote')",
    // Rocket
    "sfx('rocket-launch')", "sfx('rocket-blackhole')", "sfx('rocket-bump')", "sfx('rocket-extra')",
    // Protect The Guild
    "sfx('td-arrow', ev.bid)", "sfx('td-fire', ev.bid)", "sfx('td-explosion', ev.bid)", "sfx('td-sword', ev.bid)",
    "sfx('td-heal', ev.bid)", "sfx('td-deploy')", "sfx('td-boss')", "sfx('td-crit')",
    "sfx('td-warcry')", "sfx('td-freeze')", "sfx('td-surge')", "sfx('td-forge')",
    // shared endings
    "'win'", "'lose'",
  ];
  for (const n of need) assert.ok(app.includes(n), `missing hook ${n}`);
});

test('Protect Guild audisi v2+v3 pilihan Sensei terpasang persis, heal belum pilih tetap existing', () => {
  const map = sfxMap();
  const chosen = {
    'td-arrow': 'td-archer-b', 'td-fire': 'td-mage-fire-b', 'td-sword': 'td-slash-c',
    'td-kill': 'td-monster-die-a', 'td-explosion': 'td-sorcerer-boom-a',
    'td-shield': 'td-paladin-block-a', 'td-debuff': 'td-enchanter-slow-a',
    'td-deploy': 'td-deploy-c', 'td-upgrade': 'td-upgrade-c', 'td-boss': 'td-boss-come-a',
    'td-bossdie': 'td-boss-die-a', 'td-crit': 'td-crit-b', 'td-dull': 'td-dull-a',
    'td-leak': 'td-guild-hurt-b', 'td-wave': 'td-wave-start-b',
  };
  for (const [k, v] of Object.entries(chosen)) assert.strictEqual(map[k], v, `${k} harus ${v}`);
  // pilihan audisi v3 Sensei (2027-01-01 18:06 WIB)
  assert.strictEqual(map['td-warcry'], 'td-warcry-c');
  assert.strictEqual(map['td-freeze'], 'td-freeze-c');
  assert.strictEqual(map['td-surge'], 'td-surge-a');
  assert.strictEqual(map['td-forge'], 'td-forge-b');
  assert.strictEqual(map.win, 'win-c');
  assert.strictEqual(map.lose, 'lose-b');
  // heal masih belum dipilih Sensei: existing tidak diganti
  assert.strictEqual(map['td-heal'], 'heal');
});

test('BGM + VO Arona Protect Guild terpasang (Sensei 2027-01-01 18:30)', () => {
  const bgm = path.join(root, 'public/assets/bgm/guild-town-loop.mp3');
  assert.ok(fs.existsSync(bgm), 'missing BGM file');
  assert.ok(fs.statSync(bgm).size < 1.5 * 1024 * 1024, 'BGM P0 64kbps <1.5MB');
  assert.match(app, /tdBgm\.preload = 'none'/, 'BGM lazy preload none');
  assert.match(app, /tdBgmArmed/, 'BGM armed setelah tap');
  assert.match(app, /TD_BGM_VOLUME = 0\.35/);
  assert.match(app, /tdBgm\.loop = true/);
  assert.match(app, /visibilitychange/);
  for (const f of ['01-heal','02-war-cry','03-holy-freeze','04-arcane-surge','05-golden-forge','06-menang','07-kalah','08-boss-datang','09-critical']) {
    assert.ok(fs.existsSync(path.join(root, 'public/assets/vo', f + '.mp3')), `missing VO ${f}`);
    assert.ok(app.includes(`'${f}'`), `VO ${f} not mapped`);
  }
  for (const hook of ["tdVo('heal')","tdVo('warcry')","tdVo('freeze')","tdVo('surge')","tdVo('forge')","tdVo('boss')","tdVo('crit')","tdVo(st.won ? 'win' : 'lose')"])
    assert.ok(app.includes(hook), `missing VO hook ${hook}`);
  assert.match(app, /crit: 8000/);
});
