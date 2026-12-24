// HUD, overlay effects (crosshair, damage indicators, score floaters,
// minimap and automap) and the menu screens.
'use strict';
import { escapeHtml, formatTime, clamp } from './util.js';
import { WEAPONS, weaponById, AMMO_MAX, DIFFICULTIES, rankFor, MONSTERS } from './data.js';
import { WALL, DOOR, SECRET } from './levels.js';
import { derived } from './game.js';
import { UI_THEMES, ACTIONS } from './settings.js';
import { keyLabel } from './input.js';
import { N_, t, locale } from './i18n.js';
import { showFlags } from './flags.js';

const $ = (sel, root = document) => root.querySelector(sel);

export function applyTheme(settings) {
  const th = UI_THEMES[settings.get('theme')] || UI_THEMES.classic;
  const r = document.documentElement;
  r.dataset.theme = settings.get('theme');
  r.dataset.font = th.font;
  const acc = settings.get('accent') || th.accent;
  r.style.setProperty('--accent', acc);
  r.style.setProperty('--accent2', th.accent2);
  r.style.setProperty('--bg', th.bg);
  r.style.setProperty('--panel', th.panel);
  r.style.setProperty('--text', th.text);
  r.style.setProperty('--muted', th.muted);
  r.style.setProperty('--hud-scale', settings.get('hudScale'));
  r.style.setProperty('--hud-opacity', settings.get('hudOpacity'));
  r.style.setProperty('--touch-opacity', settings.get('touchOpacity'));
  r.classList.toggle('reduce-motion', settings.get('reduceMotion'));
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = th.bg;
}

const AMMO_NAMES = { bullets: N_('bullets'), shells: N_('shells'), rockets: N_('rockets'), cells: N_('cells') };

// ---------------------------------------------------------------- HUD
export class HUD {
  constructor(settings) {
    this.settings = settings;
    this.root = $('#hud');
    this.el = {};
    for (const id of ['h-level', 'h-levelname', 'h-score', 'h-kills', 'h-secrets', 'h-time', 'h-health', 'h-healthbar', 'h-armor', 'h-armorbar', 'h-stambar', 'h-rank', 'h-xp', 'h-str', 'h-sta', 'h-lives', 'h-wname', 'h-ammo', 'h-ammotype', 'h-slots', 'h-ammotable', 'h-keys', 'bossbar', 'bossname', 'bosshp', 'messages', 'powerups', 'fps', 'minimap']) this.el[id] = document.getElementById(id);
    this.cache = {};
    this.minimap = this.el.minimap.getContext('2d');
    this.fx = document.getElementById('fx');
    this.fxc = this.fx.getContext('2d');
    this.automap = false;
  }

  setIcons(icons) {
    this.icons = icons || {};
    for (const el of document.querySelectorAll('.ico[data-icon]')) {
      const c = this.icons[el.dataset.icon];
      if (c) el.style.backgroundImage = `url(${c.toDataURL()})`;
    }
    const keys = this.el['h-keys'];
    keys.innerHTML = '';
    for (const k of ['red', 'blue', 'gold']) {
      const d = document.createElement('div');
      d.className = 'key'; d.dataset.key = k;
      d.style.setProperty('--kc', { red: '#ff3030', blue: '#3a8bff', gold: '#ffc83a' }[k]);
      const c = this.icons[`key_${k}`];
      if (c) d.style.backgroundImage = `url(${c.toDataURL()})`;
      else d.style.background = { red: '#c22', blue: '#24c', gold: '#ca2' }[k];
      keys.appendChild(d);
    }
  }

  show(on) { this.root.classList.toggle('hidden', !on); if (!on) this.clearFx(); }

  set(id, val, prop = 'textContent') {
    const key = id + prop;
    if (this.cache[key] === val) return;
    this.cache[key] = val;
    if (prop === 'width') this.el[id].style.width = val;
    else this.el[id][prop] = val;
  }

