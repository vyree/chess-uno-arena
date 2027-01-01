'use strict';
const test = require('node:test');
const assert = require('node:assert');
const td = require('../game/tower');

const ROLES = ['dps', 'defense', 'builder', 'nuker'];

test('grid 7x14 dan zona sesuai keputusan Sensei', () => {
  assert.strictEqual(td.COLS, 7);
  assert.strictEqual(td.ROWS, 14);
  // Sensei 2026-12-29 23:29: rear 2, mid 2, front 2, white 2,
  // selebihnya monster (6 baris). Dari atas: Monster 0-5,
  // White 6-7, Front 8-9, Mid 10-11, Rear 12-13.
  const expect = ['monster','monster','monster','monster','monster','monster',
    'white','white','front','front','mid','mid','rear','rear'];
  for (let y = 0; y < 14; y++) assert.strictEqual(td.zoneOfRow(y).id, expect[y], 'baris ' + y);
  assert.deepStrictEqual(td.zoneOfRow(8).roles.sort(), ['defense', 'dps']);
  assert.deepStrictEqual(td.zoneOfRow(10).roles.sort(), ['defense', 'dps', 'nuker']);
  assert.deepStrictEqual(td.zoneOfRow(12).roles, ['builder']);
  assert.deepStrictEqual(td.zoneOfRow(6).roles, []);
  assert.deepStrictEqual(td.zoneOfRow(0).roles, []);
});

test('white zone: deploy KHUSUS Warrior+Assassin, hero lain ditolak (Sensei 18:58)', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  assert.deepStrictEqual(td.zoneOfRow(6).roles, []);
  assert.deepStrictEqual(td.zoneOfRow(7).roles, []);
  // Hero lain deploy ke White Zone -> ditolak, gold utuh
  for (const [seat, type] of [[0,'archer'],[1,'paladin'],[2,'blacksmith'],[3,'mage']]) {
    const r = td.deploy(st, seat, type, seat + 1, 6);
    assert.strictEqual(r.ok, false, type + ' di white zone ditolak');
    assert.match(r.error, /White Zone khusus deploy Warrior & Assassin/);
  }
  assert.strictEqual(st.buildings.length, 0);
  assert.deepStrictEqual(st.gold, [9999,9999,9999,9999], 'gold utuh');
  // Warrior+Assassin HANYA White Zone: Front/Support/Rear/Monster ditolak
  for (const y of [2, 5, 8, 10, 12]) {
    const r = td.deploy(st, 0, 'warrior', 3, y);
    assert.strictEqual(r.ok, false, 'warrior y=' + y + ' ditolak');
    assert.match(r.error, /Warrior hanya bisa deploy di White Zone/);
    const r2 = td.deploy(st, 3, 'assassin_hero', 3, y);
    assert.strictEqual(r2.ok, false, 'assassin y=' + y + ' ditolak');
    assert.match(r2.error, /Assassin hanya bisa deploy di White Zone/);
  }
  // Di White Zone berhasil, termasuk numpuk overlay petak sama
  assert.strictEqual(td.deploy(st, 0, 'warrior', 3, 6).ok, true, 'warrior White Zone sah');
  assert.strictEqual(td.deploy(st, 3, 'assassin_hero', 3, 6).ok, true, 'assassin numpuk overlay petak warrior di White Zone');
  assert.strictEqual(td.deploy(st, 2, 'blacksmith', 5, 12).ok, true, 'Rear Zone sah');
  st.deployUsed[3] = 0;
  assert.strictEqual(td.deploy(st, 3, 'mage', 3, 10).ok, true, 'Mid Zone sah');
  assert.deepStrictEqual(st.obstacles, []);
});

test('deploy: hanya role pemilik item (negative control)', () => {
  const st = td.newGame(ROLES);
  // Defense (seat 1) mencoba deploy item DPS -> ditolak
  assert.strictEqual(td.deploy(st, 1, 'warrior', 3, 6).ok, false);
  // DPS deploy Warrior khusus White Zone -> ok; di Front -> ditolak
  assert.strictEqual(td.deploy(st, 0, 'warrior', 3, 6).ok, true);
  st.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st, 0, 'warrior', 4, 8).ok, false);
  // Builder di Front Zone -> zona tidak available; di Rear Zone -> ok
  assert.strictEqual(td.deploy(st, 2, 'blacksmith', 0, 8).ok, false);
  assert.strictEqual(td.deploy(st, 2, 'blacksmith', 0, 12).ok, true);
  // Builder di Mid Zone -> ditolak
  assert.strictEqual(td.deploy(st, 2, 'alchemist', 0, 10).ok, false);
  // Nuker di Mid Zone -> ok; Nuker di Front Zone -> ditolak
  assert.strictEqual(td.deploy(st, 3, 'mage', 3, 10).ok, true);
  assert.strictEqual(td.deploy(st, 3, 'mage', 3, 8).ok, false);
  // Defense di Rear Zone -> ditolak (Rear khusus Building/Builder)
  st.gold = [9999,9999,9999,9999];
  assert.strictEqual(td.deploy(st, 1, 'paladin', 6, 13).ok, false);
  // DPS tidak boleh di Rear Zone; Defense boleh Front+Support
  assert.strictEqual(td.deploy(st, 0, 'warrior', 5, 12).ok, false);
  assert.strictEqual(td.deploy(st, 1, 'paladin', 3, 8).ok, true);
  assert.strictEqual(td.deploy(st, 1, 'enchanter', 2, 10).ok, true);
});

test('deploy ditolak: petak terisi, obstacle sistem, gold kurang, luar papan', () => {
  const st = td.newGame(ROLES);
  assert.strictEqual(td.deploy(st, 1, 'paladin', 3, 8).ok, true);
  assert.strictEqual(td.deploy(st, 0, 'archer', 3, 8).ok, false); // terisi
  assert.strictEqual(td.deploy(st, 1, 'enchanter', 0, 2).ok, false); // monster zone
  assert.strictEqual(td.deploy(st, 0, 'warrior', 9, 6).ok, false); // luar papan
  st.gold = [10,10,10,10];
  assert.strictEqual(td.deploy(st, 0, 'warrior', 0, 6).ok, false); // gold
});

test('cap maksimal 5 item per role semua role, ke-6 ditolak (negative control)', () => {
  assert.deepStrictEqual(td.DEPLOY_CAP, { dps: 5, defense: 5, builder: 5, nuker: 5 });
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  const spots = { 0: ['archer', [[0,9],[1,9],[2,9],[3,9],[4,9],[5,9]]],
    1: ['paladin', [[0,8],[1,8],[2,8],[3,8],[4,8],[5,8]]],
    2: ['blacksmith', [[0,12],[1,12],[2,12],[3,12],[4,12],[5,12]]],
    3: ['mage', [[0,10],[1,10],[2,10],[3,10],[4,10],[5,10]]] };
  for (const seat of [0,1,2,3]) {
    const [type, cells] = spots[seat];
    for (let i = 0; i < 5; i++) { st.deployUsed[seat] = 0; assert.strictEqual(td.deploy(st, seat, type, cells[i][0], cells[i][1]).ok, true, type + ' ' + i); }
    st.deployUsed[seat] = 0;
    const sixth = td.deploy(st, seat, type, cells[5][0], cells[5][1]);
    assert.strictEqual(sixth.ok, false, type + ' ke-6 ditolak');
    assert.match(sixth.error, /Batas maksimal 5/);
  }
});

test('upgrade/sell hanya pemilik, refund 70%', () => {
  const st = td.newGame(ROLES);
  const r = td.deploy(st, 0, 'archer', 3, 10);
  assert.strictEqual(td.upgrade(st, 1, r.building.id).ok, false);
  st.gold = [9999,9999,9999,9999];
  assert.strictEqual(td.upgrade(st, 0, r.building.id).ok, true);
  assert.strictEqual(td.sell(st, 1, r.building.id).ok, false);
  const goldBefore = st.gold[0];
  const s = td.sell(st, 0, r.building.id);
  assert.strictEqual(s.ok, true);
  assert.strictEqual(st.gold[0], goldBefore + s.refund);
});

test('gelombang: boss di 5/10/15, fase build -> wave -> build', () => {
  for (const w of [5, 10, 15]) {
    assert.ok(td.waveComposition(w).list.some((m) => m.type === 'boss'), 'boss wave ' + w);
  }
  const st = td.newGame(ROLES);
  assert.strictEqual(st.phase, 'build');
  assert.strictEqual(td.startWave(st).ok, true);
  assert.strictEqual(st.wave, 1);
  // Simulasikan sampai gelombang 1 selesai tanpa bangunan: monster bocor, gate berkurang.
  for (let i = 0; i < 3000 && st.phase === 'wave'; i++) td.tick(st, 100);
  assert.strictEqual(st.phase, 'build');
  assert.ok(st.leaked > 0);
  assert.ok(st.gateHp < st.gateMax);
});

test('monster jalan lurus sampai gate, tidak stuck', () => {
  const st = td.newGame(ROLES);
  td.startWave(st);
  let guard = 0;
  while (st.phase === 'wave' && guard++ < 5000) td.tick(st, 100);
  assert.strictEqual(st.monsters.length, 0);
  assert.strictEqual(st.phase, 'build');
});

test('simulasi bot 4 role: game berjalan, tidak crash, ada kill', () => {
  const st = td.newGame(ROLES);
  let guard = 0;
  while (!st.over && guard++ < 20000) {
    if (guard % 10 === 0) for (let seat = 0; seat < 4; seat++) td.botAct(st, seat);
    if (st.phase === 'build' && guard % 50 === 0) td.startWave(st);
    td.tick(st, 100);
  }
  assert.ok(st.kills > 20, 'kills=' + st.kills);
  assert.ok(st.wave >= 3, 'wave=' + st.wave);
});

test('skill per role + cooldown', () => {
  const st = td.newGame(ROLES);
  td.startWave(st); // skill hanya saat wave (hardening 2027-01-01)
  assert.strictEqual(td.useSkill(st, 0).ok, true); // Overdrive
  assert.strictEqual(td.useSkill(st, 0).ok, false); // cooldown
  assert.strictEqual(td.useSkill(st, 1).ok, true); // Freeze
  const goldBefore = st.gold[0];
  assert.strictEqual(td.useSkill(st, 2).ok, true); // Gold Rush
  assert.ok(st.gold[2] > 0);
  assert.strictEqual(td.useSkill(st, 3).ok, false); // nuke tanpa monster
});

