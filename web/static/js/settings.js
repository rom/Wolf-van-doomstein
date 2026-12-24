// Persistent user settings (localStorage): key bindings, video, audio, UI theme.
'use strict';
import { N_ } from './i18n.js';

const KEY = 'wvd.settings.v1';

export const ACTIONS = [
  ['forward', N_('Move forward')], ['back', N_('Move backward')], ['strafeLeft', N_('Strafe left')], ['strafeRight', N_('Strafe right')],
  ['turnLeft', N_('Turn left')], ['turnRight', N_('Turn right')], ['fire', N_('Fire')], ['use', N_('Use / open')], ['run', N_('Run')],
  ['nextWeapon', N_('Next weapon')], ['prevWeapon', N_('Previous weapon')],
  ['weapon1', N_('Knife')], ['weapon2', N_('Pistol')], ['weapon3', N_('Shotgun')], ['weapon4', N_('Chaingun')],
  ['weapon5', N_('Rocket launcher')], ['weapon6', N_('Plasma rifle')], ['weapon7', N_('Tesla coilgun')], ['weapon8', N_('Doom cannon')],
  ['map', N_('Automap')], ['pause', N_('Pause / menu')],
];

export const DEFAULT_KEYS = {
  forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'], strafeLeft: ['KeyA', ''], strafeRight: ['KeyD', ''],
  turnLeft: ['ArrowLeft', ''], turnRight: ['ArrowRight', ''], fire: ['Mouse0', 'ControlLeft'], use: ['Space', 'KeyE'],
  run: ['ShiftLeft', 'ShiftRight'], nextWeapon: ['WheelDown', 'KeyQ'], prevWeapon: ['WheelUp', 'KeyZ'],
  weapon1: ['Digit1', ''], weapon2: ['Digit2', ''], weapon3: ['Digit3', ''], weapon4: ['Digit4', ''],
  weapon5: ['Digit5', ''], weapon6: ['Digit6', ''], weapon7: ['Digit7', ''], weapon8: ['Digit8', ''],
  map: ['KeyM', 'Tab'], pause: ['Escape', 'KeyP'],
};

export const UI_THEMES = {
  classic: { name: N_('Classic Inferno'), accent: '#ff3b1f', accent2: '#ffc94a', bg: '#0b0605', panel: 'rgba(22,10,8,0.86)', text: '#f6e9dc', muted: '#b39a88', font: 'display' },
  hellfire: { name: N_('Hellfire'), accent: '#ff7a00', accent2: '#ffe066', bg: '#120400', panel: 'rgba(36,10,2,0.86)', text: '#fff1e0', muted: '#c79a74', font: 'display' },
  arctic: { name: N_('Arctic Steel'), accent: '#39c6ff', accent2: '#c8f1ff', bg: '#03080d', panel: 'rgba(6,18,28,0.86)', text: '#e8f6ff', muted: '#8aa9bd', font: 'display' },
  toxic: { name: N_('Toxic Lab'), accent: '#5dff3b', accent2: '#e2ff5c', bg: '#030a03', panel: 'rgba(6,22,6,0.86)', text: '#eaffe3', muted: '#8fb684', font: 'display' },
  royal: { name: N_('Royal Crypt'), accent: '#b46bff', accent2: '#ffd36b', bg: '#07030d', panel: 'rgba(20,8,32,0.86)', text: '#f3eaff', muted: '#a691bd', font: 'display' },
  blood: { name: N_('Blood Moon'), accent: '#d10f2f', accent2: '#ff8fa0', bg: '#080002', panel: 'rgba(28,2,8,0.88)', text: '#ffe8ec', muted: '#c08590', font: 'display' },
  retro: { name: N_('Retro VGA'), accent: '#fcfc54', accent2: '#54fcfc', bg: '#0000a8', panel: 'rgba(0,0,120,0.92)', text: '#fcfcfc', muted: '#a8a8fc', font: 'mono' },
  contrast: { name: N_('High Contrast'), accent: '#ffffff', accent2: '#ffff00', bg: '#000000', panel: 'rgba(0,0,0,0.95)', text: '#ffffff', muted: '#dddddd', font: 'sans' },
};