  message(text, kind) {
    const box = this.el.messages;
    const m = document.createElement('div');
    m.className = `msg ${kind || ''}`;
    m.textContent = text;
    box.appendChild(m);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => m.remove(), 3300);
  }

  update(game, fps) {
    const p = game.p, run = game.run, dv = derived(run), L = game.L, st = game.stats;
    this.set('h-level', `${L.n}/40`);
    this.set('h-levelname', t(L.name));
    this.set('h-score', run.score.toLocaleString(locale()));
    this.set('h-kills', `☠ ${st.kills}/${st.totalMonsters}`);
    this.set('h-secrets', `✦ ${st.secrets}/${st.totalSecrets}`);
    this.set('h-time', `⏱ ${formatTime(game.levelTime)}`);
    this.set('h-health', String(Math.ceil(p.health)));
    this.set('h-healthbar', `${clamp(p.health / dv.maxHealth, 0, 1) * 100}%`, 'width');
    this.set('h-armor', String(Math.ceil(p.armor)));
    this.set('h-armorbar', `${clamp(p.armor / 200, 0, 1) * 100}%`, 'width');
    this.set('h-stambar', `${clamp(p.stamina / dv.maxStamina, 0, 1) * 100}%`, 'width');
    this.root.querySelector('.vitals').classList.toggle('low', p.health <= 25);
    this.set('h-rank', t(rankFor(run.xp)));
    this.set('h-xp', run.xp.toLocaleString(locale()));
    this.set('h-str', String(run.strength));
    this.set('h-sta', String(run.stamina));
    this.set('h-lives', '♥'.repeat(Math.min(9, run.lives)) + (run.lives > 9 ? `+${run.lives - 9}` : ''));
    const w = weaponById(p.weapon);
    this.set('h-wname', t(w.name));
    this.set('h-ammo', w.ammo ? String(run.ammo[w.ammo]) : '∞');
    this.set('h-ammotype', w.ammo ? t(AMMO_NAMES[w.ammo]) : t('melee'));
    const ammoEl = this.root.querySelector('.ammo');
    ammoEl.classList.toggle('low', !!w.ammo && run.ammo[w.ammo] <= AMMO_MAX[w.ammo] * 0.1);
    const slotsKey = WEAPONS.map((x) => (run.weapons[x.id] ? 1 : 0)).join('') + p.weapon;
    if (this.cache.slots !== slotsKey) {
      this.cache.slots = slotsKey;
      this.el['h-slots'].innerHTML = WEAPONS.map((x) => `<span class="${run.weapons[x.id] ? 'own' : ''} ${x.id === p.weapon ? 'cur' : ''}">${x.slot}</span>`).join('');
    }
    const ammoKey = Object.values(run.ammo).join(',');
    if (this.cache.ammoT !== ammoKey) {
      this.cache.ammoT = ammoKey;
      this.el['h-ammotable'].innerHTML = Object.entries(run.ammo).map(([k, v]) => `<span class="n">${v}</span><span class="k">/ ${AMMO_MAX[k]} ${t(AMMO_NAMES[k])}</span>`).join('');
    }
    const keysKey = [...p.keys].sort().join();
    if (this.cache.keys !== keysKey) {
      this.cache.keys = keysKey;
      for (const d of this.el['h-keys'].children) d.classList.toggle('have', p.keys.has(d.dataset.key));
    }
    // boss
    const b = game.boss;
    const showBoss = b && b.alert && !b.dead;
    this.el.bossbar.classList.toggle('hidden', !showBoss);
    if (showBoss) { this.set('bossname', t(b.def.name)); this.set('bosshp', `${clamp(b.hp / b.maxHp, 0, 1) * 100}%`, 'width'); }
    // powerups
    const pw = Object.entries(p.power).map(([k, left]) => `<div style="--c:${{ strength: '#f33', shield: '#fc3', haste: '#3af' }[k]}">${{ strength: t('BERSERK'), shield: t('INVULNERABLE'), haste: t('HASTE') }[k]} ${Math.ceil(left)}</div>`).join('');
    this.set('powerups', pw, 'innerHTML');
    this.el.fps.classList.toggle('hidden', !this.settings.get('showFps'));
    if (this.settings.get('showFps')) this.set('fps', `${fps.toFixed(0)} fps`);
    this.el.minimap.classList.toggle('hidden', !this.settings.get('minimap') || this.automap);
    if (this.settings.get('minimap') && !this.automap) this.drawMinimap(game);
  }

  drawMinimap(game) {
    const c = this.el.minimap, g = this.minimap;
    const size = Math.round(c.clientWidth * Math.min(2, window.devicePixelRatio || 1));
    if (size < 8) return; // hidden or collapsed HUD
    if (c.width !== size) { c.width = size; c.height = size; }
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath(); g.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2); g.clip();
    const cell = size / 22;
    g.translate(size / 2, size / 2);
    g.rotate(-game.p.angle - Math.PI / 2);
    this.drawMap(g, game, cell, game.p.x, game.p.y, 12, false);
    g.restore();
    // player arrow
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent2') || '#fc4';
    g.beginPath(); g.moveTo(size / 2, size / 2 - cell * 0.9); g.lineTo(size / 2 + cell * 0.55, size / 2 + cell * 0.6); g.lineTo(size / 2 - cell * 0.55, size / 2 + cell * 0.6); g.closePath(); g.fill();
  }

  drawMap(g, game, cell, cx, cy, radius, full) {
    const L = game.L, W = L.width, seen = game.seen;
    const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(W - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(L.height - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * W + x;
      if (!seen[i]) continue;
      const c = L.cells[i];
      const px = (x - cx) * cell, py = (y - cy) * cell;
      if (c === WALL) {
        // only draw walls next to open space
        let edge = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const n = L.cells[(y + dy) * W + x + dx]; if (n !== undefined && n !== WALL) edge = true; }
        if (!edge) continue;
        g.fillStyle = x === L.exit.switch.x && y === L.exit.switch.y ? '#3f3' : 'rgba(210,190,170,0.85)';
        g.fillRect(px, py, cell + 0.5, cell + 0.5);
      } else if (c === DOOR) {
        const d = game.door(x, y);
        g.fillStyle = { red: '#f33', blue: '#38f', gold: '#fc3', normal: '#b87a3a' }[d.kind] || '#b87a3a';
        g.fillRect(px, py, cell + 0.5, cell + 0.5);
      } else if (c === SECRET) {
        g.fillStyle = game.door(x, y).open > 0 ? 'rgba(255,215,100,.5)' : 'rgba(210,190,170,0.85)';
        g.fillRect(px, py, cell + 0.5, cell + 0.5);
      } else {
        g.fillStyle = L.floorMat[i] === L.liquidSlot ? (L.liquid === 'lava' ? 'rgba(255,90,20,.45)' : L.liquid === 'slime' ? 'rgba(90,255,60,.35)' : 'rgba(60,120,255,.3)') : 'rgba(40,30,25,0.55)';
        g.fillRect(px, py, cell + 0.5, cell + 0.5);
      }
    }
    const dot = (x, y, col, r) => { g.fillStyle = col; g.beginPath(); g.arc((x - cx) * cell, (y - cy) * cell, cell * r, 0, Math.PI * 2); g.fill(); };
    for (const it of game.items) if (seen[Math.floor(it.y) * W + Math.floor(it.x)] && (it.kind.startsWith('key') || full)) dot(it.x, it.y, it.kind.startsWith('key_') ? { key_red: '#f33', key_blue: '#38f', key_gold: '#fc3' }[it.kind] : '#7cf', it.kind.startsWith('key') ? 0.4 : 0.18);
    for (const m of game.monsters) if (!m.dead && m.alert && Math.hypot(m.x - game.p.x, m.y - game.p.y) < (full ? 14 : 10)) dot(m.x, m.y, '#ff3b3b', m.boss ? 0.8 : 0.28);
  }

  /** The overlay canvas: crosshair, hurt indicators, floaters, automap. */
  drawFx(game, renderer) {
    const c = this.fx, g = this.fxc;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    g.clearRect(0, 0, w, h);
    const s = this.settings;
    const accent = s.get('crosshairColor') || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f33';
    const p = game.p;
    const unit = Math.min(w, h) / 100;
    if (this.automap) { this.drawAutomap(game, g, w, h); return; }
    // crosshair
    const ch = s.get('crosshair');
    if (ch !== 'none' && !p.dead) {
      const cx = w / 2, cy = h / 2, r = unit * 1.1 * (1 + (p.recoil || 0) * 1.5);
      g.strokeStyle = accent; g.fillStyle = accent; g.lineWidth = Math.max(1.5, unit * 0.22);
      g.shadowColor = 'rgba(0,0,0,.9)'; g.shadowBlur = unit * 0.4;
      if (ch === 'dot') { g.beginPath(); g.arc(cx, cy, unit * 0.32, 0, Math.PI * 2); g.fill(); } else if (ch === 'circle') { g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(cx, cy, unit * 0.15, 0, Math.PI * 2); g.fill(); } else {
        g.beginPath();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.moveTo(cx + dx * r * 0.5, cy + dy * r * 0.5); g.lineTo(cx + dx * (r + unit * 0.9), cy + dy * (r + unit * 0.9)); }
        g.stroke();
      }
      g.shadowBlur = 0;
      // cannon charge ring
      if (p.charge > 0) { g.strokeStyle = '#6f6'; g.lineWidth = unit * 0.5; g.beginPath(); g.arc(cx, cy, unit * 3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, p.charge / 0.8)); g.stroke(); }
    }
    // damage direction
    if (p.hurtDir !== null && p.hurtDirT > 0) {
      const rel = p.hurtDir - p.angle - Math.PI / 2 + Math.PI;
      g.save(); g.translate(w / 2, h / 2); g.rotate(rel + Math.PI);
      const grd = g.createLinearGradient(0, -unit * 16, 0, -unit * 10);
      grd.addColorStop(0, `rgba(255,20,10,${0.8 * p.hurtDirT})`); grd.addColorStop(1, 'rgba(255,20,10,0)');
      g.fillStyle = grd;
      g.beginPath(); g.moveTo(-unit * 6, -unit * 15); g.quadraticCurveTo(0, -unit * 17, unit * 6, -unit * 15); g.lineTo(unit * 3, -unit * 10); g.lineTo(-unit * 3, -unit * 10); g.closePath(); g.fill();
      g.restore();
    }
    // floating score numbers
    const vp = renderer.lastVP;
    if (vp) {
      g.font = `bold ${Math.round(unit * 2.4)}px ${getComputedStyle(document.documentElement).getPropertyValue('--display')}`;
      g.textAlign = 'center';
      for (const f of game.floaters) {
        const x = f.x, y = f.h + f.t * 0.5, z = f.y;
        const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12], cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13], cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
        if (cw < 0.1) continue;
        const sx = (cx / cw * 0.5 + 0.5) * w, sy = (1 - (cy / cw * 0.5 + 0.5)) * h;
        g.globalAlpha = 1 - f.t / 1.2;
        g.fillStyle = '#000'; g.fillText(f.text, sx + 2, sy + 2);
        g.fillStyle = f.color; g.fillText(f.text, sx, sy);
      }
      g.globalAlpha = 1;
    }
    if (p.dead && p.deathT > 1) {
      g.fillStyle = `rgba(255,60,40,${Math.min(1, p.deathT - 1)})`;
      g.font = `${Math.round(unit * 9)}px ${getComputedStyle(document.documentElement).getPropertyValue('--display')}`;
      g.textAlign = 'center';
      g.fillText(t('YOU DIED'), w / 2, h * 0.45);
    }
  }

  drawAutomap(game, g, w, h) {
    g.fillStyle = 'rgba(5,3,2,0.86)';
    g.fillRect(0, 0, w, h);
    const L = game.L;
    const cell = Math.min(w / (L.width + 4), h / (L.height + 6));
    g.save();
    g.translate(w / 2, h / 2 + cell);
    this.drawMap(g, game, cell, L.width / 2, L.height / 2, Math.max(L.width, L.height), true);
    // player
    const px = (game.p.x - L.width / 2) * cell, py = (game.p.y - L.height / 2) * cell;
    g.translate(px, py); g.rotate(game.p.angle);
    g.fillStyle = '#ffd24a';
    g.beginPath(); g.moveTo(cell * 1.1, 0); g.lineTo(-cell * 0.7, cell * 0.6); g.lineTo(-cell * 0.7, -cell * 0.6); g.closePath(); g.fill();
    g.restore();
    const unit = Math.min(w, h) / 100;
    g.fillStyle = '#fff'; g.textAlign = 'center';
    g.font = `${Math.round(unit * 3.5)}px ${getComputedStyle(document.documentElement).getPropertyValue('--display')}`;
    g.fillText(`${L.n}. ${t(L.name).toUpperCase()}`, w / 2, unit * 5);
  }

  clearFx() { this.fxc.clearRect(0, 0, this.fx.width, this.fx.height); }
}