test('toClient tidak membocorkan state internal', () => {
  const st = td.newGame(ROLES);
  const c = td.toClient(st, 0);
  assert.strictEqual(c.myRole, 'dps');
  assert.strictEqual(c.cols, 7);
  assert.ok(!('spawnQueue' in c));
});

test('kecepatan monster diperlambat (playtest Sensei): urutan fox tercepat, boss terlambat', () => {
  assert.ok(td.MONSTERS.fox.speed > td.MONSTERS.bat.speed);
  assert.ok(td.MONSTERS.bat.speed > td.MONSTERS.slime.speed);
  assert.ok(td.MONSTERS.slime.speed > td.MONSTERS.tank.speed);
  assert.ok(td.MONSTERS.tank.speed > td.MONSTERS.boss.speed);
  // Semua di bawah kecepatan lama (slime .55, fox 1.15, boss .26).
  assert.ok(td.MONSTERS.slime.speed < 0.55 && td.MONSTERS.fox.speed < 1.15 && td.MONSTERS.boss.speed < 0.26);
});

test('asset tiap tipe monster/bangunan ada filenya (regresi slime.webp 404)', () => {
  const fs = require('fs');
  const path = require('path');
  const asset = { slime: 'slime_g', wall: 'wall_h' };
  for (const type of [...Object.keys(td.MONSTERS), ...Object.keys(td.BUILDINGS), 'core', 'field-guild-town-p1']) {
    const file = path.join(__dirname, '..', 'public', 'assets', 'tower', (asset[type] || type) + '.webp');
    assert.ok(fs.existsSync(file), 'asset hilang: ' + file);
  }
});

test('aim turret mengikuti target + event shot/hit terbit', () => {
  const st = td.newGame(ROLES);
  st.gold = [9999,9999,9999,9999];
  td.deploy(st, 0, 'warrior', td.waveComposition(1).lines[0], 6); // White Zone kolom garis merah wave 1
  td.startWave(st);
  let sawShot = false; let sawHit = false; let aimUp = false;
  for (let i = 0; i < 600 && !(sawShot && sawHit); i++) {
    td.tick(st, 100);
    for (const ev of st.events) {
      if (ev.kind === 'shot') sawShot = true;
      if (ev.kind === 'hit') sawHit = true;
    }
    const b = st.buildings[0];
    if (b.aimDeg != null && b.aimDeg < -20 && b.aimDeg > -160) aimUp = true;
  }
  assert.ok(sawShot && sawHit && aimUp, `shot=${sawShot} hit=${sawHit} aimUp=${aimUp}`);
  const client = td.toClient(st, 0);
  assert.ok('aimDeg' in client.buildings[0]);
});

test('kurva gelombang bertahap: wave 1 sedikit, naik terus, boss 5/10/15', () => {
  const counts = [];
  for (let w = 1; w <= 15; w++) counts.push(td.waveComposition(w).list.length);
  assert.strictEqual(counts[0], 6);
  assert.ok(counts[0] < counts[4] && counts[4] < counts[9] && counts[9] < counts[14],
    'naik bertahap: ' + counts.join(','));
  assert.ok(counts[13] > counts[10] && counts[10] > counts[6]);
  for (const w of [5, 10, 15]) assert.strictEqual(td.waveComposition(w).list.filter((m) => m.type === 'boss').length, 1);
  // Tipe dikenalkan satu-satu.
  const typesAt = (w) => new Set(td.waveComposition(w).list.map((m) => m.type));
  assert.deepStrictEqual([...typesAt(1)], ['slime']);
  assert.ok(!typesAt(3).has('fox') && typesAt(4).has('fox'));
  assert.ok(!typesAt(5).has('bat') && typesAt(6).has('bat'));
  assert.ok(!typesAt(6).has('tank') && typesAt(7).has('tank'));
  assert.ok(!typesAt(7).has('healer') && typesAt(8).has('healer'));
  assert.ok(td.waveComposition(15).hpMul > td.waveComposition(1).hpMul * 5);
});

test('kuota deploy per wave per role + cap total (negative control)', () => {
  const st = td.newGame(ROLES);
  st.gold = [99999,99999,99999,99999];
  // DPS kuota 2/wave: deploy ke-3 ditolak, kuota role lain utuh.
  assert.strictEqual(td.deploy(st, 0, 'warrior', 0, 6).ok, true);
  assert.strictEqual(td.deploy(st, 0, 'archer', 1, 10).ok, true);
  const over = td.deploy(st, 0, 'archer', 2, 10);
  assert.strictEqual(over.ok, false); assert.match(over.error, /Kuota/);
  assert.strictEqual(td.deploy(st, 1, 'enchanter', 3, 10).ok, true);
  // Builder kuota 1/wave.
  assert.strictEqual(td.deploy(st, 2, 'blacksmith', 0, 12).ok, true);
  assert.strictEqual(td.deploy(st, 2, 'blacksmith', 1, 12).ok, false);
  // Cap total 5: reset kuota manual, penuhi cap DPS lalu ke-6 ditolak; jual -> bisa lagi.
  st.deployUsed = [0, 0, 0, 0];
  for (const [x, y] of [[2,9],[3,9],[5,9]]) { st.deployUsed[0] = 0; assert.strictEqual(td.deploy(st, 0, 'archer', x, y).ok, true); }
  st.deployUsed[0] = 0;
  const capHit = td.deploy(st, 0, 'archer', 4, 10);
  assert.strictEqual(capHit.ok, false); assert.match(capHit.error, /Batas maksimal/);
  const mine = st.buildings.find((b) => b.seat === 0);
  assert.strictEqual(td.sell(st, 0, mine.id).ok, true);
  assert.strictEqual(td.deploy(st, 0, 'archer', 4, 10).ok, true);
  // Upgrade tidak kena kuota/cap.
  st.deployUsed[0] = 99;
  assert.strictEqual(td.upgrade(st, 0, st.buildings.find((b) => b.seat === 0 && b.type === 'archer').id).ok, true);
});

test('gold masing-masing role: deploy potong gold sendiri, bounty terbagi', () => {
  const st = td.newGame(ROLES);
  const before = st.gold.slice();
  assert.strictEqual(td.deploy(st, 0, 'warrior', td.waveComposition(1).lines[0], 6).ok, true);
  assert.strictEqual(st.gold[0], before[0] - 50); // Warrior 50G (Sensei 2026-12-30 17:05: HP450, kompensasi harga)
  assert.deepStrictEqual(st.gold.slice(1), before.slice(1));
  st.gold[3] = 10;
  assert.strictEqual(td.deploy(st, 3, 'mage', 3, 10).ok, false); // gold nuker kurang
  // Bounty: bunuh monster lewat turret DPS, semua role dapat bagian, DPS terbesar.
  st.gold = [9999, 9999, 9999, 9999];
  td.startWave(st);
  const g0 = st.gold.slice();
  let guard = 0;
  while (st.kills === 0 && guard++ < 2000) td.tick(st, 100);
  assert.ok(st.kills > 0);
  const gains = st.gold.map((g, i) => g - g0[i]);
  assert.ok(gains.every((g) => g > 0), 'semua role dapat bounty: ' + gains);
});

test('unit hero Sensei: katalog 10 unit (Healer+Assassin), HP/cast sesuai karakter', () => {
  assert.deepStrictEqual(Object.keys(td.BUILDINGS).sort(),
    ['alchemist','archer','assassin_hero','blacksmith','enchanter','healer_hero','mage','paladin','sorcerer','warrior']);
  assert.strictEqual(td.BUILDINGS.warrior.hp, 450, 'HP Warrior 450 (Sensei 2026-12-30 17:05)');
  assert.strictEqual(td.BUILDINGS.assassin_hero.hp, 400, 'HP Assassin 400 (Sensei 2026-12-30 17:05)');
  assert.strictEqual(td.BUILDINGS.warrior.cost, 50, 'kompensasi harga Warrior 50G');
  assert.strictEqual(td.BUILDINGS.assassin_hero.cost, 90, 'kompensasi harga Assassin 90G');
  assert.ok(td.BUILDINGS.archer.range > 3, 'archer jarak jauh');
  assert.strictEqual(td.BUILDINGS.warrior.melee, true);
  assert.ok(td.BUILDINGS.mage.castMs > 0 && td.BUILDINGS.sorcerer.castMs > td.BUILDINGS.mage.castMs,
    'sorcerer cast lebih lambat dari mage');
  assert.ok(td.BUILDINGS.sorcerer.splash > 0, 'sorcerer AoE');
  assert.strictEqual(td.BUILDINGS.mage.bossFirst, true);
});

test('monster menyerang unit di dekatnya, unit bisa tumbang', () => {
  const st = td.newGame(ROLES);
  st.gold = [9999,9999,9999,9999];
  const r = td.deploy(st, 0, 'archer', 3, 8);
  assert.strictEqual(r.ok, true);
  r.building.hp = 5;
  st.phase = 'wave'; st.wave = 1;
  st.monsters.push({ id: 999001, type: 'slime', x: 3, y: 7.4, hp: 9999, maxHp: 9999,
    speed: 0.34, bounty: 8, leak: 20, armor: 0, atk: 14, flying: false, heal: 0,
    slowUntilMs: 0, slowFactor: 1, path: [[3,8],[3,13]], pathIdx: 0, lane: 3 });
  for (let i = 0; i < 40 && st.buildings.length; i++) td.tick(st, 100);
  assert.strictEqual(st.buildings.length, 0, 'archer tipis tumbang diserang monster');
});

test('mage casting 0-100% lalu burst, sorcerer lebih lambat', () => {
  const st = td.newGame(ROLES);
  st.gold = [9999,9999,9999,9999];
  const mage = td.deploy(st, 3, 'mage', 3, 10).building;
  st.phase = 'wave'; st.wave = 5;
  st.monsters.push({ id: 999002, type: 'boss', x: 3, y: 8, hp: 9000, maxHp: 9000,
    speed: 0, bounty: 400, leak: 250, armor: 3, atk: 0, flying: false, heal: 0,
    slowUntilMs: 0, slowFactor: 1, path: [[3,13]], pathIdx: 0, lane: 3 });
  td.tick(st, 3500);
  assert.ok(mage.castPct >= 45 && mage.castPct <= 55, 'cast ~50%: ' + mage.castPct);
  const hpBefore = st.monsters[0].hp;
  td.tick(st, 3600);
  assert.ok(st.monsters[0].hp < hpBefore - 300, 'burst mage kena boss');
});

