import { generateLevel, WALL, DOOR, SECRET } from '../web/static/js/levels.js';
import { Game, newRun } from '../web/static/js/game.js';
globalThis.setTimeout = (f) => f(); // run delayed shots immediately
let bad = 0;
for (const d of ['super-easy', 'normal', 'insane']) for (let n = 1; n <= 40; n++) {
  const L = generateLevel(n, d);
  const W = L.width;
  // solvability: iterative BFS collecting keys
  const keys = new Set();
  let reach;
  for (let it = 0; it < 5; it++) {
    reach = new Uint8Array(W * L.height);
    const q = [Math.floor(L.start.y) * W + Math.floor(L.start.x)]; reach[q[0]] = 1;
    while (q.length) { const c = q.pop(); for (const o of [1, -1, W, -W]) { const nn = c + o; if (reach[nn]) continue; const v = L.cells[nn]; if (v === WALL || v === SECRET) continue; if (v === DOOR) { const dd = L.doors.find((x) => x.y * W + x.x === nn); if (dd.kind !== 'normal' && !keys.has(dd.kind)) continue; } reach[nn] = 1; q.push(nn); } }
    for (const t of L.things) if (t.kind && t.kind.startsWith('key_') && reach[Math.floor(t.y) * W + Math.floor(t.x)]) keys.add(t.kind.slice(4));
  }
  const ok = reach[L.exit.y * W + L.exit.x];
  const startSolid = L.cells[Math.floor(L.start.y) * W + Math.floor(L.start.x)] !== 0;
  if (!ok || startSolid) { bad++; console.log('UNSOLVABLE', d, n, L.layout); }
  // simulate
  const run = newRun(d, n);
  run.weapons = { knife: true, pistol: true, shotgun: true, chaingun: true, rocket: true, plasma: true, lightning: true, cannon: true };
  run.ammo = { bullets: 200, shells: 50, rockets: 50, cells: 300 };
  const g = new Game(L, run, { audio: null, renderer: { setOcc() {}, lightAt: () => [1, 1, 1] }, assets: { anim: {}, monsterArt: {}, weapon: () => ({ fire: [1, 2], frames: [] }) }, settings: { screenShake: true, headBob: true, particles: 1 }, hooks: {}, quality: { weaponQuality: 1 } });
  try {
    for (let i = 0; i < 900; i++) {
      const w = ['pistol', 'shotgun', 'rocket', 'plasma', 'lightning', 'cannon', 'chaingun'][Math.floor(i / 120) % 7];
      g.update(1 / 60, { fwd: Math.sin(i * 0.01), strafe: Math.cos(i * 0.013) * 0.5, turn: 0.02, fire: true, run: i % 200 < 100, use: i % 30 === 0, weapon: i % 120 === 0 ? w : null });
      if (i % 50 === 0) g.buildScene({ headBob: true });
      if (g.p.dead) { g.p.dead = false; g.p.health = 100; }
    }
  } catch (e) { bad++; console.log('CRASH', d, n, e.stack); break; }
  if (d === 'normal' && n % 10 === 0) console.log(n, 'kills', g.stats.kills, '/', g.stats.totalMonsters, 'proj', g.projectiles.length, 'boss', g.boss && g.boss.hp);
}
console.log('bad', bad);
