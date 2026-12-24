// Gameplay simulation: player, weapons, monsters and bosses, projectiles,
// doors and secrets, pickups, particles, dynamic lights and scoring.
'use strict';
import { clamp, wrapAngle, rng, TAU } from './util.js';
import { t } from './i18n.js';
import { WALL, DOOR, SECRET, FLOOR } from './levels.js';
import { MONSTERS, ITEMS, DECOR, WEAPONS, weaponById, AMMO_MAX, difficulty } from './data.js';

const PLAYER_R = 0.24;
const EYE = 0.52;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** Character progression derived from the run's stats. */
export function derived(run) {
  return {
    maxHealth: 100 + (run.stamina - 10) * 2,
    maxStamina: 100 + (run.stamina - 10) * 4,
    staminaRegen: 16 + (run.stamina - 10) * 0.6,
    damage: 1 + (run.strength - 10) * 0.03,
    melee: 1 + (run.strength - 10) * 0.06,
  };
}

export function newRun(diffId, startLevel = 1) {
  const d = difficulty(diffId);
  return {
    difficulty: d.id, level: startLevel, score: 0, lives: d.lives, xp: 0, strength: 10, stamina: 10,
    weapons: { knife: true, pistol: true }, ammo: { bullets: 60, shells: 0, rockets: 0, cells: 0 },
    health: 100, armor: 0, current: 'pistol', kills: 0, secrets: 0, treasure: 0, time: 0, history: [],
  };
}

export class Game {
  constructor(level, run, ctx) {
    this.L = level;
    this.run = run;
    this.ctx = ctx; // { audio, renderer, assets, settings, hooks }
    this.diff = difficulty(run.difficulty);
    this.rand = rng((Date.now() ^ (level.n * 7919)) >>> 0);
    this.time = 0;
    this.levelTime = 0;
    this.snapshot = JSON.parse(JSON.stringify(run));
    const W = level.width;
    // doors
    this.doors = level.doors.map((d) => ({ ...d, open: 0, state: 'closed', timer: 0 }));
    this.doorAt = new Map(this.doors.map((d) => [d.y * W + d.x, d]));
    // player
    const dv = derived(run);
    this.p = {
      x: level.start.x, y: level.start.y, angle: level.start.angle, vx: 0, vy: 0,
      health: Math.min(run.health, dv.maxHealth), armor: run.armor, stamina: dv.maxStamina,
      keys: new Set(), power: {}, bob: 0, bobAmt: 0, dead: false, deathT: 0,
      weapon: run.current, wstate: 'raise', wtimer: 0.25, cd: 0, fireFrame: -1, fireT: 0, charge: 0,
      flash: 0, hurt: 0, pickup: 0, hurtDir: null, shake: 0, muzzle: 0, exhausted: false, landT: 0,
    };
    this.stats = { kills: 0, secrets: 0, treasure: 0, totalMonsters: level.totalMonsters, totalSecrets: level.secrets, totalTreasure: level.totalTreasure, score: 0, xp: 0 };
    this.monsters = [];
    this.items = [];
    this.decor = [];
    this.projectiles = [];
    this.effects = [];
    this.particles = [];
    this.tempLights = [];
    this.floaters = [];
    this.flow = new Int16Array(W * level.height);
    this.flowT = 0;
    this.seen = new Uint8Array(W * level.height);
    this.seenT = 0;
    this.boss = null;
    this.complete = false;
    this.messages = [];
    for (const t of level.things) {
      if (t.type === 'monster') this.spawnMonster(t.kind, t.x, t.y, t.angle, t);
      else if (t.type === 'item') this.items.push({ kind: t.kind, x: t.x, y: t.y, bob: this.rand() * TAU, secret: !!t.secret });
      else if (t.type === 'decor') this.decor.push({ kind: t.kind, x: t.x, y: t.y, def: DECOR[t.kind], hp: DECOR[t.kind].hp || 0, anim: this.rand() * 4 });
    }
    this.solidDecor = this.decor.filter((d) => d.def.block);
    this.flicker = level.lights.filter((l) => l.flicker);
    this.exitLight = level.lights.find((l) => l.exit);
    this.computeFlow();
    if (this.boss) this.ctx.hooks.boss?.(this.boss);
  }

  // ------------------------------------------------------------ grid queries
  cell(x, y) { const L = this.L; return (x < 0 || y < 0 || x >= L.width || y >= L.height) ? WALL : L.cells[y * L.width + x]; }
  door(x, y) { return this.doorAt.get(y * this.L.width + x); }
  blocksMove(x, y) {
    const c = this.cell(x, y);
    if (c === WALL) return true;
    if (c === DOOR || c === SECRET) return this.door(x, y).open < 0.9;
    return false;
  }
  opaque(x, y) {
    const c = this.cell(x, y);
    if (c === WALL) return true;
    if (c === DOOR || c === SECRET) return this.door(x, y).open < 0.6;
    return false;
  }

  /** DDA ray cast; returns distance to the first opaque cell (doors as mid-cell slabs). */
  castRay(x0, y0, dx, dy, maxD = 64) {
    let cx = Math.floor(x0), cy = Math.floor(y0);
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
    const tdx = Math.abs(1 / (dx || 1e-9)), tdy = Math.abs(1 / (dy || 1e-9));
    let tx = dx > 0 ? (cx + 1 - x0) * tdx : (x0 - cx) * tdx;
    let ty = dy > 0 ? (cy + 1 - y0) * tdy : (y0 - cy) * tdy;
    let t = 0, side = 0;
    for (let k = 0; k < 256; k++) {
      if (tx < ty) { t = tx; tx += tdx; cx += sx; side = 0; } else { t = ty; ty += tdy; cy += sy; side = 1; }
      if (t > maxD) return { dist: maxD, cx, cy, side: -1 };
      const c = this.cell(cx, cy);
      if (c === WALL) return { dist: t, cx, cy, side };
      if (c === SECRET) { if (this.door(cx, cy).open < 0.6) return { dist: t, cx, cy, side, door: this.door(cx, cy) }; continue; }
      if (c === DOOR) {
        const d = this.door(cx, cy);
        if (d.open > 0.9) continue;
        // slab plane through the middle of the cell
        let tt;
        if (d.axis === 'z') { if (Math.abs(dy) < 1e-6) continue; tt = (cy + 0.5 - y0) / dy; const hx = x0 + dx * tt; if (hx - cx < d.open * 0.96) continue; } else { if (Math.abs(dx) < 1e-6) continue; tt = (cx + 0.5 - x0) / dx; const hy = y0 + dy * tt; if (hy - cy < d.open * 0.96) continue; }
        if (tt >= t && tt <= Math.min(tx, ty) + 1e-6) return { dist: tt, cx, cy, side, door: d };
      }
    }
    return { dist: maxD, cx, cy, side: -1 };
  }

  los(x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
    if (d < 0.01) return true;
    return this.castRay(x0, y0, dx / d, dy / d, d).dist >= d - 0.05;
  }

  collide(x, y, r, self) {
    // walls / doors
    const minX = Math.floor(x - r), maxX = Math.floor(x + r), minY = Math.floor(y - r), maxY = Math.floor(y + r);
    for (let cy = minY; cy <= maxY; cy++) for (let cx = minX; cx <= maxX; cx++) if (this.blocksMove(cx, cy)) return true;
    for (const d of this.solidDecor) if (Math.abs(d.x - x) < r + 0.28 && Math.abs(d.y - y) < r + 0.28) return true;
    if (self !== this.p && !this.p.dead && Math.hypot(this.p.x - x, this.p.y - y) < r + PLAYER_R) return true;
    for (const m of this.monsters) {
      if (m === self || m.dead) continue;
      if (Math.abs(m.x - x) < r + m.r && Math.abs(m.y - y) < r + m.r && Math.hypot(m.x - x, m.y - y) < r + m.r * 0.9) return true;
    }
    return false;
  }

  move(e, dx, dy, r) {
    let moved = false;
    if (dx && !this.collide(e.x + dx, e.y, r, e)) { e.x += dx; moved = true; }
    if (dy && !this.collide(e.x, e.y + dy, r, e)) { e.y += dy; moved = true; }
    return moved;
  }

  // ------------------------------------------------------------ monsters
  spawnMonster(kind, x, y, angle = 0, t = {}) {
    const def = MONSTERS[kind];
    const hpMul = def.boss ? (0.6 + 0.4 * this.diff.hp) : this.diff.hp;
    const m = {
      kind, def, x, y, angle, hp: Math.round(def.hp * hpMul), maxHp: Math.round(def.hp * hpMul), r: def.radius,
      state: 'idle', st: 0, anim: this.rand() * 4, cd: 0.5 + this.rand(), alert: false, ambush: !!t.ambush,
      dead: false, fly: def.fly || 0, react: 0, painT: 0, boss: !!def.boss, phase: 0, timers: { a: 2, b: 6, c: 10 }, flash: 0,
      seenT: 0,
    };
    if (m.boss) { this.boss = m; m.alert = false; }
    this.monsters.push(m);
    return m;
  }

