import { generateLevel } from '../web/static/js/levels.js';
import { Game, newRun } from '../web/static/js/game.js';
globalThis.setTimeout = (f) => f();
for (const n of [10, 20, 30, 40]) {
  const L = generateLevel(n, 'normal');
  const run = newRun('normal', n);
  run.weapons.cannon = true; run.weapons.rocket = true; run.ammo = { bullets: 200, shells: 50, rockets: 50, cells: 300 }; run.current = 'rocket';
  let done = null, dmgTaken = 0;
  const g = new Game(L, run, { audio: null, renderer: { setOcc() {}, lightAt: () => [1, 1, 1] }, assets: { anim: {}, monsterArt: {}, weapon: () => ({ fire: [1], frames: [] }) }, settings: { screenShake: false, particles: 1 }, hooks: { complete: (s) => { done = s; } }, quality: {} });
  const b = g.boss;
  g.p.x = b.x - 7; g.p.y = b.y; g.p.angle = 0; g.p.weapon = 'rocket';
  let t = 0;
  for (; t < 240 * 60 && !b.dead; t++) {
    g.p.health = 500; g.p.angle = Math.atan2(b.y - g.p.y, b.x - g.p.x);
    const h0 = g.p.health;
    g.update(1 / 60, { fwd: 0, strafe: 0, turn: 0, fire: true, weapon: t % 600 === 0 ? (g.p.weapon === 'rocket' ? 'plasma' : 'rocket') : null });
    dmgTaken += Math.max(0, h0 - g.p.health);
    run.ammo.rockets = 50; run.ammo.cells = 300;
  }
  const minions = g.monsters.filter((m) => !m.boss).length;
  // walk to switch and use
  const sw = L.exit.switch;
  g.p.x = sw.x + 0.5 + sw.dir[0]; g.p.y = sw.y + 0.5 + sw.dir[1]; g.p.angle = Math.atan2(-sw.dir[1], -sw.dir[0]);
  g.update(1/60, { fwd:0,strafe:0,turn:0,fire:false,use:true });
  console.log(n, b.kind, 'dead', b.dead, 'secs', (t / 60).toFixed(1), 'dmgTaken', Math.round(dmgTaken), 'spawned', minions, 'complete', !!done, done && done.strGain);
}
