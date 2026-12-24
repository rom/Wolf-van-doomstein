// Application controller: boot, attract-mode title, menus, level loading,
// game loop, pause, intermissions, score submission and arcade integration.
'use strict';
import { Renderer } from './renderer.js';
import { generateLevel, levelInfo, LEVEL_COUNT } from './levels.js';
import { Assets, loadArtModules } from './assets.js';
import { Game, newRun } from './game.js';
import { Input } from './input.js';
import { Settings, store, isTouchDevice, autoQuality } from './settings.js';
import { HUD, Screens, applyTheme, titleHtml, difficultyHtml, pauseHtml, levelSelectHtml, scoresHtml, helpHtml, settingsHtml, intermissionHtml, gameOverHtml, STORY } from './ui.js';
import { WEAPON_LEVEL, AMMO_MAX, difficulty, LEVELS, DIFFICULTIES } from './data.js';
import { clamp, wrapAngle } from './util.js';
import { t, locale, onLang, pickLang, setLang } from './i18n.js';
import { mountFlags } from './flags.js';

const framed = (() => { try { return window.parent && window.parent !== window; } catch { return true; } })();

class App {
  async boot() {
    setLang(pickLang(new Settings({}).get('lang'))); // before any text is shown
    this.loadEl = document.getElementById('loading');
    this.progress(0.02, t('Waking the dead…'));
    this.server = await fetch('api/config', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    this.server = { title: 'Wolf van Doomstein', version: 'dev', maxNameLength: 16, highscores: true, startLevel: 1, unlockAllLevels: false, ...this.server };
    this.settings = new Settings(this.server);
    applyTheme(this.settings);
    mountFlags((code) => this.settings.set('lang', code));
    onLang(() => this.relabel());
    const canvas = document.getElementById('view');
    try {
      this.renderer = new Renderer(canvas);
    } catch (e) {
      this.fatal(t('Your browser or device cannot run WebGL 2, which Wolf van Doomstein needs. ({error})', { error: e.message }));
      return;
    }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.fatal(t('The graphics device was lost. Please reload the page.')); });
    this.applyVideo();
    this.input = new Input(this.settings, canvas, document.getElementById('touch'));
    this.input.onTouchDetected = () => this.updateTouch();
    this.hud = new HUD(this.settings);
    this.audio = null;
    try {
      const { AudioEngine } = await import('./audio.js');
      this.audio = new AudioEngine();
    } catch (e) { console.error('audio unavailable', e); }
    this.applyAudio();
    this.screens = new Screens(this.input, this.audio);
    this.assets = new Assets();
    this.progress(0.1, t('Forging weapons…'));
    await loadArtModules();
    this.hud.setIcons(this.assets.icons());
    this.settings.onChange((k) => this.onSetting(k));
    const unlockAudio = () => { if (this.audio) this.audio.unlock().then(() => { if (this.wantMusic) this.audio.playMusic(this.wantMusic); }).catch(() => {}); };
    window.addEventListener('pointerdown', unlockAudio, { capture: true });
    window.addEventListener('keydown', unlockAudio, { capture: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (this.state === 'playing') this.pause(); this.audio?.pause(); } else this.audio?.resume();
    });
    window.addEventListener('resize', () => this.updateTouch());
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.state === 'playing' && !this.input.touchActive() && this.lockedOnce && !this.ignoreUnlock) this.pause();
      if (document.pointerLockElement) this.lockedOnce = true;
    });
    this.state = 'boot';
    this.last = performance.now();
    this.fpsAvg = 60;
    this.frameAvg = 16;
    this.dynScale = 1;
    requestAnimationFrame((now) => this.loop(now));
    await this.startAttract();
    this.hideLoading();
    this.showTitle();
  }

  /** After a language change: write the open screens and the HUD again. */
  relabel() {
    if (this.input) this.input.capture = null;
    this.screens?.redraw();
    if (this.hud) { this.hud.cache = {}; if (this.game) this.hud.update(this.game, this.fpsAvg); }
  }

  fatal(msg) {
    const d = document.createElement('div');
    d.className = 'fatal';
    d.textContent = msg;
    document.body.appendChild(d);
    this.loadEl?.classList.add('fade');
  }

  progress(f, text) {
    document.getElementById('loadfill').style.width = `${Math.round(f * 100)}%`;
    if (text) document.getElementById('loadtext').textContent = text;
  }
  showLoading(text) { this.loadEl.classList.remove('fade'); this.progress(0, text); }
  hideLoading() { this.loadEl.classList.add('fade'); }

  // ------------------------------------------------------------ settings
  applyVideo() {
    const s = this.settings, q = s.quality();
    this.quality = q;
    this.baseScale = q.renderScale;
    this.renderer.setOptions({
      renderScale: q.renderScale * (s.get('dynamicRes') ? this.dynScale || 1 : 1), msaa: q.msaa, bloom: q.bloom, shadows: q.shadows, lights: q.lights,
      fov: s.get('fov'), brightness: s.get('brightness'), grain: s.get('grain') ? 0.035 : 0, vignette: s.get('vignette') ? 0.55 : 0, aberration: s.get('aberration') ? 0.12 : 0,
      maxPixels: s.qualityName() === 'ultra' ? 8.3e6 : s.qualityName() === 'high' ? 3.7e6 : 2.1e6,
    });
  }
  applyAudio() {
    if (!this.audio) return;
    const s = this.settings;
    this.audio.setVolumes({ master: s.get('master'), music: s.get('music'), sfx: s.get('sfx') });
    this.audio.setMusicEnabled(s.get('musicOn'));
    this.audio.setSfxEnabled(s.get('sfxOn'));
  }
  onSetting(k) {
    applyTheme(this.settings);
    if (['master', 'music', 'sfx', 'musicOn', 'sfxOn', '*'].includes(k)) this.applyAudio();
    if (['quality', 'renderScale', 'msaa', 'bloom', 'shadows', 'fov', 'brightness', 'grain', 'vignette', 'aberration', 'dynamicRes', '*'].includes(k)) {
      const before = this.quality;
      this.dynScale = 1;
      this.applyVideo();
      if (before && (before.textureSize !== this.quality.textureSize || before.spriteQuality !== this.quality.spriteQuality)) this.needReload = true;
    }
    if (['touchControls', '*'].includes(k)) this.updateTouch();
  }
  updateTouch() {
    const on = this.input.touchActive() && this.state === 'playing';
    document.getElementById('touch').classList.toggle('hidden', !on);
    document.body.classList.toggle('touch', this.input.touchActive());
  }

  music(track) {
    this.wantMusic = track;
    if (this.audio && this.audio.ready) this.audio.playMusic(track);
  }

  // ------------------------------------------------------------ levels
  async loadLevel(n, diffId, onProgress) {
    const L = generateLevel(n, diffId);
    const built = await this.assets.buildLevel(L, this.quality, onProgress);
    this.renderer.setMaterials(built.materials, this.quality.textureSize);
    this.renderer.setSprites(built.frames);
    this.renderer.setLevel(L);
    return L;
  }

  setWeaponFrames(id) {
    const wf = this.assets.weapon(id, this.quality.weaponQuality);
    this.renderer.setWeaponFrames(wf.frames);
  }

  makeGame(L, run, demo = false) {
    const hooks = demo ? {} : {
      message: (text, k) => this.hud.message(text, k),
      weapon: (id) => this.setWeaponFrames(id),
      complete: (s) => this.onComplete(s),
      death: () => this.onDeath(),
      bossAwake: (m) => { this.hud.message(t('{name} awakens!', { name: t(m.def.name) }), 'boss'); },
      bossDead: () => {},
      xp: () => {},
    };
    const g = new Game(L, run, { audio: demo ? null : this.audio, renderer: this.renderer, assets: this.assets, settings: this.settingsView(), hooks, quality: this.quality });
    this.setWeaponFrames(g.p.weapon);
    return g;
  }

  settingsView() {
    const s = this.settings;
    return { get screenShake() { return s.get('screenShake'); }, get headBob() { return s.get('headBob'); }, get particles() { return s.quality().particles; }, get shadows() { return true; } };
  }

  // attract mode: a demo camera wandering through a level behind the title
  async startAttract() {
    const n = [1, 3, 11, 13, 21, 24, 31, 35][Math.floor(Math.random() * 8)];
    this.progress(0.2, t('Raising the dungeon…'));
    const L = await this.loadLevel(n, 'normal', (f, text) => this.progress(0.2 + f * 0.75, text));
    const run = newRun('normal');
    this.demo = this.makeGame(L, run, true);
    this.demo.monsters.forEach((m) => { m.ambush = true; });
    this.demo.p.weapon = 'pistol';
    this.attract = { target: null, t: 0 };
    this.game = null;
    this.state = 'title';
  }

  updateAttract(dt) {
    const g = this.demo, p = g.p, L = g.L, a = this.attract;
    if (!a.target || a.t <= 0 || Math.hypot(a.target[0] - p.x, a.target[1] - p.y) < 0.8) {
      // choose a far open cell, follow the flow field computed from it
      for (let k = 0; k < 40; k++) {
        const rm = L.rooms[Math.floor(Math.random() * L.rooms.length)];
        const x = Math.floor(rm.x + Math.random() * rm.w), y = Math.floor(rm.y + Math.random() * rm.h);
        if (L.cells[y * L.width + x] === 0 && Math.hypot(x - p.x, y - p.y) > 6) { a.target = [x + 0.5, y + 0.5]; break; }
      }
      a.t = 25;
      const save = [p.x, p.y];
      p.x = a.target[0]; p.y = a.target[1];
      g.computeFlow();
      p.x = save[0]; p.y = save[1];
      a.flow = g.flow.slice();
    }
    a.t -= dt;
    const W = L.width, ci = Math.floor(p.y) * W + Math.floor(p.x);
    let best = a.flow[ci], tx = a.target[0], ty = a.target[1];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const ni = ci + dx + dy * W, v = a.flow[ni];
      if (v >= 0 && v < best && (Math.abs(dx) + Math.abs(dy) === 1 || (a.flow[ci + dx] >= 0 && a.flow[ci + dy * W] >= 0))) { best = v; tx = (ni % W) + 0.5; ty = Math.floor(ni / W) + 0.5; }
    }
    const want = Math.atan2(ty - p.y, tx - p.x);
    const turn = clamp(wrapAngle(want - p.angle), -1.2 * dt, 1.2 * dt);
    const fwd = Math.abs(wrapAngle(want - p.angle)) < 0.8 ? 0.42 : 0.1;
    for (const d of g.doors) if (Math.hypot(d.x + 0.5 - p.x, d.y + 0.5 - p.y) < 1.6 && d.kind !== 'secret') { d.kind = 'normal'; g.openDoor(d, false); }
    g.update(dt, { fwd, strafe: 0, turn, fire: false, run: false, use: false });
    p.health = 100;
    if (a.t < 0) a.target = null;
  }

  // ------------------------------------------------------------ title & menus
  titleState() {
    const saved = store.loadRun();
    return {
      canContinue: !!saved, continueText: saved ? t('Level {n} · {difficulty} · {score} pts', { n: saved.level, difficulty: t(difficulty(saved.difficulty).name), score: saved.score.toLocaleString(locale()) }) : '',
      framed, version: this.server.version, touch: isTouchDevice(),
    };
  }

  showTitle() {
    this.state = 'title';
    this.input.enabled = false;
    this.input.unlock();
    this.hud.show(false);
    this.updateTouch();
    this.music('title');
    this.screens.show(() => titleHtml(this.titleState()), {
      continue: () => this.continueRun(),
      new: () => this.chooseDifficulty((d) => this.newGame(d, this.server.startLevel || 1)),
      levels: () => this.levelSelect(),
      scores: () => this.showScores(),
      settings: () => this.showSettings(),
      help: () => this.showHelp(),
      exit: () => this.exitToArcade(),
    }, { dim: false, cls: 'title', back: () => { if (framed) this.exitToArcade(); } });
  }

  chooseDifficulty(cb) {
    this.screens.push(() => difficultyHtml(this.settings.get('difficulty')), {
      pick: (id) => { this.settings.set('difficulty', id); cb(id); },
      back: () => this.screens.pop(),
    }, { back: () => this.screens.pop() });
  }

  levelSelect() {
    const unlocked = this.server.unlockAllLevels ? LEVEL_COUNT : Math.max(store.unlocked(), this.server.startLevel || 1);
    const levels = LEVELS.map((_, i) => levelInfo(i + 1));
    this.screens.push(() => levelSelectHtml(levels, unlocked), {
      pick: (n) => this.chooseDifficulty((d) => this.newGame(d, parseInt(n, 10))),
      back: () => this.screens.pop(),
    }, { back: () => this.screens.pop() });
  }

  showHelp() {
    this.screens.push(() => helpHtml(this.settings), { back: () => this.screens.pop() }, { back: () => this.screens.pop() });
  }

  showSettings(tab = 'game') {
    const s = this.settings;
    const extra = { maxName: this.server.maxNameLength || 16, autoQuality: autoQuality() };
    let scr;
    const render = (id, focus = true) => {
      tab = id;
      scr ||= this.screens.current;
      scr.opts.redraw = () => render(tab, false);
      scr.el.innerHTML = settingsHtml(s, tab, extra);
      wire(scr.el);
      if (focus) this.screens.focusFirst();
    };
    const wire = (el) => {
      for (const inp of el.querySelectorAll('[data-set]')) {
        const k = inp.dataset.set;
        const ev = inp.type === 'range' || inp.type === 'color' || inp.type === 'text' ? 'input' : 'change';
        inp.addEventListener(ev, () => {
          let val = inp.value;
          if (inp.dataset.num) val = parseFloat(val);
          if (inp.dataset.bool) val = inp.checked;
          s.set(k, val);
          const lab = el.querySelector(`[data-val="${k}"]`);
          if (lab) lab.textContent = inp.nextElementSibling ? inp.parentElement.querySelector('.val').textContent : '';
          if (lab) {
            const fmt = { mouseSens: (x) => x.toFixed(2), keyTurnSpeed: (x) => x.toFixed(2), gamepadSens: (x) => x.toFixed(2), touchSens: (x) => x.toFixed(2), brightness: (x) => x.toFixed(2), fov: (x) => `${x}°`, renderScale: (x) => (x === 0 ? t('auto') : `${Math.round(x * 100)}%`) }[k] || ((x) => `${Math.round(x * 100)}%`);
            lab.textContent = fmt(val);
          }
        });
      }
    };
    this.screens.push('', {
      tab: (id) => render(id),
      back: () => this.closeSettings(),
      reset: () => { s.reset(); render(tab); },
      resetkeys: () => { const d = JSON.parse(JSON.stringify((new Settings({})).v.keys)); s.set('keys', d); render(tab); },
      theme: (id) => { s.set('theme', id); s.set('accent', ''); render(tab); },
      clearaccent: () => { s.set('accent', ''); render(tab); },
      bind: (arg, btn) => {
        const [action, idx] = arg.split(':');
        btn.classList.add('wait'); btn.textContent = t('Press…');
        this.input.capture = (code) => {
          const keys = JSON.parse(JSON.stringify(s.get('keys')));
          if (code) for (const a of Object.keys(keys)) keys[a] = keys[a].map((c) => (c === code ? '' : c)); // unbind duplicates
          keys[action][parseInt(idx, 10)] = code || '';
          s.set('keys', keys);
          render(tab);
          setTimeout(() => this.screens.current?.el.querySelector(`[data-arg="${arg}"]`)?.focus(), 40);
        };
      },
    }, { back: () => this.closeSettings(), onShow: () => setTimeout(() => render(tab), 0) });
  }

  closeSettings() {
    this.screens.pop();
    if (this.needReload && this.game) { this.needReload = false; this.hud.message(t('Texture quality applies from the next level.'), 'info'); }
  }

  async showScores(tab = 'all', highlight = null) {
    const render = (id, list, offline) => {
      const scr = this.screens.current;
      if (!scr || !scr.el.dataset.scores) return;
      scr.opts.redraw = () => { scr.el.innerHTML = scoresHtml(id, list, highlight, offline); };
      scr.opts.redraw();
      this.screens.focusFirst();
    };
    const load = async (id) => {
      render(id, null);
      let list = null, offline = false;
      try {
        const r = await fetch(`api/scores?difficulty=${encodeURIComponent(id)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        list = (await r.json()).scores || [];
      } catch {
        offline = true;
        list = store.localScores().filter((e) => id === 'all' || e.difficulty === id).slice(0, 10);
      }
      render(id, list, offline);
    };
    this.screens.push('', { tab: (id) => load(id), back: () => this.screens.pop() }, { back: () => this.screens.pop(), onShow: (el) => { el.dataset.scores = '1'; load(tab); } });
  }

  // ------------------------------------------------------------ runs
  continueRun() {
    const run = store.loadRun();
    if (!run) return;
    this.startRun(run);
  }

  newGame(diffId, startLevel = 1) {
    const run = newRun(diffId, startLevel);
    // starting later than level 1: arrive with the gear and growth of a veteran
    if (startLevel > 1) {
      for (const [w, lvl] of Object.entries(WEAPON_LEVEL)) if (lvl < startLevel) run.weapons[w] = true;
      run.ammo = { bullets: 120, shells: startLevel > 2 ? 24 : 0, rockets: startLevel > 8 ? 10 : 0, cells: startLevel > 14 ? 120 : 0 };
      run.strength += startLevel - 1; run.stamina += startLevel - 1;
      run.xp = 150 * (startLevel - 1) * startLevel / 2;
      run.health = 100 + (run.stamina - 10) * 2;
      run.armor = startLevel > 5 ? 50 : 0;
      run.practice = true;
    }
    store.clearRun();
    if (startLevel === 1) this.screens.show(() => `<p class="story">${t(STORY.intro)}</p><div class="menu row"><button class="btn primary" data-action="go">${t('Begin')}</button></div>`, { go: () => this.startRun(run) }, { back: () => this.startRun(run), start: () => this.startRun(run) });
    else this.startRun(run);
  }

  async startRun(run, fromDeath = false) {
    this.screens.clear();
    this.state = 'loading';
    this.input.enabled = false;
    this.hud.show(false);
    this.updateTouch();
    const info = levelInfo(run.level);
    const title = t('Level {n}: {name}', { n: run.level, name: t(info.name) });
    this.showLoading(title);
    this.demo = null;
    if (!fromDeath || !this.game || this.game.L.n !== run.level || this.needReload) {
      this.needReload = false;
      this.currentLevel = await this.loadLevel(run.level, run.difficulty, (f, text) => this.progress(f, `${title} — ${text}`));
    } else {
      this.renderer.setLevel(this.currentLevel); // fresh doors/occupancy
    }
    store.saveRun(run);
    store.unlock(run.level);
    this.game = this.makeGame(this.currentLevel, run);
    if (this.audio && this.audio.preload) {
      const voices = [...new Set(this.game.monsters.map((m) => m.def.voice))];
      try { this.audio.preload(['monster_sight', 'monster_pain', 'monster_death', 'monster_attack'], voices); } catch { /* optional */ }
    }
    this.hud.cache = {};
    this.hideLoading();
    this.music(run.level);
    this.audio?.sfx('level_start');
    this.state = 'playing';
    this.input.enabled = true;
    this.input.reset();
    this.hud.show(true);
    this.hud.automap = false;
    this.updateTouch();
    this.hud.message(`${run.level}. ${t(info.name)}`, 'boss');
    if (info.boss) setTimeout(() => this.game && this.hud.message(t('A great evil stirs ahead…'), 'warn'), 1800);
    if (!this.input.touchActive()) this.input.lock();
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.input.enabled = false;
    this.input.reset();
    this.ignoreUnlock = true;
    this.input.unlock();
    setTimeout(() => { this.ignoreUnlock = false; }, 100);
    this.updateTouch();
    const g = this.game;
    this.screens.show(() => pauseHtml({ framed, levelText: `${g.L.n}. ${t(g.L.name)} — ${t(difficulty(g.run.difficulty).name)}` }), {
      resume: () => this.resume(),
      settings: () => this.showSettings(),
      help: () => this.showHelp(),
      restart: () => { const snap = JSON.parse(JSON.stringify(g.snapshot)); this.startRun(snap, true); },
      quit: () => this.quitToTitle(),
      exit: () => this.exitToArcade(),
    }, { back: () => this.resume(), start: () => this.resume(), keys: { KeyP: () => this.resume() } });
  }

  resume() {
    this.screens.clear();
    this.state = 'playing';
    this.input.enabled = true;
    this.input.reset();
    this.updateTouch();
    if (!this.input.touchActive()) this.input.lock();
  }

  async quitToTitle() {
    this.screens.clear();
    this.hud.show(false);
    this.game = null;
    this.showLoading(t('Returning to the surface…'));
    await this.startAttract();
    this.hideLoading();
    this.showTitle();
  }

  exitToArcade() {
    // the arcade launcher accepts this message from the framed game's origin
    this.input.unlock();
    let target = '*';
    try { if (location.ancestorOrigins && location.ancestorOrigins.length) target = location.ancestorOrigins[0]; } catch { /* ignore */ }
    try { window.parent.postMessage({ source: 'arcade-bridge', type: 'exit', reason: 'menu' }, target); } catch { /* not framed */ }
  }

  onComplete(summary) {
    const run = this.game.run;
    this.state = 'intermission';
    this.input.enabled = false;
    this.input.unlock();
    this.updateTouch();
    this.music('levelclear');
    setTimeout(() => {
      this.hud.show(false);
      this.screens.show(() => intermissionHtml(summary, run), {
        next: () => this.nextLevel(),
        quit: () => { run.level = Math.min(LEVEL_COUNT, summary.n + 1); store.saveRun(run); this.quitToTitle(); },
      }, { start: () => this.nextLevel(), back: () => {} });
    }, 900);
  }

  nextLevel() {
    const run = this.game.run;
    if (run.level >= LEVEL_COUNT) { this.endRun(true); return; }
    run.level++;
    // carry over health (at least half), armour and weapons
    this.startRun(run);
  }

  onDeath() {
    const g = this.game;
    setTimeout(() => {
      if (this.game !== g) return;
      const run = g.run;
      if (run.lives > 1) {
        const snap = JSON.parse(JSON.stringify(g.snapshot));
        snap.lives = run.lives - 1;
        snap.score = Math.max(snap.score, Math.round(run.score * 0.9)); // keep most of what was earned
        snap.xp = run.xp;
        snap.time = run.time;
        snap.kills = run.kills;
        this.hud.message(snap.lives === 1 ? t('1 life left') : t('{n} lives left', { n: snap.lives }), 'warn');
        this.startRun(snap, true);
      } else this.endRun(false);
    }, 2800);
  }

  endRun(won) {
    const run = this.game ? this.game.run : store.loadRun();
    this.state = 'gameover';
    this.input.enabled = false;
    this.input.unlock();
    this.hud.show(false);
    this.updateTouch();
    store.clearRun();
    this.music(won ? 'victory' : 'gameover');
    const maxName = this.server.maxNameLength || 16;
    const submit = async () => {
      const inp = document.getElementById('nameinput');
      const name = (inp && inp.value.trim()) || 'Anonymous';
      this.settings.set('playerName', name);
      const entry = { name, score: run.score, level: run.level, difficulty: run.difficulty, kills: run.kills, secrets: run.secrets, timeSec: Math.round(run.time), xp: run.xp, won };
      store.addLocalScore({ ...entry, date: new Date().toISOString() });
      try {
        await fetch('api/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry) });
      } catch { /* offline: kept locally */ }
      this.game = null;
      await this.quitToTitle();
      this.showScores(run.difficulty, entry);
    };
    this.screens.show(() => gameOverHtml(run, won, document.getElementById('nameinput')?.value ?? this.settings.get('playerName'), maxName, won ? t(STORY.victory) : ''), {
      submit,
      skip: () => { this.game = null; this.quitToTitle(); },
    }, { back: () => {} });
  }

  // ------------------------------------------------------------ loop
  loop(now) {
    requestAnimationFrame((ts) => this.loop(ts));
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (!(dt > 0)) return;
    this.frameAvg = this.frameAvg * 0.95 + dt * 1000 * 0.05;
    this.fpsAvg = 1000 / this.frameAvg;
    dt = Math.min(dt, 0.05);
    // gamepad navigation in menus
    if (!this.input.enabled && this.screens && this.screens.current) this.screens.pad(this.input.padMenu());
    if (this.state === 'title' && this.demo) {
      this.updateAttract(dt);
      const { view, scene } = this.demo.buildScene({ headBob: false });
      scene.weapon = null;
      scene.exposure = 1.05;
      this.renderer.render(view, scene);
      return;
    }
    const g = this.game;
    if (!g || this.state === 'loading') return;
    if (this.state === 'playing') {
      const cmd = this.input.frame(dt);
      if (cmd.pause) { this.pause(); return; }
      if (cmd.map) this.hud.automap = !this.hud.automap;
      // two sub-steps when the frame was long, for stable collisions
      const steps = dt > 1 / 40 ? 2 : 1;
      for (let i = 0; i < steps; i++) {
        const c = i === 0 ? cmd : { ...cmd, use: false, weapon: null, cycle: 0, turn: 0 };
        if (i === 0 && steps > 1) c.turn = cmd.turn;
        g.update(dt / steps, c);
      }
      if (this.audio) { this.audio.setListener(g.p.x, g.p.y, g.p.angle); this.audio.setMusicIntensity(g.intensity || 0); this.audio.update(dt); }
      this.dynamicResolution(dt);
    } else if (this.state === 'intermission' || this.state === 'gameover') {
      g.update(dt, { fwd: 0, strafe: 0, turn: 0, fire: false });
    }
    const { view, scene } = g.buildScene(this.settingsView());
    this.renderer.render(view, scene);
    if (this.state === 'playing' || this.state === 'intermission') { this.hud.update(g, this.fpsAvg); this.hud.drawFx(g, this.renderer); }
  }

  dynamicResolution(dt) {
    if (!this.settings.get('dynamicRes') || this.settings.get('renderScale') > 0) return;
    this.dynT = (this.dynT || 0) + dt;
    if (this.dynT < 1.5) return;
    this.dynT = 0;
    const ft = this.frameAvg;
    let s = this.dynScale;
    if (ft > 24 && s > 0.5) s = Math.max(0.5, s - 0.1);
    else if (ft < 15 && s < 1) s = Math.min(1, s + 0.05);
    if (s !== this.dynScale) { this.dynScale = s; this.renderer.setOptions({ renderScale: this.baseScale * s }); }
  }
}

const app = new App();
window.addEventListener('DOMContentLoaded', () => {
  app.boot().catch((e) => { console.error(e); app.fatal(t('Failed to start: {error}', { error: e.message })); });
});
window.__app = app;
export default app;