  computeFlow() {
    const L = this.L, W = L.width, H = L.height;
    const f = this.flow;
    f.fill(-1);
    const q = new Int32Array(W * H);
    let h = 0, t = 0;
    const s = Math.floor(this.p.y) * W + Math.floor(this.p.x);
    f[s] = 0; q[t++] = s;
    while (h < t) {
      const c = q[h++];
      if (f[c] > 60) continue;
      for (const [dx, dy] of DIRS) {
        const n = c + dx + dy * W;
        if (f[n] >= 0) continue;
        const v = L.cells[n];
        if (v === WALL) continue;
        if (v === SECRET && this.doorAt.get(n).open < 0.9) continue;
        if (v === DOOR) { const d = this.doorAt.get(n); if (d.kind !== 'normal' && d.open < 0.9) continue; }
        f[n] = f[c] + 1; q[t++] = n;
      }
    }
  }

  alertMonster(m) {
    if (m.alert || m.dead) return;
    m.alert = true;
    m.state = 'chase';
    m.react = 0.5 * this.diff.react + this.rand() * 0.4;
    this.sfx('monster_sight', m.x, m.y, { voice: m.def.voice });
    if (m.boss) { this.sfx('boss_roar', m.x, m.y, { voice: m.def.voice }); this.ctx.hooks.bossAwake?.(m); }
  }

  noise(x, y, radius) {
    for (const m of this.monsters) {
      if (m.alert || m.dead) continue;
      const fi = this.flow[Math.floor(m.y) * this.L.width + Math.floor(m.x)];
      if (fi >= 0 && fi < radius) this.alertMonster(m);
    }
  }

  damageMonster(m, amount, fromX, fromY, kind = 'bullet') {
    if (m.dead) return;
    if (m.def.block && kind !== 'splash') {
      // shield: frontal hits are partly blocked
      const toAtt = Math.atan2(fromY - m.y, fromX - m.x);
      if (Math.abs(wrapAngle(toAtt - m.angle)) < 0.9) { amount *= 1 - m.def.block; this.spawnParticles(m.x, 0.5, m.y, 4, [1, 0.8, 0.4], 2.5, 'spark'); }
    }
    m.hp -= amount;
    m.flash = 0.08;
    const gore = m.kind === 'spider' || m.kind === 'mutant' || m.kind === 'boss_queen' ? 'ichor_green' : m.kind === 'wraith' || m.kind === 'boss_lich' || m.kind === 'skeleton' ? 'magic_burst' : 'blood';
    if (gore === 'magic_burst' && this.rand() < 0.5) this.spawnEffect('e:sparks', m.x, 0.45 + m.fly, m.y, 0.4, 0.25);
    else this.spawnEffect(`e:${gore === 'magic_burst' ? 'smoke' : gore}`, m.x + (this.rand() - 0.5) * 0.2, 0.35 + m.fly + this.rand() * 0.3, m.y, 0.45, 0.3, gore === 'blood' || gore === 'ichor_green' ? 1 : 1);
    this.spawnParticles(m.x, 0.5 + m.fly, m.y, Math.min(10, 2 + amount / 8), gore === 'ichor_green' ? [0.3, 0.8, 0.1] : gore === 'blood' ? [0.55, 0.02, 0.02] : [0.7, 0.75, 0.9], 2.2, 'blood');
    if (!m.alert) this.alertMonster(m);
    if (m.hp <= 0) return this.killMonster(m);
    const painChance = m.boss ? 0.04 : m.def.hp > 300 ? 0.25 : 0.6;
    if (m.state !== 'attack' && this.rand() < painChance) { m.state = 'pain'; m.st = 0.22; this.sfx('monster_pain', m.x, m.y, { voice: m.def.voice }); }
    else if (this.rand() < 0.15) this.sfx('monster_pain', m.x, m.y, { voice: m.def.voice, volume: 0.6 });
    m.angle = Math.atan2(this.p.y - m.y, this.p.x - m.x);
  }

  killMonster(m) {
    m.dead = true;
    m.state = 'dead';
    m.st = 0;
    m.anim = 0;
    this.sfx(m.boss ? 'boss_death' : 'monster_death', m.x, m.y, { voice: m.def.voice });
    if (!m.def.minion || true) this.stats.kills += m.def.minion ? 0 : 1;
    const pts = Math.round(m.def.score * this.diff.score);
    this.addScore(pts, m.x, m.y);
    this.addXP(m.def.xp);
    if (m.def.drop && this.rand() < 0.5) this.items.push({ kind: m.def.drop, x: m.x, y: m.y, bob: 0, dropped: true });
    if (m.boss) {
      this.spawnEffect('e:big_explosion', m.x, 0.3, m.y, 3.5, 1.4);
      this.shake(1.2);
      for (const o of this.monsters) if (o.def.minion && !o.dead) this.killMonster(o);
      this.items.push({ kind: 'xp_orb', x: m.x, y: m.y, bob: 0 });
      this.ctx.hooks.bossDead?.(m);
      this.message(t('{name} has fallen! The exit is open.', { name: t(m.def.name) }), 'boss');
    }
    if (m.kind === 'boss_minion' || m.kind === 'eye' || m.kind === 'gargoyle') this.spawnEffect('e:explosion', m.x, 0.3 + m.fly, m.y, 1.0, 0.6);
  }

  updateMonsters(dt) {
    const p = this.p;
    const W = this.L.width;
    const spMul = this.diff.speed;
    for (const m of this.monsters) {
      m.anim += dt;
      m.flash = Math.max(0, m.flash - dt);
      if (m.dead) { m.st += dt; continue; }
      const dxp = p.x - m.x, dyp = p.y - m.y, dist = Math.hypot(dxp, dyp);
      if (m.state === 'idle') {
        m.seenT -= dt;
        if (m.seenT <= 0) {
          m.seenT = 0.2 + this.rand() * 0.2;
          if (!p.dead && dist < 24) {
            const facing = Math.abs(wrapAngle(Math.atan2(dyp, dxp) - m.angle)) < 1.2 || dist < 3 || m.boss;
            if (facing && this.los(m.x, m.y, p.x, p.y) && (!m.ambush || dist < 9)) this.alertMonster(m);
          }
        }
        if (this.rand() < dt * 0.03) this.sfx('monster_idle', m.x, m.y, { voice: m.def.voice, volume: 0.5 });
        continue;
      }
      if (m.state === 'pain') { m.st -= dt; if (m.st <= 0) m.state = 'chase'; continue; }
      m.cd -= dt;
      m.react -= dt;
      if (m.state === 'attack') {
        m.st += dt;
        m.angle = Math.atan2(dyp, dxp);
        const dur = m.boss ? 0.7 : 0.55;
        if (!m.struck && m.st > dur * 0.45) { m.struck = true; this.monsterAttack(m, dist); }
        if (m.st >= dur) { m.state = 'chase'; m.cd = m.def.cd * (0.7 + this.rand() * 0.6) * (m.boss ? 1 / (1 + m.phase * 0.35) : 1) * Math.max(0.7, this.diff.react); }
        continue;
      }
      // chase
      if (p.dead) continue;
      const canSee = dist < 30 && this.los(m.x, m.y, p.x, p.y);
      if (m.boss) this.bossThink(m, dt, dist, canSee);
      const range = m.def.attack === 'melee' ? m.def.range + PLAYER_R : m.def.range;
      const wantsMelee = m.def.melee && dist < 1.3;
      if (canSee && m.cd <= 0 && m.react <= 0 && (dist < range || wantsMelee)) {
        const chance = m.def.attack === 'melee' || wantsMelee ? 1 : clamp(1.4 - dist / range, 0.35, 1);
        if (this.rand() < chance * dt * 8 || m.boss) { m.state = 'attack'; m.st = 0; m.struck = false; m.melee = wantsMelee || m.def.attack === 'melee'; continue; }
      }
      // reaper teleport
      if (m.def.teleport && canSee && dist > 6 && this.rand() < dt * 0.15) this.teleportNear(m, 2.5);
      // movement: direct if visible and close, else follow the flow field
      let tx = p.x, ty = p.y;
      const stopDist = m.def.attack === 'melee' ? m.def.range * 0.8 : m.boss ? 3 : 2.2;
      if (!(canSee && dist < 9)) {
        const ci = Math.floor(m.y) * W + Math.floor(m.x);
        const fd = this.flow[ci];
        let best = fd >= 0 ? fd : 9999, bx = -1, by = -1;
        for (const [ddx, ddy] of DIRS) {
          const ni = ci + ddx + ddy * W, v = this.flow[ni];
          if (v >= 0 && v < best) { best = v; bx = (ci % W) + ddx; by = Math.floor(ci / W) + ddy; }
        }
        if (bx >= 0) { tx = bx + 0.5; ty = by + 0.5; } else if (!canSee) { tx = m.x + Math.cos(m.angle); ty = m.y + Math.sin(m.angle); }
      } else if (dist < stopDist && m.def.attack !== 'melee') {
        // strafe around the player instead of standing still
        const side = (Math.floor(this.time * 0.5 + m.x) % 2) ? 1 : -1;
        tx = m.x - dyp / dist * side; ty = m.y + dxp / dist * side;
      }
      const mdx = tx - m.x, mdy = ty - m.y, md = Math.hypot(mdx, mdy);
      if (md > 0.01) {
        let sp = m.def.speed * spMul * dt;
        if (m.boss && m.phase >= 2) sp *= 1.3;
        const ux = mdx / md, uy = mdy / md;
        m.angle = Math.atan2(uy, ux);
        const moved = this.move(m, ux * sp, uy * sp, m.r);
        if (!moved) {
          // try to open a door in the way, else wiggle
          const fx = Math.floor(m.x + ux * (m.r + 0.3)), fy = Math.floor(m.y + uy * (m.r + 0.3));
          const d = this.door(fx, fy);
          if (d && d.kind === 'normal') this.openDoor(d, false);
          else this.move(m, -uy * sp * 0.7, ux * sp * 0.7, m.r);
        }
      }
    }
    // remove long-dead minions
    if (this.monsters.length > 400) this.monsters = this.monsters.filter((m) => !(m.dead && m.def.minion));
  }

