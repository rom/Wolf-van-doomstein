// Input: keyboard (rebindable), mouse with pointer lock, gamepads and
// on-screen touch controls, merged into one per-frame command.
'use strict';
import { t } from './i18n.js';
import { clamp } from './util.js';

export class Input {
  constructor(settings, canvas, touchRoot) {
    this.settings = settings;
    this.canvas = canvas;
    this.down = new Set();
    this.edges = new Set();
    this.mouseDX = 0;
    this.wheel = 0;
    this.enabled = false; // gameplay input (vs menus)
    this.onMenuKey = null;
    this.capture = null; // key rebinding callback
    this.pad = { prev: [], axes: [0, 0, 0, 0] };
    this.touch = { move: null, look: null, fire: false, run: false, buttons: new Set(), lookDX: 0 };
    this.touchRoot = touchRoot;
    this._bind();
    this._bindTouch();
  }

  _bind() {
    const keyName = (e) => e.code || e.key;
    window.addEventListener('keydown', (e) => {
      const k = keyName(e);
      if (this.capture) { e.preventDefault(); const cb = this.capture; this.capture = null; cb(k === 'Escape' ? null : k); return; }
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
      if (!this.enabled) { if (this.onMenuKey && this.onMenuKey(k, e)) e.preventDefault(); return; }
      if (!e.repeat) this.edges.add(k);
      this.down.add(k);
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ControlLeft', 'Slash', 'Quote'].includes(k) || this.isBound(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => { this.down.delete(keyName(e)); });
    window.addEventListener('blur', () => { this.down.clear(); });
    const mouseKey = (b) => `Mouse${b}`;
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.capture) { e.preventDefault(); const cb = this.capture; this.capture = null; cb(mouseKey(e.button)); return; }
      if (!this.enabled) return;
      if (document.pointerLockElement !== this.canvas && this.pointerLockWanted()) this.lock();
      this.down.add(mouseKey(e.button)); this.edges.add(mouseKey(e.button));
      e.preventDefault();
    });
    window.addEventListener('mousedown', (e) => {
      if (this.capture && e.target !== this.canvas && !e.target.closest('#lang-flags')) { e.preventDefault(); const cb = this.capture; this.capture = null; cb(mouseKey(e.button)); }
    }, true);
    window.addEventListener('mouseup', (e) => this.down.delete(mouseKey(e.button)));
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement === this.canvas) this.mouseDX += e.movementX;
    });
    window.addEventListener('wheel', (e) => {
      if (this.capture) { e.preventDefault(); const cb = this.capture; this.capture = null; cb(e.deltaY > 0 ? 'WheelDown' : 'WheelUp'); return; }
      if (!this.enabled) return;
      const k = e.deltaY > 0 ? 'WheelDown' : 'WheelUp';
      this.edges.add(k);
    }, { passive: false });
  }

  pointerLockWanted() { return !this.touchActive(); }
  lock() { try { const r = this.canvas.requestPointerLock({ unadjustedMovement: true }); if (r && r.catch) r.catch(() => { try { this.canvas.requestPointerLock(); } catch { /* ignore */ } }); } catch { /* ignore */ } }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  isBound(code) { const keys = this.settings.get('keys'); return Object.values(keys).some((b) => b.includes(code)); }
  held(action) { const b = this.settings.get('keys')[action] || []; return b.some((k) => k && this.down.has(k)); }
  pressed(action) { const b = this.settings.get('keys')[action] || []; return b.some((k) => k && this.edges.has(k)); }

  touchActive() {
    const t = this.settings.get('touchControls');
    return t === 'on' || (t === 'auto' && this.sawTouch);
  }

  // ---------------------------------------------------------------- touch
  _bindTouch() {
    const root = this.touchRoot;
    if (!root) return;
    window.addEventListener('touchstart', () => { if (!this.sawTouch) { this.sawTouch = true; this.onTouchDetected && this.onTouchDetected(); } }, { passive: true, capture: true });
    const stickBase = root.querySelector('.stick'), stickKnob = root.querySelector('.knob');
    const zone = root.querySelector('.zone-move'), look = root.querySelector('.zone-look');
    const R = () => Math.min(70, window.innerWidth * 0.09);
    zone.addEventListener('pointerdown', (e) => {
      e.preventDefault(); zone.setPointerCapture(e.pointerId);
      this.touch.move = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0 };
      stickBase.style.left = `${e.clientX}px`; stickBase.style.top = `${e.clientY}px`; stickBase.classList.add('on');
      stickKnob.style.transform = 'translate(-50%,-50%)';
    });
    zone.addEventListener('pointermove', (e) => {
      const m = this.touch.move;
      if (!m || m.id !== e.pointerId) return;
      let dx = e.clientX - m.x0, dy = e.clientY - m.y0;
      const d = Math.hypot(dx, dy), r = R();
      if (d > r) { dx *= r / d; dy *= r / d; }
      m.x = dx / r; m.y = dy / r;
      stickKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    });
    const endMove = (e) => { if (this.touch.move && this.touch.move.id === e.pointerId) { this.touch.move = null; stickBase.classList.remove('on'); } };
    zone.addEventListener('pointerup', endMove); zone.addEventListener('pointercancel', endMove);
    look.addEventListener('pointerdown', (e) => { e.preventDefault(); look.setPointerCapture(e.pointerId); this.touch.look = { id: e.pointerId, x: e.clientX, t: performance.now() }; });
    look.addEventListener('pointermove', (e) => {
      const l = this.touch.look;
      if (!l || l.id !== e.pointerId) return;
      this.touch.lookDX += e.clientX - l.x; l.x = e.clientX;
    });
    const endLook = (e) => {
      const l = this.touch.look;
      if (l && l.id === e.pointerId) {
        if (performance.now() - l.t < 180 && Math.abs(this.touch.lookDX) < 6) this.touch.buttons.add('use'); // tap = use
        this.touch.look = null;
      }
    };
    look.addEventListener('pointerup', endLook); look.addEventListener('pointercancel', endLook);
    for (const b of root.querySelectorAll('[data-act]')) {
      const act = b.dataset.act;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        b.setPointerCapture(e.pointerId);
        b.classList.add('active');
        if (act === 'fire') {
          this.touch.fire = true;
          this.touch.fireId = e.pointerId; this.touch.fireX = e.clientX;
        } else if (act === 'run') { this.touch.run = !this.touch.run; b.classList.toggle('latched', this.touch.run); } else this.touch.buttons.add(act);
      });
      b.addEventListener('pointermove', (e) => {
        // dragging on the fire button also turns (twin-stick feel)
        if (act === 'fire' && this.touch.fireId === e.pointerId) { this.touch.lookDX += e.clientX - this.touch.fireX; this.touch.fireX = e.clientX; }
      });
      const up = () => { b.classList.remove('active'); if (act === 'fire') { this.touch.fire = false; this.touch.fireId = null; } };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
    }
  }

  // ---------------------------------------------------------------- gamepad
  pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let pad = null;
    for (const p of pads) if (p && p.connected) { pad = p; break; }
    if (!pad) { this.pad.state = null; return null; }
    const btn = pad.buttons.map((b) => (typeof b === 'object' ? b.pressed || b.value > 0.5 : b > 0.5));
    const prev = this.pad.prev;
    const edge = (i) => btn[i] && !prev[i];
    const dz = (v) => (Math.abs(v) < 0.18 ? 0 : (v - Math.sign(v) * 0.18) / 0.82);
    const st = { lx: dz(pad.axes[0] || 0), ly: dz(pad.axes[1] || 0), rx: dz(pad.axes[2] || 0), ry: dz(pad.axes[3] || 0), btn, edge };
    this.pad.prev = btn;
    this.pad.state = st;
    return st;
  }

  /** Menu navigation from the gamepad: returns 'up','down','left','right','ok','back','start' or null. */
  padMenu() {
    const st = this.pollPad();
    if (!st) return null;
    const now = performance.now();
    const dir = st.btn[12] || st.ly < -0.6 ? 'up' : st.btn[13] || st.ly > 0.6 ? 'down' : st.btn[14] || st.lx < -0.6 ? 'left' : st.btn[15] || st.lx > 0.6 ? 'right' : null;
    if (dir) {
      if (dir !== this.pad.lastDir || now - this.pad.lastT > (this.pad.repeat ? 140 : 380)) { this.pad.repeat = dir === this.pad.lastDir; this.pad.lastDir = dir; this.pad.lastT = now; return dir; }
    } else { this.pad.lastDir = null; this.pad.repeat = false; }
    if (st.edge(0)) return 'ok';
    if (st.edge(1)) return 'back';
    if (st.edge(9)) return 'start';
    return null;
  }

  // ---------------------------------------------------------------- per frame
  frame(dt) {
    const s = this.settings;
    const cmd = { fwd: 0, strafe: 0, turn: 0, fire: false, run: false, use: false, weapon: null, cycle: 0, map: false, pause: false };
    if (this.held('forward')) cmd.fwd += 1;
    if (this.held('back')) cmd.fwd -= 1;
    if (this.held('strafeLeft')) cmd.strafe -= 1;
    if (this.held('strafeRight')) cmd.strafe += 1;
    cmd.run = this.held('run');
    const turnSpeed = 2.7 * s.get('keyTurnSpeed') * (cmd.run ? 1.25 : 1);
    if (this.held('turnLeft')) cmd.turn -= turnSpeed * dt;
    if (this.held('turnRight')) cmd.turn += turnSpeed * dt;
    cmd.turn += this.mouseDX * 0.0023 * s.get('mouseSens');
    this.mouseDX = 0;
    cmd.fire = this.held('fire');
    cmd.use = this.pressed('use');
    cmd.map = this.pressed('map');
    cmd.pause = this.pressed('pause');
    if (this.pressed('nextWeapon')) cmd.cycle = 1;
    if (this.pressed('prevWeapon')) cmd.cycle = -1;
    const ids = ['knife', 'pistol', 'shotgun', 'chaingun', 'rocket', 'plasma', 'lightning', 'cannon'];
    for (let i = 0; i < 8; i++) if (this.pressed(`weapon${i + 1}`)) cmd.weapon = ids[i];
    this.edges.clear();
    // gamepad
    const st = this.pollPad();
    if (st) {
      const gs = s.get('gamepadSens');
      cmd.fwd -= st.ly; cmd.strafe += st.lx;
      cmd.turn += st.rx * Math.abs(st.rx) * 3.4 * gs * dt * (s.get('invertGamepad') ? -1 : 1);
      if (st.btn[7] || st.btn[5] && false) cmd.fire = true;
      if (st.btn[6] || st.btn[10]) cmd.run = true;
      if (st.edge(0) || st.edge(2)) cmd.use = true;
      if (st.edge(5)) cmd.cycle = 1;
      if (st.edge(4)) cmd.cycle = -1;
      if (st.edge(3) || st.edge(8)) cmd.map = true;
      if (st.edge(9)) cmd.pause = true;
      if (st.btn[12]) cmd.fwd += 1;
      if (st.btn[13]) cmd.fwd -= 1;
      if (st.btn[14]) cmd.turn -= 2.6 * dt;
      if (st.btn[15]) cmd.turn += 2.6 * dt;
    }
    // touch
    const t = this.touch;
    if (t.move) { cmd.fwd -= t.move.y; cmd.strafe += t.move.x; if (Math.hypot(t.move.x, t.move.y) > 0.95 && !t.runOff) cmd.run = true; }
    cmd.turn += t.lookDX * 0.006 * s.get('touchSens');
    t.lookDX = 0;
    if (t.fire) cmd.fire = true;
    if (t.run) cmd.run = true;
    for (const b of t.buttons) {
      if (b === 'use') cmd.use = true;
      else if (b === 'next') cmd.cycle = 1;
      else if (b === 'prev') cmd.cycle = -1;
      else if (b === 'map') cmd.map = true;
      else if (b === 'pause') cmd.pause = true;
    }
    t.buttons.clear();
    cmd.fwd = clamp(cmd.fwd, -1, 1);
    cmd.strafe = clamp(cmd.strafe, -1, 1);
    return cmd;
  }

  reset() { this.down.clear(); this.edges.clear(); this.mouseDX = 0; this.touch.fire = false; this.touch.move = null; this.touch.buttons.clear(); }
}

export function keyLabel(code) {
  if (!code) return '—';
  const map = { Mouse0: t('Left mouse'), Mouse1: t('Middle mouse'), Mouse2: t('Right mouse'), Mouse3: t('Mouse 4'), Mouse4: t('Mouse 5'), WheelUp: t('Wheel up'), WheelDown: t('Wheel down'), Space: t('Space'), Escape: 'Esc', ControlLeft: t('L-Ctrl'), ControlRight: t('R-Ctrl'), ShiftLeft: t('L-Shift'), ShiftRight: t('R-Shift'), AltLeft: t('L-Alt'), AltRight: t('R-Alt'), ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', BracketLeft: '[', BracketRight: ']', Enter: 'Enter', Tab: 'Tab', Backquote: '`' };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}
