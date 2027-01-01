'use strict';
/**
 * tower.js — Tower Defense co-op engine (Sensei, 2026-12-28).
 * Server-authoritative, pure simulation: no I/O, no timers.
 * Grid 7x14 portrait. Zones by row (Sensei 2026-12-29 23:29:
 *   rear 2, mid 2, front 2, white 2, selebihnya monster):
 *   0-5 monster, 6-7 WHITE zone (area deploy KHUSUS Warrior+Assassin
 *   sekali pakai — Sensei 2026-12-29 18:58; hero lain tidak bisa),
 *   8-9 FRONT zone (Defense & DPS), 10-11 MID zone (DPS,
 *   Defense, Nuker), 12-13 REAR zone (Building/Builder saja).
 * Deploy rule (Sensei): an item may only be deployed by its own role,
 * and only into a zone available to that role.
 * Monsters walk STRAIGHT down their spawn column (no maze, no
 * turning): ground monsters spawn only in the 5 middle columns
 * (1-5), columns 0 and 6 are safe zones; flying monsters may spawn
 * in any column 0-6; the Shadow Assassin spawns in a safe column.
 * A monster attacks only the hero blocking its own column.
 */
const COLS = 7;
const ROWS = 14;
const ROLES = ['dps', 'defense', 'builder', 'nuker'];
const ZONES = [
  { id: 'monster', rows: [0, 5], roles: [] },
  { id: 'white', rows: [6, 7], roles: [] }, // White Zone: deploy khusus Warrior+Assassin (Sensei 18:58)
  { id: 'front', rows: [8, 9], roles: ['defense', 'dps'] },
  { id: 'mid', rows: [10, 11], roles: ['dps', 'defense', 'nuker'] },
  { id: 'rear', rows: [12, 13], roles: ['builder'] },
];
function zoneOfRow(row) { return ZONES.find((z) => row >= z.rows[0] && row <= z.rows[1]) || null; }

// Unit catalog (Sensei 2026-12-28 21:26: ganti total dari turret
// ke unit hero). Stats = Arona proposal awaiting Sensei ACC.
// Warrior/Paladin stay in place and hold the line (a monster only
// attacks the unit blocking the next cell on its own route; it
// never turns aside to chase a hero beside the route).
// Archer/Enchanter/Mage/Sorcerer are
// fragile back-liners. Mage casts 0-100% then single-target burst
// (boss priority); Sorcerer casts slower, big AoE burst.
// Economy (Sensei 2026-12-29): bounty x2.4, wave bonus 45+12/wave,
// Forge/Lab income x3, Golden Forge 300/100 — gold lebih banyak
// supaya hero lebih cepat naik level (Lv5 aura ~wave 8-10).
// Blacksmith Forge buffs every unit's damage + gold to all roles;
// Alchemist Lab heals all units + gold to all (Builder accelerates
// everyone, gold stays per-role).
const BUILDINGS = {
  // Warrior (Sensei 2026-12-29 18:12 + 18:34): menerjang maju di
  // kolomnya (lambat) sampai Monster Zone melewati White Zone dan
  // hero rekan, bisa overlay/numpuk petak terisi, TIDAK bisa naik
  // level — hero sekali pakai, harga murah 50 penahan depan.
  // Maks 1 Warrior per pemain di field (Sensei 2026-12-29 19:54).
  warrior:    { role: 'dps',     name: 'Warrior',    cost: 50,  hp: 450,  range: 1.2, dmg: 110,  rate: 1.1,  splash: 0,   air: false, melee: true, chargeSpeed: 0.22, chargeMinY: 0, overlay: true, noLevel: true, deployZone: 'white', maxField: 1, oneWave: true },
  archer:     { role: 'dps',     name: 'Archer',     cost: 160, hp: 340,  range: 3.6, dmg: 60,  rate: 0.75, splash: 0,   air: true },
  paladin:    { role: 'defense', name: 'Paladin',    cost: 180, hp: 2400, range: 1.2, dmg: 18,   rate: 0.7,  splash: 0,   air: false, melee: true, taunt: 1.7 },
  enchanter:  { role: 'defense', name: 'Enchanter',  cost: 150, hp: 230,  range: 2.5, dmg: 14,   rate: 0.85, splash: 0,   air: true, slow: 0.45, weaken: true },
  // Healer (Sensei 2026-12-29 18:08): hero ke-3 Defense, harga
  // paling mahal di Defense. Heal rekan di sekitarnya radius
  // 1 kotak, Lv5 radius 2, Lv7 radius 3; tidak heal diri sendiri.
  healer_hero:{ role: 'defense', name: 'Healer',     cost: 260, hp: 540,  range: 2.2, dmg: 6,   rate: 0.6,  splash: 0,   air: true, healAura: 36 },
  blacksmith: { role: 'builder', name: 'Blacksmith', cost: 200, hp: 850,  range: 0,   dmg: 0,   rate: 0,    splash: 0,   air: false, income: 0.08, forge: 0.06 },
  alchemist:  { role: 'builder', name: 'Alchemist',  cost: 180, hp: 680,  range: 0,   dmg: 0,   rate: 0,    splash: 0,   air: false, income: 0.06, healUnits: 3.5 },
  mage:       { role: 'nuker',   name: 'Mage',       cost: 300, hp: 210,  range: 4.2, dmg: 450, rate: 0,    splash: 0,   air: true, castMs: 7000, bossFirst: true },
  sorcerer:   { role: 'nuker',   name: 'Sorcerer',   cost: 340, hp: 230,  range: 3.9, dmg: 400, rate: 0,    splash: 1.7, air: true, castMs: 10500 },
  // Assassin (Sensei 2026-12-29 18:12 + 18:34): hero ke-3 Nuker,
  // harga murah, menerjang CEPAT sampai Monster Zone melewati
  // White Zone dan hero rekan, bisa overlay/numpuk, HP tipis,
  // serangan besar, TIDAK bisa naik level — hero sekali pakai.
  // Maks 1 Assassin per pemain di field (Sensei 2026-12-29 19:54).
  assassin_hero:{ role: 'nuker', name: 'Assassin',   cost: 90,  hp: 400,  range: 1.2, dmg: 340,  rate: 1.1,  splash: 0,   air: false, melee: true, chargeSpeed: 0.55, chargeMinY: 0, overlay: true, noLevel: true, deployZone: 'white', maxField: 1, oneWave: true },
};
// Deploy limits (Sensei 2026-12-28, numbers = Arona proposal):
// per-wave deploy quota per role (different per role) + total cap
// of deployed buildings per role on the field. At cap, sell first.
// Upgrade/sell never consume quota and are never blocked by cap.
const START_GOLD = { dps: 300, defense: 240, builder: 220, nuker: 310 };
const DEPLOY_QUOTA = { dps: 2, defense: 2, builder: 1, nuker: 1 };
const DEPLOY_CAP = { dps: 5, defense: 5, builder: 5, nuker: 5 }; // Sensei: maks 5 item per role, semua role sama
const ACTIVE_LINES = [1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5]; // line aktif per wave 1-15 (Sensei: awal 1 line, naik bertahap)
const MAX_LEVEL = 7; // Sensei: level hero diperluas sampai 7 (Lv5 aura, Lv7 aura lebih)
const UPGRADE_COST_MUL = [0.8, 1.0, 1.3, 1.7, 2.2, 2.8]; // ke Lv2..Lv7, x harga dasar (usulan Arona)
function upgradeCost(type, level) { return Math.round(BUILDINGS[type].cost * UPGRADE_COST_MUL[level - 1]); }
function levelMul(level) { return { hp: 1 + (level - 1) * 0.6, dmg: 1 + (level - 1) * 0.45, range: (level - 1) * 0.12, cast: 1 + (level - 1) * 0.12 }; }
// Healer radius (Sensei): 1 kotak, Lv5 jadi 2 block, Lv7 jadi 3.
function healRadiusForLevel(level) { return level >= 7 ? 3 : level >= 5 ? 2 : 1; }
const SKILLS = {
  dps:     { name: 'War Cry',     cooldownMs: 60000 },
  defense: { name: 'Holy Freeze', cooldownMs: 70000 },
  builder: { name: 'Golden Forge', cooldownMs: 70000 },
  nuker:   { name: 'Arcane Surge', cooldownMs: 90000 },
};
const MONSTERS = {
  slime:  { hp: 60,   speed: 0.34, bounty: 19,   leak: 20,  armor: 0, atk: 14 },
  slime_p:{ hp: 90,   speed: 0.31,  bounty: 24,  leak: 25,  armor: 0, atk: 17 },
  fox:    { hp: 45,   speed: 0.72, bounty: 29,  leak: 20,  armor: 0, atk: 12 },
  tank:   { hp: 650,  speed: 0.2, bounty: 108,  leak: 90,  armor: 5, atk: 65 },
  bat:    { hp: 55,   speed: 0.55, bounty: 34,  leak: 25,  armor: 0, flying: true },
  healer: { hp: 160,  speed: 0.3,  bounty: 84,  leak: 40,  armor: 0, heal: 14, atk: 9 },
  boss:   { hp: 3400, speed: 0.16, bounty: 960, leak: 250, armor: 3, atk: 150 },
  // Varied monsters (Sensei 2026-12-29: goblin, kobold, dll).
  // Each type counters a lazy build differently:
  // goblin swarm zigzag (counter: AoE), kobold wrecks Builder
  // buildings, orc mini-tank hits units hard, skeleton revives
  // once (burst overkill wasted), wolf leaps over a Warrior/Paladin
  // blocking its own route, spider webs slow unit attack speed, ghost is
  // immune to melee (Warrior/Paladin cannot hit it), troll
  // regenerates (counter: focused burst).
  goblin:  { hp: 40,  speed: 0.62, bounty: 22,  leak: 15, armor: 0, atk: 10, zigzag: true },
  kobold:  { hp: 105, speed: 0.27, bounty: 41, leak: 30, armor: 0, atk: 15, buildingBonus: 2.6 },
  orc:     { hp: 300, speed: 0.28, bounty: 70, leak: 50, armor: 2, atk: 44 },
  skeleton:{ hp: 80,  speed: 0.37, bounty: 36, leak: 25, armor: 0, atk: 17, revive: 0.35 },
  wolf:    { hp: 92,  speed: 0.82, bounty: 41, leak: 30, armor: 0, atk: 23, leap: true },
  spider:  { hp: 135, speed: 0.26, bounty: 50, leak: 35, armor: 0, atk: 12, web: true },
  ghost:   { hp: 68,  speed: 0.43, bounty: 46, leak: 30, armor: 0, atk: 15, flying: true, immuneMelee: true },
  troll:   { hp: 480, speed: 0.22, bounty: 101, leak: 70, armor: 1, atk: 50, regen: 0.01 },
  // Shadow Assassin (Sensei 2026-12-29): monster khusus zona aman,
  // spawn di kolom 0/6 dan jalan lurus menyerang hero penghalang di
  // kolom aman itu. Cepat, pukulan sakit, HP sedang.
  assassin:{ hp: 260, speed: 0.5,  bounty: 82, leak: 45, armor: 0, atk: 38, safeLane: true },
};
// Boss HP set explicitly per boss wave (quantitative balance vs team DPS).
const BOSS_HP = { 5: 14000, 10: 42000, 15: 100000 }; // w15 diturunkan lagi 2026-12-30: boss 5x5 + tank diperbanyak (Sensei 17:10) // diturunkan 2026-12-30: boss lama = cliff w14-15 (calculating datasheet)
// Boss footprint (Sensei 2026-12-30 17:10): boss wave 5/10 ukuran
// 3x3 block, boss terakhir wave 15 ukuran 5x5 block. m.x/m.y =
// titik tengah footprint; boss jalan lurus kolom tengah (3),
// menyerang hero penghalang di kolom-kolom footprint-nya.
function bossSizeForWave(wave) { return wave >= 15 ? 5 : 3; }
// Boss color per wave (Sensei 2026-12-30 17:21): w5 green,
// w10 purple, w15 red with an evil aura (client renders tint+aura).
function bossColorForWave(wave) { return wave >= 15 ? 'red' : wave >= 10 ? 'purple' : 'green'; }
function monsterRadius(m) { return ((m.size || 1) - 1) / 2; }
// Obstacle layouts per level band (cells "x,y" in rows 4-5).
// Every layout is validated at load: a route must exist per lane.
const OBSTACLE_LAYOUTS = [
  [[0,4],[2,4],[4,4],[6,4],[1,5],[5,5]],
  [[1,4],[3,4],[5,4],[0,5],[2,5],[6,5]],
  [[0,4],[3,4],[6,4],[2,5],[4,5]],
];
function key(x, y) { return x + ',' + y; }