  teleportNear(m, r) {
    for (let k = 0; k < 20; k++) {
      const a = this.rand() * TAU, d = r + this.rand() * 3;
      const x = this.p.x + Math.cos(a) * d, y = this.p.y + Math.sin(a) * d;
      if (!this.collide(x, y, m.r, m) && this.los(x, y, this.p.x, this.p.y)) {
        this.spawnEffect('e:teleport', m.x, 0, m.y, 1.2, 0.6);
        m.x = x; m.y = y;
        this.spawnEffect('e:teleport', x, 0, y, 1.2, 0.6);
        this.sfx('teleport', x, y);
        return true;
      }
    }
    return false;
  }

  bossThink(m, dt, dist, canSee) {
    const frac = m.hp / m.maxHp;
    const newPhase = frac < 0.33 ? 2 : frac < 0.66 ? 1 : 0;
    if (newPhase > m.phase) { m.phase = newPhase; this.sfx('boss_roar', m.x, m.y, { voice: m.def.voice }); this.shake(0.6); this.message(t('{name} grows furious!', { name: t(m.def.name) }), 'boss'); }
    const T = m.timers;
    T.b -= dt; T.c -= dt;
    const alive = (k) => this.monsters.filter((o) => !o.dead && o.kind === k).length;
    switch (m.kind) {
      case 'boss_golem':
        if (T.b <= 0 && dist < 3.5) { T.b = 4; this.shockwave(m, 3.5, 30); }
        break;
      case 'boss_queen':
        if (T.c <= 0) { T.c = 9 - m.phase * 2; if (alive('spider') < 6) for (let k = 0; k < 2 + m.phase; k++) this.summon(m, 'spider'); }
        break;
      case 'boss_lich':
        if (T.b <= 0 && canSee) { T.b = 7 - m.phase * 1.5; this.teleportNear(m, 5); }
        if (T.c <= 0) { T.c = 10 - m.phase * 2; if (alive('skeleton') + alive('boss_minion') < 7) { this.summon(m, 'skeleton'); this.summon(m, 'boss_minion'); if (m.phase) this.summon(m, 'boss_minion'); } }
        break;
      case 'boss_doom':
        if (T.c <= 0) { T.c = 11 - m.phase * 3; if (alive('boss_minion') < 8) for (let k = 0; k < 2 + m.phase; k++) this.summon(m, 'boss_minion'); }
        if (T.b <= 0 && dist < 4) { T.b = 5 - m.phase; this.shockwave(m, 4, 35); }
        break;
    }
  }

  summon(m, kind) {
    for (let k = 0; k < 12; k++) {
      const a = this.rand() * TAU, d = m.r + 1 + this.rand() * 1.5;
      const x = m.x + Math.cos(a) * d, y = m.y + Math.sin(a) * d;
      if (!this.collide(x, y, 0.3)) {
        const s = this.spawnMonster(kind, x, y, a);
        s.alert = true; s.state = 'chase'; s.react = 0.5;
        this.spawnEffect('e:teleport', x, 0, y, 1, 0.5);
        this.sfx('teleport', x, y, { volume: 0.6 });
        return;
      }
    }
  }

  shockwave(m, radius, dmg) {
    this.spawnEffect('e:big_explosion', m.x, 0, m.y, radius * 1.2, 0.8);
    this.sfx('explosion', m.x, m.y);
    this.shake(0.9);
    const d = Math.hypot(this.p.x - m.x, this.p.y - m.y);
    if (d < radius) this.hurtPlayer(dmg * (1 - d / radius) * this.diff.dmg, m.x, m.y);
  }

  monsterAttack(m, dist) {
    const def = m.def, p = this.p;
    const dmgRoll = () => (def.dmg[0] + this.rand() * (def.dmg[1] - def.dmg[0])) * this.diff.dmg;
    if (m.melee) {
      this.sfx('monster_attack', m.x, m.y, { voice: def.voice });
      const md = def.melee ? (def.melee[0] + this.rand() * (def.melee[1] - def.melee[0])) * this.diff.dmg : dmgRoll();
      if (dist < (def.melee ? 1.4 : def.range) + PLAYER_R + 0.15) this.hurtPlayer(md, m.x, m.y);
      return;
    }
    const ang = Math.atan2(p.y - m.y, p.x - m.x);
    const h = 0.45 + m.fly;
    switch (def.attack) {
      case 'hitscan':
      case 'burst': {
        const shots = def.burst || 1;
        for (let k = 0; k < shots; k++) {
          setTimeout(() => {
            if (m.dead || this.p.dead) return;
            this.sfx(def.attack === 'burst' ? 'chaingun' : 'pistol', m.x, m.y, { volume: 0.8, pitch: 0.85 });
            this.addLight(m.x + Math.cos(ang) * 0.4, h, m.y + Math.sin(ang) * 0.4, [1, 0.7, 0.3], 3, 0.06);
            const speed = Math.hypot(p.vx, p.vy);
            const acc = clamp(0.9 - dist * 0.035 - speed * 0.05, 0.15, 0.92) / Math.max(0.6, this.diff.react);
            if (this.los(m.x, m.y, p.x, p.y) && this.rand() < acc) this.hurtPlayer(dmgRoll(), m.x, m.y);
            else this.sfx('ricochet', p.x + (this.rand() - 0.5) * 2, p.y + (this.rand() - 0.5) * 2, { volume: 0.5 });
          }, k * 110);
        }
        break;
      }
      case 'proj': {
        const n = def.spread || 1;
        for (let k = 0; k < n; k++) {
          const a = ang + (k - (n - 1) / 2) * 0.12 + (this.rand() - 0.5) * 0.05;
          this.fireProjectile('monster', def.proj, m.x + Math.cos(a) * (m.r + 0.1), h, m.y + Math.sin(a) * (m.r + 0.1), a, def.pspeed, dmgRoll(), { homing: def.homing });
        }
        this.sfx(def.proj === 'acid' ? 'acid' : def.proj === 'shadow_orb' ? 'shadow_orb' : 'fireball', m.x, m.y);
        break;
      }
      case 'beam': {
        this.sfx('lightning', m.x, m.y);
        this.beam(m.x, h, m.y, p.x, 0.45, p.y, [0.6, 0.8, 1]);
        if (this.los(m.x, m.y, p.x, p.y) && this.rand() < 0.8) this.hurtPlayer(dmgRoll(), m.x, m.y);
        break;
      }
      case 'boss': this.bossAttack(m, ang, dist, dmgRoll); break;
    }
  }

  bossAttack(m, ang, dist, dmgRoll) {
    const h = 0.8, ph = m.phase;
    const fan = (proj, n, spread, speed, opts = {}) => {
      for (let k = 0; k < n; k++) {
        const a = ang + (k - (n - 1) / 2) * spread;
        this.fireProjectile('monster', proj, m.x + Math.cos(a) * (m.r + 0.2), opts.h || h, m.y + Math.sin(a) * (m.r + 0.2), a, speed, dmgRoll() * (opts.mul || 0.55), opts);
      }
    };
    this.sfx('monster_attack', m.x, m.y, { voice: m.def.voice });
    switch (m.kind) {
      case 'boss_golem': fan('boss_fire', 3 + ph * 2, 0.16, 8, { mul: 0.6 }); this.sfx('fireball', m.x, m.y); break;
      case 'boss_queen': fan('acid', 5 + ph * 2, 0.13, 9, { mul: 0.4 }); this.sfx('acid', m.x, m.y); break;
      case 'boss_lich': fan('shadow_orb', 2 + ph, 0.35, 6, { homing: 2.0 + ph * 0.5, mul: 0.55, h: 1.0 }); this.sfx('shadow_orb', m.x, m.y); break;
      case 'boss_doom': {
        const pick = this.rand();
        if (pick < 0.4 + ph * 0.1) { fan('rocket', 3 + ph, 0.12, 11, { splash: 40, radius: 2.2, mul: 0.6, h: 1.1 }); this.sfx('rocket_fire', m.x, m.y); }
        else if (pick < 0.75) { fan('cannon_ball', 1, 0, 9, { splash: 70, radius: 3, mul: 1.2, h: 1.2 }); this.sfx('cannon_fire', m.x, m.y); }
        else { fan('boss_fire', 7 + ph * 2, 0.14, 9, { mul: 0.45 }); this.sfx('fireball', m.x, m.y); }
        break;
      }
    }
  }

