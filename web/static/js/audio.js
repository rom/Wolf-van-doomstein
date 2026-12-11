/* ============================================================================
 * Wolf van Doomstein — procedural audio engine
 * ----------------------------------------------------------------------------
 * Everything here is synthesized at runtime with the Web Audio API: there are
 * no audio asset files. Vanilla ES module, no dependencies, no eval, no
 * AudioWorklet.
 *
 * Layout of this file
 *   1. Constants & small utilities (seeded PRNG, math helpers)
 *   2. Precomputed waveshaper curves, noise buffers, reverb impulse response
 *   3. Kit — a tiny DSP construction toolkit used by every SFX "recipe"
 *   4. SFX recipes (weapons, impacts/world, pickups, player, UI)
 *   5. Monster voice synthesis (formant "vocalizer" + per-voice extras)
 *   6. Music: pre-rendered instrument samples, live synth voices, Track
 *      (lookahead sequencer) and the deterministic song generator
 *   7. AudioEngine (public API): mixing graph, voice management, positional
 *      audio, music crossfading/intensity, pause/resume.
 *
 * Signal graph
 *   sfx voices ──► sfxBus ─► sfxGain ─┐
 *   music tracks ► musicBus ► duck ► musicGain ─┤─► masterGain ► comp ► limiter ► clip ► out
 *   sends ──────► convolver reverb ► verbReturn ┘
 *
 * SFX are rendered once (mono) through OfflineAudioContext into AudioBuffers
 * and cached (a few random variants for frequently repeated sounds); playback
 * is then just BufferSource → gain (→ lowpass → panner) → bus, which keeps
 * the per-shot CPU cost tiny on phones.
 * ========================================================================== */

// ─── 1. Constants & utilities ──────────────────────────────────────────────

const MAX_VOICES = 24;          // simultaneous SFX voices (oldest/quietest stolen)
const MAX_DIST = 24;            // map units: positional sounds inaudible beyond
const SCHED_AHEAD = 0.12;       // music lookahead (s)
const SCHED_AHEAD_HIDDEN = 1.5; // larger lookahead while tab hidden (timer throttling)
const TICK_MS = 25;             // scheduler tick
const XFADE = 1.5;              // music crossfade (s)
const SFX_RATE = 32000;         // sample rate for pre-rendered SFX (memory saver)
const MUSIC_TRIM = 0.36;        // internal music bus trim
const SFX_TRIM = 0.9;           // internal sfx bus trim
const RENDER_CONCURRENCY = 2;   // simultaneous offline renders

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const mod = (a, n) => ((a % n) + n) % n;

/** Mulberry32: small, fast, deterministic PRNG returning floats in [0,1). */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const rr = (R, a, b) => a + (b - a) * R();
const ri = (R, a, b) => Math.floor(a + (b - a + 1) * R());
const pick = (R, arr) => arr[Math.floor(R() * arr.length) % arr.length];

function getAudioContextClass() {
  if (typeof window === 'undefined') return null;
  return window.AudioContext || window.webkitAudioContext || null;
}
function getOfflineContextClass() {
  if (typeof window === 'undefined') return null;
  return window.OfflineAudioContext || window.webkitOfflineAudioContext || null;
}

/** startRendering() returns a promise in modern browsers, uses oncomplete in old WebKit. */
function renderOffline(oc) {
  return new Promise((resolve, reject) => {
    let done = false;
    oc.oncomplete = (e) => { if (!done) { done = true; resolve(e.renderedBuffer); } };
    try {
      const p = oc.startRendering();
      if (p && typeof p.then === 'function') {
        p.then((b) => { if (!done) { done = true; resolve(b); } }, (err) => { if (!done) { done = true; reject(err); } });
      }
    } catch (err) { if (!done) { done = true; reject(err); } }
  });
}

/** Creates an OfflineAudioContext, falling back to the realtime rate if `sr` is refused. */
function makeOffline(channels, seconds, sr, fallbackSr) {
  const OAC = getOfflineContextClass();
  if (!OAC) return null;
  try { return new OAC(channels, Math.max(1, Math.ceil(seconds * sr)), sr); }
  catch (e) { return new OAC(channels, Math.max(1, Math.ceil(seconds * fallbackSr)), fallbackSr); }
}

/** A stereo panner that also works on old Safari (no StereoPannerNode). */
function makePanner(ctx, pan = 0) {
  if (ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    p._stereo = true;
    return p;
  }
  const p = ctx.createPanner();
  p.panningModel = 'equalpower';
  p.distanceModel = 'linear';
  p.refDistance = 1; p.maxDistance = 10000; p.rolloffFactor = 0;
  setPannerPos(p, pan);
  return p;
}
function setPannerPos(p, pan, t, ctx) {
  if (p._stereo) {
    if (ctx) p.pan.setTargetAtTime(pan, t, 0.03); else p.pan.value = pan;
    return;
  }
  const x = Math.sin(pan * Math.PI / 2), z = -Math.cos(pan * Math.PI / 2);
  if (p.positionX) { p.positionX.value = x; p.positionY.value = 0; p.positionZ.value = z; }
  else if (p.setPosition) p.setPosition(x, 0, z);
}

// ─── 2. Precomputed curves, noise and impulse responses ───────────────────

function makeCurve(fn, n = 2048) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = fn((i / (n - 1)) * 2 - 1);
  return c;
}
/** Waveshaper transfer curves (shared, computed once). */
const CURVES = {
  soft: makeCurve((x) => Math.tanh(x * 1.6) / Math.tanh(1.6)),
  drive: makeCurve((x) => Math.tanh(x * 5) / Math.tanh(5)),
  // asymmetric "fuzz" for guitars & monster grit (even harmonics)
  fuzz: makeCurve((x) => (x >= 0 ? 1 - Math.exp(-x * 14) : -(1 - Math.exp(x * 9)) * 0.92)),
  // wavefolder: metallic / stone screech
  fold: makeCurve((x) => Math.sin(x * Math.PI * 2.2) * 0.8),
  // coarse quantizer: electric grit
  crush: makeCurve((x) => Math.round(x * 5) / 5),
  // final safety clipper: linear to 0.75, soft knee, ceiling < 0.96
  limit: makeCurve((x) => {
    const a = Math.abs(x), s = x < 0 ? -1 : 1;
    return a < 0.75 ? x : s * (0.75 + 0.21 * Math.tanh((a - 0.75) / 0.21));
  }, 4096),
};

/** White, pink and brown mono noise buffers (2 s each, looped with random offsets). */
function makeNoiseBuffers(ctx) {
  const sr = ctx.sampleRate, len = Math.floor(sr * 2);
  const R = mulberry32(1234567);
  const white = ctx.createBuffer(1, len, sr), pink = ctx.createBuffer(1, len, sr), brown = ctx.createBuffer(1, len, sr);
  const w = white.getChannelData(0), p = pink.getChannelData(0), b = brown.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
  for (let i = 0; i < len; i++) {
    const x = R() * 2 - 1;
    w[i] = x * 0.9;
    // Paul Kellet's pink filter
    b0 = 0.99886 * b0 + x * 0.0555179; b1 = 0.99332 * b1 + x * 0.0750759;
    b2 = 0.969 * b2 + x * 0.153852; b3 = 0.8665 * b3 + x * 0.3104856;
    b4 = 0.55 * b4 + x * 0.5329522; b5 = -0.7616 * b5 - x * 0.016898;
    p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * 0.5362) * 0.11;
    b6 = x * 0.115926;
    br = (br + 0.02 * x) / 1.02;
    b[i] = br * 3.5;
  }
  // crossfade loop seams to avoid periodic clicks
  for (const d of [w, p, b]) {
    const n = 512;
    for (let i = 0; i < n; i++) { const t = i / n; d[i] = d[i] * t + d[len - n + i] * (1 - t); }
  }
  return { white, pink, brown };
}

/** Generated stereo reverb IR: early reflections + darkening exponential tail. */
function makeImpulse(ctx, seconds = 2.8, decay = 2.6) {
  const sr = ctx.sampleRate, len = Math.floor(sr * seconds);
  const ir = ctx.createBuffer(2, len, sr);
  const R = mulberry32(98765);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.pow(1 - t / seconds, decay) * Math.exp(-t * 1.2);
      const coef = 0.15 + 0.8 * Math.min(1, t / seconds * 1.6); // darker as it decays
      lp = lp + (1 - coef) * ((R() * 2 - 1) - lp);
      const fadeIn = t < 0.012 ? t / 0.012 : 1;
      d[i] = lp * env * fadeIn * 0.9;
    }
    // early reflections (different per channel for width)
    for (let r = 0; r < 14; r++) {
      const t = 0.008 + R() * 0.09;
      const idx = Math.floor(t * sr);
      if (idx < len) d[idx] += (R() < 0.5 ? -1 : 1) * (0.5 - t * 3) * 0.9;
    }
  }
  return ir;
}

// ─── 3. Kit: DSP construction helpers for recipes ──────────────────────────
// All times are relative to the kit's start time `t`. Works on any
// BaseAudioContext (we use it on OfflineAudioContexts).

class Kit {
  constructor(c, out, t, R, shared) {
    this.c = c; this.out = out; this.t = t; this.R = R; this.sh = shared;
  }
  rand(a = 0, b = 1) { return a + (b - a) * this.R(); }
  ri(a, b) { return Math.floor(this.rand(a, b + 1)); }
  g(v = 1) { const n = this.c.createGain(); n.gain.value = v; return n; }
  f(type, freq, Q = 1, gain = 0) {
    const n = this.c.createBiquadFilter();
    n.type = type; n.frequency.value = freq; n.Q.value = Q; n.gain.value = gain;
    return n;
  }
  ws(name, os = '2x') { const n = this.c.createWaveShaper(); n.curve = CURVES[name]; n.oversample = os; return n; }
  o(type, freq, s = 0, dur = 1) {
    const n = this.c.createOscillator();
    n.type = type; n.frequency.value = freq;
    n.start(this.t + s); n.stop(this.t + s + dur);
    return n;
  }
  nz(color = 'white', s = 0, dur = 1, rate = 1) {
    const n = this.c.createBufferSource();
    n.buffer = this.sh.noise[color]; n.loop = true; n.playbackRate.value = rate;
    n.start(this.t + s, this.rand(0, n.buffer.duration * 0.9));
    n.stop(this.t + s + dur);
    return n;
  }
  /** connect a→b→c…, returns last */
  ch(...ns) { for (let i = 0; i < ns.length - 1; i++) ns[i].connect(ns[i + 1]); return ns[ns.length - 1]; }
  /** envelope from points [[time, value, mode]], mode: 'l' linear, 'e' exponential, 's' set */
  env(p, pts) {
    const t = this.t;
    p.setValueAtTime(pts[0][1], t + pts[0][0]);
    for (let i = 1; i < pts.length; i++) {
      const [s, v, m] = pts[i];
      if (m === 'e') p.exponentialRampToValueAtTime(Math.max(v, 1e-4), t + s);
      else if (m === 's') p.setValueAtTime(v, t + s);
      else p.linearRampToValueAtTime(v, t + s);
    }
  }
  perc(p, s, a, peak, d) { this.env(p, [[s, 1e-4], [s + a, peak, 'l'], [s + a + d, 1e-4, 'e']]); }
  sweep(p, s, v0, v1, dur) {
    p.setValueAtTime(Math.max(v0, 1e-4), this.t + s);
    p.exponentialRampToValueAtTime(Math.max(v1, 1e-4), this.t + s + dur);
  }
  /** oscillator with pitch sweep and percussive envelope */
  tone(type, f0, f1, s, a, d, peak, dest = this.out, sw) {
    const o = this.o(type, f0, s, a + d + 0.02);
    if (f1 !== f0) this.sweep(o.frequency, s, f0, f1, sw || a + d);
    const g = this.g(0); this.perc(g.gain, s, a, peak, d);
    this.ch(o, g, dest);
    return o;
  }
  /** filtered noise burst with filter sweep and percussive envelope */
  noiseHit(color, type, f0, f1, Q, s, a, d, peak, dest = this.out, sw) {
    const n = this.nz(color, s, a + d + 0.02);
    const fl = this.f(type, f0, Q);
    if (f1 !== f0) this.sweep(fl.frequency, s, f0, f1, sw || a + d);
    const g = this.g(0); this.perc(g.gain, s, a, peak, d);
    this.ch(n, fl, g, dest);
    return fl;
  }
  lfo(type, rate, depth, s, dur, param) {
    const o = this.o(type, rate, s, dur); const g = this.g(depth);
    o.connect(g); g.connect(param);
    return o;
  }
  /** ring modulation: returns a gain node carrying src × osc */
  ringmod(src, type, freq, s, dur) {
    const g = this.g(0); src.connect(g);
    const m = this.o(type, freq, s, dur); m.connect(g.gain);
    return g;
  }
  /** random short noise grains (debris, crackle, sparks) */
  crackle(s, dur, n, fc, amp, decay = false, dest = this.out) {
    for (let i = 0; i < n; i++) {
      const u = decay ? Math.pow(this.R(), 1.8) : this.R();
      const ts = s + dur * u;
      const a = amp * (decay ? 1 - u : 1) * this.rand(0.3, 1);
      const f = fc * this.rand(0.4, 2.5);
      this.noiseHit('white', 'bandpass', f, f, this.rand(1, 6), ts, 0.001, this.rand(0.005, 0.04), a * 3, dest);
    }
  }
  /** mechanical metal click (gun parts, switches) */
  clack(s, f, peak = 1, dest = this.out) {
    this.noiseHit('white', 'bandpass', f, f, 2.5, s, 0.001, 0.035, 1.6 * peak, dest);
    this.noiseHit('white', 'bandpass', f * 2.3, f * 2.3, 10, s, 0.001, 0.07, 2.5 * peak, dest);
    this.tone('sine', 260, 130, s, 0.001, 0.05, 0.45 * peak, dest);
  }
  /** heavy low thunk (doors, landings, bodies) */
  thunk(s, peak = 1, f = 90, dest = this.out) {
    this.tone('sine', f, f * 0.5, s, 0.002, 0.25, peak, dest);
    this.noiseHit('pink', 'lowpass', 1200, 200, 0.8, s, 0.002, 0.15, peak * 0.9, dest);
    this.noiseHit('white', 'bandpass', 600, 600, 3, s, 0.001, 0.05, peak * 0.8, dest);
  }
  /** inharmonic bell (sine partials, higher ones decay faster) */
  bell(f, s, dur, peak, dest = this.out) {
    const parts = [[1, 1], [2.0, 0.35], [2.76, 0.45], [5.4, 0.2], [8.93, 0.08]];
    const ny = this.c.sampleRate * 0.45;
    parts.forEach(([m, a], i) => {
      if (f * m > ny) return;
      this.tone('sine', f * m, f * m, s, 0.002, dur / (1 + i * 0.7), peak * a, dest);
    });
  }
  /** gong / tam-tam: slow-blooming inharmonic partials */
  gong(f, s, dur, peak, dest = this.out) {
    const parts = [[1, 1], [1.48, 0.6], [1.98, 0.5], [2.47, 0.35], [2.9, 0.3], [3.61, 0.2], [4.3, 0.12]];
    parts.forEach(([m, a], i) => {
      const o = this.o('sine', f * m, s, dur + 0.05);
      const g = this.g(0);
      this.env(g.gain, [[s, 1e-4], [s + 0.02 + i * 0.03, peak * a, 'l'], [s + dur, 1e-4, 'e']]);
      this.lfo('sine', 0.5 + i * 0.37, f * m * 0.004, s, dur, o.frequency);
      this.ch(o, g, dest);
    });
    this.noiseHit('pink', 'bandpass', f * 4, f * 2, 1, s, 0.002, 0.3, peak * 0.4, dest);
  }
  /** brass-like note: detuned saws, filter "blat" on attack */
  brass(f, s, dur, peak, dest = this.out) {
    const o1 = this.o('sawtooth', f, s, dur + 0.25), o2 = this.o('sawtooth', f * 1.004, s, dur + 0.25);
    const lp = this.f('lowpass', f * 1.2, 2.5);
    this.env(lp.frequency, [[s, f * 1.2], [s + 0.06, Math.min(f * 8, 9000), 'e'], [s + 0.3, Math.min(f * 3.5, 6000), 'e'], [s + dur + 0.2, f * 1.5, 'e']]);
    this.lfo('sine', 5.5, f * 0.006, s + 0.15, dur, o1.frequency);
    const g = this.g(0);
    this.env(g.gain, [[s, 1e-4], [s + 0.03, peak, 'l'], [s + dur, peak * 0.75, 'l'], [s + dur + 0.2, 1e-4, 'e']]);
    o1.connect(lp); o2.connect(lp);
    this.ch(lp, g, dest);
  }
  /** distorted power chord stab (root, fifth, octave) through a cab-sim */
  powerChord(f, s, dur, peak, dest = this.out, mute = false) {
    const pre = this.f('lowpass', mute ? 1300 : 2800, 0.7);
    [[1, 1], [1.003, 0.8], [1.498, 0.8], [2.0, 0.6], [0.5, 0.5]].forEach(([m, a]) => {
      const o = this.o('sawtooth', f * m, s, dur + 0.1); const g = this.g(a * 0.5); this.ch(o, g, pre);
    });
    const hp = this.f('highpass', 85, 0.7), lo = this.f('peaking', 120, 1, 4), mid = this.f('peaking', 500, 1, -5);
    const pres = this.f('peaking', 2200, 1.2, 4), cab = this.f('lowpass', 4300, 0.8);
    const g = this.g(0);
    this.env(g.gain, [[s, 1e-4], [s + 0.004, peak, 'l'], [s + dur * 0.6, peak * 0.7, 'l'], [s + dur, 1e-4, 'e']]);
    this.ch(pre, this.ws('fuzz', '4x'), hp, lo, mid, pres, cab, g, dest);
  }
}

// ─── 4. SFX recipes ────────────────────────────────────────────────────────
// Each entry: { dur, lvl (normalized peak), verb (reverb send), vary (random
// pitch ±), variants (cached random renders), duck (duck music), prio, hifi,
// fn(kit) }. Buffers are peak-normalized to `lvl` after rendering, so recipe
// gains only set the internal balance between layers.

const SFX = Object.create(null);
function def(name, dur, opts, fn) {
  SFX[name] = Object.assign({ name, dur, lvl: 0.8, verb: 0.15, vary: 0.04, variants: 1, duck: 0, prio: 1, hifi: false }, opts, { fn });
}

// ---- Weapons ---------------------------------------------------------------