// BFS route from any top cell to any bottom-row cell, avoiding blocked.
// Returns true when a route exists from the given lane column.
function hasRoute(blocked, lane) {
  const seen = new Set([key(lane, 0)]);
  const q = [[lane, 0]];
  while (q.length) {
    const [x, y] = q.shift();
    if (y === ROWS - 1) return true;
    for (const [dx, dy] of [[0,1],[1,0],[-1,0],[0,-1]]) {
      const nx = x + dx; const ny = y + dy;
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
      const k = key(nx, ny);
      if (seen.has(k) || blocked.has(k)) continue;
      seen.add(k); q.push([nx, ny]);
    }
  }
  return false;
}
function allLanesOpen(blocked) {
  for (let lane = 0; lane < COLS; lane++) if (!hasRoute(blocked, lane)) return false;
  return true;
}
// Shortest path (cell list) from a cell to the gate row; null if none.
function findPath(blocked, sx, sy) {
  const prev = new Map([[key(sx, sy), null]]);
  const q = [[sx, sy]];
  while (q.length) {
    const [x, y] = q.shift();
    if (y === ROWS - 1) {
      const path = []; let cur = [x, y];
      while (cur) { path.push(cur); cur = prev.get(key(cur[0], cur[1])); }
      return path.reverse();
    }
    // Prefer downward moves so paths look natural.
    for (const [dx, dy] of [[0,1],[1,0],[-1,0],[0,-1]]) {
      const nx = x + dx; const ny = y + dy;
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
      const k = key(nx, ny);
      if (prev.has(k) || blocked.has(k)) continue;
      prev.set(k, [x, y]); q.push([nx, ny]);
    }
  }
  return null;
}

function waveComposition(wave) {
  // 15 waves, boss at 5/10/15 (Sensei). Gradual ramp (Sensei
  // playtest 2026-12-28): wave 1 few & light (tutorial), count,
  // variety and HP keep rising every wave; boss waves trade some
  // escorts for the boss. Types introduced one at a time:
  // slime w1, goblin w2, slime_p w3, fox+kobold w4, boss w5,
  // bat+spider w6, tank+orc w7, healer+skeleton w8, wolf w9,
  // ghost w11, troll w12. Boss escorts use the new monsters.
  const hpMul = Math.pow(1.32, wave - 1) * (wave >= 6 && wave <= 9 ? 1.25 : wave >= 11 && wave <= 13 ? 1.18 : wave === 14 ? 0.94 : wave === 15 ? 0.88 : 1); // perataan kurva 2026-12-30: wave tengah dinaikkan, cliff w14-15 dilunakkan; atk monster TIDAK diubah
  const list = [];
  const add = (type, n, gapMs) => { for (let i = 0; i < n; i++) list.push({ type, gapMs }); };
  const table = {
    1: [['slime', 6, 1100]],
    2: [['slime', 6, 950], ['goblin', 3, 620]],
    3: [['slime', 5, 850], ['slime_p', 3, 900], ['goblin', 3, 600]],
    4: [['slime', 4, 750], ['fox', 4, 650], ['goblin', 3, 580], ['kobold', 2, 1500]],
    5: [['slime', 3, 750], ['goblin', 3, 560], ['tank', 2, 2400], ['boss', 1, 0], ['fox', 2, 700], ['kobold', 1, 1500]],
    6: [['slime_p', 6, 700], ['bat', 4, 700], ['spider', 2, 1700], ['goblin', 2, 560]],
    7: [['slime_p', 6, 650], ['bat', 3, 650], ['tank', 1, 2600], ['orc', 2, 1900], ['spider', 2, 1600], ['goblin', 3, 540]],
    8: [['fox', 5, 550], ['slime_p', 5, 600], ['tank', 2, 2400], ['healer', 1, 3000], ['bat', 3, 650], ['skeleton', 3, 900], ['spider', 2, 1500], ['assassin', 1, 2000]],
    9: [['fox', 5, 500], ['slime_p', 5, 550], ['tank', 2, 2200], ['healer', 2, 2800], ['bat', 4, 600], ['skeleton', 4, 850], ['wolf', 4, 700]],
    10: [['slime_p', 3, 550], ['tank', 4, 2100], ['boss', 1, 0], ['healer', 2, 2600], ['fox', 3, 550], ['orc', 2, 1700], ['skeleton', 3, 820], ['assassin', 1, 2000], ['slime_p', 2, 500]],
    11: [['slime_p', 6, 520], ['fox', 3, 500], ['tank', 3, 2000], ['bat', 4, 560], ['healer', 2, 2500], ['ghost', 4, 800], ['wolf', 5, 660]],
    12: [['slime_p', 4, 500], ['fox', 5, 480], ['tank', 4, 1900], ['bat', 5, 540], ['healer', 2, 2400], ['ghost', 4, 760], ['troll', 2, 2400], ['spider', 3, 1300], ['assassin', 2, 2200], ['slime_p', 2, 480]],
    13: [['slime_p', 7, 480], ['fox', 4, 460], ['tank', 4, 1800], ['bat', 6, 520], ['healer', 3, 2300], ['ghost', 4, 720], ['wolf', 6, 620]],
    14: [['slime_p', 5, 460], ['fox', 6, 440], ['tank', 5, 1700], ['bat', 6, 500], ['healer', 3, 2200], ['orc', 2, 1500], ['skeleton', 4, 760], ['troll', 1, 2100], ['assassin', 2, 2100], ['slime_p', 2, 440]],
    15: [['slime_p', 6, 460], ['tank', 6, 1700], ['boss', 1, 0], ['fox', 4, 440], ['healer', 2, 2100], ['bat', 4, 500], ['ghost', 4, 700], ['troll', 2, 2000], ['wolf', 3, 600], ['assassin', 2, 2000], ['slime_p', 3, 440]],
  };
  for (const [type, n, gap] of table[Math.max(1, Math.min(15, wave))]) add(type, n, gap);
  // Spawn columns are decided up front (deterministic per wave) so
  // the build phase can show red warning lines on exactly the
  // columns the next wave will attack (Sensei). Ground: middle 5
  // columns 1-5; flying: any 0-6; assassin: safe column 0/6; boss: 3.
  let seed = wave * 2654435761 % 4294967296;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  // Active attack lines rise gradually (Sensei 2026-12-29: "di wave
  // awal hanya 1 line ya... baru naik bertahap"): wave 1-2 one line,
  // 3-5 two, 6-9 three, 10-12 four, 13-15 all five middle columns.
  // Assassin (safe column) and late flying monsters add a limited
  // extra line outside the middle five.
  const lineCount = ACTIVE_LINES[wave - 1];
  const middle = [1, 2, 3, 4, 5];
  for (let i = middle.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [middle[i], middle[j]] = [middle[j], middle[i]]; }
  const lines = middle.slice(0, lineCount);
  if (list.some((m) => m.type === 'boss') && !lines.includes(3)) lines[lines.length - 1] = 3;
  for (const m of list) {
    const spec = MONSTERS[m.type];
    if (m.type === 'boss') m.lane = 3;
    else if (spec.safeLane) m.lane = rnd() < 0.5 ? 0 : 6;
    else if (spec.flying && wave >= 11) m.lane = Math.floor(rnd() * COLS);
    else m.lane = lines[Math.floor(rnd() * lines.length)];
  }
  const warn = new Set(list.map((m) => m.lane));
  if (list.some((m) => m.type === 'boss')) {
    const r = (bossSizeForWave(wave) - 1) / 2;
    for (let x = 3 - r; x <= 3 + r; x++) warn.add(x);
  }
  return { list, hpMul, lines: [...warn].sort((a, b) => a - b) };
}