test('monster baru variatif: 8 tipe, dikenalkan bertahap, boss tetap 5/10/15', () => {
  for (const t of ['goblin','kobold','orc','skeleton','wolf','spider','ghost','troll']) {
    assert.ok(td.MONSTERS[t], 'monster ' + t);
  }
  const firstWave = (type) => { for (let w = 1; w <= 15; w++) if (td.waveComposition(w).list.some((m) => m.type === type)) return w; return 0; };
  assert.strictEqual(firstWave('goblin'), 2);
  assert.strictEqual(firstWave('kobold'), 4);
  assert.strictEqual(firstWave('spider'), 6);
  assert.strictEqual(firstWave('orc'), 7);
  assert.strictEqual(firstWave('skeleton'), 8);
  assert.strictEqual(firstWave('wolf'), 9);
  assert.strictEqual(firstWave('ghost'), 11);
  assert.strictEqual(firstWave('troll'), 12);
  assert.ok(td.MONSTERS.wolf.speed > td.MONSTERS.fox.speed, 'wolf tercepat');
  assert.ok(td.MONSTERS.orc.hp > td.MONSTERS.skeleton.hp * 3, 'orc mini-tank');
  const c = td.toClient(td.newGame(ROLES), 0);
  assert.ok(Array.isArray(c.nextWave) && c.nextWave[0].type === 'slime', 'preview wave berikutnya');
});

function tdSpawnAt(st, type, x, y) {
  st.phase = 'wave'; st.spawnQueue = [];
  // spawnMonster internal tidak diekspor: pakai wave lalu ganti tipe.
  td.startWave; // no-op reference
  const m = { id: 900000 + Math.floor(Math.random() * 99999), type, x, y,
    hp: td.MONSTERS[type].hp, maxHp: td.MONSTERS[type].hp, speed: td.MONSTERS[type].speed,
    bounty: td.MONSTERS[type].bounty, leak: td.MONSTERS[type].leak, armor: td.MONSTERS[type].armor || 0,
    flying: !!td.MONSTERS[type].flying, heal: 0, atk: td.MONSTERS[type].atk || 0,
    zigzag: !!td.MONSTERS[type].zigzag, buildingBonus: td.MONSTERS[type].buildingBonus || 0,
    revive: td.MONSTERS[type].revive || 0, leap: !!td.MONSTERS[type].leap, web: !!td.MONSTERS[type].web,
    immuneMelee: !!td.MONSTERS[type].immuneMelee, regen: td.MONSTERS[type].regen || 0,
    revived: false, slowUntilMs: 0, slowFactor: 1,
    path: Array.from({ length: 14 - Math.floor(y) }, (_, i) => [Math.round(x), Math.floor(y) + i]),
    pathIdx: 1, lane: Math.round(x) };
  st.monsters.push(m);
  return m;
}

test('skeleton bangkit sekali, kedua kali mati beneran (negative control)', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  td.deploy(st, 0, 'archer', 3, 10);
  const m = tdSpawnAt(st, 'skeleton', 3, 7); m.hp = 10; m.speed = 0;
  for (let i = 0; i < 200 && !m.revived; i++) td.tick(st, 100);
  assert.ok(m.revived && !m.dead && m.hp > 0, 'bangkit dengan HP kecil');
  assert.strictEqual(st.kills, 0, 'belum ada bounty/kill saat bangkit');
  m.hp = 5;
  for (let i = 0; i < 200 && st.monsters.includes(m); i++) td.tick(st, 100);
  assert.ok(!st.monsters.includes(m) && st.kills === 1, 'mati kedua = kill');
});

test('ghost kebal melee Warrior, kena Archer (negative control)', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  td.deploy(st, 0, 'warrior', 3, 6);
  const g = tdSpawnAt(st, 'ghost', 3, 6.2); g.speed = 0; g.atk = 0;
  for (let i = 0; i < 30; i++) td.tick(st, 100);
  assert.strictEqual(g.hp, g.maxHp, 'Warrior tidak bisa memukul ghost');
  st.phase = 'build'; // deploy hanya fase building (formasi terkunci saat battle)
  assert.strictEqual(td.deploy(st, 0, 'archer', 2, 8).ok, true);
  st.phase = 'wave';
  for (let i = 0; i < 100 && g.hp >= g.maxHp; i++) td.tick(st, 100);
  assert.ok(g.hp < g.maxHp, 'Archer bisa menembak ghost');
});

test('wolf melompati tank penghalang di jalurnya, lalu menyerang unit tipis di jalur sama', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  const w = td.deploy(st, 0, 'warrior', 3, 6).building;
  const arc = td.deploy(st, 0, 'archer', 3, 8).building;
  const wolf = tdSpawnAt(st, 'wolf', 3, 4.2); wolf.hp = 99999; wolf.maxHp = 99999;
  for (let i = 0; i < 100 && wolf.y <= 5.05; i++) td.tick(st, 100);
  assert.ok(wolf.y > 5.05, 'wolf melewati petak Warrior: y=' + wolf.y);
  assert.strictEqual(w.hp, w.maxHp, 'wolf melompati Warrior penghalang, tidak menyerangnya');
  assert.strictEqual(wolf.x, 3, 'wolf tetap di garis jalurnya');
  for (let i = 0; i < 60 && arc.hp >= arc.maxHp; i++) td.tick(st, 100);
  assert.ok(arc.hp < arc.maxHp, 'wolf berhenti menyerang Archer yang menghalangi jalur yang sama');
  const st2 = td.newGame(ROLES); st2.gold = [9999,9999,9999,9999];
  const forge = td.deploy(st2, 2, 'blacksmith', 3, 12).building;
  const kob = tdSpawnAt(st2, 'kobold', 3, 11.4); kob.speed = 0;
  const hp0 = forge.hp;
  for (let i = 0; i < 50; i++) td.tick(st2, 100);
  assert.ok(forge.hp < hp0 - 100, 'kobold damage besar ke building Builder penghalang jalurnya: ' + (hp0 - forge.hp));
});

test('monster hanya menyerang penghalang di garis jalannya, tidak berbelok (negative control)', () => {
  // Hero di petak sebelah jalur tidak didatangi/diserang; hero
  // penghalang tepat di jalur diserang sampai tumbang, lalu lanjut.
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  const side = td.deploy(st, 0, 'archer', 2, 10).building;
  const blocker = td.deploy(st, 0, 'warrior', 3, 6).building;
  blocker.hp = 30;
  const m = tdSpawnAt(st, 'orc', 3, 4.2); m.hp = 99999; m.maxHp = 99999;
  for (let i = 0; i < 200 && st.buildings.includes(blocker); i++) td.tick(st, 100);
  assert.ok(!st.buildings.includes(blocker), 'penghalang di jalur tumbang diserang');
  assert.strictEqual(side.hp, side.maxHp, 'hero sebelah jalur tidak diserang');
  assert.strictEqual(m.x, 3, 'monster tidak berbelok dari garis jalannya');
  const yAfter = m.y;
  for (let i = 0; i < 30; i++) td.tick(st, 100);
  assert.ok(m.y > yAfter + 0.5, 'monster lanjut jalan setelah penghalang tumbang');
  assert.strictEqual(side.hp, side.maxHp, 'hero sebelah jalur tetap aman saat monster lewat');

  // Paladin di luar jalur tidak menarik monster berbelok (taunt
  // hanya menahan lebih lama bila Paladin tepat di jalur).
  const st2 = td.newGame(ROLES); st2.gold = [9999,9999,9999,9999];
  const pal = td.deploy(st2, 1, 'paladin', 2, 8).building;
  const m2 = tdSpawnAt(st2, 'orc', 3, 6.2); m2.hp = 99999; m2.maxHp = 99999;
  for (let i = 0; i < 80; i++) td.tick(st2, 100);
  assert.strictEqual(pal.hp, pal.maxHp, 'Paladin luar jalur tidak diserang');
  assert.strictEqual(m2.x, 3, 'monster tidak berbelok ke Paladin');
  assert.ok(m2.y > 7.5 && !m2.attackingId, 'monster lanjut di jalurnya, tidak berhenti menyerang');

  // Kobold tidak berbelok ke Forge di luar jalur.
  const st3 = td.newGame(ROLES); st3.gold = [9999,9999,9999,9999];
  const forge = td.deploy(st3, 2, 'blacksmith', 2, 12).building;
  const kob = tdSpawnAt(st3, 'kobold', 3, 10.6); kob.hp = 99999; kob.maxHp = 99999;
  for (let i = 0; i < 200 && kob.y <= 12.4; i++) td.tick(st3, 100);
  assert.ok(kob.y > 12.4, 'kobold melewati baris Forge di jalurnya sendiri');
  assert.strictEqual(forge.hp, forge.maxHp, 'Forge luar jalur tidak didatangi kobold');
  assert.strictEqual(kob.x, 3, 'kobold tidak berbelok');

  // Monster terbang (ghost/bat) melayang di garisnya, tidak
  // berhenti menyerang hero penghalang sekalipun.
  for (const type of ['ghost', 'bat']) {
    const st4 = td.newGame(ROLES); st4.gold = [9999,9999,9999,9999];
    const arc = td.deploy(st4, 0, 'archer', 3, 10).building;
    const fly = tdSpawnAt(st4, type, 3, 5.2); fly.hp = 99999; fly.maxHp = 99999; fly.atk = 50;
    for (let i = 0; i < 80; i++) td.tick(st4, 100);
    assert.strictEqual(arc.hp, arc.maxHp, type + ' tidak menyerang hero');
    assert.ok(fly.y > 6.5 && fly.x === 3, type + ' lanjut melayang di garis jalannya');
  }
});