def('knife', 0.35, { lvl: 0.55, verb: 0.08, vary: 0.08, variants: 2, hifi: true }, (k) => {
  k.noiseHit('white', 'bandpass', 600, 4200, 1.5, 0, 0.06, 0.14, 0.9);
  k.noiseHit('pink', 'highpass', 2000, 6000, 0.7, 0.02, 0.03, 0.12, 0.35);
  k.tone('sine', 3800, 3600, 0.05, 0.004, 0.25, 0.06);
  k.tone('sine', 5230, 5100, 0.05, 0.004, 0.2, 0.035);
});

def('pistol', 0.6, { lvl: 0.85, verb: 0.25, vary: 0.05, variants: 2 }, (k) => {
  const bus = k.g(1); k.ch(bus, k.ws('drive'), k.out);
  k.noiseHit('white', 'highpass', 3000, 3000, 0.7, 0, 0.001, 0.02, 0.9, bus);
  k.noiseHit('white', 'lowpass', 4500, 600, 0.8, 0, 0.002, 0.12, 0.8, bus);
  k.tone('sine', 180, 45, 0, 0.002, 0.12, 1.0, bus);
  k.tone('triangle', 900, 300, 0, 0.001, 0.04, 0.3, bus);
  k.noiseHit('pink', 'lowpass', 1500, 300, 0.5, 0.02, 0.01, 0.4, 0.25);
});

def('shotgun', 1.0, { lvl: 0.95, verb: 0.3, prio: 2 }, (k) => {
  const bus = k.g(0.9); k.ch(bus, k.ws('drive'), k.f('lowpass', 6500), k.out);
  k.noiseHit('white', 'highpass', 2500, 2500, 0.7, 0, 0.001, 0.03, 1, bus);
  k.noiseHit('white', 'lowpass', 6000, 450, 0.7, 0, 0.003, 0.3, 1, bus);
  k.tone('sine', 120, 32, 0, 0.003, 0.32, 1.2, bus);
  k.tone('square', 300, 60, 0, 0.001, 0.06, 0.25, bus);
  k.noiseHit('brown', 'lowpass', 800, 150, 0.5, 0.03, 0.02, 0.7, 0.6);
  k.crackle(0.03, 0.5, 10, 1800, 0.15, true);
});

def('shotgun_pump', 0.5, { lvl: 0.6, verb: 0.1 }, (k) => {
  k.clack(0, 1800);
  k.noiseHit('white', 'bandpass', 3000, 1500, 1, 0.04, 0.02, 0.1, 0.25);
  k.clack(0.2, 2400, 1.1);
});

def('chaingun', 0.3, { lvl: 0.72, verb: 0.16, variants: 3, vary: 0.06 }, (k) => {
  const bus = k.g(1); k.ch(bus, k.ws('drive'), k.out);
  k.noiseHit('white', 'highpass', 3500, 3500, 0.7, 0, 0.0005, 0.015, 0.9, bus);
  k.noiseHit('white', 'lowpass', 5000, 900, 0.8, 0, 0.002, 0.07, 0.8, bus);
  k.tone('sine', 160, 50, 0, 0.002, 0.07, 1.0, bus);
  k.tone('square', 2400 * k.rand(0.95, 1.05), 2300, 0.004, 0.001, 0.03, 0.05);
  k.noiseHit('pink', 'lowpass', 1200, 400, 0.5, 0.01, 0.01, 0.18, 0.18);
});

def('rocket_fire', 1.1, { lvl: 0.85, verb: 0.25, prio: 2 }, (k) => {
  k.tone('sine', 140, 50, 0, 0.004, 0.25, 0.9);
  k.noiseHit('white', 'highpass', 2000, 2000, 0.7, 0, 0.001, 0.03, 0.6);
  const n = k.nz('pink', 0, 1.1), f = k.f('bandpass', 400, 0.8);
  k.sweep(f.frequency, 0, 400, 2200, 0.15); k.sweep(f.frequency, 0.15, 2200, 600, 0.9);
  const g = k.g(0); k.env(g.gain, [[0, 1e-4], [0.05, 1.2, 'l'], [0.3, 0.8, 'l'], [1.05, 1e-4, 'e']]);
  k.ch(n, f, g, k.ws('soft'), k.out);
  k.crackle(0.02, 0.9, 30, 2000, 0.25);
});

function explosionCore(k, big = 1) {
  const bus = k.g(1); k.ch(bus, k.ws('drive'), k.out);
  k.tone('sine', 90, 28, 0, 0.005, 1.2 * big, 1.1, bus, 0.8);
  k.tone('sine', 55, 22, 0, 0.01, 1.6 * big, 0.8, k.out, 1.2);
  k.noiseHit('white', 'lowpass', 7000, 180, 0.7, 0, 0.002, 1.3 * big, 1.0, bus, 1.0);
  k.noiseHit('brown', 'lowpass', 600, 80, 0.5, 0, 0.05, 2.2 * big, 1.2);
  k.noiseHit('white', 'highpass', 1500, 1500, 0.7, 0, 0.001, 0.05, 0.7);
  k.crackle(0.15, 1.8 * big, 45, 1500, 0.3, true);
}
def('explosion', 2.6, { lvl: 1.0, verb: 0.45, duck: 1, prio: 3, variants: 2 }, (k) => explosionCore(k));

def('plasma', 0.45, { lvl: 0.65, verb: 0.25, vary: 0.05, variants: 2, hifi: true }, (k) => {
  const g = k.g(0); k.perc(g.gain, 0, 0.003, 0.8, 0.3);
  const o = k.o('sawtooth', 1400, 0, 0.4); k.sweep(o.frequency, 0, 1400, 260, 0.25);
  const rm = k.ringmod(o, 'square', 330, 0, 0.4);
  k.ch(rm, k.f('bandpass', 1800, 1.2), g, k.out);
  k.tone('sine', 2200, 500, 0, 0.002, 0.18, 0.4);
  k.noiseHit('white', 'highpass', 5000, 3000, 0.7, 0, 0.002, 0.2, 0.3);
});

def('lightning', 0.2, { lvl: 0.55, verb: 0.15, variants: 4, vary: 0.08, hifi: true }, (k) => {
  const n = k.nz('white', 0, 0.2), am = k.g(0); n.connect(am);
  k.lfo('square', k.rand(35, 90), 1, 0, 0.2, am.gain);
  const g = k.g(0); k.env(g.gain, [[0, 1e-4], [0.004, 0.9, 'l'], [0.06, 0.5, 'e'], [0.18, 1e-4, 'e']]);
  k.ch(am, k.f('highpass', 1200, 0.7), k.ws('crush', 'none'), g, k.out);
  const b = k.o('sawtooth', k.rand(55, 75), 0, 0.2), bg = k.g(0);
  k.env(bg.gain, [[0, 1e-4], [0.005, 0.5, 'l'], [0.18, 1e-4, 'e']]);
  k.ch(b, k.f('bandpass', 900, 2), bg, k.out);
  k.crackle(0, 0.15, 8, 4000, 0.5);
});

def('cannon_charge', 0.95, { lvl: 0.7, verb: 0.25, vary: 0, prio: 2 }, (k) => {
  const g = k.g(0); k.env(g.gain, [[0, 1e-3], [0.7, 0.8, 'e'], [0.85, 0.8, 'l'], [0.93, 1e-4, 'e']]);
  const lp = k.f('lowpass', 300, 4); k.sweep(lp.frequency, 0, 300, 5000, 0.85);
  [1, 1.007, 0.5].forEach((m) => { const o = k.o('sawtooth', 80 * m, 0, 0.95); k.sweep(o.frequency, 0, 80 * m, 640 * m, 0.85); o.connect(lp); });
  const trem = k.g(1); k.ch(lp, trem, g, k.out);
  const l = k.lfo('sine', 8, 0.4, 0, 0.95, trem.gain); k.sweep(l.frequency, 0, 8, 40, 0.85);
  k.noiseHit('white', 'bandpass', 1000, 8000, 2, 0, 0.8, 0.1, 0.4, k.out, 0.85);
});

def('cannon_fire', 2.4, { lvl: 1.0, verb: 0.5, duck: 1, prio: 3 }, (k) => {
  const bus = k.g(1); k.ch(bus, k.ws('fuzz'), k.f('lowpass', 5000), k.out);
  k.tone('sine', 70, 22, 0, 0.004, 1.5, 1.2, bus, 1.2);
  k.tone('sawtooth', 1600, 55, 0, 0.002, 0.6, 0.5, bus, 0.5);
  k.tone('square', 800, 40, 0, 0.002, 0.5, 0.3, bus, 0.4);
  k.noiseHit('white', 'lowpass', 9000, 150, 0.7, 0, 0.002, 1.6, 1, bus, 1.4);
  k.noiseHit('brown', 'lowpass', 400, 60, 0.5, 0, 0.05, 2.2, 1.2);
  k.crackle(0.1, 1.8, 40, 2500, 0.25, true);
});

def('railgun', 1.3, { lvl: 0.85, verb: 0.4, prio: 2, hifi: true }, (k) => {
  k.tone('sine', 4000, 300, 0, 0.001, 0.25, 0.6, k.out, 0.2);
  k.tone('sawtooth', 2000, 120, 0, 0.001, 0.3, 0.25, k.out, 0.25);
  k.noiseHit('white', 'highpass', 6000, 2000, 0.7, 0, 0.001, 0.15, 0.6);
  k.tone('sine', 120, 40, 0, 0.002, 0.3, 0.8);
  [1230, 2470, 3890, 5120].forEach((f, i) => k.noiseHit('white', 'bandpass', f, f * 0.98, 60, 0, 0.002, 1.1 - i * 0.15, 7 / (i + 1)));
  const o = k.o('sine', 1800, 0.02, 1.1), g = k.g(0);
  k.env(g.gain, [[0.02, 1e-4], [0.04, 0.12, 'l'], [1.1, 1e-4, 'e']]);
  k.lfo('sine', 35, 120, 0.02, 1.1, o.frequency);
  k.ch(o, g, k.out);
});

def('empty', 0.1, { lvl: 0.45, verb: 0.05, vary: 0.05 }, (k) => {
  k.noiseHit('white', 'highpass', 4000, 4000, 1, 0, 0.0005, 0.012, 1);
  k.noiseHit('white', 'bandpass', 1600, 1600, 4, 0.004, 0.0005, 0.03, 1.5);
  k.tone('square', 900, 500, 0.003, 0.0005, 0.015, 0.2);
});

def('weapon_switch', 0.4, { lvl: 0.5, verb: 0.08 }, (k) => {
  k.clack(0, 1500, 0.8);
  k.noiseHit('white', 'bandpass', 1800, 3500, 1.5, 0.05, 0.05, 0.12, 0.3);
  k.clack(0.22, 2600, 1);
});

def('reload', 0.75, { lvl: 0.55, verb: 0.08 }, (k) => {
  k.clack(0, 1200, 1);
  k.thunk(0, 0.3, 160);
  k.noiseHit('white', 'bandpass', 1500, 3000, 2, 0.08, 0.15, 0.12, 0.35);
  k.clack(0.42, 2200, 1.2);
  k.thunk(0.42, 0.25, 200);
});

// ---- Impacts / world -------------------------------------------------------

def('bullet_hit', 0.3, { lvl: 0.5, verb: 0.15, variants: 3, vary: 0.1, prio: 0 }, (k) => {
  k.noiseHit('white', 'bandpass', k.rand(1500, 3000), 900, 1.2, 0, 0.001, 0.05, 1);
  k.tone('sine', k.rand(400, 700), 150, 0, 0.001, 0.04, 0.5);
  k.noiseHit('pink', 'lowpass', 2500, 600, 0.7, 0.01, 0.01, 0.2, 0.3);
  k.crackle(0.01, 0.15, 5, 3000, 0.3, true);
});

def('ricochet', 0.7, { lvl: 0.45, verb: 0.3, variants: 3, vary: 0.1, prio: 0, hifi: true }, (k) => {
  k.noiseHit('white', 'highpass', 3000, 3000, 0.7, 0, 0.001, 0.02, 0.8);
  const f0 = k.rand(2200, 3400), o = k.o('sine', f0, 0.01, 0.65);
  k.sweep(o.frequency, 0.01, f0, f0 * k.rand(0.35, 0.55), 0.6);
  k.lfo('sine', k.rand(25, 45), f0 * 0.03, 0.01, 0.65, o.frequency);
  const g = k.g(0); k.perc(g.gain, 0.01, 0.005, 0.6, 0.55); k.ch(o, g, k.out);
  k.tone('triangle', f0 * 1.5, f0 * 0.9, 0.01, 0.003, 0.25, 0.15);
});

def('flesh_hit', 0.3, { lvl: 0.55, verb: 0.06, variants: 3, vary: 0.1, prio: 0 }, (k) => {
  k.tone('sine', k.rand(110, 150), 55, 0, 0.002, 0.1, 1);
  k.noiseHit('pink', 'lowpass', 1200, 300, 1, 0, 0.002, 0.08, 0.9);
  k.noiseHit('white', 'bandpass', k.rand(600, 900), 2200, 5, 0.005, 0.005, 0.09, 1.6);
  k.noiseHit('brown', 'lowpass', 500, 200, 0.7, 0.02, 0.02, 0.15, 0.5);
});

def('fireball', 0.9, { lvl: 0.65, verb: 0.3, variants: 2 }, (k) => {
  const n = k.nz('pink', 0, 0.9), f = k.f('bandpass', 300, 0.9);
  k.sweep(f.frequency, 0, 300, 1400, 0.25); k.sweep(f.frequency, 0.25, 1400, 500, 0.6);
  const g = k.g(0); k.env(g.gain, [[0, 1e-4], [0.12, 1.2, 'l'], [0.85, 1e-4, 'e']]);
  k.ch(n, f, k.ws('soft'), g, k.out);
  k.noiseHit('brown', 'lowpass', 400, 200, 0.7, 0, 0.05, 0.7, 0.7);
  k.crackle(0.05, 0.7, 18, 2500, 0.25);
});

def('fireball_hit', 0.9, { lvl: 0.75, verb: 0.35, variants: 2 }, (k) => {
  const bus = k.g(1); k.ch(bus, k.ws('drive'), k.out);
  k.tone('sine', 110, 40, 0, 0.003, 0.35, 0.9, bus);
  k.noiseHit('white', 'lowpass', 5000, 300, 0.7, 0, 0.003, 0.6, 0.9, bus);
  k.noiseHit('pink', 'bandpass', 900, 400, 1, 0.02, 0.02, 0.6, 0.6);
  k.crackle(0.03, 0.7, 20, 2000, 0.3, true);
});

def('acid', 0.5, { lvl: 0.55, verb: 0.15, variants: 2 }, (k) => {
  k.noiseHit('white', 'bandpass', 3000, 900, 2, 0, 0.005, 0.15, 1.4, k.out, 0.12);
  k.noiseHit('pink', 'lowpass', 2000, 600, 1, 0.02, 0.01, 0.25, 0.5);
  for (let i = 0; i < 5; i++) k.tone('sine', k.rand(300, 700), k.rand(800, 1400), 0.04 + k.rand(0, 0.3), 0.002, 0.04, 0.3);
});

def('acid_hit', 0.9, { lvl: 0.55, verb: 0.2, variants: 2 }, (k) => {
  k.noiseHit('white', 'bandpass', 1200, 500, 1, 0, 0.003, 0.1, 0.9);
  const n = k.nz('white', 0, 0.9), g = k.g(0);
  k.env(g.gain, [[0, 1e-4], [0.03, 0.5, 'l'], [0.85, 1e-4, 'e']]);
  const am = k.g(0.6); k.lfo('square', 23, 0.4, 0, 0.9, am.gain);
  k.ch(n, k.f('highpass', 2500, 0.7), am, g, k.out);
  for (let i = 0; i < 10; i++) { const s = k.rand(0.02, 0.7); k.tone('sine', k.rand(250, 600), k.rand(700, 1500), s, 0.002, 0.03, 0.25 * (1 - s)); }
});

def('shadow_orb', 1.1, { lvl: 0.65, verb: 0.5 }, (k) => {
  const o = k.o('sawtooth', 65, 0, 1.1), rm = k.ringmod(o, 'sine', 97, 0, 1.1);
  const lp = k.f('lowpass', 900, 3); k.lfo('sine', 3, 400, 0, 1.1, lp.frequency);
  const g = k.g(0); k.env(g.gain, [[0, 1e-3], [0.25, 0.8, 'e'], [0.5, 0.7, 'l'], [1.05, 1e-4, 'e']]);
  k.ch(rm, lp, g, k.out);
  const n = k.nz('pink', 0, 1.1), bp = k.f('bandpass', 300, 3);
  k.sweep(bp.frequency, 0, 300, 1200, 0.4); k.sweep(bp.frequency, 0.4, 1200, 250, 0.65);
  const g2 = k.g(0); k.env(g2.gain, [[0, 1e-4], [0.3, 1.0, 'l'], [1.05, 1e-4, 'e']]);
  k.ch(n, bp, g2, k.out);
  k.tone('sine', 40, 30, 0, 0.2, 0.8, 0.6);
});

/** grinding stone/metal slab slide */
function doorSlide(k, s, dur, peak) {
  const n = k.nz('brown', s, dur + 0.1), grind = k.g(0.6);
  k.lfo('sawtooth', k.rand(9, 14), 0.35, s, dur + 0.1, grind.gain);
  const g = k.g(0); k.env(g.gain, [[s, 1e-4], [s + 0.12, peak, 'l'], [s + dur - 0.15, peak * 0.8, 'l'], [s + dur, 1e-4, 'e']]);
  k.ch(n, k.f('lowpass', 500, 1.5), grind, g, k.out);
  const n2 = k.nz('white', s, dur + 0.1), g2 = k.g(0);
  k.env(g2.gain, [[s, 1e-4], [s + 0.1, peak * 0.9, 'l'], [s + dur, 1e-4, 'e']]);
  k.ch(n2, k.f('bandpass', k.rand(700, 1000), 6), g2, k.out);
  k.tone('sine', 48, 44, s, 0.1, dur, peak * 0.7);
}
def('door_open', 1.4, { lvl: 0.7, verb: 0.25, prio: 2, vary: 0.03 }, (k) => {
  k.thunk(0, 0.8, 110); doorSlide(k, 0.05, 1.0, 0.9); k.thunk(1.05, 0.6, 80);
});
def('door_close', 1.3, { lvl: 0.75, verb: 0.25, prio: 2, vary: 0.03 }, (k) => {
  doorSlide(k, 0, 0.7, 0.8); k.thunk(0.72, 1.2, 70);
  k.noiseHit('brown', 'lowpass', 300, 80, 0.6, 0.72, 0.01, 0.5, 0.9);
});