let nextId = 1;
// Waktu deploy/fase building bertahap (Sensei 2026-12-29 22:23):
// wave 1-5 = 25 detik, 6-10 = 35 detik, 11-15 = 45 detik.
function buildTimeForWave(wave) {
  const w = Math.max(1, Math.min(15, wave));
  return w <= 5 ? 25000 : w <= 10 ? 35000 : 45000;
}
// Pesan besar perubahan fase (Sensei 22:23): disimpan di state dan
// dibroadcast ke SEMUA player lewat toClient yang sama; client
// menampilkan banner besar sekali per seq.
function setPhaseBanner(st, kind, wave, title, sub) {
  st.phaseSeq = (st.phaseSeq || 0) + 1;
  st.phaseBanner = { seq: st.phaseSeq, kind, wave, title, sub };
  pushEvent(st, { kind: 'phase', banner: st.phaseBanner });
}
function newGame(roles) {
  // roles: array of 4 role ids by seat (unique).
  const obstacles = new Set(); // obstacle zone dihapus -> white zone (Sensei)
  const st = {
    cols: COLS, rows: ROWS, roles: roles.slice(),
    phase: 'build', // build | wave | over
    wave: 0, maxWave: 15,
    gold: roles.map((r) => START_GOLD[r] || 300), gateHp: 1200, gateMax: 1200,
    buildEndsInMs: buildTimeForWave(1), buildTotalMs: buildTimeForWave(1), waveElapsedMs: 0, waveTotal: 0,
    phaseSeq: 0, phaseBanner: null,
    obstacles: [...obstacles],
    buildings: [], // {id,type,role,seat,x,y,level,hp,coolMs,invested}
    monsters: [],  // {id,type,x,y,hp,maxHp,speed,slowUntilMs,path,pathIdx,...}
    projectiles: [], // {id,x,y,tx,ty,type} visual only, damage instant w/ delay
    spawnQueue: [], spawnTimerMs: 0,
    skills: roles.map(() => ({ readyInMs: 0 })), deployUsed: roles.map(() => 0),
    overdriveUntilMs: 0, freezeUntilMs: 0, goldRushUntilMs: 0, surgeUntilMs: 0,
    kills: 0, leaked: 0, log: [], events: [], over: false, won: false,
    timeMs: 0, readySeats: [],
  };
  setPhaseBanner(st, 'build', 1, '🔨 FASE BUILDING', 'Wave 1 · deploy hero kamu · 25 detik');
  return st;
}
function blockedSet(st, extra) {
  const s = new Set(st.obstacles);
  for (const b of st.buildings) s.add(key(b.x, b.y));
  if (extra) s.add(extra);
  return s;
}
function pushEvent(st, ev) { st.eventSeq = (st.eventSeq || 0) + 1; ev.seq = st.eventSeq; ev.atMs = st.timeMs || 0; st.events.push(ev); if (st.events.length > 400) st.events.splice(0, st.events.length - 400); }
function pushLog(st, text) { st.log.push(text); if (st.log.length > 30) st.log.shift(); }

// Formation lock (Sensei 2026-12-29): deploy, move, upgrade and
// sell are ONLY allowed in the building phase. During battle the
// formation is locked server-side; active skills still work.
function formationLock(st, action) {
  if (st.over) return { ok: false, error: 'Game sudah selesai' };
  if (st.phase !== 'build') {
    return { ok: false, error: action + ' hanya bisa di fase building — formasi terkunci saat battle' };
  }
  return null;
}