test('spider web memperlambat unit, troll regenerasi', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  const arc = td.deploy(st, 0, 'archer', 3, 10).building;
  const sp = tdSpawnAt(st, 'spider', 3, 9); sp.speed = 0; sp.atk = 0;
  td.tick(st, 100);
  assert.ok(st.timeMs < (arc.webUntilMs || 0), 'archer kena web');
  assert.strictEqual(td.toClient(st, 0).buildings[0].webbed, true);
  const tr = tdSpawnAt(st, 'troll', 0, 2); tr.speed = 0; tr.atk = 0; tr.hp = tr.maxHp / 2;
  for (let i = 0; i < 50; i++) td.tick(st, 100);
  assert.ok(tr.hp > tr.maxHp / 2, 'troll regen: ' + tr.hp);
});

test('line serangan bertahap: wave awal 1 line, naik sampai 5 (Sensei)', () => {
  assert.deepStrictEqual(td.ACTIVE_LINES, [1,1,2,2,2,3,3,3,3,4,4,4,5,5,5]);
  for (let w = 1; w <= 15; w++) {
    const comp = td.waveComposition(w);
    const ground = comp.list.filter((m) => !td.MONSTERS[m.type].flying && !td.MONSTERS[m.type].safeLane);
    const groundLines = new Set(ground.map((m) => m.lane));
    assert.ok(groundLines.size <= td.ACTIVE_LINES[w - 1], 'wave ' + w + ' line darat ' + groundLines.size);
    for (const m of ground) assert.ok(m.lane >= 1 && m.lane <= 5, 'monster darat hanya 5 kolom tengah');
    for (const m of comp.list.filter((v) => td.MONSTERS[v.type].safeLane)) {
      assert.ok(m.lane === 0 || m.lane === 6, 'assassin di kolom aman');
    }
    for (const m of comp.list.filter((v) => td.MONSTERS[v.type].flying)) {
      if (w < 11) assert.ok(m.lane >= 1 && m.lane <= 5, 'terbang awal ikut line tengah');
      else assert.ok(m.lane >= 0 && m.lane <= 6, 'terbang akhir bisa kolom aman');
    }
  }
  assert.strictEqual(new Set(td.waveComposition(1).list.map((m) => m.lane)).size, 1, 'wave 1 tepat 1 line');
  assert.strictEqual(new Set(td.waveComposition(2).list.map((m) => m.lane)).size, 1, 'wave 2 tepat 1 line');
  // Garis merah warning = persis kolom spawn wave berikutnya.
  const st = td.newGame(ROLES);
  const c = td.toClient(st, 0);
  assert.deepStrictEqual(c.warningColumns, td.waveComposition(1).lines);
  assert.strictEqual(c.warningColumns.length, 1);
});

test('assassin spawn kolom aman + menyerang hero penghalang di zona aman', () => {
  assert.ok(td.MONSTERS.assassin.safeLane);
  const first = (() => { for (let w = 1; w <= 15; w++) if (td.waveComposition(w).list.some((m) => m.type === 'assassin')) return w; })();
  assert.strictEqual(first, 8);
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  const arc = td.deploy(st, 0, 'archer', 0, 10).building;
  const a = tdSpawnAt(st, 'assassin', 0, 5.2); a.hp = 99999; a.maxHp = 99999;
  for (let i = 0; i < 140 && arc.hp >= arc.maxHp; i++) td.tick(st, 100); // +hit diskret 0,5 dtk crit/dull
  assert.ok(arc.hp < arc.maxHp, 'assassin menyerang hero di zona aman');
  assert.strictEqual(a.x, 0, 'assassin lurus di kolom aman');
});

test('hero bisa dipindah: valid, invalid, terkunci saat battle (negative control)', () => {
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  const w = td.deploy(st, 0, 'warrior', 3, 6).building; // White Zone
  td.deploy(st, 3, 'assassin_hero', 4, 6);
  assert.strictEqual(td.move(st, 1, w.id, 2, 6).ok, false, 'hero orang lain');
  assert.strictEqual(td.move(st, 0, w.id, 4, 6).ok, true, 'warrior pindah overlay numpuk assassin di White Zone');
  assert.strictEqual(td.move(st, 0, w.id, 3, 6).ok, true, 'warrior balik ke petaknya');
  for (const y of [2, 8, 10, 12]) {
    const r = td.move(st, 0, w.id, 3, y);
    assert.strictEqual(r.ok, false, 'warrior pindah ke y=' + y + ' ditolak');
    assert.match(r.error, /Warrior hanya bisa dipindah ke White Zone/);
  }
  assert.strictEqual(td.move(st, 0, w.id, 9, 6).ok, false, 'luar papan');
  assert.deepStrictEqual([w.x, w.y], [3, 6], 'hero tidak berpindah oleh pindah invalid');
  // Hero biasa pindah ke White Zone tetap ditolak
  const arc = td.deploy(st, 0, 'archer', 2, 10).building;
  const mvWhite = td.move(st, 0, arc.id, 2, 6);
  assert.strictEqual(mvWhite.ok, false, 'archer pindah ke white zone ditolak');
  assert.match(mvWhite.error, /White Zone khusus Warrior & Assassin/);
  assert.deepStrictEqual([arc.x, arc.y], [2, 10]);
  const goldBefore = st.gold[0];
  assert.strictEqual(td.move(st, 0, w.id, 2, 7).ok, true, 'warrior pindah antar White Zone sah saat build');
  assert.deepStrictEqual([w.x, w.y], [2, 7]);
  assert.strictEqual(st.gold[0], goldBefore, 'pindah gratis');
  st.phase = 'wave';
  assert.strictEqual(td.move(st, 0, w.id, 1, 7).ok, false, 'pindah terkunci saat battle');
  st.timeMs += 10001;
  assert.strictEqual(td.move(st, 0, w.id, 1, 7).ok, false, 'tetap terkunci selama battle, bukan cooldown');
  st.phase = 'build';
  assert.strictEqual(td.move(st, 0, w.id, 1, 7).ok, true, 'fase building bisa pindah lagi');
});

test('level hero sampai 7, tidak bisa Lv8, stats naik (negative control)', () => {
  assert.strictEqual(td.MAX_LEVEL, 7);
  const st = td.newGame(ROLES); st.gold = [999999,9999,9999,9999];
  const w = td.deploy(st, 0, 'archer', 3, 10).building;
  const hp1 = w.maxHp;
  for (let lv = 2; lv <= 7; lv++) {
    const r = td.upgrade(st, 0, w.id);
    assert.strictEqual(r.ok, true, 'upgrade ke Lv' + lv);
    assert.strictEqual(w.level, lv);
  }
  assert.ok(w.maxHp > hp1 * 4, 'HP Lv7 jauh lebih tebal: ' + w.maxHp);
  assert.ok(td.levelMul(7).dmg > td.levelMul(5).dmg && td.levelMul(5).dmg > td.levelMul(1).dmg);
  const r8 = td.upgrade(st, 0, w.id);
  assert.strictEqual(r8.ok, false, 'Lv8 ditolak');
  assert.match(r8.error, /maksimum/);
  const c = td.toClient(st, 0);
  assert.strictEqual(c.maxLevel, 7);
  assert.strictEqual(c.upgradeCosts.archer.length, 6);
  assert.deepStrictEqual(c.upgradeCosts.warrior, [], 'warrior sekali pakai: tidak ada biaya upgrade');
  // Sell refund dari total investasi.
  const s = td.sell(st, 0, w.id);
  assert.ok(s.refund > 500, 'refund investasi Lv7: ' + s.refund);
});

test('formasi terkunci saat battle: deploy/pindah/upgrade/jual hanya fase building (Sensei)', () => {
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  const w = td.deploy(st, 0, 'warrior', 3, 6).building;
  assert.ok(w, 'deploy saat building berhasil');
  assert.strictEqual(td.startWave(st).ok, true);
  assert.strictEqual(st.phase, 'wave');
  const goldBefore = st.gold.slice();
  const stateBefore = JSON.stringify(st.buildings.map((b) => [b.id, b.x, b.y, b.level]));
  const usedBefore = st.deployUsed.slice();
  for (const [name, r] of [
    ['deploy', td.deploy(st, 0, 'archer', 2, 10)],
    ['pindah', td.move(st, 0, w.id, 2, 6)],
    ['upgrade', td.upgrade(st, 0, w.id)],
    ['jual', td.sell(st, 0, w.id)],
  ]) {
    assert.strictEqual(r.ok, false, name + ' saat battle ditolak');
    assert.match(r.error, /fase building/, name + ': pesan jelas');
    assert.match(r.error, /terkunci saat battle/, name + ': formasi terkunci');
  }
  assert.deepStrictEqual(st.gold, goldBefore, 'gold tidak berkurang/bertambah');
  assert.strictEqual(JSON.stringify(st.buildings.map((b) => [b.id, b.x, b.y, b.level])), stateBefore, 'state formasi utuh');
  assert.deepStrictEqual(st.deployUsed, usedBefore, 'kuota tidak terpakai');
  // Skill aktif tetap bisa saat battle (memang untuk battle).
  assert.strictEqual(td.useSkill(st, 0).ok, true, 'skill battle tetap jalan');
  // Bot tidak melakukan aksi formasi saat battle.
  const botBefore = JSON.stringify(st.buildings.map((b) => [b.id, b.x, b.y, b.level]));
  for (let seat = 0; seat < 4; seat++) td.botAct(st, seat);
  assert.strictEqual(JSON.stringify(st.buildings.map((b) => [b.id, b.x, b.y, b.level])), botBefore, 'bot tidak deploy/pindah/upgrade saat battle');
  // Kembali ke building: semua aksi boleh lagi.
  st.phase = 'build'; st.monsters = []; st.spawnQueue = [];
  assert.strictEqual(td.move(st, 0, w.id, 2, 6).ok, true, 'pindah saat building');
  const arcB = td.deploy(st, 0, 'archer', 4, 10).building;
  assert.strictEqual(td.upgrade(st, 0, arcB.id).ok, true, 'upgrade saat building');
  assert.strictEqual(td.sell(st, 0, w.id).ok, true, 'jual saat building');
});