def('door_locked', 0.5, { lvl: 0.55, verb: 0.1, vary: 0 }, (k) => {
  [0, 0.17].forEach((s) => {
    const o = k.o('square', 110, s, 0.14), o2 = k.o('sawtooth', 116, s, 0.14), lp = k.f('lowpass', 1400, 1), g = k.g(0);
    k.env(g.gain, [[s, 1e-4], [s + 0.005, 0.5, 'l'], [s + 0.12, 0.4, 'l'], [s + 0.135, 1e-4, 'e']]);
    o.connect(lp); o2.connect(lp); k.ch(lp, g, k.out);
  });
  k.thunk(0, 0.6, 120);
});

def('switch', 0.45, { lvl: 0.55, verb: 0.15 }, (k) => {
  k.clack(0, 1400); k.thunk(0.01, 0.4, 140); k.clack(0.09, 2100, 0.8);
  k.tone('sine', 1320, 1320, 0.12, 0.005, 0.1, 0.15);
  k.tone('sine', 1760, 1760, 0.17, 0.005, 0.15, 0.12);
});

def('secret', 2.4, { lvl: 0.6, verb: 0.7, vary: 0, prio: 2, hifi: true }, (k) => {
  [74, 78, 81, 86, 85, 90].forEach((m, i) => k.bell(mtof(m), i * 0.11, 1.6, 0.35));
  const n = k.nz('white', 0, 2.3), bp = k.f('bandpass', 6000, 4), g = k.g(0);
  k.lfo('sine', 0.7, 2500, 0, 2.3, bp.frequency);
  k.env(g.gain, [[0, 1e-4], [0.6, 0.25, 'l'], [2.2, 1e-4, 'e']]);
  k.ch(n, bp, g, k.out);
  [50, 57].forEach((m) => { const o = k.o('triangle', mtof(m), 0, 2.3), g2 = k.g(0); k.env(g2.gain, [[0, 1e-4], [0.4, 0.15, 'l'], [2.2, 1e-4, 'e']]); k.ch(o, g2, k.out); });
});

def('teleport', 1.4, { lvl: 0.65, verb: 0.6, prio: 2 }, (k) => {
  const o = k.o('sine', 150, 0, 1.4); k.sweep(o.frequency, 0, 150, 1800, 1.1);
  const tr = k.g(0.5); k.lfo('square', 18, 0.5, 0, 1.4, tr.gain);
  const g = k.g(0); k.env(g.gain, [[0, 1e-4], [0.2, 0.5, 'l'], [1.0, 0.4, 'l'], [1.35, 1e-4, 'e']]);
  k.ch(o, tr, g, k.out);
  const s1 = k.o('sawtooth', 75, 0, 1.4), s2 = k.o('sawtooth', 75.8, 0, 1.4), bp = k.f('bandpass', 300, 6);
  k.sweep(bp.frequency, 0, 300, 5000, 1.2);
  const g2 = k.g(0); k.env(g2.gain, [[0, 1e-4], [0.3, 0.6, 'l'], [1.3, 1e-4, 'e']]);
  s1.connect(bp); s2.connect(bp); k.ch(bp, g2, k.out);
  k.noiseHit('white', 'highpass', 800, 6000, 0.7, 0, 0.9, 0.4, 0.3, k.out, 1.2);
  k.tone('sine', 90, 30, 0, 0.01, 0.6, 0.6);
});

def('barrel_explode', 2.6, { lvl: 1.0, verb: 0.45, duck: 1, prio: 3 }, (k) => {
  explosionCore(k);
  [523, 1187, 1720, 2650].forEach((f, i) => k.noiseHit('white', 'bandpass', f, f * 0.97, 40, 0, 0.001, 0.9 - i * 0.15, 6 / (i + 1)));
  k.tone('triangle', 380, 300, 0, 0.001, 0.6, 0.25);
});

def('footstep', 0.2, { lvl: 0.28, verb: 0.04, variants: 4, vary: 0.08, prio: 0 }, (k) => {
  k.noiseHit('pink', 'lowpass', k.rand(350, 600), 150, 0.8, 0, 0.004, 0.07, 1);
  k.tone('sine', k.rand(70, 95), 50, 0, 0.003, 0.06, 0.6);
  k.noiseHit('white', 'highpass', k.rand(2500, 4000), 3000, 0.7, 0.01, 0.005, 0.05, 0.12);
});

def('lava_hiss', 1.2, { lvl: 0.45, verb: 0.2, variants: 2, prio: 0 }, (k) => {
  const n = k.nz('white', 0, 1.2), am = k.g(0.6), g = k.g(0);
  k.lfo('sine', k.rand(6, 10), 0.3, 0, 1.2, am.gain);
  k.env(g.gain, [[0, 1e-4], [0.08, 0.6, 'l'], [1.15, 1e-4, 'e']]);
  k.ch(n, k.f('highpass', 3000, 0.7), am, g, k.out);
  k.noiseHit('brown', 'lowpass', 250, 120, 0.7, 0, 0.1, 1.0, 0.7);
  for (let i = 0; i < 6; i++) k.tone('sine', k.rand(120, 220), k.rand(300, 500), k.rand(0.05, 0.9), 0.003, 0.06, 0.3);
});

// ---- Pickups ---------------------------------------------------------------

def('pickup_item', 0.3, { lvl: 0.45, verb: 0.15, vary: 0 }, (k) => {
  k.tone('triangle', 880, 880, 0, 0.003, 0.08, 0.6);
  k.tone('triangle', 1320, 1320, 0.07, 0.003, 0.15, 0.6);
  k.tone('sine', 2640, 2640, 0.07, 0.003, 0.1, 0.15);
});

def('pickup_health', 0.6, { lvl: 0.5, verb: 0.25, vary: 0 }, (k) => {
  [72, 76, 79].forEach((m, i) => {
    k.tone('sine', mtof(m), mtof(m), i * 0.07, 0.005, 0.3, 0.5);
    k.tone('triangle', mtof(m + 12), mtof(m + 12), i * 0.07, 0.005, 0.15, 0.12);
  });
});

def('pickup_armor', 0.7, { lvl: 0.55, verb: 0.25, vary: 0 }, (k) => {
  [440, 1020, 1650, 2300].forEach((f, i) => k.noiseHit('white', 'bandpass', f, f, 30, 0, 0.001, 0.5 - i * 0.08, 5 / (i + 1)));
  k.thunk(0, 0.5, 130);
  const lp = k.f('lowpass', 1500, 1); lp.connect(k.out);
  [55, 62].forEach((m) => k.tone('sawtooth', mtof(m), mtof(m), 0.02, 0.01, 0.4, 0.2, lp));
});

def('pickup_ammo', 0.3, { lvl: 0.5, verb: 0.08, vary: 0.04 }, (k) => {
  k.clack(0, 2000, 1); k.clack(0.07, 2600, 0.8); k.thunk(0, 0.3, 180);
});

def('pickup_key', 0.9, { lvl: 0.5, verb: 0.35, vary: 0, hifi: true }, (k) => {
  for (let i = 0; i < 6; i++) k.bell(k.rand(2800, 4200), i * 0.05 + k.rand(0, 0.02), 0.35, 0.25);
  k.tone('sine', mtof(84), mtof(84), 0, 0.005, 0.6, 0.3);
  k.tone('sine', mtof(91), mtof(91), 0.1, 0.005, 0.6, 0.25);
});

def('pickup_weapon', 0.9, { lvl: 0.65, verb: 0.25, vary: 0 }, (k) => {
  k.clack(0, 1500); k.thunk(0, 0.6, 100);
  k.powerChord(mtof(40), 0.06, 0.7, 0.6);
});

def('pickup_treasure', 1.0, { lvl: 0.5, verb: 0.4, vary: 0, variants: 2, hifi: true }, (k) => {
  const pent = [0, 2, 4, 7, 9];
  for (let i = 0; i < 7; i++) k.bell(mtof(84 + pent[k.ri(0, 4)] + (k.R() < 0.3 ? 12 : 0)), i * 0.045, 0.5, 0.3);
  k.noiseHit('white', 'highpass', 8000, 8000, 0.7, 0, 0.01, 0.5, 0.15);
});

def('pickup_powerup', 1.6, { lvl: 0.65, verb: 0.5, vary: 0, prio: 2 }, (k) => {
  const o = k.o('sawtooth', 110, 0, 1.5), o2 = k.o('sawtooth', 110.6, 0, 1.5);
  k.sweep(o.frequency, 0, 110, 440, 0.6); k.sweep(o2.frequency, 0, 110.6, 442, 0.6);
  const lp = k.f('lowpass', 400, 5); k.sweep(lp.frequency, 0, 400, 4000, 0.6);
  const g = k.g(0); k.env(g.gain, [[0, 1e-4], [0.1, 0.4, 'l'], [0.7, 0.5, 'l'], [1.5, 1e-4, 'e']]);
  o.connect(lp); o2.connect(lp); k.ch(lp, g, k.out);
  [69, 73, 76, 81].forEach((m, i) => k.tone('triangle', mtof(m), mtof(m), 0.55 + i * 0.06, 0.01, 0.8, 0.25));
  for (let i = 0; i < 8; i++) k.bell(mtof(93 + [0, 4, 7, 12][i % 4]), 0.6 + i * 0.06, 0.4, 0.15);
});

def('xp_gain', 0.5, { lvl: 0.35, verb: 0.3, vary: 0.02 }, (k) => {
  const o = k.o('sine', 900, 0, 0.45); k.sweep(o.frequency, 0, 900, 1800, 0.25);
  const g = k.g(0); k.perc(g.gain, 0, 0.01, 0.5, 0.4); k.ch(o, g, k.out);
  k.bell(2700, 0.12, 0.3, 0.15);
});

def('levelup', 2.0, { lvl: 0.7, verb: 0.45, vary: 0, prio: 3 }, (k) => {
  [[60, 0, 0.12], [64, 0.12, 0.12], [67, 0.24, 0.12], [72, 0.36, 1.3]].forEach(([m, s, d]) => {
    k.brass(mtof(m), s, d, 0.5); k.brass(mtof(m - 12), s, d, 0.25);
  });
  [76, 79].forEach((m) => k.brass(mtof(m), 0.36, 1.3, 0.3));
  k.tone('sine', 65, 45, 0.36, 0.005, 0.5, 0.6);
  k.noiseHit('white', 'highpass', 5000, 5000, 0.7, 0.36, 0.005, 0.8, 0.15);
  for (let i = 0; i < 6; i++) k.bell(mtof(96 + [0, 4, 7][i % 3]), 0.4 + i * 0.07, 0.4, 0.1);
});

// ---- Player ----------------------------------------------------------------

def('player_land', 0.3, { lvl: 0.45, verb: 0.05, variants: 2, vary: 0.06, prio: 0 }, (k) => {
  k.thunk(0, 0.8, 75);
  k.noiseHit('pink', 'lowpass', 700, 200, 0.8, 0, 0.003, 0.1, 0.8);
});

function breath(k, s, d, peak, f) {
  const n = k.nz('pink', s, d + 0.05), bp = k.f('bandpass', f, 1.5), bp2 = k.f('bandpass', f * 2.4, 3), g = k.g(0);
  k.env(g.gain, [[s, 1e-4], [s + d * 0.3, peak, 'l'], [s + d, 1e-4, 'e']]);
  n.connect(bp); n.connect(bp2); bp.connect(g); bp2.connect(g); g.connect(k.out);
}
def('player_breath', 1.3, { lvl: 0.4, verb: 0.05, vary: 0.03, variants: 2 }, (k) => {
  breath(k, 0, 0.45, 0.7, k.rand(1000, 1200));
  breath(k, 0.55, 0.6, 1, k.rand(750, 900));
});

// player_hurt / player_death are defined after the voice synthesizer (section 5)

// ---- UI --------------------------------------------------------------------

def('menu_move', 0.1, { lvl: 0.28, verb: 0.05, vary: 0 }, (k) => {
  const lp = k.f('lowpass', 2500, 1); lp.connect(k.out);
  k.tone('square', 660, 640, 0, 0.002, 0.05, 0.5, lp);
  k.noiseHit('white', 'highpass', 5000, 5000, 1, 0, 0.001, 0.01, 0.3);
});
def('menu_select', 0.45, { lvl: 0.4, verb: 0.2, vary: 0 }, (k) => {
  const lp = k.f('lowpass', 3000, 1); lp.connect(k.out);
  k.tone('square', 660, 660, 0, 0.002, 0.08, 0.4, lp);
  k.tone('square', 990, 990, 0.08, 0.002, 0.25, 0.4, lp);
  k.clack(0, 2400, 0.5);
  k.tone('sine', 110, 60, 0, 0.003, 0.15, 0.5);
});
def('menu_back', 0.3, { lvl: 0.35, verb: 0.15, vary: 0 }, (k) => {
  const lp = k.f('lowpass', 2200, 1); lp.connect(k.out);
  k.tone('square', 660, 660, 0, 0.002, 0.07, 0.4, lp);
  k.tone('square', 440, 430, 0.07, 0.002, 0.18, 0.4, lp);
});
def('level_start', 2.8, { lvl: 0.8, verb: 0.6, vary: 0, prio: 3 }, (k) => {
  k.tone('sine', 65, 35, 0, 0.01, 2.0, 0.9);
  k.gong(98, 0, 2.6, 0.5);
  k.noiseHit('brown', 'lowpass', 300, 80, 0.5, 0, 0.02, 1.5, 0.7);
  const o = k.o('sawtooth', 55, 0, 2.6), o2 = k.o('sawtooth', 82.5, 0, 2.6), lp = k.f('lowpass', 200, 3), g = k.g(0);
  k.sweep(lp.frequency, 0, 200, 1500, 2.0);
  k.env(g.gain, [[0, 1e-4], [1.6, 0.35, 'l'], [2.6, 1e-4, 'e']]);
  o.connect(lp); o2.connect(lp); k.ch(lp, g, k.out);
});
def('level_complete', 1.7, { lvl: 0.7, verb: 0.45, vary: 0, prio: 3 }, (k) => {
  [[67, 0], [72, 0.1], [76, 0.2], [79, 0.3]].forEach(([m, s]) => k.brass(mtof(m), s, s === 0.3 ? 1.0 : 0.1, 0.4));
  [60, 64].forEach((m) => k.brass(mtof(m), 0.3, 1.0, 0.25));
  k.tone('sine', 65, 45, 0.3, 0.005, 0.5, 0.5);
  for (let i = 0; i < 5; i++) k.bell(mtof(91 + [0, 5, 9][i % 3]), 0.35 + i * 0.06, 0.5, 0.1);
});
def('countdown', 0.2, { lvl: 0.4, verb: 0.1, vary: 0 }, (k) => {
  k.tone('sine', 880, 880, 0, 0.002, 0.14, 0.7);
  k.tone('square', 440, 440, 0, 0.002, 0.05, 0.15);
  k.noiseHit('white', 'highpass', 4000, 4000, 1, 0, 0.001, 0.01, 0.3);
});

// ─── 5. Monster voices ─────────────────────────────────────────────────────
// A source-filter "vocalizer": oscillators (pitch-contoured, vibrato, AM
// growl, ring-mod) + breath/whisper noise → parallel formant band-pass bank
// (vowel, optionally morphing) → distortion → amplitude envelope. Each voice
// adds signature extras (chitter clicks, bone rattle, metal clank, gurgle
// bubbles, stone grinding, electric buzz, echo...).

const VOWELS = {
  aa: [800, 1150, 2900], ee: [300, 2300, 3000], ih: [400, 1900, 2550], oo: [350, 600, 2400],
  oh: [450, 800, 2830], uh: [600, 1050, 2600], ah: [700, 1220, 2600],
};

/** Voice profiles. f0: base pitch; osc: source wave; vowel/endVowel: formants;
 *  fshift: formant scaling (creature size); noise: breath/whisper amount;
 *  drive: shaper curve; vib: [rate Hz, depth cents]; growl: AM roughness Hz;
 *  ring: ring-mod Hz; dscale: duration scale; plus flags for extras. */