// Deploy validation (server authoritative). seat role must own the
// item and the zone must be available to that role; the cell must be
// free; gold must cover it; the deploy must not seal the last route.
function deploy(st, seat, type, x, y) {
  const lock = formationLock(st, 'Deploy');
  if (lock) return lock;
  const role = st.roles[seat];
  const spec = BUILDINGS[type];
  if (!spec) return { ok: false, error: 'Item tidak dikenal' };
  if (!role) return { ok: false, error: 'Kamu tidak punya role di game ini' };
  if (spec.role !== role) return { ok: false, error: 'Item ini hanya bisa dideploy role ' + spec.role };
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= COLS || y < 0 || y >= ROWS) {
    return { ok: false, error: 'Petak di luar papan' };
  }
  const zone = zoneOfRow(y);
  // Warrior/Assassin (Sensei 18:58): area deploy KHUSUS White Zone.
  if (spec.deployZone) {
    if (zone.id !== spec.deployZone) return { ok: false, error: spec.name + ' hanya bisa deploy di White Zone' };
  } else if (zone.id === 'white') {
    return { ok: false, error: 'White Zone khusus deploy Warrior & Assassin — hero lain tidak bisa deploy di sini' };
  } else if (!zone.roles.includes(role)) {
    return { ok: false, error: 'Zona ini tidak available untuk role ' + role };
  }
  // Overlay (Sensei 18:34): Warrior/Assassin boleh deploy numpuk di
  // petak yang sudah ada hero lain; hero biasa tetap ditolak.
  if (!spec.overlay && st.buildings.some((b) => b.x === x && b.y === y)) return { ok: false, error: 'Petak sudah terisi' };
  // Maks 1 per tipe di field (Sensei 19:54): Warrior/Assassin cuma
  // boleh 1 per pemain; sudah ada 1 -> deploy lagi ditolak sampai
  // yang ada mati/dijual. Overlay dengan hero lain tetap bisa.
  if (spec.maxField && st.buildings.filter((b) => b.seat === seat && b.type === type).length >= spec.maxField) {
    return { ok: false, error: spec.name + ' sudah ada 1 di field — maksimal 1 ' + spec.name + ' per pemain, tunggu yang ada mati atau jual dulu' };
  }
  if (st.buildings.filter((b) => b.seat === seat).length >= DEPLOY_CAP[role]) {
    return { ok: false, error: 'Batas maksimal ' + DEPLOY_CAP[role] + ' bangunan role ' + role + ' di field — jual yang lama dulu' };
  }
  if ((st.deployUsed[seat] || 0) >= DEPLOY_QUOTA[role]) {
    return { ok: false, error: 'Kuota deploy role ' + role + ' wave ini habis (' + DEPLOY_QUOTA[role] + 'x/wave)' };
  }
  if (st.gold[seat] < spec.cost) return { ok: false, error: 'Gold tidak cukup' };
  st.gold[seat] -= spec.cost;
  st.deployUsed[seat] = (st.deployUsed[seat] || 0) + 1;
  const b = { id: nextId++, type, role, seat, x, y, level: 1, hp: spec.hp, maxHp: spec.hp, coolMs: 0, castMs: 0, invested: spec.cost };
  st.buildings.push(b);
  return { ok: true, building: b };
}
function upgrade(st, seat, id) {
  const lock = formationLock(st, 'Upgrade');
  if (lock) return lock;
  const b = st.buildings.find((v) => v.id === id);
  if (!b) return { ok: false, error: 'Bangunan tidak ada' };
  if (b.seat !== seat) return { ok: false, error: 'Bangunan ini milik rekan timmu' };
  if (BUILDINGS[b.type].noLevel) return { ok: false, error: BUILDINGS[b.type].name + ' hero sekali pakai, tidak bisa naik level' };
  if (b.level >= MAX_LEVEL) return { ok: false, error: 'Sudah level maksimum (Lv' + MAX_LEVEL + ')' };
  const cost = upgradeCost(b.type, b.level);
  if (st.gold[seat] < cost) return { ok: false, error: 'Gold tidak cukup' };
  st.gold[seat] -= cost; b.level += 1; b.invested += cost;
  const ratio = b.maxHp ? b.hp / b.maxHp : 1; b.maxHp = BUILDINGS[b.type].hp * levelMul(b.level).hp; b.hp = Math.round(b.maxHp * Math.max(ratio, 0.55));
  return { ok: true, building: b, cost };
}
function sell(st, seat, id) {
  const lock = formationLock(st, 'Jual');
  if (lock) return lock;
  const i = st.buildings.findIndex((v) => v.id === id);
  if (i < 0) return { ok: false, error: 'Bangunan tidak ada' };
  const b = st.buildings[i];
  if (b.seat !== seat) return { ok: false, error: 'Bangunan ini milik rekan timmu' };
  const refund = Math.round(b.invested * 0.7);
  st.gold[b.seat] += refund;
  st.buildings.splice(i, 1);
  return { ok: true, refund };
}
// Move own hero/building to a free valid cell (Sensei: hero bisa
// dipindah). Building phase only, free of charge; locked during
// battle like deploy/upgrade/sell. Cap/quota unchanged.
function move(st, seat, id, x, y) {
  const lock = formationLock(st, 'Pindah hero');
  if (lock) return lock;
  const b = st.buildings.find((v) => v.id === id);
  if (!b) return { ok: false, error: 'Hero tidak ada' };
  if (b.seat !== seat) return { ok: false, error: 'Hero ini milik rekan timmu' };
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= COLS || y < 0 || y >= ROWS) {
    return { ok: false, error: 'Petak di luar papan' };
  }
  if (x === b.x && y === Math.round(b.y)) return { ok: false, error: 'Hero sudah di petak itu' };
  const zone = zoneOfRow(y);
  const spec = BUILDINGS[b.type];
  if (spec.deployZone) {
    if (zone.id !== spec.deployZone) return { ok: false, error: spec.name + ' hanya bisa dipindah ke White Zone' };
  } else if (zone.id === 'white') {
    return { ok: false, error: 'White Zone khusus Warrior & Assassin — hero lain tidak bisa pindah ke sini' };
  } else if (!zone.roles.includes(b.role)) {
    return { ok: false, error: 'Zona ini tidak available untuk role ' + b.role };
  }
  if (!BUILDINGS[b.type].overlay && st.buildings.some((u) => u.x === x && u.y === y)) return { ok: false, error: 'Petak sudah terisi' };
  b.x = x; b.y = y;
  pushEvent(st, { kind: 'move', bid: b.id, x, y, type: b.type });
  return { ok: true, building: b };
}
function repathAll(st) {
  // A monster's route is fixed by the system maze only (Sensei
  // 2026-12-29: attack along its own line, never turn aside).
  // Heroes/buildings never reroute it: a unit deployed on the route
  // blocks the next step and is attacked; a unit beside the route
  // is ignored. Only repair a missing route here.
  const obstacles = new Set(st.obstacles);
  for (const m of st.monsters) {
    if (m.flying || (m.path && m.path.length)) continue;
    const cx = Math.max(0, Math.min(COLS - 1, Math.round(m.x)));
    const cy = Math.max(0, Math.min(ROWS - 1, Math.round(m.y)));
    const path = findPath(obstacles, cx, cy);
    if (path) { m.path = path; m.pathIdx = Math.min(1, path.length - 1); }
  }
}
function startWave(st) {
  if (st.phase !== 'build' || st.over) return { ok: false, error: 'Gelombang belum bisa dimulai' };
  st.wave += 1;
  const comp = waveComposition(st.wave);
  st.spawnQueue = comp.list.slice();
  st.hpMul = comp.hpMul;
  st.spawnTimerMs = 0;
  st.phase = 'wave';
  st.readySeats = [];
  st.waveElapsedMs = 0;
  st.waveTotal = st.spawnQueue.length;
  pushLog(st, '🌊 Gelombang ' + st.wave + ' datang!');
  if (st.wave % 5 === 0) setPhaseBanner(st, 'boss', st.wave, '👑 BOSS WAVE ' + st.wave + '!', 'Formasi terkunci — pakai skill di saat tepat!');
  else setPhaseBanner(st, 'battle', st.wave, '⚔️ BATTLE WAVE ' + st.wave + '!', 'Formasi terkunci — lindungi Guild!');
  return { ok: true, wave: st.wave };
}
function spawnMonster(st, type, laneArg) {
  const spec = MONSTERS[type];
  const lane = laneArg != null ? laneArg
    : type === 'boss' ? 3
    : spec.safeLane ? (Math.random() < 0.5 ? 0 : 6)
    : spec.flying ? Math.floor(Math.random() * COLS)
    : 1 + Math.floor(Math.random() * 5);
  // HP monster +12% kompensasi net crit/dull hero +15% (sim 20:36).
  const hp = Math.round((type === 'boss' ? BOSS_HP[st.wave] || 6500 : spec.hp * (st.hpMul || 1)) * 1.12);
  const size = type === 'boss' ? bossSizeForWave(st.wave) : 1;
  const m = {
    id: nextId++, type, size, color: type === 'boss' ? bossColorForWave(st.wave) : null, x: lane, y: -0.6 - (size - 1) / 2, hp, maxHp: hp,
    speed: spec.speed, bounty: spec.bounty, leak: spec.leak,
    armor: spec.armor || 0, flying: !!spec.flying, heal: spec.heal || 0, atk: spec.atk || 0,
    zigzag: !!spec.zigzag, buildingBonus: spec.buildingBonus || 0, revive: spec.revive || 0,
    leap: !!spec.leap, web: !!spec.web, immuneMelee: !!spec.immuneMelee, regen: spec.regen || 0,
    revived: false, zigPhase: Math.random() * 6.28,
    slowUntilMs: 0, slowFactor: 1, path: null, pathIdx: 0, lane,
  };
  // Straight down its spawn column (Sensei): no maze, no turning.
  m.path = [[lane, 0], [lane, ROWS - 1]]; m.pathIdx = 0;
  st.monsters.push(m);
  if (type === 'boss') pushEvent(st, { kind: 'boss', x: m.x, y: 0.6, size });
  return m;
}
// Critical/Dull (Sensei 2026-12-30 20:36): roll sekali per serangan,
// crit dulu 35% (+25%~75%), bila tidak crit baru dull 25% (-10%~20%);
// tidak pernah dobel. Heal/skill tanpa damage langsung tidak di-roll.
function rollAttack(rng) {
  const rand = rng || Math.random;
  if (rand() < 0.35) return { crit: true, dull: false, mul: 1.25 + rand() * 0.5 };
  if (rand() < 0.25) return { crit: false, dull: true, mul: 0.8 + rand() * 0.1 };
  return { crit: false, dull: false, mul: 1 };
}
function damageMonster(st, m, raw, killerSeat, roll) {
  const r = roll || { crit: false, dull: false, mul: 1 };
  const dealt = Math.max(1, raw * r.mul * (st.timeMs < (m.vulnUntilMs || 0) ? 1.25 : 1) - (m.armor || 0));
  m.hp -= dealt;
  pushEvent(st, { kind: 'hit', mid: m.id, x: m.x, y: m.y, dmg: Math.round(dealt), crit: !!r.crit, dull: !!r.dull });
  if (m.hp <= 0 && !m.dead && m.revive && !m.revived) {
    // Skeleton rises once with a slice of HP; no bounty yet, and
    // a huge burst that overkills it is partly wasted.
    m.revived = true; m.hp = Math.max(1, Math.round(m.maxHp * m.revive));
    pushEvent(st, { kind: 'revive', x: m.x, y: m.y, type: m.type });
    pushLog(st, '💀 Skeleton bangkit lagi!');
    return;
  }
  if (m.hp <= 0 && !m.dead) {
    m.dead = true; st.kills += 1;
    // Bounty split (Bloons co-op pattern): killer 50%, rest shared
    // evenly so Builder/Nuker who rarely kill do not starve.
    const rush = st.timeMs < st.goldRushUntilMs ? 2 : 1;
    const total = m.bounty * rush;
    if (killerSeat == null) {
      st.gold = st.gold.map((g) => g + total / st.gold.length);
    } else {
      const killerShare = total * 0.5;
      const rest = (total - killerShare) / Math.max(1, st.gold.length - 1);
      st.gold = st.gold.map((g, i) => g + (i === killerSeat ? killerShare : rest));
    }
    pushEvent(st, { kind: 'kill', x: m.x, y: m.y, type: m.type, size: m.size || 1, color: m.color || null });
  }
}
function useSkill(st, seat) {
  const role = st.roles[seat];
  if (!role || st.over || (st.phase !== 'wave' && role !== 'builder')) return { ok: false, error: 'Skill hanya bisa dipakai saat wave' };
  const sk = st.skills[seat];
  if (sk.readyInMs > 0) return { ok: false, error: 'Skill masih cooldown' };
  const gen = st.buildings.filter((b) => b.type === 'alchemist').length;
  sk.readyInMs = Math.max(20000, SKILLS[role].cooldownMs - gen * 6000);
  // War Cry (Sensei 17:14): kecepatan serang + damage DPS naik 100% (x2) selama 5 detik.
  if (role === 'dps') { st.overdriveUntilMs = st.timeMs + 5000; pushEvent(st, { kind: 'skill', skill: 'overdrive' }); }
  // Holy Freeze (Sensei 17:15): beku 3 dtk, setelah defreeze slow 70% selama 7 dtk.
  else if (role === 'defense') { st.freezeUntilMs = st.timeMs + 3000; st.freezeSlowPending = true; pushEvent(st, { kind: 'skill', skill: 'freeze' }); }
  else if (role === 'builder') { st.goldRushUntilMs = st.timeMs + 15000; st.gold = st.gold.map((g, i) => g + (i === seat ? 300 : 100)); for (const u of st.buildings) u.hp = Math.min(u.maxHp, u.hp + u.maxHp * 0.3); pushEvent(st, { kind: 'skill', skill: 'goldrush' }); }
  else if (role === 'nuker') {
    // Arcane Surge (Sensei 2026-12-30 17:13): selama 3,5 detik bar
    // casting Mage+Sorcerer langsung penuh 100% terus-menerus, jadi
    // mereka bisa spam burst berkali-kali dalam jendela itu; sesudah
    // 3,5 detik casting kembali normal dari 0.
    const casters = st.buildings.filter((b) => b.seat === seat && BUILDINGS[b.type].castMs);
    if (!casters.length) { sk.readyInMs = 0; return { ok: false, error: 'Belum ada Mage/Sorcerer untuk di-surge' }; }
    st.surgeUntilMs = st.timeMs + 3500;
    for (const b of casters) { b.castMs = BUILDINGS[b.type].castMs; b.castPct = 100; b.surgeCdMs = 0; }
    pushEvent(st, { kind: 'skill', skill: 'surge' });
  }
  pushLog(st, '✨ ' + SKILLS[role].name + ' dipakai!');
  return { ok: true, skill: SKILLS[role].name };
}
// Bot logis per role (Sensei 2026-12-29 22:30: "diatur biar lebih
// logis, mereka deploy nya random dan acak"). Deterministik berbasis
// state: garis merah wave berikutnya, komposisi wave, gold, level.
// Tidak ada deploy acak: bot membaca line yang diserang, menutup
// line itu dengan role-nya, menabung untuk hero core, upgrade hero
// utama ke Lv5/Lv7 sebelum duplikat, skill situasional.
function botNextWave(st) {
  const wave = Math.min(15, st.wave + 1);
  const comp = waveComposition(wave);
  const lanes = new Map();
  for (const m of comp.list) {
    const L = lanes.get(m.lane) || { lane: m.lane, count: 0, threat: 0, swarm: 0, boss: 0, heavy: 0 };
    L.count += 1;
    L.threat += m.type === 'boss' ? 100 : Math.min(20, MONSTERS[m.type].hp / 30);
    if (['goblin', 'fox', 'slime', 'slime_p', 'bat'].includes(m.type)) L.swarm += 1;
    if (m.type === 'boss') {
      L.boss += 1;
      const r = (bossSizeForWave(wave) - 1) / 2;
      for (let x = 3 - r; x <= 3 + r; x++) {
        if (x === m.lane) continue;
        const B = lanes.get(x) || { lane: x, count: 0, threat: 0, swarm: 0, boss: 0, heavy: 0 };
        B.boss += 1; B.heavy += 1; B.threat += 60; lanes.set(x, B);
      }
    }
    if (['tank', 'troll', 'orc', 'boss'].includes(m.type)) L.heavy += 1;
    lanes.set(m.lane, L);
  }
  return { wave, comp, lanes, warn: comp.lines, groundWarn: comp.lines.filter((x) => x >= 1 && x <= 5) };
}
function botSpotsFor(st, role, type) {
  const info = botNextWave(st);
  const warn = new Set(info.warn);
  const cells = [];
  for (const zone of ZONES) {
    if (BUILDINGS[type].deployZone ? zone.id !== BUILDINGS[type].deployZone : !zone.roles.includes(role)) continue;
    for (let y = zone.rows[0]; y <= zone.rows[1]; y++) {
      for (let x = 0; x < COLS; x++) cells.push([x, y]);
    }
  }
  const desiredRow = { warrior: 6, assassin_hero: 6, paladin: 9, healer_hero: 10, enchanter: 10,
    archer: 11, mage: 11, sorcerer: 11, blacksmith: 12, alchemist: 12 }[type];
  const anchors = st.buildings.filter((b) => b.type === 'paladin' || b.type === 'assassin_hero');
  const score = ([x, y]) => {
    const occupants = st.buildings.filter((u) => u.x === x && Math.round(u.y) === y).length;
    let sc = Math.abs(y - desiredRow) * 20;
    sc += BUILDINGS[type].overlay ? occupants * 5000 : occupants * 100000;
    if (role === 'builder') {
      // Rear kolom aman: Blacksmith kiri, Alchemist kanan.
      const homeX = type === 'blacksmith' ? 0 : 6;
      return sc + Math.abs(x - homeX) * 1000;
    }
    if (type === 'healer_hero' && anchors.length) {
      // Di belakang Paladin/Assassin, dalam radius heal (Chebyshev).
      const dist = Math.min(...anchors.map((a) => Math.max(Math.abs(a.x - x), Math.abs(a.y - y))));
      const behind = anchors.some((a) => y > a.y && Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= 1);
      const inFrontOfPaladin = anchors.some((a) => a.type === 'paladin' && a.x === x && y < a.y);
      return sc + dist * 1000 + (behind ? 0 : 700) + (inFrontOfPaladin ? 5000 : 0) + (warn.has(x) ? 1800 : 0);
    }
    const L = info.lanes.get(x);
    // Sebar ke line merah berbeda: line yang sudah ditutup tipe yang
    // sama (atau tank lain) kena penalti besar, kecuali boss line.
    const sameLane = st.buildings.filter((b) => b.type === type && b.x === x).length;
    const tankLane = st.buildings.filter((b) => (b.type === 'paladin' || b.type === 'warrior') && b.x === x).length;
    sc += sameLane * 4000 + ((type === 'paladin' || type === 'warrior' || type === 'assassin_hero') ? tankLane * 3000 : 0);
    // Hero fragile pendukung (Enchanter/Healer) di samping line:
    // dalam jangkauan debuff/heal tapi tidak jadi penghalang yang
    // diserang monster di kolomnya.
    if (type === 'enchanter' && warn.has(x)) sc += 2500;
    if (!warn.has(x)) {
      const distWarn = Math.min(...info.warn.map((w) => Math.abs(w - x)));
      return sc + 6000 + distWarn * 500;
    }
    // Di line merah: urutkan menurut ancaman yang relevan per hero.
    if (type === 'mage') sc -= (L.boss * 3000 + L.heavy * 600 + L.threat * 10);
    else if (type === 'sorcerer') sc -= (L.swarm * 700 + L.count * 100);
    else sc -= (L.boss * 2000 + L.count * 200 + L.threat * 10);
    return sc;
  };
  return cells.sort((a, b) => score(a) - score(b) || a[0] - b[0] || a[1] - b[1]);
}
const BOT_CORE = {
  dps: ['archer'], defense: ['paladin', 'healer_hero', 'enchanter'],
  builder: ['blacksmith', 'alchemist'], nuker: ['mage', 'sorcerer'],
};
const BOT_UPGRADE_PRIORITY = {
  dps: ['archer'], defense: ['paladin', 'healer_hero', 'enchanter'],
  builder: ['blacksmith', 'alchemist'], nuker: ['mage', 'sorcerer'],
};
function botCount(st, seat, type) {
  return st.buildings.filter((b) => b.seat === seat && b.type === type).length;
}
function botDeploy(st, seat, role, type) {
  for (const [x, y] of botSpotsFor(st, role, type)) {
    if (!BUILDINGS[type].overlay && st.buildings.some((b) => b.x === x && b.y === y)) continue;
    const r = deploy(st, seat, type, x, y);
    if (r.ok) return r;
    if (/Gold tidak cukup|Kuota deploy|Batas maksimal|sudah ada 1/.test(r.error)) return null;
  }
  return null;
}
function botUpgrade(st, seat, role) {
  // Hero utama Lv5 dulu, lalu hero kedua Lv5, baru Lv7 — jangan
  // menyebar level tipis-tipis ke semua hero.
  for (const target of [5, 7]) {
    for (const type of BOT_UPGRADE_PRIORITY[role]) {
      const unit = st.buildings.filter((b) => b.seat === seat && b.type === type && b.level < target)
        .sort((a, b) => b.level - a.level)[0];
      if (unit && st.gold[seat] >= upgradeCost(unit.type, unit.level)) return upgrade(st, seat, unit.id);
      if (unit) return null; // tabung untuk upgrade ini
    }
  }
  const any = st.buildings.filter((b) => b.seat === seat && b.level < MAX_LEVEL && !BUILDINGS[b.type].noLevel)
    .sort((a, b) => b.level - a.level)[0];
  if (any && st.gold[seat] >= upgradeCost(any.type, any.level)) return upgrade(st, seat, any.id);
  return null;
}
function botSkill(st, seat, role) {
  if (st.skills[seat].readyInMs > 0) return null;
  const alive = st.monsters.filter((m) => !m.dead);
  const boss = alive.some((m) => m.type === 'boss');
  const nearGate = alive.filter((m) => m.y >= 9).length;
  if (st.phase === 'build') {
    // Golden Forge di awal building setelah kedua building berdiri:
    // gold-nya langsung dipakai upgrade wave itu juga.
    if (role === 'builder' && botCount(st, seat, 'blacksmith') && botCount(st, seat, 'alchemist')) {
      return useSkill(st, seat);
    }
    return null;
  }
  if (st.phase !== 'wave') return null;
  if (role === 'dps' && (boss || alive.length >= 6 || alive.filter((m) => m.y >= 8).length >= 4)) return useSkill(st, seat);
  if (role === 'defense' && (nearGate >= 2 || alive.length >= 7 || alive.some((m) => m.type === 'boss' && m.y >= 7))) return useSkill(st, seat);
  if (role === 'builder' && st.buildings.filter((b) => b.hp < b.maxHp * 0.55).length >= 3) return useSkill(st, seat);
  if (role === 'nuker' && (boss || alive.length >= 8 || nearGate >= 2)
      && st.buildings.some((b) => b.seat === seat && BUILDINGS[b.type].castMs)) return useSkill(st, seat);
  return null;
}
function botAct(st, seat) {
  const role = st.roles[seat];
  if (!role || st.over) return null;
  const skill = botSkill(st, seat, role);
  if (skill) return skill;
  // Formation lock: deploy/upgrade/jual hanya fase building.
  if (st.phase !== 'build') return null;
  // Hero tidak pernah pindah sendiri (bug posisi Sensei 18:58):
  // bot hanya deploy baru di line yang belum tertutup + upgrade.
  const info = botNextWave(st);
  const lines = Math.max(1, info.groundWarn.length);
  const chargerType = role === 'dps' ? 'warrior' : role === 'nuker' ? 'assassin_hero' : null;
  const coreMissing = BOT_CORE[role].find((t) => botCount(st, seat, t) < 1) || null;
  const owned = st.buildings.filter((b) => b.seat === seat).length;
  // Cap penuh tapi core belum ada: jual duplikat non-utama terlemah.
  if (coreMissing && owned >= DEPLOY_CAP[role]) {
    const victim = st.buildings.filter((b) => b.seat === seat && !BOT_CORE[role].includes(b.type))
      .sort((a, b) => a.level - b.level || a.invested - b.invested)[0];
    if (victim) return sell(st, seat, victim.id);
  }
  const quotaLeft = (st.deployUsed[seat] || 0) < DEPLOY_QUOTA[role];
  // 1) Hero core permanen dulu bila mampu. Belum mampu: menabung,
  //    kecuali charger murah yang memang sekali pakai per wave.
  if (coreMissing && quotaLeft && st.gold[seat] >= BUILDINGS[coreMissing].cost) {
    return botDeploy(st, seat, role, coreMissing);
  }
  // 2) Warrior/Assassin tiap wave di kolom garis merah (umur 1 wave).
  if (chargerType && quotaLeft && botCount(st, seat, chargerType) < 1
      && st.gold[seat] >= BUILDINGS[chargerType].cost
      && (!coreMissing || role === 'nuker')) {
    return botDeploy(st, seat, role, chargerType);
  }
  if (coreMissing) return null; // tabung gold untuk core berikutnya
  // 3) Upgrade hero utama ke Lv5 sebelum duplikat.
  const mainType = BOT_UPGRADE_PRIORITY[role][0];
  const main = st.buildings.filter((b) => b.seat === seat && b.type === mainType)
    .sort((a, b) => b.level - a.level)[0];
  if (main && main.level < 5) return botUpgrade(st, seat, role);
  // 4) Duplikat hanya bila line bertambah dan butuh penutup baru.
  const extra = role === 'dps' && botCount(st, seat, 'archer') < (lines >= 5 ? 4 : lines >= 3 ? 3 : lines >= 2 ? 2 : 1) ? 'archer'
    : role === 'defense' && botCount(st, seat, 'paladin') < (lines >= 5 ? 3 : lines >= 3 ? 2 : 1) ? 'paladin'
    : role === 'defense' && botCount(st, seat, 'healer_hero') < (lines >= 5 ? 2 : 1) ? 'healer_hero'
    : role === 'builder' && botCount(st, seat, 'blacksmith') < 2 ? 'blacksmith'
    : role === 'builder' && botCount(st, seat, 'alchemist') < 2 ? 'alchemist'
    : role === 'nuker' && botCount(st, seat, 'mage') < (lines >= 3 ? 2 : 1) ? 'mage'
    : role === 'nuker' && botCount(st, seat, 'sorcerer') < (lines >= 4 ? 2 : 1) ? 'sorcerer'
    : null;
  if (extra && quotaLeft && owned < DEPLOY_CAP[role] && st.gold[seat] >= BUILDINGS[extra].cost) {
    return botDeploy(st, seat, role, extra);
  }
  // 5) Sisanya upgrade berjenjang sampai Lv7.
  return botUpgrade(st, seat, role);
}
// Warrior/Assassin cuma bertahan 1 wave (Sensei 2026-12-29 21:23):
// begitu wave selesai mereka hilang dari field tanpa refund; slot
// maks-1 dan cap bebas lagi untuk deploy baru di fase building.
function expireOneWaveHeroes(st) {
  const gone = st.buildings.filter((b) => BUILDINGS[b.type].oneWave);
  if (!gone.length) return;
  for (const b of gone) pushEvent(st, { kind: 'expire', x: b.x, y: b.y, type: b.type });
  st.buildings = st.buildings.filter((b) => !BUILDINGS[b.type].oneWave);
  pushLog(st, '💨 Warrior/Assassin hilang — hero sekali pakai cuma bertahan 1 wave.');
}
function tick(st, dtMs) {
  if (st.over) return st;
  st.timeMs += dtMs;
  // Event buffer (Sensei 2027-01-01 18:22): server tick 100ms tapi
  // broadcast tiap 2 tick. Event TIDAK dibersihkan tiap tick (dulu
  // separuh serangan hilang sebelum terkirim); simpan 500ms, client
  // dedup via seq.
  st.events = st.events.filter((e) => st.timeMs - (e.atMs || 0) <= 500);
  for (const sk of st.skills) sk.readyInMs = Math.max(0, sk.readyInMs - dtMs);
  // Builder income.
  for (const b of st.buildings) {
    const spec = BUILDINGS[b.type];
    if (spec.income) {
      // Builder accelerates EVERYONE (Sensei): Forge/Lab income lands
      // in each role's own pocket; Builder gets 1.5x as reward.
      const base = spec.income * b.level * dtMs / 1000;
      st.gold = st.gold.map((g, i) => g + (i === b.seat ? base * 1.5 : base));
    }
    if (spec.healUnits) {
      for (const u of st.buildings) u.hp = Math.min(u.maxHp, u.hp + spec.healUnits * b.level * dtMs / 1000);
    }
    if (spec.healAura) {
      // Healer hero (Sensei): heal rekan (hero/building) dalam
      // radius kotak di sekitarnya; radius 1, Lv5 -> 2, Lv7 -> 3.
      // Tidak heal diri sendiri, tidak heal monster.
      const radius = healRadiusForLevel(b.level);
      const rate = spec.healAura * levelMul(b.level).dmg;
      let healed = false;
      for (const u of st.buildings) {
        if (u === b || u.hp >= u.maxHp) continue;
        if (Math.max(Math.abs(u.x - b.x), Math.abs(u.y - b.y)) <= radius) {
          u.hp = Math.min(u.maxHp, u.hp + rate * dtMs / 1000);
          u.lastHealMs = st.timeMs; healed = true;
        }
      }
      b.healing = healed;
      if (healed && st.timeMs - (b.lastHealFxMs || 0) >= 1000) {
        b.lastHealFxMs = st.timeMs;
        pushEvent(st, { kind: 'healaura', bid: b.id, x: b.x, y: b.y, radius, amount: Math.round(rate) });
      }
    }
  }
  if (st.phase === 'build') {
    st.buildEndsInMs -= dtMs;
    if (st.buildEndsInMs <= 0) startWave(st);
    return st;
  }
  if (st.phase !== 'wave') return st;
  st.waveElapsedMs = (st.waveElapsedMs || 0) + dtMs;
  // Spawning.
  if (st.spawnQueue.length) {
    st.spawnTimerMs -= dtMs;
    if (st.spawnTimerMs <= 0) {
      const next = st.spawnQueue.shift();
      spawnMonster(st, next.type, next.lane);
      st.spawnTimerMs = next.gapMs;
    }
  }
  const frozen = st.timeMs < st.freezeUntilMs;
  if (!frozen && st.freezeSlowPending) {
    st.freezeSlowPending = false;
    for (const m of st.monsters) {
      if (m.dead) continue;
      m.slowUntilMs = st.timeMs + 7000; m.slowFactor = 0.3; // slow 70%
    }
    pushEvent(st, { kind: 'skill', skill: 'defreeze-slow' });
  }
  // Healer aura.
  for (const m of st.monsters) {
    if (m.dead || !m.heal) continue;
    for (const o of st.monsters) {
      if (o !== m && !o.dead && Math.hypot(o.x - m.x, o.y - m.y) <= 1.5) {
        o.hp = Math.min(o.maxHp, o.hp + m.heal * dtMs / 1000);
      }
    }
  }
  // Troll regeneration + spider web aura (slows unit attack speed).
  for (const m of st.monsters) {
    if (m.dead) continue;
    if (m.regen) m.hp = Math.min(m.maxHp, m.hp + m.maxHp * m.regen * dtMs / 1000);
    if (m.web) for (const u of st.buildings) {
      if (Math.hypot(u.x - m.x, u.y - m.y) <= 1.7) u.webUntilMs = st.timeMs + 350;
    }
  }
  // Movement.
  for (const m of st.monsters) {
    if (m.dead || frozen) continue;
    // Monsters attack along their own route line only (Sensei
    // 2026-12-29: "serang sesuai garis jalannya. yang menghalangi.
    // jadi tidak berbelok"). The only possible victim is the unit
    // occupying the next cell of the monster's maze route, once the
    // monster is close enough to strike it. A hero beside the route
    // is never approached or attacked; Paladin taunt cannot pull a
    // monster off its line (on the line, the Paladin simply holds
    // longer). Flying monsters (bat/ghost) never stop to attack.
    if (!m.flying && m.atk) {
      // Only the hero blocking this monster's own column, just ahead.
      // Boss footprint 3x3/5x5 (Sensei 17:10): hero penghalang di
      // kolom mana pun dalam footprint, tepat di depan tepi bawah
      // boss (atau sudah di dalam footprint), diserang satu per satu
      // yang paling depan; boss berhenti selama ada penghalang itu.
      const rad = monsterRadius(m);
      const bottom = m.y + rad;
      const ahead = st.buildings
        .filter((u) => Math.abs(u.x - m.lane) <= rad && u.y - bottom <= 0.95 && u.y >= m.y - rad - 0.5)
        // Warrior/Assassin overlay di petak yang sama kena damage
        // duluan (Sensei 21:23: pastikan mereka bisa diserang).
        .sort((a, b) => Math.abs(a.y - bottom) - Math.abs(b.y - bottom)
          || (BUILDINGS[b.type].oneWave ? 1 : 0) - (BUILDINGS[a.type].oneWave ? 1 : 0));
      // Wolf leaps over a Warrior/Paladin blocking its column and
      // stops for a fragile unit/building further down the column.
      const victim = ahead.find((u) => !(m.leap && (u.type === 'warrior' || u.type === 'paladin'))) || null;
      if (victim) {
        const paladinNear = st.buildings.some((u) => u.type === 'paladin' && Math.hypot(u.x - m.x, u.y - m.y) <= 1.8);
        const weaken = st.timeMs < (m.weakenUntilMs || 0) ? 0.65 : 1;
        // Anti-stalemate: a monster chewing on a healed building
        // enrages after 12s so the wave can never soft-lock.
        m.attackTimeMs = (m.attackTimeMs || 0) + dtMs;
        const enrage = m.attackTimeMs > 12000 ? 1 + (m.attackTimeMs - 12000) / 4000 : 1;
        const vsBuilding = m.buildingBonus
          ? (victim.role === 'builder' ? m.buildingBonus : 1.4) : 1;
        // Paladin on the route holds longer: shield/taunt stance
        // cuts monster damage against the Paladin itself by 25%.
        const paladinHold = victim.type === 'paladin' ? 0.75 : 1;
        const dps = m.atk * (st.timeMs < m.slowUntilMs ? m.slowFactor : 1) * enrage * vsBuilding * paladinHold * Math.pow(1.065, st.wave - 1) /* ATK scale up majemuk +6,5%/wave (Sensei 2026-12-30 16:52: atk kekecilan, scale up tidak terlalu besar per wave) */ * weaken * (paladinNear && victim.type !== 'paladin' ? 0.7 : 1);
        // Serangan monster diskret tiap 0,5 dtk supaya roll
        // crit/dull per serangan nyata + angka damage terlihat.
        m.atkAccMs = (m.atkAccMs || 0) + dtMs;
        while (m.atkAccMs >= 500 && victim.hp > 0) {
          m.atkAccMs -= 500;
          const roll = rollAttack();
          const dealt = dps * 0.5 * roll.mul;
          victim.hp -= dealt;
          victim.lastHitMs = st.timeMs;
          pushEvent(st, { kind: 'monhit', bid: victim.id, x: victim.x, y: victim.y, dmg: Math.round(dealt), crit: roll.crit, dull: roll.dull });
        }
        m.attackingId = victim.id;
        if (victim.hp <= 0) {
          pushEvent(st, { kind: 'unitdown', x: victim.x, y: victim.y, type: victim.type });
          pushLog(st, '💀 ' + BUILDINGS[victim.type].name + ' tumbang!');
          st.buildings = st.buildings.filter((u) => u.id !== victim.id);
        }
        continue;
      }
      m.attackingId = null; m.attackTimeMs = 0;
    }
    let sp = m.speed * (st.timeMs < m.slowUntilMs ? m.slowFactor : 1);
    if (m.zigzag) sp *= 1 + 0.38 * Math.sin(st.timeMs / 170 + (m.zigPhase || 0));
    const dist = sp * dtMs / 1000;
    m.x = m.lane; // straight down the spawn column, never turns
    m.y += dist;
    if (m.y + monsterRadius(m) >= ROWS - 0.4 && !m.dead) {
      m.dead = true; m.leaked = true; st.leaked += 1;
      st.gateHp = Math.max(0, st.gateHp - m.leak);
      pushEvent(st, { kind: 'leak', x: m.x, y: ROWS - 1, type: m.type });
      pushLog(st, '💥 Monster tembus ke Guild! HP Guild ' + st.gateHp);
    }
  }
  // Charging heroes (Sensei 2026-12-29 18:12 + 18:34): Warrior
  // (lambat) dan Assassin (cepat) menerjang MAJU ke atas di kolomnya
  // sendiri, MELEWATI hero/building rekan di depannya (overlay saat
  // berpapasan), melewati White Zone sampai Monster Zone (y=0),
  // berhenti menyerang monster di depannya, lanjut bila monster itu
  // mati. Tidak berbelok kolom.
  for (const b of st.buildings) {
    const spec = BUILDINGS[b.type];
    b.charging = false;
    if (!spec.chargeSpeed || frozen) continue;
    const foeAhead = st.monsters.some((m) => !m.dead && !m.flying && Math.abs(m.lane - b.x) <= monsterRadius(m) && m.y + monsterRadius(m) <= b.y + 0.05 && b.y - (m.y + monsterRadius(m)) <= 1.0);
    if (foeAhead || b.y <= (spec.chargeMinY || 0)) continue;
    b.y = Math.max(spec.chargeMinY || 0, b.y - spec.chargeSpeed * dtMs / 1000);
    b.charging = true;
  }
  // Units attack. Forge buff: every Blacksmith level adds damage
  // to ALL units (Builder accelerates everyone).
  const overdrive = st.timeMs < st.overdriveUntilMs;
  const forgeMul = 1 + st.buildings.filter((b) => b.type === 'blacksmith')
    .reduce((a, b) => a + BUILDINGS.blacksmith.forge * b.level, 0);
  for (const b of st.buildings) {
    const spec = BUILDINGS[b.type];
    if (!spec.dmg) continue;
    const range = spec.range + levelMul(b.level).range;
    let targets = st.monsters.filter((m) => !m.dead && (spec.air || !m.flying)
      && !(spec.melee && m.immuneMelee)
      // Jarak ke tepi footprint boss 3x3/5x5, bukan ke titik tengah.
      && Math.hypot(Math.max(0, Math.abs(m.x - b.x) - monsterRadius(m)),
                    Math.max(0, Math.abs(m.y - b.y) - monsterRadius(m))) <= range);
    if (spec.bossFirst) targets.sort((a, c) => (c.type === 'boss') - (a.type === 'boss') || c.hp - a.hp);
    else if (spec.splash) targets.sort((a, c) => c.y - a.y);
    else targets.sort((a, c) => c.y - a.y);
    if (targets.length) b.aimDeg = Math.round(Math.atan2(targets[0].y - b.y, targets[0].x - b.x) * 180 / Math.PI);
    const dmg = spec.dmg * levelMul(b.level).dmg * forgeMul * (overdrive && b.role === 'dps' ? 2 : 1);
    if (spec.castMs) {
      // Mage/Sorcerer casting 0-100%: charges over time, holds at
      // 100% until a target is in range, then bursts and recasts.
      const castTotal = spec.castMs / levelMul(b.level).cast;
      const surging = st.timeMs < (st.surgeUntilMs || 0);
      if (surging) {
        // Bar penuh 100% terus selama surge; burst spam tiap 0,5 dtk
        // (bukan tiap tick) supaya spam terasa tapi boss tidak meleleh.
        b.castMs = castTotal; b.castPct = 100;
        b.surgeCdMs = Math.max(0, (b.surgeCdMs || 0) - dtMs);
        if (b.surgeCdMs > 0 || !targets.length) continue;
        b.surgeCdMs = 500;
      } else {
        b.castMs = Math.min(castTotal, (b.castMs || 0) + dtMs * (st.timeMs < (b.webUntilMs || 0) ? 0.55 : 1));
        b.castPct = Math.round(b.castMs / castTotal * 100);
        if (b.castMs < castTotal || !targets.length) continue;
      }
      const t = targets[0];
      b.castMs = surging ? castTotal : 0; b.castPct = surging ? 100 : 0; b.lastShotMs = st.timeMs;
      const ttl = 620;
      st.projectiles.push({ id: nextId++, x: b.x, y: b.y, tx: t.x, ty: t.y, type: b.type, ttlMs: ttl, ttlTotal: ttl });
      const roll = rollAttack(); // satu roll per burst, splash ikut roll yang sama
      pushEvent(st, { kind: 'shot', bid: b.id, type: b.type, x: b.x, y: b.y, tx: t.x, ty: t.y, crit: roll.crit, dull: roll.dull });
      pushEvent(st, { kind: 'nuke', x: t.x, y: t.y, crit: roll.crit, dull: roll.dull });
      if (spec.splash) {
        for (const m of st.monsters) {
          if (!m.dead && Math.hypot(m.x - t.x, m.y - t.y) <= spec.splash) damageMonster(st, m, dmg, b.seat, roll);
        }
      } else damageMonster(st, t, dmg, b.seat, roll);
      continue;
    }
    b.coolMs -= dtMs;
    if (b.coolMs > 0) continue;
    if (!targets.length) { b.coolMs = 80; continue; }
    const t = targets[0];
    const rate = spec.rate * (overdrive && b.role === 'dps' ? 2 : 1)
      * (st.timeMs < (b.webUntilMs || 0) ? 0.55 : 1);
    b.coolMs = 1000 / rate;
    b.lastShotMs = st.timeMs;
    const ttl = spec.melee ? 120 : b.type === 'archer' ? 300 : 340;
    if (!spec.melee) st.projectiles.push({ id: nextId++, x: b.x, y: b.y, tx: t.x, ty: t.y, type: b.type, ttlMs: ttl, ttlTotal: ttl });
    const roll = rollAttack();
    pushEvent(st, { kind: 'shot', bid: b.id, type: b.type, x: b.x, y: b.y, tx: t.x, ty: t.y, crit: roll.crit, dull: roll.dull });
    if (spec.slow && !(st.timeMs < t.slowUntilMs && t.slowFactor < 1 - spec.slow)) { t.slowUntilMs = st.timeMs + 1800; t.slowFactor = 1 - spec.slow; }
    if (spec.weaken) { t.weakenUntilMs = st.timeMs + 2500; t.vulnUntilMs = st.timeMs + 2500; }
    damageMonster(st, t, dmg, b.seat, roll);
  }
  for (const p of st.projectiles) p.ttlMs -= dtMs;
  st.projectiles = st.projectiles.filter((p) => p.ttlMs > 0);
  st.monsters = st.monsters.filter((m) => !m.dead);
  // Wave / game end.
  if (st.gateHp <= 0) {
    st.over = true; st.won = false; st.phase = 'over';
    pushLog(st, '🏚️ Gate hancur di gelombang ' + st.wave + '!');
    setPhaseBanner(st, 'lose', st.wave, '🏚️ GUILD HANCUR', 'Tim kalah di Wave ' + st.wave);
  } else if (!st.spawnQueue.length && st.monsters.length === 0) {
    const bonus = 45 + st.wave * 12; // per role (Sensei 2026-12-29: gold lebih banyak, lebih cepat naik level)
    st.gold = st.gold.map((g) => g + bonus);
    expireOneWaveHeroes(st); // charger 1 wave hilang, tanpa refund
    pushLog(st, '✅ Gelombang ' + st.wave + ' bersih! Bonus ' + bonus + ' gold tiap role.');
    if (st.wave >= st.maxWave) {
      st.over = true; st.won = true; st.phase = 'over';
      pushLog(st, '🏆 Semua gelombang ditahan! Tim menang!');
      setPhaseBanner(st, 'win', st.wave, '🏆 MENANG!', 'Semua 15 wave ditahan — Gate selamat!');
    } else {
      st.phase = 'build';
      // Warrior/Assassin sudah hilang di akhir wave (Sensei 21:23);
      // hero biasa tidak pernah bergeser dari petaknya.
      for (const b of st.buildings) b.charging = false;
      st.buildEndsInMs = buildTimeForWave(st.wave + 1);
      st.buildTotalMs = st.buildEndsInMs;
      st.deployUsed = st.roles.map(() => 0);
      setPhaseBanner(st, 'clear', st.wave, '✅ WAVE ' + st.wave + ' SELESAI!',
        '🔨 Fase Building Wave ' + (st.wave + 1) + ' · ' + Math.round(st.buildTotalMs / 1000) + ' detik');
    }
  }
  return st;
}
function toClient(st, seat) {
  return {
    cols: st.cols, rows: st.rows, roles: st.roles, myRole: st.roles[seat] || null,
    phase: st.phase, wave: st.wave, maxWave: st.maxWave,
    gold: Math.floor(st.gold[seat] || 0), goldAll: st.gold.map((g) => Math.floor(g)), gateHp: st.gateHp, gateMax: st.gateMax,
    buildEndsInMs: Math.max(0, Math.round(st.buildEndsInMs)), buildTotalMs: st.buildTotalMs || buildTimeForWave(st.wave + 1),
    waveElapsedMs: Math.round(st.waveElapsedMs || 0), waveTotal: st.waveTotal || 0, phaseBanner: st.phaseBanner || null, readySeats: (st.readySeats || []).slice(),
    obstacles: st.obstacles,
    buildings: st.buildings.map((b) => ({ id: b.id, type: b.type, role: b.role, seat: b.seat, x: b.x, y: b.y, level: b.level, hp: Math.max(0, Math.round(b.hp)), maxHp: Math.round(b.maxHp), castPct: b.castPct || 0, moveCooldownMs: Math.max(0, Math.round((b.moveReadyAtMs || 0) - st.timeMs)), webbed: st.timeMs < (b.webUntilMs || 0), healRadius: BUILDINGS[b.type].healAura ? healRadiusForLevel(b.level) : 0, healing: !!b.healing, charging: !!b.charging, surging: !!(BUILDINGS[b.type].castMs && st.timeMs < (st.surgeUntilMs || 0)), healed: st.timeMs - (b.lastHealMs || -9999) < 400, hit: st.timeMs - (b.lastHitMs || -9999) < 220, aimDeg: b.aimDeg == null ? -90 : b.aimDeg, firing: st.timeMs - (b.lastShotMs || -9999) < 300 })),
    monsters: st.monsters.map((m) => ({
      id: m.id, type: m.type, size: m.size || 1, color: m.color || null, x: +m.x.toFixed(2), y: +m.y.toFixed(2),
      hp: Math.max(0, Math.round(m.hp)), maxHp: m.maxHp, flying: m.flying,
      slowed: st.timeMs < m.slowUntilMs, attacking: !!m.attackingId,
      revived: !!m.revived, immuneMelee: !!m.immuneMelee, zigzag: !!m.zigzag,
    })),
    projectiles: st.projectiles.map((p) => ({ id: p.id, x: p.x, y: p.y, tx: p.tx, ty: p.ty, type: p.type, ttlMs: p.ttlMs, ttlTotal: p.ttlTotal || 220 })),
    skills: st.skills.map((s, i) => ({ role: st.roles[i], name: SKILLS[st.roles[i]].name, readyInMs: Math.round(s.readyInMs) })),
    catalog: BUILDINGS, skillCatalog: SKILLS, zones: ZONES,
    deployQuota: DEPLOY_QUOTA, deployCap: DEPLOY_CAP, maxLevel: MAX_LEVEL,
    upgradeCosts: Object.fromEntries(Object.keys(BUILDINGS).map((t) => [t, BUILDINGS[t].noLevel ? [] : UPGRADE_COST_MUL.map((_, i) => upgradeCost(t, i + 1))])),
    warningColumns: waveComposition(Math.min(15, st.wave + (st.phase === 'build' ? 1 : 0))).lines,
    warningWave: Math.min(15, st.wave + (st.phase === 'build' ? 1 : 0)),
    deployUsed: st.deployUsed.slice(),
    builderBonus: {
      goldPerSec: +(st.buildings.filter((b) => BUILDINGS[b.type].income)
        .reduce((a, b) => a + BUILDINGS[b.type].income * b.level, 0)).toFixed(2),
      forges: st.buildings.filter((b) => b.type === 'blacksmith').length,
      labs: st.buildings.filter((b) => b.type === 'alchemist').length,
    },
    deployedCount: st.roles.map((r, i) => st.buildings.filter((b) => b.seat === i).length),
    nextWave: (() => { const counts = {};
      for (const m of waveComposition(Math.min(15, st.wave + 1)).list) counts[m.type] = (counts[m.type] || 0) + 1;
      return Object.entries(counts).map(([type, count]) => ({ type, count })); })(),
    kills: st.kills, leaked: st.leaked, log: st.log.slice(-8),
    events: st.events, over: st.over, won: st.won,
    frozen: st.timeMs < st.freezeUntilMs,
  };
}
module.exports = {
  COLS, ROWS, ROLES, ZONES, BUILDINGS, SKILLS, MONSTERS, BOSS_HP, DEPLOY_QUOTA, DEPLOY_CAP, START_GOLD, OBSTACLE_LAYOUTS,
  zoneOfRow, bossSizeForWave, bossColorForWave, hasRoute, allLanesOpen, findPath, waveComposition,
  newGame, buildTimeForWave, rollAttack, deploy, upgrade, sell, move, startWave, useSkill, botAct, tick, toClient, MAX_LEVEL, ACTIVE_LINES, upgradeCost, levelMul, spawnMonster, healRadiusForLevel,
};