test('ekonomi deras + HP monster tebal, atk monster TIDAK berubah (Sensei 2026-12-29)', () => {
  // ATK per tipe persis nilai lama — Sensei: "tebelin HP aja. atk monster jangan."
  const atkLama = { slime: 14, slime_p: 17, fox: 12, tank: 65, healer: 9, boss: 150,
    goblin: 10, kobold: 15, orc: 44, skeleton: 17, wolf: 23, spider: 12, ghost: 15,
    troll: 50, assassin: 38 };
  for (const [type, atk] of Object.entries(atkLama)) {
    assert.strictEqual(td.MONSTERS[type].atk, atk, 'atk ' + type + ' tetap ' + atk);
  }
  assert.strictEqual(td.MONSTERS.bat.atk, undefined, 'bat tetap tidak menyerang hero');
  // Bounty x2.4 dari lama, income Builder x3, boss HP x1.9.
  assert.strictEqual(td.MONSTERS.slime.bounty, 19);
  assert.strictEqual(td.MONSTERS.boss.bounty, 960);
  assert.strictEqual(td.MONSTERS.troll.bounty, 101);
  assert.strictEqual(td.BUILDINGS.blacksmith.income, 0.08);
  assert.strictEqual(td.BUILDINGS.alchemist.income, 0.06);
  assert.deepStrictEqual(td.BOSS_HP, { 5: 14000, 10: 42000, 15: 100000 });
  // Scaling HP 1.32^(wave-1) (naik dari 1.30: Monster Zone 6 baris Sensei 23:29): wave 15 jauh lebih tebal dari wave 1.
  assert.ok(Math.abs(td.waveComposition(15).hpMul - Math.pow(1.32, 14) * 0.88) < 1e-9, 'scaling HP 1.32 + perataan cliff w15 x0.88 (calculating 2026-12-30)');
  assert.ok(Math.abs(td.waveComposition(1).hpMul - 1) < 1e-9, 'wave 1 HP dasar');
  // Bonus wave baru 45+12/wave per role + Golden Forge 300/100.
  const st = td.newGame(['dps', 'defense', 'builder', 'nuker']);
  st.phase = 'wave'; st.wave = 3; st.spawnQueue = []; st.monsters = [];
  const goldBefore = st.gold.slice();
  td.tick(st, 100);
  assert.strictEqual(st.phase, 'build');
  st.gold.forEach((g, i) => assert.ok(Math.abs(g - goldBefore[i] - 81) < 0.01, 'bonus wave3 = 45+36=81'));
  const st2 = td.newGame(['dps', 'defense', 'builder', 'nuker']);
  const g2 = st2.gold.slice();
  assert.strictEqual(td.useSkill(st2, 2).ok, true, 'Golden Forge');
  assert.strictEqual(st2.gold[2] - g2[2], 300, 'Builder +300');
  assert.strictEqual(st2.gold[0] - g2[0], 100, 'rekan +100');
});

test('Healer hero Defense: harga termahal, heal radius 1/Lv5=2/Lv7=3, tidak heal diri', () => {
  const spec = td.BUILDINGS.healer_hero;
  assert.strictEqual(spec.role, 'defense');
  assert.ok(spec.cost > td.BUILDINGS.paladin.cost && spec.cost > td.BUILDINGS.enchanter.cost,
    'harga Healer paling mahal di Defense');
  assert.strictEqual(td.healRadiusForLevel(1), 1);
  assert.strictEqual(td.healRadiusForLevel(4), 1);
  assert.strictEqual(td.healRadiusForLevel(5), 2);
  assert.strictEqual(td.healRadiusForLevel(6), 2);
  assert.strictEqual(td.healRadiusForLevel(7), 3);
  const st = td.newGame(ROLES); st.gold = [99999, 99999, 99999, 99999];
  const healer = td.deploy(st, 1, 'healer_hero', 3, 11).building;
  const near = td.deploy(st, 1, 'paladin', 3, 10).building; // jarak 1 (Mid)
  const far = td.deploy(st, 0, 'archer', 3, 8).building; // jarak 3 (Front)
  healer.hp = 100; near.hp = 500; far.hp = 50;
  td.tick(st, 1000); // fase build: heal aura tetap jalan
  assert.ok(near.hp > 500, 'rekan radius 1 terheal: ' + near.hp);
  assert.strictEqual(far.hp, 50, 'rekan radius 3 belum terheal di Lv1');
  assert.strictEqual(healer.hp, 100, 'Healer tidak heal diri sendiri');
  // Naik ke Lv5 -> radius 2; far di jarak 3 masih di luar.
  while (healer.level < 5) assert.strictEqual(td.upgrade(st, 1, healer.id).ok, true);
  near.hp = 500; far.hp = 50;
  td.tick(st, 1000);
  assert.strictEqual(far.hp, 50, 'Lv5 radius 2 belum menjangkau jarak 3');
  // Lv7 -> radius 3 menjangkau far.
  while (healer.level < 7) assert.strictEqual(td.upgrade(st, 1, healer.id).ok, true);
  td.tick(st, 1000);
  assert.ok(far.hp > 50, 'Lv7 radius 3 mengheal rekan jarak 3: ' + far.hp);
  // toClient membawa healRadius untuk ring visual.
  const c = td.toClient(st, 1);
  assert.strictEqual(c.buildings.find((b) => b.type === 'healer_hero').healRadius, 3);
  // Pindah Healer ke Rear ditolak (zona tujuan divalidasi sama).
  assert.strictEqual(td.move(st, 1, healer.id, 3, 12).ok, false);
  assert.strictEqual(td.move(st, 1, healer.id, 4, 11).ok, true);
});

test('Assassin+Warrior menerjang maju di kolomnya, assassin lebih cepat, harga murah', () => {
  const a = td.BUILDINGS.assassin_hero; const w = td.BUILDINGS.warrior;
  assert.strictEqual(a.role, 'nuker');
  assert.ok(a.cost < td.BUILDINGS.mage.cost && a.cost < td.BUILDINGS.sorcerer.cost, 'assassin termurah di Nuker');
  assert.ok(w.cost < 120, 'warrior dimurahkan dari 120: ' + w.cost);
  assert.ok(a.chargeSpeed > w.chargeSpeed, 'assassin menerjang lebih cepat dari warrior');
  assert.ok(a.dmg > w.dmg && a.hp < w.hp, 'assassin serangan besar HP tipis, warrior tebal');
  const st = td.newGame(ROLES); st.gold = [99999, 99999, 99999, 99999];
  const war = td.deploy(st, 0, 'warrior', 2, 6).building; // White Zone
  const asn = td.deploy(st, 3, 'assassin_hero', 4, 6).building; // White Zone
  const healer = td.deploy(st, 1, 'healer_hero', 4, 10).building; // Healer Mid di belakang assassin
  while (healer.level < 7) td.upgrade(st, 1, healer.id); // radius heal 3
  td.startWave(st); st.spawnQueue = [];
  const dummy = td.spawnMonster(st, 'slime', 0); dummy.y = 0; dummy.hp = 999999; dummy.maxHp = 999999; dummy.speed = 0;
  for (let i = 0; i < 20; i++) td.tick(st, 100); // 2 detik battle, monster dummy jauh
  assert.ok(war.y < 6 && war.x === 2, 'warrior maju di kolomnya: y=' + war.y);
  assert.ok(asn.y < 6 && asn.x === 4, 'assassin maju di kolomnya: y=' + asn.y);
  assert.ok((6 - asn.y) > (6 - war.y), 'assassin maju lebih jauh (lebih cepat)');
  // Berhenti menyerang monster di depannya + Healer mengheal Assassin.
  asn.hp = 100;
  const mon = td.spawnMonster(st, 'slime', 4); mon.y = asn.y - 0.8; mon.hp = 99999; mon.maxHp = 99999;
  const yBefore = asn.y;
  for (let i = 0; i < 20; i++) td.tick(st, 100);
  assert.ok(Math.abs(asn.y - yBefore) < 0.6, 'assassin berhenti di depan monster');
  assert.ok(mon.hp < 99999, 'assassin menyerang monster di depannya');
  assert.ok(asn.hp > 100 - 60, 'healer mengheal assassin dalam radiusnya: hp=' + asn.hp);
});

test('Warrior+Assassin overlay numpuk di White Zone, lewati hero, sampai Monster Zone, tidak bisa naik level (Sensei 18:34+18:58)', () => {
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  // Overlay numpuk di White Zone: assassin petak sama. Warrior kedua
  // ditolak (Sensei 19:54: maks 1 Warrior per pemain di field).
  const w1 = td.deploy(st, 0, 'warrior', 3, 6);
  assert.strictEqual(w1.ok, true, 'warrior deploy White Zone');
  st.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st, 0, 'warrior', 3, 6).ok, false, 'warrior kedua ditolak maks 1 di field');
  const asn = td.deploy(st, 3, 'assassin_hero', 3, 6).building;
  assert.ok(asn, 'assassin overlay numpuk petak warrior di White Zone');
  // Hero biasa deploy/pindah ke petak terisi tetap ditolak.
  td.deploy(st, 1, 'paladin', 3, 8);
  st.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st, 0, 'archer', 3, 8).ok, false, 'archer petak terisi ditolak');
  const arc = td.deploy(st, 0, 'archer', 2, 10).building;
  assert.strictEqual(td.move(st, 0, arc.id, 3, 8).ok, false, 'archer pindah ke petak terisi ditolak');
  // Warrior/assassin pindah hanya antar White Zone.
  assert.strictEqual(td.move(st, 0, w1.building.id, 4, 7).ok, true, 'warrior pindah White ke White');
  assert.strictEqual(td.move(st, 0, w1.building.id, 4, 8).ok, false, 'warrior pindah ke Front ditolak');
  assert.strictEqual(td.move(st, 3, asn.id, 4, 6).ok, true, 'assassin pindah White ke White');
  assert.strictEqual(td.move(st, 3, asn.id, 4, 2).ok, false, 'assassin pindah manual ke Monster ditolak');
  // Tidak bisa naik level, gold utuh.
  for (const [seat, b] of [[0, w1.building], [3, asn]]) {
    const g = st.gold[seat];
    const r = td.upgrade(st, seat, b.id);
    assert.strictEqual(r.ok, false, b.type + ' upgrade ditolak');
    assert.match(r.error, /sekali pakai, tidak bisa naik level/);
    assert.strictEqual(st.gold[seat], g, 'gold utuh');
    assert.strictEqual(b.level, 1, 'tetap Lv1');
  }
  assert.deepStrictEqual(td.toClient(st, 0).upgradeCosts.warrior, []);
  assert.deepStrictEqual(td.toClient(st, 3).upgradeCosts.assassin_hero, []);
  // Cap 5 tetap berlaku (archer, karena warrior maks 1 di field).
  const st2 = td.newGame(ROLES); st2.gold = [99999,99999,99999,99999];
  for (let i = 0; i < 5; i++) { st2.deployUsed[0] = 0; assert.strictEqual(td.deploy(st2, 0, 'archer', i, 10).ok, true, 'archer ' + i); }
  st2.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st2, 0, 'archer', 5, 10).ok, false, 'item ke-6 kena cap 5');
  // Menerjang melewati hero rekan di depan sampai Monster Zone.
  const st3 = td.newGame(ROLES); st3.gold = [99999,99999,99999,99999];
  const war = td.deploy(st3, 0, 'warrior', 3, 6).building;
  const asn3 = td.deploy(st3, 3, 'assassin_hero', 4, 6).building;
  war.y = 8; asn3.y = 11; // posisi awal battle di belakang rekan (uji mekanik lewati hero)
  td.deploy(st3, 1, 'paladin', 3, 8); // rekan tepat di depan warrior
  td.deploy(st3, 1, 'healer_hero', 4, 10); // rekan di depan assassin
  td.startWave(st3); st3.spawnQueue = [];
  const dummy = td.spawnMonster(st3, 'slime', 0); dummy.y = 12; dummy.hp = 999999; dummy.maxHp = 999999; dummy.speed = 0;
  for (let i = 0; i < 500; i++) td.tick(st3, 100); // 50 detik (warrior lambat 0,22/dtk)
  assert.ok(war.y < 8, 'warrior melewati paladin di depannya: y=' + war.y);
  assert.ok(asn3.y < 10, 'assassin melewati healer di depannya: y=' + asn3.y);
  assert.strictEqual(war.y, 0, 'warrior sampai baris teratas Monster Zone');
  assert.strictEqual(asn3.y, 0, 'assassin sampai baris teratas Monster Zone');
  assert.strictEqual(war.x, 3); assert.strictEqual(asn3.x, 4);
});