const VOICES = {
  grunt:    { f0: 95, osc: 'sawtooth', vowel: 'uh', endVowel: 'oh', fshift: 1.0, noise: 0.25, drive: 'drive', vib: [5, 25], growl: 30, dscale: 1.0, verb: 0.2 },
  imp:      { f0: 330, osc: 'square', vowel: 'ee', endVowel: 'ih', fshift: 1.35, noise: 0.35, drive: 'fuzz', vib: [9, 60], screech: 1, dscale: 0.8, verb: 0.2 },
  hound:    { f0: 140, osc: 'sawtooth', vowel: 'aa', endVowel: 'uh', fshift: 0.95, noise: 0.6, drive: 'fuzz', growl: 38, bark: 1, dscale: 0.85, verb: 0.15 },
  wraith:   { f0: 240, osc: 'sine', vowel: 'oo', endVowel: 'ee', fshift: 1.1, noise: 1.0, drive: 'soft', vib: [4.5, 140], whisper: 1, float: 1, echo: 0.3, dscale: 1.3, verb: 0.5 },
  spider:   { f0: 700, osc: 'square', vowel: 'ih', endVowel: 'ee', fshift: 1.8, noise: 0.5, drive: 'fuzz', chitter: 32, dscale: 0.75, verb: 0.15, tonal: 0.25 },
  knight:   { f0: 70, osc: 'sawtooth', vowel: 'oh', endVowel: 'uh', fshift: 0.85, noise: 0.2, drive: 'drive', vib: [4, 20], growl: 24, metal: 1, sub: 0.4, dscale: 1.15, verb: 0.3 },
  cultist:  { f0: 128, osc: 'sawtooth', vowel: 'ah', endVowel: 'oh', fshift: 1.0, noise: 0.2, drive: 'soft', vib: [5.5, 18], chant: 1, dscale: 1.2, verb: 0.45 },
  brute:    { f0: 52, osc: 'sawtooth', vowel: 'aa', endVowel: 'oh', fshift: 0.75, noise: 0.45, drive: 'fuzz', growl: 27, sub: 0.7, dscale: 1.35, verb: 0.3 },
  eye:      { f0: 180, osc: 'square', vowel: 'ee', endVowel: 'oo', fshift: 1.2, noise: 0.15, drive: 'crush', ring: 270, warble: [7, 0.18], buzz: 1, float: 1, dscale: 1.0, verb: 0.3 },
  skeleton: { f0: 165, osc: 'square', vowel: 'aa', endVowel: 'ah', fshift: 1.15, noise: 0.6, drive: 'drive', rattle: 1, dscale: 0.9, verb: 0.2, tonal: 0.5 },
  mutant:   { f0: 82, osc: 'sawtooth', vowel: 'oo', endVowel: 'uh', fshift: 0.9, noise: 0.35, drive: 'fuzz', vib: [7, 40], growl: 17, gurgle: 1, dscale: 1.15, verb: 0.2 },
  gargoyle: { f0: 420, osc: 'sawtooth', vowel: 'ee', endVowel: 'aa', fshift: 1.25, noise: 0.4, drive: 'fold', stone: 1, screech: 1, dscale: 1.0, verb: 0.35 },
  reaper:   { f0: 58, osc: 'sawtooth', vowel: 'oh', endVowel: 'oo', fshift: 0.8, noise: 0.5, drive: 'drive', ring: 41, sub: 0.5, whisper: 0.5, echo: 0.45, float: 1, dscale: 1.3, verb: 0.55 },
  boss_golem: { f0: 40, osc: 'sawtooth', vowel: 'oh', endVowel: 'uh', fshift: 0.65, noise: 0.4, drive: 'fuzz', growl: 21, stone: 1, sub: 0.9, big: 1, dscale: 1.4, verb: 0.5 },
  boss_queen: { f0: 470, osc: 'sawtooth', vowel: 'ee', endVowel: 'ih', fshift: 1.35, noise: 0.5, drive: 'fuzz', vib: [8, 70], screech: 1, chitter: 26, sub: 0.3, big: 1, dscale: 1.2, verb: 0.45 },
  boss_lich:  { f0: 105, osc: 'sawtooth', vowel: 'oo', endVowel: 'aa', fshift: 1.0, noise: 0.8, drive: 'soft', vib: [5, 35], chant: 1, whisper: 1, ring: 77, echo: 0.5, float: 1, big: 1, dscale: 1.4, verb: 0.65 },
  boss_doom:  { f0: 34, osc: 'sawtooth', vowel: 'aa', endVowel: 'oh', fshift: 0.6, noise: 0.5, drive: 'fuzz', growl: 22, ring: 29, sub: 1.0, metal: 1, chant: 1, echo: 0.4, big: 1, dscale: 1.6, verb: 0.6 },
  // the player character (hurt / death)
  player:   { f0: 118, osc: 'sawtooth', vowel: 'uh', endVowel: 'ah', fshift: 1.0, noise: 0.35, drive: 'soft', vib: [5, 15], dscale: 1.0, verb: 0.1 },
};
const VOICE_NAMES = Object.keys(VOICES).filter((v) => v !== 'player');

/** Events: pitch contour [[pos 0..1, multiplier]], amp contour, flags. */
const EVENTS = {
  monster_sight:  { dur: 0.9, pitch: [[0, 0.9], [0.25, 1.25], [1, 0.8]], amp: [[0, 0], [0.08, 1], [0.6, 0.8], [1, 0]], lvl: 0.85 },
  monster_idle:   { dur: 0.7, pitch: [[0, 0.85], [0.5, 0.95], [1, 0.8]], amp: [[0, 0], [0.25, 0.7], [0.7, 0.55], [1, 0]], lvl: 0.5, quiet: 1 },
  monster_attack: { dur: 0.45, pitch: [[0, 1.1], [0.2, 1.3], [1, 0.9]], amp: [[0, 0], [0.04, 1], [0.5, 0.7], [1, 0]], swipe: 1, lvl: 0.8 },
  monster_pain:   { dur: 0.35, pitch: [[0, 1.5], [0.3, 1.6], [1, 1.0]], amp: [[0, 0], [0.03, 1], [0.5, 0.6], [1, 0]], lvl: 0.8 },
  monster_death:  { dur: 1.3, pitch: [[0, 1.3], [0.2, 1.1], [1, 0.45]], amp: [[0, 0], [0.04, 1], [0.5, 0.6], [1, 0]], thud: 1, lvl: 0.9 },
  boss_roar:      { dur: 2.0, pitch: [[0, 0.7], [0.3, 1.1], [0.75, 1.0], [1, 0.6]], amp: [[0, 0], [0.15, 1], [0.8, 0.9], [1, 0]], big: 1, lvl: 1.0 },
  boss_death:     { dur: 3.0, pitch: [[0, 1.2], [0.15, 1.4], [1, 0.3]], amp: [[0, 0], [0.05, 1], [0.6, 0.7], [1, 0]], big: 1, thud: 1, explode: 1, lvl: 1.0 },
};

function contour(k, param, pts, D, base, s = 0) {
  param.setValueAtTime(Math.max(1e-3, base * pts[0][1]), k.t + s);
  for (let i = 1; i < pts.length; i++) param.exponentialRampToValueAtTime(Math.max(1e-3, base * pts[i][1]), k.t + s + D * pts[i][0]);
}

function vocalize(k, v, ev, D, evName) {
  const big = !!(ev.big || v.big);
  const f0 = v.f0 * k.rand(0.92, 1.08);
  const src = k.g(1);       // mixed excitation before formants
  const amp = k.g(0);       // final amplitude envelope
  const post = k.g(1);      // after envelope (to out / echo)
  post.connect(k.out);

  // amplitude envelope (hounds bark in pulses)
  const barkPulses = v.bark && (evName === 'monster_sight' || evName === 'monster_attack' || evName === 'monster_idle');
  if (barkPulses) {
    const n = evName === 'monster_sight' ? 3 : evName === 'monster_idle' ? 2 : 1;
    const pts = [[0, 1e-4]];
    for (let i = 0; i < n; i++) {
      const s = i * (D / n);
      pts.push([s + 0.001, 1e-4, 's'], [s + 0.015, 1 - i * 0.15, 'l'], [s + Math.min(0.22, D / n * 0.85), 1e-4, 'e']);
    }
    k.env(amp.gain, pts);
  } else {
    k.env(amp.gain, ev.amp.map(([p, a], i) => [p * D, Math.max(a, 1e-4), i === 0 ? 's' : 'l']));
  }

  // pitch automation helper for any oscillator
  const pitched = (type, mult, lvl, dest = src) => {
    const o = k.o(type, f0 * mult, 0, D + 0.1);
    contour(k, o.frequency, ev.pitch, D, f0 * mult);
    if (v.vib) k.lfo('sine', v.vib[0] * k.rand(0.9, 1.1), v.vib[1], 0, D + 0.1, o.detune);
    if (v.warble) k.lfo('sine', v.warble[0], f0 * mult * v.warble[1], 0, D + 0.1, o.frequency);
    const g = k.g(lvl); k.ch(o, g, dest);
    return o;
  };

  const tonal = v.tonal != null ? v.tonal : 1;
  pitched(v.osc, 1, 0.7 * tonal);
  pitched(v.osc, 1.006, 0.45 * tonal);
  if (v.chant) { pitched('sawtooth', 1.5, 0.35); pitched('sawtooth', 0.5, 0.4); pitched('sawtooth', 2.003, 0.2); }
  if (big) pitched('sawtooth', 0.5, 0.5);

  // breath / whisper noise
  if (v.noise > 0) {
    const n = k.nz(v.whisper ? 'white' : 'pink', 0, D + 0.1), ng = k.g(v.noise * (v.whisper ? 1.6 : 1));
    if (v.whisper) { const tr = k.g(0.7); k.lfo('sine', 6, 0.3, 0, D + 0.1, tr.gain); k.ch(n, tr, ng, src); }
    else k.ch(n, ng, src);
  }

  // growl (AM roughness) and ring modulation
  let exc = src;
  if (v.growl) {
    const am = k.g(0.6); k.lfo('square', v.growl * k.rand(0.9, 1.1), 0.4, 0, D + 0.1, am.gain);
    exc.connect(am); exc = am;
  }
  if (v.ring) {
    const mix = k.g(1), dry = k.g(0.45); exc.connect(dry); dry.connect(mix);
    const rm = k.ringmod(exc, 'sine', v.ring, 0, D + 0.1), rg = k.g(0.8); k.ch(rm, rg, mix);
    exc = mix;
  }

  // formant bank (vowel morph over the duration)
  const A = VOWELS[v.vowel], B = VOWELS[ev.thud ? 'oo' : (v.endVowel || v.vowel)];
  const bank = k.g(1);
  const fg = [1.0, 0.6, 0.35];
  for (let i = 0; i < 3; i++) {
    const fa = A[i] * v.fshift, fb = B[i] * v.fshift;
    const bp = k.f('bandpass', fa, clamp(fa / 110, 2, 18));
    bp.frequency.setValueAtTime(fa, k.t); bp.frequency.linearRampToValueAtTime(fb, k.t + D);
    const g = k.g(fg[i] * 2.2); k.ch(exc, bp, g, bank);
  }
  const body = k.f('lowpass', A[0] * v.fshift * 1.3, 0.7), bg = k.g(0.35); k.ch(exc, body, bg, bank);

  // distortion → amp envelope
  const pre = k.g(big ? 2.5 : 1.6);
  k.ch(bank, pre, k.ws(v.drive || 'soft', '2x'), amp, post);

  // sub layer for huge creatures (bypasses formants)
  if (v.sub || big) {
    const so = k.o('sine', f0 * 0.5, 0, D + 0.1); contour(k, so.frequency, ev.pitch, D, f0 * 0.5);
    const sg = k.g((v.sub || 0.6) * 0.8); k.ch(so, sg, amp);
  }

  // ---- signature extras ----
  if (v.screech) {
    const n = k.nz('white', 0, D + 0.1), hp = k.f('bandpass', 3500 * v.fshift, 2), g = k.g(0);
    k.env(g.gain, ev.amp.map(([p, a], i) => [p * D, Math.max(a * 0.5, 1e-4), i === 0 ? 's' : 'l']));
    k.ch(n, hp, g, post);
    const so = k.o('square', f0 * 3, 0, D + 0.1); contour(k, so.frequency, ev.pitch, D, f0 * 3);
    const sg = k.g(0.25); k.ch(so, k.ws('fold'), k.f('highpass', 1500), sg, amp);
  }
  if (v.chitter) {
    const rate = v.chitter * k.rand(0.85, 1.15), n = Math.floor(D * rate);
    for (let i = 0; i < n; i++) {
      const s = i / rate + k.rand(0, 0.25) / rate, p = s / D;
      const a = envAt(ev.amp, p) * k.rand(0.4, 1);
      if (a < 0.05) continue;
      const f = k.rand(2800, 5200);
      k.noiseHit('white', 'bandpass', f, f * 0.8, 5, s, 0.0008, 0.006, a * 3.2, post);
    }
  }
  if (v.rattle) {
    let s = 0;
    while (s < D) {
      const a = envAt(ev.amp, s / D);
      if (a > 0.05) {
        const f = k.rand(1100, 2600);
        k.noiseHit('white', 'bandpass', f, f, 7, s, 0.0005, 0.012, a * 4, post);
        k.tone('triangle', f * 0.5, f * 0.45, s, 0.0005, 0.015, a * 0.25, post);
      }
      s += k.rand(0.025, 0.07);
    }
  }
  if (v.metal && (evName !== 'monster_idle')) {
    [420, 1130, 1870, 2950].forEach((f, i) => k.noiseHit('white', 'bandpass', f * k.rand(0.95, 1.05), f, 35, 0, 0.001, 0.5 - i * 0.08, 3 / (i + 1), post));
  }
  if (v.gurgle) {
    for (let i = 0; i < Math.floor(D * 22); i++) {
      const s = k.rand(0, D), a = envAt(ev.amp, s / D);
      k.tone('sine', k.rand(120, 300), k.rand(350, 700), s, 0.003, 0.04, a * 0.35, post);
    }
    const n = k.nz('brown', 0, D + 0.1), am = k.g(0.5), g = k.g(0.5);
    k.lfo('sine', k.rand(11, 17), 0.5, 0, D + 0.1, am.gain);
    k.ch(n, k.f('lowpass', 700, 2), am, g, amp);
  }
  if (v.stone) {
    const n = k.nz('brown', 0, D + 0.1), am = k.g(0.5);
    k.lfo('sawtooth', k.rand(9, 13), 0.5, 0, D + 0.1, am.gain);
    const g = k.g(0.9); k.ch(n, k.f('lowpass', 900, 2), am, g, amp);
    k.noiseHit('white', 'bandpass', 1800, 900, 3, 0, 0.05, D, 0.6, post);
  }
  if (v.buzz) {
    const o = k.o('sawtooth', 60, 0, D + 0.1), g = k.g(0.35);
    k.lfo('square', 7, 10, 0, D + 0.1, o.frequency);
    k.ch(o, k.f('bandpass', 1200, 1.5), k.ws('crush', 'none'), g, amp);
    k.crackle(0, D, Math.floor(D * 18), 4000, 0.25, false, post);
  }

  // event extras
  if (ev.swipe && !v.float) {
    // claw/blade whoosh (or a bite snap for the hound)
    const n = k.nz('white', 0.02, 0.35), bp = k.f('bandpass', 500, 1.2), g = k.g(0);
    k.sweep(bp.frequency, 0.02, 500, 3200, 0.12); k.sweep(bp.frequency, 0.14, 3200, 800, 0.2);
    k.env(g.gain, [[0.02, 1e-4], [0.1, 0.7, 'l'], [0.34, 1e-4, 'e']]);
    k.ch(n, bp, g, post);
    if (v.bark) { k.clack(0.05, 1600, 0.6, post); k.clack(0.12, 1300, 0.5, post); }
  } else if (ev.swipe && v.float) {
    k.noiseHit('pink', 'bandpass', 300, 1500, 2, 0, 0.12, 0.25, 0.6, post);
  }
  if (ev.thud) {
    const s = D * 0.7;
    if (v.float) {
      k.noiseHit('pink', 'bandpass', 2000, 200, 1.5, s * 0.6, 0.1, 0.8, 0.6, post); // dissipating
    } else if (v.rattle) {
      for (let i = 0; i < 16; i++) k.clack(s + k.rand(0, 0.5) * (i / 16 + 0.2), k.rand(900, 2200), k.rand(0.3, 0.8), post);
    } else {
      k.thunk(s, big ? 1.4 : 0.9, big ? 55 : 80, post);
      k.noiseHit('brown', 'lowpass', 400, 90, 0.7, s, 0.01, big ? 1.2 : 0.4, big ? 1 : 0.6, post);
      if (v.metal) [600, 1450, 2350].forEach((f, i) => k.noiseHit('white', 'bandpass', f, f, 30, s, 0.001, 0.6 - i * 0.1, 3 / (i + 1), post));
    }
  }
  if (ev.explode) {
    [0.25 * D, 0.55 * D, 0.8 * D].forEach((s, i) => {
      k.tone('sine', 80, 25, s, 0.005, 1.2, 0.9 - i * 0.2, post, 0.9);
      k.noiseHit('white', 'lowpass', 6000, 150, 0.7, s, 0.003, 1.2, 0.8 - i * 0.2, post);
    });
    k.noiseHit('brown', 'lowpass', 300, 60, 0.6, 0, 0.3, D + 0.8, 1.0, post);
    k.crackle(0.2 * D, D, 60, 1500, 0.2, false, post);
  }
  if (big) {
    k.noiseHit('brown', 'lowpass', 200, 60, 0.5, 0, 0.15, D, 0.8, post);
  }

  // echo (ghostly / huge voices)
  if (v.echo) {
    const d = k.c.createDelay(1.0); d.delayTime.value = big ? 0.31 : 0.23;
    const fb = k.g(v.echo), lp = k.f('lowpass', 2200, 0.7), wet = k.g(0.55);
    k.ch(post, d, lp, fb, d); k.ch(lp, wet, k.out);
  }
}

/** linear interpolation of an [[pos, value]] contour */
function envAt(pts, p) {
  if (p <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (p <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * ((p - x0) / (x1 - x0 || 1)); }
  }
  return pts[pts.length - 1][1];
}

/** Builds (and memoizes) an SFX definition for a monster event + voice. */
const MONSTER_DEFS = Object.create(null);
function monsterDef(evName, voice) {
  const key = evName + '|' + voice;
  if (MONSTER_DEFS[key]) return MONSTER_DEFS[key];
  const v = VOICES[voice], ev = EVENTS[evName];
  const D = ev.dur * v.dscale * (ev.big ? 1 : 1);
  const tail = 0.35 + (v.echo ? 1.3 : 0) + (ev.explode ? 1.0 : 0) + (ev.thud ? 0.4 : 0);
  const d = {
    name: key, dur: D + tail, lvl: ev.lvl * (v.big || ev.big ? 1 : 0.92), verb: v.verb + (ev.big ? 0.2 : 0),
    vary: 0.05, variants: 2, duck: ev.big ? 1 : 0, prio: ev.big ? 3 : ev.quiet ? 0 : 1, hifi: false,
    fn: (k) => vocalize(k, v, ev, D, evName),
  };
  MONSTER_DEFS[key] = d;
  return d;
}

// player vocal sounds reuse the vocalizer with the 'player' profile
def('player_hurt', 0.5, { lvl: 0.6, verb: 0.05, variants: 3, vary: 0.06, prio: 2 }, (k) => {
  vocalize(k, VOICES.player, { dur: 0.3, pitch: [[0, 1.4], [0.25, 1.5], [1, 1.0]], amp: [[0, 0], [0.03, 1], [0.5, 0.6], [1, 0]] }, 0.3, 'player_hurt');
  k.tone('sine', 120, 60, 0, 0.002, 0.1, 0.6);
});
def('player_death', 2.0, { lvl: 0.8, verb: 0.2, vary: 0, prio: 3 }, (k) => {
  vocalize(k, VOICES.player, { dur: 1.3, pitch: [[0, 1.5], [0.15, 1.7], [0.5, 1.2], [1, 0.6]], amp: [[0, 0], [0.04, 1], [0.6, 0.7], [1, 0]], thud: 1 }, 1.3, 'player_death');
});

// ─── 6. Music ──────────────────────────────────────────────────────────────