  // ------------------------------------------------------------ player
  hurtPlayer(amount, fromX, fromY) {
    const p = this.p;
    if (p.dead || this.complete) return;
    if (p.power.shield > 0) { this.sfx('ricochet', p.x, p.y, { volume: 0.4 }); return; }
    amount = Math.max(1, Math.round(amount));
    if (p.armor > 0) {
      const absorbed = Math.min(p.armor, Math.round(amount * (p.armor > 100 ? 0.6 : 0.45)));
      p.armor -= absorbed;
      amount -= absorbed;
    }
    p.health -= amount;
    p.hurt = Math.min(1, p.hurt + 0.25 + amount / 60);
    p.hurtDir = fromX !== undefined ? Math.atan2(fromY - p.y, fromX - p.x) : null;
    p.hurtDirT = 1;
    this.shake(Math.min(0.6, amount / 40));
    this.sfx('player_hurt', undefined, undefined, { volume: 0.8 });
    if (p.health <= 0) {
      p.health = 0;
      p.dead = true;
      p.deathT = 0;
      this.sfx('player_death');
      this.ctx.hooks.death?.();
    }
  }

  addScore(pts, x, y) {
    this.run.score += pts;
    this.stats.score += pts;
    if (x !== undefined) this.floaters.push({ text: `+${pts}`, x, y, h: 0.9, t: 0, color: '#ffd76a' });
  }

  addXP(xp) {
    this.run.xp += xp;
    this.stats.xp += xp;
    this.ctx.hooks.xp?.(xp);
  }

  message(text, kind = 'info') { this.ctx.hooks.message?.(text, kind); }

  sfx(name, x, y, opts = {}) {
    const a = this.ctx.audio;
    if (!a) return;
    if (x !== undefined) a.sfx(name, { ...opts, x, y });
    else a.sfx(name, opts);
  }

  shake(v) { if (this.ctx.settings.screenShake) this.p.shake = Math.min(1.5, this.p.shake + v); }

  giveWeapon(id, announce = true) {
    const run = this.run;
    const had = run.weapons[id];
    run.weapons[id] = true;
    const w = weaponById(id);
    if (w.ammo) run.ammo[w.ammo] = Math.min(AMMO_MAX[w.ammo], run.ammo[w.ammo] + Math.round(({ bullets: 30, shells: 10, rockets: 6, cells: 60 }[w.ammo]) * Math.max(1, this.diff.ammo)));
    if (!had && announce) { this.message(t('You got the {weapon}!', { weapon: t(w.name) }), 'weapon'); this.switchWeapon(id); }
    return true;
  }

  pickup(it) {
    const p = this.p, run = this.run, dv = derived(run);
    if (it.kind.startsWith('w_')) { this.giveWeapon(it.kind.slice(2)); this.sfx('pickup_weapon'); p.pickup = 0.5; return true; }
    const def = ITEMS[it.kind];
    if (!def) return true;
    let used = false;
    if (def.heal) {
      const max = def.over ? dv.maxHealth * 2 : dv.maxHealth;
      if (p.health < max) { p.health = Math.min(max, p.health + Math.round(def.heal * (def.over ? 1 : Math.max(1, this.diff.health * 0.8)))); used = true; }
    }
    if (def.armor) {
      const max = def.over ? 200 : def.armor;
      if (p.armor < max) { p.armor = Math.min(max, Math.max(p.armor, def.over ? p.armor + def.armor : def.armor)); used = true; }
    }
    if (def.ammo) {
      const [k, n] = def.ammo;
      if (run.ammo[k] < AMMO_MAX[k]) { run.ammo[k] = Math.min(AMMO_MAX[k], run.ammo[k] + Math.round(n * (it.dropped ? 0.5 : 1) * Math.max(0.75, Math.sqrt(this.diff.ammo)))); used = true; }
    }
    if (def.key) { p.keys.add(def.key); used = true; }
    if (def.score) { this.addScore(Math.round(def.score * this.diff.score), it.x, it.y); used = true; }
    if (def.xp) { this.addXP(def.xp); used = true; }
    if (def.treasure) { this.stats.treasure++; run.treasure++; }
    if (def.power) { p.power[def.power] = def.time; used = true; if (def.power === 'haste') p.stamina = dv.maxStamina; }
    if (def.map) { this.seen.fill(1); used = true; }
    if (def.life) { run.lives++; used = true; }
    if (!used) return false;
    this.sfx(def.sfx);
    p.pickup = Math.min(1, p.pickup + 0.4);
    this.message(t(def.msg), def.key ? 'key' : def.power || def.life ? 'power' : 'pickup');
    return true;
  }

  switchWeapon(id) {
    const p = this.p;
    if (!this.run.weapons[id] || (p.weapon === id && p.wstate !== 'lower')) return;
    p.nextWeapon = id;
    if (p.wstate !== 'lower') { p.wstate = 'lower'; p.wtimer = 0.16; }
    p.charge = 0;
  }

  cycleWeapon(dir) {
    const owned = WEAPONS.filter((w) => this.run.weapons[w.id] && (!w.ammo || this.run.ammo[w.ammo] >= w.use));
    if (!owned.length) return;
    const cur = owned.findIndex((w) => w.id === (this.p.nextWeapon || this.p.weapon));
    const nxt = owned[(cur + dir + owned.length) % owned.length];
    this.switchWeapon(nxt.id);
  }

  bestWeapon() {
    const order = ['plasma', 'chaingun', 'shotgun', 'lightning', 'rocket', 'pistol', 'cannon', 'knife'];
    for (const id of order) { const w = weaponById(id); if (this.run.weapons[id] && (!w.ammo || this.run.ammo[w.ammo] >= w.use)) return id; }
    return 'knife';
  }

  tryUse() {
    const p = this.p;
    const dx = Math.cos(p.angle), dy = Math.sin(p.angle);
    // exit switch
    const sw = this.L.exit.switch;
    const ray = this.castRay(p.x, p.y, dx, dy, 1.6);
    if (ray.dist < 1.6 && ray.cx === sw.x && ray.cy === sw.y) {
      if (this.boss && !this.boss.dead) { this.sfx('door_locked'); this.message(t('Defeat {name} first!', { name: t(this.boss.def.name) }), 'warn'); return; }
      this.sfx('switch');
      this.finishLevel();
      return;
    }
    if (ray.dist < 1.6 && ray.door) { this.openDoor(ray.door, true); return; }
    // try the cell in front (doors on corners)
    for (const r of [0.7, 1.2]) {
      const d = this.door(Math.floor(p.x + dx * r), Math.floor(p.y + dy * r));
      if (d) { this.openDoor(d, true); return; }
    }
    this.sfx('player_land', undefined, undefined, { volume: 0.3 });
  }

  openDoor(d, byPlayer) {
    if (d.state === 'opening' || d.state === 'open') { if (d.kind !== 'secret') d.timer = 4; return; }
    if (d.kind === 'secret') {
      if (!byPlayer) return;
      d.state = 'opening';
      this.stats.secrets++; this.run.secrets++;
      this.addScore(Math.round(500 * this.diff.score));
      this.addXP(40);
      this.sfx('secret');
      this.message(t('You found a secret!'), 'secret');
      return;
    }
    if (d.kind !== 'normal' && !this.p.keys.has(d.kind)) {
      if (byPlayer && (!d.lockMsgT || this.time - d.lockMsgT > 1.2)) { d.lockMsgT = this.time; this.sfx('door_locked', d.x + 0.5, d.y + 0.5); this.message(d.kind === 'red' ? t('You need the red key.') : d.kind === 'blue' ? t('You need the blue key.') : t('You need the gold key.'), 'warn'); }
      return;
    }
    d.state = 'opening';
    d.timer = 4;
    this.sfx('door_open', d.x + 0.5, d.y + 0.5);
  }

  updateDoors(dt) {
    const r = this.ctx.renderer;
    let changed = false;
    for (const d of this.doors) {
      const before = d.open;
      if (d.state === 'opening') {
        d.open = Math.min(1, d.open + dt * (d.kind === 'secret' ? 0.7 : 1.8));
        if (d.open >= 1) d.state = 'open';
      } else if (d.state === 'open' && d.kind !== 'secret') {
        d.timer -= dt;
        if (d.timer <= 0) {
          const occupied = (Math.floor(this.p.x) === d.x && Math.floor(this.p.y) === d.y) ||
            this.monsters.some((m) => !m.dead && Math.abs(m.x - d.x - 0.5) < 0.5 + m.r && Math.abs(m.y - d.y - 0.5) < 0.5 + m.r) ||
            Math.hypot(this.p.x - d.x - 0.5, this.p.y - d.y - 0.5) < 0.5 + PLAYER_R;
          if (occupied) d.timer = 1; else { d.state = 'closing'; this.sfx('door_close', d.x + 0.5, d.y + 0.5); }
        }
      } else if (d.state === 'closing') {
        const occupied = Math.hypot(this.p.x - d.x - 0.5, this.p.y - d.y - 0.5) < 0.55 + PLAYER_R || this.monsters.some((m) => !m.dead && Math.hypot(m.x - d.x - 0.5, m.y - d.y - 0.5) < 0.55 + m.r);
        if (occupied) { d.state = 'opening'; } else {
          d.open = Math.max(0, d.open - dt * 1.8);
          if (d.open <= 0) d.state = 'closed';
        }
      }
      if ((before < 0.6) !== (d.open < 0.6)) { r?.setOcc(d.x, d.y, d.open < 0.6); changed = true; }
      if ((before < 0.9) !== (d.open < 0.9)) changed = true;
    }
    if (changed) this.computeFlow();
  }