export const QUALITY = {
  low: { textureSize: 128, spriteQuality: 0.5, weaponQuality: 0.5, renderScale: 0.6, msaa: 0, bloom: false, shadows: false, lights: 6, particles: 0.4 },
  medium: { textureSize: 256, spriteQuality: 0.5, weaponQuality: 0.75, renderScale: 0.8, msaa: 0, bloom: true, shadows: false, lights: 8, particles: 0.7 },
  high: { textureSize: 256, spriteQuality: 1, weaponQuality: 1, renderScale: 1, msaa: 4, bloom: true, shadows: true, lights: 12, particles: 1 },
  ultra: { textureSize: 512, spriteQuality: 1, weaponQuality: 1, renderScale: 1, msaa: 4, bloom: true, shadows: true, lights: 12, particles: 1.3 },
};

export function isTouchDevice() {
  return (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) || navigator.maxTouchPoints > 1;
}

export function autoQuality() {
  if (isTouchDevice()) return Math.min(screen.width, screen.height) >= 768 ? 'medium' : 'low';
  return 'high';
}

export function defaults(server = {}) {
  return {
    difficulty: server.defaultDifficulty || 'normal',
    playerName: '',
    keys: JSON.parse(JSON.stringify(DEFAULT_KEYS)),
    mouseSens: 1, keyTurnSpeed: 1, gamepadSens: 1, touchSens: 1, invertGamepad: false,
    quality: 'auto', renderScale: 0, fov: 90, bloom: true, shadows: true, msaa: true, brightness: 1,
    grain: true, vignette: true, aberration: true, screenShake: true, headBob: true, showFps: false, dynamicRes: true,
    master: 0.8, music: 0.55, sfx: 0.9, musicOn: server.music !== false, sfxOn: server.sfx !== false,
    theme: server.defaultTheme && UI_THEMES[server.defaultTheme] ? server.defaultTheme : 'classic', accent: '',
    hudScale: 1, hudOpacity: 1, crosshair: 'cross', crosshairColor: '', minimap: true, touchControls: 'auto', touchOpacity: 0.6,
    reduceMotion: false,
    lang: '', // en | sv | '' = as the browser
  };
}

export class Settings {
  constructor(server) {
    this.server = server;
    this.v = defaults(server);
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && typeof s === 'object') {
        for (const k of Object.keys(this.v)) if (k in s && typeof s[k] === typeof this.v[k]) this.v[k] = s[k];
        if (s.keys) for (const a of Object.keys(DEFAULT_KEYS)) if (Array.isArray(s.keys[a])) this.v.keys[a] = s.keys[a].slice(0, 2).map(String);
      }
    } catch { /* corrupt settings: defaults */ }
    this.listeners = [];
  }
  get(k) { return this.v[k]; }
  set(k, val) { this.v[k] = val; this.save(); for (const f of this.listeners) f(k, val); }
  onChange(f) { this.listeners.push(f); }
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.v)); } catch { /* private mode */ } }
  reset() { const { playerName, lang } = this.v; this.v = { ...defaults(this.server), playerName, lang }; this.save(); for (const f of this.listeners) f('*'); }
  qualityName() { return this.v.quality === 'auto' ? autoQuality() : this.v.quality; }
  quality() {
    const q = { ...QUALITY[this.qualityName()] };
    if (this.v.renderScale > 0) q.renderScale = this.v.renderScale;
    if (!this.v.bloom) q.bloom = false;
    if (!this.v.shadows) q.shadows = false;
    if (!this.v.msaa) q.msaa = 0;
    return q;
  }
}

// ---------------------------------------------------------------- local progress & scores
const SAVE = 'wvd.save.v1', LOCAL_SCORES = 'wvd.scores.v1', UNLOCK = 'wvd.unlocked.v1';
export const store = {
  loadRun() { try { return JSON.parse(localStorage.getItem(SAVE) || 'null'); } catch { return null; } },
  saveRun(run) { try { localStorage.setItem(SAVE, JSON.stringify(run)); } catch { /* ignore */ } },
  clearRun() { try { localStorage.removeItem(SAVE); } catch { /* ignore */ } },
  unlocked() { try { return Math.max(1, parseInt(localStorage.getItem(UNLOCK) || '1', 10) || 1); } catch { return 1; } },
  unlock(n) { try { if (n > this.unlocked()) localStorage.setItem(UNLOCK, String(n)); } catch { /* ignore */ } },
  localScores() { try { return JSON.parse(localStorage.getItem(LOCAL_SCORES) || '[]'); } catch { return []; } },
  addLocalScore(e) {
    const list = this.localScores();
    list.push(e);
    list.sort((a, b) => b.score - a.score);
    try { localStorage.setItem(LOCAL_SCORES, JSON.stringify(list.slice(0, 60))); } catch { /* ignore */ }
  },
};