// 6a. Instrument samples, rendered once at unlock (mono, realtime sample rate).
// `root` is the MIDI note the sample was rendered at; playback transposes via
// playbackRate.
const INSTRUMENTS = {
  kick:   { dur: 0.5, root: 0, lvl: 0.95, fn: (k) => {
    const b = k.g(1); k.ch(b, k.ws('soft'), k.out);
    k.tone('sine', 165, 42, 0, 0.001, 0.42, 1.2, b, 0.12);
    k.noiseHit('white', 'highpass', 3000, 3000, 0.7, 0, 0.0005, 0.008, 0.6, b);
  } },
  kick2:  { dur: 0.25, root: 0, lvl: 0.85, fn: (k) => {
    const b = k.g(1); k.ch(b, k.ws('soft'), k.out);
    k.tone('sine', 180, 55, 0, 0.001, 0.17, 1.1, b, 0.06);
    k.noiseHit('white', 'bandpass', 3500, 3500, 1, 0, 0.0005, 0.012, 1.4, b);
  } },
  snare:  { dur: 0.4, root: 0, lvl: 0.85, fn: (k) => {
    const b = k.g(1); k.ch(b, k.ws('soft'), k.out);
    k.tone('triangle', 210, 165, 0, 0.001, 0.1, 0.8, b);
    k.tone('sine', 330, 280, 0, 0.001, 0.06, 0.3, b);
    k.noiseHit('white', 'highpass', 1400, 1200, 0.7, 0, 0.001, 0.2, 0.9, b);
    k.noiseHit('white', 'bandpass', 3800, 3800, 1, 0, 0.001, 0.1, 0.6, b);
  } },
  hat:    { dur: 0.08, root: 0, lvl: 0.5, fn: (k) => {
    k.noiseHit('white', 'highpass', 7500, 7500, 0.8, 0, 0.0005, 0.04, 1);
    k.noiseHit('white', 'bandpass', 10500, 10500, 3, 0, 0.0005, 0.03, 0.8);
  } },
  ohat:   { dur: 0.45, root: 0, lvl: 0.45, fn: (k) => {
    k.noiseHit('white', 'highpass', 7000, 6000, 0.8, 0, 0.001, 0.35, 1);
    [6200, 8400, 9900].forEach((f) => k.noiseHit('white', 'bandpass', f, f, 12, 0, 0.001, 0.3, 1.5));
  } },
  crash:  { dur: 2.2, root: 0, lvl: 0.55, fn: (k) => {
    k.noiseHit('white', 'highpass', 4000, 2500, 0.7, 0, 0.002, 2.0, 1);
    [3100, 4700, 6900, 8200].forEach((f) => k.noiseHit('white', 'bandpass', f, f * 0.97, 20, 0, 0.002, 1.6, 2));
    k.noiseHit('pink', 'bandpass', 1200, 900, 1, 0, 0.002, 0.4, 0.4);
  } },
  tom:    { dur: 0.6, root: 50, lvl: 0.85, fn: (k) => {
    k.tone('sine', 150, 100, 0, 0.001, 0.5, 1, k.out, 0.25);
    k.tone('triangle', 225, 160, 0, 0.001, 0.12, 0.25);
    k.noiseHit('pink', 'lowpass', 1500, 400, 0.8, 0, 0.001, 0.06, 0.6);
  } },
  tribal: { dur: 0.9, root: 43, lvl: 0.9, fn: (k) => {
    k.tone('sine', 95, 55, 0, 0.002, 0.8, 1, k.out, 0.3);
    k.noiseHit('pink', 'lowpass', 600, 200, 0.8, 0, 0.002, 0.15, 0.8);
    k.noiseHit('white', 'bandpass', 1200, 1200, 2, 0, 0.0005, 0.02, 0.6);
  } },
  shaker: { dur: 0.12, root: 0, lvl: 0.35, fn: (k) => {
    k.noiseHit('white', 'bandpass', 6000, 7000, 1.5, 0, 0.015, 0.07, 1);
  } },
  timp:   { dur: 1.8, root: 43, lvl: 0.85, fn: (k) => {
    const f = mtof(43);
    k.tone('sine', f * 1.03, f, 0, 0.003, 1.6, 1, k.out, 0.1);
    k.tone('sine', f * 1.5, f * 1.5, 0, 0.003, 0.8, 0.35);
    k.tone('sine', f * 1.99, f * 1.99, 0, 0.003, 0.5, 0.25);
    k.noiseHit('pink', 'lowpass', 500, 200, 0.7, 0, 0.002, 0.12, 0.7);
  } },
  pluck:  { dur: 1.5, root: 48, lvl: 0.8, fn: (k) => {
    const f = mtof(48), lp = k.f('lowpass', 2600, 2), g = k.g(0);
    k.sweep(lp.frequency, 0, 2600, 260, 0.4);
    k.ch(k.o('sawtooth', f, 0, 1.5), lp); k.ch(k.o('sawtooth', f * 1.005, 0, 1.5), lp); k.ch(k.o('triangle', f * 0.5, 0, 1.5), lp);
    k.perc(g.gain, 0, 0.002, 1, 1.3);
    k.ch(lp, k.ws('soft'), g, k.out);
    k.noiseHit('white', 'bandpass', 2500, 1200, 1, 0, 0.0005, 0.02, 0.3);
  } },
  mbox:   { dur: 1.6, root: 72, lvl: 0.7, fn: (k) => {
    const f = mtof(72);
    [[1, 1, 1.4], [3.0, 0.25, 0.5], [5.95, 0.1, 0.25], [9.2, 0.05, 0.12]].forEach(([m, a, d]) => k.tone('sine', f * m, f * m, 0, 0.001, d, a));
  } },
  bell:   { dur: 3.2, root: 60, lvl: 0.7, fn: (k) => {
    const f = mtof(60);
    [[0.5, 0.7, 3], [1, 1, 2.4], [1.19, 0.5, 1.8], [1.5, 0.35, 1.4], [2, 0.4, 1.2], [2.5, 0.2, 0.8], [3.01, 0.15, 0.6]].forEach(([m, a, d]) => k.tone('sine', f * m, f * m, 0, 0.002, d, a));
    k.noiseHit('white', 'bandpass', 3000, 3000, 2, 0, 0.0005, 0.02, 0.4);
  } },
  anvil:  { dur: 1.2, root: 72, lvl: 0.6, fn: (k) => {
    [900, 1350, 2250, 3150, 4170].forEach((f, i) => k.noiseHit('white', 'bandpass', f, f, 50, 0, 0.0005, 1.0 - i * 0.15, 8 / (i + 1)));
    k.noiseHit('white', 'highpass', 3000, 3000, 0.7, 0, 0.0005, 0.01, 0.6);
  } },
  chug:   { dur: 0.35, root: 40, lvl: 0.85, fn: (k) => k.powerChord(mtof(40), 0, 0.22, 1, k.out, true) },
  gtr:    { dur: 2.6, root: 40, lvl: 0.8, fn: (k) => k.powerChord(mtof(40), 0, 2.5, 1, k.out, false) },
};

// 6b. Music theory helpers
const SCALES = {
  aeolian: [0, 2, 3, 5, 7, 8, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11], locrian: [0, 1, 3, 5, 6, 8, 10], phrygdom: [0, 1, 4, 5, 7, 8, 10],
  ionian: [0, 2, 4, 5, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10],
};
const sn = (scale, deg) => scale[mod(deg, 7)] + 12 * Math.floor(deg / 7);
const triad = (scale, d) => ({ deg: d, root: sn(scale, d), tones: [sn(scale, d), sn(scale, d + 2), sn(scale, d + 4)] });
const powerCh = (r, minor = false) => ({ deg: 0, root: r, tones: minor ? [r, r + 3, r + 7] : [r, r + 7, r + 12] });
const sameChord = (a, b) => a === b || (a.root === b.root && a.tones[1] === b.tones[1]);
const wrapNote = (m, lo, hi) => { while (m >= hi) m -= 12; while (m < lo) m += 12; return m; };
const chordTone = (ch, i) => ch.tones[mod(i, 3)] + 12 * Math.floor(i / 3);

const MINOR_PROGS = [[0, 5, 6, 0], [0, 3, 4, 0], [0, 5, 3, 4], [0, 6, 5, 6], [0, 2, 5, 4], [0, 3, 5, 4], [0, 0, 5, 6], [0, 4, 5, 3], [0, 1, 0, 6], [0, 1, 5, 4], [0, 5, 0, 4], [0, 3, 0, 1]];
const CHROMATIC_PROGS = [[0, 1, 0, 6], [0, 1, 3, 1], [0, -1, -2, 1], [0, 6, 5, 1], [0, 3, 1, 0], [0, 0, 1, -1], [0, 5, 6, 1]];

/** 6c. Live synth voices + sample playback for one music track. */
class Track {
  constructor(eng, song, name) {
    const ctx = eng.ctx;
    this.eng = eng; this.ctx = ctx; this.song = song; this.name = name;
    this.out = ctx.createGain(); this.out.gain.value = 0; this.out.connect(eng.musicBus);
    this.verbSend = ctx.createGain(); this.verbSend.gain.value = song.verb; this.verbSend.connect(eng.musicVerbIn);
    this.layers = {};
    for (const l of ['base', 'combat', 'calm']) {
      const dry = ctx.createGain(), wet = ctx.createGain();
      dry.connect(this.out); wet.connect(this.out); wet.connect(this.verbSend);
      this.layers[l] = { dry, wet, pans: {}, shared: {} };
    }
    this.cur = this.layers.base;
    this.longNodes = new Set();
    // shared modulators (run for the life of the track)
    const t0 = ctx.currentTime;
    this.vib = ctx.createOscillator(); this.vib.frequency.value = 5.2;
    this.vibAmt = ctx.createGain(); this.vibAmt.gain.value = 9; this.vib.connect(this.vibAmt);
    this.slow = ctx.createOscillator(); this.slow.frequency.value = 0.07;
    this.slowAmt = ctx.createGain(); this.slowAmt.gain.value = 220; this.slow.connect(this.slowAmt);
    this.vib.start(t0); this.slow.start(t0);
    this.organWave = this.makeWave([0, 1, 0.7, 0.45, 0.35, 0, 0.25, 0, 0.18]);
    // sequencer state
    this.secIdx = 0; this.bar = 0; this.step = 0; this.nextTime = 0;
    this.stopped = false; this.ended = false;
    this.applyIntensity(eng.intensity, true);
  }
  makeWave(h) {
    const re = new Float32Array(h.length), im = new Float32Array(h.length);
    for (let i = 1; i < h.length; i++) im[i] = h[i];
    try { return this.ctx.createPeriodicWave(re, im); } catch (e) { return null; }
  }
  start(t, fade) {
    this.nextTime = t;
    const g = this.out.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(0, t); g.linearRampToValueAtTime(1, t + Math.max(0.02, fade));
  }
  stop(fade) {
    if (this.stopped) return;
    this.stopped = true;
    const ctx = this.ctx, now = ctx.currentTime, g = this.out.gain;
    const end = now + Math.max(0.03, fade);
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, end);
    this.killAt = end + 0.05;
  }
  /** Releases all nodes once the fade is complete (called from the engine tick). */
  kill() {
    for (const n of this.longNodes) { try { n.stop(); } catch (e) { /* already stopped */ } }
    this.longNodes.clear();
    try { this.vib.stop(); this.slow.stop(); } catch (e) { /* ignore */ }
    try { this.out.disconnect(); this.verbSend.disconnect(); } catch (e) { /* ignore */ }
  }
  applyIntensity(v, immediate) {
    const now = this.ctx.currentTime, s = this.song;
    const combat = Math.max(v, s.minInt || 0);
    const calm = 1 - 0.55 * v;
    const set = (l, val) => {
      for (const n of [this.layers[l].dry, this.layers[l].wet]) {
        if (immediate) n.gain.value = val; else n.gain.setTargetAtTime(val, now, 0.7);
      }
    };
    set('combat', combat); set('calm', calm); set('base', 1);
  }

  // ---- routing helpers ----
  dest(wet) { return wet ? this.cur.wet : this.cur.dry; }
  panDest(pan) {
    const key = pan.toFixed(2);
    let p = this.cur.pans[key];
    if (!p) { p = makePanner(this.ctx, pan); p.connect(this.cur.dry); this.cur.pans[key] = p; }
    return p;
  }
  track(n) { this.longNodes.add(n); n.onended = () => this.longNodes.delete(n); }
  /** connect a shared modulator to a short-lived node's param, disconnecting when `src` ends (avoids leaks) */
  mod(modNode, param, src) {
    modNode.connect(param);
    const prev = src.onended;
    src.onended = () => { try { modNode.disconnect(param); } catch (e) { /* ignore */ } if (prev) prev(); };
  }
  osc(type, f, t, end) {
    const o = this.ctx.createOscillator();
    if (type === 'organ' && this.organWave) o.setPeriodicWave(this.organWave); else o.type = type === 'organ' ? 'sine' : type;
    o.frequency.value = f; o.start(t); o.stop(end);
    return o;
  }
  gainEnv(t, a, peak, hold, rel) {
    const g = this.ctx.createGain(), p = g.gain;
    p.setValueAtTime(0, t); p.linearRampToValueAtTime(peak, t + a);
    if (hold > a) p.setValueAtTime(peak, t + hold);
    p.setTargetAtTime(0, t + Math.max(hold, a), rel / 4);
    return g;
  }

  // ---- sampled instruments ----
  samp(name, t, vel = 1, midi = null, opt = {}) {
    const inst = this.eng.samples[name];
    if (!inst) return null;
    const s = this.ctx.createBufferSource();
    s.buffer = inst.buf;
    let rate = opt.rate || 1;
    if (midi != null) rate *= Math.pow(2, (midi - inst.root) / 12);
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    if (opt.cut) {
      g.gain.setValueAtTime(vel, t); g.gain.setValueAtTime(vel, t + opt.cut); g.gain.linearRampToValueAtTime(0, t + opt.cut + 0.06);
      s.stop(t + opt.cut + 0.08);
    } else g.gain.value = vel;
    s.connect(g);
    g.connect(opt.pan != null ? this.panDest(opt.pan) : this.dest(!!opt.wet));
    if (opt.wet && opt.pan != null) g.connect(this.cur.wet);
    s.start(t);
    return s;
  }
  drum(name, t, vel) {
    switch (name) {
      case 'tH': return this.samp('tom', t, vel, null, { rate: 1.35, pan: 0.3 });
      case 'tM': return this.samp('tom', t, vel, null, { rate: 1.0 });
      case 'tL': return this.samp('tom', t, vel, null, { rate: 0.72, pan: -0.3 });
      case 'hat': case 'ohat': case 'shaker': return this.samp(name, t, vel, null, { pan: 0.25 });
      case 'crash': return this.samp('crash', t, vel, null, { wet: true });
      case 'tribal': return this.samp('tribal', t, vel, null, { wet: true });
      default: return this.samp(name, t, vel);
    }
  }
  /** double-tracked palm-muted chug (hard-panned L/R, slightly detuned) */
  chug(m, t, vel) {
    this.samp('chug', t, vel, m, { pan: -0.75 });
    this.samp('chug', t + 0.007, vel * 0.95, m + 0.05, { pan: 0.75 });
  }
  gtr(m, t, dur, vel) {
    this.samp('gtr', t, vel, m, { pan: -0.7, cut: dur });
    this.samp('gtr', t + 0.009, vel * 0.95, m + 0.06, { pan: 0.7, cut: dur });
  }

  // ---- live synth instruments ----
  bass(m, t, dur, vel, style) {
    const f = mtof(m), end = t + dur + 0.25;
    const g = this.gainEnv(t, 0.006, vel, dur, 0.08);
    if (style === 'sub' || style === 'pizz') {
      const o = this.osc(style === 'pizz' ? 'triangle' : 'sine', f, t, end), o2 = this.osc('triangle', f * 2, t, end);
      const g2 = this.ctx.createGain(); g2.gain.value = 0.25;
      if (style === 'pizz') { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel, t + 0.005); g.gain.setTargetAtTime(0, t + 0.01, Math.min(dur, 0.5) / 3); }
      o.connect(g); o2.connect(g2); g2.connect(g);
    } else {
      const o = this.osc('sawtooth', f, t, end), o2 = this.osc(style === 'pick' ? 'square' : 'sawtooth', style === 'pick' ? f * 0.5 : f * 1.006, t, end);
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = style === 'pick' ? 1 : 4;
      lp.frequency.setValueAtTime(f * (style === 'pick' ? 10 : 8), t);
      lp.frequency.exponentialRampToValueAtTime(Math.max(80, f * (style === 'pick' ? 5 : 2)), t + 0.15);
      o.connect(lp); o2.connect(lp); lp.connect(g);
    }
    g.connect(this.dest(false));
  }
  pad(ms, t, dur, vel, kind) {
    const L = this.cur, end = t + dur + 1.5;
    let bus = L.shared[kind];
    if (!bus) {
      // a shared filter per (layer, kind) keeps per-note cost to oscillators + one gain
      const ctx = this.ctx;
      if (kind === 'choir') {
        bus = ctx.createGain(); bus.gain.value = 1;
        const sum = ctx.createGain(); sum.gain.value = 1.6;
        [[700, 6, 1], [1150, 8, 0.6], [2700, 10, 0.3]].forEach(([fr, q, a]) => {
          const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fr; bp.Q.value = q;
          const g = ctx.createGain(); g.gain.value = a * 2.5; bus.connect(bp); bp.connect(g); g.connect(sum);
        });
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 0.7;
        const lg = ctx.createGain(); lg.gain.value = 0.35; bus.connect(lp); lp.connect(lg); lg.connect(sum);
        sum.connect(L.wet);
      } else {
        bus = ctx.createBiquadFilter(); bus.type = 'lowpass';
        bus.frequency.value = { dark: 650, strings: 2400, synth: 1600, organ: 3800 }[kind] || 1500;
        bus.Q.value = kind === 'synth' ? 3 : 0.8;
        if (kind === 'dark' || kind === 'synth') this.slowAmt.connect(bus.frequency);
        bus.connect(L.wet);
      }
      L.shared[kind] = bus;
    }
    const atk = kind === 'organ' ? 0.06 : kind === 'choir' ? 0.6 : kind === 'strings' ? 0.45 : 0.8;
    const per = vel / Math.sqrt(ms.length);
    for (const m of ms) {
      const f = mtof(m), g = this.gainEnv(t, atk, per, dur, kind === 'organ' ? 0.15 : 0.9);
      if (kind === 'organ') {
        const o = this.osc('organ', f, t, end); o.connect(g); this.track(o);
      } else {
        const o1 = this.osc('sawtooth', f, t, end), o2 = this.osc('sawtooth', f, t, end);
        o1.detune.value = -8; o2.detune.value = 8;
        this.track(o1); this.track(o2);
        if (kind === 'choir') { this.mod(this.vibAmt, o1.detune, o1); this.mod(this.vibAmt, o2.detune, o2); }
        o1.connect(g); o2.connect(g);
      }
      g.connect(bus);
    }
  }
  drone(m, t, dur, vel) {
    const end = t + dur + 2.5, f = mtof(m);
    const g = this.ctx.createGain(), p = g.gain;
    p.setValueAtTime(0, t); p.linearRampToValueAtTime(vel, t + 1.5); p.setValueAtTime(vel, t + dur); p.linearRampToValueAtTime(0, t + dur + 2);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 3;
    [['sawtooth', f, -6], ['sawtooth', f, 6], ['sine', f * 0.5, 0]].forEach(([ty, fr, dt], i) => {
      const o = this.osc(ty, fr, t, end); o.detune.value = dt; o.connect(ty === 'sine' ? g : lp); this.track(o);
      if (i === 0) this.mod(this.slowAmt, lp.frequency, o);
    });
    lp.connect(g); g.connect(this.dest(true));
  }
  lead(m, t, dur, vel, kind) {
    const f = mtof(m), end = t + dur + 0.4;
    const g = this.gainEnv(t, kind === 'brass' ? 0.04 : 0.015, vel, dur, 0.18);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = kind === 'saw' ? 3 : 1.5;
    const top = kind === 'dark' ? 1400 : kind === 'brass' ? Math.min(f * 7, 7000) : 4200;
    lp.frequency.setValueAtTime(f * 1.5, t);
    lp.frequency.exponentialRampToValueAtTime(top, t + (kind === 'brass' ? 0.07 : 0.02));
    lp.frequency.exponentialRampToValueAtTime(Math.max(f * 2, top * 0.5), t + 0.35);
    const types = kind === 'organ' ? ['organ', 'organ'] : kind === 'square' ? ['square', 'sawtooth'] : ['sawtooth', 'sawtooth'];
    const o1 = this.osc(types[0], f, t, end), o2 = this.osc(types[1], f, t, end);
    o1.detune.value = -6; o2.detune.value = 6;
    this.mod(this.vibAmt, o1.detune, o1); this.mod(this.vibAmt, o2.detune, o2);
    o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(this.dest(true));
  }

  // ---- sequencer ----
  /** Schedules all steps falling inside the lookahead window. */
  tick(now, ahead) {
    if (this.stopped || this.ended) return;
    // fell behind (timer throttled / context resumed): skip forward silently
    let guard = 0;
    while (this.nextTime < now - 0.05 && guard++ < 20000) this.advance();
    while (!this.ended && this.nextTime < now + ahead) {
      this.playStep(this.nextTime);
      this.advance();
    }
  }
  advance() {
    const s = this.song;
    this.nextTime += s.stepDur;
    if (++this.step >= s.steps) {
      this.step = 0;
      if (++this.bar >= s.sections[this.secIdx].bars) {
        this.bar = 0;
        if (++this.secIdx >= s.sections.length) {
          if (s.end) { this.ended = true; this.endTime = this.nextTime; this.secIdx = s.sections.length - 1; }
          else this.secIdx = s.loopFrom;
        }
      }
    }
  }
  playStep(t) {
    const s = this.song, sec = s.sections[this.secIdx];
    const prog = sec.prog, L = prog.length, ci = this.bar % L;
    const st = {
      t, step: this.step, bar: this.bar, sec, song: s, chord: prog[ci], prevChord: prog[(ci - 1 + L) % L],
      stepDur: s.stepDur, barDur: s.stepDur * s.steps, last: this.bar === sec.bars - 1, ci,
    };
    const lowInt = this.eng.intensitySmooth < 0.03 && !(s.minInt > 0);
    for (const p of s.parts) {
      if (!sec.on.has(p.name)) continue;
      if (p.layer === 'combat' && lowInt) continue;
      this.cur = this.layers[p.layer];
      try { p.fn(this, st); } catch (e) { /* a broken part must never kill the music */ }
    }
  }
}

