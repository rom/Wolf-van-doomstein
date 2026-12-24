// Asset pipeline: runs the procedural art generators (materials, monsters,
// objects) for what a level needs, caches the results and hands them to the
// renderer. Falls back to simple placeholders if a generator fails.
'use strict';
import { makeCanvas } from './util.js';
import { lang, t } from './i18n.js';
import { DECOR, MONSTERS, ITEMS, WEAPONS } from './data.js';

let T = null, M = null, O = null;
export async function loadArtModules() {
  const imp = async (path) => { try { return await import(path); } catch (e) { console.error('art module failed', path, e); return null; } };
  [T, M, O] = await Promise.all([imp('./art/textures.js'), imp('./art/monsters.js'), imp('./art/objects.js')]);
}

const yieldUI = () => new Promise((r) => setTimeout(r, 0));
const asF = (x) => (x && x.color ? x : { color: x, emissive: null });
const asList = (x) => (Array.isArray(x) ? x.map(asF) : [asF(x)]);

function placeholder(w, h, color, label) {
  const c = makeCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = color; g.fillRect(w * 0.15, h * 0.1, w * 0.7, h * 0.9);
  g.fillStyle = '#fff'; g.font = `${Math.max(8, w / 10)}px sans-serif`; g.textAlign = 'center';
  if (label) g.fillText(label.slice(0, 10), w / 2, h / 2);
  return { color: c, emissive: null };
}
function placeholderMaterial(id, size) {
  const c = makeCanvas(size, size), g = c.getContext('2d');
  let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  g.fillStyle = `hsl(${h},25%,35%)`; g.fillRect(0, 0, size, size);
  g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = size / 32;
  for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(0, (i * size) / 4); g.lineTo(size, (i * size) / 4); g.stroke(); }
  const n = makeCanvas(4, 4), ng = n.getContext('2d'); ng.fillStyle = 'rgb(128,128,255)'; ng.fillRect(0, 0, 4, 4);
  return { albedo: c, normal: n, spec: null, emissive: null };
}

// Small helper sprites drawn here: blob shadow, particle dot, soft glow.
function extras() {
  const out = new Map();
  const mk = (size, draw) => { const c = makeCanvas(size, size); draw(c.getContext('2d'), size); return c; };
  out.set('x:shadow', { color: mk(64, (g, s) => { const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s); }), emissive: null });
  out.set('x:dot', { color: mk(32, (g, s) => { const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s); }), emissive: null });
  out.set('x:glow', { color: mk(64, (g, s) => { const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s); }), emissive: null });
  return out;
}

export const MONSTER_ANIMS = ['idle', 'walk', 'attack', 'pain', 'death'];

export class Assets {
  constructor() {
    this.matCache = new Map();
    this.monCache = new Map();
    this.objCache = new Map();
    this.anim = {}; // prefix -> frame count
    this.monsterArt = {};
    this.weaponFrames = new Map();
    this.hudIcons = null;
  }

  material(id, size) {
    const key = `${id}@${size}` + (/^(door_exit|switch_)/.test(id) ? lang() : ''); // these have words on them
    if (!this.matCache.has(key)) {
      let m = null;
      try { m = T && T.makeMaterial(id, size); } catch (e) { console.error('material', id, e); }
      this.matCache.set(key, m && m.albedo ? m : placeholderMaterial(id, size));
    }
    return this.matCache.get(key);
  }

  monster(id, q) {
    const key = `${id}@${q}`;
    if (!this.monCache.has(key)) {
      let fr = null;
      try { fr = M && M.makeMonsterFrames(id, q); } catch (e) { console.error('monster', id, e); }
      if (!fr) {
        const p = placeholder(256 * q, 256 * q, '#844', id);
        fr = { idle: [p], walk: [p, p], attack: [p], pain: [p], death: [p] };
      }
      const norm = {};
      for (const a of MONSTER_ANIMS) norm[a] = asList(fr[a] || fr.idle || fr.walk);
      this.monCache.set(key, norm);
      const art = (M && M.MONSTER_ART && M.MONSTER_ART[id]) || {};
      this.monsterArt[id] = { worldSize: art.worldSize || (MONSTERS[id] && MONSTERS[id].boss ? 2.6 : 1.0) };
    }
    return this.monCache.get(key);
  }