  // ------------------------------------------------------------ weapons
  fire(dt, held) {
    const p = this.p, run = this.run;
    const w = weaponById(p.weapon);
    if (p.wstate !== 'ready' || p.cd > 0) { if (!held) p.charge = 0; return; }
    if (!held) { if (w.charge && p.charge > 0) p.charge = 0; return; }
    if (w.ammo && run.ammo[w.ammo] < w.use) {
      this.sfx('empty');
      p.cd = 0.4;
      const best = this.bestWeapon();
      if (best !== p.weapon) this.switchWeapon(best);
      return;
    }
    if (w.charge) {
      if (p.charge === 0) this.sfx('cannon_charge');
      p.charge += dt;
      if (p.charge < w.charge) return;
      p.charge = 0;
    }
    if (w.ammo) run.ammo[w.ammo] -= w.use;
    const haste = p.power.haste > 0 ? 0.75 : 1;
    p.cd = w.cd * haste;
    p.fireT = 0;
    p.fireFrame = 0;
    this.sfx(w.sfx);
    if (w.after) setTimeout(() => this.sfx(w.after, undefined, undefined, { volume: 0.7 }), 380);
    this.shake(w.shake * 0.6);
    p.recoil = Math.min(1, (p.recoil || 0) + w.shake);
    const dv = derived(run);
    const berserk = p.power.strength > 0;
    const dmgMul = dv.damage * (berserk ? 2 : 1);
    const ex = p.x + Math.cos(p.angle) * 0.3, ey = p.y + Math.sin(p.angle) * 0.3;
    if (w.light) { p.muzzle = 0.07; this.addLight(ex, EYE, ey, w.light, w.id === 'cannon' ? 8 : 5, 0.07); }
    if (w.id !== 'knife') this.noise(p.x, p.y, 22);
    const roll = () => w.dmg[0] + this.rand() * (w.dmg[1] - w.dmg[0]);
    if (w.melee) {
      let best = null, bd = 1e9;
      for (const m of this.monsters) {
        if (m.dead) continue;
        const d = Math.hypot(m.x - p.x, m.y - p.y) - m.r;
        if (d > w.melee) continue;
        if (Math.abs(wrapAngle(Math.atan2(m.y - p.y, m.x - p.x) - p.angle)) > 0.6) continue;
        if (d < bd) { bd = d; best = m; }
      }
      if (best) { this.damageMonster(best, roll() * dv.melee * (berserk ? 4 : 1), p.x, p.y, 'melee'); this.sfx('flesh_hit', best.x, best.y); }
      const bar = this.hitDecor(p.x, p.y, Math.cos(p.angle), Math.sin(p.angle), w.melee + 0.3);
      if (bar) this.damageDecor(bar.d, roll());
      return;
    }
    if (w.proj) {
      const a = p.angle;
      this.fireProjectile('player', w.proj, p.x + Math.cos(a) * 0.35, EYE - 0.12, p.y + Math.sin(a) * 0.35, a, w.speed, roll() * dmgMul, { splash: w.splash ? w.splash * dmgMul : 0, radius: w.radius });
      return;
    }
    if (w.beam) {
      const hit = this.hitscan(p.angle + (this.rand() - 0.5) * 0.01, w.beam);
      const endD = hit.dist;
      const tx = p.x + Math.cos(p.angle) * endD, ty = p.y + Math.sin(p.angle) * endD;
      this.beam(ex, EYE - 0.15, ey, tx, 0.45, ty, [0.55, 0.75, 1]);
      if (hit.monster) this.damageMonster(hit.monster, roll() * dmgMul, p.x, p.y, 'beam');
      else if (hit.decor) this.damageDecor(hit.decor, roll());
      return;
    }
    const pellets = w.pellets || 1;
    const spread = (w.spread || 0) * (p.weapon === 'chaingun' ? 1 + Math.min(1, (p.recoil || 0)) : 1);
    for (let k = 0; k < pellets; k++) {
      const a = p.angle + (this.rand() - 0.5) * 2 * spread;
      const hit = this.hitscan(a, 48);
      if (hit.monster) this.damageMonster(hit.monster, roll() * dmgMul, p.x, p.y, 'bullet');
      else if (hit.decor) this.damageDecor(hit.decor, roll());
      else if (hit.dist < 48) {
        const hx = p.x + Math.cos(a) * (hit.dist - 0.03), hy = p.y + Math.sin(a) * (hit.dist - 0.03);
        const hh = EYE - 0.05 + (this.rand() - 0.5) * 0.15;
        this.spawnEffect('e:sparks', hx, hh - 0.12, hy, 0.25, 0.2, 2);
        this.spawnParticles(hx, hh, hy, 3, [1, 0.75, 0.35], 2.5, 'spark');
        if (k === 0 && this.rand() < 0.3) this.sfx('bullet_hit', hx, hy, { volume: 0.5 });
      }
    }
  }

  hitDecor(x, y, dx, dy, maxD) {
    let best = null;
    for (const d of this.decor) {
      if (!d.def.explode || d.hp <= 0) continue;
      const ox = d.x - x, oy = d.y - y;
      const t = ox * dx + oy * dy;
      if (t < 0 || t > maxD) continue;
      const px = ox - dx * t, py = oy - dy * t;
      if (px * px + py * py < 0.3 * 0.3 && (!best || t < best.t)) best = { d, t };
    }
    return best;
  }

  hitscan(a, maxD) {
    const p = this.p, dx = Math.cos(a), dy = Math.sin(a);
    const wall = this.castRay(p.x, p.y, dx, dy, maxD);
    let best = null, bt = wall.dist;
    for (const m of this.monsters) {
      if (m.dead) continue;
      const ox = m.x - p.x, oy = m.y - p.y;
      const t = ox * dx + oy * dy;
      if (t < 0 || t > bt) continue;
      const px = ox - dx * t, py = oy - dy * t;
      const r = m.r + 0.08;
      if (px * px + py * py < r * r) { bt = t; best = m; }
    }
    const dec = this.hitDecor(p.x, p.y, dx, dy, bt);
    if (dec && dec.t < bt) return { dist: dec.t, decor: dec.d };
    return { dist: bt, monster: best };
  }

  damageDecor(d, amount) {
    d.hp -= amount;
    if (d.hp > 0) return;
    // barrel explosion
    d.kind = 'barrel_burst'; d.def = DECOR.barrel_burst;
    this.solidDecor = this.decor.filter((o) => o.def.block);
    this.explode(d.x, 0.35, d.y, 110 * this.diff.dmg ** 0 , 2.6, 'player', true);
    this.sfx('barrel_explode', d.x, d.y);
  }

  fireProjectile(owner, kind, x, h, y, angle, speed, dmg, opts = {}) {
    this.projectiles.push({ owner, kind, x, h, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, speed, dmg, splash: opts.splash || 0, radius: opts.radius || 0, homing: opts.homing || 0, life: 6, anim: 0 });
  }

  explode(x, h, y, dmg, radius, owner, barrel) {
    this.spawnEffect(radius > 3.5 ? 'e:big_explosion' : 'e:explosion', x, Math.max(0, h - radius * 0.35), y, radius * 0.9, 0.7);
    this.addLight(x, h + 0.2, y, [1.4, 0.7, 0.3], radius * 2.6, 0.45);
    this.spawnParticles(x, h, y, 24, [1, 0.6, 0.2], 5, 'spark');
    this.spawnParticles(x, h, y, 10, [0.25, 0.22, 0.2], 1.5, 'smoke');
    if (!barrel) this.sfx(radius > 3.5 ? 'cannon_fire' : 'explosion', x, y);
    this.shake(Math.min(1, radius / 5) * (Math.hypot(this.p.x - x, this.p.y - y) < 8 ? 1 : 0.3));
    for (const m of this.monsters) {
      if (m.dead) continue;
      const d = Math.hypot(m.x - x, m.y - y) - m.r;
      if (d < radius && this.los(x, y, m.x, m.y)) this.damageMonster(m, dmg * (1 - Math.max(0, d) / radius), x, y, 'splash');
    }
    for (const dc of this.decor) {
      if (dc.def.explode && dc.hp > 0 && Math.hypot(dc.x - x, dc.y - y) < radius) setTimeout(() => dc.hp > 0 && this.damageDecor(dc, 999), 120);
    }
    const pd = Math.hypot(this.p.x - x, this.p.y - y);
    if (pd < radius && this.los(x, y, this.p.x, this.p.y)) this.hurtPlayer(dmg * (1 - pd / radius) * (owner === 'player' ? 0.5 : 1), x, y);
  }