// 6d. Song generator --------------------------------------------------------
// A song: { bpm, steps (per bar), stepDur, key (midi), scale, sections[],
// loopFrom, end, parts[], verb, minInt }. Sections: { bars, prog[chords per
// bar], on:Set(part names), phrase:'A'|'B' }. Parts: { name, layer, fn(T, st) }.

const part = (name, layer, fn) => ({ name, layer, fn });

function pDrone(oct, vel) {
  return part('drone', 'base', (T, st) => {
    if (st.step === 0 && st.bar === 0) T.drone(st.song.key + 12 * oct, st.t, st.sec.bars * st.barDur, vel);
  });
}
function pPad(name, layer, kind, oct, vel) {
  return part(name, layer, (T, st) => {
    if (st.step !== 0) return;
    const prog = st.sec.prog, L = prog.length;
    if (st.bar > 0 && sameChord(st.chord, st.prevChord)) return;
    let hold = 1;
    while (hold < st.sec.bars - st.bar && sameChord(prog[(st.ci + hold) % L], st.chord)) hold++;
    const base = st.song.key + 12 * oct;
    T.pad(st.chord.tones.map((x) => wrapNote(base + x, base - 2, base + 14)), st.t, hold * st.barDur - 0.05, vel, kind);
  });
}
function pArp(name, layer, inst, pat, rate, oct, vel, len = 1) {
  return part(name, layer, (T, st) => {
    if (st.step % rate) return;
    const n = (st.bar * st.song.steps + st.step) / rate;
    const idx = pat[n % pat.length];
    if (idx == null || idx < 0) return;
    const m = st.song.key + 12 * oct + chordTone(st.chord, idx);
    const accent = st.step === 0 ? 1 : 0.8;
    if (inst === 'synth') T.lead(m, st.t, st.stepDur * rate * len * 0.8, vel * accent, 'square');
    else T.samp(inst, st.t, vel * accent, m, { wet: true, cut: st.stepDur * rate * len * 3 });
  });
}
function pBass(name, layer, rhythm, style, vel) {
  // rhythm values: 0 rest, 1 root, 2 octave, 3 fifth; note lasts until next hit
  const lens = rhythm.map((v, i) => { if (!v) return 0; let j = i + 1; while (j < rhythm.length && !rhythm[j]) j++; return j - i; });
  return part(name, layer, (T, st) => {
    const v = rhythm[st.step];
    if (!v) return;
    const semis = st.chord.root + (v === 2 ? 12 : v === 3 ? 7 : 0);
    const m = wrapNote(st.song.key + semis, 28, 47);
    T.bass(m, st.t, lens[st.step] * st.stepDur * 0.92, vel, style);
  });
}
function pDrums(name, layer, pat, vel, fill) {
  return part(name, layer, (T, st) => {
    const steps = st.song.steps;
    if (fill && st.last && st.step >= steps - 4) {
      const k = st.step - (steps - 4);
      if (fill === 'toms') T.drum(['tH', 'tH', 'tM', 'tL'][k], st.t, vel * (0.8 + k * 0.06));
      else T.drum('snare', st.t, vel * (0.5 + k * 0.15));
      if (k === 0) T.drum('kick', st.t, vel);
      return;
    }
    for (const d in pat) { const v = pat[d][st.step]; if (v) T.drum(d, st.t, v * vel); }
  });
}
function pRiff(name, layer, riff, vel, bassStyle) {
  const OFF = { x: 0, X: 0, b: 1, m: 3, t: 6, f: 7, o: 12, d: -2 };
  return part(name, layer, (T, st) => {
    const c = riff[st.step % riff.length];
    if (c === '.' || c == null) return;
    const root = wrapNote(st.song.key + st.chord.root, 38, 50) + OFF[c];
    if (c === 'X') T.gtr(root, st.t, st.stepDur * 3.5, vel);
    else T.chug(root, st.t, vel * (st.step % 4 === 0 ? 1 : 0.85));
    if (bassStyle && c !== 'o') T.bass(wrapNote(root - 12, 28, 40), st.t, st.stepDur * 0.9, 0.55, bassStyle);
  });
}
function pStab(name, layer, vel) {
  // sustained power chord on chord changes (guitar wall)
  return part(name, layer, (T, st) => {
    if (st.step !== 0 || (st.bar > 0 && sameChord(st.chord, st.prevChord))) return;
    T.gtr(wrapNote(st.song.key + st.chord.root, 38, 50), st.t, st.barDur * 0.95, vel);
  });
}
function makePhrase(R, steps, density) {
  const out = []; let s = 0, rel = 0;
  const lens = density > 0.6 ? [1, 2, 2, 2, 3, 4] : [2, 3, 4, 4, 6, 8];
  while (s < steps * 2) {
    let len = pick(R, lens);
    if (s > 0 && R() < 0.14) { s += len; continue; }
    const strong = s % 4 === 0;
    rel = strong ? pick(R, [0, 2, 4, 7, 4]) : clamp(rel + pick(R, [-1, 1, -2, 2, 1, -1]), -3, 9);
    len = Math.min(len, steps * 2 - s);
    out.push({ s, len, rel });
    s += len;
  }
  return out;
}
function pLead(name, layer, phrases, kind, oct, vel) {
  const maps = {};
  for (const k in phrases) { maps[k] = []; for (const it of phrases[k]) maps[k][it.s] = it; }
  return part(name, layer, (T, st) => {
    const pos = (st.bar % 2) * st.song.steps + st.step;
    const it = (maps[st.sec.phrase] || maps.A)[pos];
    if (!it) return;
    const s = st.song, ch = st.chord;
    const m = it.abs != null ? s.key + 12 * oct + it.abs
      : s.key + 12 * oct + ch.root + (sn(s.scale, ch.deg + it.rel) - sn(s.scale, ch.deg));
    T.lead(m, st.t, it.len * st.stepDur * 0.92, vel, kind);
  });
}
function pHit(name, layer, inst, every, oct, vel, onStep = 0) {
  return part(name, layer, (T, st) => {
    if (st.step !== onStep || st.bar % every) return;
    const m = inst === 'crash' ? null : wrapNote(st.song.key + st.chord.root + 12 * oct, 36 + 12 * oct, 48 + 12 * oct);
    T.samp(inst, st.t, vel, m, { wet: true });
  });
}

/** Drum pattern generator. Returns { drumName: velocity[steps] }. */
function drumPattern(R, style, steps) {
  const z = () => new Array(steps).fill(0);
  const P = {};
  const put = (d, i, v) => { (P[d] || (P[d] = z()))[i % steps] = v; };
  if (style === 'rock' || style === 'metal' || style === 'combatDungeon') {
    put('kick', 0, 1); put('kick', 8, 0.95);
    for (const i of [3, 6, 10, 11, 14]) if (R() < (style === 'metal' ? 0.5 : 0.3)) put('kick', i, 0.8);
    put('snare', 4, 0.95); put('snare', 12, 1);
    if (R() < 0.3) put('snare', 15, 0.35);
    if (style !== 'combatDungeon') for (let i = 0; i < steps; i += 2) put('hat', i, i % 4 === 0 ? 0.7 : 0.45);
    else { put('tL', 6, 0.7); put('tM', 14, 0.6); }
    if (R() < 0.5 && style !== 'combatDungeon') put('ohat', 14, 0.5);
  } else if (style === 'tribal') {
    put('tribal', 0, 1);
    for (const i of [6, 10, 3, 11, 14]) if (R() < 0.45) put('tribal', i, 0.7);
    for (let i = 2; i < steps; i += 4) if (R() < 0.6) put(pick(R, ['tL', 'tM', 'tH']), i, 0.55);
    for (let i = 0; i < steps; i += 2) put('shaker', i, i % 4 === 2 ? 0.6 : 0.35);
  } else if (style === 'waltz') { // 12 steps (3/4)
    put('kick', 0, 0.8); put('snare', 4, 0.4); put('snare', 8, 0.4);
    for (let i = 0; i < steps; i += 2) put('shaker', i, 0.4);
  } else if (style === 'six8') { // 12 steps (6/8)
    put('kick', 0, 0.85); put('snare', 6, 0.6); if (R() < 0.5) put('kick', 10, 0.5);
    for (let i = 0; i < steps; i += 2) put('hat', i, i % 6 === 0 ? 0.55 : 0.35);
  } else if (style === 'light') {
    put('kick', 0, 0.6);
    if (steps === 16) put('kick', 10, 0.4);
    for (let i = 2; i < steps; i += 4) put('shaker', i, 0.45);
  } else if (style === 'double') {
    for (let i = 0; i < steps; i++) put('kick2', i, i % 2 ? 0.6 : 0.8);
  } else if (style === 'hats16') {
    for (let i = 0; i < steps; i++) put('hat', i, i % 4 === 0 ? 0.6 : i % 2 ? 0.25 : 0.4);
  } else if (style === 'orch') {
    put('timp', 0, 0.9); put('timp', steps / 2, 0.6);
    put('snare', steps === 16 ? 4 : 6, 0.6); put('snare', steps === 16 ? 12 : steps - 2, 0.7);
  } else if (style === 'half') {
    put('kick', 0, 1); put('snare', steps / 2, 0.9);
    for (let i = 0; i < steps; i += 4) put('hat', i, 0.4);
  } else if (style === 'march') {
    put('kick', 0, 0.8); put('kick', 8, 0.7);
    for (const i of [4, 12]) put('snare', i, 0.9);
    for (const i of [2, 6, 7, 10, 14, 15]) put('snare', i, 0.35);
  }
  return P;
}

/** Guitar riff: string of codes per 16th (x chug, X ring, b +1, m +3, t tritone, f fifth, o octave, d -2, . rest). */
function makeRiff(R, steps, chromatic) {
  const frags = ['x.x.', 'xxx.', 'x.xx', 'xx.x', 'x...', 'xxxx', 'x..x', '.xx.', 'xx..', 'X...'];
  let r = '';
  while (r.length < steps) r += pick(R, frags);
  r = 'x' + r.slice(1, steps);
  if (R() < 0.5) r = 'X' + r.slice(1);
  const arr = r.split('');
  const nAlt = chromatic ? ri(R, 2, 4) : ri(R, 0, 2);
  for (let i = 0; i < nAlt; i++) {
    const j = ri(R, 2, steps - 1);
    if (arr[j] !== '.') arr[j] = chromatic ? pick(R, ['b', 'b', 't', 'm', 'd']) : pick(R, ['f', 'o', 'm', 'd']);
  }
  return arr;
}
function makeArpPattern(R, len) {
  const shapes = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 1, 2, 1], [3, 2, 1, 0], [0, 2, 3, 1, 2, 4], [0, 1, 2, 3, 4, 3, 2, 1], [0, -1, 1, 2, -1, 3, 2, 1]];
  const s = pick(R, shapes), out = [];
  for (let i = 0; i < len; i++) out.push(s[i % s.length]);
  return out;
}
function makeBassRhythm(R, steps, busy) {
  const r = new Array(steps).fill(0);
  r[0] = 1;
  const cand = steps === 16 ? [3, 6, 8, 10, 11, 14] : [3, 6, 8, 9];
  for (const i of cand) if (R() < busy) r[i] = pick(R, [1, 1, 2, 3]);
  return r;
}
function progFrom(R, scale, prog, twoBar) {
  const chords = prog.map((d) => triad(scale, d));
  return twoBar ? chords.flatMap((c) => [c, c]) : chords;
}