// ---------------------------------------------------------------- screens
export class Screens {
  constructor(input, audio) {
    this.root = $('#screens');
    this.input = input;
    this.audio = audio;
    this.stack = [];
    input.onMenuKey = (k, e) => this.key(k, e);
  }

  get current() { return this.stack[this.stack.length - 1] || null; }

  /** Writes all open screens again, after a language change. */
  redraw() {
    const i = this.focusables().indexOf(document.activeElement);
    for (const s of this.stack) if (s.opts.redraw) s.opts.redraw(); else s.el.innerHTML = s.html();
    if (i >= 0) this.focusables()[i]?.focus({ preventScroll: true }); else this.focusFirst();
  }

  /** Shows a screen built by html(); handlers: {action: fn}; opts: {dim, title, back, cls}. */
  show(html, handlers = {}, opts = {}) {
    this.clear();
    return this.push(html, handlers, opts);
  }

  push(html, handlers = {}, opts = {}) {
    if (typeof html !== 'function') { const text = html; html = () => text; }
    if (this.current) this.current.el.classList.add('hidden');
    const el = document.createElement('div');
    el.className = `screen ${opts.dim === false ? '' : 'dim'} ${opts.cls || ''}`;
    el.innerHTML = html();
    this.root.appendChild(el);
    const scr = { el, html, handlers, opts };
    this.stack.push(scr);
    this.menuOpen(true);
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled) return;
      this.audio?.sfx('menu_select');
      const fn = handlers[b.dataset.action];
      if (fn) fn(b.dataset.arg, b, e);
    });
    el.addEventListener('mouseover', (e) => { const b = e.target.closest('.btn,.tab,.keybtn,.swatch'); if (b && document.activeElement !== b) { b.focus({ preventScroll: true }); } });
    if (opts.onShow) opts.onShow(el);
    setTimeout(() => this.focusFirst(), 30);
    return el;
  }

  pop() {
    const s = this.stack.pop();
    if (s) { s.el.remove(); if (s.opts.onClose) s.opts.onClose(); }
    if (this.current) { this.current.el.classList.remove('hidden'); if (this.current.opts.onReturn) this.current.opts.onReturn(this.current.el); this.focusFirst(); }
  }

  clear() { while (this.stack.length) { const s = this.stack.pop(); s.el.remove(); } this.menuOpen(false); }

  /** The language flags are for the menus; the minimap has their corner in play. */
  menuOpen(on) { showFlags(on); document.body.classList.toggle('menu-open', on); }

  focusables() {
    if (!this.current) return [];
    return [...this.current.el.querySelectorAll('.btn:not(:disabled), .tab, .keybtn, .swatch, input, select')].filter((e) => e.offsetParent !== null);
  }
  focusFirst() {
    const f = this.focusables();
    const pref = this.current && this.current.el.querySelector('[autofocus], .btn.primary');
    (pref || f[0])?.focus({ preventScroll: true });
  }

  move(dir) {
    const f = this.focusables();
    if (!f.length) return;
    const cur = document.activeElement;
    let i = f.indexOf(cur);
    if (i < 0) { f[0].focus(); return; }
    if (cur.type === 'range' && (dir === 'left' || dir === 'right')) {
      const step = parseFloat(cur.step) || 1;
      cur.value = String(clamp(parseFloat(cur.value) + (dir === 'right' ? step : -step), parseFloat(cur.min), parseFloat(cur.max)));
      cur.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (cur.tagName === 'SELECT' && (dir === 'left' || dir === 'right')) {
      cur.selectedIndex = clamp(cur.selectedIndex + (dir === 'right' ? 1 : -1), 0, cur.options.length - 1);
      cur.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    // spatial navigation: nearest element in the direction
    const r0 = cur.getBoundingClientRect();
    const c0 = [r0.left + r0.width / 2, r0.top + r0.height / 2];
    let best = null, bd = Infinity;
    for (const e of f) {
      if (e === cur) continue;
      const r = e.getBoundingClientRect();
      const c = [r.left + r.width / 2, r.top + r.height / 2];
      const dx = c[0] - c0[0], dy = c[1] - c0[1];
      const ok = dir === 'down' ? dy > 4 : dir === 'up' ? dy < -4 : dir === 'right' ? dx > 4 : dx < -4;
      if (!ok) continue;
      const d = dir === 'down' || dir === 'up' ? Math.abs(dy) + Math.abs(dx) * 2.5 : Math.abs(dx) + Math.abs(dy) * 2.5;
      if (d < bd) { bd = d; best = e; }
    }
    if (!best) best = f[(i + (dir === 'down' || dir === 'right' ? 1 : -1) + f.length) % f.length];
    best.focus();
    best.scrollIntoView({ block: 'nearest' });
    this.audio?.sfx('menu_move');
  }

  activate() {
    const el = document.activeElement;
    if (!el || !this.current || !this.current.el.contains(el)) return;
    if (el.type === 'checkbox') { el.checked = !el.checked; el.dispatchEvent(new Event('change', { bubbles: true })); return; }
    el.click();
  }

  back() {
    const s = this.current;
    if (!s) return;
    if (s.opts.back) { this.audio?.sfx('menu_back'); s.opts.back(); }
  }

  key(k, e) {
    if (!this.current) return false;
    if (e && e.target && e.target.tagName === 'INPUT' && e.target.type === 'text') {
      if (k === 'Enter') { this.activate(); return false; }
      if (k === 'Escape') { this.back(); return true; }
      return false;
    }
    const map = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
    if (map[k]) { this.move(map[k]); return true; }
    if (k === 'Enter' || k === 'Space' || k === 'NumpadEnter') { this.activate(); return true; }
    if (k === 'Escape' || k === 'Backspace') { this.back(); return true; }
    if (this.current.opts.keys && this.current.opts.keys[k]) { this.current.opts.keys[k](); return true; }
    return false;
  }

  pad(cmd) {
    if (!cmd || !this.current) return;
    if (cmd === 'ok') this.activate();
    else if (cmd === 'back') this.back();
    else if (cmd === 'start') { if (this.current.opts.start) this.current.opts.start(); else this.activate(); }
    else this.move(cmd);
  }
}

// ---------------------------------------------------------------- screen builders
const THEME_NAMES = { dungeon: N_('dungeon'), manor: N_('manor'), tech: N_('tech'), hell: N_('hell'), cave: N_('cave'), crypt: N_('crypt') };
const QUALITY_NAMES = { low: N_('low'), medium: N_('medium'), high: N_('high'), ultra: N_('ultra') };

export function titleHtml(state) {
  return `
  <div class="title-top">
    <div class="logo anim"><span class="w1">WOLF</span><span class="w2">van</span><span class="w3">DOOMSTEIN</span></div>
    <p class="tagline">${t('Forty floors of fire and fury')}</p>
  </div>
  <div class="title-bottom">
    <div class="menu">
      ${state.canContinue ? `<button class="btn primary" data-action="continue">${t('Continue')}<span class="sub">${escapeHtml(state.continueText)}</span></button>` : ''}
      <button class="btn ${state.canContinue ? '' : 'primary'}" data-action="new">${t('New game')}</button>
      <button class="btn" data-action="levels">${t('Level select')}</button>
      <button class="btn" data-action="scores">${t('Top 10')}</button>
      <button class="btn" data-action="settings">${t('Settings')}</button>
      <button class="btn" data-action="help">${t('How to play')}</button>
      ${state.framed ? `<button class="btn" data-action="exit">${t('Exit to arcade')}</button>` : ''}
    </div>
    <div class="footer">v${escapeHtml(state.version)} · ${state.touch ? t('Tap a button to begin') : t('Arrow keys / gamepad to choose, Enter to select')}</div>
  </div>`;
}

export function difficultyHtml(current) {
  const skulls = (i) => '☠'.repeat(i + 1);
  return `<h1>${t('Choose your fate')}</h1>
  <div class="diffs">${DIFFICULTIES.map((d, i) => `<button class="btn ${d.id === current ? 'primary' : ''}" data-action="pick" data-arg="${d.id}">${t(d.name)}<span class="skulls">${skulls(i)}</span><span class="sub">${escapeHtml(t(d.desc))} ${t('Lives: {lives}. Score ×{score}.', { lives: d.lives, score: d.score.toLocaleString(locale()) })}</span></button>`).join('')}</div>
  <div class="menu row" style="margin-top:2em"><button class="btn small" data-action="back">${t('Back')}</button></div>`;
}

export function pauseHtml(state) {
  return `<h1>${t('Paused')}</h1>
  <p class="tagline">${escapeHtml(state.levelText)}</p>
  <div class="menu" style="margin-top:1.5em">
    <button class="btn primary" data-action="resume">${t('Resume')}</button>
    <button class="btn" data-action="settings">${t('Settings')}</button>
    <button class="btn" data-action="help">${t('Controls')}</button>
    <button class="btn" data-action="restart">${t('Restart level')}</button>
    <button class="btn" data-action="quit">${t('Quit to title')}</button>
    ${state.framed ? `<button class="btn" data-action="exit">${t('Exit to arcade')}</button>` : ''}
  </div>`;
}

export function levelSelectHtml(levels, unlocked) {
  return `<div class="panelbox"><h2>${t('Level select')}</h2><div class="scroll"><div class="levelgrid">
  ${levels.map((l) => `<button class="btn" data-action="pick" data-arg="${l.n}" ${l.n > unlocked ? 'disabled' : ''}>${l.n}. ${escapeHtml(t(l.name))}<span class="sub">${l.boss ? `☠ ${t('BOSS')} · ` : ''}${t(THEME_NAMES[l.theme])}</span></button>`).join('')}
  </div></div><div class="menu row" style="margin-top:1em"><button class="btn small" data-action="back">${t('Back')}</button></div></div>`;
}

export function scoresHtml(tab, list, highlight, offline) {
  const tabs = [['all', t('All')]].concat(DIFFICULTIES.map((d) => [d.id, t(d.name)]));
  return `<div class="panelbox"><h2>${t('Top 10')}</h2>
  <div class="tabs">${tabs.map(([id, n]) => `<button class="tab ${id === tab ? 'on' : ''}" data-action="tab" data-arg="${id}">${n}</button>`).join('')}</div>
  <div class="scroll">${list === null ? `<div class="empty">${t('Loading…')}</div>` : list.length === 0 ? `<div class="empty">${t('No scores yet. Be the first legend.')}</div>` : `
  <table class="scores"><thead><tr><th>#</th><th>${t('Name')}</th><th class="num">${t('Score')}</th><th class="num">${t('Level')}</th><th>${t('Difficulty')}</th><th class="num">${t('Date')}</th></tr></thead><tbody>
  ${list.map((e, i) => `<tr class="${highlight && e.name === highlight.name && e.score === highlight.score ? 'me' : ''}"><td>${i + 1}</td><td>${escapeHtml(e.name)}${e.won ? ' ♛' : ''}</td><td class="num">${Number(e.score).toLocaleString(locale())}</td><td class="num">${e.level}</td><td>${escapeHtml(t((DIFFICULTIES.find((d) => d.id === e.difficulty) || {}).name || e.difficulty))}</td><td class="num">${e.date ? new Date(e.date).toLocaleDateString(locale()) : ''}</td></tr>`).join('')}
  </tbody></table>`}${offline ? `<div class="empty">${t('Server unreachable — showing scores stored on this device.')}</div>` : ''}</div>
  <div class="menu row" style="margin-top:1em"><button class="btn small" data-action="back">${t('Back')}</button></div></div>`;
}

export function helpHtml(settings) {
  const k = (a) => (settings.get('keys')[a] || []).filter(Boolean).map((c) => `<kbd>${escapeHtml(keyLabel(c))}</kbd>`).join(' / ') || '—';
  return `<div class="panelbox"><h2>${t('How to play')}</h2><div class="scroll"><div class="helpgrid">
  <div><h3>${t('Goal')}</h3>${t('Fight through 40 levels — dungeons, haunted manors, tech bases and hell itself. Find the <b>exit switch</b> on each level and press <b>Use</b> on it. Coloured doors need the matching key. Every 10th level a boss guards the exit; on level 40 waits Doomstein himself.')}</div>
  <div><h3>${t('Growing stronger')}</h3>${t('Every level you win raises your <b>XP</b>, <b>Strength</b> (more damage) and <b>Stamina</b> (more health and sprint). Find all secrets for bonus strength; kill everything for bonus stamina. Bosses give big bonuses.')}</div>
  <div><h3>${t('Keyboard & mouse')}</h3>${t('Move')} ${k('forward')} ${k('back')} ${k('strafeLeft')} ${k('strafeRight')}<br>${t('Turn: mouse or')} ${k('turnLeft')} ${k('turnRight')}<br>${t('Fire')} ${k('fire')} · ${t('Use')} ${k('use')} · ${t('Run')} ${k('run')}<br>${t('Weapons')} 1–8, ${k('nextWeapon')} / ${k('prevWeapon')}<br>${t('Map')} ${k('map')} · ${t('Pause')} ${k('pause')}<br>${t('Click the game to capture the mouse.')}</div>
  <div><h3>${t('Gamepad')}</h3>${t('Left stick move · Right stick turn<br>RT fire · A / X use · LT or L3 run<br>LB / RB change weapon · Y / Back map · Start pause')}</div>
  <div><h3>${t('Touch')}</h3>${t('Left side: virtual stick to move (push fully to run). Right side: drag to turn, tap to use. Hold FIRE (drag it to aim while firing). Buttons for weapons, map and pause.')}</div>
  <div><h3>${t('Tips')}</h3>${t('Secrets hide behind walls that look slightly off — press Use on suspicious walls. Explosive barrels make great traps. Lava and toxic slime hurt. Death Knights block attacks from the front — flank them.')}</div>
  </div></div><div class="menu row" style="margin-top:1em"><button class="btn small" data-action="back">${t('Back')}</button></div></div>`;
}

export function settingsHtml(settings, tab, extra) {
  const v = (k) => settings.get(k);
  const tabs = [['game', t('Game')], ['controls', t('Controls')], ['video', t('Video')], ['audio', t('Audio')], ['theme', t('Theme & HUD')]];
  const range = (k, label, min, max, step, fmt = (x) => x) => `<div class="set-row"><label for="s-${k}">${label}</label><div class="ctl"><input id="s-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${v(k)}" data-set="${k}" data-num="1"><span class="val" data-val="${k}">${fmt(v(k))}</span></div></div>`;
  const check = (k, label) => `<div class="set-row"><label for="s-${k}">${label}</label><div class="ctl"><input id="s-${k}" type="checkbox" ${v(k) ? 'checked' : ''} data-set="${k}" data-bool="1"></div></div>`;
  const select = (k, label, opts) => `<div class="set-row"><label for="s-${k}">${label}</label><div class="ctl"><select id="s-${k}" data-set="${k}">${opts.map(([val, n]) => `<option value="${val}" ${String(v(k)) === String(val) ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>`;
  let body = '';
  if (tab === 'game') {
    body = select('difficulty', t('Default difficulty'), DIFFICULTIES.map((d) => [d.id, t(d.name)])) +
      `<div class="set-row"><label for="s-playerName">${t('Player name')}</label><div class="ctl"><input id="s-playerName" type="text" maxlength="${extra.maxName}" value="${escapeHtml(v('playerName'))}" data-set="playerName"></div></div>` +
      check('headBob', t('Head and weapon bob')) + check('screenShake', t('Screen shake')) + check('showFps', t('Show FPS counter')) + check('reduceMotion', t('Reduce UI motion'));
  } else if (tab === 'controls') {
    body = range('mouseSens', t('Mouse sensitivity'), 0.2, 4, 0.05, (x) => Number(x).toFixed(2)) +
      range('keyTurnSpeed', t('Keyboard turn speed'), 0.4, 2.5, 0.05, (x) => Number(x).toFixed(2)) +
      range('gamepadSens', t('Gamepad sensitivity'), 0.3, 3, 0.05, (x) => Number(x).toFixed(2)) + check('invertGamepad', t('Invert gamepad turning')) +
      range('touchSens', t('Touch sensitivity'), 0.3, 3, 0.05, (x) => Number(x).toFixed(2)) +
      select('touchControls', t('Touch controls'), [['auto', t('Automatic')], ['on', t('Always on')], ['off', t('Off')]]) +
      range('touchOpacity', t('Touch control opacity'), 0.15, 1, 0.05, (x) => `${Math.round(x * 100)}%`) +
      `<h2 style="margin-top:1em">${t('Key bindings')}</h2><p style="font-size:.9em;color:var(--muted)">${t('Click a slot, then press a key, mouse button or wheel. Esc clears the slot.')}</p>` +
      ACTIONS.map(([a, label]) => `<div class="set-row"><label>${t(label)}</label><div class="ctl">${[0, 1].map((i) => `<button class="keybtn" data-action="bind" data-arg="${a}:${i}">${escapeHtml(keyLabel(v('keys')[a][i]))}</button>`).join('')}</div></div>`).join('') +
      `<div class="menu row" style="margin-top:1em"><button class="btn small" data-action="resetkeys">${t('Reset key bindings')}</button></div>`;
  } else if (tab === 'video') {
    body = select('quality', t('Graphics quality'), [['auto', t('Automatic ({quality})', { quality: t(QUALITY_NAMES[extra.autoQuality]) })], ['low', t('Low (phones)')], ['medium', t('Medium')], ['high', t('High')], ['ultra', t('Ultra (4K)')]]) +
      range('renderScale', t('Resolution scale (0 = auto)'), 0, 1, 0.05, (x) => (Number(x) === 0 ? t('auto') : `${Math.round(x * 100)}%`)) +
      check('dynamicRes', t('Dynamic resolution (keeps it smooth)')) +
      range('fov', t('Field of view'), 60, 120, 1, (x) => `${x}°`) + range('brightness', t('Brightness'), 0.6, 1.8, 0.05, (x) => Number(x).toFixed(2)) +
      check('bloom', t('Bloom glow')) + check('shadows', t('Dynamic shadows')) + check('msaa', t('Anti-aliasing (MSAA)')) +
      check('grain', t('Film grain')) + check('vignette', t('Vignette')) + check('aberration', t('Chromatic aberration on hits'));
  } else if (tab === 'audio') {
    body = range('master', t('Master volume'), 0, 1, 0.05, (x) => `${Math.round(x * 100)}%`) + range('music', t('Music volume'), 0, 1, 0.05, (x) => `${Math.round(x * 100)}%`) +
      range('sfx', t('Effects volume'), 0, 1, 0.05, (x) => `${Math.round(x * 100)}%`) + check('musicOn', t('Music')) + check('sfxOn', t('Sound effects'));
  } else {
    body = `<div class="set-row"><label>${t('Colour theme')}</label><div class="ctl swatches">${Object.entries(UI_THEMES).map(([id, th]) => `<button class="swatch ${v('theme') === id ? 'on' : ''}" title="${t(th.name)}" aria-label="${t(th.name)}" data-action="theme" data-arg="${id}" style="background:linear-gradient(135deg, ${th.accent} 50%, ${th.bg} 50%)"></button>`).join('')}</div></div>` +
      `<div class="set-row"><label for="s-accent">${t('Custom accent colour')}</label><div class="ctl"><input id="s-accent" type="color" value="${v('accent') || UI_THEMES[v('theme')].accent}" data-set="accent"><button class="btn small" data-action="clearaccent">${t('Theme default')}</button></div></div>` +
      range('hudScale', t('HUD size'), 0.6, 1.8, 0.05, (x) => `${Math.round(x * 100)}%`) + range('hudOpacity', t('HUD opacity'), 0.3, 1, 0.05, (x) => `${Math.round(x * 100)}%`) +
      select('crosshair', t('Crosshair'), [['cross', t('Cross')], ['dot', t('Dot')], ['circle', t('Circle')], ['none', t('None')]]) +
      `<div class="set-row"><label for="s-crosshairColor">${t('Crosshair colour')}</label><div class="ctl"><input id="s-crosshairColor" type="color" value="${v('crosshairColor') || '#ff3b1f'}" data-set="crosshairColor"></div></div>` +
      check('minimap', t('Minimap'));
  }
  return `<div class="panelbox"><h2>${t('Settings')}</h2>
  <div class="tabs">${tabs.map(([id, n]) => `<button class="tab ${id === tab ? 'on' : ''}" data-action="tab" data-arg="${id}">${n}</button>`).join('')}</div>
  <div class="scroll">${body}</div>
  <div class="menu row" style="margin-top:1em"><button class="btn small" data-action="reset">${t('Reset all')}</button><button class="btn small primary" data-action="back">${t('Done')}</button></div></div>`;
}

export function intermissionHtml(s, run) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  return `<h1>${t('Level {n} complete', { n: s.n })}</h1><p class="tagline">${escapeHtml(t(s.name))}</p>
  <div class="panelbox" style="width:auto;align-items:center">
  <div class="tally">
    <span>${t('Kills')}</span><span class="v" data-count="${Math.round(s.killPct * 100)}" data-suffix="%">${pct(s.killPct)}</span>
    <span>${t('Secrets')}</span><span class="v" data-count="${Math.round(s.secretPct * 100)}" data-suffix="%">${pct(s.secretPct)}</span>
    <span>${t('Treasure')}</span><span class="v" data-count="${Math.round(s.treasurePct * 100)}" data-suffix="%">${pct(s.treasurePct)}</span>
    <span>${t('Time')}</span><span class="v">${formatTime(s.time)} <small style="color:var(--muted)">${t('par {time}', { time: formatTime(s.par) })}</small></span>
    <div class="sep"></div>
    <span>${t('Level bonus')}</span><span class="v" data-count="${s.bonus.level}">${s.bonus.level}</span>
    <span>${t('Massacre bonus')}</span><span class="v" data-count="${s.bonus.kills}">${s.bonus.kills}</span>
    <span>${t('Explorer bonus')}</span><span class="v" data-count="${s.bonus.secrets}">${s.bonus.secrets}</span>
    <span>${t('Speed bonus')}</span><span class="v" data-count="${s.bonus.time}">${s.bonus.time}</span>
    <div class="sep"></div>
    <span>${t('Score')}</span><span class="v" data-count="${run.score}">${run.score.toLocaleString(locale())}</span>
  </div>
  <div class="gains">
    <div class="gain" style="animation-delay:.6s"><b>+${s.xpGain}</b><span>XP</span></div>
    <div class="gain" style="animation-delay:.8s"><b>+${s.strGain}</b><span>${t('Strength')} → ${run.strength}</span></div>
    <div class="gain" style="animation-delay:1s"><b>+${s.staGain}</b><span>${t('Stamina')} → ${run.stamina}</span></div>
    <div class="gain" style="animation-delay:1.2s"><b>${escapeHtml(t(rankFor(run.xp)))}</b><span>${t('Rank')} · ${run.xp.toLocaleString(locale())} XP</span></div>
  </div>
  <div class="menu row"><button class="btn primary" data-action="next">${s.n >= 40 ? t('Face your destiny') : t('Enter level {n}', { n: s.n + 1 })}</button><button class="btn small" data-action="quit">${t('Save & quit')}</button></div>
  </div>`;
}

export function gameOverHtml(run, won, name, maxName, story) {
  return `<h1>${won ? t('Victory!') : t('Game over')}</h1>
  ${story ? `<p class="story">${story}</p>` : ''}
  <div class="panelbox" style="width:auto;align-items:center">
  <div class="tally">
    <span>${t('Final score')}</span><span class="v">${run.score.toLocaleString(locale())}</span>
    <span>${t('Level reached')}</span><span class="v">${run.level} / 40</span>
    <span>${t('Monsters slain')}</span><span class="v">${run.kills}</span>
    <span>${t('Secrets found')}</span><span class="v">${run.secrets}</span>
    <span>${t('Rank')}</span><span class="v">${escapeHtml(t(rankFor(run.xp)))}</span>
    <span>${t('Difficulty')}</span><span class="v">${escapeHtml(t((DIFFICULTIES.find((d) => d.id === run.difficulty) || {}).name))}</span>
  </div>
  <p style="text-align:center;margin:1em 0 0">${t('Enter your name for the Top 10')}</p>
  <div class="nameentry"><input id="nameinput" type="text" maxlength="${maxName}" value="${escapeHtml(name)}" autofocus aria-label="${t('Your name')}" spellcheck="false" autocomplete="nickname"></div>
  <div class="menu row"><button class="btn primary" data-action="submit">${t('Submit score')}</button><button class="btn small" data-action="skip">${t('Skip')}</button></div>
  </div>`;
}

export const STORY = {
  intro: N_('The Order of the Iron Wolf has fallen. In the catacombs beneath Castle Doomstein, the warlord Doomstein has torn open a gate to the pits below, and his legions spill into the world. You are the last Wolf. Forty floors stand between you and him.'),
  victory: N_('Doomstein falls, his iron mask splitting as hellfire drains from the wounds of the world. The gate collapses behind you. Somewhere above, dawn breaks over the ruins — and the wolves howl your name.'),
};

export function bossIntro(kind) { return MONSTERS[kind] ? t(MONSTERS[kind].name) : ''; }