test('bug posisi (Sensei 18:58): hero tidak pindah sendiri, charger hilang akhir wave (21:23)', () => {
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  const pal = td.deploy(st, 1, 'paladin', 0, 8).building;
  const war = td.deploy(st, 0, 'warrior', 3, 6).building;
  const arc = td.deploy(st, 0, 'archer', 2, 10).building;
  // Bot tidak me-redistribusi hero-nya sendiri di fase building.
  for (let i = 0; i < 10; i++) td.botAct(st, 1);
  assert.deepStrictEqual([pal.x, pal.y], [0, 8], 'paladin bot tidak teleport sendiri');
  // Deploy overlay di petak charger tidak menggeser hero yang sudah ada.
  assert.strictEqual(td.deploy(st, 3, 'assassin_hero', 3, 6).ok, true);
  assert.deepStrictEqual([war.x, war.y], [3, 6], 'warrior lama tidak bergeser kena deploy numpuk');
  assert.deepStrictEqual([arc.x, arc.y], [2, 10], 'archer tidak bergeser');
  // Battle: warrior menerjang maju; wave selesai TANPA snap kembali.
  td.startWave(st); st.spawnQueue = [];
  const dummy = td.spawnMonster(st, 'slime', 0); dummy.y = 12; dummy.hp = 999999; dummy.maxHp = 999999; dummy.speed = 0;
  for (let i = 0; i < 37; i++) td.tick(st, 100); // maju pecahan petak
  const yFront = war.y;
  assert.ok(yFront < 6 && yFront % 1 !== 0, 'warrior di posisi depan pecahan: y=' + yFront);
  st.monsters = []; // wave bersih -> fase building
  td.tick(st, 100);
  assert.strictEqual(st.phase, 'build');
  // Sensei 21:23 menggantikan stay antar-wave: charger cuma
  // bertahan 1 wave, hilang begitu wave selesai.
  assert.ok(!st.buildings.some((b) => b.id === war.id), 'warrior hilang setelah wave selesai');
  assert.ok(!st.buildings.some((b) => b.type === 'assassin_hero'), 'assassin hilang setelah wave selesai');
  assert.deepStrictEqual([pal.x, pal.y], [0, 8], 'hero biasa tetap di petaknya melewati wave');
  assert.deepStrictEqual([arc.x, arc.y], [2, 10], 'archer tetap di petaknya melewati wave');
  for (let seat = 0; seat < 4; seat++) td.botAct(st, seat);
  assert.deepStrictEqual([pal.x, pal.y], [0, 8], 'bot tidak menarik hero biasa');
});

test('maks 1 Warrior + 1 Assassin per pemain di field (Sensei 19:54)', () => {
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  const w = td.deploy(st, 0, 'warrior', 3, 6);
  assert.strictEqual(w.ok, true, 'warrior pertama deploy White Zone');
  // Warrior tidak menghalangi Assassin (tipe berbeda, role berbeda).
  const a = td.deploy(st, 3, 'assassin_hero', 3, 6);
  assert.strictEqual(a.ok, true, 'assassin overlay numpuk warrior tetap bisa');
  // Deploy kedua ditolak server, gold + kuota utuh.
  st.deployUsed[0] = 0; st.deployUsed[3] = 0;
  const g0 = st.gold[0]; const g3 = st.gold[3];
  const w2 = td.deploy(st, 0, 'warrior', 4, 6);
  assert.strictEqual(w2.ok, false, 'warrior kedua ditolak');
  assert.match(w2.error, /sudah ada 1 di field/);
  const a2 = td.deploy(st, 3, 'assassin_hero', 4, 6);
  assert.strictEqual(a2.ok, false, 'assassin kedua ditolak');
  assert.match(a2.error, /sudah ada 1 di field/);
  assert.strictEqual(st.gold[0], g0, 'gold dps utuh');
  assert.strictEqual(st.gold[3], g3, 'gold nuker utuh');
  assert.strictEqual(st.deployUsed[0], 0, 'kuota dps tidak terpakai');
  assert.strictEqual(st.buildings.filter((b) => b.type === 'warrior').length, 1);
  assert.strictEqual(st.buildings.filter((b) => b.type === 'assassin_hero').length, 1);
  // Setelah dijual, boleh deploy lagi.
  assert.strictEqual(td.sell(st, 0, w.building.id).ok, true, 'jual warrior');
  st.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st, 0, 'warrior', 4, 6).ok, true, 'warrior baru setelah yang lama dijual');
  // Setelah mati (tumbang di battle), boleh deploy lagi fase building.
  const wNew = st.buildings.find((b) => b.type === 'warrior');
  st.buildings = st.buildings.filter((b) => b.id !== wNew.id); // simulasi tumbang
  st.deployUsed[0] = 0;
  assert.strictEqual(td.deploy(st, 0, 'warrior', 2, 6).ok, true, 'warrior baru setelah yang lama mati');
  // Bot patuhi batas 1: botAct berulang tidak pernah punya 2 charger sejenis.
  const stb = td.newGame(ROLES); stb.gold = [99999,99999,99999,99999];
  for (let i = 0; i < 40; i++) { stb.deployUsed = [0,0,0,0]; for (let seat = 0; seat < 4; seat++) td.botAct(stb, seat); }
  assert.ok(stb.buildings.filter((b) => b.seat === 0 && b.type === 'warrior').length <= 1, 'bot dps maks 1 warrior');
  assert.ok(stb.buildings.filter((b) => b.seat === 3 && b.type === 'assassin_hero').length <= 1, 'bot nuker maks 1 assassin');
});

test('Warrior+Assassin cuma bertahan 1 wave, hilang setelah wave, bisa diserang+kena dmg (Sensei 21:23)', () => {
  const st = td.newGame(ROLES); st.gold = [99999,99999,99999,99999];
  const war = td.deploy(st, 0, 'warrior', 3, 6).building;
  const asn = td.deploy(st, 3, 'assassin_hero', 3, 6).building; // overlay numpuk petak sama
  const pal = td.deploy(st, 1, 'paladin', 2, 8).building;
  assert.ok(war && asn && pal);
  td.startWave(st); st.spawnQueue = [];
  // Monster darat di kolom yang sama menghalangi jalur charger:
  // mereka berhenti, monster menyerang mereka, HP berkurang.
  const mon = td.spawnMonster(st, 'orc', 3); mon.y = 3.4; mon.hp = 999999; mon.maxHp = 999999;
  const warHp0 = war.hp; const asnHp0 = asn.hp;
  for (let i = 0; i < 30; i++) td.tick(st, 100);
  assert.ok(st.buildings.some((b) => b.id === war.id), 'warrior masih ada selama wave');
  assert.ok(war.hp < warHp0 || asn.hp < asnHp0,
    'charger kena damage monster: war ' + warHp0 + '->' + war.hp + ', asn ' + asnHp0 + '->' + asn.hp);
  // Charger bisa tumbang oleh damage monster di tengah wave.
  war.hp = 1; asn.hp = 1;
  for (let i = 0; i < 50 && st.buildings.some((b) => b.id === war.id || b.id === asn.id); i++) td.tick(st, 100);
  assert.ok(!st.buildings.some((b) => b.id === war.id), 'warrior tumbang kena dmg monster');
  assert.ok(!st.buildings.some((b) => b.id === asn.id), 'assassin tumbang kena dmg monster');
  // Deploy lagi tidak bisa saat battle (formasi terkunci); wave
  // dibersihkan -> fase building, slot bebas, deploy baru berhasil.
  st.monsters = []; td.tick(st, 100);
  assert.strictEqual(st.phase, 'build');
  assert.strictEqual(td.deploy(st, 0, 'warrior', 3, 6).ok, true, 'warrior baru wave berikutnya');
  assert.strictEqual(td.deploy(st, 3, 'assassin_hero', 4, 6).ok, true, 'assassin baru wave berikutnya');
  // Yang baru ini hidup selama wave-nya, lalu HILANG begitu wave
  // selesai (tanpa refund), hero biasa tetap di field.
  const war2 = st.buildings.find((b) => b.type === 'warrior');
  const asn2 = st.buildings.find((b) => b.type === 'assassin_hero');
  const goldBefore = st.gold.slice();
  td.startWave(st); st.spawnQueue = [];
  const dummy = td.spawnMonster(st, 'slime', 0); dummy.y = 12; dummy.hp = 999999; dummy.maxHp = 999999; dummy.speed = 0;
  for (let i = 0; i < 20; i++) td.tick(st, 100);
  assert.ok(st.buildings.some((b) => b.id === war2.id), 'warrior hidup selama wave-nya');
  assert.ok(st.buildings.some((b) => b.id === asn2.id), 'assassin hidup selama wave-nya');
  st.monsters = []; td.tick(st, 100); // wave bersih -> building
  assert.strictEqual(st.phase, 'build');
  assert.ok(!st.buildings.some((b) => b.id === war2.id), 'warrior hilang setelah wave selesai');
  assert.ok(!st.buildings.some((b) => b.id === asn2.id), 'assassin hilang setelah wave selesai');
  assert.ok(st.buildings.some((b) => b.id === pal.id), 'hero biasa tetap di field');
  assert.ok(st.events.some((e) => e.kind === 'expire'), 'event expire untuk efek poof client');
  // Tanpa refund: gold hanya bertambah bonus wave, bukan harga charger.
  const bonus = 45 + st.wave * 12;
  for (let s = 0; s < 4; s++) assert.ok(st.gold[s] <= goldBefore[s] + bonus + 1, 'tanpa refund seat ' + s);
  // Slot maks-1 + cap bebas: deploy charger lagi langsung bisa.
  assert.strictEqual(td.deploy(st, 0, 'warrior', 3, 6).ok, true, 'deploy warrior lagi setelah hilang');
  assert.strictEqual(td.deploy(st, 3, 'assassin_hero', 3, 6).ok, true, 'deploy assassin lagi setelah hilang');
});