  obj(kind, id, q) {
    const key = `${kind}:${id}@${q}`;
    if (!this.objCache.has(key)) {
      let r = null;
      try {
        if (O) {
          if (kind === 'i') r = asList(O.makePickupSprite(id, q));
          else if (kind === 'd') r = asList(O.makeDecorationFrames(id, q));
          else if (kind === 'p') r = asList(O.makeProjectileFrames(id, q));
          else if (kind === 'e') r = asList(O.makeEffectFrames(id, q));
        }
      } catch (e) { console.error('object', kind, id, e); }
      if (!r || !r.length || !r[0].color) {
        const sz = kind === 'd' ? 256 : kind === 'i' ? 128 : 64;
        r = [placeholder(sz * q, sz * q, kind === 'p' || kind === 'e' ? '#fa4' : '#668', id)];
      }
      this.objCache.set(key, r);
    }
    return this.objCache.get(key);
  }

  weapon(id, q) {
    const key = `${id}@${q}`;
    if (!this.weaponFrames.has(key)) {
      let fr = null;
      try { fr = O && O.makeWeaponFrames(id, q); } catch (e) { console.error('weapon', id, e); }
      let list;
      if (fr && fr.idle) {
        const fire = asList(fr.fire || []);
        const reload = asList(fr.reload || []);
        list = { frames: [asF(fr.idle), ...fire, ...reload], fire: fire.map((_, i) => 1 + i), reload: reload.map((_, i) => 1 + fire.length + i) };
      } else {
        const p = placeholder(640 * q, 400 * q, '#555', id);
        list = { frames: [p, p], fire: [1], reload: [] };
      }
      this.weaponFrames.set(key, list);
    }
    return this.weaponFrames.get(key);
  }

  icons() {
    if (!this.hudIcons) {
      try { this.hudIcons = (O && O.makeHudIcons(1)) || {}; } catch (e) { console.error('icons', e); this.hudIcons = {}; }
    }
    return this.hudIcons;
  }

  /**
   * Builds everything a level needs. progress(fraction, label) is called as work proceeds.
   * Returns { materials:[...], frames: Map }.
   */
  async buildLevel(L, quality, progress = () => {}) {
    const matSize = quality.textureSize;
    const q = quality.spriteQuality;
    const steps = [];
    const materials = [];
    L.materials.forEach((id, i) => steps.push([t('Carving {name}', { name: t(id.replace(/_/g, ' ')) }), () => { materials[i] = this.material(id, matSize); }]));
    const frames = extras();
    const add = (prefix, list) => { list.forEach((f, i) => frames.set(`${prefix}:${i}`, f)); this.anim[prefix] = list.length; };
    const monsters = new Set(L.things.filter((t) => t.type === 'monster').map((t) => t.kind));
    if (L.boss) monsters.add('boss_minion');
    if ([...monsters].some((m) => m === 'boss_queen')) monsters.add('spider');
    if ([...monsters].some((m) => m === 'boss_lich')) monsters.add('skeleton');
    for (const m of monsters) {
      steps.push([t('Summoning {name}', { name: MONSTERS[m] ? t(MONSTERS[m].name) : m }), () => {
        const fr = this.monster(m, MONSTERS[m] && MONSTERS[m].boss ? Math.min(1, q * 1.0) : q);
        for (const a of MONSTER_ANIMS) add(`m:${m}:${a}`, fr[a]);
      }]);
    }
    steps.push([t('Forging items'), () => {
      for (const id of Object.keys(ITEMS)) add(`i:${id}`, this.obj('i', id, q));
      for (const w of WEAPONS) if (w.id !== 'knife') add(`i:w_${w.id}`, this.obj('i', `w_${w.id}`, q));
    }]);
    const decor = new Set(L.things.filter((t) => t.type === 'decor').map((t) => t.kind));
    if (decor.has('barrel')) decor.add('barrel_burst');
    steps.push([t('Furnishing'), () => { for (const d of decor) add(`d:${d}`, this.obj('d', d, q)); }]);
    steps.push([t('Loading projectiles'), () => {
      for (const p of ['fireball', 'plasma', 'rocket', 'acid', 'shadow_orb', 'lightning_bolt', 'cannon_ball', 'boss_fire', 'bullet_tracer']) add(`p:${p}`, this.obj('p', p, q));
      for (const e of ['explosion', 'big_explosion', 'blood', 'ichor_green', 'sparks', 'smoke', 'teleport', 'xp_burst', 'muzzle_smoke', 'plasma_splash', 'magic_burst']) add(`e:${e}`, this.obj('e', e, q));
    }]);
    for (let k = 0; k < steps.length; k++) {
      progress(k / steps.length, steps[k][0]);
      await yieldUI();
      steps[k][1]();
    }
    progress(1, t('Lighting the torches'));
    await yieldUI();
    // keep caches from growing without bound on small devices
    if (q < 1) for (const key of [...this.monCache.keys()]) if (!monsters.has(key.split('@')[0])) this.monCache.delete(key);
    return { materials, frames };
  }
}

export const DECOR_DEFS = DECOR;