/** Deterministic level track 1..40. */
function genLevelSong(n) {
  const R = mulberry32(hashString('wvd-level-track-' + n));
  R(); R(); R(); // decorrelate neighbouring seeds
  const mega = n === 40, boss = n % 10 === 0;
  const band = mega ? 'mega' : ['dungeon', 'manor', 'tech', 'hell'][clamp(Math.floor((n - 1) / 10), 0, 3)];
  let meter = 4;
  if (!boss && band === 'manor' && R() < 0.55) meter = R() < 0.5 ? 3 : 6;
  if (!boss && band === 'dungeon' && R() < 0.2) meter = 6;
  const range = { dungeon: [80, 115], manor: [84, 126], tech: [120, 156], hell: [140, 168], mega: [162, 172] }[band];
  let bpm = Math.round(rr(R, range[0], range[1]));
  if (boss && !mega) bpm = Math.min(170, bpm + 14);
  if (meter === 6) bpm = Math.round(rr(R, 80, 100));
  const steps = meter === 4 ? 16 : 12;
  const stepDur = meter === 6 ? 60 / bpm / 6 : 60 / bpm / 4;
  const scaleName = pick(R, {
    dungeon: ['phrygian', 'aeolian', 'harmonic', 'phrygian'], manor: ['harmonic', 'aeolian', 'dorian', 'phrygian'],
    tech: ['aeolian', 'phrygian', 'dorian', 'aeolian'], hell: ['phrygian', 'phrygdom', 'locrian', 'harmonic'], mega: ['phrygdom', 'harmonic'],
  }[band]);
  const scale = SCALES[scaleName];
  const key = 33 + ri(R, 0, 11);
  const S = { name: 'level' + n, bpm, steps, stepDur, key, scale, sections: [], loopFrom: 1, parts: [], verb: 0.3, minInt: boss ? 0.4 : 0 };
  const hellish = band === 'hell' || band === 'mega';
  const twoBar = R() < 0.35 && !hellish;
  const progA = hellish ? pick(R, CHROMATIC_PROGS).map((r) => powerCh(r, R() < 0.3)) : progFrom(R, scale, pick(R, MINOR_PROGS), twoBar);
  const progB = hellish ? pick(R, CHROMATIC_PROGS).map((r) => powerCh(r, R() < 0.3)) : progFrom(R, scale, pick(R, MINOR_PROGS), !twoBar && R() < 0.3);
  const progBreak = [progA[0], progA[0], progA[Math.min(1, progA.length - 1)], progA[Math.min(1, progA.length - 1)]];
  const phrases = { A: makePhrase(R, steps, band === 'tech' || hellish ? 0.7 : 0.4), B: makePhrase(R, steps, 0.5) };
  const parts = S.parts;
  const arpRate = meter === 6 ? 2 : pick(R, [2, 2, 1, 4]);
  const sec = (name, bars, prog, on, phrase = 'A') => S.sections.push({ name, bars, prog, on: new Set(on), phrase });

  if (band === 'dungeon') {
    parts.push(pDrone(1, 0.22), pPad('pad', 'calm', 'dark', 2, 0.3),
      pArp('arp', 'base', 'pluck', makeArpPattern(R, 8), arpRate, 2, 0.32),
      pBass('bass', 'base', makeBassRhythm(R, steps, 0.35), 'sub', 0.55),
      pDrums('perc', 'base', drumPattern(R, 'tribal', steps), 0.6, 'toms'),
      pDrums('drums', 'combat', drumPattern(R, meter === 6 ? 'six8' : 'combatDungeon', steps), 0.75),
      pLead('lead', 'combat', phrases, 'dark', 3, 0.16),
      pHit('bell', 'calm', 'bell', 4, 1, 0.22));
    if (boss) parts.push(pRiff('gtr', 'base', makeRiff(R, steps, false), 0.32), pHit('timp', 'combat', 'timp', 1, 0, 0.6));
    sec('intro', 4, progA, ['drone', 'pad', 'bell', 'perc']);
    sec('A', 8, progA, ['drone', 'pad', 'arp', 'bass', 'perc', 'drums', 'gtr', 'timp']);
    sec('B', 8, progB, ['drone', 'pad', 'arp', 'bass', 'perc', 'drums', 'lead', 'bell', 'gtr', 'timp'], 'B');
    sec('A2', 8, progA, ['drone', 'arp', 'bass', 'perc', 'drums', 'lead', 'gtr', 'timp']);
    sec('break', 4, progBreak, ['drone', 'pad', 'arp', 'bell']);
  } else if (band === 'manor') {
    const padKind = R() < 0.5 ? 'organ' : 'strings';
    const percStyle = meter === 3 ? 'waltz' : meter === 6 ? 'six8' : 'light';
    parts.push(pPad('pad', 'base', padKind, 2, 0.26), pPad('strings', 'calm', 'strings', 3, 0.16),
      pArp('mbox', 'base', 'mbox', makeArpPattern(R, meter === 4 ? 8 : 6), meter === 4 ? pick(R, [2, 4]) : 2, 3, 0.3),
      pBass('bass', 'base', makeBassRhythm(R, steps, 0.3), 'pizz', 0.6),
      pDrums('perc', 'base', drumPattern(R, percStyle, steps), 0.55),
      pDrums('drums', 'combat', drumPattern(R, 'orch', steps), 0.7, 'snare'),
      pArp('stacc', 'combat', 'pluck', makeArpPattern(R, 8), 2, 1, 0.28),
      pLead('lead', 'combat', phrases, padKind === 'organ' ? 'organ' : 'saw', 3, 0.15),
      pHit('bell', 'calm', 'bell', 4, 1, 0.2));
    if (boss) parts.push(pRiff('gtr', 'base', makeRiff(R, steps, false), 0.3), pPad('choir', 'combat', 'choir', 2, 0.3));
    sec('intro', 4, progA, ['pad', 'mbox', 'bell']);
    sec('A', 8, progA, ['pad', 'strings', 'mbox', 'bass', 'perc', 'drums', 'stacc', 'gtr', 'choir']);
    sec('B', 8, progB, ['pad', 'strings', 'bass', 'perc', 'drums', 'stacc', 'lead', 'bell', 'gtr', 'choir'], 'B');
    sec('A2', 8, progA, ['pad', 'mbox', 'bass', 'perc', 'drums', 'lead', 'gtr', 'choir']);
    sec('break', 4, progBreak, ['strings', 'mbox', 'bell']);
  } else if (band === 'tech') {
    const riff = makeRiff(R, steps, false);
    parts.push(pRiff('gtr', 'base', riff, 0.34, 'pick'),
      pDrums('drums', 'base', drumPattern(R, 'rock', steps), 0.8, R() < 0.5 ? 'toms' : 'snare'),
      pDrums('hats', 'combat', drumPattern(R, 'hats16', steps), 0.6),
      pHit('crash', 'combat', 'crash', 4, 0, 0.5),
      pPad('pad', 'calm', 'synth', 2, 0.22),
      pArp('arp', 'calm', 'synth', makeArpPattern(R, 8), pick(R, [1, 2]), 3, 0.07),
      pStab('stab', 'combat', 0.26),
      pLead('lead', 'combat', phrases, 'saw', 3, 0.13),
      pBass('ibass', 'base', makeBassRhythm(R, steps, 0.5), 'saw', 0.5));
    if (boss) parts.push(pDrums('dk', 'combat', drumPattern(R, 'double', steps), 0.5), pPad('choir', 'combat', 'choir', 2, 0.25));
    sec('intro', 4, progA, ['pad', 'arp', 'ibass', 'hats']);
    sec('A', 8, progA, ['gtr', 'drums', 'hats', 'crash', 'pad', 'arp', 'stab', 'dk']);
    sec('B', 8, progB, ['gtr', 'drums', 'hats', 'crash', 'pad', 'lead', 'stab', 'dk', 'choir'], 'B');
    sec('A2', 8, progA, ['gtr', 'drums', 'hats', 'crash', 'arp', 'lead', 'dk', 'choir']);
    sec('break', 4, progBreak, ['pad', 'arp', 'ibass']);
  } else {
    // hell & megaboss
    const riff = makeRiff(R, steps, true);
    parts.push(pRiff('gtr', 'base', riff, 0.34, 'pick'),
      pDrums('drums', 'base', drumPattern(R, 'metal', steps), 0.8, 'toms'),
      pDrums('dk', 'combat', drumPattern(R, 'double', steps), 0.55),
      pPad('choir', 'base', 'choir', 2, mega ? 0.3 : 0.24),
      pDrone(1, 0.18),
      pHit('anvil', 'combat', 'anvil', 1, 2, 0.22, 12),
      pHit('crash', 'combat', 'crash', 2, 0, 0.5),
      pLead('lead', 'combat', phrases, 'saw', 3, 0.13),
      pHit('bell', 'calm', 'bell', 4, 0, 0.25),
      pStab('stab', 'combat', 0.22));
    if (mega) parts.push(pDrums('orch', 'base', drumPattern(R, 'orch', steps), 0.7), pPad('organ', 'calm', 'organ', 3, 0.14),
      pDrums('tribal', 'combat', drumPattern(R, 'tribal', steps), 0.5));
    sec('intro', 4, progA, ['choir', 'drone', 'bell', 'orch', 'organ']);
    sec('A', 8, progA, ['gtr', 'drums', 'dk', 'choir', 'drone', 'anvil', 'crash', 'orch', 'tribal']);
    sec('B', 8, progB, ['gtr', 'drums', 'dk', 'choir', 'lead', 'crash', 'stab', 'orch', 'organ', 'tribal'], 'B');
    sec('A2', 8, progA, ['gtr', 'drums', 'dk', 'choir', 'drone', 'lead', 'anvil', 'crash', 'orch', 'tribal']);
    sec('break', 4, progBreak, ['choir', 'drone', 'bell', 'orch', 'organ']);
  }
  S.verb = band === 'manor' ? 0.4 : band === 'dungeon' ? 0.38 : 0.25;
  // vary the form: shorter intro, break before A2, extra B section
  if (R() < 0.45) S.sections[0].bars = 2;
  if (R() < 0.5) { const b = S.sections.pop(); S.sections.splice(3, 0, b); }
  if (R() < 0.5) { const B = S.sections.find((x) => x.name === 'B'); S.sections.push({ ...B, name: 'B2', phrase: 'A', on: new Set([...B.on, 'lead']) }); }
  return S;
}

/** Hand-arranged special tracks built with the same parts machinery. */
function genSpecialSong(name) {
  const R = mulberry32(hashString(name));
  const mk = (bpm, key, scaleName, steps = 16) => ({ name, bpm, steps, stepDur: 60 / bpm / 4, key, scale: SCALES[scaleName], sections: [], loopFrom: 1, parts: [], verb: 0.45, minInt: 0 });
  const sec = (S, nm, bars, prog, on, phrase = 'A') => S.sections.push({ name: nm, bars, prog, on: new Set(on), phrase });
  if (name === 'title') {
    const S = mk(84, 38, 'aeolian');
    const pA = [0, 5, 2, 6].map((d) => triad(S.scale, d)), pB = [3, 0, 5, 4].map((d) => triad(S.scale, d));
    const heroic = [{ s: 0, len: 6, rel: 0 }, { s: 6, len: 2, rel: 2 }, { s: 8, len: 8, rel: 4 }, { s: 16, len: 4, rel: 7 }, { s: 20, len: 4, rel: 4 }, { s: 24, len: 8, rel: 2 }];
    const answer = [{ s: 0, len: 4, rel: 4 }, { s: 4, len: 4, rel: 2 }, { s: 8, len: 8, rel: 0 }, { s: 16, len: 6, rel: 2 }, { s: 22, len: 2, rel: 1 }, { s: 24, len: 8, rel: 0 }];
    S.parts.push(pDrone(1, 0.22), pPad('strings', 'base', 'strings', 2, 0.28), pPad('choir', 'base', 'choir', 2, 0.2),
      pHit('timp', 'base', 'timp', 1, 0, 0.6), pHit('timp2', 'base', 'timp', 1, 0, 0.4, 10),
      pLead('horn', 'base', { A: heroic, B: answer }, 'brass', 3, 0.16),
      pArp('arp', 'base', 'pluck', [0, 1, 2, 1, 0, 2, 1, 2], 2, 2, 0.22),
      pDrums('drums', 'base', drumPattern(R, 'tribal', 16), 0.5, 'toms'));
    sec(S, 'intro', 4, pA, ['drone', 'strings', 'timp']);
    sec(S, 'A', 8, pA, ['drone', 'strings', 'timp', 'horn', 'arp']);
    sec(S, 'B', 8, pB, ['drone', 'strings', 'choir', 'timp', 'timp2', 'horn', 'arp', 'drums'], 'B');
    sec(S, 'C', 4, pA, ['drone', 'choir', 'arp']);
    return S;
  }
  if (name === 'victory') {
    const S = mk(112, 41, 'ionian');
    const pA = [0, 4, 5, 3].map((d) => triad(S.scale, d)), pB = [3, 4, 0, 0].map((d) => triad(S.scale, d));
    const fan = [{ s: 0, len: 2, rel: 0 }, { s: 2, len: 1, rel: 0 }, { s: 3, len: 1, rel: 0 }, { s: 4, len: 4, rel: 4 }, { s: 8, len: 4, rel: 2 }, { s: 12, len: 4, rel: 4 }, { s: 16, len: 8, rel: 7 }, { s: 24, len: 8, rel: 4 }];
    const fan2 = [{ s: 0, len: 4, rel: 4 }, { s: 4, len: 4, rel: 5 }, { s: 8, len: 8, rel: 7 }, { s: 16, len: 4, rel: 9 }, { s: 20, len: 4, rel: 7 }, { s: 24, len: 8, rel: 0 }];
    S.parts.push(pLead('brass', 'base', { A: fan, B: fan2 }, 'brass', 3, 0.17), pLead('brass2', 'base', { A: fan.map((x) => ({ ...x, rel: x.rel + 2 })), B: fan2 }, 'brass', 2, 0.1),
      pPad('strings', 'base', 'strings', 2, 0.25), pDrums('march', 'base', drumPattern(R, 'march', 16), 0.6, 'snare'),
      pHit('timp', 'base', 'timp', 1, 0, 0.6), pHit('crash', 'base', 'crash', 4, 0, 0.45),
      pBass('bass', 'base', [1, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0], 'saw', 0.5),
      pArp('bells', 'base', 'mbox', [0, 1, 2, 3, 2, 1], 2, 2, 0.18));
    sec(S, 'intro', 2, pA, ['strings', 'timp', 'crash', 'march']);
    sec(S, 'A', 8, pA, ['brass', 'brass2', 'strings', 'march', 'timp', 'crash', 'bass']);
    sec(S, 'B', 8, pB, ['brass', 'strings', 'march', 'timp', 'bass', 'bells'], 'B');
    return S;
  }
  if (name === 'gameover') {
    const S = mk(66, 33, 'aeolian');
    S.verb = 0.6;
    const i = triad(S.scale, 0), iv = triad(S.scale, 3);
    const fall = [{ s: 0, len: 4, abs: 7 }, { s: 4, len: 4, abs: 5 }, { s: 8, len: 4, abs: 3 }, { s: 12, len: 4, abs: 2 }, { s: 16, len: 16, abs: 0 }];
    S.parts.push(pPad('strings', 'base', 'strings', 2, 0.3), pHit('timp', 'base', 'timp', 2, 0, 0.8), pHit('bell', 'base', 'bell', 2, 0, 0.4),
      pLead('cello', 'base', { A: fall, B: [] }, 'dark', 3, 0.16), pBass('bass', 'base', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'sub', 0.5),
      pDrone(1, 0.12), pHit('tolling', 'base', 'bell', 4, -1, 0.15));
    sec(S, 'sting', 2, [iv, i], ['strings', 'timp', 'bell', 'cello', 'bass']);
    sec(S, 'ambient', 8, [i], ['drone', 'tolling'], 'B');
    return S;
  }
  // levelclear: ~4 s fanfare, then silence
  const S = mk(132, 36, 'ionian');
  S.end = true; S.verb = 0.4;
  const I = triad(S.scale, 0), V = triad(S.scale, 4);
  const fan = [{ s: 0, len: 2, abs: 7 }, { s: 2, len: 1, abs: 7 }, { s: 3, len: 1, abs: 7 }, { s: 4, len: 3, abs: 12 }, { s: 8, len: 2, abs: 11 }, { s: 10, len: 2, abs: 14 }, { s: 12, len: 4, abs: 16 }, { s: 16, len: 14, abs: 12 }];
  S.parts.push(pLead('brass', 'base', { A: fan }, 'brass', 3, 0.19), pLead('brass2', 'base', { A: fan.map((x) => ({ ...x, abs: x.abs - 5 })) }, 'brass', 3, 0.1),
    pHit('timp', 'base', 'timp', 1, 0, 0.7), pHit('crash', 'base', 'crash', 2, 0, 0.45),
    pPad('strings', 'base', 'strings', 2, 0.22), part('snare', 'base', (T, st) => {
      const v = [0.5, 0, 0.3, 0.4, 0.7, 0, 0, 0, 0.6, 0, 0.6, 0, 0.8, 0.4, 0.5, 0.6][st.step];
      if (st.bar === 0 && v) T.drum('snare', st.t, v * 0.7);
    }));
  sec(S, 'fanfare', 2, [V, I], ['brass', 'brass2', 'timp', 'crash', 'strings', 'snare']);
  return S;
}

function buildSong(track) {
  if (typeof track === 'number' || /^\d+$/.test(String(track))) {
    const n = clamp(Math.round(Number(track)), 1, 40);
    return genLevelSong(n);
  }
  if (['title', 'victory', 'gameover', 'levelclear'].includes(track)) return genSpecialSong(track);
  return null;
}

// ─── 7. AudioEngine (public API) ───────────────────────────────────────────