test('waktu deploy bertahap 25/35/45 + banner fase broadcast (Sensei 22:23)', () => {
  assert.strictEqual(td.buildTimeForWave(1), 25000);
  assert.strictEqual(td.buildTimeForWave(5), 25000);
  assert.strictEqual(td.buildTimeForWave(6), 35000);
  assert.strictEqual(td.buildTimeForWave(10), 35000);
  assert.strictEqual(td.buildTimeForWave(11), 45000);
  assert.strictEqual(td.buildTimeForWave(15), 45000);
  const st = td.newGame(ROLES);
  assert.strictEqual(st.buildEndsInMs, 25000, 'building wave 1 = 25 detik');
  assert.strictEqual(st.phaseBanner.kind, 'build');
  // Banner sama untuk semua seat (broadcast semua player).
  for (let seat = 0; seat < 4; seat++) {
    assert.deepStrictEqual(td.toClient(st, seat).phaseBanner, st.phaseBanner);
    assert.strictEqual(td.toClient(st, seat).buildTotalMs, 25000);
  }
  td.startWave(st);
  assert.strictEqual(st.phaseBanner.kind, 'battle');
  assert.match(st.phaseBanner.title, /BATTLE WAVE 1/);
  // Wave 5 boss banner + building wave 6 = 35 detik.
  st.wave = 4; st.phase = 'build'; td.startWave(st);
  assert.strictEqual(st.phaseBanner.kind, 'boss');
  st.spawnQueue = []; st.monsters = []; td.tick(st, 100);
  assert.strictEqual(st.phase, 'build');
  assert.strictEqual(st.buildEndsInMs, 35000, 'building wave 6 = 35 detik');
  assert.strictEqual(st.phaseBanner.kind, 'clear');
  assert.match(st.phaseBanner.sub, /35 detik/);
  // Building wave 11 = 45 detik.
  st.wave = 10; st.phase = 'wave'; st.spawnQueue = []; st.monsters = []; td.tick(st, 100);
  assert.strictEqual(st.buildEndsInMs, 45000, 'building wave 11 = 45 detik');
  // Timer battle sinkron server: waveElapsedMs naik saat tick wave.
  td.startWave(st); const before = st.waveElapsedMs; td.tick(st, 100);
  assert.ok(st.waveElapsedMs > before);
  assert.strictEqual(td.toClient(st, 0).waveElapsedMs, Math.round(st.waveElapsedMs));
});

test('bot logis per role: formasi wave 1 mengikuti garis merah + zona (Sensei 22:30)', () => {
  const st = td.newGame(ROLES);
  const warn = td.waveComposition(1).lines;
  assert.strictEqual(warn.length, 1, 'wave 1 satu line');
  for (let i = 0; i < 12; i++) for (let seat = 0; seat < 4; seat++) td.botAct(st, seat);
  const by = (type) => st.buildings.find((b) => b.type === type);
  assert.ok(by('warrior') && by('warrior').x === warn[0] && td.zoneOfRow(by('warrior').y).id === 'white', 'warrior di white kolom garis merah');
  assert.ok(by('archer') && by('archer').x === warn[0] && td.zoneOfRow(by('archer').y).id === 'mid', 'archer mid di belakang kolom garis merah');
  assert.ok(by('paladin') && by('paladin').x === warn[0] && td.zoneOfRow(by('paladin').y).id === 'front', 'paladin front tepat kolom garis merah');
  assert.ok(by('mage') && by('mage').x === warn[0] && td.zoneOfRow(by('mage').y).id === 'mid', 'mage mid menghadap kolom ancaman');
  assert.ok(by('blacksmith') && td.zoneOfRow(by('blacksmith').y).id === 'rear', 'blacksmith rear sedini mungkin');
});

test('bot logis: ekonomi simpan gold untuk core, upgrade hero utama sebelum duplikat (Sensei 22:30)', () => {
  // Defense sudah punya Paladin, gold cukup Enchanter tapi belum
  // Healer: bot logis MENABUNG untuk Healer, bukan deploy acak /
  // upgrade yang menunda core.
  const st = td.newGame(ROLES);
  td.deploy(st, 1, 'paladin', 3, 8);
  st.gold[1] = 200; st.deployUsed[1] = 0;
  const before = st.buildings.length;
  td.botAct(st, 1);
  assert.strictEqual(st.buildings.length, before, 'tidak deploy hero murah pengganti core');
  assert.strictEqual(st.gold[1], 200, 'gold ditabung untuk Healer');
  // DPS: Archer utama Lv4 + Warrior sudah ada, gold cukup upgrade
  // DAN Archer kedua -> upgrade Archer utama ke Lv5 dulu.
  const st2 = td.newGame(ROLES); st2.wave = 5; st2.gold[0] = 9999;
  const arc = td.deploy(st2, 0, 'archer', 3, 10).building; arc.level = 4;
  td.deploy(st2, 0, 'warrior', 3, 6);
  st2.deployUsed[0] = 0;
  td.botAct(st2, 0);
  assert.strictEqual(arc.level, 5, 'upgrade archer utama ke Lv5 sebelum archer kedua');
  assert.strictEqual(st2.buildings.filter((b) => b.type === 'archer').length, 1);
});

test('bot logis: sebar tank ke line merah berbeda + skill situasional (Sensei 22:30)', () => {
  const st = td.newGame(ROLES); st.wave = 12; st.gold = [99999, 99999, 99999, 99999];
  const warn = td.waveComposition(13).lines;
  assert.ok(warn.length >= 4, 'wave 13 banyak line: ' + warn);
  const pal = td.deploy(st, 1, 'paladin', warn[0], 9).building; pal.level = 7;
  const hea = td.deploy(st, 1, 'healer_hero', warn[0], 10).building; hea.level = 7;
  st.deployUsed[1] = 0; const enc = td.deploy(st, 1, 'enchanter', warn[0], 11).building; enc.level = 7;
  st.deployUsed[1] = 0;
  td.botAct(st, 1);
  const pals = st.buildings.filter((b) => b.type === 'paladin');
  assert.strictEqual(pals.length, 2, 'paladin kedua untuk line lain');
  assert.ok(pals[1].x !== warn[0] && warn.includes(pals[1].x), 'paladin kedua di line merah berbeda: ' + pals[1].x);
  // Skill situasional: Holy Freeze tidak dibuang untuk 1 monster jauh,
  // dipakai saat monster menumpuk dekat Gate.
  const st2 = td.newGame(ROLES); td.startWave(st2); st2.spawnQueue = [];
  const far = td.spawnMonster(st2, 'slime', 3); far.y = 2;
  td.botAct(st2, 1);
  assert.strictEqual(st2.skills[1].readyInMs, 0, 'freeze ditahan, bukan asal pakai');
  for (let i = 0; i < 3; i++) { const m = td.spawnMonster(st2, 'slime', 2 + i); m.y = 10 + i * 0.5; }
  td.botAct(st2, 1);
  assert.ok(st2.skills[1].readyInMs > 0, 'freeze dipakai saat monster dekat gate');
  // Arcane Surge ditahan tanpa boss/kerumunan, dipakai saat boss.
  const st3 = td.newGame(ROLES); st3.gold[3] = 9999;
  td.deploy(st3, 3, 'mage', 3, 10);
  td.startWave(st3); st3.spawnQueue = [];
  const s = td.spawnMonster(st3, 'slime', 3); s.y = 4;
  td.botAct(st3, 3);
  assert.strictEqual(st3.skills[3].readyInMs, 0, 'surge ditahan tanpa boss');
  const boss = td.spawnMonster(st3, 'boss', 3); boss.y = 5;
  td.botAct(st3, 3);
  assert.ok(st3.skills[3].readyInMs > 0, 'surge dipakai saat boss datang');
});