  updateProjectiles(dt) {
    const p = this.p;
    const keep = [];
    for (const pr of this.projectiles) {
      pr.life -= dt; pr.anim += dt;
      if (pr.homing && pr.owner === 'monster' && !p.dead) {
        const want = Math.atan2(p.y - pr.y, p.x - pr.x), cur = Math.atan2(pr.vy, pr.vx);
        const na = cur + clamp(wrapAngle(want - cur), -pr.homing * dt, pr.homing * dt);
        pr.vx = Math.cos(na) * pr.speed; pr.vy = Math.sin(na) * pr.speed;
      }
      let alive = pr.life > 0;
      const steps = Math.max(1, Math.ceil(pr.speed * dt / 0.2));
      for (let s = 0; s < steps && alive; s++) {
        pr.x += pr.vx * dt / steps; pr.y += pr.vy * dt / steps;
        if (this.blocksMove(Math.floor(pr.x), Math.floor(pr.y))) { alive = false; break; }
        if (pr.owner === 'player') {
          for (const m of this.monsters) {
            if (m.dead) continue;
            if (Math.hypot(m.x - pr.x, m.y - pr.y) < m.r + 0.12) { if (!pr.splash) this.damageMonster(m, pr.dmg, pr.x - pr.vx, pr.y - pr.vy, 'proj'); else this.damageMonster(m, pr.dmg, pr.x, pr.y, 'proj'); alive = false; break; }
          }
          const dc = this.decor.find((d) => d.def.explode && d.hp > 0 && Math.hypot(d.x - pr.x, d.y - pr.y) < 0.3);
          if (dc) { this.damageDecor(dc, 999); alive = false; }
        } else if (!p.dead && Math.hypot(p.x - pr.x, p.y - pr.y) < PLAYER_R + 0.15) {
          if (!pr.splash) this.hurtPlayer(pr.dmg, pr.x - pr.vx, pr.y - pr.vy);
          alive = false;
        }
      }
      if (alive) { keep.push(pr); continue; }
      // impact
      const bx = pr.x - pr.vx * 0.02, by = pr.y - pr.vy * 0.02;
      if (pr.splash) this.explode(bx, pr.h, by, pr.splash, pr.radius, pr.owner);
      else {
        const fx = { fireball: 'e:explosion', boss_fire: 'e:explosion', plasma: 'e:plasma_splash', acid: 'e:ichor_green', shadow_orb: 'e:magic_burst', lightning_bolt: 'e:sparks', bullet_tracer: 'e:sparks' }[pr.kind] || 'e:sparks';
        this.spawnEffect(fx, bx, pr.h - 0.25, by, pr.kind === 'boss_fire' ? 1.2 : 0.6, 0.35);
        this.sfx(pr.kind === 'acid' ? 'acid_hit' : pr.kind === 'plasma' ? 'bullet_hit' : 'fireball_hit', bx, by, { volume: 0.7 });
        const c = PROJ_LIGHT[pr.kind] || [1, 0.6, 0.3];
        this.addLight(bx, pr.h, by, c, 3, 0.2);
      }
    }
    this.projectiles = keep;
  }