const WARM_SFX = [
  'pistol', 'shotgun', 'chaingun', 'knife', 'bullet_hit', 'flesh_hit', 'footstep', 'empty', 'weapon_switch',
  'explosion', 'rocket_fire', 'plasma', 'lightning', 'ricochet', 'fireball', 'fireball_hit', 'player_hurt',
  'pickup_item', 'pickup_health', 'pickup_ammo', 'pickup_armor', 'door_open', 'door_close', 'menu_move', 'menu_select',
  'menu_back', 'shotgun_pump', 'switch', 'player_land',
];
const MONSTER_EVENT_NAMES = Object.keys(EVENTS);
const volCurve = (v) => Math.pow(clamp(Number(v) || 0, 0, 1), 1.7);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this._ready = false;
    this.paused = false;
    this.vol = { master: 1, music: 0.8, sfx: 1 };
    this.musicOn = true;
    this.sfxOn = true;
    this.listener = { x: 0, y: 0, a: 0 };
    this.voices = [];
    this.cache = new Map();          // key -> { bufs: AudioBuffer[], pending: Promise|null }
    this.queue = [];                 // offline render jobs
    this.rendering = 0;
    this.samples = {};               // music instrument samples
    this.samplesLoaded = false;
    this.samplesReady = null;
    this.tracks = [];
    this.curTrack = null;
    this.wantTrack = null;
    this.wantName = null;
    this.intensity = 0;
    this.intensitySmooth = 0;
    this._timer = null;
    this._recent = new Map();
    this._unknown = new Set();
    this._lastTick = 0;
  }

  /** true once the context exists and is running (or deliberately paused). */
  get ready() {
    return !!(this.ctx && this._ready && (this.ctx.state === 'running' || this.paused));
  }

  /** Create/resume the AudioContext. Call from a user gesture (click/touch/key). Safe to call repeatedly. */
  async unlock() {
    try {
      if (!this.ctx) this._build();
      const ctx = this.ctx;
      if (!ctx) return;
      // Everything up to the first await runs synchronously inside the gesture (iOS requirement).
      let p = null;
      if (ctx.state !== 'running' && !this.paused) { try { p = ctx.resume(); } catch (e) { p = null; } }
      if (!this._primed) {
        try {
          const b = ctx.createBuffer(1, 1, ctx.sampleRate), s = ctx.createBufferSource();
          s.buffer = b; s.connect(ctx.destination); s.start(0);
        } catch (e) { /* ignore */ }
        this._primed = true;
      }
      if (p && p.then) await Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
      this._ready = true;
      if (!this.samplesReady) this.samplesReady = this._renderInstruments();
      if (!this._warmed) {
        this._warmed = true;
        for (const n of WARM_SFX) if (SFX[n]) this._ensure(n, SFX[n], false);
      }
      if (this.wantTrack != null && !this.curTrack && this.musicOn) this._startTrack(this.wantTrack);
    } catch (e) {
      console.debug('[audio] unlock failed', e);
    }
  }

  /** Builds the context and the mixing graph. */
  _build() {
    const AC = getAudioContextClass();
    if (!AC) return;
    let ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
    this.ctx = ctx;
    this.shared = { noise: makeNoiseBuffers(ctx) };
    const G = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };

    // master: gain → glue compressor → brickwall-ish limiter → safety clipper
    this.masterGain = G(volCurve(this.vol.master));
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.25;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
    const clip = ctx.createWaveShaper(); clip.curve = CURVES.limit; clip.oversample = 'none';
    this.masterGain.connect(comp); comp.connect(lim); lim.connect(clip); clip.connect(ctx.destination);
    this.output = clip; // final node (exposed for diagnostics / analysers)

    // shared reverb
    this.verbIn = G(1);
    const conv = ctx.createConvolver(); conv.buffer = makeImpulse(ctx);
    const verbHp = ctx.createBiquadFilter(); verbHp.type = 'highpass'; verbHp.frequency.value = 140;
    this.verbReturn = G(0.55);
    this.verbIn.connect(verbHp); verbHp.connect(conv); conv.connect(this.verbReturn); this.verbReturn.connect(this.masterGain);

    // music: dry and reverb-send paths each pass duck + volume
    this.musicBus = G(MUSIC_TRIM); this.duck = G(1); this.musicGain = G(0);
    this.musicBus.connect(this.duck); this.duck.connect(this.musicGain); this.musicGain.connect(this.masterGain);
    this.musicVerbIn = G(MUSIC_TRIM); this.duckV = G(1); this.musicGainV = G(0);
    this.musicVerbIn.connect(this.duckV); this.duckV.connect(this.musicGainV); this.musicGainV.connect(this.verbIn);

    // sfx
    this.sfxBus = G(SFX_TRIM); this.sfxGain = G(0);
    this.sfxBus.connect(this.sfxGain); this.sfxGain.connect(this.masterGain);
    this.sfxVerbIn = G(SFX_TRIM); this.sfxGainV = G(0);
    this.sfxVerbIn.connect(this.sfxGainV); this.sfxGainV.connect(this.verbIn);

    this._applyVolumes(true);
  }

  // ---- volumes -------------------------------------------------------------

  setVolumes({ master, music, sfx } = {}) {
    if (master != null && isFinite(master)) this.vol.master = clamp(+master, 0, 1);
    if (music != null && isFinite(music)) this.vol.music = clamp(+music, 0, 1);
    if (sfx != null && isFinite(sfx)) this.vol.sfx = clamp(+sfx, 0, 1);
    this._applyVolumes();
  }
  setMusicEnabled(on) {
    this.musicOn = !!on;
    this._applyVolumes();
    if (!this.ctx) return;
    if (!this.musicOn) {
      if (this.curTrack) { this.curTrack.stop(0.5); this.curTrack = null; }
    } else if (this.ready && this.wantTrack != null && !this.curTrack) {
      this._startTrack(this.wantTrack);
    }
  }
  setSfxEnabled(on) {
    this.sfxOn = !!on;
    this._applyVolumes();
    if (!this.sfxOn && this.ctx) for (const v of this.voices.slice()) this._fadeVoice(v, 0.05);
  }
  _applyVolumes(immediate) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const set = (node, v) => { if (immediate) node.gain.value = v; else node.gain.setTargetAtTime(v, now, 0.05); };
    set(this.masterGain, volCurve(this.vol.master));
    const mv = this.musicOn ? volCurve(this.vol.music) : 0, sv = this.sfxOn ? volCurve(this.vol.sfx) : 0;
    set(this.musicGain, mv); set(this.musicGainV, mv);
    set(this.sfxGain, sv); set(this.sfxGainV, sv);
  }

  // ---- listener / positional ---------------------------------------------

  setListener(x, y, angle) {
    if (isFinite(x)) this.listener.x = +x;
    if (isFinite(y)) this.listener.y = +y;
    if (isFinite(angle)) this.listener.a = +angle;
  }
  /** attenuation, stereo pan and air/occlusion lowpass for a world position */
  _spatial(x, y) {
    const L = this.listener, dx = x - L.x, dy = y - L.y, d = Math.hypot(dx, dy);
    if (!(d < MAX_DIST)) return { att: 0, pan: 0, lp: 18000, dist: MAX_DIST };
    const dd = Math.max(0, d - 1);
    const att = Math.pow(1 - dd / (MAX_DIST - 1), 2) / (1 + dd * 0.12);
    const rel = Math.atan2(dy, dx) - L.a;       // angle increases toward +y → +sin = listener's right
    const side = Math.sin(rel), front = Math.cos(rel);
    const pan = clamp(side * Math.min(1, d / 1.5) * 0.85, -1, 1);
    const behind = front < 0 ? -front : 0;
    const lp = clamp(18000 * (1 - 0.6 * behind) * (1 - 0.7 * d / MAX_DIST), 900, 18000);
    return { att, pan, lp, dist: d };
  }

  // ---- sound effects -------------------------------------------------------

  /** Play a sound effect. opts: { x, y, volume, pitch, voice } */
  sfx(name, opts = {}) {
    try {
      if (!this.ctx || !this._ready || this.paused || !this.sfxOn) return;
      const ctx = this.ctx;
      if (ctx.state !== 'running') { try { ctx.resume(); } catch (e) { /* needs gesture */ } return; }
      opts = opts || {};
      let d = SFX[name], key = name;
      if (!d) {
        if (EVENTS[name]) {
          let voice = opts.voice;
          if (!VOICES[voice] || voice === 'player') voice = name.startsWith('boss_') ? 'boss_doom' : 'grunt';
          d = monsterDef(name, voice); key = d.name;
          if (!this._voicesSeen) this._voicesSeen = new Set();
          if (!this._voicesSeen.has(voice)) { this._voicesSeen.add(voice); setTimeout(() => this.preload(MONSTER_EVENT_NAMES, [voice]), 0); }
        } else {
          if (!this._unknown.has(name)) { this._unknown.add(name); console.debug('[audio] unknown sfx', name); }
          return;
        }
      }
      let sp = null;
      const pos = opts.x != null && opts.y != null && isFinite(opts.x) && isFinite(opts.y);
      if (pos) { sp = this._spatial(+opts.x, +opts.y); if (sp.att < 0.002) return; }
      const baseVol = clamp(opts.volume == null ? 1 : +opts.volume || 0, 0, 1);
      const vol = baseVol * (sp ? sp.att : 1);
      if (vol < 0.002) return;
      // flood control: at most 3 starts of the same sound per 30 ms
      const now = ctx.currentTime, rec = this._recent.get(key);
      if (rec && now - rec.t < 0.03) { if (rec.n >= 3) return; rec.n++; } else this._recent.set(key, { t: now, n: 1 });
      const pitch = opts.pitch == null ? 1 : +opts.pitch || 1;
      const rate = clamp(pitch * (1 + (Math.random() * 2 - 1) * d.vary), 0.25, 4);
      const p = { vol, baseVol, rate, pos, x: +opts.x, y: +opts.y, sp };
      const entry = this.cache.get(key);
      if (entry && entry.bufs.length) {
        this._playBuffer(entry.bufs[Math.floor(Math.random() * entry.bufs.length)], d, p);
      } else {
        this._ensure(key, d, true).then((buf) => {
          // first-time render: play if it is still timely
          if (buf && !this.paused && this.sfxOn && this.ctx.currentTime - now < 0.35) {
            if (p.pos) { p.sp = this._spatial(p.x, p.y); p.vol = baseVol * p.sp.att; if (p.vol < 0.002) return; }
            this._playBuffer(buf, d, p);
          }
        }, () => {});
      }
    } catch (e) {
      console.debug('[audio] sfx error', name, e);
    }
  }

  /** Optional: pre-render sounds, e.g. preload(['monster_sight', ...], ['imp','hound']). */
  preload(names = [], voices = []) {
    if (!this.ctx || !this._ready) return;
    for (const n of names) {
      if (SFX[n]) this._ensure(n, SFX[n], false);
      else if (EVENTS[n]) for (const v of voices) if (VOICES[v]) { const d = monsterDef(n, v); this._ensure(d.name, d, false); }
    }
  }

  /** Diagnostics: resolves to the cached (normalized, mono) AudioBuffer of a sound. */
  renderSfx(name, voice) {
    if (!this.ctx) return Promise.resolve(null);
    let d = SFX[name], key = name;
    if (!d && EVENTS[name]) { d = monsterDef(name, VOICES[voice] ? voice : 'grunt'); key = d.name; }
    if (!d) return Promise.resolve(null);
    return this._ensure(key, d, true);
  }

  _ensure(key, d, urgent) {
    let entry = this.cache.get(key);
    if (!entry) { entry = { bufs: [], pending: null }; this.cache.set(key, entry); }
    if (entry.bufs.length) return Promise.resolve(entry.bufs[0]);
    if (!entry.pending) {
      entry.pending = this._enqueue(() => this._renderDef(d), urgent, key).then((buf) => {
        entry.bufs.push(buf);
        entry.pending = null;
        for (let i = 1; i < d.variants; i++) this._enqueue(() => this._renderDef(d), false).then((b) => entry.bufs.push(b), () => {});
        return buf;
      }, (err) => { entry.pending = null; console.debug('[audio] render failed', key, err); return null; });
    } else if (urgent) {
      // promote a queued low-priority job
      const i = this.queue.findIndex((j) => j.key === key);
      if (i > 0) this.queue.unshift(this.queue.splice(i, 1)[0]);
    }
    return entry.pending;
  }
  _enqueue(job, urgent, key) {
    return new Promise((resolve, reject) => {
      const item = { job, resolve, reject, key };
      if (urgent) this.queue.unshift(item); else this.queue.push(item);
      this._pump();
    });
  }
  _pump() {
    while (this.rendering < RENDER_CONCURRENCY && this.queue.length) {
      const it = this.queue.shift();
      this.rendering++;
      Promise.resolve().then(it.job).then(it.resolve, it.reject).then(() => { this.rendering--; this._pump(); });
    }
  }
  /** Offline-renders one SFX definition into a normalized, trimmed mono buffer. */
  async _renderDef(d) {
    const sr = d.hifi ? Math.min(this.ctx.sampleRate, 48000) : Math.min(SFX_RATE, this.ctx.sampleRate);
    const oc = makeOffline(1, d.dur + 0.02, sr, this.ctx.sampleRate);
    if (!oc) throw new Error('no OfflineAudioContext');
    const out = oc.createGain(); out.connect(oc.destination);
    d.fn(new Kit(oc, out, 0.002, mulberry32((Math.random() * 4294967296) >>> 0), this.shared));
    const buf = await renderOffline(oc);
    return this._finalize(buf, d.lvl);
  }
  _finalize(buf, lvl) {
    const src = buf.getChannelData(0), sr = buf.sampleRate;
    let peak = 0, bad = false;
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      if (v !== v || v === Infinity || v === -Infinity) { bad = true; break; }
      const a = v < 0 ? -v : v; if (a > peak) peak = a;
    }
    if (bad || peak < 1e-6) { console.debug('[audio] silent/invalid render'); return this.ctx.createBuffer(1, Math.max(1, Math.floor(sr * 0.01)), sr); }
    const gain = lvl / peak;
    // trim trailing near-silence
    let last = src.length - 1;
    const thr = peak * 2e-4;
    while (last > 0 && Math.abs(src[last]) < thr) last--;
    const fade = Math.floor(sr * 0.01);
    const len = Math.min(src.length, last + fade + 1);
    const out = this.ctx.createBuffer(1, len, sr), dst = out.getChannelData(0);
    for (let i = 0; i < len; i++) dst[i] = src[i] * gain;
    for (let i = 0; i < fade && i < len; i++) dst[len - 1 - i] *= i / fade;
    return out;
  }

  _playBuffer(buf, d, p) {
    const ctx = this.ctx, now = ctx.currentTime;
    this._reclaim(now);
    if (this.voices.length >= MAX_VOICES) this._steal(now);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.playbackRate.value = p.rate;
    const g = ctx.createGain(); g.gain.value = p.vol;
    src.connect(g);
    let lp = null, pan = null, tail = g;
    if (p.pos && p.sp) {
      lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = p.sp.lp; lp.Q.value = 0.5;
      pan = makePanner(ctx, p.sp.pan);
      g.connect(lp); lp.connect(pan); pan.connect(this.sfxBus); tail = lp;
    } else g.connect(this.sfxBus);
    let send = null;
    const amt = d.verb * (p.pos && p.sp ? 0.7 + 0.9 * (p.sp.dist / MAX_DIST) : 1);
    if (amt > 0.01) { send = ctx.createGain(); send.gain.value = amt; tail.connect(send); send.connect(this.sfxVerbIn); }
    src.start(now);
    const v = { src, g, lp, pan, send, start: now, end: now + buf.duration / p.rate, vol: p.vol, baseVol: p.baseVol, prio: d.prio, pos: p.pos, x: p.x, y: p.y, dead: false };
    src.onended = () => this._release(v);
    this.voices.push(v);
    if (d.duck && p.vol > 0.25) this._duck();
  }
  _release(v) {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    if (v.released) return;
    v.released = true;
    try { v.g.disconnect(); if (v.lp) v.lp.disconnect(); if (v.pan) v.pan.disconnect(); if (v.send) v.send.disconnect(); } catch (e) { /* ignore */ }
  }
  _reclaim(now) {
    for (let i = this.voices.length - 1; i >= 0; i--) if (this.voices[i].end < now - 0.25) this._release(this.voices[i]);
  }
  _fadeVoice(v, sec) {
    if (v.dead) return;
    v.dead = true;
    const now = this.ctx.currentTime, gp = v.g.gain;
    try {
      gp.cancelScheduledValues(now); gp.setValueAtTime(gp.value, now); gp.linearRampToValueAtTime(0, now + sec);
      v.src.stop(now + sec + 0.01);
    } catch (e) { /* ignore */ }
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
  }
  /** Steal the least important voice: quiet, low-priority, mostly finished. */
  _steal(now) {
    let best = null, bestScore = Infinity;
    for (const v of this.voices) {
      const remain = clamp((v.end - now) / Math.max(0.01, v.end - v.start), 0, 1);
      const score = v.vol * (v.prio + 1) * (0.25 + remain);
      if (score < bestScore) { bestScore = score; best = v; }
    }
    if (best) this._fadeVoice(best, 0.025);
  }
  /** Music ducks ~4 dB for big explosions, recovering smoothly. */
  _duck() {
    const now = this.ctx.currentTime;
    for (const n of [this.duck, this.duckV]) {
      const p = n.gain;
      p.cancelScheduledValues(now);
      p.setTargetAtTime(0.63, now, 0.03);
      p.setTargetAtTime(1, now + 0.35, 0.6);
    }
  }

  // ---- music ---------------------------------------------------------------

  /** track: 1..40 or 'title' | 'victory' | 'gameover' | 'levelclear'. Crossfades; same track = no-op. */
  playMusic(track) {
    try {
      if (track == null) return;
      const name = String(track);
      if (name === this.wantName) return;
      if (!buildSong(track)) { console.debug('[audio] unknown music track', track); return; }
      this.wantTrack = track; this.wantName = name;
      if (!this.ctx || !this._ready || !this.musicOn) return;
      this._startTrack(track);
    } catch (e) { console.debug('[audio] playMusic error', e); }
  }
  stopMusic(fadeSec = 1) {
    this.wantTrack = null; this.wantName = null;
    if (this.curTrack) { try { this.curTrack.stop(Math.max(0.02, +fadeSec || 0)); } catch (e) { /* ignore */ } this.curTrack = null; }
  }
  setMusicIntensity(v) {
    this.intensity = clamp(+v || 0, 0, 1);
    for (const t of this.tracks) if (!t.stopped) t.applyIntensity(this.intensity);
  }
  _startTrack(track) {
    const song = buildSong(track);
    if (!song || !this.ctx) return;
    const name = String(track);
    const go = () => {
      if (name !== this.wantName || !this.musicOn || !this.ctx) return;
      if (this.curTrack && this.curTrack.name === name && !this.curTrack.stopped) return;
      const now = this.ctx.currentTime;
      const had = !!this.curTrack;
      if (this.curTrack) this.curTrack.stop(XFADE);
      const T = new Track(this, song, name);
      T.start(now + 0.06, had ? XFADE : 0.4);
      this.curTrack = T;
      this.tracks.push(T);
      this._ensureTimer();
    };
    if (this.samplesLoaded) go();
    else (this.samplesReady || Promise.resolve()).then(go, go);
  }
  _ensureTimer() {
    if (this._timer) return;
    this._lastTick = this.ctx.currentTime;
    this._timer = setInterval(() => this._tick(), TICK_MS);
    this._tick();
  }
  _tick() {
    try {
      const ctx = this.ctx, now = ctx.currentTime;
      const dt = Math.max(0, now - this._lastTick); this._lastTick = now;
      this.intensitySmooth += (this.intensity - this.intensitySmooth) * (1 - Math.exp(-dt / 0.7));
      const hidden = typeof document !== 'undefined' && document.hidden;
      const ahead = hidden ? SCHED_AHEAD_HIDDEN : SCHED_AHEAD;
      for (let i = this.tracks.length - 1; i >= 0; i--) {
        const T = this.tracks[i];
        if (T.stopped) {
          if (now >= T.killAt) { T.kill(); this.tracks.splice(i, 1); }
          continue;
        }
        T.tick(now, ahead);
        if (T.ended && now > T.endTime + 4) T.stop(0.5); // one-shot (levelclear) finished ringing
      }
      if (!this.tracks.length) { clearInterval(this._timer); this._timer = null; }
    } catch (e) { console.debug('[audio] tick error', e); }
  }
  async _renderInstruments() {
    const sr = this.ctx.sampleRate;
    const jobs = Object.keys(INSTRUMENTS).map((name) => {
      const I = INSTRUMENTS[name];
      return this._enqueue(async () => {
        const oc = makeOffline(1, I.dur + 0.02, sr, sr);
        const out = oc.createGain(); out.connect(oc.destination);
        I.fn(new Kit(oc, out, 0.001, mulberry32(hashString(name)), this.shared));
        const buf = this._finalize(await renderOffline(oc), I.lvl);
        this.samples[name] = { buf, root: I.root };
      }, true).catch((e) => console.debug('[audio] instrument render failed', name, e));
    });
    await Promise.all(jobs);
    this.samplesLoaded = true;
  }

  // ---- lifecycle -----------------------------------------------------------

  pause() {
    this.paused = true;
    if (this.ctx && this.ctx.state === 'running') { try { this.ctx.suspend(); } catch (e) { /* ignore */ } }
  }
  resume() {
    this.paused = false;
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      try { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
    }
  }
  /** Per-frame: re-spatializes playing positional voices as the listener moves. */
  update(dt) {
    void dt;
    if (!this.ctx || !this._ready || this.paused || !this.voices.length) return;
    try {
      const now = this.ctx.currentTime;
      for (const v of this.voices) {
        if (!v.pos || v.dead || v.end - now < 0.08) continue;
        const sp = this._spatial(v.x, v.y);
        v.g.gain.setTargetAtTime(v.baseVol * sp.att, now, 0.04);
        if (v.pan) setPannerPos(v.pan, sp.pan, now, this.ctx);
        if (v.lp) v.lp.frequency.setTargetAtTime(sp.lp, now, 0.05);
      }
    } catch (e) { /* never throw from the frame loop */ }
  }
}

/** Lists for tooling/tests. */
export const SFX_NAMES = Object.keys(SFX).concat(MONSTER_EVENT_NAMES);
export const MONSTER_VOICES = VOICE_NAMES.slice();
export default AudioEngine;
/** Diagnostics: deterministic song description for a track id (used by tests/tools). */
export function describeSong(track) {
  const s = buildSong(track);
  if (!s) return null;
  const scaleName = Object.keys(SCALES).find((k) => SCALES[k] === s.scale);
  return { name: s.name, bpm: s.bpm, stepsPerBar: s.steps, key: s.key, scale: scaleName, parts: s.parts.map((p) => p.name), sections: s.sections.map((x) => x.name + ':' + x.bars) };
}