test('boss footprint 3x3 w5/w10, 5x5 w15 + tank diperbanyak (Sensei 2026-12-30 17:10)', () => {
  assert.strictEqual(td.bossSizeForWave(5), 3);
  assert.strictEqual(td.bossSizeForWave(10), 3);
  assert.strictEqual(td.bossSizeForWave(15), 5);
  // Tank sebelum: w5=0, w10=2, w11=2, w12=3, w13=3, w14=4, w15=3.
  const tanks = (w) => td.waveComposition(w).list.filter((m) => m.type === 'tank').length;
  assert.deepStrictEqual([5, 10, 11, 12, 13, 14, 15].map(tanks), [2, 4, 3, 4, 4, 5, 6], 'tank naik di w5/10/11-15');
  // Garis merah wave boss = kolom footprint boss.
  for (const x of [2, 3, 4]) assert.ok(td.waveComposition(5).lines.includes(x), 'warn w5 kolom ' + x);
  for (const x of [1, 2, 3, 4, 5]) assert.ok(td.waveComposition(15).lines.includes(x), 'warn w15 kolom ' + x);
  // Boss menyerang hero penghalang di kolom footprint (bukan cuma tengah).
  const st = td.newGame(ROLES); st.wave = 14; td.startWave(st); st.spawnQueue = [];
  const boss = td.spawnMonster(st, 'boss', 3);
  assert.strictEqual(boss.size, 5, 'boss w15 size 5');
  boss.y = 5; // footprint baris 3-7, kolom 1-5
  st.gold[1] = 9999;
  const pal = td.deploy(st, 1, 'paladin', 1, 8); // fase wave: deploy ditolak, pakai jalur langsung
  assert.strictEqual(pal.ok, false, 'deploy battle tetap terkunci');
  st.phase = 'build';
  const pal2 = td.deploy(st, 1, 'paladin', 1, 8).building; // kolom 1 = tepi footprint
  const hpBefore = pal2.hp;
  st.phase = 'wave';
  for (let i = 0; i < 20; i++) td.tick(st, 100);
  assert.ok(pal2.hp < hpBefore, 'boss 5x5 menyerang hero di kolom tepi footprint: ' + hpBefore + '->' + pal2.hp);
  assert.ok(boss.y < 5.2 && boss.attackingId === pal2.id, 'boss berhenti menyerang penghalang footprint, y=' + boss.y);
  // Hero menyerang boss dari tepi footprint (jarak ke tepi, bukan tengah).
  const st2 = td.newGame(ROLES); st2.gold[0] = 9999;
  const arc = td.deploy(st2, 0, 'archer', 0, 10).building;
  st2.wave = 14; td.startWave(st2); st2.spawnQueue = [];
  const boss2 = td.spawnMonster(st2, 'boss', 3); boss2.y = 8; // footprint baris 6-10 kolom 1-5
  const bhp = boss2.hp;
  for (let i = 0; i < 30; i++) td.tick(st2, 100);
  assert.ok(boss2.hp < bhp, 'archer di kolom 0 menjangkau tepi boss 5x5');
  assert.ok(arc.hp > 0);
  // toClient membawa size.
  const client = td.toClient(st2, 0);
  assert.strictEqual(client.monsters.find((m) => m.type === 'boss').size, 5);
});

test('Arcane Surge: bar 100% spam burst 3,5 dtk lalu casting normal (Sensei 2026-12-30 17:13)', () => {
  const st = td.newGame(ROLES); st.gold[3] = 9999;
  const mage = td.deploy(st, 3, 'mage', 3, 10).building;
  st.deployUsed[3] = 0;
  const sorc = td.deploy(st, 3, 'sorcerer', 4, 10).building;
  td.startWave(st); st.spawnQueue = [];
  const boss = td.spawnMonster(st, 'boss', 3); boss.y = 6; boss.hp = boss.maxHp = 1000000;
  const r = td.useSkill(st, 3);
  assert.ok(r.ok, 'surge aktif');
  assert.strictEqual(st.skills[3].readyInMs, 90000, 'cooldown tetap 90 dtk');
  let bursts = 0;
  for (let i = 0; i < 30; i++) { td.tick(st, 100); bursts += st.events.filter((e) => e.kind === 'nuke').length; }
  assert.strictEqual(mage.castPct, 100, 'bar mage 100% selama surge');
  for (let i = 0; i < 5; i++) { td.tick(st, 100); bursts += st.events.filter((e) => e.kind === 'nuke').length; }
  assert.ok(bursts >= 10, 'spam burst berulang selama surge (mage+sorc): ' + bursts);
  // Lewat 3,5 dtk: casting normal lagi dari rendah.
  for (let i = 0; i < 10; i++) td.tick(st, 100);
  assert.ok(mage.castPct < 100, 'setelah surge casting normal, pct=' + mage.castPct);
  assert.ok(td.toClient(st, 3).buildings.find((b) => b.id === mage.id).surging === false);
});

test('War Cry: kecepatan serang + damage DPS x2 selama 5 dtk (Sensei 2026-12-30 17:14)', () => {
  const run = (useCry) => {
    const st = td.newGame(ROLES); st.gold[0] = 9999;
    td.deploy(st, 0, 'archer', 3, 10);
    td.startWave(st); st.spawnQueue = [];
    const m = td.spawnMonster(st, 'tank', 3); m.y = 8; m.hp = m.maxHp = 1000000; m.speed = 0;
    if (useCry) { const r = td.useSkill(st, 0); assert.ok(r.ok); assert.strictEqual(st.skills[0].readyInMs, 60000, 'cooldown tetap 60 dtk'); }
    let shots = 0;
    for (let i = 0; i < 50; i++) { td.tick(st, 100); shots += st.events.filter((e) => e.kind === 'shot').length; }
    return { dealt: 1000000 - m.hp, shots, st, m };
  };
  const normal = run(false); const cry = run(true);
  assert.ok(cry.shots >= normal.shots * 1.7, 'rate ~x2: ' + normal.shots + '->' + cry.shots);
  assert.ok(cry.dealt >= normal.dealt * 2.6, 'damage total ~x4 (rate x2 * dmg x2): ' + normal.dealt + '->' + cry.dealt);
  // Setelah 5 dtk kembali normal: damage per tembakan kembali dasar.
  const hpBefore = cry.m.hp; let shotsAfter = 0;
  for (let i = 0; i < 50; i++) { td.tick(cry.st, 100); shotsAfter += cry.st.events.filter((e) => e.kind === 'shot').length; }
  const perShot = (hpBefore - cry.m.hp) / Math.max(1, shotsAfter);
  assert.ok(perShot < 100, 'damage/tembakan kembali normal ~63 incl crit/dull: ' + perShot);
});

test('Holy Freeze: beku 3 dtk lalu slow 70% 7 dtk lalu normal (Sensei 2026-12-30 17:15)', () => {
  const st = td.newGame(ROLES);
  td.startWave(st); st.spawnQueue = [];
  const m = td.spawnMonster(st, 'orc', 3); m.y = 5;
  const r = td.useSkill(st, 1); assert.ok(r.ok);
  assert.strictEqual(st.skills[1].readyInMs, 70000, 'cooldown tetap 70 dtk');
  const y0 = m.y;
  for (let i = 0; i < 30; i++) td.tick(st, 100);
  assert.ok(Math.abs(m.y - y0) < 0.05, 'beku 3 dtk tidak jalan: ' + y0 + '->' + m.y);
  assert.strictEqual(m.slowFactor, 0.3, 'slow 70% setelah defreeze');
  const y1 = m.y;
  for (let i = 0; i < 70; i++) td.tick(st, 100);
  const slowedDist = m.y - y1;
  assert.ok(slowedDist > 0.3 && slowedDist < 0.75, 'jalan lambat 70% selama 7 dtk: ' + slowedDist.toFixed(2));
  const y2 = m.y;
  for (let i = 0; i < 30; i++) td.tick(st, 100);
  assert.ok(m.y - y2 > 0.7, 'setelah slow habis kecepatan normal: ' + (m.y - y2).toFixed(2));
});

test('warna boss per wave (Sensei 2026-12-30 17:21)', () => {
  assert.equal(td.bossColorForWave(5), 'green');
  assert.equal(td.bossColorForWave(10), 'purple');
  assert.equal(td.bossColorForWave(15), 'red');
});

test('critical 35% +25-75 dan dull 25% -10-20 tidak dobel (Sensei 20:36)', () => {
  const seq = (vals) => { let i = 0; return () => vals[i++ % vals.length]; };
  const crit = td.rollAttack(seq([0.34, 0])); assert.ok(crit.crit && !crit.dull && Math.abs(crit.mul - 1.25) < 1e-9);
  const critMax = td.rollAttack(seq([0, 0.999])); assert.ok(critMax.mul <= 1.75 && critMax.mul > 1.74);
  const dull = td.rollAttack(seq([0.9, 0.24, 0])); assert.ok(dull.dull && !dull.crit && Math.abs(dull.mul - 0.8) < 1e-9);
  const dullMax = td.rollAttack(seq([0.9, 0, 0.999])); assert.ok(dullMax.mul <= 0.9 && dullMax.mul > 0.89);
  const normal = td.rollAttack(seq([0.9, 0.9])); assert.deepStrictEqual(normal, { crit: false, dull: false, mul: 1 });
  let crits = 0, dulls = 0; const N = 20000;
  for (let i = 0; i < N; i++) { const r = td.rollAttack(); crits += r.crit; dulls += r.dull; assert.ok(!(r.crit && r.dull)); }
  assert.ok(Math.abs(crits / N - 0.35) < 0.02, 'crit ~35%: ' + crits / N);
  assert.ok(Math.abs(dulls / N - 0.1625) < 0.02, 'dull efektif 16,25% (25% dari non-crit): ' + dulls / N);
});

test('event serangan tidak hilang di antara broadcast (Sensei 2027-01-01 18:22)', () => {
  // Server tick 100ms, broadcast tiap 2 tick: event tick ganjil harus
  // tetap ada saat broadcast berikutnya, client dedup via seq.
  const st = td.newGame(ROLES); st.gold = [9999,9999,9999,9999];
  td.deploy(st, 3, 'mage', 3, 10);
  td.startWave(st); st.spawnQueue = [];
  const m = td.spawnMonster(st, 'orc', 3); m.y = 7; m.hp = 99999; m.maxHp = 99999;
  const mage = st.buildings[0]; mage.castMs = 999999;
  td.tick(st, 100); // tick ganjil: shot+nuke lahir, belum broadcast
  const seqs1 = st.events.filter((e) => e.kind === 'shot' || e.kind === 'nuke').map((e) => e.seq);
  assert.ok(seqs1.length >= 2, 'shot+nuke mage lahir: ' + seqs1);
  td.tick(st, 100); // broadcast di sini: event tadi tidak boleh hilang
  for (const s of seqs1) assert.ok(st.events.some((e) => e.seq === s), 'event seq ' + s + ' selamat sampai broadcast');
  assert.ok(st.events.length <= 300, 'buffer event terbatas: ' + st.events.length);
});