  beam(x0, h0, y0, x1, h1, y1, color) {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(2, Math.ceil(d / 0.5));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.effects.push({ frame: 'p:lightning_bolt', x: x0 + (x1 - x0) * t + (this.rand() - 0.5) * 0.1, h: h0 + (h1 - h0) * t - 0.2 + (this.rand() - 0.5) * 0.12, y: y0 + (y1 - y0) * t + (this.rand() - 0.5) * 0.1, size: 0.45, t: 0, life: 0.09, frames: 4, pass: 2 });
    }
    this.addLight((x0 + x1) / 2, (h0 + h1) / 2, (y0 + y1) / 2, color, 4.5, 0.08);
  }

  // ------------------------------------------------------------ effects
  spawnEffect(prefix, x, h, y, size, life, pass = 2) {
    const n = this.ctx.assets.anim[prefix] || 1;
    this.effects.push({ frame: prefix, x, h, y, size, t: 0, life, frames: n, pass });
  }

  spawnParticles(x, h, y, n, color, speed, kind) {
    if (this.particles.length > 700) return;
    const q = this.ctx.settings.particles;
    n = Math.round(n * q);
    for (let i = 0; i < n; i++) {
      const a = this.rand() * TAU, s = speed * (0.3 + this.rand() * 0.7);
      this.particles.push({
        x, h, y, vx: Math.cos(a) * s * 0.5, vh: (this.rand() * 0.8 + (kind === 'smoke' ? 0.2 : 0.4)) * s * 0.6, vy: Math.sin(a) * s * 0.5,
        life: kind === 'smoke' ? 1.2 + this.rand() : 0.35 + this.rand() * 0.5, t: 0, color, kind,
        size: kind === 'smoke' ? 0.25 : kind === 'blood' ? 0.05 + this.rand() * 0.04 : 0.035,
      });
    }
  }

  addLight(x, h, y, color, radius, life) { this.tempLights.push({ x, h, y, color, radius, life, t: 0 }); }

  updateEffects(dt) {
    this.effects = this.effects.filter((e) => (e.t += dt) < e.life);
    this.particles = this.particles.filter((pt) => {
      pt.t += dt;
      if (pt.t >= pt.life) return false;
      pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.h += pt.vh * dt;
      if (pt.kind === 'smoke') { pt.vh = 0.3; pt.size += dt * 0.25; } else pt.vh -= 9 * dt;
      if (pt.h < 0.01) { pt.h = 0.01; pt.vh *= -0.3; pt.vx *= 0.5; pt.vy *= 0.5; }
      return true;
    });
    this.tempLights = this.tempLights.filter((l) => (l.t += dt) < l.life);
    this.floaters = this.floaters.filter((f) => (f.t += dt) < 1.2);
  }

  // ------------------------------------------------------------ main update
  update(dt, input) {
    if (this.complete) return;
    this.time += dt;
    const p = this.p, run = this.run, dv = derived(run);
    if (!p.dead) { this.levelTime += dt; run.time += dt; }
    // powerups
    for (const k of Object.keys(p.power)) { p.power[k] -= dt; if (p.power[k] <= 0) { delete p.power[k]; this.message(k === 'strength' ? t('Berserk wore off') : k === 'shield' ? t('Invulnerability wore off') : t('Haste wore off'), 'info'); } }
    // turning
    if (!p.dead) {
      p.angle = wrapAngle(p.angle + input.turn);
      // movement with acceleration and friction
      const sprinting = input.run && (input.fwd || input.strafe) && (p.stamina > 0 || p.power.haste) && !p.exhausted;
      if (sprinting && !p.power.haste) p.stamina = Math.max(0, p.stamina - 22 * dt);
      else p.stamina = Math.min(dv.maxStamina, p.stamina + dv.staminaRegen * dt * (input.fwd || input.strafe ? 0.6 : 1));
      if (p.stamina <= 0 && !p.exhausted) { p.exhausted = true; this.sfx('player_breath'); }
      if (p.exhausted && p.stamina > dv.maxStamina * 0.3) p.exhausted = false;
      const maxSp = (sprinting ? 5.4 : 3.3) * (p.power.haste ? 1.3 : 1) * (this.onLiquid('water') ? 0.7 : 1);
      const ca = Math.cos(p.angle), sa = Math.sin(p.angle);
      let wx = ca * input.fwd - sa * input.strafe, wy = sa * input.fwd + ca * input.strafe;
      const wl = Math.hypot(wx, wy);
      if (wl > 1) { wx /= wl; wy /= wl; }
      const accel = 14;
      p.vx += (wx * maxSp - p.vx) * Math.min(1, accel * dt);
      p.vy += (wy * maxSp - p.vy) * Math.min(1, accel * dt);
      const before = [p.x, p.y];
      this.move(p, p.vx * dt, p.vy * dt, PLAYER_R);
      const real = Math.hypot(p.x - before[0], p.y - before[1]) / Math.max(dt, 1e-4);
      // bump-open doors
      if (wl > 0.1) {
        const fx = Math.floor(p.x + wx * 0.5), fy = Math.floor(p.y + wy * 0.5);
        const d = this.door(fx, fy);
        if (d && d.kind !== 'secret' && d.state === 'closed') this.openDoor(d, true);
      }
      p.bobAmt += ((real > 0.5 ? Math.min(1, real / 4) : 0) - p.bobAmt) * Math.min(1, 8 * dt);
      const prevBob = Math.sin(p.bob);
      p.bob += dt * (6 + real * 1.4);
      if (prevBob > 0 && Math.sin(p.bob) <= 0 && p.bobAmt > 0.3) this.sfx('footstep', undefined, undefined, { volume: 0.25 + p.bobAmt * 0.2 });
      // hazards
      if (this.onLiquid('lava') || this.onLiquid('slime')) {
        p.hazardT = (p.hazardT || 0) - dt;
        if (p.hazardT <= 0) { p.hazardT = 0.6; this.hurtPlayer(this.onLiquid('lava') ? 8 : 5, undefined); if (this.onLiquid('lava')) this.sfx('lava_hiss'); }
      }
      // actions
      if (input.use) this.tryUse();
      if (input.weapon) this.switchWeapon(input.weapon);
      if (input.cycle) this.cycleWeapon(input.cycle);
      // pickups
      for (let i = this.items.length - 1; i >= 0; i--) {
        const it = this.items[i];
        if (Math.abs(it.x - p.x) < 0.5 && Math.abs(it.y - p.y) < 0.5 && this.pickup(it)) this.items.splice(i, 1);
      }
    } else {
      p.deathT += dt;
      p.vx = p.vy = 0;
    }
    // weapon state machine
    p.cd = Math.max(0, p.cd - dt);
    p.recoil = Math.max(0, (p.recoil || 0) - dt * 2.5);
    p.muzzle = Math.max(0, p.muzzle - dt);
    if (p.fireFrame >= 0) { p.fireT += dt; if (p.fireT > 0.22) p.fireFrame = -1; }
    if (p.wstate === 'lower') {
      p.wtimer -= dt;
      if (p.wtimer <= 0) {
        p.weapon = p.nextWeapon || p.weapon; p.nextWeapon = null; run.current = p.weapon;
        this.ctx.hooks.weapon?.(p.weapon);
        this.sfx('weapon_switch', undefined, undefined, { volume: 0.6 });
        p.wstate = 'raise'; p.wtimer = 0.18;
      }
    } else if (p.wstate === 'raise') { p.wtimer -= dt; if (p.wtimer <= 0) p.wstate = 'ready'; }
    if (!p.dead) this.fire(dt, input.fire);

    this.flowT -= dt;
    if (this.flowT <= 0) { this.flowT = 0.3; this.computeFlow(); }
    this.updateMonsters(dt);
    this.updateProjectiles(dt);
    this.updateDoors(dt);
    this.updateEffects(dt);
    for (const it of this.items) it.bob += dt * 2.5;
    for (const d of this.decor) d.anim += dt;
    // camera effects decay
    p.shake = Math.max(0, p.shake - dt * 2.2);
    p.hurt = Math.max(0, p.hurt - dt * 1.6);
    p.pickup = Math.max(0, p.pickup - dt * 2);
    p.hurtDirT = Math.max(0, (p.hurtDirT || 0) - dt);
    // automap reveal
    this.seenT -= dt;
    if (this.seenT <= 0) { this.seenT = 0.25; this.reveal(); }
    // combat intensity for the music
    const near = this.monsters.reduce((s, m) => s + (m.alert && !m.dead && Math.hypot(m.x - p.x, m.y - p.y) < 14 ? 1 : 0), 0);
    this.intensity = clamp(near / 4 + (this.boss && this.boss.alert && !this.boss.dead ? 1 : 0), 0, 1);
  }

  onLiquid(kind) {
    const L = this.L, i = Math.floor(this.p.y) * L.width + Math.floor(this.p.x);
    return L.floorMat[i] === L.liquidSlot && L.liquid === kind;
  }

  reveal() {
    const p = this.p, L = this.L;
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * TAU, dx = Math.cos(a), dy = Math.sin(a);
      const r = this.castRay(p.x, p.y, dx, dy, 14);
      for (let t = 0; t <= r.dist + 0.5; t += 0.5) {
        const cx = Math.floor(p.x + dx * t), cy = Math.floor(p.y + dy * t);
        if (cx >= 0 && cy >= 0 && cx < L.width && cy < L.height) this.seen[cy * L.width + cx] = 1;
      }
    }
  }

  finishLevel() {
    if (this.complete) return;
    this.complete = true;
    const run = this.run, st = this.stats, n = this.L.n, ds = this.diff.score;
    const killPct = st.totalMonsters ? st.kills / st.totalMonsters : 1;
    const secretPct = st.totalSecrets ? st.secrets / st.totalSecrets : 1;
    const treasurePct = st.totalTreasure ? st.treasure / st.totalTreasure : 1;
    const par = 60 + (this.L.width * this.L.height) / 12;
    const bonus = {
      level: Math.round(1000 * n * ds),
      kills: Math.round(killPct >= 1 ? 2000 * n * ds : 0),
      secrets: Math.round(secretPct >= 1 && st.totalSecrets ? 1500 * n * ds : 0),
      time: Math.round(Math.max(0, par - this.levelTime) * 20 * ds),
    };
    const total = bonus.level + bonus.kills + bonus.secrets + bonus.time;
    run.score += total;
    // progression: XP, strength and stamina grow with every level won
    const xpGain = 150 * n + Math.round(killPct * 100 * n) + st.secrets * 50;
    const strGain = 1 + (secretPct >= 1 && st.totalSecrets ? 1 : 0) + (this.L.boss ? 2 : 0);
    const staGain = 1 + (killPct >= 1 ? 1 : 0) + (this.L.boss ? 2 : 0);
    run.xp += xpGain; run.strength += strGain; run.stamina += staGain;
    run.kills += st.kills;
    run.health = this.p.health; run.armor = this.p.armor; run.current = this.p.weapon;
    const summary = { n, name: this.L.name, time: this.levelTime, par, killPct, secretPct, treasurePct, bonus, total, xpGain, strGain, staGain, stats: { ...st } };
    run.history.push({ n, time: Math.round(this.levelTime), kills: st.kills, secrets: st.secrets });
    this.sfx('level_complete');
    this.ctx.hooks.complete?.(summary);
  }

  // ------------------------------------------------------------ render scene
  buildScene(settings) {
    const p = this.p, L = this.L, assets = this.ctx.assets, sprites = [];
    const anim = assets.anim;
    const fr = (prefix, t, fps, loop = true) => {
      const n = anim[prefix] || 1;
      let i = Math.floor(t * fps);
      i = loop ? i % n : Math.min(n - 1, i);
      return `${prefix}:${i}`;
    };
    const lightsAll = [];
    // monsters
    for (const m of this.monsters) {
      const art = assets.monsterArt[m.kind] || { worldSize: 1 };
      const pre = `m:${m.kind}:`;
      let frame;
      if (m.dead) frame = fr(pre + 'death', m.st, 9, false);
      else if (m.state === 'pain') frame = fr(pre + 'pain', 0, 1);
      else if (m.state === 'attack') frame = fr(pre + 'attack', m.st / (m.boss ? 0.7 : 0.55) * (anim[pre + 'attack'] || 3) / 1, 1, false);
      else if (m.state === 'chase') frame = fr(pre + 'walk', m.anim, 6 * m.def.speed / 1.8 + 3);
      else frame = fr(pre + 'idle', m.anim, 2);
      const bob = m.fly && !m.dead ? m.fly + Math.sin(m.anim * 2.5) * 0.06 : 0;
      const ws = art.worldSize;
      const ghost = m.def.ghost && !m.dead;
      const hit = m.flash > 0 ? [2.2, 1.4, 1.4] : null;
      sprites.push({ frame, x: m.x, y: bob, z: m.y, w: ws, h: ws, pass: ghost ? 1 : 0, alpha: ghost ? 0.72 : 1, tint: hit || (m.boss && m.phase === 2 ? [1.25, 0.85, 0.85] : undefined), flags: (Math.sin(m.angle - p.angle) > 0.4 && m.state === 'chase' ? 0 : 0) });
      if (!m.dead && settings.shadows !== false) sprites.push({ frame: 'x:shadow', x: m.x, y: 0.005, z: m.y, w: m.r * 2.6, h: m.r * 2.6, flags: 1, pass: 1, alpha: m.fly ? 0.4 : 0.7 });
      if (m.boss && !m.dead) lightsAll.push({ x: m.x, y: 1.2, z: m.y, r: 1.2, g: 0.45, b: 0.2, radius: 6, shadow: false, prio: 2 });
    }
    // items
    for (const it of this.items) {
      const big = it.kind.startsWith('w_') ? 0.7 : 0.5;
      const b = Math.sin(it.bob) * 0.03 + 0.03;
      sprites.push({ frame: fr(`i:${it.kind}`, it.bob, 2), x: it.x, y: b, z: it.y, w: big, h: big, emis: 1 + Math.sin(it.bob * 2) * 0.3 });
      if (it.kind.startsWith('key_') || it.kind.startsWith('power') || it.kind === 'megasphere' || it.kind === 'xp_orb' || it.kind === 'lifeup') {
        const c = { key_red: [1, 0.15, 0.1], key_blue: [0.2, 0.45, 1], key_gold: [1, 0.8, 0.2], power_strength: [1, 0.15, 0.1], power_shield: [1, 0.85, 0.3], power_haste: [0.3, 0.6, 1], megasphere: [0.5, 0.9, 1], xp_orb: [0.7, 0.3, 1], lifeup: [1, 0.3, 0.4] }[it.kind];
        lightsAll.push({ x: it.x, y: 0.4, z: it.y, r: c[0] * 0.7, g: c[1] * 0.7, b: c[2] * 0.7, radius: 2.5, shadow: false, prio: 0 });
      }
    }
    // decorations
    for (const d of this.decor) {
      const def = d.def;
      const prefix = `d:${d.kind}`;
      const n = anim[prefix] || 1;
      const frame = `${prefix}:${n > 1 ? Math.floor(d.anim * 8) % n : 0}`;
      if (def.flat) sprites.push({ frame, x: d.x, y: 0, z: d.y, w: 1, h: 1, flags: 1, pass: 1 });
      else sprites.push({ frame, x: d.x, y: def.top ? L.wallHeight - 1 : 0, z: d.y, w: 1, h: 1 });
    }
    // projectiles
    for (const pr of this.projectiles) {
      const size = { cannon_ball: 0.9, boss_fire: 0.7, rocket: 0.45, plasma: 0.35, fireball: 0.5, acid: 0.4, shadow_orb: 0.5 }[pr.kind] || 0.4;
      sprites.push({ frame: fr(`p:${pr.kind}`, pr.anim, 14), x: pr.x, y: pr.h - size / 2, z: pr.y, w: size, h: size, pass: 2, flags: 2 });
      const c = PROJ_LIGHT[pr.kind] || [1, 0.6, 0.3];
      lightsAll.push({ x: pr.x, y: pr.h, z: pr.y, r: c[0], g: c[1], b: c[2], radius: pr.kind === 'cannon_ball' ? 6 : 3.2, shadow: true, prio: 3 });
      if (pr.kind === 'rocket' && this.rand() < 0.5) this.spawnParticles(pr.x, pr.h, pr.y, 1, [0.4, 0.4, 0.4], 0.3, 'smoke');
    }
    // effects
    for (const e of this.effects) {
      const i = Math.min(e.frames - 1, Math.floor((e.t / e.life) * e.frames));
      sprites.push({ frame: `${e.frame}:${i}`, x: e.x, y: e.h, z: e.y, w: e.size, h: e.size, pass: e.pass, flags: e.pass === 2 ? 2 : 0, alpha: e.pass === 1 ? 1 - e.t / e.life * 0.5 : 1 });
    }
    // particles
    for (const pt of this.particles) {
      const fade = 1 - pt.t / pt.life;
      if (pt.kind === 'spark') sprites.push({ frame: 'x:dot', x: pt.x, y: pt.h, z: pt.y, w: pt.size * 2, h: pt.size * 2, pass: 2, flags: 2, tint: pt.color.map((c) => c * 3 * fade) });
      else if (pt.kind === 'smoke') sprites.push({ frame: 'x:glow', x: pt.x, y: pt.h, z: pt.y, w: pt.size, h: pt.size, pass: 1, alpha: 0.35 * fade, tint: pt.color });
      else sprites.push({ frame: 'x:dot', x: pt.x, y: pt.h, z: pt.y, w: pt.size, h: pt.size, pass: 1, alpha: fade, tint: pt.color });
    }
    // dynamic lights
    for (const l of this.tempLights) {
      const k = 1 - l.t / l.life;
      lightsAll.push({ x: l.x, y: l.h, z: l.y, r: l.color[0] * k * 2, g: l.color[1] * k * 2, b: l.color[2] * k * 2, radius: l.radius, shadow: true, prio: 4 });
    }
    // flickering static lights near the player get a small animated dynamic component
    const near = this.flicker.map((l) => [l, (l.x - p.x) ** 2 + (l.y - p.y) ** 2]).filter((a) => a[1] < 100).sort((a, b) => a[1] - b[1]).slice(0, 4);
    for (const [l] of near) {
      const f = Math.sin(this.time * 13 + l.x * 7) * 0.5 + Math.sin(this.time * 7.3 + l.y * 3) * 0.5;
      lightsAll.push({ x: l.x, y: l.h + 0.1, z: l.y, r: l.color[0] * (0.25 + f * 0.12), g: l.color[1] * (0.25 + f * 0.12), b: l.color[2] * (0.25 + f * 0.12), radius: l.radius * 0.8, shadow: true, prio: 1 });
    }
    // exit switch glow (green once usable)
    if (this.exitLight) {
      const ok = !this.boss || this.boss.dead;
      const pulse = 0.8 + 0.2 * Math.sin(this.time * 4);
      lightsAll.push({ x: this.exitLight.x, y: 0.6, z: this.exitLight.y, r: (ok ? 0.2 : 1.2) * pulse, g: (ok ? 1.2 : 0.2) * pulse, b: 0.25 * pulse, radius: 3.5, shadow: false, prio: 1 });
    }
    // player powerup aura
    if (p.power.strength > 0) lightsAll.push({ x: p.x, y: 0.4, z: p.y, r: 0.5, g: 0.05, b: 0.05, radius: 3, shadow: false, prio: 2 });
    // choose lights: priority then distance
    for (const l of lightsAll) l._s = l.prio * 100 - ((l.x - p.x) ** 2 + (l.z - p.y) ** 2) - (l.radius < 0 ? 1e9 : 0);
    lightsAll.sort((a, b) => b._s - a._s);

    // camera
    const shake = p.shake * p.shake;
    const sx = (this.rand() - 0.5) * shake * 0.06, sa = (this.rand() - 0.5) * shake * 0.03;
    const bobY = settings.headBob ? Math.abs(Math.sin(p.bob)) * 0.035 * p.bobAmt : 0;
    let eye = EYE + bobY - 0.0175 * p.bobAmt + sx;
    if (p.dead) eye = Math.max(0.12, EYE - p.deathT * 0.6);
    const view = { x: p.x, z: p.y, eye, angle: p.angle + sa, pitch: 0 };
    // weapon view model
    const w = weaponById(p.weapon);
    let layer = 0;
    const wf = assets.weapon(p.weapon, this.ctx.quality.weaponQuality);
    if (p.fireFrame >= 0 && wf.fire.length) layer = wf.fire[Math.min(wf.fire.length - 1, Math.floor((p.fireT / Math.max(0.08, Math.min(0.22, w.cd))) * wf.fire.length))];
    if (w.charge && p.charge > 0 && wf.fire.length) layer = wf.fire[0];
    const wb = settings.headBob ? 1 : 0.3;
    let lower = 0;
    if (p.wstate === 'lower') lower = 1 - p.wtimer / 0.16;
    else if (p.wstate === 'raise') lower = p.wtimer / 0.18;
    if (p.dead) lower = Math.min(1, p.deathT * 2);
    const light = this.ctx.renderer.lightAt(p.x, p.y);
    const amb = L.themeDef.ambient;
    const wl = [light[0] * 0.9 + amb[0] * 3 + 0.08, light[1] * 0.9 + amb[1] * 3 + 0.08, light[2] * 0.9 + amb[2] * 3 + 0.08];
    for (const tl of this.tempLights) { const k = 1 - tl.t / tl.life; const d = Math.hypot(tl.x - p.x, tl.y - p.y); if (d < tl.radius) { const a = (1 - d / tl.radius) * k; wl[0] += tl.color[0] * a; wl[1] += tl.color[1] * a; wl[2] += tl.color[2] * a; } }
    const weapon = {
      layer, light: wl, flash: p.muzzle > 0 ? 1 : 0, lower,
      bobX: Math.sin(p.bob * 0.5) * 0.045 * p.bobAmt * wb + (this.rand() - 0.5) * (p.recoil || 0) * 0.01,
      bobY: -Math.abs(Math.cos(p.bob * 0.5)) * 0.05 * p.bobAmt * wb - (p.recoil || 0) * 0.05 + (w.charge && p.charge ? Math.sin(this.time * 60) * 0.006 : 0),
      tint: p.power.strength > 0 ? [1.3, 0.8, 0.8] : undefined,
    };
    // screen flashes
    let flash = [0, 0, 0, 0];
    if (p.hurt > 0) flash = [0.6, 0.02, 0.0, Math.min(0.6, p.hurt * 0.55)];
    else if (p.pickup > 0) flash = [1, 0.85, 0.4, p.pickup * 0.18];
    if (p.power.shield > 0) flash = [1, 0.85, 0.3, 0.12 + 0.04 * Math.sin(this.time * 6)];
    if (p.dead) flash = [0.35, 0, 0, Math.min(0.7, p.deathT * 0.5)];
    const doorsR = this.doors;
    return {
      view,
      scene: {
        sprites, doors: doorsR, lights: lightsAll.map((l) => ({ x: l.x, y: l.y, z: l.z, r: l.r, g: l.g, b: l.b, radius: l.radius, shadow: l.shadow })),
        weapon: p.dead && p.deathT > 0.6 ? null : weapon, flash, time: this.time,
        switchOn: this.complete, aberration: p.hurt * 0.6 + (p.power.haste ? 0.15 : 0),
        saturation: p.dead ? 0.3 : p.power.strength ? 1.25 : 1.08,
        grade: L.theme === 'hell' ? [1.08, 0.96, 0.92] : L.theme === 'tech' ? [0.95, 1.0, 1.08] : L.theme === 'manor' ? [1.02, 0.98, 1.03] : [1.04, 1, 0.95],
      },
    };
  }
}

const PROJ_LIGHT = {
  fireball: [1.2, 0.5, 0.15], boss_fire: [1.4, 0.55, 0.15], plasma: [0.3, 0.6, 1.4], rocket: [1.2, 0.6, 0.25], acid: [0.4, 1.2, 0.2],
  shadow_orb: [0.8, 0.25, 1.3], cannon_ball: [0.4, 1.6, 0.4], lightning_bolt: [0.6, 0.8, 1.4], bullet_tracer: [1, 0.8, 0.4],
};
export { EYE };
