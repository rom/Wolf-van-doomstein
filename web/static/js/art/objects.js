// Wolf van Doomstein — procedural object art (weapons, pickups, decorations,
// projectiles, effects, HUD icons). Everything is painted at load time with the
// Canvas 2D API: no image files, no network, no eval. Deterministic (seeded PRNG).
//
// Every sprite is returned as F = { color: canvas, emissive: canvas|null } where the
// emissive canvas has the same size and only contains self-lit, saturated parts.

/* ------------------------------------------------------------------------ */
/* Core utilities                                                           */
/* ------------------------------------------------------------------------ */

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

function makeCanvas(w, h) {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  if (typeof document !== 'undefined' && document.createElement) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
const rr = (R, a, b) => a + (b - a) * R();

// ---- colour helpers -------------------------------------------------------
function rgbOf(c) {
  if (Array.isArray(c)) return c;
  let h = c.replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgba(c, a = 1) {
  const [r, g, b] = rgbOf(c);
  return `rgba(${r | 0},${g | 0},${b | 0},${a})`;
}
function mix(c1, c2, t) {
  const a = rgbOf(c1), b = rgbOf(c2);
  const r = [0, 1, 2].map((i) => clamp(Math.round(a[i] + (b[i] - a[i]) * t), 0, 255));
  return '#' + r.map((v) => v.toString(16).padStart(2, '0')).join('');
}
const dark = (c, t) => mix(c, '#000000', t);
const light = (c, t) => mix(c, '#ffffff', t);

// ---- frames -----------------------------------------------------------------
let Q = 1; // current quality (device pixels per logical unit) for shadow offsets

function newF(w, h, q) {
  const color = makeCanvas(w * q, h * q);
  const emissive = makeCanvas(w * q, h * q);
  const c = color.getContext('2d');
  const e = emissive.getContext('2d');
  c.scale(q, q);
  e.scale(q, q);
  c.imageSmoothingQuality = 'high';
  e.imageSmoothingQuality = 'high';
  Q = q;
  return { color, emissive, c, e, w, h, q, lit: false };
}
const E = (f) => ((f.lit = true), f.e);
const outF = (f, forceEm) => ({ color: f.color, emissive: f.lit || forceEm ? f.emissive : null });

// ---- procedural textures (generated once) ----------------------------------
let _tex = null;
function valueNoiseTile(size, cells, R) {
  const g = [];
  for (let i = 0; i < cells * cells; i++) g.push(R());
  const out = new Float32Array(size * size);
  const s = size / cells;
  for (let y = 0; y < size; y++) {
    const gy = y / s, y0 = Math.floor(gy), fy = gy - y0, sy = fy * fy * (3 - 2 * fy);
    const y1 = (y0 + 1) % cells;
    for (let x = 0; x < size; x++) {
      const gx = x / s, x0 = Math.floor(gx), fx = gx - x0, sx = fx * fx * (3 - 2 * fx);
      const x1 = (x0 + 1) % cells;
      const a = g[y0 * cells + x0], b = g[y0 * cells + x1], c = g[y1 * cells + x0], d = g[y1 * cells + x1];
      out[y * size + x] = lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
    }
  }
  return out;
}
function textures() {
  if (_tex) return _tex;
  const R = rng(1337);
  const S = 256;
  // fine grain (overlay: 128 = neutral)
  const grain = makeCanvas(S, S);
  {
    const g = grain.getContext('2d');
    const id = g.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const v = 128 + (R() + R() - 1) * 70;
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v;
      id.data[i * 4 + 3] = 255;
    }
    g.putImageData(id, 0, 0);
  }
  // grime (multiply: white = neutral), multi-octave value noise, tileable
  const grime = makeCanvas(S, S);
  const n1 = valueNoiseTile(S, 4, R), n2 = valueNoiseTile(S, 8, R), n3 = valueNoiseTile(S, 16, R), n4 = valueNoiseTile(S, 64, R);
  const fbm = new Float32Array(S * S);
  {
    const g = grime.getContext('2d');
    const id = g.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const n = n1[i] * 0.4 + n2[i] * 0.3 + n3[i] * 0.2 + n4[i] * 0.1;
      fbm[i] = n;
      const v = clamp(255 - Math.pow(clamp((n - 0.35) * 1.6, 0, 1), 1.4) * 190, 0, 255);
      id.data[i * 4] = v;
      id.data[i * 4 + 1] = v * 0.97;
      id.data[i * 4 + 2] = v * 0.93;
      id.data[i * 4 + 3] = 255;
    }
    g.putImageData(id, 0, 0);
  }
  // soft cloud (alpha only, white) used for smoke / fire turbulence
  const cloud = makeCanvas(S, S);
  {
    const g = cloud.getContext('2d');
    const id = g.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const v = clamp((fbm[i] - 0.25) * 2.2, 0, 1);
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = 255;
      id.data[i * 4 + 3] = v * 255;
    }
    g.putImageData(id, 0, 0);
  }
  _tex = { grain, grime, cloud };
  return _tex;
}
const _pats = new WeakMap();
function pats(c) {
  let p = _pats.get(c);
  if (!p) {
    const t = textures();
    p = { grain: c.createPattern(t.grain, 'repeat'), grime: c.createPattern(t.grime, 'repeat'), cloud: c.createPattern(t.cloud, 'repeat') };
    _pats.set(c, p);
  }
  return p;
}

// ---- paths -------------------------------------------------------------------
function withBox(p, x0, y0, x1, y1) {
  p.box = [x0, y0, x1, y1];
  return p;
}
function poly(pts, close = true) {
  const p = new Path2D();
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1];
    if (i === 0) p.moveTo(x, y); else p.lineTo(x, y);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  if (close) p.closePath();
  return withBox(p, x0, y0, x1, y1);
}
// smooth closed shape through points (Catmull-Rom → bezier)
function blob(pts, tension = 1) {
  const p = new Path2D();
  const n = pts.length / 2;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  const P = (i) => [pts[((i + n) % n) * 2], pts[((i + n) % n) * 2 + 1]];
  p.moveTo(...P(0));
  for (let i = 0; i < n; i++) {
    const a = P(i - 1), b = P(i), c = P(i + 1), d = P(i + 2);
    const t = tension / 6;
    p.bezierCurveTo(b[0] + (c[0] - a[0]) * t, b[1] + (c[1] - a[1]) * t, c[0] - (d[0] - b[0]) * t, c[1] - (d[1] - b[1]) * t, c[0], c[1]);
    x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[0]); y1 = Math.max(y1, b[1]);
  }
  p.closePath();
  return withBox(p, x0, y0, x1, y1);
}
function rrect(x, y, w, h, r) {
  const p = new Path2D();
  r = Math.min(r, w / 2, h / 2);
  p.moveTo(x + r, y);
  p.arcTo(x + w, y, x + w, y + h, r);
  p.arcTo(x + w, y + h, x, y + h, r);
  p.arcTo(x, y + h, x, y, r);
  p.arcTo(x, y, x + w, y, r);
  p.closePath();
  return withBox(p, x, y, x + w, y + h);
}
function ell(cx, cy, rx, ry, rot = 0) {
  const p = new Path2D();
  p.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), rot, 0, TAU);
  const m = Math.max(rx, ry);
  return withBox(p, cx - m, cy - m, cx + m, cy + m);
}
// tapered tube between two points (capsule-ish quad)
function tube(x0, y0, w0, x1, y1, w1, round = 0) {
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
  const nx = -dy / L, ny = dx / L;
  const pts = [x0 + nx * w0 / 2, y0 + ny * w0 / 2, x1 + nx * w1 / 2, y1 + ny * w1 / 2, x1 - nx * w1 / 2, y1 - ny * w1 / 2, x0 - nx * w0 / 2, y0 - ny * w0 / 2];
  if (!round) return poly(pts);
  const p = new Path2D();
  const a0 = Math.atan2(ny, nx);
  p.moveTo(pts[0], pts[1]);
  p.lineTo(pts[2], pts[3]);
  p.arc(x1, y1, w1 / 2, a0, a0 + Math.PI, true);
  p.lineTo(pts[6], pts[7]);
  p.arc(x0, y0, w0 / 2, a0 + Math.PI, a0, true);
  p.closePath();
  const m = Math.max(w0, w1) / 2;
  return withBox(p, Math.min(x0, x1) - m, Math.min(y0, y1) - m, Math.max(x0, x1) + m, Math.max(y0, y1) + m);
}

// ---- gradients ---------------------------------------------------------------
function lg(c, x0, y0, x1, y1, stops) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  for (const [t, col] of stops) g.addColorStop(clamp(t, 0, 1), col);
  return g;
}
function rg(c, x, y, r, stops, x0, y0, r0 = 0) {
  const g = c.createRadialGradient(x0 ?? x, y0 ?? y, r0, x, y, Math.max(0.01, r));
  for (const [t, col] of stops) g.addColorStop(clamp(t, 0, 1), col);
  return g;
}

// Metal palettes {d: deep shadow, m: mid, l: light, s: specular}
const PAL = {
  gun: { d: '#0b0d10', m: '#30363e', l: '#76818d', s: '#eef4fa' },
  blued: { d: '#06080c', m: '#1e2533', l: '#4f5f78', s: '#d2e2ff' },
  steel: { d: '#16181b', m: '#545b63', l: '#a4adb6', s: '#ffffff' },
  iron: { d: '#0a0908', m: '#2c2925', l: '#5f5a52', s: '#b8b0a2' },
  brass: { d: '#2a1704', m: '#7a5216', l: '#d0a043', s: '#fff1c4' },
  gold: { d: '#3a2200', m: '#9a6a10', l: '#f0c24a', s: '#fffbe0' },
  copper: { d: '#2a0d04', m: '#8a3c1a', l: '#da8a52', s: '#ffe6cc' },
  olive: { d: '#0f120a', m: '#3b4228', l: '#6f7a4e', s: '#c8d0a8' },
  red: { d: '#1a0303', m: '#6a0d0b', l: '#c0281e', s: '#ffb0a0' },
  white: { d: '#2a2c30', m: '#80868e', l: '#cfd4da', s: '#ffffff' },
  bone: { d: '#2a2216', m: '#8a7a5c', l: '#d8cba8', s: '#fffaf0' },
  stone: { d: '#16140f', m: '#4a463e', l: '#8a8478', s: '#c8c2b4' },
};
// cylinder shading across the segment (x0,y0)->(x1,y1)
function cyl(c, x0, y0, x1, y1, p, spec = 0.3) {
  return lg(c, x0, y0, x1, y1, [
    [0, p.d], [0.08, p.m], [spec - 0.12, p.l], [spec, p.s], [spec + 0.07, p.l],
    [0.55, p.m], [0.82, p.d], [0.93, p.m], [1, p.d],
  ]);
}
// flat plate shading (soft)
function plate(c, x0, y0, x1, y1, p) {
  return lg(c, x0, y0, x1, y1, [[0, p.l], [0.25, p.m], [0.75, mix(p.m, p.d, 0.5)], [1, p.d]]);
}

// ---- part shading ------------------------------------------------------------
// Cast a blurred shadow of `path` only onto pixels already painted.
function castShadow(c, path, dx = 3, dy = 5, blur = 8, a = 0.55) {
  c.save();
  c.globalCompositeOperation = 'source-atop';
  c.shadowColor = `rgba(0,0,0,${a})`;
  c.shadowBlur = blur * Q;
  c.shadowOffsetX = (dx + 3000) * Q;
  c.shadowOffsetY = dy * Q;
  // the transform's scale must be undone for the offset trick: draw shifted in device space
  const m = c.getTransform();
  c.setTransform(m.a, m.b, m.c, m.d, m.e - 3000 * Q, m.f);
  c.fillStyle = '#000';
  c.fill(path);
  c.restore();
}
// crescent: paint the part of `path` not covered by path shifted by (dx,dy)
function crescent(c, path, dx, dy, style, a = 1, comp = 'source-over') {
  c.save();
  c.clip(path);
  c.globalAlpha = a;
  c.globalCompositeOperation = comp;
  c.translate(dx, dy);
  const p = new Path2D();
  p.rect(-5000, -5000, 10000, 10000);
  p.addPath(path);
  c.fillStyle = style;
  c.fill(p, 'evenodd');
  c.restore();
}
const KEY = '#ffe0b0'; // warm key light (upper left)
const RIM = '#8fb4ff'; // cool rim light (right)

// Paint a shaded part. o: {R, grime, grain, form, rim, rimR, cast, line, scratches}
function shade(c, path, fill, o = {}) {
  const R = o.R || Math.random;
  if (o.cast) castShadow(c, path, o.cast[0], o.cast[1], o.cast[2] ?? 8, o.cast[3] ?? 0.55);
  c.save();
  c.fillStyle = fill;
  c.fill(path);
  c.clip(path);
  const b = path.box || [0, 0, 640, 400];
  const P = pats(c);
  if (o.grime !== 0) {
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.globalAlpha = o.grime ?? 0.35;
    c.translate(Math.floor(R() * 256), Math.floor(R() * 256));
    if (o.grimeScale) c.scale(o.grimeScale, o.grimeScale);
    c.fillStyle = P.grime;
    c.fillRect(-3000, -3000, 6000, 6000);
    c.restore();
  }
  if (o.grain !== 0) {
    c.save();
    c.globalCompositeOperation = 'overlay';
    c.globalAlpha = o.grain ?? 0.18;
    c.translate(Math.floor(R() * 256), Math.floor(R() * 256));
    c.fillStyle = P.grain;
    c.fillRect(-3000, -3000, 6000, 6000);
    c.restore();
  }
  const ns = o.scratches ?? 0;
  if (ns) {
    c.save();
    c.lineCap = 'round';
    for (let i = 0; i < ns; i++) {
      const x = rr(R, b[0], b[2]), y = rr(R, b[1], b[3]);
      const a = (o.scratchDir ?? R() * TAU) + rr(R, -0.5, 0.5), L = rr(R, 3, 14) * (o.scratchLen ?? 1);
      c.strokeStyle = R() < 0.6 ? `rgba(255,245,230,${rr(R, 0.08, 0.3)})` : `rgba(0,0,0,${rr(R, 0.15, 0.35)})`;
      c.lineWidth = rr(R, 0.4, 1.1);
      c.beginPath();
      c.moveTo(x, y);
      c.quadraticCurveTo(x + Math.cos(a) * L * 0.5 + rr(R, -2, 2), y + Math.sin(a) * L * 0.5 + rr(R, -2, 2), x + Math.cos(a) * L, y + Math.sin(a) * L);
      c.stroke();
    }
    c.restore();
  }
  const form = o.form ?? 0.5;
  if (form) {
    c.fillStyle = lg(c, b[0], b[1], b[2], b[3], [[0, `rgba(255,236,210,${0.16 * form})`], [0.45, 'rgba(0,0,0,0)'], [1, `rgba(0,0,0,${0.75 * form})`]]);
    c.fillRect(b[0] - 2, b[1] - 2, b[2] - b[0] + 4, b[3] - b[1] + 4);
  }
  c.restore();
  const rim = o.rim ?? 0.5;
  if (rim) crescent(c, path, o.rimD ?? 1.6, o.rimD ?? 1.6, o.rimCol || KEY, rim);
  if (o.rimR) crescent(c, path, -(o.rimRD ?? 1.4), 0, RIM, o.rimR);
  if (o.dark !== 0) crescent(c, path, -(o.darkD ?? 2.5), -(o.darkD ?? 2.5), '#000', o.dark ?? 0.35);
  if (o.line !== 0) {
    c.save();
    c.strokeStyle = o.lineCol || 'rgba(0,0,0,0.75)';
    c.lineWidth = o.line ?? 1;
    c.lineJoin = 'round';
    c.stroke(path);
    c.restore();
  }
}

function rivet(c, x, y, r, p = PAL.brass) {
  c.save();
  c.fillStyle = 'rgba(0,0,0,0.5)';
  c.beginPath();
  c.arc(x + r * 0.35, y + r * 0.45, r * 1.15, 0, TAU);
  c.fill();
  c.fillStyle = rg(c, x, y, r, [[0, p.s], [0.25, p.l], [0.7, p.m], [1, p.d]], x - r * 0.4, y - r * 0.45, 0);
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
  c.restore();
}
function screwHead(c, x, y, r, R) {
  rivet(c, x, y, r, PAL.steel);
  const a = R() * Math.PI;
  c.save();
  c.strokeStyle = 'rgba(0,0,0,0.7)';
  c.lineWidth = r * 0.35;
  c.beginPath();
  c.moveTo(x - Math.cos(a) * r * 0.7, y - Math.sin(a) * r * 0.7);
  c.lineTo(x + Math.cos(a) * r * 0.7, y + Math.sin(a) * r * 0.7);
  c.stroke();
  c.restore();
}
function line(c, x0, y0, x1, y1, col, w = 1) {
  c.strokeStyle = col;
  c.lineWidth = w;
  c.beginPath();
  c.moveTo(x0, y0);
  c.lineTo(x1, y1);
  c.stroke();
}

// ---- light / glow --------------------------------------------------------------
function glow(c, x, y, r, col, a = 1, core = '#ffffff', coreT = 0.12) {
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.globalAlpha = a;
  c.fillStyle = rg(c, x, y, r, [[0, core], [coreT, col], [0.4, rgba(col, 0.35)], [1, rgba(col, 0)]]);
  c.fillRect(x - r, y - r, r * 2, r * 2);
  c.restore();
}
// glow on both color and emissive
function glowBoth(f, x, y, r, col, a = 1, core = '#ffffff', coreT = 0.12, ca = 0.6) {
  glow(f.c, x, y, r, col, a * ca, core, coreT);
  glow(E(f), x, y, r, col, a, core, coreT);
}
// tint the already-painted pixels with a light pool (e.g. muzzle flash lighting)
function lightPool(c, x, y, r, col, a) {
  c.save();
  c.globalCompositeOperation = 'source-atop';
  c.globalAlpha = a;
  c.fillStyle = rg(c, x, y, r, [[0, col], [0.5, rgba(col, 0.35)], [1, rgba(col, 0)]]);
  c.globalCompositeOperation = 'source-atop';
  c.fillRect(x - r, y - r, r * 2, r * 2);
  c.restore();
}
// jagged lightning polyline
function boltPts(x0, y0, x1, y1, R, disp, depth = 5) {
  let pts = [[x0, y0], [x1, y1]];
  let d = disp;
  for (let k = 0; k < depth; k++) {
    const np = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      const off = (R() - 0.5) * d;
      np.push([(a[0] + b[0]) / 2 - (dy / L) * off, (a[1] + b[1]) / 2 + (dx / L) * off]);
      np.push(b);
    }
    pts = np;
    d *= 0.55;
  }
  return pts;
}
function strokePts(c, pts) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.stroke();
}
function bolt(c, x0, y0, x1, y1, R, o = {}) {
  const pts = boltPts(x0, y0, x1, y1, R, o.disp ?? Math.hypot(x1 - x0, y1 - y0) * 0.35, o.depth ?? 5);
  const col = o.col || '#7fb8ff';
  const w = o.w ?? 2;
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.strokeStyle = rgba(col, 0.18 * (o.a ?? 1));
  c.lineWidth = w * 6;
  strokePts(c, pts);
  c.strokeStyle = rgba(col, 0.55 * (o.a ?? 1));
  c.lineWidth = w * 2.2;
  strokePts(c, pts);
  c.strokeStyle = rgba('#ffffff', 0.95 * (o.a ?? 1));
  c.lineWidth = w * 0.8;
  strokePts(c, pts);
  // forks
  const nf = o.forks ?? 2;
  for (let i = 0; i < nf; i++) {
    const s = pts[Math.floor(R() * (pts.length - 2)) + 1];
    const L = Math.hypot(x1 - x0, y1 - y0) * rr(R, 0.12, 0.3);
    const ang = Math.atan2(y1 - y0, x1 - x0) + rr(R, -1.1, 1.1);
    const fp = boltPts(s[0], s[1], s[0] + Math.cos(ang) * L, s[1] + Math.sin(ang) * L, R, L * 0.4, 3);
    c.strokeStyle = rgba(col, 0.4 * (o.a ?? 1));
    c.lineWidth = w * 1.4;
    strokePts(c, fp);
    c.strokeStyle = rgba('#ffffff', 0.7 * (o.a ?? 1));
    c.lineWidth = w * 0.5;
    strokePts(c, fp);
  }
  c.restore();
  return pts;
}
function boltBoth(f, x0, y0, x1, y1, R, o = {}) {
  const s = R();
  bolt(f.c, x0, y0, x1, y1, rng(s * 1e9), { ...o, a: (o.a ?? 1) * 0.7 });
  bolt(E(f), x0, y0, x1, y1, rng(s * 1e9), o);
}

// flame tongue path (base at x,y, pointing up), w = half width, h = height
function flamePath(x, y, w, h, R, sway = 0) {
  const pts = [];
  const n = 7;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const ww = w * Math.sin(Math.PI * Math.pow(1 - t, 0.9) * 0.5 + 0.0) * (1 - t * 0.85);
    pts.push([x - ww - rr(R, 0, w * 0.15) + sway * t * t * h * 0.3, y - t * h]);
  }
  const p = new Path2D();
  p.moveTo(x - w, y);
  const left = pts;
  for (let i = 1; i < left.length; i++) p.lineTo(left[i][0], left[i][1]);
  const tip = [x + sway * h * 0.3, y - h];
  p.quadraticCurveTo(tip[0], tip[1] - h * 0.05, tip[0], tip[1]);
  for (let i = n; i >= 1; i--) {
    const t = i / n;
    const ww = w * Math.sin(Math.PI * Math.pow(1 - t, 0.9) * 0.5) * (1 - t * 0.85);
    p.lineTo(x + ww + rr(R, 0, w * 0.15) + sway * t * t * h * 0.3, y - t * h);
  }
  p.lineTo(x + w, y);
  p.quadraticCurveTo(x, y + w * 0.6, x - w, y);
  return withBox(p, x - w, y - h, x + w, y + w * 0.6);
}
// layered fire (painted on c with 'lighter'), returns nothing
function fireCluster(c, x, y, w, h, R, phase, a = 1, pal) {
  pal = pal || ['#ff2a05', '#ff7a12', '#ffc23a', '#fff3c0'];
  c.save();
  c.globalCompositeOperation = 'lighter';
  const tongues = 6;
  for (let layer = 0; layer < 4; layer++) {
    const sc = 1 - layer * 0.2;
    for (let i = 0; i < tongues; i++) {
      const t = (i + 0.5) / tongues;
      const ox = (t - 0.5) * w * 1.2 * sc;
      const ph = phase * TAU + i * 1.7 + layer;
      const hh = h * sc * (0.45 + 0.55 * Math.sin(Math.PI * t)) * (0.8 + 0.25 * Math.sin(ph * 1.3 + i));
      const ww = w * 0.32 * sc * (0.8 + 0.2 * Math.cos(ph));
      const path = flamePath(x + ox, y, ww, hh, R, Math.sin(ph) * 0.5);
      c.globalAlpha = a * [0.55, 0.6, 0.65, 0.8][layer];
      c.fillStyle = lg(c, 0, y, 0, y - hh, [[0, pal[Math.min(3, layer + 1)]], [0.5, pal[layer]], [1, rgba(pal[layer], 0)]]);
      c.fill(path);
    }
  }
  c.restore();
}
// smoke puff
function puff(c, x, y, r, col, a, R) {
  c.save();
  c.globalAlpha = a;
  c.fillStyle = rg(c, x - r * 0.25, y - r * 0.3, r, [[0, light(col, 0.15)], [0.55, col], [1, rgba(col, 0)]]);
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
  // texture
  c.globalCompositeOperation = 'source-atop';
  c.restore();
}
function cloudPuff(c, x, y, r, col, a, R) {
  // radial blob modulated with cloud texture
  const s = Math.ceil(r * 2);
  const tmp = makeCanvas(s * Q, s * Q);
  const t = tmp.getContext('2d');
  t.scale(Q, Q);
  t.fillStyle = rg(t, r, r, r, [[0, rgba(col, 1)], [0.5, rgba(col, 0.8)], [1, rgba(col, 0)]]);
  t.fillRect(0, 0, s, s);
  t.globalCompositeOperation = 'destination-in';
  t.translate(-Math.floor(R() * 200), -Math.floor(R() * 200));
  t.scale(r / 60, r / 60);
  t.fillStyle = pats(t).cloud;
  t.fillRect(0, 0, 4000, 4000);
  c.save();
  c.globalAlpha = a;
  c.drawImage(tmp, x - r, y - r, s, s);
  c.restore();
}

/* ------------------------------------------------------------------------ */
/* Shared hard-surface helpers                                              */
/* ------------------------------------------------------------------------ */

const LEATHER = { d: '#0c0705', m: '#2c1a10', l: '#583822', s: '#946a48' };
const ARMOR = { d: '#060709', m: '#252a31', l: '#5d6772', s: '#dde6ef' };
const WOOD = { d: '#150904', m: '#4a2612', l: '#7e4a22', s: '#b8783e' };
const DWOOD = { d: '#0e0603', m: '#3a1d0e', l: '#6e3c1c', s: '#a86a3a' };

// tapered cylinder between two points, sliced for correct perspective shading
function cylPart(c, R, x0, y0, w0, x1, y1, w1, pal, o = {}) {
  const path = tube(x0, y0, w0, x1, y1, w1);
  if (o.cast) castShadow(c, path, o.cast[0], o.cast[1], o.cast[2] ?? 8, o.cast[3] ?? 0.55);
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
  const nx = -dy / L, ny = dx / L;
  const n = Math.max(2, Math.ceil(L / 4));
  c.save();
  c.clip(path);
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n + 0.6 / n;
    const cx = lerp(x0, x1, (t0 + t1) / 2), cy = lerp(y0, y1, (t0 + t1) / 2), w = lerp(w0, w1, (t0 + t1) / 2) * 0.5 + 1;
    c.fillStyle = cyl(c, cx + nx * w, cy + ny * w, cx - nx * w, cy - ny * w, pal, o.spec ?? 0.3);
    const ax0 = lerp(x0, x1, t0), ay0 = lerp(y0, y1, t0), ax1 = lerp(x0, x1, t1), ay1 = lerp(y0, y1, t1);
    const wa = lerp(w0, w1, t0) * 0.5 + 2, wb = lerp(w0, w1, t1) * 0.5 + 2;
    c.beginPath();
    c.moveTo(ax0 + nx * wa, ay0 + ny * wa);
    c.lineTo(ax1 + nx * wb, ay1 + ny * wb);
    c.lineTo(ax1 - nx * wb, ay1 - ny * wb);
    c.lineTo(ax0 - nx * wa, ay0 - ny * wa);
    c.fill();
  }
  c.restore();
  shade(c, path, 'rgba(0,0,0,0)', { R, form: 0.25, rim: 0.25, dark: 0.2, ...o, cast: null });
  return path;
}
// ring band across a cylinder at parameter t (0..1), drawn as a curved strip
function cylBand(c, R, x0, y0, w0, x1, y1, w1, ta, tb, pal, o = {}) {
  const ax = lerp(x0, x1, ta), ay = lerp(y0, y1, ta), bx = lerp(x0, x1, tb), by = lerp(y0, y1, tb);
  const wa = lerp(w0, w1, ta) * (o.grow ?? 1.08), wb = lerp(w0, w1, tb) * (o.grow ?? 1.08);
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
  const bulge = o.bulge ?? 0.22;
  const p = new Path2D();
  p.moveTo(ax + nx * wa / 2, ay + ny * wa / 2);
  p.quadraticCurveTo(ax - ux * wa * bulge, ay - uy * wa * bulge, ax - nx * wa / 2, ay - ny * wa / 2);
  p.lineTo(bx - nx * wb / 2, by - ny * wb / 2);
  p.quadraticCurveTo(bx - ux * wb * bulge, by - uy * wb * bulge, bx + nx * wb / 2, by + ny * wb / 2);
  p.closePath();
  withBox(p, Math.min(ax, bx) - wa, Math.min(ay, by) - wa, Math.max(ax, bx) + wa, Math.max(ay, by) + wa);
  const mx = (ax + bx) / 2, my = (ay + by) / 2, w = (wa + wb) / 4;
  shade(c, p, cyl(c, mx + nx * w, my + ny * w, mx - nx * w, my - ny * w, pal, o.spec ?? 0.3), { R, form: 0.2, rim: 0.4, dark: 0.3, line: 0.8, ...o });
  return p;
}

function woodPart(c, R, path, ang, pal = WOOD, o = {}) {
  const b = path.box;
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, ext = Math.hypot(b[2] - b[0], b[3] - b[1]) / 2 + 4;
  const nx = -Math.sin(ang), ny = Math.cos(ang);
  shade(c, path, lg(c, cx - nx * ext * 0.7, cy - ny * ext * 0.7, cx + nx * ext * 0.7, cy + ny * ext * 0.7, [[0, pal.d], [0.12, pal.m], [0.3, pal.l], [0.42, pal.s], [0.55, pal.l], [0.8, pal.m], [1, pal.d]]), { R, rim: 0, dark: 0, line: 0, grime: 0.25, form: 0.35, ...o, cast: o.cast });
  c.save();
  c.clip(path);
  c.translate(cx, cy);
  c.rotate(ang);
  // grain lines along the axis
  for (let i = 0; i < (o.lines ?? 40); i++) {
    const y = rr(R, -ext, ext);
    c.strokeStyle = R() < 0.75 ? `rgba(20,8,2,${rr(R, 0.12, 0.38)})` : `rgba(230,170,110,${rr(R, 0.05, 0.12)})`;
    c.lineWidth = rr(R, 0.4, 1.4);
    c.beginPath();
    c.moveTo(-ext, y);
    const k = rr(R, 1, 3);
    for (let x = -ext; x <= ext; x += 6) c.lineTo(x, y + Math.sin(x * 0.05 * k + y) * rr(R, 0.3, 1.6));
    c.stroke();
  }
  // knot
  if (o.knot !== false && R() < 0.7) {
    const kx = rr(R, -ext * 0.4, ext * 0.4), ky = rr(R, -ext * 0.3, ext * 0.3);
    c.strokeStyle = 'rgba(20,8,2,0.45)';
    for (let r = 2; r < 9; r += 2) {
      c.lineWidth = 0.8;
      c.beginPath();
      c.ellipse(kx, ky, r * 2.2, r, 0, 0, TAU);
      c.stroke();
    }
  }
  c.restore();
  crescent(c, path, 1.5, 1.5, '#ffd8a8', 0.35);
  crescent(c, path, -2, -2, '#000', 0.4);
  c.strokeStyle = 'rgba(0,0,0,0.75)';
  c.lineWidth = 1;
  c.stroke(path);
}

function scrollwork(c, R, x, y, w, h, col = 'rgba(40,20,0,0.6)', lw = 0.8) {
  c.save();
  c.strokeStyle = col;
  c.lineWidth = lw;
  c.lineCap = 'round';
  const n = Math.max(2, Math.round(w / 14));
  for (let i = 0; i < n; i++) {
    const cx = x + (i + 0.5) * (w / n), cy = y + h / 2 + (i % 2 ? -h * 0.12 : h * 0.12);
    const r = Math.min(w / n, h) * 0.38;
    c.beginPath();
    for (let a = 0; a < TAU * 1.6; a += 0.25) {
      const rad = r * (1 - a / (TAU * 1.9));
      const px = cx + Math.cos(a * (i % 2 ? 1 : -1)) * rad, py = cy + Math.sin(a * (i % 2 ? 1 : -1)) * rad;
      if (a === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.stroke();
    c.beginPath();
    c.moveTo(cx - w / n / 2, y + h / 2);
    c.bezierCurveTo(cx - r, y, cx + r, y + h, cx + w / n / 2, y + h / 2);
    c.stroke();
  }
  c.restore();
}
function hazard(c, path, w = 10, a = 1, ang = 0.8) {
  const b = path.box;
  c.save();
  c.clip(path);
  c.globalAlpha = a;
  c.fillStyle = '#c99a12';
  c.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
  c.fillStyle = '#16120a';
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  c.translate(cx, cy);
  c.rotate(ang);
  const ext = Math.hypot(b[2] - b[0], b[3] - b[1]);
  for (let x = -ext; x < ext; x += w * 2) c.fillRect(x, -ext, w, ext * 2);
  c.restore();
}

/* ------------------------------------------------------------------------ */
/* Armored gauntlet (shared by all view models)                             */
/* ------------------------------------------------------------------------ */
// fist centred at x,y; in local space knuckles point to -y, wrist/forearm to +y.
function gauntlet(c, R, x, y, s, rot, o = {}) {
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.scale(o.flip ? -s : s, s);
  const arm = o.arm ?? 150;
  // forearm sleeve
  const w0 = 70, w1 = 70 + arm * 0.32;
  const sleeve = tube(0, 30, w0, 0, 40 + arm, w1);
  shade(c, sleeve, lg(c, -w1 / 2, 0, w1 / 2, 0, [[0, LEATHER.d], [0.25, LEATHER.l], [0.6, LEATHER.m], [1, LEATHER.d]]), { R, grime: 0.3, cast: [4, 6, 12, 0.5] });
  // vambrace plates
  const nPl = Math.max(1, Math.round(arm / 48));
  for (let i = nPl - 1; i >= 0; i--) {
    const a = 52 + i * 46, b = a + 54;
    const wa = lerp(w0, w1, (a - 30) / (arm + 10)) + 8, wb = lerp(w0, w1, (b - 30) / (arm + 10)) + 8;
    const p = new Path2D();
    p.moveTo(-wa / 2, a + 6);
    p.quadraticCurveTo(0, a - 12, wa / 2, a + 6);
    p.lineTo(wb / 2, b + 4);
    p.quadraticCurveTo(0, b - 12, -wb / 2, b + 4);
    p.closePath();
    withBox(p, -wb / 2, a - 12, wb / 2, b + 4);
    shade(c, p, cyl(c, -wb / 2, 0, wb / 2, 0, ARMOR, 0.28), { R, scratches: 14, scratchDir: 0, grime: 0.4, cast: [2, 5, 7, 0.6], rimR: 0.35 });
    // brass trim
    c.save();
    c.strokeStyle = rgba(PAL.brass.l, 0.75);
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(-wa / 2 + 3, a + 8);
    c.quadraticCurveTo(0, a - 8, wa / 2 - 3, a + 8);
    c.stroke();
    c.restore();
    rivet(c, -wa / 2 + 8, a + 12, 2.6);
    rivet(c, wa / 2 - 8, a + 12, 2.6);
  }
  // cuff with buckle
  const cuff = rrect(-38, 26, 76, 24, 8);
  shade(c, cuff, lg(c, -38, 0, 38, 0, [[0, LEATHER.d], [0.3, LEATHER.l], [0.7, LEATHER.m], [1, LEATHER.d]]), { R, cast: [2, 4, 6, 0.6] });
  const buck = rrect(o.flip ? -12 : 6, 30, 14, 16, 2);
  shade(c, buck, plate(c, 6, 30, 20, 46, PAL.brass), { R, grime: 0.2, rim: 0.6, form: 0.2 });
  // fingers (proximal segments, foreshortened)
  for (let i = 0; i < 4; i++) {
    const cx = -33 + i * 22, h = i === 0 || i === 3 ? 30 : 34;
    const fp = rrect(cx - 11, -40 - h + 6 + (i === 3 ? 6 : 0), 22, h, 10);
    shade(c, fp, lg(c, cx - 11, 0, cx + 11, 0, [[0, LEATHER.m], [0.35, LEATHER.l], [1, LEATHER.d]]), { R, cast: [2, 3, 5, 0.6] });
    const cap = rrect(cx - 9, -40 - h + 8 + (i === 3 ? 6 : 0), 18, 13, 6);
    shade(c, cap, cyl(c, cx - 9, 0, cx + 9, 0, ARMOR, 0.3), { R, rim: 0.6, scratches: 3 });
  }
  // back of hand
  const base = new Path2D();
  base.moveTo(-50, -38);
  base.bezierCurveTo(-58, 0, -48, 36, -36, 44);
  base.lineTo(36, 44);
  base.bezierCurveTo(48, 36, 58, 0, 50, -38);
  base.quadraticCurveTo(0, -50, -50, -38);
  base.closePath();
  withBox(base, -58, -50, 58, 44);
  shade(c, base, lg(c, -55, -40, 50, 40, [[0, LEATHER.l], [0.4, LEATHER.m], [1, LEATHER.d]]), { R, cast: [3, 5, 8, 0.6] });
  // lames
  for (let i = 1; i >= 0; i--) {
    const a = -24 + i * 22, b = a + 26;
    const p = new Path2D();
    p.moveTo(-46 + i * 3, a + 4);
    p.quadraticCurveTo(0, a - 10, 46 - i * 3, a + 4);
    p.lineTo(44 - i * 4, b + 2);
    p.quadraticCurveTo(0, b - 10, -44 + i * 4, b + 2);
    p.closePath();
    withBox(p, -46, a - 10, 46, b + 2);
    shade(c, p, cyl(c, -46, 0, 46, 0, ARMOR, 0.25), { R, scratches: 10, cast: [2, 4, 6, 0.6], rimR: 0.3 });
  }
  // knuckle guard
  const kn = new Path2D();
  kn.moveTo(-52, -40);
  kn.quadraticCurveTo(0, -58, 52, -40);
  kn.lineTo(50, -22);
  kn.quadraticCurveTo(0, -38, -50, -22);
  kn.closePath();
  withBox(kn, -52, -58, 52, -22);
  shade(c, kn, cyl(c, -52, 0, 52, 0, ARMOR, 0.3), { R, scratches: 8, cast: [2, 4, 6, 0.6], rim: 0.7, rimR: 0.4 });
  for (let i = 0; i < 4; i++) {
    const cx = -33 + i * 22;
    c.fillStyle = rg(c, cx - 2, -42, 9, [[0, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
    c.beginPath();
    c.ellipse(cx - 2, -40, 9, 4, 0, 0, TAU);
    c.fill();
  }
  rivet(c, -42, -32, 2.4);
  rivet(c, 42, -32, 2.4);
  if (o.thumb) thumbLocal(c, R, o.thumb);
  c.restore();
}
function thumbLocal(c, R, side) {
  const t = tube(side * 44, 18, 28, side * 50, -36, 22, 1);
  shade(c, t, lg(c, side * 30, 0, side * 64, 0, [[0, LEATHER.l], [0.6, LEATHER.m], [1, LEATHER.d]]), { R, cast: [3, 5, 7, 0.6] });
  const tp = tube(side * 46, 6, 22, side * 50, -30, 17, 1);
  shade(c, tp, cyl(c, side * 36, 0, side * 62, 0, ARMOR, 0.3), { R, rim: 0.6, scratches: 4 });
}
// a standalone thumb at world coordinates
function thumbAt(c, R, x, y, s, rot, side, flip) {
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.scale(flip ? -s : s, s);
  thumbLocal(c, R, side);
  c.restore();
}

/* ------------------------------------------------------------------------ */
/* Muzzle flashes                                                           */
/* ------------------------------------------------------------------------ */
const FLASH = {
  fire: ['#ff4a0a', '#ffb43a', '#fff6d0'],
  blue: ['#1a5cff', '#58c8ff', '#eaffff'],
  green: ['#18ff3a', '#9aff6a', '#f4ffe0'],
  violet: ['#6a3cff', '#9fb8ff', '#ffffff'],
};
function muzzleFlash(f, x, y, s, seed, pal = FLASH.fire, o = {}) {
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    const R = rng(seed);
    const A = k ? 1 : 0.85;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // halo
    ctx.globalAlpha = 0.45 * A;
    ctx.fillStyle = rg(ctx, x, y, s * 1.7, [[0, pal[1]], [0.2, rgba(pal[0], 0.55)], [0.6, rgba(pal[0], 0.12)], [1, rgba(pal[0], 0)]]);
    ctx.fillRect(x - s * 2, y - s * 2, s * 4, s * 4);
    // flame petals: two rings (long thin + short fat)
    const n = o.petals ?? 9;
    for (let ring = 0; ring < 2; ring++) {
      for (let i = 0; i < n; i++) {
        const ang = -Math.PI / 2 + ((i + ring * 0.5) / n) * TAU + rr(R, -0.18, 0.18);
        const up = 0.55 + 0.45 * Math.max(0, -Math.sin(ang));
        const len = s * (ring ? rr(R, 0.45, 0.7) : rr(R, 0.75, 1.3)) * up * (o.stretch ?? 1);
        const wd = s * (ring ? rr(R, 0.14, 0.2) : rr(R, 0.06, 0.11));
        const cx = Math.cos(ang), sy = Math.sin(ang) * (o.squash ?? 0.75);
        const tx = x + cx * len, ty = y + sy * len;
        const px = -sy, py = cx;
        ctx.globalAlpha = rr(R, 0.7, 1) * A;
        ctx.fillStyle = rg(ctx, x, y, len, [[0, '#ffffff'], [0.25, pal[2]], [0.6, pal[1]], [1, rgba(pal[0], 0)]]);
        ctx.beginPath();
        ctx.moveTo(x + px * wd, y + py * wd);
        ctx.bezierCurveTo(x + cx * len * 0.4 + px * wd * 1.6, y + sy * len * 0.4 + py * wd * 1.6, x + cx * len * 0.8 + px * wd * 0.6, y + sy * len * 0.8 + py * wd * 0.6, tx, ty);
        ctx.bezierCurveTo(x + cx * len * 0.8 - px * wd * 0.6, y + sy * len * 0.8 - py * wd * 0.6, x + cx * len * 0.4 - px * wd * 1.6, y + sy * len * 0.4 - py * wd * 1.6, x - px * wd, y - py * wd);
        ctx.closePath();
        ctx.fill();
      }
    }
    // hot core
    ctx.globalAlpha = A;
    ctx.fillStyle = rg(ctx, x, y, s * 0.36, [[0, '#ffffff'], [0.5, pal[2]], [1, rgba(pal[1], 0)]]);
    ctx.beginPath();
    ctx.ellipse(x, y, s * 0.4, s * 0.3, 0, 0, TAU);
    ctx.fill();
    // embers
    for (let i = 0; i < (o.sparks ?? 10); i++) {
      const ang = rr(R, -Math.PI * 0.95, -Math.PI * 0.05);
      const d = s * rr(R, 0.6, 1.5);
      const sx = x + Math.cos(ang) * d, sy = y + Math.sin(ang) * d * 0.8;
      const r = rr(R, 0.8, 2.2);
      ctx.globalAlpha = rr(R, 0.5, 1) * A;
      ctx.fillStyle = rg(ctx, sx, sy, r * 2.5, [[0, '#fff'], [0.4, pal[1]], [1, rgba(pal[0], 0)]]);
      ctx.fillRect(sx - r * 2.5, sy - r * 2.5, r * 5, r * 5);
    }
    ctx.restore();
  }
}
function smokeWisps(f, x, y, s, seed, a = 0.5) {
  const R = rng(seed);
  for (let i = 0; i < 6; i++) {
    cloudPuff(f.c, x + rr(R, -s, s) * 0.6, y - i * s * 0.35 + rr(R, -5, 5), s * rr(R, 0.4, 0.7) * (1 + i * 0.15), '#8a8680', a * (1 - i * 0.12), R);
  }
}

/* ------------------------------------------------------------------------ */
/* Weapon view models (640 x 400 logical)                                   */
/* ------------------------------------------------------------------------ */

function vmKnife(f, R, st) {
  const c = f.c;
  const pose = st.pose || 0; // 0 idle, 1 mid swing, 2 end swing, 3 recover
  const P = [
    { x: 410, y: 352, ar: -0.32, br: -0.42, s: 1.05 },
    { x: 350, y: 286, ar: -0.95, br: -1.62, s: 1.1 },
    { x: 214, y: 330, ar: -1.25, br: -2.35, s: 1.0 },
    { x: 452, y: 392, ar: -0.2, br: -0.15, s: 1.0 },
  ][pose];
  if (pose === 1) {
    // swing smear: a glinting crescent trailing the blade
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.translate(P.x + 20, P.y + 40);
      const a0 = -Math.PI * 0.98, a1 = -Math.PI * 0.2;
      const sm = new Path2D();
      sm.arc(0, 0, 290, a0, a1);
      sm.arc(0, 0, 150, a1, a0, true);
      sm.closePath();
      let g;
      const span = (a1 - a0) / TAU;
      if (ctx.createConicGradient) {
        g = ctx.createConicGradient(a0, 0, 0);
        g.addColorStop(0, k ? 'rgba(200,225,255,0.5)' : 'rgba(235,240,255,0.42)');
        g.addColorStop(span * 0.35, k ? 'rgba(150,190,255,0.16)' : 'rgba(210,225,255,0.14)');
        g.addColorStop(span, 'rgba(180,200,255,0)');
        g.addColorStop(1, 'rgba(180,200,255,0)');
      } else g = 'rgba(200,220,255,0.2)';
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fill(sm);
      ctx.lineCap = 'round';
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = `rgba(230,240,255,${(k ? 0.2 : 0.14) + i * 0.04})`;
        ctx.lineWidth = 1 + (i === 5 ? 1.5 : 0);
        ctx.beginPath();
        ctx.arc(0, 0, 165 + i * 24, a0 + 0.02, a0 + 0.7 - i * 0.07);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  // blade (drawn first: the fist covers its root). local: points to -y
  c.save();
  c.translate(P.x, P.y);
  c.rotate(P.br);
  c.scale(P.s, P.s);
  c.translate(-6, -20);
  const bl = new Path2D();
  bl.moveTo(-18, -40);
  bl.bezierCurveTo(-22, -120, -15, -190, 0, -262);
  bl.bezierCurveTo(15, -190, 22, -120, 18, -40);
  bl.closePath();
  withBox(bl, -22, -262, 22, -40);
  shade(c, bl, lg(c, -22, 0, 22, 0, [[0, PAL.steel.m], [0.18, PAL.steel.s], [0.42, PAL.steel.l], [0.5, PAL.steel.d], [0.56, PAL.steel.m], [0.82, PAL.steel.l], [1, PAL.steel.d]]), { R, cast: [5, 8, 12, 0.6], scratches: 30, scratchDir: -Math.PI / 2, scratchLen: 1.6, grime: 0.3 });
  const fu = new Path2D();
  fu.moveTo(-3.5, -56);
  fu.quadraticCurveTo(-5, -150, 0, -205);
  fu.quadraticCurveTo(5, -150, 3.5, -56);
  fu.closePath();
  withBox(fu, -5, -205, 5, -56);
  shade(c, fu, lg(c, -5, 0, 5, 0, [[0, '#07090c'], [0.6, '#3a4048'], [1, '#d0d8e0']]), { R, rim: 0, dark: 0, form: 0 });
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.strokeStyle = 'rgba(255,255,255,0.6)';
  c.lineWidth = 1.3;
  c.beginPath();
  c.moveTo(-17, -50);
  c.bezierCurveTo(-21, -120, -14, -188, -1, -256);
  c.stroke();
  c.restore();
  c.save();
  c.clip(bl);
  for (let i = 0; i < 7; i++) {
    c.fillStyle = `rgba(${rr(R, 70, 110) | 0},0,0,${rr(R, 0.45, 0.8)})`;
    c.beginPath();
    c.ellipse(rr(R, -12, 12), rr(R, -230, -130), rr(R, 2, 6), rr(R, 6, 20), rr(R, -0.3, 0.3), 0, TAU);
    c.fill();
  }
  c.restore();
  // crossguard with quillons
  const cg = new Path2D();
  cg.moveTo(-46, -44);
  cg.quadraticCurveTo(-30, -52, 0, -50);
  cg.quadraticCurveTo(30, -52, 46, -44);
  cg.lineTo(42, -34);
  cg.quadraticCurveTo(0, -40, -42, -34);
  cg.closePath();
  withBox(cg, -46, -52, 46, -34);
  shade(c, cg, cyl(c, 0, -52, 0, -34, PAL.brass, 0.3), { R, cast: [3, 5, 8, 0.6], rim: 0.7, scratches: 6 });
  rivet(c, 0, -43, 4, PAL.brass);
  c.restore();
  // hand
  gauntlet(c, R, P.x, P.y, P.s * 0.95, P.ar, { arm: 220, thumb: 0 });
  // brass knuckle-duster guard over the knuckles
  c.save();
  c.translate(P.x, P.y);
  c.rotate(P.ar);
  c.scale(P.s * 0.95, P.s * 0.95);
  const kd = new Path2D();
  kd.moveTo(-60, -48);
  kd.quadraticCurveTo(0, -80, 60, -48);
  kd.lineTo(58, -34);
  kd.quadraticCurveTo(0, -62, -58, -34);
  kd.closePath();
  withBox(kd, -60, -80, 60, -34);
  shade(c, kd, cyl(c, -60, 0, 60, 0, PAL.brass, 0.3), { R, cast: [3, 5, 8, 0.65], rim: 0.7, scratches: 10 });
  for (let i = 0; i < 4; i++) {
    const cx = -33 + i * 22, yy = -62 + Math.abs(cx) * 0.25;
    const sp = poly([cx - 7, yy + 2, cx, yy - 14, cx + 7, yy + 2]);
    shade(c, sp, lg(c, cx - 7, 0, cx + 7, 0, [[0, PAL.brass.l], [0.4, PAL.brass.s], [1, PAL.brass.d]]), { R, rim: 0.5, form: 0.2 });
  }
  thumbLocal(c, R, -1);
  c.restore();
}

function vmPistol(f, R, st) {
  const c = f.c;
  const k = st.slide || 0;
  gauntlet(c, R, 326, 366, 1.05, -0.08, { arm: 110, thumb: -1 });
  // frame / beavertail
  const fr = new Path2D();
  fr.moveTo(286, 300);
  fr.lineTo(354, 300);
  fr.quadraticCurveTo(352, 318, 338, 322);
  fr.lineTo(302, 322);
  fr.quadraticCurveTo(288, 318, 286, 300);
  fr.closePath();
  withBox(fr, 286, 300, 354, 322);
  shade(c, fr, lg(c, 286, 0, 354, 0, [[0, PAL.gun.l], [0.3, PAL.gun.m], [1, PAL.gun.d]]), { R, cast: [3, 6, 10, 0.6], scratches: 6 });
  c.save();
  c.translate(0, k);
  // slide side faces (slivers visible thanks to the perspective)
  const sdL = poly([284, 270, 302, 160, 298, 168, 275, 304]);
  shade(c, sdL, lg(c, 275, 0, 302, 0, [[0, PAL.blued.m], [1, PAL.blued.l]]), { R, cast: [4, 8, 12, 0.6], form: 0.3, scratches: 8 });
  const sdR = poly([356, 270, 338, 160, 342, 168, 365, 304]);
  shade(c, sdR, lg(c, 338, 0, 365, 0, [[0, PAL.blued.d], [1, '#020305']]), { R, cast: [4, 8, 12, 0.6], form: 0.3, rimR: 0.5 });
  // slide top surface
  const top = poly([284, 270, 356, 270, 338, 160, 302, 160]);
  shade(c, top, lg(c, 284, 0, 356, 0, [[0, PAL.blued.l], [0.1, PAL.blued.s], [0.18, PAL.blued.l], [0.5, PAL.blued.m], [0.85, PAL.blued.d], [1, PAL.blued.m]]), { R, cast: [3, 6, 10, 0.5], scratches: 36, scratchDir: -Math.PI / 2, grime: 0.3 });
  // cocking serrations
  c.save();
  c.clip(top);
  for (let i = 0; i < 9; i++) {
    const y = 266 - i * 3.3;
    line(c, 280, y, 360, y, 'rgba(0,0,0,0.65)', 1.2);
    line(c, 280, y + 1.3, 360, y + 1.3, 'rgba(160,190,230,0.25)', 0.7);
  }
  c.restore();
  // ventilated rib
  const rib = poly([313, 238, 327, 238, 323, 168, 317, 168]);
  shade(c, rib, lg(c, 313, 0, 327, 0, [[0, PAL.steel.l], [0.35, PAL.steel.s], [0.6, PAL.steel.m], [1, PAL.steel.d]]), { R, cast: [2, 3, 4, 0.7], form: 0.3 });
  for (let i = 0; i < 7; i++) {
    const y = 232 - i * 9.2, w = lerp(5, 3, i / 7);
    c.fillStyle = '#050608';
    c.fillRect(320 - w / 2, y - 3, w, 4);
  }
  // ejection port with a brass case
  const ep = poly([331, 248, 350, 248, 345, 214, 329, 214]);
  shade(c, ep, '#07080a', { R, rim: 0, form: 0, grime: 0 });
  const cs = rrect(334, 220, 9, 20, 4);
  shade(c, cs, cyl(c, 334, 0, 343, 0, PAL.brass, 0.3), { R, rim: 0.5, form: 0.2 });
  // compensator with ports
  const comp = poly([297, 178, 343, 178, 340, 148, 300, 148]);
  shade(c, comp, lg(c, 297, 0, 343, 0, [[0, PAL.steel.m], [0.2, PAL.steel.s], [0.45, PAL.steel.l], [0.8, PAL.steel.d], [1, PAL.steel.m]]), { R, cast: [2, 4, 6, 0.6], scratches: 6 });
  for (let i = 0; i < 3; i++) {
    const p = rrect(304, 152 + i * 8, 32, 4, 2);
    shade(c, p, '#060708', { R, rim: 0, dark: 0, form: 0, grime: 0, line: 0 });
    line(c, 305, 156.6 + i * 8, 335, 156.6 + i * 8, 'rgba(200,220,255,0.35)', 0.8);
  }
  // front sight with tritium dot
  const fs = rrect(316, 138, 8, 14, 2);
  shade(c, fs, lg(c, 316, 0, 324, 0, [[0, PAL.gun.l], [1, PAL.gun.d]]), { R, cast: [2, 3, 4, 0.7] });
  glowBoth(f, 320, 142, 6, '#40ff70', 1, '#eaffea', 0.25, 0.8);
  // rear face of slide
  const rf = rrect(276, 268, 88, 34, 6);
  shade(c, rf, lg(c, 0, 268, 0, 302, [[0, PAL.blued.l], [0.15, PAL.blued.m], [1, PAL.blued.d]]), { R, cast: [3, 6, 10, 0.6], scratches: 12, rimR: 0.4 });
  for (let i = 0; i < 7; i++) {
    line(c, 282 + i * 3, 274, 282 + i * 3, 296, 'rgba(0,0,0,0.6)', 1.2);
    line(c, 358 - i * 3, 274, 358 - i * 3, 296, 'rgba(0,0,0,0.6)', 1.2);
  }
  // brass inlay plate with engraving
  const inl = rrect(306, 276, 28, 14, 3);
  shade(c, inl, plate(c, 306, 276, 334, 290, PAL.brass), { R, rim: 0.6, form: 0.3 });
  scrollwork(c, R, 307, 277, 26, 12, 'rgba(50,25,0,0.7)', 0.7);
  // rear sight
  const rs = poly([288, 272, 352, 272, 350, 258, 290, 258]);
  shade(c, rs, lg(c, 0, 256, 0, 268, [[0, PAL.gun.l], [1, PAL.gun.d]]), { R, cast: [2, 4, 6, 0.6] });
  c.fillStyle = '#040506';
  c.fillRect(316, 257, 8, 9);
  glowBoth(f, 306, 265, 5, '#40ff70', 0.9, '#eaffea', 0.25, 0.8);
  glowBoth(f, 334, 265, 5, '#40ff70', 0.9, '#eaffea', 0.25, 0.8);
  c.restore();
  // hammer
  const hm = poly([313, 312, 327, 312, 329, 296, 324, 288, 316, 288, 311, 296]);
  shade(c, hm, lg(c, 311, 0, 329, 0, [[0, PAL.steel.l], [0.4, PAL.steel.m], [1, PAL.steel.d]]), { R, cast: [2, 4, 5, 0.7] });
  for (let i = 0; i < 4; i++) line(c, 315, 291 + i * 2.5, 325, 291 + i * 2.5, 'rgba(0,0,0,0.6)', 0.8);
  // thumb along the left of the frame
  if (st.flash) {
    lightPool(c, 320, 150, 170, '#ffb050', 0.55);
    muzzleFlash(f, 320, 128, 64, 11 + st.flash, FLASH.fire);
  }
  if (st.smoke) smokeWisps(f, 320, 118, 26, 13 + st.smoke, 0.4 / st.smoke);
}

function vmShotgun(f, R, st) {
  const c = f.c;
  const pump = st.pump || 0;
  // right hand at the wrist of the stock
  gauntlet(c, R, 372, 398, 1.05, -0.18, { arm: 80, thumb: -1 });
  // receiver
  const rcv = new Path2D();
  rcv.moveTo(256, 296);
  rcv.lineTo(384, 296);
  rcv.lineTo(378, 356);
  rcv.quadraticCurveTo(320, 372, 262, 356);
  rcv.closePath();
  withBox(rcv, 256, 296, 384, 372);
  shade(c, rcv, lg(c, 256, 0, 384, 0, [[0, PAL.gun.l], [0.18, PAL.gun.s], [0.28, PAL.gun.l], [0.6, PAL.gun.m], [1, PAL.gun.d]]), { R, cast: [4, 8, 12, 0.6], scratches: 24, rimR: 0.4 });
  for (const sx of [-1, 1]) {
    const p = poly(sx < 0 ? [264, 304, 300, 304, 298, 348, 268, 344] : [340, 304, 376, 304, 372, 344, 342, 348]);
    shade(c, p, plate(c, p.box[0], p.box[1], p.box[2], p.box[3], PAL.brass), { R, rim: 0.6, scratches: 5 });
    scrollwork(c, R, p.box[0] + 2, p.box[1] + 5, 30, 32, 'rgba(50,25,0,0.75)', 0.8);
    rivet(c, p.box[0] + 4, p.box[1] + 4, 2, PAL.brass);
  }
  // pump forend (wood) — wider than the barrels so it shows on both sides
  c.save();
  c.translate(0, pump * 40);
  const fe = new Path2D();
  fe.moveTo(242, 284);
  fe.quadraticCurveTo(320, 300, 398, 284);
  fe.lineTo(380, 190);
  fe.quadraticCurveTo(320, 200, 260, 190);
  fe.closePath();
  withBox(fe, 242, 190, 398, 300);
  woodPart(c, R, fe, -Math.PI / 2, WOOD, { cast: [5, 8, 12, 0.6], lines: 22 });
  c.save();
  c.clip(fe);
  for (let i = 0; i < 9; i++) {
    const y = 276 - i * 10.5;
    c.strokeStyle = 'rgba(8,3,0,0.7)';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(236, y - 10);
    c.quadraticCurveTo(320, y + 22, 404, y - 10);
    c.stroke();
    c.strokeStyle = 'rgba(255,190,120,0.22)';
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(236, y - 7);
    c.quadraticCurveTo(320, y + 25, 404, y - 7);
    c.stroke();
  }
  // cylindrical falloff + warm sheen
  c.fillStyle = lg(c, 242, 0, 398, 0, [[0, 'rgba(0,0,0,0.75)'], [0.18, 'rgba(0,0,0,0.1)'], [0.3, 'rgba(255,200,140,0.12)'], [0.5, 'rgba(0,0,0,0)'], [0.82, 'rgba(0,0,0,0.25)'], [1, 'rgba(0,0,0,0.8)']]);
  c.fillRect(236, 186, 170, 120);
  c.restore();
  c.restore();
  // barrels
  const bars = [
    [298, 300, 42, 305, 118, 31],
    [342, 300, 42, 335, 118, 31],
  ];
  for (const b of bars) {
    cylPart(c, R, b[0], b[1], b[2], b[3], b[4], b[5], PAL.blued, { cast: [4, 6, 10, 0.6], scratches: 18, scratchDir: -Math.PI / 2, spec: 0.28, rimR: 0.3 });
    cylBand(c, R, b[0], b[1], b[2], b[3], b[4], b[5], 0.0, 0.07, PAL.steel, { grow: 1.04 });
    cylBand(c, R, b[0], b[1], b[2], b[3], b[4], b[5], 0.95, 1.0, PAL.steel, { grow: 1.08 });
  }
  for (const b of bars) {
    const p = ell(b[3], b[4] + 1, b[5] * 0.46, 4.5);
    shade(c, p, '#030304', { R, rim: 0.0, form: 0, grime: 0, line: 1.4, lineCol: '#9aa6b4' });
  }
  // rib + brass bead
  const rib = poly([316, 298, 324, 298, 322, 124, 318, 124]);
  shade(c, rib, lg(c, 316, 0, 324, 0, [[0, PAL.steel.s], [0.5, PAL.steel.m], [1, PAL.steel.d]]), { R, cast: [2, 3, 4, 0.7], form: 0.2 });
  rivet(c, 320, 124, 3.8, PAL.brass);
  // left hand gripping the pump from below-left
  c.save();
  c.translate(0, pump * 40);
  gauntlet(c, R, 236, 270, 0.9, 0.62, { arm: 230, flip: true });
  c.restore();
  if (st.flash) {
    lightPool(c, 320, 150, 220, '#ffb050', 0.6);
    muzzleFlash(f, 305, 108, 72, 21 + st.flash, FLASH.fire, { petals: 8 });
    muzzleFlash(f, 335, 108, 72, 22 + st.flash, FLASH.fire, { petals: 8 });
  }
  if (st.smoke) smokeWisps(f, 320, 100, 40, 29, 0.45);
}

function vmChaingun(f, R, st) {
  const c = f.c;
  const phase = st.spin || 0;
  // hands on side handles
  gauntlet(c, R, 196, 360, 0.95, 0.55, { arm: 160, flip: true, thumb: 1 });
  gauntlet(c, R, 446, 360, 0.95, -0.55, { arm: 160, thumb: 1 });
  // ammo belt from the left
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const x = 150 + t * 120, y = 400 - Math.sin(t * 1.6) * 70 - t * 18;
    const ang = -0.9 + t * 0.6;
    c.save();
    c.translate(x, y);
    c.rotate(ang);
    const link = rrect(-15, -6, 30, 12, 2);
    shade(c, link, lg(c, 0, -6, 0, 6, [[0, PAL.gun.l], [1, PAL.gun.d]]), { R, cast: [2, 4, 6, 0.6], form: 0.2 });
    const cart = rrect(-11, -18, 22, 30, 4);
    shade(c, cart, cyl(c, -11, 0, 11, 0, PAL.brass, 0.3), { R, rim: 0.5, form: 0.2 });
    const tip = ell(0, -18, 8, 6);
    shade(c, tip, cyl(c, -8, 0, 8, 0, PAL.copper, 0.3), { R, form: 0.2 });
    c.restore();
  }
  // housing
  const hs = new Path2D();
  hs.moveTo(236, 400);
  hs.lineTo(238, 300);
  hs.quadraticCurveTo(320, 262, 402, 300);
  hs.lineTo(404, 400);
  hs.closePath();
  withBox(hs, 236, 262, 404, 400);
  shade(c, hs, cyl(c, 236, 0, 404, 0, PAL.gun, 0.25), { R, cast: [5, 8, 14, 0.6], scratches: 30, rimR: 0.4 });
  // cooling fins
  c.save();
  c.clip(hs);
  for (let i = 0; i < 9; i++) {
    const y = 318 + i * 10;
    c.strokeStyle = 'rgba(0,0,0,0.7)';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(232, y + 8);
    c.quadraticCurveTo(320, y - 18, 408, y + 8);
    c.stroke();
    c.strokeStyle = 'rgba(200,215,235,0.28)';
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(232, y + 10);
    c.quadraticCurveTo(320, y - 16, 408, y + 10);
    c.stroke();
  }
  c.restore();
  // warning plate
  const wp = rrect(296, 352, 48, 22, 3);
  hazard(c, wp, 6, 0.9);
  shade(c, wp, 'rgba(0,0,0,0)', { R, grime: 0.5, rim: 0.4, scratches: 8, form: 0.3 });
  // drive collar
  const col = ell(320, 298, 64, 26);
  shade(c, col, cyl(c, 258, 0, 382, 0, PAL.steel, 0.28), { R, cast: [3, 6, 10, 0.6], scratches: 10 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.2;
    screwHead(c, 320 + Math.cos(a) * 52, 298 + Math.sin(a) * 19, 2.6, R);
  }
  // barrel cluster (far-to-near: muzzle plate, front barrels, mid clamp, rear barrels)
  const ax0 = 320, ay0 = 296, ax1 = 320, ay1 = 128;
  const r0 = 50, r1 = 34, tm = 0.45, K = 0.55;
  const pos = (a, t) => {
    const r = lerp(r0, r1, t);
    return [lerp(ax0, ax1, t) + Math.cos(a) * r, lerp(ay0, ay1, t) + Math.sin(a) * r * K];
  };
  const bw = (t) => lerp(30, 21, t);
  const barrels = (ph, ta, tb, alpha) => {
    const bs = [];
    for (let i = 0; i < 4; i++) bs.push(ph + (i * TAU) / 4);
    bs.sort((p, q) => Math.sin(q) - Math.sin(p));
    c.save();
    c.globalAlpha = alpha;
    for (const a of bs) {
      const [x0, y0] = pos(a, ta), [x1, y1] = pos(a, tb);
      cylPart(c, R, x0, y0, bw(ta), x1, y1, bw(tb), PAL.blued, { scratches: 6, scratchDir: -Math.PI / 2, cast: alpha < 1 ? null : [2, 4, 6, 0.5], spec: 0.3, grime: 0.3 });
    }
    c.restore();
  };
  const disc = (t, extra, thick, holes) => {
    const x = lerp(ax0, ax1, t), y = lerp(ay0, ay1, t), r = lerp(r0, r1, t) + extra;
    const side = new Path2D();
    side.ellipse(x, y + thick, r, r * K, 0, 0, Math.PI);
    side.lineTo(x - r, y);
    side.ellipse(x, y, r, r * K, 0, Math.PI, 0, true);
    side.closePath();
    withBox(side, x - r, y - r * K, x + r, y + thick + r * K);
    shade(c, side, cyl(c, x - r, 0, x + r, 0, PAL.steel, 0.28), { R, cast: [3, 6, 10, 0.6], scratches: 8 });
    const face = ell(x, y, r, r * K);
    face.box = [x - r, y - r * K, x + r, y + r * K];
    shade(c, face, lg(c, x - r, y - r * K, x + r, y + r * K, [[0, PAL.gun.l], [0.5, PAL.gun.m], [1, PAL.gun.d]]), { R, scratches: 8, rim: 0.5 });
    if (holes) {
      for (let i = 0; i < 4; i++) {
        const a = holes + (i * TAU) / 4;
        const hx = x + Math.cos(a) * (r - extra), hy = y + Math.sin(a) * (r - extra) * K;
        const h = ell(hx, hy, bw(t) * 0.36, bw(t) * 0.36 * K);
        shade(c, h, '#020203', { R, rim: 0, form: 0, grime: 0, line: 1.5, lineCol: '#a0aab6' });
      }
      const hub = ell(x, y, r * 0.28, r * 0.28 * K);
      shade(c, hub, cyl(c, x - r * 0.3, 0, x + r * 0.3, 0, PAL.brass, 0.3), { R, rim: 0.5 });
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.5;
      screwHead(c, x + Math.cos(a) * (r - 4), y + Math.sin(a) * (r - 4) * K, 1.8, R);
    }
  };
  disc(1, 12, 8, phase);
  if (st.blur) for (let g = 2; g >= 1; g--) barrels(phase - g * 0.32, tm, 0.985, 0.35);
  barrels(phase, tm, 0.985, 1);
  disc(tm, 9, 7, 0);
  if (st.blur) for (let g = 2; g >= 1; g--) barrels(phase - g * 0.32, 0.02, tm, 0.35);
  barrels(phase, 0.02, tm, 1);
  if (st.blur) {
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = k ? 'rgba(255,170,80,0.25)' : 'rgba(220,230,255,0.22)';
      for (let i = 0; i < 3; i++) {
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(320, 190 + i * 30, 34 + i * 6, (34 + i * 6) * 0.5, 0, 0.2, Math.PI - 0.2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  if (st.flash) {
    lightPool(c, 320, 150, 200, '#ffb050', 0.6);
    muzzleFlash(f, 320, 118, 82, 31 + st.flash, FLASH.fire, { petals: 4 + st.flash * 2, squash: 0.6 });
  }
}

function vmRocket(f, R, st) {
  const c = f.c;
  // left hand on the fore-grip, right on the trigger grip
  gauntlet(c, R, 230, 340, 0.92, 0.7, { arm: 200, flip: true });
  // tube
  const x0 = 320, y0 = 420, w0 = 176, x1 = 320, y1 = 150, w1 = 124;
  cylPart(c, R, x0, y0, w0, x1, y1, w1, PAL.olive, { cast: [6, 8, 16, 0.6], scratches: 60, spec: 0.27, grime: 0.55, rimR: 0.35 });
  // paint chips revealing steel
  c.save();
  c.clip(tube(x0, y0, w0, x1, y1, w1));
  for (let i = 0; i < 40; i++) {
    const px = rr(R, 230, 410), py = rr(R, 160, 400);
    c.fillStyle = rgba(PAL.steel.l, rr(R, 0.25, 0.55));
    c.beginPath();
    c.ellipse(px, py, rr(R, 1, 4), rr(R, 0.6, 2), rr(R, 0, 3), 0, TAU);
    c.fill();
  }
  c.restore();
  // bands
  cylBand(c, R, x0, y0, w0, x1, y1, w1, 0.3, 0.36, PAL.iron, { bulge: 0.18 });
  const hzT = 0.8, hzB = 0.88;
  const hzp = cylBand(c, R, x0, y0, w0, x1, y1, w1, hzT, hzB, PAL.iron, { bulge: 0.18, grow: 1.03 });
  hazard(c, hzp, 8, 0.85, 0.9);
  shade(c, hzp, 'rgba(0,0,0,0)', { R, grime: 0.4, scratches: 10, rim: 0.3, form: 0.5 });
  // muzzle flare ring
  const mz = new Path2D();
  mz.ellipse(320, 152, 72, 24, 0, 0, TAU);
  withBox(mz, 248, 128, 392, 176);
  shade(c, mz, cyl(c, 248, 0, 392, 0, PAL.iron, 0.3), { R, cast: [3, 6, 10, 0.6], scratches: 10 });
  const inner = ell(320, 150, 57, 16);
  shade(c, inner, '#050504', { R, rim: 0, form: 0, grime: 0, line: 1.4, lineCol: '#6e735a' });
  if (!st.empty) {
    // warhead inside
    const wh = new Path2D();
    wh.ellipse(320, 152, 36, 11, 0, Math.PI, TAU);
    wh.quadraticCurveTo(320, 172, 284, 152);
    withBox(wh, 284, 141, 356, 166);
    shade(c, wh, cyl(c, 284, 0, 356, 0, PAL.red, 0.3), { R, rim: 0.6, form: 0.4 });
    rivet(c, 320, 150, 5, PAL.steel);
  }
  // stencil text
  c.save();
  c.translate(336, 262);
  c.scale(1, 0.85);
  c.font = 'bold 16px Impact, "Arial Black", sans-serif';
  c.textAlign = 'center';
  c.fillStyle = 'rgba(215,205,170,0.55)';
  c.fillText('HE-88', 0, 0);
  c.font = 'bold 11px Impact, "Arial Black", sans-serif';
  c.fillText('DANGER  EXPLOSIVE', 0, 16);
  c.restore();
  // sight box on the left
  const sb = poly([218, 300, 262, 290, 262, 230, 228, 236]);
  shade(c, sb, lg(c, 218, 0, 262, 0, [[0, PAL.gun.l], [0.5, PAL.gun.m], [1, PAL.gun.d]]), { R, cast: [4, 6, 10, 0.6], scratches: 12 });
  const lens = ell(242, 240, 13, 8);
  shade(c, lens, rg(c, 238, 237, 14, [[0, '#ff6050'], [0.4, '#7a0808'], [1, '#160202']]), { R, rim: 0, grime: 0, line: 2, lineCol: '#111' });
  glowBoth(f, 242, 240, 12, '#ff2020', 0.9, '#ffc0c0', 0.15, 0.6);
  // grip + right hand
  const gp = poly([388, 330, 420, 330, 432, 400, 394, 400]);
  shade(c, gp, lg(c, 388, 0, 432, 0, [[0, PAL.gun.l], [1, PAL.gun.d]]), { R, cast: [4, 6, 10, 0.6] });
  gauntlet(c, R, 420, 370, 0.95, -0.2, { arm: 100, thumb: -1 });
  if (st.flash) {
    lightPool(c, 320, 150, 240, '#ffa040', 0.7);
    muzzleFlash(f, 320, 132, 110, 41 + st.flash, FLASH.fire, { petals: 11, sparks: 16 });
  }
  if (st.smoke) smokeWisps(f, 320, 130, 70, 45 + st.smoke, 0.55);
}

function vmPlasma(f, R, st) {
  const c = f.c;
  const pw = st.flash ? 1.6 : st.power ?? 1;
  gauntlet(c, R, 236, 352, 0.9, 0.62, { arm: 200, flip: true });
  // lower body
  const body = new Path2D();
  body.moveTo(250, 400);
  body.lineTo(262, 270);
  body.lineTo(286, 236);
  body.lineTo(354, 236);
  body.lineTo(378, 270);
  body.lineTo(390, 400);
  body.closePath();
  withBox(body, 250, 236, 390, 400);
  shade(c, body, lg(c, 250, 0, 390, 0, [[0, '#5d6670'], [0.15, '#9aa4ae'], [0.35, '#3a4048'], [0.75, '#1c2026'], [1, '#0a0c0e']]), { R, cast: [5, 8, 14, 0.6], scratches: 30, rimR: 0.45 });
  // barrel: dark steel cylinder wrapped by copper coils
  const bx0 = 320, by0 = 262, bw0 = 70, bx1 = 320, by1 = 132, bw1 = 46;
  cylPart(c, R, bx0, by0, bw0, bx1, by1, bw1, PAL.gun, { cast: [4, 8, 12, 0.6], scratches: 20, scratchDir: -Math.PI / 2, spec: 0.28 });
  // core slot on top of the barrel
  const ch = poly([310, 258, 330, 258, 326, 140, 314, 140]);
  shade(c, ch, '#04080f', { R, rim: 0, form: 0, grime: 0, line: 1 });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(ch);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = lg(ctx, 310, 0, 330, 0, [[0, 'rgba(20,80,255,0)'], [0.3, rgba('#2a8cff', Math.min(1, 0.8 * pw))], [0.5, rgba('#e0f8ff', Math.min(1, 0.95 * pw))], [0.7, rgba('#2a8cff', Math.min(1, 0.8 * pw))], [1, 'rgba(20,80,255,0)']]);
    ctx.fillRect(300, 136, 40, 126);
    const RR = rng(77 + (st.flash || 0));
    for (let i = 0; i < 12; i++) {
      const y = rr(RR, 142, 256);
      ctx.fillStyle = `rgba(220,245,255,${rr(RR, 0.25, 0.7)})`;
      ctx.fillRect(312, y, 16, rr(RR, 1, 3));
    }
    ctx.restore();
  }
  // coils
  for (let i = 0; i < 4; i++) {
    const ta = 0.1 + i * 0.22, tb = ta + 0.11;
    const band = cylBand(c, R, bx0, by0, bw0, bx1, by1, bw1, ta, tb, PAL.copper, { grow: 1.2, bulge: 0.25, scratches: 4 });
    c.save();
    c.clip(band);
    const ya = lerp(by0, by1, ta), yb = lerp(by0, by1, tb), wv = lerp(bw0, bw1, (ta + tb) / 2) * 0.62;
    for (let y = yb - 6; y < ya + 6; y += 2.2) {
      c.strokeStyle = 'rgba(30,8,0,0.55)';
      c.lineWidth = 0.9;
      c.beginPath();
      c.moveTo(320 - wv, y);
      c.quadraticCurveTo(320, y + wv * 0.5, 320 + wv, y);
      c.stroke();
    }
    c.restore();
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const yy = lerp(by0, by1, ta) - 1, w = lerp(bw0, bw1, ta) * 0.6;
      ctx.strokeStyle = rgba('#3aa8ff', (k ? 1 : 0.7) * Math.min(1, pw));
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(320 - w, yy);
      ctx.quadraticCurveTo(320, yy + w * 0.5, 320 + w, yy);
      ctx.stroke();
      ctx.strokeStyle = rgba('#effcff', (k ? 1 : 0.8) * Math.min(1, pw));
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();
    }
  }
  glowBoth(f, 320, 196, 90, '#2a7cff', 0.25 * pw, '#8fd8ff', 0.02, 0.4);
  // emitter ring + prongs
  const em = new Path2D();
  em.ellipse(320, 132, 30, 11, 0, 0, TAU);
  withBox(em, 290, 121, 350, 143);
  shade(c, em, cyl(c, 290, 0, 350, 0, PAL.steel, 0.3), { R, cast: [2, 4, 6, 0.6], rim: 0.6 });
  const emIn = ell(320, 131, 21, 7);
  shade(c, emIn, '#06101e', { R, rim: 0, form: 0, grime: 0 });
  for (const sx of [-1, 1]) {
    const pr = poly([320 + sx * 22, 138, 320 + sx * 32, 136, 320 + sx * 22, 98, 320 + sx * 16, 104]);
    shade(c, pr, lg(c, 300, 0, 340, 0, [[0, '#8a96a2'], [0.5, '#3a424c'], [1, '#101318']]), { R, cast: [2, 4, 6, 0.6], rim: 0.6 });
  }
  glowBoth(f, 320, 128, 24 * pw, '#2a8cff', 0.9, '#ffffff', 0.18, 0.6);
  // energy cell canister on the right side
  const cell = rrect(366, 268, 26, 74, 10);
  shade(c, cell, lg(c, 366, 0, 392, 0, [[0, '#0a1a2a'], [0.4, '#1a5a9a'], [1, '#040a12']]), { R, cast: [3, 6, 8, 0.6], rim: 0.5, grime: 0.1 });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(cell);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = lg(ctx, 366, 0, 392, 0, [[0, 'rgba(30,120,255,0)'], [0.45, rgba('#5ac8ff', 0.85)], [0.6, rgba('#e8fcff', 0.9)], [1, 'rgba(30,120,255,0)']]);
    ctx.fillRect(366, 280 + (1 - Math.min(1, pw)) * 20, 26, 60);
    ctx.restore();
  }
  for (const y of [266, 340]) {
    const cap = rrect(362, y - 4, 34, 10, 3);
    shade(c, cap, cyl(c, 362, 0, 396, 0, PAL.steel, 0.3), { R, cast: [2, 3, 5, 0.6] });
  }
  // armour panels with white paint and markings
  const pnl = poly([262, 300, 300, 290, 296, 380, 256, 392]);
  shade(c, pnl, lg(c, 256, 290, 300, 392, [[0, '#d8dcd4'], [0.5, '#9aa098'], [1, '#4a4e4a']]), { R, cast: [2, 4, 6, 0.6], scratches: 24, grime: 0.55 });
  c.save();
  c.clip(pnl);
  c.fillStyle = 'rgba(20,24,30,0.8)';
  c.font = 'bold 13px Impact, "Arial Black", sans-serif';
  c.translate(278, 340);
  c.rotate(-1.45);
  c.fillText('PX-9', -16, 0);
  c.restore();
  for (const [x, y] of [[266, 304], [292, 298], [290, 372], [262, 382]]) screwHead(c, x, y, 2.4, R);
  // right hand on grip
  gauntlet(c, R, 360, 392, 0.95, -0.18, { arm: 70, thumb: -1 });
  if (st.flash) {
    lightPool(c, 320, 150, 220, '#60b0ff', 0.7);
    muzzleFlash(f, 320, 108, 76, 51 + st.flash, FLASH.blue, { petals: 7, sparks: 14 });
  }
}

function vmLightning(f, R, st) {
  const c = f.c;
  gauntlet(c, R, 224, 360, 0.9, 0.6, { arm: 200, flip: true });
  // wooden stock / body
  const body = new Path2D();
  body.moveTo(262, 400);
  body.lineTo(270, 300);
  body.quadraticCurveTo(320, 280, 370, 300);
  body.lineTo(378, 400);
  body.closePath();
  withBox(body, 262, 280, 378, 400);
  woodPart(c, R, body, -Math.PI / 2, DWOOD, { cast: [5, 8, 14, 0.6] });
  // brass frame rails
  for (const sx of [-1, 1]) {
    const rail = tube(320 + sx * 46, 400, 12, 320 + sx * 30, 170, 8);
    shade(c, rail, cyl(c, 320 + sx * 46 - 6, 0, 320 + sx * 46 + 6, 0, PAL.brass, 0.3), { R, cast: [3, 5, 8, 0.6], scratches: 8, rim: 0.6 });
  }
  // copper coil winding along the barrel
  const x0 = 320, y0 = 300, w0 = 62, x1 = 320, y1 = 175, w1 = 38;
  cylPart(c, R, x0, y0, w0, x1, y1, w1, PAL.copper, { cast: [3, 6, 10, 0.6], spec: 0.3 });
  c.save();
  c.clip(tube(x0, y0, w0, x1, y1, w1));
  for (let i = 0; i < 46; i++) {
    const t = i / 46, y = lerp(y0, y1, t), w = lerp(w0, w1, t) / 2;
    c.strokeStyle = 'rgba(30,8,0,0.65)';
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(320 - w, y);
    c.quadraticCurveTo(320, y + w * 0.35, 320 + w, y);
    c.stroke();
    c.strokeStyle = 'rgba(255,200,150,0.35)';
    c.lineWidth = 0.7;
    c.beginPath();
    c.moveTo(320 - w, y - 1.2);
    c.quadraticCurveTo(320, y + w * 0.35 - 1.2, 320 + w * 0.2, y - 0.5);
    c.stroke();
  }
  c.restore();
  // brass collars
  cylBand(c, R, x0, y0, w0, x1, y1, w1, -0.02, 0.07, PAL.brass, { grow: 1.25 });
  cylBand(c, R, x0, y0, w0, x1, y1, w1, 0.48, 0.54, PAL.brass, { grow: 1.2 });
  cylBand(c, R, x0, y0, w0, x1, y1, w1, 0.95, 1.03, PAL.brass, { grow: 1.3 });
  // glass vacuum tube on top of the stock
  const gl = rrect(300, 312, 40, 62, 18);
  shade(c, gl, rg(c, 320, 344, 36, [[0, 'rgba(120,160,255,0.55)'], [1, 'rgba(20,30,60,0.75)']]), { R, rim: 0.2, grime: 0, grain: 0, form: 0.1, line: 1.2, lineCol: 'rgba(200,220,255,0.6)' });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    if (k) f.lit = true;
    const RR = rng(91 + (st.flash || 0) * 7 + (st.frame || 0));
    ctx.save();
    ctx.clip(gl);
    bolt(ctx, 320, 322, 320, 366, RR, { col: '#9a7cff', w: 1.3, disp: 16, forks: 3, a: k ? 1 : 0.7 });
    ctx.restore();
    glow(ctx, 320, 344, 30, '#7a6cff', k ? 0.6 : 0.35, '#e8e0ff', 0.1);
  }
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.strokeStyle = 'rgba(255,255,255,0.55)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(306, 330);
  c.quadraticCurveTo(304, 344, 307, 360);
  c.stroke();
  c.restore();
  const capT = rrect(296, 306, 48, 10, 3);
  shade(c, capT, cyl(c, 296, 0, 344, 0, PAL.brass, 0.3), { R, cast: [2, 3, 5, 0.6] });
  const capB = rrect(296, 370, 48, 10, 3);
  shade(c, capB, cyl(c, 296, 0, 344, 0, PAL.brass, 0.3), { R, cast: [2, 3, 5, 0.6] });
  // prongs
  const tips = [];
  for (const [sx, h] of [[-1, 0], [1, 0], [0, 1]]) {
    const bx = 320 + sx * 16, by = 182 - h * 4;
    const tx = 320 + sx * 40, ty = 128 - h * 18;
    const pr = tube(bx, by, 9, tx, ty, 5);
    shade(c, pr, cyl(c, bx - 6, 0, bx + 6, 0, PAL.copper, 0.3), { R, cast: [2, 4, 6, 0.6], rim: 0.6 });
    const ball = ell(tx, ty, 8, 8);
    shade(c, ball, rg(c, tx - 3, ty - 3, 9, [[0, PAL.brass.s], [0.3, PAL.brass.l], [1, PAL.brass.d]]), { R, rim: 0.3, form: 0, grime: 0.1 });
    tips.push([tx, ty]);
  }
  // arcs between prongs
  const fr = st.frame || 0;
  const RA = rng(301 + fr * 13 + (st.flash || 0) * 5);
  const arcA = st.flash ? 1.3 : 0.85;
  for (let i = 0; i < 3; i++) {
    const a = tips[i], b = tips[(i + 1) % 3];
    boltBoth(f, a[0], a[1], b[0], b[1], RA, { col: '#8ab0ff', w: 1.4 * arcA, disp: 22, forks: 1, a: arcA });
  }
  for (const t of tips) glowBoth(f, t[0], t[1], 20 * arcA, '#6a8cff', 0.8, '#ffffff', 0.15, 0.6);
  // pressure gauge
  const gx = 386, gy = 316;
  const gg = ell(gx, gy, 18, 18);
  shade(c, gg, cyl(c, gx - 18, 0, gx + 18, 0, PAL.brass, 0.3), { R, cast: [3, 5, 8, 0.6] });
  const face = ell(gx, gy, 13, 13);
  shade(c, face, rg(c, gx - 4, gy - 4, 14, [[0, '#f4ead0'], [1, '#a89a78']]), { R, rim: 0, grime: 0.4, form: 0.2 });
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * 0.75 + (i / 8) * Math.PI * 1.5;
    line(c, gx + Math.cos(a) * 9, gy + Math.sin(a) * 9, gx + Math.cos(a) * 12, gy + Math.sin(a) * 12, '#2a2010', 1);
  }
  const na = Math.PI * 0.75 + (st.flash ? 1.35 : 0.9) * Math.PI;
  line(c, gx, gy, gx + Math.cos(na) * 11, gy + Math.sin(na) * 11, '#a01010', 1.6);
  rivet(c, gx, gy, 2, PAL.brass);
  gauntlet(c, R, 384, 392, 0.95, -0.2, { arm: 70, thumb: -1 });
  if (st.flash) {
    lightPool(c, 320, 140, 260, '#8ab0ff', 0.75);
    const RB = rng(401 + st.flash * 17);
    for (let i = 0; i < 3; i++) {
      boltBoth(f, tips[i][0], tips[i][1], 320 + rr(RB, -40, 40), rr(RB, -20, 30), RB, { col: '#9ab8ff', w: 3, disp: 60, forks: 4 });
    }
    boltBoth(f, 320, 120, 320 + rr(RB, -20, 20), -10, RB, { col: '#c0d0ff', w: 4.5, disp: 70, forks: 5 });
    glowBoth(f, 320, 120, 90, '#5a7cff', 0.9, '#ffffff', 0.08, 0.6);
  }
}

function vmCannon(f, R, st) {
  const c = f.c;
  const pw = st.flash ? 1.5 : st.power ?? 1;
  // hands
  gauntlet(c, R, 168, 350, 1.0, 0.7, { arm: 180, flip: true, thumb: 1 });
  gauntlet(c, R, 472, 350, 1.0, -0.7, { arm: 180, thumb: 1 });
  // massive body
  const body = new Path2D();
  body.moveTo(186, 400);
  body.lineTo(204, 268);
  body.quadraticCurveTo(320, 226, 436, 268);
  body.lineTo(454, 400);
  body.closePath();
  withBox(body, 186, 226, 454, 400);
  shade(c, body, cyl(c, 186, 0, 454, 0, PAL.iron, 0.26), { R, cast: [6, 10, 18, 0.65], scratches: 50, grime: 0.55, rimR: 0.45 });
  // armour plates w/ rivets
  for (const sx of [-1, 1]) {
    const p = poly(sx < 0 ? [196, 392, 212, 284, 262, 268, 258, 400] : [444, 392, 428, 284, 378, 268, 382, 400]);
    shade(c, p, plate(c, p.box[0], p.box[1], p.box[2], p.box[3], PAL.iron), { R, cast: [3, 5, 8, 0.6], scratches: 20, grime: 0.5 });
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      rivet(c, sx < 0 ? lerp(204, 216, t) + 4 : lerp(436, 424, t) - 4, lerp(388, 290, t), 3, PAL.iron);
    }
  }
  // core housing (cage) on top
  const x0 = 320, y0 = 330, w0 = 150, x1 = 320, y1 = 170, w1 = 96;
  const shell = cylPart(c, R, x0, y0, w0, x1, y1, w1, PAL.iron, { cast: [5, 8, 14, 0.6], scratches: 30, grime: 0.5 });
  // windows to the green core
  const win = [];
  for (let i = 0; i < 4; i++) {
    const ta = 0.12 + i * 0.2, tb = ta + 0.13;
    const ya = lerp(y0, y1, ta), yb = lerp(y0, y1, tb);
    const wa = lerp(w0, w1, ta) * 0.36, wb = lerp(w0, w1, tb) * 0.36;
    const p = new Path2D();
    p.moveTo(320 - wa, ya);
    p.quadraticCurveTo(320, ya + wa * 0.42, 320 + wa, ya);
    p.lineTo(320 + wb, yb);
    p.quadraticCurveTo(320, yb + wb * 0.42, 320 - wb, yb);
    p.closePath();
    withBox(p, 320 - wa, yb, 320 + wa, ya + wa * 0.42);
    win.push(p);
  }
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    if (k) f.lit = true;
    for (const p of win) {
      ctx.save();
      ctx.clip(p);
      const b = p.box;
      ctx.fillStyle = lg(ctx, b[0], 0, b[2], 0, [[0, '#062a08'], [0.3, rgba('#2aff3a', Math.min(1, 0.85 * pw))], [0.5, rgba('#eaffd8', Math.min(1, pw))], [0.7, rgba('#2aff3a', Math.min(1, 0.85 * pw))], [1, '#062a08']]);
      ctx.fillRect(b[0], b[1] - 10, b[2] - b[0], b[3] - b[1] + 20);
      // swirling plasma
      const RR = rng(600 + (st.frame || 0) * 3 + (st.flash || 0));
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = `rgba(220,255,200,${rr(RR, 0.15, 0.5)})`;
        ctx.lineWidth = rr(RR, 0.8, 2);
        ctx.beginPath();
        const yy = rr(RR, b[1], b[3]);
        ctx.moveTo(b[0], yy);
        ctx.bezierCurveTo(b[0] + 20, yy - 10, b[2] - 20, yy + 10, b[2], yy + rr(RR, -6, 6));
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  for (const p of win) {
    c.save();
    c.strokeStyle = 'rgba(0,0,0,0.85)';
    c.lineWidth = 2;
    c.stroke(p);
    c.restore();
    crescent(c, p, -3, -3, '#000', 0.5);
  }
  // heavy ribs between windows
  for (let i = 0; i <= 4; i++) {
    const t = 0.1 + i * 0.2;
    cylBand(c, R, x0, y0, w0, x1, y1, w1, t - 0.035, t + 0.015, PAL.iron, { grow: 1.08, bulge: 0.2, scratches: 8 });
  }
  glowBoth(f, 320, 250, 90 * pw, '#20ff40', 0.35, '#c8ffb0', 0.02, 0.4);
  // muzzle
  const mz = new Path2D();
  mz.ellipse(320, 172, 62, 24, 0, 0, TAU);
  withBox(mz, 258, 148, 382, 196);
  shade(c, mz, cyl(c, 258, 0, 382, 0, PAL.iron, 0.3), { R, cast: [3, 6, 10, 0.6], scratches: 14 });
  // heavy claw prongs around the muzzle
  for (const [ang, L] of [[Math.PI * 1.08, 1], [Math.PI * 1.92, 1], [Math.PI * 1.32, 0.8], [Math.PI * 1.68, 0.8]]) {
    const bx = 320 + Math.cos(ang) * 56, by = 172 + Math.sin(ang) * 20;
    const sx = Math.sign(Math.cos(ang));
    c.save();
    c.translate(bx, by);
    c.scale(sx, 1);
    const cl = new Path2D();
    cl.moveTo(-10, 6);
    cl.quadraticCurveTo(-3, -32 * L, -9, -64 * L);
    cl.quadraticCurveTo(18, -34 * L, 10, 6);
    cl.closePath();
    withBox(cl, -10, -64 * L, 14, 6);
    shade(c, cl, lg(c, -10, 0, 12, 0, [[0, PAL.steel.d], [0.3, PAL.steel.l], [0.5, PAL.steel.s], [0.75, PAL.steel.m], [1, PAL.steel.d]]), { R, cast: [3, 5, 8, 0.6], rim: 0.5, scratches: 6 });
    c.restore();
    rivet(c, bx, by - 2, 3, PAL.brass);
  }
  const bore = ell(320, 170, 44, 15);
  shade(c, bore, '#020402', { R, rim: 0, form: 0, grime: 0, line: 1.5, lineCol: '#444' });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(bore);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rg(ctx, 320, 170, 44, [[0, '#f0ffe0'], [0.3, rgba('#40ff40', Math.min(1, 0.9 * pw))], [1, 'rgba(0,80,0,0)']]);
    ctx.fillRect(270, 150, 100, 40);
    ctx.restore();
  }
  glowBoth(f, 320, 170, 54 * pw, '#30ff40', 0.7, '#ffffff', 0.08, 0.5);
  // side vents (green slits)
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const vx = 320 + sx * 92 + sx * i * 4, vy = 300 + i * 16;
      const v = rrect(vx - 14, vy, 28, 5, 2.5);
      shade(c, v, '#020402', { R, rim: 0, form: 0, grime: 0, line: 1 });
      for (const k of [0, 1]) {
        const ctx = k ? E(f) : c;
        ctx.save();
        ctx.clip(v);
        ctx.fillStyle = rgba('#40ff40', (k ? 0.9 : 0.6) * Math.min(1, pw));
        ctx.fillRect(vx - 14, vy + 1, 28, 3);
        ctx.restore();
      }
    }
  }
  // ribbed coolant hoses
  for (const sx of [-1, 1]) {
    const pts = [];
    for (let t = 0; t <= 1.001; t += 0.05) {
      const x = 320 + sx * lerp(118, 66, t) + sx * Math.sin(t * Math.PI) * 26, y = lerp(398, 300, t);
      pts.push([x, y]);
    }
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = pts[i];
      const seg = ell(x, y, 10, 6);
      shade(c, seg, cyl(c, x - 10, 0, x + 10, 0, PAL.gun, 0.3), { R, rim: 0.4, form: 0.2, line: 0.8, grime: 0.2, grain: 0, dark: 0.2 });
    }
  }
  // skull emblem plate
  const em = rrect(300, 344, 40, 30, 5);
  shade(c, em, plate(c, 300, 344, 340, 374, PAL.brass), { R, cast: [2, 4, 6, 0.6], rim: 0.6, scratches: 6 });
  c.save();
  c.fillStyle = 'rgba(40,20,0,0.85)';
  c.beginPath();
  c.ellipse(320, 356, 9, 8, 0, 0, TAU);
  c.fill();
  c.fillRect(315, 361, 10, 7);
  c.fillStyle = PAL.brass.l;
  c.beginPath();
  c.arc(316.5, 356, 2.4, 0, TAU);
  c.arc(323.5, 356, 2.4, 0, TAU);
  c.fill();
  c.restore();
  if (st.flash) {
    lightPool(c, 320, 170, 300, '#60ff60', 0.8);
    muzzleFlash(f, 320, 150, 130, 71 + st.flash, FLASH.green, { petals: 12, sparks: 20 });
    glowBoth(f, 320, 150, 220, '#20ff40', 0.6, '#ffffff', 0.05, 0.5);
  }
}

const WEAPON_DRAW = {
  knife: vmKnife,
  pistol: vmPistol,
  shotgun: vmShotgun,
  chaingun: vmChaingun,
  rocket: vmRocket,
  plasma: vmPlasma,
  lightning: vmLightning,
  cannon: vmCannon,
};
// Frame sequences. b = base state (rendered once per distinct state and cached),
// k = kick transform [dx, dy, rot] about the bottom centre, flash/smoke = overlays,
// em = emissive intensity multiplier.
const WEAPON_SEQ = {
  knife: { idle: { b: { pose: 0 } }, fire: [{ b: { pose: 1 } }, { b: { pose: 2 }, k: [0, 10, 0] }, { b: { pose: 3 }, k: [0, 20, 0] }] },
  pistol: { idle: { b: {} }, fire: [{ b: {}, flash: 1, k: [0, -6, -0.02] }, { b: {}, smoke: 1, k: [0, 16, 0.03] }, { b: {}, smoke: 2, k: [0, 6, 0.012] }] },
  shotgun: {
    idle: { b: {} },
    fire: [{ b: {}, flash: 1, k: [0, -4, -0.02] }, { b: {}, smoke: 1, k: [0, 26, 0.05] }, { b: { pump: 1 }, k: [0, 10, 0.02] }],
    reload: [{ b: { pump: 1 }, k: [0, 12, 0.02] }, { b: { pump: 0.5 }, k: [0, 6, 0.01] }],
  },
  chaingun: { idle: { b: { spin: 0.3 } }, fire: [{ b: { spin: 0.7, blur: 1 }, flash: 1, k: [0, -4, 0] }, { b: { spin: 1.1, blur: 1 }, flash: 2, k: [2, 4, 0.006] }, { b: { spin: 1.5, blur: 1 }, k: [-2, 2, -0.004] }] },
  rocket: { idle: { b: {} }, fire: [{ b: { empty: 1 }, flash: 1, k: [0, -8, -0.02] }, { b: { empty: 1 }, smoke: 1, k: [0, 34, 0.06] }, { b: {}, smoke: 2, k: [0, 14, 0.02] }] },
  plasma: { idle: { b: {} }, fire: [{ b: {}, flash: 1, em: 1.4, k: [0, -4, -0.01] }, { b: {}, em: 0.45, k: [0, 10, 0.02] }, { b: {}, em: 0.75, k: [0, 4, 0.008] }] },
  lightning: { idle: { b: { frame: 0 } }, fire: [{ b: { flash: 1, frame: 1 }, k: [0, -3, 0] }, { b: { flash: 2, frame: 2 }, k: [2, 2, 0.008] }, { b: { frame: 3 }, k: [0, 3, 0] }] },
  cannon: { idle: { b: {} }, fire: [{ b: {}, flash: 1, em: 1.4, k: [0, -6, 0] }, { b: {}, em: 0.35, k: [0, 40, 0.03] }, { b: {}, em: 0.6, k: [0, 18, 0.01] }] },
};
// muzzle overlays in weapon space: flashes [x, y, size, palette, opts], light pool, smoke, extra glow
const VM_FX = {
  pistol: { flash: [[320, 128, 64, 'fire', {}]], light: [320, 150, 170, '#ffb050', 0.55], smoke: [320, 118, 26] },
  shotgun: { flash: [[305, 108, 72, 'fire', { petals: 8 }], [335, 108, 72, 'fire', { petals: 8 }]], light: [320, 150, 220, '#ffb050', 0.6], smoke: [320, 100, 40] },
  chaingun: { flash: [[320, 112, 82, 'fire', { petals: 6, squash: 0.6 }]], light: [320, 150, 200, '#ffb050', 0.6] },
  rocket: { flash: [[320, 132, 110, 'fire', { petals: 11, sparks: 16 }]], light: [320, 150, 240, '#ffa040', 0.7], smoke: [320, 130, 70] },
  plasma: { flash: [[320, 108, 76, 'blue', { petals: 7, sparks: 14 }]], light: [320, 150, 220, '#60b0ff', 0.7] },
  cannon: { flash: [[320, 150, 130, 'green', { petals: 12, sparks: 20 }]], light: [320, 170, 300, '#60ff60', 0.8], glow: [320, 150, 220, '#20ff40', 0.6] },
};
const WEAPON_DY = { pistol: 50, knife: 10 };
const WEAPON_SCALE = { pistol: 1.3, knife: 1.05, plasma: 1.08, lightning: 1.08 };

function weaponSpace(ctx, id) {
  const sc = WEAPON_SCALE[id] || 1;
  ctx.translate(320, 420 + (WEAPON_DY[id] || 0));
  ctx.scale(sc, sc);
  ctx.translate(-320, -420);
}
function renderBase(id, st, q) {
  const f = newF(640, 400, q);
  const R = rng(hashStr('vm_' + id));
  weaponSpace(f.c, id);
  weaponSpace(f.e, id);
  WEAPON_DRAW[id](f, R, st);
  return f;
}
export const WEAPON_IDS = ['knife', 'pistol', 'shotgun', 'chaingun', 'rocket', 'plasma', 'lightning', 'cannon'];

export function makeWeaponFrames(id, quality = 1) {
  if (!WEAPON_DRAW[id]) throw new Error('unknown weapon ' + id);
  const q = quality;
  const seq = WEAPON_SEQ[id];
  const fx = VM_FX[id] || {};
  const bases = new Map();
  const base = (st) => {
    const key = JSON.stringify(st);
    if (!bases.has(key)) bases.set(key, renderBase(id, st, q));
    return bases.get(key);
  };
  const frame = (d) => {
    const b = base(d.b);
    const f = newF(640, 400, q);
    const [dx, dy, rot] = d.k || [0, 0, 0];
    for (const ctx of [f.c, f.e]) {
      ctx.translate(320 + dx, 420 + dy);
      ctx.rotate(rot);
      ctx.translate(-320, -420);
    }
    f.c.drawImage(b.color, 0, 0, 640, 400);
    const em = d.em ?? 1;
    f.e.globalAlpha = Math.min(1, em);
    f.e.drawImage(b.emissive, 0, 0, 640, 400);
    if (em > 1) {
      f.e.globalCompositeOperation = 'lighter';
      f.e.globalAlpha = em - 1;
      f.e.drawImage(b.emissive, 0, 0, 640, 400);
      f.c.save();
      f.c.globalCompositeOperation = 'lighter';
      f.c.globalAlpha = (em - 1) * 0.5;
      f.c.drawImage(b.emissive, 0, 0, 640, 400);
      f.c.restore();
    }
    f.e.globalAlpha = 1;
    f.e.globalCompositeOperation = 'source-over';
    f.lit = true;
    weaponSpace(f.c, id);
    weaponSpace(f.e, id);
    if (d.flash && fx.flash) {
      const L = fx.light;
      lightPool(f.c, L[0], L[1], L[2], L[3], L[4]);
      for (const m of fx.flash) muzzleFlash(f, m[0], m[1], m[2], hashStr(id) + d.flash * 7 + m[0], FLASH[m[3]], m[4]);
      if (fx.glow) glowBoth(f, fx.glow[0], fx.glow[1], fx.glow[2], fx.glow[3], fx.glow[4], '#ffffff', 0.05, 0.5);
    }
    if (d.smoke && fx.smoke) smokeWisps(f, fx.smoke[0], fx.smoke[1], fx.smoke[2], hashStr(id) + d.smoke, 0.5 / d.smoke);
    return outF(f, true);
  };
  const out = { idle: frame(seq.idle), fire: seq.fire.map(frame) };
  if (seq.reload) out.reload = seq.reload.map(frame);
  return out;
}

/* ------------------------------------------------------------------------ */
/* Weapon side views (256 x 96 local box, muzzle to the right)              */
/* used for world pickups and HUD silhouettes                               */
/* ------------------------------------------------------------------------ */

function sidePistol(f, R) {
  const c = f.c;
  // grip
  const gp = poly([78, 46, 112, 46, 104, 92, 70, 94, 62, 90]);
  woodPart(c, R, gp, 1.75, DWOOD, { cast: [2, 3, 5, 0.5], lines: 18 });
  c.save();
  c.clip(gp);
  for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) {
    c.fillStyle = 'rgba(0,0,0,0.35)';
    c.beginPath();
    c.arc(78 + j * 7 - i * 1.4, 54 + i * 6, 1.6, 0, TAU);
    c.fill();
  }
  c.restore();
  rivet(c, 87, 70, 2.6, PAL.brass);
  // frame + trigger guard
  const fr = poly([66, 40, 176, 40, 176, 52, 120, 52, 118, 64, 108, 66, 104, 52, 70, 52]);
  shade(c, fr, plate(c, 66, 40, 176, 66, PAL.gun), { R, cast: [2, 3, 5, 0.5], scratches: 8 });
  const tg = new Path2D();
  tg.moveTo(108, 52);
  tg.quadraticCurveTo(110, 70, 130, 66);
  tg.lineTo(134, 52);
  tg.lineTo(130, 52);
  tg.quadraticCurveTo(126, 62, 113, 60);
  tg.lineTo(112, 52);
  tg.closePath();
  withBox(tg, 108, 52, 134, 70);
  shade(c, tg, PAL.gun.m, { R, form: 0.3, rim: 0.4 });
  line(c, 118, 52, 121, 60, '#888', 2);
  // slide
  const sl = poly([62, 22, 200, 22, 204, 26, 204, 42, 62, 42, 58, 36]);
  shade(c, sl, lg(c, 0, 22, 0, 42, [[0, PAL.blued.s], [0.15, PAL.blued.l], [0.5, PAL.blued.m], [1, PAL.blued.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 16, scratchDir: 0 });
  for (let i = 0; i < 8; i++) line(c, 68 + i * 4, 25, 68 + i * 4, 40, 'rgba(0,0,0,0.6)', 1.2);
  const port = rrect(124, 25, 26, 8, 2);
  shade(c, port, '#050607', { R, rim: 0, form: 0, grime: 0 });
  const inl = rrect(156, 28, 30, 10, 2);
  shade(c, inl, plate(c, 156, 28, 186, 38, PAL.brass), { R, rim: 0.5, form: 0.2 });
  scrollwork(c, R, 157, 28, 28, 10, 'rgba(50,25,0,0.7)', 0.6);
  // compensator
  const cp = rrect(200, 22, 26, 20, 3);
  shade(c, cp, lg(c, 0, 22, 0, 42, [[0, PAL.steel.s], [0.3, PAL.steel.l], [1, PAL.steel.d]]), { R, cast: [2, 3, 5, 0.6] });
  for (let i = 0; i < 3; i++) c.fillRect(204 + i * 7, 24, 3, 6);
  // sights + hammer
  shade(c, rrect(218, 16, 5, 7, 1), PAL.gun.m, { R, form: 0.2 });
  shade(c, rrect(66, 16, 10, 7, 1), PAL.gun.m, { R, form: 0.2 });
  const hm = poly([56, 26, 64, 24, 64, 36, 56, 34, 50, 22]);
  shade(c, hm, PAL.steel.m, { R, form: 0.3 });
  glowBoth(f, 220, 17, 3, '#40ff70', 0.8, '#eaffea', 0.3, 0.8);
}

function sideShotgun(f, R) {
  const c = f.c;
  // stock
  const st = new Path2D();
  st.moveTo(4, 62);
  st.lineTo(10, 86);
  st.quadraticCurveTo(40, 72, 70, 56);
  st.lineTo(74, 40);
  st.quadraticCurveTo(40, 44, 4, 62);
  st.closePath();
  withBox(st, 4, 40, 74, 86);
  woodPart(c, R, st, -0.4, WOOD, { cast: [2, 3, 5, 0.5], lines: 26 });
  const bp = poly([2, 60, 8, 58, 14, 86, 8, 88]);
  shade(c, bp, PAL.iron.m, { R, form: 0.3 });
  // receiver
  const rc = poly([68, 34, 110, 34, 112, 58, 76, 60, 68, 54]);
  shade(c, rc, plate(c, 68, 34, 112, 60, PAL.gun), { R, cast: [2, 3, 5, 0.5], scratches: 10 });
  const pl = rrect(76, 38, 28, 16, 2);
  shade(c, pl, plate(c, 76, 38, 104, 54, PAL.brass), { R, rim: 0.5, form: 0.2 });
  scrollwork(c, R, 77, 39, 26, 14, 'rgba(50,25,0,0.75)', 0.7);
  // trigger
  const tg = new Path2D();
  tg.moveTo(84, 58);
  tg.quadraticCurveTo(88, 72, 104, 66);
  tg.lineTo(104, 58);
  withBox(tg, 84, 58, 104, 72);
  c.strokeStyle = PAL.gun.l;
  c.lineWidth = 2.5;
  c.stroke(tg);
  // barrels
  for (const [y, h] of [[28, 9], [37, 9]]) {
    const b = rrect(108, y, 142, h, 3);
    shade(c, b, cyl(c, 0, y, 0, y + h, PAL.blued, 0.3), { R, cast: [2, 3, 5, 0.5], scratches: 10, scratchDir: 0, form: 0.2 });
  }
  shade(c, rrect(244, 27, 8, 20, 2), PAL.steel.m, { R, form: 0.3 });
  rivet(c, 246, 25, 2.2, PAL.brass);
  // pump
  const pm = rrect(150, 44, 58, 16, 6);
  woodPart(c, R, pm, 0, WOOD, { cast: [2, 3, 5, 0.6], lines: 14 });
  for (let i = 0; i < 6; i++) line(c, 156 + i * 9, 46, 156 + i * 9, 58, 'rgba(10,4,0,0.6)', 1.6);
  // shells on side carrier
  for (let i = 0; i < 3; i++) {
    const sh = rrect(34 + i * 10, 50 - i * 5, 8, 14, 2);
    shade(c, sh, cyl(c, 34 + i * 10, 0, 42 + i * 10, 0, PAL.red, 0.3), { R, form: 0.2, rim: 0.3 });
    shade(c, rrect(34 + i * 10, 60 - i * 5, 8, 5, 1), cyl(c, 34 + i * 10, 0, 42 + i * 10, 0, PAL.brass, 0.3), { R, form: 0.2 });
  }
}

function sideChaingun(f, R) {
  const c = f.c;
  // ammo belt hanging
  for (let i = 0; i < 7; i++) {
    const x = 40 + i * 8, y = 74 + Math.sin(i * 0.6) * 4;
    shade(c, rrect(x, y, 6, 16, 2), cyl(c, x, 0, x + 6, 0, PAL.brass, 0.3), { R, form: 0.2, rim: 0.3, line: 0.6 });
    shade(c, ell(x + 3, y + 17, 3, 3), PAL.copper.l, { R, form: 0.2, line: 0.6 });
  }
  // housing drum
  const hs = rrect(22, 22, 92, 58, 10);
  shade(c, hs, cyl(c, 0, 22, 0, 80, PAL.gun, 0.25), { R, cast: [2, 4, 6, 0.5], scratches: 20 });
  c.save();
  c.clip(hs);
  for (let i = 0; i < 9; i++) {
    line(c, 30 + i * 9, 22, 30 + i * 9, 80, 'rgba(0,0,0,0.6)', 2.5);
    line(c, 31.5 + i * 9, 22, 31.5 + i * 9, 80, 'rgba(200,215,235,0.25)', 1);
  }
  c.restore();
  const hz = rrect(36, 60, 40, 12, 2);
  hazard(c, hz, 5, 0.9);
  shade(c, hz, 'rgba(0,0,0,0)', { R, grime: 0.4, form: 0.2 });
  // carry handle
  const hd = new Path2D();
  hd.moveTo(40, 24);
  hd.quadraticCurveTo(66, -2, 96, 24);
  hd.lineTo(90, 24);
  hd.quadraticCurveTo(66, 6, 46, 24);
  hd.closePath();
  withBox(hd, 40, 4, 96, 24);
  shade(c, hd, PAL.steel.m, { R, rim: 0.6, form: 0.3 });
  // barrels
  for (const [y, h, d] of [[30, 9, 0.5], [50, 9, 0.5], [38, 10, 0], [44, 10, 0]]) {
    const b = rrect(112, y, 134, h, 3);
    shade(c, b, cyl(c, 0, y, 0, y + h, d ? PAL.iron : PAL.blued, 0.3), { R, cast: [1, 2, 3, 0.5], scratches: 6, scratchDir: 0, form: 0.2 });
  }
  for (const x of [114, 176, 236]) {
    const cl = rrect(x, 26, 12, 46, 3);
    shade(c, cl, cyl(c, x, 0, x + 12, 0, PAL.steel, 0.3), { R, cast: [2, 3, 4, 0.5], form: 0.2 });
  }
  // grips
  const g = poly([100, 78, 114, 78, 110, 96, 96, 96]);
  shade(c, g, PAL.gun.m, { R, form: 0.3, rim: 0.3 });
}

function sideRocket(f, R) {
  const c = f.c;
  const tb = rrect(8, 26, 236, 34, 8);
  shade(c, tb, cyl(c, 0, 26, 0, 60, PAL.olive, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 30, scratchDir: 0, grime: 0.55 });
  for (const x of [8, 226]) {
    const fl = rrect(x, 22, 18, 42, 4);
    shade(c, fl, cyl(c, 0, 22, 0, 64, PAL.iron, 0.3), { R, cast: [2, 3, 4, 0.5], scratches: 6 });
  }
  const hz = rrect(196, 26, 24, 34, 0);
  hazard(c, hz, 5, 0.85, 0.7);
  shade(c, hz, 'rgba(0,0,0,0)', { R, grime: 0.45, form: 0.4 });
  c.save();
  c.fillStyle = 'rgba(215,205,170,0.6)';
  c.font = 'bold 10px Impact, "Arial Black", sans-serif';
  c.fillText('HE-88 DANGER', 70, 48);
  c.restore();
  // sight
  const sb = poly([96, 26, 132, 26, 130, 10, 100, 10]);
  shade(c, sb, plate(c, 96, 10, 132, 26, PAL.gun), { R, cast: [2, 3, 4, 0.5] });
  shade(c, ell(132, 17, 3, 6), '#ff3020', { R, form: 0, rim: 0 });
  glowBoth(f, 132, 17, 6, '#ff2020', 0.8, '#ffc0c0', 0.2, 0.6);
  // grips
  for (const x of [80, 150]) {
    const g = poly([x, 60, x + 14, 60, x + 10, 86, x - 4, 86]);
    shade(c, g, plate(c, x - 4, 60, x + 14, 86, PAL.gun), { R, form: 0.3, rim: 0.4, cast: [1, 2, 3, 0.5] });
  }
  // warhead peeking out
  const wh = new Path2D();
  wh.moveTo(244, 32);
  wh.quadraticCurveTo(256, 43, 244, 54);
  wh.closePath();
  withBox(wh, 244, 32, 256, 54);
  shade(c, wh, cyl(c, 0, 32, 0, 54, PAL.red, 0.3), { R, form: 0.2 });
}

function sidePlasma(f, R) {
  const c = f.c;
  const body = poly([20, 40, 60, 24, 170, 24, 186, 34, 186, 56, 120, 60, 104, 84, 84, 84, 88, 60, 30, 62, 14, 56]);
  shade(c, body, lg(c, 0, 24, 0, 84, [[0, '#a8b2bc'], [0.2, '#5a646e'], [0.6, '#262c34'], [1, '#0c0e12']]), { R, cast: [2, 4, 6, 0.5], scratches: 20 });
  const pn = poly([30, 42, 70, 30, 110, 30, 104, 52, 34, 54]);
  shade(c, pn, lg(c, 0, 30, 0, 54, [[0, '#e8ece4'], [1, '#8a9088']]), { R, scratches: 14, grime: 0.5 });
  c.save();
  c.fillStyle = 'rgba(20,24,30,0.85)';
  c.font = 'bold 10px Impact, "Arial Black", sans-serif';
  c.fillText('PX-9', 60, 47);
  c.restore();
  // barrel
  const br = rrect(180, 34, 56, 14, 4);
  shade(c, br, cyl(c, 0, 34, 0, 48, PAL.steel, 0.3), { R, cast: [2, 3, 4, 0.5] });
  for (let i = 0; i < 3; i++) {
    const x = 186 + i * 16;
    const ring = rrect(x, 28, 9, 26, 4);
    shade(c, ring, cyl(c, x, 0, x + 9, 0, PAL.copper, 0.3), { R, cast: [1, 2, 3, 0.5], form: 0.2 });
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = rgba('#5ac8ff', k ? 0.95 : 0.7);
      ctx.fillRect(x + 3, 30, 3, 22);
      ctx.restore();
    }
  }
  glowBoth(f, 240, 41, 12, '#2a8cff', 0.9, '#ffffff', 0.2, 0.6);
  // cell
  const cell = rrect(120, 60, 40, 12, 5);
  shade(c, cell, '#103050', { R, form: 0.2 });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(cell);
    ctx.fillStyle = lg(ctx, 0, 60, 0, 72, [[0, 'rgba(40,140,255,0.3)'], [0.5, '#c8f4ff'], [1, 'rgba(40,140,255,0.3)']]);
    ctx.fillRect(124, 60, 32, 12);
    ctx.restore();
  }
  for (const [x, y] of [[40, 52], [100, 34], [170, 30]]) screwHead(c, x, y, 2, R);
}

function sideLightning(f, R) {
  const c = f.c;
  const st = new Path2D();
  st.moveTo(4, 50);
  st.lineTo(8, 80);
  st.quadraticCurveTo(50, 70, 84, 60);
  st.lineTo(84, 36);
  st.quadraticCurveTo(44, 38, 4, 50);
  st.closePath();
  withBox(st, 4, 36, 84, 80);
  woodPart(c, R, st, -0.2, DWOOD, { cast: [2, 3, 5, 0.5], lines: 24 });
  // coil body
  const cb = rrect(80, 30, 110, 30, 8);
  shade(c, cb, cyl(c, 0, 30, 0, 60, PAL.copper, 0.3), { R, cast: [2, 3, 5, 0.5] });
  c.save();
  c.clip(cb);
  for (let x = 82; x < 190; x += 3) {
    line(c, x, 30, x + 2, 60, 'rgba(30,8,0,0.6)', 1.1);
    line(c, x + 1, 30, x + 3, 60, 'rgba(255,200,150,0.25)', 0.6);
  }
  c.restore();
  for (const x of [78, 132, 186]) {
    shade(c, rrect(x, 26, 8, 38, 3), cyl(c, x, 0, x + 8, 0, PAL.brass, 0.3), { R, cast: [1, 2, 3, 0.5], form: 0.2 });
  }
  // glass tube on top
  const gl = rrect(100, 6, 44, 22, 10);
  shade(c, gl, 'rgba(90,110,200,0.45)', { R, rim: 0.2, grime: 0, grain: 0, form: 0.1, line: 1, lineCol: 'rgba(200,220,255,0.6)' });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(gl);
    bolt(ctx, 104, 17, 140, 17, rng(5), { col: '#9a7cff', w: 1, disp: 10, forks: 2, a: k ? 1 : 0.7 });
    ctx.restore();
  }
  // prongs
  for (const [dy, l] of [[-10, 44], [0, 52], [10, 44]]) {
    const pr = tube(190, 45 + dy * 0.6, 5, 190 + l, 45 + dy * 1.8, 3);
    shade(c, pr, PAL.copper.l, { R, form: 0.3, rim: 0.4 });
    shade(c, ell(190 + l, 45 + dy * 1.8, 4, 4), rg(c, 189 + l, 44 + dy * 1.8, 4, [[0, PAL.brass.s], [1, PAL.brass.d]]), { R, form: 0, rim: 0.2 });
  }
  boltBoth(f, 234, 27, 242, 45, rng(9), { col: '#8ab0ff', w: 1, disp: 10, forks: 0 });
  boltBoth(f, 242, 45, 234, 63, rng(10), { col: '#8ab0ff', w: 1, disp: 10, forks: 0 });
  // grip
  const g = poly([96, 58, 112, 58, 106, 88, 90, 88]);
  woodPart(c, R, g, 1.7, DWOOD, { lines: 8 });
}

function sideCannon(f, R) {
  const c = f.c;
  const body = poly([8, 30, 40, 14, 190, 14, 206, 24, 206, 72, 190, 82, 40, 82, 8, 66]);
  shade(c, body, cyl(c, 0, 14, 0, 82, PAL.iron, 0.25), { R, cast: [2, 4, 6, 0.5], scratches: 30, grime: 0.55 });
  for (let i = 0; i < 4; i++) {
    const w = rrect(60 + i * 32, 28, 22, 40, 5);
    shade(c, w, '#031203', { R, rim: 0, form: 0, grime: 0, line: 1.4 });
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.clip(w);
      ctx.fillStyle = lg(ctx, 0, 28, 0, 68, [[0, '#0a4a0a'], [0.5, '#eaffd8'], [1, '#0a4a0a']]);
      ctx.globalAlpha = k ? 1 : 0.85;
      ctx.fillRect(60 + i * 32, 28, 22, 40);
      ctx.restore();
    }
    shade(c, rrect(54 + i * 32, 16, 6, 64, 2), cyl(c, 54 + i * 32, 0, 60 + i * 32, 0, PAL.iron, 0.3), { R, form: 0.2 });
  }
  glowBoth(f, 120, 48, 70, '#20ff40', 0.35, '#c8ffb0', 0.02, 0.4);
  for (let i = 0; i < 7; i++) rivet(c, 16 + i * 28, 20 - (i === 0 ? -6 : 0), 2.4, PAL.iron);
  const mz = rrect(200, 18, 52, 60, 8);
  shade(c, mz, cyl(c, 0, 18, 0, 78, PAL.iron, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 10 });
  for (let i = 0; i < 4; i++) shade(c, rrect(208 + i * 11, 16, 5, 64, 2), PAL.steel.m, { R, form: 0.3 });
  const bore = ell(252, 48, 5, 22);
  shade(c, bore, '#30ff40', { R, form: 0, rim: 0 });
  glowBoth(f, 252, 48, 26, '#30ff40', 0.8, '#ffffff', 0.15, 0.6);
  // grip
  const g = poly([60, 82, 80, 82, 74, 96, 56, 96]);
  shade(c, g, PAL.gun.m, { R, form: 0.3 });
  const em = rrect(16, 38, 26, 22, 3);
  shade(c, em, plate(c, 16, 38, 42, 60, PAL.brass), { R, rim: 0.5, form: 0.2 });
}

const SIDE_DRAW = {
  pistol: sidePistol, shotgun: sideShotgun, chaingun: sideChaingun, rocket: sideRocket,
  plasma: sidePlasma, lightning: sideLightning, cannon: sideCannon,
};
function sideKnife(f, R) {
  const c = f.c;
  const bl = new Path2D();
  bl.moveTo(100, 40);
  bl.bezierCurveTo(160, 36, 210, 40, 250, 48);
  bl.bezierCurveTo(210, 56, 160, 60, 100, 56);
  bl.closePath();
  withBox(bl, 100, 36, 250, 60);
  shade(c, bl, lg(c, 0, 36, 0, 60, [[0, PAL.steel.s], [0.4, PAL.steel.l], [0.5, PAL.steel.d], [0.6, PAL.steel.m], [1, PAL.steel.d]]), { R, cast: [2, 3, 5, 0.5], scratches: 10, scratchDir: 0 });
  const gd = rrect(92, 30, 10, 36, 3);
  shade(c, gd, cyl(c, 92, 0, 102, 0, PAL.brass, 0.3), { R, form: 0.2 });
  const gp = rrect(30, 40, 64, 16, 6);
  woodPart(c, R, gp, 0, DWOOD, { lines: 10 });
  const kd = new Path2D();
  kd.moveTo(30, 56);
  kd.quadraticCurveTo(60, 86, 94, 60);
  kd.lineTo(94, 66);
  kd.quadraticCurveTo(60, 94, 26, 58);
  kd.closePath();
  withBox(kd, 26, 56, 94, 94);
  shade(c, kd, cyl(c, 0, 60, 0, 94, PAL.brass, 0.3), { R, form: 0.2 });
  const pm = poly([30, 42, 14, 48, 30, 54]);
  shade(c, pm, PAL.steel.l, { R, form: 0.2 });
}
SIDE_DRAW.knife = sideKnife;

/* ------------------------------------------------------------------------ */
/* Pickups (128 x 128, resting on the floor, bottom-centre)                 */
/* ------------------------------------------------------------------------ */

function floorShadow(c, x, y, rx, ry, a = 0.55) {
  c.save();
  c.fillStyle = rg(c, x, y, rx, [[0, `rgba(0,0,0,${a})`], [0.6, `rgba(0,0,0,${a * 0.5})`], [1, 'rgba(0,0,0,0)']]);
  c.translate(x, y);
  c.scale(1, ry / rx);
  c.beginPath();
  c.arc(0, 0, rx, 0, TAU);
  c.fill();
  c.restore();
}
function sparkle(f, x, y, s, col = '#fff6c0', a = 1) {
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = a * (k ? 1 : 0.8);
    ctx.fillStyle = rg(ctx, x, y, s, [[0, '#ffffff'], [0.15, col], [1, rgba(col, 0)]]);
    ctx.beginPath();
    ctx.moveTo(x - s, y);
    ctx.quadraticCurveTo(x, y, x, y - s);
    ctx.quadraticCurveTo(x, y, x + s, y);
    ctx.quadraticCurveTo(x, y, x, y + s);
    ctx.quadraticCurveTo(x, y, x - s, y);
    ctx.fill();
    ctx.fillStyle = rg(ctx, x, y, s * 0.35, [[0, '#ffffff'], [1, rgba(col, 0)]]);
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
    ctx.restore();
  }
}

function pickWeapon(f, R, wid) {
  const c = f.c;
  floorShadow(c, 64, 116, 58, 9, 0.6);
  for (const ctx of [f.c, f.e]) {
    ctx.save();
    ctx.translate(64, 112);
    ctx.rotate(-0.08);
    const sc = wid === 'cannon' ? 0.5 : wid === 'pistol' ? 0.42 : 0.48;
    ctx.scale(sc, sc);
    ctx.translate(-128, -92);
  }
  SIDE_DRAW[wid](f, R);
  f.c.restore();
  f.e.restore();
  // pickup glint
  sparkle(f, 30, 80, 7, '#ffe8b0', 0.7);
}

function pickHealthSmall(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 30, 7);
  // glass vial
  const body = new Path2D();
  body.moveTo(50, 50);
  body.lineTo(50, 40);
  body.lineTo(78, 40);
  body.lineTo(78, 50);
  body.bezierCurveTo(98, 60, 100, 82, 96, 100);
  body.quadraticCurveTo(92, 118, 64, 119);
  body.quadraticCurveTo(36, 118, 32, 100);
  body.bezierCurveTo(28, 82, 30, 60, 50, 50);
  body.closePath();
  withBox(body, 28, 40, 100, 119);
  c.save();
  c.fillStyle = 'rgba(40,10,14,0.5)';
  c.fill(body);
  // liquid
  c.clip(body);
  const liq = rg(c, 58, 88, 44, [[0, '#ff5a50'], [0.4, '#c0101a'], [1, '#3a0206']]);
  c.fillStyle = liq;
  c.beginPath();
  c.moveTo(20, 70);
  c.quadraticCurveTo(64, 64, 110, 70);
  c.lineTo(110, 125);
  c.lineTo(20, 125);
  c.fill();
  c.fillStyle = 'rgba(255,170,160,0.5)';
  c.beginPath();
  c.ellipse(64, 69, 33, 4, 0, 0, TAU);
  c.fill();
  // bubbles
  for (let i = 0; i < 9; i++) {
    c.strokeStyle = 'rgba(255,200,200,0.5)';
    c.lineWidth = 0.8;
    c.beginPath();
    c.arc(rr(R, 44, 84), rr(R, 76, 110), rr(R, 1, 3), 0, TAU);
    c.stroke();
  }
  c.restore();
  // glass highlights
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.strokeStyle = 'rgba(255,255,255,0.7)';
  c.lineWidth = 3;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(40, 70);
  c.quadraticCurveTo(34, 88, 40, 104);
  c.stroke();
  c.lineWidth = 1.5;
  c.strokeStyle = 'rgba(255,255,255,0.4)';
  c.beginPath();
  c.moveTo(88, 66);
  c.quadraticCurveTo(94, 80, 92, 92);
  c.stroke();
  c.restore();
  c.strokeStyle = 'rgba(255,220,220,0.35)';
  c.lineWidth = 1.2;
  c.stroke(body);
  // label with cross
  const lb = rrect(46, 82, 36, 22, 3);
  shade(c, lb, lg(c, 0, 82, 0, 104, [[0, '#efe6cc'], [1, '#a89a74']]), { R, grime: 0.5, rim: 0.2, form: 0.3 });
  c.fillStyle = '#b0101a';
  c.fillRect(60, 85, 8, 16);
  c.fillRect(56, 89, 16, 8);
  // cork + brass cap
  const cork = rrect(48, 24, 32, 18, 4);
  shade(c, cork, lg(c, 48, 0, 80, 0, [[0, '#8a6038'], [0.4, '#c89a64'], [1, '#4a2e16']]), { R, grime: 0.5, form: 0.3 });
  const cap = rrect(46, 36, 36, 8, 2);
  shade(c, cap, cyl(c, 46, 0, 82, 0, PAL.brass, 0.3), { R, rim: 0.5, form: 0.2 });
  // glow
  glow(E(f), 64, 94, 40, '#ff2030', 0.45, '#ff8080', 0.05);
}

function crossPath(cx, cy, s, t) {
  return poly([cx - t, cy - s, cx + t, cy - s, cx + t, cy - t, cx + s, cy - t, cx + s, cy + t, cx + t, cy + t, cx + t, cy + s, cx - t, cy + s, cx - t, cy + t, cx - s, cy + t, cx - s, cy - t, cx - t, cy - t]);
}
function pickHealthLarge(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 60, 9);
  // box: front face + top face (slight top-down view)
  const top = poly([12, 52, 30, 36, 116, 36, 116, 52]);
  const top2 = poly([10, 54, 26, 38, 118, 38, 118, 54]);
  void top;
  shade(c, top2, lg(c, 0, 38, 0, 54, [[0, '#f2eee4'], [1, '#b8b2a4']]), { R, grime: 0.5, scratches: 10, cast: [2, 3, 5, 0.5] });
  const front = rrect(8, 52, 112, 66, 5);
  shade(c, front, lg(c, 0, 52, 0, 118, [[0, '#e6e0d2'], [0.5, '#c4bcaa'], [1, '#6e6656']]), { R, grime: 0.6, scratches: 18, cast: [2, 4, 6, 0.6] });
  // red band + cross
  const cr = crossPath(64, 85, 20, 7);
  shade(c, cr, lg(c, 0, 65, 0, 105, [[0, '#e02a2a'], [1, '#6a0606']]), { R, grime: 0.4, rim: 0.4, form: 0.3 });
  // brass corners
  for (const [x, y] of [[8, 52], [108, 52], [8, 106], [108, 106]]) {
    const cp = rrect(x, y, 12, 12, 2);
    shade(c, cp, plate(c, x, y, x + 12, y + 12, PAL.brass), { R, rim: 0.5, form: 0.2 });
    rivet(c, x + 6, y + 6, 1.8, PAL.brass);
  }
  // latch
  const lt = rrect(56, 48, 16, 12, 2);
  shade(c, lt, plate(c, 56, 48, 72, 60, PAL.steel), { R, rim: 0.5, form: 0.3, cast: [1, 2, 3, 0.5] });
  // handle
  const hd = new Path2D();
  hd.moveTo(42, 40);
  hd.quadraticCurveTo(64, 14, 86, 40);
  hd.lineTo(80, 40);
  hd.quadraticCurveTo(64, 24, 48, 40);
  hd.closePath();
  withBox(hd, 42, 20, 86, 40);
  shade(c, hd, LEATHER.l, { R, form: 0.4, rim: 0.4, cast: [2, 3, 4, 0.5] });
  // blood smear
  c.save();
  c.clip(front);
  c.fillStyle = 'rgba(90,0,0,0.45)';
  c.beginPath();
  c.ellipse(28, 104, 14, 6, 0.3, 0, TAU);
  c.fill();
  c.restore();
  glow(E(f), 64, 85, 26, '#ff2030', 0.3, '#ff6060', 0.05);
}

function cuirass(f, R, pal, trim, o = {}) {
  const c = f.c;
  floorShadow(c, 64, 118, 52, 9);
  // breastplate silhouette
  const bp = new Path2D();
  bp.moveTo(36, 24);
  bp.quadraticCurveTo(50, 32, 64, 32);
  bp.quadraticCurveTo(78, 32, 92, 24);
  bp.lineTo(108, 34);
  bp.quadraticCurveTo(100, 50, 104, 66);
  bp.quadraticCurveTo(106, 96, 94, 114);
  bp.quadraticCurveTo(64, 124, 34, 114);
  bp.quadraticCurveTo(22, 96, 24, 66);
  bp.quadraticCurveTo(28, 50, 20, 34);
  bp.closePath();
  withBox(bp, 20, 24, 108, 124);
  shade(c, bp, rg(c, 54, 60, 70, [[0, pal.s], [0.15, pal.l], [0.55, pal.m], [1, pal.d]]), { R, cast: [3, 5, 8, 0.6], scratches: 24, grime: 0.4, rimR: 0.4 });
  // central ridge
  c.save();
  c.clip(bp);
  c.strokeStyle = rgba(pal.s, 0.6);
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(63, 34);
  c.quadraticCurveTo(61, 80, 64, 120);
  c.stroke();
  c.strokeStyle = 'rgba(0,0,0,0.5)';
  c.beginPath();
  c.moveTo(67, 34);
  c.quadraticCurveTo(65, 80, 68, 120);
  c.stroke();
  // ab plates
  for (let i = 0; i < (o.lames ?? 3); i++) {
    const y = 88 + i * 10;
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(20, y);
    c.quadraticCurveTo(64, y + 10, 110, y);
    c.stroke();
    c.strokeStyle = rgba(pal.s, 0.35);
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(20, y + 2);
    c.quadraticCurveTo(64, y + 12, 110, y + 2);
    c.stroke();
  }
  c.restore();
  // trim
  c.save();
  c.strokeStyle = trim.l;
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(36, 26);
  c.quadraticCurveTo(50, 34, 64, 34);
  c.quadraticCurveTo(78, 34, 92, 26);
  c.stroke();
  c.strokeStyle = rgba(trim.s, 0.7);
  c.lineWidth = 1;
  c.stroke();
  c.restore();
  // pauldrons
  if (o.pauldrons) {
    for (const sx of [-1, 1]) {
      const pd = new Path2D();
      const x = 64 + sx * 44;
      pd.ellipse(x, 38, 22, 16, sx * 0.4, 0, TAU);
      withBox(pd, x - 22, 22, x + 22, 54);
      shade(c, pd, rg(c, x - 6, 32, 26, [[0, pal.s], [0.3, pal.l], [1, pal.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 8 });
      c.save();
      c.strokeStyle = trim.l;
      c.lineWidth = 2.5;
      c.beginPath();
      c.ellipse(x, 38, 19, 13, sx * 0.4, 0, TAU);
      c.stroke();
      c.restore();
      for (let i = 0; i < 3; i++) rivet(c, x + sx * (i * 6 - 6), 30 + i * 2, 1.8, trim);
    }
  }
  // emblem / gem
  if (o.gem) {
    const g = ell(64, 62, 9, 11);
    shade(c, g, rg(c, 61, 58, 11, [[0, '#ffffff'], [0.2, light(o.gem, 0.4)], [0.7, o.gem], [1, dark(o.gem, 0.7)]]), { R, rim: 0.3, grime: 0, form: 0.2, line: 2, lineCol: trim.d });
    glowBoth(f, 64, 62, 26, o.gem, 0.9, '#ffffff', 0.1, 0.5);
    const set = new Path2D();
    set.ellipse(64, 62, 12, 14, 0, 0, TAU);
    set.ellipse(64, 62, 9, 11, 0, 0, TAU);
    withBox(set, 52, 48, 76, 76);
    shade(c, set, cyl(c, 52, 0, 76, 0, trim, 0.3), { R, form: 0.2, rim: 0.5 });
  } else {
    // stamped emblem: wolf-skull rune
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.4)';
    c.beginPath();
    c.moveTo(64, 50);
    c.lineTo(74, 60);
    c.lineTo(68, 74);
    c.lineTo(60, 74);
    c.lineTo(54, 60);
    c.closePath();
    c.fill();
    c.fillStyle = rgba(pal.s, 0.5);
    c.fillRect(58, 58, 3, 3);
    c.fillRect(67, 58, 3, 3);
    c.restore();
  }
  for (const [x, y] of [[30, 42], [98, 42], [30, 100], [98, 100]]) rivet(c, x, y, 2.2, trim);
  // leather straps
  for (const sx of [-1, 1]) {
    const s = rrect(64 + sx * 38 - 4, 60, 8, 26, 2);
    shade(c, s, LEATHER.m, { R, form: 0.3, rim: 0.3 });
    const bk = rrect(64 + sx * 38 - 5, 70, 10, 8, 1);
    shade(c, bk, plate(c, 0, 70, 0, 78, trim), { R, form: 0.2, rim: 0.4 });
  }
}

function pickBox(f, R, o) {
  const c = f.c;
  floorShadow(c, 64, 118, 58, 9);
  const W = o.w ?? 96, H = o.h ?? 46, D = o.d ?? 18;
  const x = 64 - W / 2, y = 118 - H;
  const top = poly([x, y, x + D, y - D * 0.8, x + W + D * 0.1, y - D * 0.8, x + W, y]);
  shade(c, top, o.top, { R, grime: 0.45, scratches: 8, cast: [2, 3, 5, 0.5] });
  const fr = rrect(x, y, W, H, 3);
  shade(c, fr, o.front, { R, grime: 0.55, scratches: 14, cast: [2, 3, 5, 0.6] });
  return { x, y, W, H, D };
}
function cartridge(c, R, x, y, w, h, pal = PAL.brass, tip = PAL.copper, ang = 0) {
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  const cs = rrect(-w / 2, -h * 0.55, w, h * 0.75, w * 0.15);
  shade(c, cs, cyl(c, -w / 2, 0, w / 2, 0, pal, 0.3), { R, form: 0.2, rim: 0.4, line: 0.6, cast: [1, 2, 3, 0.5] });
  const tp = new Path2D();
  tp.moveTo(-w / 2 + 0.6, -h * 0.55);
  tp.bezierCurveTo(-w / 2, -h * 0.85, -w * 0.15, -h, 0, -h);
  tp.bezierCurveTo(w * 0.15, -h, w / 2, -h * 0.85, w / 2 - 0.6, -h * 0.55);
  tp.closePath();
  withBox(tp, -w / 2, -h, w / 2, -h * 0.55);
  shade(c, tp, cyl(c, -w / 2, 0, w / 2, 0, tip, 0.3), { R, form: 0.2, rim: 0.4, line: 0.6 });
  c.restore();
}
function pickBullets(f, R) {
  const c = f.c;
  const b = pickBox(f, R, { w: 92, h: 40, d: 20, top: '#3a3a22', front: lg(c, 0, 78, 0, 118, [[0, '#5a5a36'], [1, '#26261a']]) });
  // open top with rows of cartridges
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 8; i++) {
      cartridge(c, R, b.x + 12 + i * 10 + row * 6, b.y + 4 - row * 5, 7, 26 - row, PAL.brass, PAL.copper);
    }
  }
  const fr = rrect(b.x, b.y, b.W, b.H, 3);
  shade(c, fr, lg(c, 0, b.y, 0, 118, [[0, '#626240'], [1, '#26261a']]), { R, grime: 0.55, scratches: 14, cast: [2, 4, 6, 0.6] });
  c.save();
  c.fillStyle = 'rgba(230,220,180,0.75)';
  c.font = 'bold 13px Impact, "Arial Black", sans-serif';
  c.textAlign = 'center';
  c.fillText('11.5mm', 64, b.y + 18);
  c.font = 'bold 8px Impact, "Arial Black", sans-serif';
  c.fillText('LEAD · 50', 64, b.y + 30);
  c.restore();
  for (const sx of [b.x + 6, b.x + b.W - 6]) rivet(c, sx, b.y + 8, 2, PAL.steel);
}
function shellAt(c, R, x, y, ang, s = 1) {
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  c.scale(s, s);
  const hull = rrect(-8, -34, 16, 30, 2);
  shade(c, hull, cyl(c, -8, 0, 8, 0, PAL.red, 0.3), { R, form: 0.2, rim: 0.4, cast: [2, 3, 4, 0.6] });
  for (let i = 0; i < 4; i++) line(c, -7, -30 + i * 6, 7, -30 + i * 6, 'rgba(0,0,0,0.25)', 0.8);
  const base = rrect(-8.5, -8, 17, 9, 1.5);
  shade(c, base, cyl(c, -8.5, 0, 8.5, 0, PAL.brass, 0.3), { R, form: 0.2, rim: 0.5 });
  const crimp = ell(0, -34, 7, 2.5);
  shade(c, crimp, '#3a0806', { R, form: 0, rim: 0 });
  c.restore();
}
function pickShells(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 52, 9);
  const pos = [[34, 118, 0.04], [50, 118, -0.02], [66, 118, 0.03], [82, 118, -0.04], [42, 86, 0.06], [58, 86, -0.03], [74, 86, 0.02], [96, 118, 0.0], [90, 86, 0.08]];
  for (const [x, y, a] of pos) shellAt(c, R, x, y, a, 1.05);
  shellAt(c, R, 50, 114, 1.45, 1.0);
}
function rocketAt(f, R, x, y, ang, s) {
  const c = f.c;
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  c.scale(s, s);
  const body = rrect(-50, -9, 76, 18, 4);
  shade(c, body, cyl(c, 0, -9, 0, 9, PAL.olive, 0.3), { R, cast: [2, 3, 5, 0.6], scratches: 8, scratchDir: 0 });
  const nose = new Path2D();
  nose.moveTo(26, -9);
  nose.bezierCurveTo(44, -8, 52, -2, 54, 0);
  nose.bezierCurveTo(52, 2, 44, 8, 26, 9);
  nose.closePath();
  withBox(nose, 26, -9, 54, 9);
  shade(c, nose, cyl(c, 0, -9, 0, 9, PAL.red, 0.3), { R, form: 0.2 });
  const band = rrect(16, -9.5, 6, 19, 1);
  hazard(c, band, 3, 0.9);
  for (const sy of [-1, 1]) {
    const fin = poly([-50, sy * 8, -36, sy * 8, -54, sy * 18, -60, sy * 18]);
    shade(c, fin, plate(c, -60, -18, -36, 18, PAL.iron), { R, form: 0.2, rim: 0.4 });
  }
  const noz = rrect(-58, -7, 8, 14, 2);
  shade(c, noz, cyl(c, 0, -7, 0, 7, PAL.iron, 0.3), { R, form: 0.2 });
  c.restore();
}
function pickRockets(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 58, 9);
  // crate
  const b = pickBox(f, R, { w: 100, h: 30, d: 14, top: '#4a3018', front: '#4a3018' });
  const fr = rrect(b.x, b.y, b.W, b.H, 2);
  woodPart(c, R, fr, 0, WOOD, { lines: 18 });
  for (const x of [b.x + 4, b.x + b.W - 12]) shade(c, rrect(x, b.y, 8, b.H, 1), plate(c, 0, b.y, 0, 118, PAL.iron), { R, form: 0.3 });
  c.save();
  c.fillStyle = 'rgba(20,10,0,0.7)';
  c.font = 'bold 10px Impact, "Arial Black", sans-serif';
  c.textAlign = 'center';
  c.fillText('HE-88 × 2', 64, b.y + 19);
  c.restore();
  rocketAt(f, R, 58, b.y - 8, -0.05, 0.92);
  rocketAt(f, R, 70, b.y - 26, 0.05, 0.92);
}
function pickCells(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 42, 8);
  // battery canister
  const body = rrect(34, 30, 60, 88, 10);
  shade(c, body, lg(c, 34, 0, 94, 0, [[0, '#2a3038'], [0.2, '#8a96a2'], [0.35, '#3a424c'], [0.8, '#12161a'], [1, '#30363e']]), { R, cast: [2, 4, 6, 0.6], scratches: 16 });
  const win = rrect(44, 42, 40, 64, 6);
  shade(c, win, '#061020', { R, rim: 0, form: 0, grime: 0, line: 1.5 });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(win);
    ctx.fillStyle = lg(ctx, 44, 0, 84, 0, [[0, 'rgba(20,80,255,0.4)'], [0.5, '#d8f6ff'], [1, 'rgba(20,80,255,0.4)']]);
    ctx.globalAlpha = k ? 1 : 0.85;
    ctx.fillRect(44, 52, 40, 54);
    ctx.globalCompositeOperation = 'lighter';
    bolt(ctx, 64, 56, 64, 104, rng(3), { col: '#5ac8ff', w: 1.1, disp: 14, forks: 2 });
    ctx.restore();
  }
  // level ticks
  for (let i = 0; i < 6; i++) line(c, 44, 52 + i * 10, 50, 52 + i * 10, 'rgba(0,0,0,0.6)', 1.2);
  for (const y of [26, 112]) {
    const cap = rrect(30, y - 4, 68, 12, 4);
    shade(c, cap, cyl(c, 30, 0, 98, 0, PAL.steel, 0.3), { R, cast: [2, 3, 4, 0.6], scratches: 6 });
  }
  const term = rrect(54, 14, 20, 10, 3);
  shade(c, term, cyl(c, 54, 0, 74, 0, PAL.copper, 0.3), { R, form: 0.2 });
  // hazard label
  const hz = rrect(36, 108, 56, 6, 1);
  hazard(c, hz, 4, 0.9);
  glow(E(f), 64, 76, 44, '#2a8cff', 0.5, '#bfefff', 0.05);
}

const KEYCOL = {
  red: { gem: '#ff2a2a', metal: PAL.iron, trim: PAL.brass },
  blue: { gem: '#2a8cff', metal: PAL.steel, trim: PAL.steel },
  gold: { gem: '#ffd02a', metal: PAL.gold, trim: PAL.gold },
};
function keyShape(f, R, kc, s = 1, x0 = 0, y0 = 0) {
  const c = f.c;
  const k = KEYCOL[kc];
  c.save();
  c.translate(x0, y0);
  c.scale(s, s);
  // shaft (horizontal-ish, lying on the floor, slightly diagonal)
  c.translate(64, 84);
  c.rotate(-0.42);
  const shaft = rrect(-6, -6, 62, 12, 5);
  shade(c, shaft, cyl(c, 0, -6, 0, 6, k.metal, 0.3), { R, cast: [2, 4, 6, 0.6], scratches: 6, scratchDir: 0 });
  // bit (teeth)
  const bit = poly([40, 4, 58, 4, 58, 24, 52, 24, 52, 16, 47, 16, 47, 22, 40, 22]);
  shade(c, bit, plate(c, 40, 4, 58, 24, k.metal), { R, cast: [2, 3, 5, 0.6], rim: 0.5 });
  // collar rings
  for (const x of [-4, 6]) {
    const r = rrect(x, -8, 5, 16, 2);
    shade(c, r, cyl(c, x, 0, x + 5, 0, k.trim, 0.3), { R, form: 0.2, rim: 0.5 });
  }
  // ornate bow (ring with spikes) and gem
  c.translate(-28, 0);
  const bow = new Path2D();
  bow.arc(0, 0, 26, 0, TAU);
  bow.arc(0, 0, 14, 0, TAU, true);
  withBox(bow, -26, -26, 26, 26);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.2;
    const sp = poly([Math.cos(a - 0.18) * 24, Math.sin(a - 0.18) * 24, Math.cos(a) * 34, Math.sin(a) * 34, Math.cos(a + 0.18) * 24, Math.sin(a + 0.18) * 24]);
    shade(c, sp, plate(c, -34, -34, 34, 34, k.trim), { R, form: 0.3, rim: 0.4, cast: [1, 2, 3, 0.5] });
  }
  shade(c, bow, rg(c, -8, -8, 32, [[0, k.metal.s], [0.3, k.metal.l], [0.7, k.metal.m], [1, k.metal.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 8 });
  // filigree
  c.save();
  c.strokeStyle = rgba(k.trim.l, 0.8);
  c.lineWidth = 1.2;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    c.beginPath();
    c.arc(Math.cos(a) * 20, Math.sin(a) * 20, 4, a, a + Math.PI);
    c.stroke();
  }
  c.restore();
  const gem = ell(0, 0, 13, 13);
  shade(c, gem, rg(c, -4, -4, 14, [[0, '#ffffff'], [0.2, light(k.gem, 0.45)], [0.6, k.gem], [1, dark(k.gem, 0.75)]]), { R, rim: 0.2, grime: 0, form: 0.1, line: 1.2 });
  // facets
  c.save();
  c.strokeStyle = 'rgba(255,255,255,0.35)';
  c.lineWidth = 0.8;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    line(c, Math.cos(a) * 6, Math.sin(a) * 6, Math.cos(a) * 12.5, Math.sin(a) * 12.5, 'rgba(255,255,255,0.3)', 0.8);
  }
  c.beginPath();
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * TAU;
    if (i) c.lineTo(Math.cos(a) * 6, Math.sin(a) * 6); else c.moveTo(Math.cos(a) * 6, Math.sin(a) * 6);
  }
  c.stroke();
  c.restore();
  const m = c.getTransform();
  c.restore();
  // emissive gem (compute centre in canvas space)
  const gx = m.e / Q, gy = m.f / Q;
  glowBoth(f, gx, gy, 34 * s, k.gem, 1, '#ffffff', 0.12, 0.45);
  glow(E(f), gx, gy, 12 * s, k.gem, 1, '#ffffff', 0.3);
}
function pickKey(f, R, kc) {
  floorShadow(f.c, 64, 112, 54, 10);
  keyShape(f, R, kc, 0.86, 12, 12);
  sparkle(f, 30, 58, 9, '#ffffff', 0.8);
}

function coin(c, R, x, y, r, ang = 0, tilt = 0.45) {
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  const edge = new Path2D();
  edge.ellipse(0, 2.2, r, r * tilt, 0, 0, TAU);
  withBox(edge, -r, -r, r, r);
  shade(c, edge, PAL.gold.d, { R, form: 0, rim: 0, grime: 0, line: 0.6, cast: [1, 2, 3, 0.5] });
  const face = ell(0, 0, r, r * tilt);
  face.box = [-r, -r * tilt, r, r * tilt];
  shade(c, face, lg(c, -r, -r * tilt, r, r * tilt, [[0, PAL.gold.s], [0.3, PAL.gold.l], [0.7, PAL.gold.m], [1, PAL.gold.d]]), { R, form: 0.2, rim: 0.4, grime: 0.15, line: 0.6 });
  c.strokeStyle = rgba(PAL.gold.d, 0.6);
  c.lineWidth = 0.8;
  c.beginPath();
  c.ellipse(0, 0, r * 0.7, r * tilt * 0.7, 0, 0, TAU);
  c.stroke();
  c.fillStyle = rgba(PAL.gold.d, 0.5);
  c.font = `bold ${r}px serif`;
  c.textAlign = 'center';
  c.save();
  c.scale(1, tilt);
  c.fillText('W', 0, r * 0.35);
  c.restore();
  c.restore();
}
function pickCoins(f, R) {
  const c = f.c;
  floorShadow(c, 64, 116, 52, 10);
  // pile
  const pts = [];
  for (let i = 0; i < 26; i++) {
    const layer = Math.floor(i / 8);
    pts.push([64 + rr(R, -38, 38) * (1 - layer * 0.28), 114 - layer * 9 - rr(R, 0, 6), rr(R, 9, 12), rr(R, -0.4, 0.4)]);
  }
  pts.sort((a, b) => a[1] - b[1]);
  for (const p of pts) coin(c, R, p[0], p[1], p[2], p[3], rr(R, 0.35, 0.6));
  // standing coin
  coin(c, R, 76, 72, 13, 0.2, 0.95);
  for (let i = 0; i < 4; i++) sparkle(f, rr(R, 30, 98), rr(R, 70, 110), rr(R, 5, 9), '#fff0a0', 0.9);
}
function gemShape(f, x, y, r, col, R, cut = 'round') {
  const c = f.c;
  c.save();
  c.translate(x, y);
  const n = 8;
  const outer = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU - Math.PI / 2;
    outer.push([Math.cos(a) * r, Math.sin(a) * r * (cut === 'tall' ? 1.25 : 1)]);
  }
  const p = poly(outer.flat());
  shade(c, p, dark(col, 0.4), { R, form: 0, rim: 0, grime: 0, line: 1, lineCol: dark(col, 0.85), cast: [1, 2, 3, 0.5] });
  // facets
  const inner = outer.map(([px, py]) => [px * 0.5, py * 0.5]);
  for (let i = 0; i < n; i++) {
    const a = outer[i], b = outer[(i + 1) % n], ia = inner[i], ib = inner[(i + 1) % n];
    const fp = poly([a[0], a[1], b[0], b[1], ib[0], ib[1], ia[0], ia[1]]);
    const lum = 0.5 + 0.5 * Math.cos(((i + 0.5) / n) * TAU + 2.2);
    c.fillStyle = mix(dark(col, 0.6), light(col, 0.35), lum);
    c.fill(fp);
  }
  const tp = poly(inner.flat());
  c.fillStyle = lg(c, -r * 0.5, -r * 0.5, r * 0.5, r * 0.5, [[0, light(col, 0.6)], [0.5, col], [1, dark(col, 0.3)]]);
  c.fill(tp);
  c.strokeStyle = rgba(light(col, 0.7), 0.5);
  c.lineWidth = 0.7;
  for (let i = 0; i < n; i++) line(c, outer[i][0], outer[i][1], inner[i][0], inner[i][1], rgba(light(col, 0.7), 0.4), 0.7);
  c.stroke(tp);
  c.restore();
}
function pickChalice(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 40, 8);
  const base = new Path2D();
  base.ellipse(64, 112, 30, 8, 0, 0, TAU);
  withBox(base, 34, 104, 94, 120);
  shade(c, base, cyl(c, 34, 0, 94, 0, PAL.gold, 0.3), { R, cast: [2, 3, 5, 0.5] });
  const stem = new Path2D();
  stem.moveTo(56, 110);
  stem.bezierCurveTo(60, 96, 58, 80, 60, 66);
  stem.lineTo(68, 66);
  stem.bezierCurveTo(70, 80, 68, 96, 72, 110);
  stem.closePath();
  withBox(stem, 56, 66, 72, 110);
  shade(c, stem, cyl(c, 56, 0, 72, 0, PAL.gold, 0.3), { R, rim: 0.4 });
  const knob = ell(64, 86, 10, 6);
  shade(c, knob, cyl(c, 54, 0, 74, 0, PAL.gold, 0.3), { R, rim: 0.5 });
  const cup = new Path2D();
  cup.moveTo(30, 22);
  cup.bezierCurveTo(30, 54, 46, 68, 64, 68);
  cup.bezierCurveTo(82, 68, 98, 54, 98, 22);
  cup.closePath();
  withBox(cup, 30, 22, 98, 68);
  shade(c, cup, cyl(c, 30, 0, 98, 0, PAL.gold, 0.28), { R, scratches: 6, cast: [2, 3, 5, 0.5], rimR: 0.3 });
  // rim ellipse with wine
  const rim = ell(64, 22, 34, 8);
  shade(c, rim, cyl(c, 30, 0, 98, 0, PAL.gold, 0.3), { R, rim: 0.6, form: 0.1 });
  const wine = ell(64, 23, 29, 5.5);
  shade(c, wine, rg(c, 60, 22, 30, [[0, '#a01020'], [1, '#2a0206']]), { R, rim: 0, form: 0, grime: 0, line: 0 });
  // engraved band + gems
  c.save();
  c.clip(cup);
  c.strokeStyle = rgba(PAL.gold.d, 0.7);
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(30, 36);
  c.quadraticCurveTo(64, 46, 98, 36);
  c.stroke();
  c.beginPath();
  c.moveTo(30, 48);
  c.quadraticCurveTo(64, 58, 98, 48);
  c.stroke();
  c.restore();
  gemShape(f, 64, 44, 7, '#d01030', R);
  gemShape(f, 44, 41, 5, '#2a60ff', R);
  gemShape(f, 84, 41, 5, '#20c040', R);
  glow(E(f), 64, 44, 14, '#ff2040', 0.7);
  sparkle(f, 44, 30, 10, '#fff0a0');
  sparkle(f, 86, 60, 6, '#fff0a0', 0.8);
}
function pickCrown(f, R) {
  const c = f.c;
  floorShadow(c, 64, 116, 50, 9);
  // back inner rim
  const back = new Path2D();
  back.ellipse(64, 66, 40, 12, 0, Math.PI, TAU);
  back.lineTo(104, 72);
  back.ellipse(64, 72, 40, 12, 0, 0, Math.PI, true);
  withBox(back, 24, 54, 104, 84);
  shade(c, back, '#3a0a10', { R, form: 0.2, rim: 0 });
  // points
  const crown = new Path2D();
  crown.moveTo(22, 70);
  const tips = [[24, 30], [44, 52], [64, 22], [84, 52], [104, 30]];
  crown.lineTo(24, 30);
  crown.lineTo(38, 54);
  crown.lineTo(50, 40);
  crown.lineTo(64, 20);
  crown.lineTo(78, 40);
  crown.lineTo(90, 54);
  crown.lineTo(104, 30);
  crown.lineTo(106, 70);
  crown.bezierCurveTo(106, 120, 22, 120, 22, 70);
  crown.closePath();
  withBox(crown, 22, 20, 106, 108);
  shade(c, crown, cyl(c, 22, 0, 106, 0, PAL.gold, 0.3), { R, cast: [2, 4, 6, 0.6], scratches: 8, rimR: 0.3 });
  // band
  const band = new Path2D();
  band.moveTo(22, 72);
  band.bezierCurveTo(22, 96, 106, 96, 106, 72);
  band.lineTo(106, 84);
  band.bezierCurveTo(106, 110, 22, 110, 22, 84);
  band.closePath();
  withBox(band, 22, 72, 106, 104);
  shade(c, band, cyl(c, 22, 0, 106, 0, PAL.gold, 0.32), { R, rim: 0.5 });
  // pearls on tips
  for (const [x, y] of [tips[0], tips[2], tips[4]]) {
    const p = ell(x, y - 2, 5, 5);
    shade(c, p, rg(c, x - 2, y - 4, 6, [[0, '#ffffff'], [0.5, '#e8e0d0'], [1, '#8a8070']]), { R, form: 0, rim: 0.2, grime: 0 });
  }
  gemShape(f, 64, 88, 8, '#d01030', R);
  gemShape(f, 40, 84, 6, '#2a60ff', R);
  gemShape(f, 88, 84, 6, '#20c040', R);
  gemShape(f, 64, 52, 6, '#7a30ff', R);
  glow(E(f), 64, 88, 16, '#ff2040', 0.7);
  glow(E(f), 64, 52, 12, '#8a40ff', 0.6);
  sparkle(f, 34, 40, 10, '#fff0a0');
  sparkle(f, 94, 76, 7, '#fff0a0', 0.8);
  sparkle(f, 64, 20, 8, '#ffffff', 0.8);
}
function pickGem(f, R) {
  const c = f.c;
  floorShadow(c, 64, 116, 40, 8);
  glow(c, 64, 80, 50, '#2affd0', 0.25, '#bfffee', 0.05);
  // big brilliant-cut gem (side view: crown + pavilion)
  const col = '#18c8b0';
  const crown = poly([24, 64, 40, 46, 88, 46, 104, 64]);
  const pav = poly([24, 64, 104, 64, 64, 116]);
  shade(c, pav, dark(col, 0.4), { R, form: 0, rim: 0, grime: 0, cast: [2, 3, 5, 0.6] });
  // pavilion facets
  const px = [24, 44, 64, 84, 104];
  for (let i = 0; i < 4; i++) {
    const fp = poly([px[i], 64, px[i + 1], 64, 64, 116]);
    c.fillStyle = [light(col, 0.25), col, dark(col, 0.35), dark(col, 0.6)][i];
    c.fill(fp);
    c.strokeStyle = rgba(light(col, 0.6), 0.5);
    c.lineWidth = 0.8;
    c.stroke(fp);
  }
  const cx = [40, 56, 72, 88];
  for (let i = 0; i < 3; i++) {
    const fp = poly([cx[i], 46, cx[i + 1], 46, lerp(24, 104, (i + 1) / 4) + 6, 64, lerp(24, 104, i / 4) + (i ? 6 : 0), 64]);
    c.fillStyle = [light(col, 0.6), light(col, 0.4), col][i];
    c.fill(fp);
    c.strokeStyle = rgba('#ffffff', 0.4);
    c.stroke(fp);
  }
  const tab = poly([40, 46, 88, 46, 84, 42, 44, 42]);
  shade(c, tab, light(col, 0.75), { R, form: 0, rim: 0, grime: 0, line: 0.8, lineCol: rgba('#fff', 0.6) });
  c.strokeStyle = rgba(dark(col, 0.8), 0.9);
  c.lineWidth = 1.2;
  c.stroke(crown);
  c.stroke(pav);
  // inner fire (emissive)
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.clip(pav);
    ctx.fillStyle = rg(ctx, 60, 70, 30, [[0, rgba('#c8fff4', k ? 0.9 : 0.4)], [1, 'rgba(0,255,200,0)']]);
    ctx.fillRect(20, 40, 90, 80);
    ctx.restore();
  }
  glow(E(f), 64, 76, 40, '#20ffd0', 0.5, '#e0fff8', 0.05);
  sparkle(f, 46, 48, 14, '#ffffff');
  sparkle(f, 88, 70, 8, '#c0fff0', 0.9);
  sparkle(f, 60, 100, 6, '#c0fff0', 0.7);
}

function orb(f, R, x, y, r, cols, o = {}) {
  const c = f.c;
  if (o.shadow !== false) floorShadow(c, x, 118, r * 0.9, r * 0.2, 0.5);
  // outer glow
  glowBoth(f, x, y, r * 1.8, cols[1], 0.5, cols[1], 0.05, 0.35);
  // sphere body
  const sp = ell(x, y, r, r);
  c.save();
  c.fillStyle = rg(c, x, y, r, [[0, cols[2]], [0.35, cols[1]], [0.85, cols[0]], [1, dark(cols[0], 0.5)]], x - r * 0.3, y - r * 0.35, r * 0.05);
  c.fill(sp);
  c.clip(sp);
  // swirls
  c.globalCompositeOperation = 'lighter';
  c.lineCap = 'round';
  for (let i = 0; i < (o.swirls ?? 7); i++) {
    c.strokeStyle = rgba(i % 2 ? cols[2] : cols[1], rr(R, 0.15, 0.4));
    c.lineWidth = rr(R, 1, 3.5);
    c.beginPath();
    const a0 = rr(R, 0, TAU);
    for (let t = 0; t <= 1; t += 0.05) {
      const a = a0 + t * rr(R, 2, 4);
      const rad = r * (0.25 + t * 0.7);
      const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad * 0.8;
      if (t === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.stroke();
  }
  c.restore();
  // emissive core
  const e = E(f);
  e.save();
  e.fillStyle = rg(e, x, y, r, [[0, rgba(cols[2], 0.85)], [0.35, rgba(cols[1], 0.6)], [0.8, rgba(cols[1], 0.35)], [1, rgba(cols[0], 0.3)]], x - r * 0.25, y - r * 0.25, 0);
  e.beginPath();
  e.arc(x, y, r, 0, TAU);
  e.fill();
  e.restore();
  // glass specular
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = rg(c, x - r * 0.38, y - r * 0.42, r * 0.38, [[0, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]);
  c.beginPath();
  c.ellipse(x - r * 0.36, y - r * 0.42, r * 0.34, r * 0.22, -0.6, 0, TAU);
  c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.25)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.arc(x, y, r * 0.92, 0.3, 1.3);
  c.stroke();
  c.restore();
}
function pickXp(f, R) {
  orb(f, R, 64, 80, 26, ['#2a0a6a', '#9a4aff', '#f0d8ff']);
  for (let i = 0; i < 5; i++) sparkle(f, 64 + rr(R, -44, 44), 80 + rr(R, -40, 30), rr(R, 4, 8), '#d8b0ff', 0.9);
}
function pickStrength(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 40, 8);
  // rune stone
  const st = blob([64, 14, 94, 26, 104, 64, 98, 104, 64, 118, 30, 104, 24, 64, 34, 26]);
  shade(c, st, rg(c, 50, 40, 80, [[0, '#6a5e54'], [0.5, '#3a322c'], [1, '#141010']]), { R, cast: [2, 4, 6, 0.6], scratches: 20, grime: 0.6, rimR: 0.3 });
  // carved fist rune (glowing red)
  const fist = new Path2D();
  fist.moveTo(48, 58);
  for (let i = 0; i < 4; i++) {
    fist.lineTo(48 + i * 8, 46 - (i === 1 || i === 2 ? 3 : 0));
    fist.lineTo(54 + i * 8, 46 - (i === 1 || i === 2 ? 3 : 0));
  }
  fist.lineTo(80, 58);
  fist.lineTo(82, 74);
  fist.lineTo(74, 86);
  fist.lineTo(74, 98);
  fist.lineTo(54, 98);
  fist.lineTo(54, 86);
  fist.lineTo(44, 76);
  fist.lineTo(42, 62);
  fist.closePath();
  withBox(fist, 42, 43, 82, 98);
  c.save();
  c.fillStyle = '#1a0202';
  c.fill(fist);
  c.restore();
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = k ? '#ff2a1a' : 'rgba(255,60,30,0.9)';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.stroke(fist);
    ctx.strokeStyle = '#ffd0b0';
    ctx.lineWidth = 1;
    ctx.stroke(fist);
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      ctx.moveTo(48 + i * 8 - 1, 47);
      ctx.lineTo(48 + i * 8 - 1, 58);
    }
    ctx.moveTo(44, 66);
    ctx.lineTo(60, 66);
    ctx.lineTo(62, 58);
    ctx.stroke();
    ctx.restore();
  }
  glowBoth(f, 62, 70, 54, '#ff2010', 0.7, '#ff9070', 0.05, 0.35);
  // crack glow
  c.save();
  c.clip(st);
  boltBoth(f, 30, 100, 48, 84, rng(4), { col: '#ff3010', w: 0.8, disp: 8, forks: 0 });
  c.restore();
}
function pickShield(f, R) {
  orb(f, R, 64, 72, 34, ['#6a3a00', '#ffb020', '#fff6c8'], { swirls: 9 });
  // hex shimmer
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.beginPath();
    ctx.arc(64, 72, 34, 0, TAU);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(255,240,180,${k ? 0.5 : 0.35})`;
    ctx.lineWidth = 1;
    for (let gy = -3; gy <= 3; gy++) for (let gx = -3; gx <= 3; gx++) {
      const hx = 64 + gx * 14 + (gy % 2 ? 7 : 0), hy = 72 + gy * 12;
      const d = Math.hypot(hx - 64, hy - 72) / 34;
      if (d > 1) continue;
      ctx.beginPath();
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * TAU + Math.PI / 6;
        const px = hx + Math.cos(a) * 7 * (1 - d * 0.4), py = hy + Math.sin(a) * 7 * (1 - d * 0.4);
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  sparkle(f, 44, 48, 12, '#ffffff');
}
function boot(c, R, x, y, s, flip) {
  c.save();
  c.translate(x, y);
  c.scale(flip ? -s : s, s);
  const b = new Path2D();
  b.moveTo(-15, -74);
  b.lineTo(13, -74);
  b.lineTo(14, -18);
  b.quadraticCurveTo(40, -16, 44, -4);
  b.lineTo(44, 4);
  b.lineTo(-18, 4);
  b.lineTo(-18, -18);
  b.closePath();
  withBox(b, -18, -74, 44, 4);
  shade(c, b, lg(c, -18, -60, 44, 4, [[0, LEATHER.l], [0.5, LEATHER.m], [1, LEATHER.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 10 });
  // steel greave plates
  const gr = poly([-16, -66, 14, -66, 15, -24, -17, -24]);
  shade(c, gr, cyl(c, -16, 0, 15, 0, PAL.blued, 0.3), { R, scratches: 8, cast: [1, 2, 3, 0.5] });
  const cuffB = rrect(-18, -80, 34, 10, 3);
  shade(c, cuffB, cyl(c, -18, 0, 16, 0, LEATHER, 0.3), { R, form: 0.2, cast: [1, 2, 3, 0.5] });
  for (let i = 0; i < 3; i++) rivet(c, -10 + i * 10, -60, 1.6, PAL.brass);
  const toe = new Path2D();
  toe.moveTo(14, -16);
  toe.quadraticCurveTo(40, -14, 44, -2);
  toe.lineTo(20, -2);
  toe.closePath();
  withBox(toe, 14, -16, 44, -2);
  shade(c, toe, cyl(c, 0, -16, 0, -2, PAL.blued, 0.3), { R, rim: 0.5 });
  const sole = rrect(-19, 0, 64, 6, 2);
  shade(c, sole, '#1a1210', { R, form: 0.2 });
  // wing fins
  const wing = new Path2D();
  wing.moveTo(-16, -44);
  wing.quadraticCurveTo(-40, -62, -46, -80);
  wing.quadraticCurveTo(-36, -70, -30, -66);
  wing.quadraticCurveTo(-36, -60, -40, -56);
  wing.quadraticCurveTo(-28, -54, -16, -34);
  wing.closePath();
  withBox(wing, -46, -80, -16, -34);
  shade(c, wing, lg(c, -46, -80, -16, -34, [[0, PAL.steel.s], [1, PAL.steel.m]]), { R, rim: 0.5, form: 0.3 });
  c.restore();
}
function pickHaste(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 54, 9);
  boot(c, R, 40, 112, 0.82, false);
  boot(c, R, 86, 116, 0.86, false);
  // crackling blue lightning around
  const RB = rng(77);
  for (let i = 0; i < 2; i++) boltBoth(f, rr(RB, 14, 30), rr(RB, 30, 60), rr(RB, 100, 118), rr(RB, 40, 90), RB, { col: '#3aa0ff', w: 0.8, disp: 20, forks: 1, a: 0.8 });
  // lightning rune on greaves
  for (const [x, y] of [[40, 82], [86, 84]]) {
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = k ? '#4ab0ff' : 'rgba(120,200,255,0.9)';
      ctx.beginPath();
      ctx.moveTo(x + 2, y - 12);
      ctx.lineTo(x - 5, y + 1);
      ctx.lineTo(x, y + 1);
      ctx.lineTo(x - 3, y + 12);
      ctx.lineTo(x + 6, y - 2);
      ctx.lineTo(x + 1, y - 2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  glowBoth(f, 64, 86, 56, '#2a7cff', 0.45, '#bfe4ff', 0.05, 0.3);
}
function pickMega(f, R) {
  orb(f, R, 64, 66, 44, ['#5a0a2a', '#ff4a6a', '#fff0f4'], { swirls: 12 });
  const RB = rng(55);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.beginPath();
    ctx.arc(64, 66, 44, 0, TAU);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rg(ctx, 74, 78, 30, [[0, rgba('#6ad0ff', k ? 0.8 : 0.5)], [1, 'rgba(60,160,255,0)']]);
    ctx.fillRect(20, 20, 90, 90);
    ctx.restore();
  }
  for (let i = 0; i < 4; i++) {
    const a = rr(RB, 0, TAU);
    boltBoth(f, 64, 66, 64 + Math.cos(a) * 42, 66 + Math.sin(a) * 42, RB, { col: '#ffc0d0', w: 0.9, disp: 14, forks: 1 });
  }
  sparkle(f, 38, 36, 14, '#ffffff');
  sparkle(f, 96, 94, 8, '#ffe0f0');
}
function pickMap(f, R) {
  const c = f.c;
  floorShadow(c, 64, 116, 58, 9);
  // unrolled parchment
  const pr = new Path2D();
  pr.moveTo(22, 60);
  pr.bezierCurveTo(50, 54, 80, 64, 108, 56);
  pr.lineTo(112, 104);
  pr.bezierCurveTo(84, 112, 50, 102, 18, 110);
  pr.closePath();
  withBox(pr, 18, 54, 112, 112);
  shade(c, pr, lg(c, 18, 54, 112, 112, [[0, '#e8d6a8'], [0.5, '#c8b080'], [1, '#806440']]), { R, cast: [2, 3, 5, 0.5], grime: 0.7, grimeScale: 0.5 });
  // map drawing
  c.save();
  c.clip(pr);
  c.strokeStyle = 'rgba(70,30,10,0.75)';
  c.lineWidth = 1.2;
  c.beginPath();
  const RM = rng(12);
  let x = 30, y = 90;
  c.moveTo(x, y);
  for (let i = 0; i < 9; i++) {
    if (i % 2) x += rr(RM, 8, 14); else y += rr(RM, -14, 10);
    c.lineTo(x, y);
  }
  c.stroke();
  for (let i = 0; i < 5; i++) c.strokeRect(rr(RM, 28, 90), rr(RM, 66, 96), rr(RM, 6, 12), rr(RM, 5, 9));
  c.strokeStyle = 'rgba(160,10,10,0.85)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(86, 76);
  c.lineTo(94, 84);
  c.moveTo(94, 76);
  c.lineTo(86, 84);
  c.stroke();
  // compass rose
  c.strokeStyle = 'rgba(70,30,10,0.6)';
  c.lineWidth = 0.8;
  c.beginPath();
  c.arc(38, 72, 6, 0, TAU);
  c.moveTo(38, 63);
  c.lineTo(38, 81);
  c.moveTo(29, 72);
  c.lineTo(47, 72);
  c.stroke();
  c.restore();
  // rolled ends
  for (const [x0, y0, x1, y1] of [[20, 58, 16, 112], [110, 54, 114, 106]]) {
    const r = tube(x0, y0, 12, x1, y1, 12, 1);
    shade(c, r, cyl(c, x0 - 6, 0, x0 + 6, 0, { d: '#4a3418', m: '#a88a5a', l: '#e8d4a8', s: '#fff4dc' }, 0.3), { R, cast: [2, 3, 5, 0.5], grime: 0.5 });
  }
  // wax seal + ribbon
  const ribbon = poly([60, 104, 66, 104, 70, 122, 64, 117, 58, 122]);
  shade(c, ribbon, '#7a0a10', { R, form: 0.3 });
  const seal = ell(63, 104, 9, 8);
  shade(c, seal, rg(c, 60, 101, 10, [[0, '#e03030'], [1, '#5a0606']]), { R, rim: 0.4, form: 0.2 });
  c.fillStyle = 'rgba(60,0,0,0.6)';
  c.font = 'bold 9px serif';
  c.textAlign = 'center';
  c.fillText('W', 63, 107);
  sparkle(f, 92, 60, 8, '#fff0c0', 0.8);
}
function heartPath(cx, cy, s) {
  const p = new Path2D();
  p.moveTo(cx, cy + s * 0.95);
  p.bezierCurveTo(cx - s * 0.2, cy + s * 0.7, cx - s * 1.05, cy + s * 0.25, cx - s * 1.0, cy - s * 0.3);
  p.bezierCurveTo(cx - s * 0.95, cy - s * 0.9, cx - s * 0.2, cy - s * 0.95, cx, cy - s * 0.45);
  p.bezierCurveTo(cx + s * 0.2, cy - s * 0.95, cx + s * 0.95, cy - s * 0.9, cx + s * 1.0, cy - s * 0.3);
  p.bezierCurveTo(cx + s * 1.05, cy + s * 0.25, cx + s * 0.2, cy + s * 0.7, cx, cy + s * 0.95);
  p.closePath();
  return withBox(p, cx - s, cy - s, cx + s, cy + s);
}
function pickLifeup(f, R) {
  const c = f.c;
  floorShadow(c, 64, 118, 36, 7);
  glowBoth(f, 64, 70, 60, '#ff2040', 0.6, '#ffb0c0', 0.05, 0.4);
  // gold wings
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const fe = new Path2D();
      const bx = 64 + sx * 26, by = 60 + i * 6;
      fe.moveTo(bx, by);
      fe.quadraticCurveTo(bx + sx * (30 - i * 4), by - 22 + i * 4, bx + sx * (40 - i * 6), by - 30 + i * 10);
      fe.quadraticCurveTo(bx + sx * (24 - i * 3), by - 4, bx, by + 10);
      fe.closePath();
      withBox(fe, Math.min(bx, bx + sx * 40), by - 30, Math.max(bx, bx + sx * 40), by + 10);
      shade(c, fe, cyl(c, fe.box[0], 0, fe.box[2], 0, PAL.gold, 0.35), { R, rim: 0.5, form: 0.3, cast: [1, 2, 3, 0.5] });
    }
  }
  const h = heartPath(64, 70, 30);
  shade(c, h, rg(c, 54, 56, 40, [[0, '#ff8a9a'], [0.25, '#e81a3a'], [0.7, '#8a0418'], [1, '#2a0006']]), { R, grime: 0.1, rim: 0.4, cast: [2, 4, 6, 0.6], form: 0.3 });
  // gold filigree cage
  c.save();
  c.strokeStyle = PAL.gold.l;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(64, 44);
  c.lineTo(64, 98);
  c.moveTo(40, 64);
  c.quadraticCurveTo(64, 80, 88, 64);
  c.stroke();
  c.restore();
  rivet(c, 64, 70, 4, PAL.gold);
  const e = E(f);
  e.save();
  e.fillStyle = rg(e, 56, 60, 36, [[0, '#ffd0d8'], [0.4, '#ff2040'], [1, 'rgba(120,0,20,0.3)']]);
  e.fill(h);
  e.restore();
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = rg(c, 50, 56, 10, [[0, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]);
  c.beginPath();
  c.ellipse(50, 56, 9, 6, -0.6, 0, TAU);
  c.fill();
  c.restore();
  sparkle(f, 92, 44, 10, '#ffffff');
}

const PICKUP_DRAW = {
  health_small: pickHealthSmall,
  health_large: pickHealthLarge,
  armor_light: (f, R) => cuirass(f, R, { d: '#0a1a0c', m: '#2a5a30', l: '#5aa060', s: '#c8f0c8' }, PAL.brass, { lames: 3 }),
  armor_heavy: (f, R) => cuirass(f, R, { d: '#060a18', m: '#2a3a6a', l: '#6a80c0', s: '#e0e8ff' }, PAL.gold, { lames: 3, pauldrons: true, gem: '#30a0ff' }),
  ammo_bullets: pickBullets,
  ammo_shells: pickShells,
  ammo_rockets: pickRockets,
  ammo_cells: pickCells,
  key_red: (f, R) => pickKey(f, R, 'red'),
  key_blue: (f, R) => pickKey(f, R, 'blue'),
  key_gold: (f, R) => pickKey(f, R, 'gold'),
  treasure_coin: pickCoins,
  treasure_chalice: pickChalice,
  treasure_crown: pickCrown,
  treasure_gem: pickGem,
  xp_orb: pickXp,
  power_strength: pickStrength,
  power_shield: pickShield,
  power_haste: pickHaste,
  megasphere: pickMega,
  map: pickMap,
  lifeup: pickLifeup,
};
for (const w of ['pistol', 'shotgun', 'chaingun', 'rocket', 'plasma', 'lightning', 'cannon', 'knife']) PICKUP_DRAW['w_' + w] = (f, R) => pickWeapon(f, R, w);

export function makePickupSprite(id, quality = 1) {
  const fn = PICKUP_DRAW[id];
  if (!fn) throw new Error('unknown pickup ' + id);
  const f = newF(128, 128, quality);
  fn(f, rng(hashStr('pk_' + id)));
  return outF(f);
}

/* ------------------------------------------------------------------------ */
/* HUD icons (64 x 64, single canvas each, emissive pre-composited)         */
/* ------------------------------------------------------------------------ */

function flatten(f) {
  if (f.lit) {
    f.c.save();
    f.c.setTransform(1, 0, 0, 1, 0, 0);
    f.c.globalCompositeOperation = 'lighter';
    f.c.drawImage(f.emissive, 0, 0);
    f.c.restore();
  }
  return f.color;
}
function hudFrom(q, draw, s = 0.5, ox = 0, oy = 0) {
  const f = newF(64, 64, q);
  for (const ctx of [f.c, f.e]) {
    ctx.translate(ox, oy);
    ctx.scale(s, s);
  }
  draw(f);
  return flatten(f);
}
function hudSilhouette(q, wid) {
  const f = newF(64, 64, q);
  // draw the side view small, then turn it into a bevelled metallic silhouette
  const tmp = newF(64, 64, q);
  for (const ctx of [tmp.c, tmp.e]) {
    ctx.translate(2, 22);
    ctx.scale(60 / 256, 60 / 256);
  }
  SIDE_DRAW[wid](tmp, rng(hashStr('hud_' + wid)));
  const c = f.c;
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  // dark outline via shadows
  c.shadowColor = 'rgba(0,0,0,0.95)';
  c.shadowBlur = 2 * q;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    c.shadowOffsetX = dx * q * 1.2;
    c.shadowOffsetY = dy * q * 1.2;
    c.drawImage(tmp.color, 0, 0);
  }
  c.restore();
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = lg(c, 0, 18 * q, 0, 48 * q, [[0, '#f4ead8'], [0.45, '#b8ad98'], [1, '#5a5244']]);
  c.globalAlpha = 0.85;
  c.fillRect(0, 0, 64 * q, 64 * q);
  c.globalAlpha = 0.35;
  c.globalCompositeOperation = 'multiply';
  c.drawImage(tmp.color, 0, 0);
  c.restore();
  if (tmp.lit) {
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'lighter';
    c.drawImage(tmp.emissive, 0, 0);
    c.restore();
  }
  return f.color;
}
function hudCross(f) {
  const c = f.c;
  const p = crossPath(32, 32, 26, 9);
  shade(c, p, lg(c, 0, 6, 0, 58, [[0, '#ff6a6a'], [0.4, '#d81a1a'], [1, '#5a0404']]), { R: rng(1), grime: 0.2, rim: 0.7, line: 2, lineCol: '#1a0000', form: 0.4 });
  glow(E(f), 32, 32, 30, '#ff2020', 0.35);
}
function hudShield(f) {
  const c = f.c;
  const p = new Path2D();
  p.moveTo(32, 4);
  p.quadraticCurveTo(46, 10, 58, 10);
  p.quadraticCurveTo(58, 44, 32, 60);
  p.quadraticCurveTo(6, 44, 6, 10);
  p.quadraticCurveTo(18, 10, 32, 4);
  p.closePath();
  withBox(p, 6, 4, 58, 60);
  shade(c, p, rg(c, 24, 20, 44, [[0, '#cfe0ff'], [0.3, '#6a80c0'], [1, '#141c34']]), { R: rng(2), grime: 0.2, rim: 0.7, line: 2, lineCol: '#000', scratches: 6 });
  c.strokeStyle = PAL.gold.l;
  c.lineWidth = 2.5;
  c.beginPath();
  c.moveTo(32, 9);
  c.lineTo(32, 54);
  c.moveTo(12, 24);
  c.lineTo(52, 24);
  c.stroke();
}
function hudCell(f) {
  const c = f.c;
  const R = rng(3);
  const body = rrect(18, 8, 28, 50, 6);
  shade(c, body, lg(c, 18, 0, 46, 0, [[0, '#3a424c'], [0.3, '#9aa6b2'], [1, '#12161a']]), { R, line: 2, lineCol: '#000' });
  const win = rrect(23, 16, 18, 34, 3);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(win);
    ctx.fillStyle = lg(ctx, 23, 0, 41, 0, [[0, '#0a3a8a'], [0.5, '#d8f6ff'], [1, '#0a3a8a']]);
    ctx.fillRect(23, 16, 18, 34);
    ctx.restore();
  }
  shade(c, rrect(26, 3, 12, 6, 2), PAL.copper.l, { R, form: 0.3 });
}
function hudStamina(f) {
  const c = f.c;
  boot(c, rng(4), 26, 56, 0.62, false);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = k ? '#40b0ff' : 'rgba(140,210,255,0.95)';
    ctx.beginPath();
    ctx.moveTo(52, 4);
    ctx.lineTo(38, 28);
    ctx.lineTo(47, 28);
    ctx.lineTo(40, 48);
    ctx.lineTo(60, 20);
    ctx.lineTo(50, 20);
    ctx.lineTo(58, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
function hudFist(f) {
  const c = f.c;
  c.save();
  c.translate(32, 36);
  c.scale(0.42, 0.42);
  gauntlet(c, rng(5), 0, 0, 1, 0, { arm: 20, thumb: -1 });
  c.restore();
  glowBoth(f, 32, 30, 34, '#ff2010', 0.5, '#ff8060', 0.05, 0.25);
}

export function makeHudIcons(quality = 1) {
  const q = quality;
  const icons = {
    health: hudFrom(q, hudCross, 1),
    armor: hudFrom(q, hudShield, 1),
    bullets: hudFrom(q, (f) => {
      const R = rng(6);
      cartridge(f.c, R, 22, 58, 11, 48, PAL.brass, PAL.copper, -0.1);
      cartridge(f.c, R, 42, 60, 11, 48, PAL.brass, PAL.copper, 0.12);
    }, 1),
    shells: hudFrom(q, (f) => {
      const R = rng(7);
      shellAt(f.c, R, 22, 58, -0.12, 1.25);
      shellAt(f.c, R, 42, 60, 0.12, 1.25);
    }, 1),
    rockets: hudFrom(q, (f) => rocketAt(f, rng(8), 34, 30, -0.75, 0.68), 1),
    cells: hudFrom(q, hudCell, 1),
    key_red: hudFrom(q, (f) => keyShape(f, rng(9), 'red', 0.52, 0, 2), 1),
    key_blue: hudFrom(q, (f) => keyShape(f, rng(10), 'blue', 0.52, 0, 2), 1),
    key_gold: hudFrom(q, (f) => keyShape(f, rng(11), 'gold', 0.52, 0, 2), 1),
    strength: hudFrom(q, hudFist, 1),
    stamina: hudFrom(q, hudStamina, 1),
    xp: hudFrom(q, (f) => {
      orb(f, rng(12), 32, 32, 20, ['#2a0a6a', '#9a4aff', '#f0d8ff'], { shadow: false });
    }, 1),
  };
  for (const w of WEAPON_IDS) icons[w] = hudSilhouette(q, w);
  return icons;
}

/* ------------------------------------------------------------------------ */
/* Decorations (256 x 256 = 1 world unit, standing on the floor)            */
/* ------------------------------------------------------------------------ */

const FIRE_PAL = ['#ff2a05', '#ff7a12', '#ffc23a', '#fff3c0'];

function fireBoth(f, x, y, w, h, phase, seed, a = 1) {
  fireCluster(f.c, x, y, w, h, rng(seed), phase, a * 0.9, FIRE_PAL);
  fireCluster(E(f), x, y, w, h, rng(seed), phase, a, FIRE_PAL);
  // embers
  const R = rng(seed * 7 + Math.floor(phase * 4) * 13);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    const RR = rng(seed * 7 + Math.floor(phase * 4) * 13);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 8; i++) {
      const ex = x + rr(RR, -w * 0.6, w * 0.6), ey = y - h * rr(RR, 0.6, 1.5);
      const r = rr(RR, 0.8, 2);
      ctx.fillStyle = rg(ctx, ex, ey, r * 3, [[0, '#fff2c0'], [0.4, '#ff9a20'], [1, 'rgba(255,60,0,0)']]);
      ctx.fillRect(ex - r * 3, ey - r * 3, r * 6, r * 6);
    }
    ctx.restore();
  }
  void R;
  glowBoth(f, x, y - h * 0.35, Math.max(w, h) * 1.3, '#ff6a10', 0.55, '#ffd080', 0.05, 0.3);
}

function skull(c, R, x, y, s, rot = 0, o = {}) {
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.scale(s, s);
  const pal = o.pal || PAL.bone;
  // cranium + cheekbones
  const cr = new Path2D();
  cr.moveTo(-20, 4);
  cr.bezierCurveTo(-26, -10, -24, -34, 0, -36);
  cr.bezierCurveTo(24, -34, 26, -10, 20, 4);
  cr.bezierCurveTo(18, 10, 14, 12, 12, 16);
  cr.lineTo(-12, 16);
  cr.bezierCurveTo(-14, 12, -18, 10, -20, 4);
  cr.closePath();
  withBox(cr, -26, -36, 26, 16);
  shade(c, cr, rg(c, -6, -18, 34, [[0, pal.s], [0.35, pal.l], [0.8, pal.m], [1, pal.d]]), { R, cast: o.cast ?? [2, 3, 5, 0.6], scratches: 6, grime: 0.55, rimR: 0.2 });
  // jaw
  const jw = new Path2D();
  jw.moveTo(-12, 14);
  jw.lineTo(12, 14);
  jw.quadraticCurveTo(12, 26, 0, 28);
  jw.quadraticCurveTo(-12, 26, -12, 14);
  jw.closePath();
  withBox(jw, -12, 14, 12, 28);
  shade(c, jw, lg(c, 0, 14, 0, 28, [[0, pal.l], [1, pal.d]]), { R, grime: 0.5, cast: [1, 2, 3, 0.5] });
  // teeth
  c.fillStyle = rgba(pal.s, 0.9);
  for (let i = 0; i < 6; i++) {
    c.fillRect(-9 + i * 3.2, 12, 2.4, 5);
  }
  c.strokeStyle = 'rgba(0,0,0,0.6)';
  c.lineWidth = 0.6;
  for (let i = 0; i <= 6; i++) line(c, -9.4 + i * 3.2, 12, -9.4 + i * 3.2, 17, 'rgba(0,0,0,0.6)', 0.6);
  // sockets
  for (const sx of [-1, 1]) {
    const so = new Path2D();
    so.ellipse(sx * 9, -6, 7, 6.5, sx * 0.25, 0, TAU);
    withBox(so, sx * 9 - 7, -13, sx * 9 + 7, 1);
    c.fillStyle = rg(c, sx * 9, -5, 8, [[0, '#000'], [0.7, '#0a0604'], [1, rgba(pal.d, 0.9)]]);
    c.fill(so);
  }
  // nose
  c.fillStyle = '#0a0604';
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(-3.5, 8);
  c.lineTo(3.5, 8);
  c.closePath();
  c.fill();
  // cracks
  c.strokeStyle = 'rgba(20,10,0,0.6)';
  c.lineWidth = 0.7;
  c.beginPath();
  c.moveTo(4, -34);
  c.lineTo(7, -26);
  c.lineTo(5, -20);
  c.lineTo(9, -15);
  c.stroke();
  const m = c.getTransform();
  c.restore();
  return m;
}
function boneShape(c, R, x0, y0, x1, y1, w) {
  const b = tube(x0, y0, w, x1, y1, w * 0.8, 0);
  shade(c, b, cyl(c, x0, y0 - w, x0, y0 + w, PAL.bone, 0.3), { R, cast: [1, 2, 4, 0.5], grime: 0.5, form: 0.3 });
  for (const [x, y] of [[x0, y0], [x1, y1]]) {
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
    const nx = -dy / L, ny = dx / L;
    for (const sgn of [-1, 1]) {
      const k = ell(x + nx * sgn * w * 0.45, y + ny * sgn * w * 0.45, w * 0.55, w * 0.55);
      shade(c, k, rg(c, x - 1, y - 1, w, [[0, PAL.bone.s], [0.5, PAL.bone.l], [1, PAL.bone.d]]), { R, grime: 0.4, form: 0.2, rim: 0.3 });
    }
  }
}

function ironStand(c, R, x, yTop, yBot, w) {
  const p = tube(x, yBot, w, x, yTop, w * 0.8);
  shade(c, p, cyl(c, x - w, 0, x + w, 0, PAL.iron, 0.3), { R, cast: [3, 5, 8, 0.5], scratches: 8, scratchDir: Math.PI / 2 });
  return p;
}

function decoTorch(f, R, fr) {
  const c = f.c;
  floorShadow(c, 128, 250, 46, 7);
  // tripod feet
  for (const sx of [-1, 0, 1]) {
    const leg = tube(128, 200, 8, 128 + sx * 40, 250, 6);
    shade(c, leg, cyl(c, 100, 0, 156, 0, PAL.iron, 0.3), { R, cast: [2, 3, 5, 0.5], scratches: 4 });
    if (sx) {
      const ft = ell(128 + sx * 40, 249, 7, 3);
      shade(c, ft, PAL.iron.m, { R, form: 0.3 });
    }
  }
  // twisted pole
  ironStand(c, R, 128, 90, 206, 9);
  c.save();
  c.clip(tube(128, 206, 9, 128, 90, 7.2));
  for (let y = 90; y < 206; y += 6) line(c, 120, y + 4, 136, y, 'rgba(0,0,0,0.55)', 1.6);
  c.restore();
  for (const y of [200, 150, 100]) {
    const k = ell(128, y, 10, 4);
    shade(c, k, cyl(c, 118, 0, 138, 0, PAL.brass, 0.3), { R, form: 0.2, rim: 0.5 });
  }
  // cage bowl
  const bowl = new Path2D();
  bowl.moveTo(100, 66);
  bowl.quadraticCurveTo(104, 96, 128, 98);
  bowl.quadraticCurveTo(152, 96, 156, 66);
  bowl.closePath();
  withBox(bowl, 100, 66, 156, 98);
  shade(c, bowl, cyl(c, 100, 0, 156, 0, PAL.iron, 0.3), { R, cast: [2, 4, 6, 0.6], scratches: 8 });
  // coals
  const coal = ell(128, 66, 28, 7);
  shade(c, coal, '#1a0a04', { R, form: 0, rim: 0 });
  glowBoth(f, 128, 66, 30, '#ff4a0a', 0.8, '#ffb040', 0.05, 0.6);
  // cage prongs
  for (let i = 0; i < 6; i++) {
    const a = (i / 5) * Math.PI;
    const x = 128 - Math.cos(a) * 30;
    const pr = tube(x, 70, 4, x - Math.cos(a) * 6, 38, 2.5);
    shade(c, pr, PAL.iron.l, { R, form: 0.3, rim: 0.4 });
  }
  fireBoth(f, 128, 70, 36, 72, fr / 4, 100 + fr);
  lightPool(c, 128, 40, 110, '#ff9a40', 0.5);
}

function decoBrazier(f, R, fr) {
  const c = f.c;
  floorShadow(c, 128, 250, 80, 10);
  // legs (claw feet)
  for (const sx of [-1, 1, 0]) {
    const leg = new Path2D();
    const bx = 128 + sx * 52;
    leg.moveTo(128 + sx * 30, 186);
    leg.quadraticCurveTo(bx + sx * 6, 210, bx, 246);
    leg.lineTo(bx - sx * 10, 246);
    leg.quadraticCurveTo(bx - sx * 6, 214, 128 + sx * 18, 186);
    leg.closePath();
    withBox(leg, Math.min(bx, 128 + sx * 30) - 12, 186, Math.max(bx, 128 + sx * 30) + 12, 246);
    if (sx === 0) continue;
    shade(c, leg, cyl(c, leg.box[0], 0, leg.box[2], 0, PAL.iron, 0.3), { R, cast: [2, 4, 6, 0.6], scratches: 6 });
    const claw = ell(bx - sx * 4, 246, 12, 5);
    shade(c, claw, cyl(c, bx - 16, 0, bx + 8, 0, PAL.brass, 0.3), { R, rim: 0.5 });
  }
  // bowl
  const bowl = new Path2D();
  bowl.moveTo(54, 140);
  bowl.bezierCurveTo(58, 186, 96, 200, 128, 200);
  bowl.bezierCurveTo(160, 200, 198, 186, 202, 140);
  bowl.closePath();
  withBox(bowl, 54, 140, 202, 200);
  shade(c, bowl, cyl(c, 54, 0, 202, 0, PAL.iron, 0.28), { R, cast: [3, 5, 8, 0.6], scratches: 20, grime: 0.6, rimR: 0.3 });
  // decorative band with rivets and skull rune
  c.save();
  c.clip(bowl);
  c.strokeStyle = rgba(PAL.brass.l, 0.8);
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(50, 156);
  c.quadraticCurveTo(128, 182, 206, 156);
  c.stroke();
  c.restore();
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    rivet(c, lerp(62, 194, t), 156 + Math.sin(t * Math.PI) * 12 - 1, 2.4, PAL.brass);
  }
  // rim
  const rimP = new Path2D();
  rimP.ellipse(128, 140, 76, 16, 0, 0, TAU);
  withBox(rimP, 52, 124, 204, 156);
  shade(c, rimP, cyl(c, 52, 0, 204, 0, PAL.iron, 0.3), { R, scratches: 8, rim: 0.6 });
  const inner = ell(128, 140, 68, 12);
  shade(c, inner, rg(c, 128, 140, 70, [[0, '#ff8a20'], [0.3, '#b02a04'], [0.7, '#3a0a02'], [1, '#100402']]), { R, form: 0, rim: 0, grime: 0.3 });
  // coal lumps
  for (let i = 0; i < 18; i++) {
    const x = 128 + rr(R, -58, 58), y = 140 + rr(R, -8, 6);
    const lump = ell(x, y, rr(R, 5, 9), rr(R, 3, 5));
    shade(c, lump, rg(c, x, y, 9, [[0, '#2a1208'], [1, '#080302']]), { R, form: 0, rim: 0.2, line: 0.6 });
    const e = E(f);
    e.save();
    e.globalCompositeOperation = 'lighter';
    e.strokeStyle = `rgba(255,${(rr(R, 60, 140)) | 0},20,${rr(R, 0.4, 0.9)})`;
    e.lineWidth = 1;
    e.stroke(lump);
    e.restore();
  }
  glowBoth(f, 128, 140, 70, '#ff4a0a', 0.7, '#ffb040', 0.05, 0.5);
  fireBoth(f, 128, 144, 110, 110, fr / 4, 200 + fr);
  lightPool(c, 128, 120, 150, '#ff9a40', 0.16);
}

function barrelBody(f, R, burst) {
  const c = f.c;
  const x0 = 72, x1 = 184, yT = 96, yB = 246;
  floorShadow(c, 128, 248, 70, 9);
  const body = new Path2D();
  body.moveTo(x0, yT);
  body.bezierCurveTo(x0 - 6, 140, x0 - 6, 200, x0, yB);
  body.quadraticCurveTo(128, yB + 14, x1, yB);
  body.bezierCurveTo(x1 + 6, 200, x1 + 6, 140, x1, yT);
  body.quadraticCurveTo(128, yT + 14, x0, yT);
  body.closePath();
  withBox(body, x0 - 6, yT, x1 + 6, yB + 14);
  const pal = { d: '#1a0604', m: '#6a1a0e', l: '#b23a1e', s: '#ffb090' };
  shade(c, body, cyl(c, x0 - 6, 0, x1 + 6, 0, pal, 0.28), { R, cast: [3, 5, 8, 0.6], scratches: 40, grime: 0.6, rimR: 0.35 });
  // hazard band
  const band = new Path2D();
  band.moveTo(x0 - 4, 150);
  band.quadraticCurveTo(128, 166, x1 + 4, 150);
  band.lineTo(x1 + 5, 184);
  band.quadraticCurveTo(128, 200, x0 - 5, 184);
  band.closePath();
  withBox(band, x0 - 5, 150, x1 + 5, 200);
  hazard(c, band, 10, 0.92, 0.7);
  shade(c, band, 'rgba(0,0,0,0)', { R, grime: 0.6, scratches: 20, form: 0.9, rim: 0.2 });
  c.save();
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = cyl(c, x0 - 6, 0, x1 + 6, 0, { d: 'rgba(0,0,0,0.75)', m: 'rgba(0,0,0,0.2)', l: 'rgba(255,255,255,0.05)', s: 'rgba(255,255,255,0.35)' }, 0.28);
  c.fill(band);
  c.restore();
  // ribs
  for (const y of [118, 214]) {
    const rib = new Path2D();
    rib.moveTo(x0 - 5, y);
    rib.quadraticCurveTo(128, y + 15, x1 + 5, y);
    rib.lineTo(x1 + 5, y + 6);
    rib.quadraticCurveTo(128, y + 21, x0 - 5, y + 6);
    rib.closePath();
    withBox(rib, x0 - 5, y, x1 + 5, y + 21);
    shade(c, rib, cyl(c, x0 - 5, 0, x1 + 5, 0, PAL.iron, 0.28), { R, rim: 0.5, scratches: 6, cast: [1, 3, 4, 0.6] });
  }
  if (!burst) {
    // flame warning diamond
    const dm = poly([128, 112, 146, 132, 128, 152, 110, 132]);
    void dm;
    const sym = poly([128, 120, 140, 134, 128, 148, 116, 134]);
    shade(c, sym, '#e8d8a0', { R, grime: 0.6, form: 0.3, line: 1.2 });
    c.fillStyle = '#1a0a04';
    c.beginPath();
    c.moveTo(128, 124);
    c.quadraticCurveTo(136, 134, 130, 144);
    c.quadraticCurveTo(124, 140, 126, 134);
    c.quadraticCurveTo(122, 138, 124, 144);
    c.quadraticCurveTo(118, 136, 128, 124);
    c.fill();
    // top lid
    const lid = ell(128, yT, 56, 12);
    shade(c, lid, rg(c, 120, yT - 4, 60, [[0, '#8a4a30'], [0.6, '#4a1a0e'], [1, '#1a0604']]), { R, scratches: 10, rim: 0.6, grime: 0.5 });
    const rimL = new Path2D();
    rimL.ellipse(128, yT, 56, 12, 0, 0, TAU);
    rimL.ellipse(128, yT, 50, 10, 0, 0, TAU);
    withBox(rimL, 72, yT - 12, 184, yT + 12);
    shade(c, rimL, cyl(c, 72, 0, 184, 0, PAL.iron, 0.3), { R, rim: 0.4 });
    const cap = ell(108, yT - 1, 8, 3.5);
    shade(c, cap, cyl(c, 100, 0, 116, 0, PAL.brass, 0.3), { R, rim: 0.5 });
    // leaking ooze (glowing green)
    const oz = new Path2D();
    oz.moveTo(146, yT + 6);
    oz.quadraticCurveTo(150, yT + 30, 148, yT + 44);
    oz.quadraticCurveTo(144, yT + 50, 142, yT + 42);
    oz.quadraticCurveTo(141, yT + 24, 138, yT + 8);
    oz.closePath();
    withBox(oz, 138, yT + 6, 150, yT + 50);
    shade(c, oz, '#5aff3a', { R, grime: 0, form: 0.3, rim: 0.5, line: 0.6 });
    glow(E(f), 146, yT + 30, 22, '#40ff20', 0.6, '#d0ffb0', 0.1);
    const pool = ell(146, yT + 2, 14, 4);
    shade(c, pool, '#60ff40', { R, grime: 0, form: 0, rim: 0 });
    glow(E(f), 146, yT + 2, 16, '#40ff20', 0.7);
  }
  return body;
}
function decoBarrel(f, R) {
  barrelBody(f, R, false);
}
function decoBarrelBurst(f, R) {
  const c = f.c;
  // scorched floor
  floorShadow(c, 128, 246, 110, 18, 0.75);
  c.save();
  c.translate(0, 70);
  c.scale(1, 0.75);
  c.translate(0, 20);
  barrelBody(f, R, true);
  c.restore();
  // erase the top with a jagged tear
  c.save();
  c.globalCompositeOperation = 'destination-out';
  const tear = new Path2D();
  tear.moveTo(40, 0);
  tear.lineTo(220, 0);
  let x = 220, y = 168;
  tear.lineTo(x, y);
  const RT = rng(33);
  while (x > 40) {
    x -= rr(RT, 6, 14);
    y = 160 + rr(RT, -14, 22) + Math.sin(x * 0.05) * 8;
    tear.lineTo(x, y);
  }
  tear.lineTo(40, 168);
  tear.closePath();
  c.fill(tear);
  c.restore();
  // inner wall + petals
  const inner = new Path2D();
  inner.ellipse(128, 180, 54, 14, 0, Math.PI, TAU);
  inner.lineTo(182, 196);
  inner.ellipse(128, 196, 54, 14, 0, 0, Math.PI, true);
  withBox(inner, 74, 166, 182, 210);
  shade(c, inner, '#0e0604', { R, form: 0.2, rim: 0 });
  for (let i = 0; i < 8; i++) {
    const a = Math.PI + (i / 7) * Math.PI;
    const bx = 128 + Math.cos(a) * 54, by = 178 + Math.sin(a) * 12;
    const tx = 128 + Math.cos(a) * rr(R, 62, 80), ty = by - rr(R, 18, 40);
    const pt = poly([bx - 9, by + 4, bx + 9, by + 4, tx + rr(R, -6, 6), ty]);
    shade(c, pt, lg(c, bx, by, tx, ty, [[0, '#3a1208'], [0.6, '#1a0a06'], [1, '#606060']]), { R, scratches: 3, rim: 0.4, form: 0.3, cast: [1, 2, 4, 0.5] });
  }
  // char + soot
  c.save();
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = rg(c, 128, 180, 90, [[0, 'rgba(0,0,0,0.75)'], [1, 'rgba(0,0,0,0.1)']]);
  c.fillRect(0, 100, 256, 156);
  c.restore();
  // embers inside
  for (let i = 0; i < 10; i++) {
    const ex = 128 + rr(R, -40, 40), ey = 186 + rr(R, -6, 8);
    glowBoth(f, ex, ey, rr(R, 3, 8), '#ff5a10', 0.9, '#ffd080', 0.2, 0.6);
  }
  glowBoth(f, 128, 188, 40, '#ff3a08', 0.4, '#ff9a40', 0.05, 0.3);
  // smoke wisp
  for (let i = 0; i < 5; i++) cloudPuff(c, 128 + rr(R, -20, 20), 150 - i * 26, 22 + i * 6, '#3a3632', 0.4 - i * 0.06, R);
}

function decoPillar(f, R) {
  const c = f.c;
  floorShadow(c, 128, 252, 90, 8);
  // base
  const base = poly([52, 256, 204, 256, 204, 232, 196, 222, 60, 222, 52, 232]);
  shade(c, base, plate(c, 52, 222, 204, 256, PAL.stone), { R, cast: [2, 4, 6, 0.5], scratches: 14, grime: 0.6 });
  const plinth = rrect(64, 206, 128, 18, 3);
  shade(c, plinth, cyl(c, 64, 0, 192, 0, PAL.stone, 0.3), { R, cast: [2, 3, 5, 0.5], grime: 0.6, scratches: 8 });
  // shaft with fluting
  const shaft = poly([76, 208, 180, 208, 176, 30, 80, 30]);
  shade(c, shaft, cyl(c, 76, 0, 180, 0, PAL.stone, 0.32), { R, cast: [2, 4, 6, 0.5], grime: 0.65, scratches: 24, scratchDir: Math.PI / 2, rimR: 0.2 });
  c.save();
  c.clip(shaft);
  for (let i = 0; i < 7; i++) {
    const x = 84 + i * 14.5;
    const sh = Math.abs(x - 128) / 52;
    c.fillStyle = `rgba(0,0,0,${0.25 + sh * 0.3})`;
    c.fillRect(x, 30, 5, 180);
    c.fillStyle = `rgba(255,240,220,${0.08 * (1 - sh)})`;
    c.fillRect(x - 2, 30, 2, 180);
  }
  // cracks + moss
  c.strokeStyle = 'rgba(10,8,6,0.75)';
  c.lineWidth = 1.2;
  for (let k = 0; k < 3; k++) {
    let x = rr(R, 86, 170), y = rr(R, 40, 180);
    c.beginPath();
    c.moveTo(x, y);
    for (let i = 0; i < 6; i++) {
      x += rr(R, -8, 8);
      y += rr(R, 4, 12);
      c.lineTo(x, y);
    }
    c.stroke();
  }
  for (let i = 0; i < 40; i++) {
    c.fillStyle = `rgba(${rr(R, 40, 70) | 0},${rr(R, 70, 100) | 0},30,${rr(R, 0.15, 0.4)})`;
    c.beginPath();
    c.ellipse(rr(R, 76, 120), rr(R, 170, 210), rr(R, 2, 6), rr(R, 1, 3), 0, 0, TAU);
    c.fill();
  }
  c.restore();
  // capital
  const cap1 = rrect(68, 18, 120, 16, 3);
  shade(c, cap1, cyl(c, 68, 0, 188, 0, PAL.stone, 0.3), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 8 });
  const cap2 = poly([56, 0, 200, 0, 200, 14, 188, 20, 68, 20, 56, 14]);
  shade(c, cap2, plate(c, 56, 0, 200, 20, PAL.stone), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 10 });
  // carved skull band
  skull(c, R, 128, 8, 0.32, 0, { pal: PAL.stone });
}

function decoTechPillar(f, R, fr = 0) {
  const c = f.c;
  floorShadow(c, 128, 252, 80, 8);
  const base = poly([60, 256, 196, 256, 196, 226, 184, 214, 72, 214, 60, 226]);
  shade(c, base, plate(c, 60, 214, 196, 256, PAL.gun), { R, cast: [2, 4, 6, 0.5], scratches: 16 });
  const top = poly([60, 0, 196, 0, 196, 26, 184, 38, 72, 38, 60, 26]);
  shade(c, top, plate(c, 60, 0, 196, 38, PAL.gun), { R, cast: [2, 4, 6, 0.5], scratches: 16 });
  const shaft = rrect(82, 36, 92, 180, 4);
  shade(c, shaft, cyl(c, 82, 0, 174, 0, PAL.gun, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 30, scratchDir: Math.PI / 2, rimR: 0.3 });
  // panels + glowing strips
  for (let i = 0; i < 4; i++) {
    const y = 48 + i * 42;
    const pn = rrect(90, y, 76, 34, 3);
    shade(c, pn, cyl(c, 90, 0, 166, 0, PAL.blued, 0.3), { R, scratches: 6, cast: [1, 2, 4, 0.6] });
    for (const [x, yy] of [[94, y + 4], [162, y + 4], [94, y + 30], [162, y + 30]]) screwHead(c, x, yy, 1.6, R);
  }
  for (const sx of [-1, 1]) {
    const st = rrect(128 + sx * 40 - 3, 40, 6, 172, 3);
    shade(c, st, '#032028', { R, form: 0, rim: 0, grime: 0, line: 1 });
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.clip(st);
      ctx.fillStyle = lg(ctx, 0, 40, 0, 212, [[0, '#1affe0'], [0.5, '#c8fff6'], [1, '#1affe0']]);
      ctx.globalAlpha = k ? 1 : 0.85;
      ctx.fillRect(0, 40, 256, 172);
      // pulse segments
      ctx.globalCompositeOperation = 'lighter';
      for (let j = 0; j < 6; j++) {
        const yy = 40 + ((j * 30 + fr * 8) % 172);
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.fillRect(0, yy, 256, 6);
      }
      ctx.restore();
    }
    glowBoth(f, 128 + sx * 40, 126, 70, '#10ffd0', 0.35, '#a0fff0', 0.02, 0.4);
  }
  // central core window
  const win = rrect(110, 90, 36, 80, 8);
  shade(c, win, '#020a10', { R, form: 0, rim: 0, grime: 0, line: 1.5, lineCol: '#555' });
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(win);
    ctx.fillStyle = lg(ctx, 110, 0, 146, 0, [[0, 'rgba(10,180,255,0.2)'], [0.5, '#bff4ff'], [1, 'rgba(10,180,255,0.2)']]);
    ctx.fillRect(110, 90, 36, 80);
    ctx.globalCompositeOperation = 'lighter';
    bolt(ctx, 128, 92, 128, 168, rng(fr + 70), { col: '#4ac8ff', w: 1.2, disp: 16, forks: 2 });
    ctx.restore();
  }
  // cables
  c.save();
  c.lineCap = 'round';
  for (const sx of [-1, 1]) {
    c.strokeStyle = '#0a0a0a';
    c.lineWidth = 7;
    c.beginPath();
    c.moveTo(128 + sx * 50, 210);
    c.bezierCurveTo(128 + sx * 70, 230, 128 + sx * 72, 240, 128 + sx * 66, 256);
    c.stroke();
    c.strokeStyle = 'rgba(160,170,150,0.35)';
    c.lineWidth = 1.5;
    c.stroke();
  }
  c.restore();
  const hz = rrect(70, 226, 116, 12, 2);
  hazard(c, hz, 6, 0.85);
  shade(c, hz, 'rgba(0,0,0,0)', { R, grime: 0.5, form: 0.3 });
}

function decoLamp(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 40, 6);
  const base = new Path2D();
  base.ellipse(128, 246, 34, 8, 0, 0, TAU);
  withBox(base, 94, 238, 162, 254);
  shade(c, base, cyl(c, 94, 0, 162, 0, PAL.iron, 0.3), { R, cast: [2, 3, 5, 0.5] });
  const cone = poly([110, 246, 146, 246, 134, 226, 122, 226]);
  shade(c, cone, cyl(c, 110, 0, 146, 0, PAL.iron, 0.3), { R, scratches: 4 });
  ironStand(c, R, 128, 60, 230, 7);
  // arm and hanging lamp
  const arm = new Path2D();
  arm.moveTo(126, 62);
  arm.quadraticCurveTo(128, 34, 160, 34);
  arm.lineTo(176, 34);
  arm.lineTo(176, 40);
  arm.lineTo(160, 40);
  arm.quadraticCurveTo(134, 40, 132, 62);
  arm.closePath();
  withBox(arm, 126, 34, 176, 62);
  shade(c, arm, PAL.iron.m, { R, form: 0.4, rim: 0.5, cast: [2, 3, 5, 0.5] });
  line(c, 170, 40, 170, 58, '#222', 2);
  // lamp shade
  const sh = new Path2D();
  sh.moveTo(156, 76);
  sh.quadraticCurveTo(158, 56, 170, 56);
  sh.quadraticCurveTo(182, 56, 184, 76);
  sh.closePath();
  withBox(sh, 156, 56, 184, 76);
  shade(c, sh, cyl(c, 156, 0, 184, 0, PAL.brass, 0.3), { R, cast: [2, 3, 5, 0.5], rim: 0.5 });
  // caged bulb
  const bulb = ell(170, 88, 11, 14);
  shade(c, bulb, rg(c, 168, 86, 14, [[0, '#ffffff'], [0.4, '#ffe0a0'], [1, '#c08030']]), { R, form: 0, rim: 0, grime: 0 });
  glowBoth(f, 170, 88, 60, '#ffb040', 0.9, '#fff4d0', 0.1, 0.5);
  glow(E(f), 170, 88, 14, '#ffe8b0', 1, '#ffffff', 0.4);
  c.save();
  c.strokeStyle = '#1a1612';
  c.lineWidth = 1.8;
  for (let i = -2; i <= 2; i++) {
    c.beginPath();
    c.moveTo(160 + (i + 2) * 5, 76);
    c.quadraticCurveTo(170 + i * 9, 104, 170, 106);
    c.stroke();
  }
  c.beginPath();
  c.ellipse(170, 90, 12, 3, 0, 0, TAU);
  c.stroke();
  c.restore();
  lightPool(c, 170, 88, 80, '#ffc060', 0.5);
}

function candle(f, R, x, y, h, w = 7, fr = 0) {
  const c = f.c;
  const body = rrect(x - w / 2, y - h, w, h, 2);
  shade(c, body, cyl(c, x - w / 2, 0, x + w / 2, 0, { d: '#5a4a30', m: '#c8b890', l: '#f0e6cc', s: '#ffffff' }, 0.3), { R, form: 0.2, rim: 0.2, line: 0.6, cast: [1, 2, 3, 0.5] });
  // drips
  c.fillStyle = '#efe4c8';
  for (let i = 0; i < 2; i++) {
    const dx = x + rr(R, -w / 2, w / 2);
    c.beginPath();
    c.ellipse(dx, y - h + rr(R, 4, 10), 1.4, rr(R, 3, 6), 0, 0, TAU);
    c.fill();
  }
  line(c, x, y - h, x, y - h - 3, '#111', 1);
  // flame
  const fl = flamePath(x, y - h - 1, 3.2, 13 + Math.sin(fr * 1.7 + x) * 2, rng(x * 3 + fr), Math.sin(fr * 2.1 + x) * 0.3);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = lg(ctx, 0, y - h, 0, y - h - 15, [[0, '#ffffff'], [0.3, '#ffd060'], [0.8, '#ff6a10'], [1, 'rgba(255,60,0,0)']]);
    ctx.fill(fl);
    ctx.restore();
  }
  glowBoth(f, x, y - h - 6, 22, '#ffa030', 0.7, '#fff0c0', 0.08, 0.5);
}

function decoChandelier(f, R) {
  const c = f.c;
  // chain from the top
  for (let i = 0; i < 6; i++) {
    const y = i * 10;
    const lk = new Path2D();
    lk.ellipse(128, y + 5, i % 2 ? 2 : 4, 6, 0, 0, TAU);
    lk.ellipse(128, y + 5, i % 2 ? 0.5 : 2, 4, 0, 0, TAU);
    withBox(lk, 122, y - 1, 134, y + 11);
    shade(c, lk, PAL.iron.l, { R, form: 0.3, rim: 0.4 });
  }
  // three chains to the ring
  for (const x of [60, 128, 196]) line(c, 128, 60, x, 104, '#2a2622', 2);
  // central boss
  const boss = ell(128, 66, 10, 10);
  shade(c, boss, rg(c, 125, 63, 11, [[0, PAL.brass.s], [0.4, PAL.brass.l], [1, PAL.brass.d]]), { R, rim: 0.4 });
  // ring
  const back = new Path2D();
  back.ellipse(128, 112, 74, 18, 0, Math.PI, TAU);
  back.ellipse(128, 112, 66, 14, 0, TAU, Math.PI, true);
  back.closePath();
  withBox(back, 54, 94, 202, 112);
  shade(c, back, PAL.iron.m, { R, form: 0.4 });
  const candlesBack = [];
  const candlesFront = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.2;
    const x = 128 + Math.cos(a) * 70, y = 112 + Math.sin(a) * 16;
    (Math.sin(a) < 0 ? candlesBack : candlesFront).push([x, y]);
  }
  for (const [x, y] of candlesBack) candle(f, R, x, y - 2, 16, 6);
  const front = new Path2D();
  front.ellipse(128, 112, 74, 18, 0, 0, Math.PI);
  front.lineTo(54, 118);
  front.ellipse(128, 118, 74, 18, 0, Math.PI, 0, true);
  front.closePath();
  withBox(front, 54, 112, 202, 136);
  shade(c, front, cyl(c, 54, 0, 202, 0, PAL.iron, 0.3), { R, scratches: 10, rim: 0.5, cast: [2, 4, 6, 0.5] });
  // spikes/drops below
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const a = Math.PI * (1 - t);
    const x = 128 + Math.cos(a) * 72, y = 118 + Math.sin(a) * 18;
    const sp = poly([x - 3, y, x + 3, y, x, y + 12 + (i % 2) * 6]);
    shade(c, sp, PAL.iron.l, { R, form: 0.3, rim: 0.3 });
  }
  for (const [x, y] of candlesFront) {
    const cup = ell(x, y + 1, 7, 3);
    shade(c, cup, PAL.brass.l, { R, form: 0.3 });
    candle(f, R, x, y, 18, 7);
  }
  // skull pendant
  skull(c, R, 128, 152, 0.45, 0);
  line(c, 128, 122, 128, 138, '#2a2622', 1.5);
}

function decoPlant(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 54, 8);
  // dead branches
  const branch = (x, y, ang, len, w, d) => {
    if (d <= 0 || len < 4) return;
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    const mx = (x + x2) / 2 + rr(R, -len * 0.15, len * 0.15), my = (y + y2) / 2 + rr(R, -len * 0.1, len * 0.1);
    c.strokeStyle = mix('#2a1a10', '#5a4030', d / 6);
    c.lineWidth = w;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(mx, my, x2, y2);
    c.stroke();
    c.strokeStyle = 'rgba(200,170,130,0.25)';
    c.lineWidth = w * 0.3;
    c.beginPath();
    c.moveTo(x - w * 0.2, y);
    c.quadraticCurveTo(mx - w * 0.2, my, x2 - w * 0.2, y2);
    c.stroke();
    const n = d > 3 ? 2 : R() < 0.7 ? 2 : 1;
    for (let i = 0; i < n; i++) branch(x2, y2, ang + rr(R, -0.7, 0.7), len * rr(R, 0.6, 0.8), w * 0.68, d - 1);
    if (d <= 2 && R() < 0.6) {
      // withered leaf
      c.fillStyle = mix('#4a3a1a', '#7a5a2a', R());
      c.beginPath();
      c.ellipse(x2, y2 + 3, 2.5, 5, rr(R, -1, 1), 0, TAU);
      c.fill();
    }
  };
  branch(128, 176, -Math.PI / 2, 40, 9, 6);
  branch(122, 178, -Math.PI / 2 - 0.5, 34, 6, 5);
  branch(134, 178, -Math.PI / 2 + 0.55, 30, 6, 5);
  // drooping dead leaves at the rim
  for (let i = 0; i < 7; i++) {
    const x = 92 + i * 12;
    const lf = new Path2D();
    lf.moveTo(x, 178);
    lf.quadraticCurveTo(x + rr(R, -16, 16), 182 + rr(R, 4, 12), x + rr(R, -18, 18), 196 + rr(R, 0, 14));
    lf.quadraticCurveTo(x + 4, 186, x + 6, 178);
    lf.closePath();
    withBox(lf, x - 18, 178, x + 18, 210);
    shade(c, lf, mix('#3a2a10', '#6a5022', R()), { R, form: 0.3, rim: 0.2, line: 0.6 });
  }
  // pot
  const pot = new Path2D();
  pot.moveTo(84, 182);
  pot.lineTo(172, 182);
  pot.quadraticCurveTo(170, 230, 152, 248);
  pot.lineTo(104, 248);
  pot.quadraticCurveTo(86, 230, 84, 182);
  pot.closePath();
  withBox(pot, 84, 182, 172, 248);
  const clay = { d: '#2a0e06', m: '#7a3a1e', l: '#b8643a', s: '#f0b080' };
  shade(c, pot, cyl(c, 84, 0, 172, 0, clay, 0.3), { R, cast: [2, 4, 6, 0.6], scratches: 14, grime: 0.6, rimR: 0.2 });
  const lip = rrect(78, 172, 100, 16, 5);
  shade(c, lip, cyl(c, 78, 0, 178, 0, clay, 0.3), { R, cast: [2, 3, 5, 0.6], grime: 0.5 });
  const soil = ell(128, 175, 44, 5);
  shade(c, soil, '#1a0e08', { R, form: 0, rim: 0 });
  // crack + painted band
  c.save();
  c.clip(pot);
  c.strokeStyle = 'rgba(10,4,0,0.8)';
  c.lineWidth = 1.4;
  c.beginPath();
  c.moveTo(140, 186);
  c.lineTo(146, 200);
  c.lineTo(142, 212);
  c.lineTo(150, 230);
  c.stroke();
  c.strokeStyle = 'rgba(30,10,0,0.6)';
  c.lineWidth = 2;
  for (let i = 0; i < 6; i++) {
    const x = 92 + i * 15;
    c.beginPath();
    c.moveTo(x, 206);
    c.lineTo(x + 7, 198);
    c.lineTo(x + 14, 206);
    c.stroke();
  }
  c.restore();
}

function decoBones(f, R) {
  const c = f.c;
  floorShadow(c, 128, 248, 100, 12);
  // scattered long bones
  const bones = [[50, 240, 120, 228, 8], [150, 244, 214, 230, 8], [90, 236, 70, 206, 6], [170, 226, 120, 214, 7], [60, 222, 110, 212, 6]];
  for (const b of bones) boneShape(c, R, ...b);
  // skull pile
  const sk = [[90, 222, 0.9, -0.2], [166, 224, 0.9, 0.25], [128, 230, 1.0, 0.05], [108, 196, 0.85, -0.1], [150, 196, 0.85, 0.15], [128, 168, 0.9, 0]];
  for (const [x, y, s, r] of sk) skull(c, R, x, y, s, r);
  boneShape(c, R, 70, 190, 104, 172, 6);
  // ribs
  c.save();
  c.strokeStyle = PAL.bone.l;
  c.lineWidth = 3;
  c.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    c.beginPath();
    c.arc(196, 222 - i * 6, 20 - i * 2, Math.PI * 1.05, Math.PI * 1.75);
    c.stroke();
  }
  c.restore();
  // blood stains
  c.save();
  c.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 10; i++) {
    c.fillStyle = `rgba(80,0,0,${rr(R, 0.2, 0.45)})`;
    c.beginPath();
    c.ellipse(rr(R, 60, 200), rr(R, 160, 245), rr(R, 4, 12), rr(R, 3, 8), rr(R, 0, 3), 0, TAU);
    c.fill();
  }
  c.restore();
}

function decoTable(f, R, fr = 0) {
  const c = f.c;
  floorShadow(c, 128, 250, 112, 10);
  // legs
  for (const [x, back] of [[44, 0], [206, 0], [62, 1], [188, 1]]) {
    const lg2 = rrect(x - 7, back ? 168 : 176, 14, back ? 68 : 76, 3);
    woodPart(c, R, lg2, Math.PI / 2, DWOOD, { cast: [2, 4, 6, 0.5], lines: 8 });
    if (!back) {
      const ft = rrect(x - 9, 240, 18, 10, 3);
      shade(c, ft, plate(c, x - 9, 240, x + 9, 250, PAL.iron), { R, form: 0.3 });
    }
  }
  // stretcher
  const st = rrect(52, 214, 152, 8, 3);
  woodPart(c, R, st, 0, DWOOD, { lines: 6 });
  // top: surface + edge
  const top = poly([28, 160, 228, 160, 212, 136, 44, 136]);
  woodPart(c, R, top, 0, WOOD, { cast: [2, 4, 6, 0.5], lines: 40 });
  const edge = rrect(26, 158, 204, 16, 3);
  woodPart(c, R, edge, 0, DWOOD, { cast: [2, 3, 5, 0.5], lines: 14 });
  for (const x of [36, 220]) rivet(c, x, 166, 2.6, PAL.iron);
  // stains + knife marks
  c.save();
  c.clip(top);
  c.fillStyle = 'rgba(60,0,0,0.4)';
  c.beginPath();
  c.ellipse(170, 150, 20, 5, 0.1, 0, TAU);
  c.fill();
  for (let i = 0; i < 6; i++) line(c, rr(R, 60, 200), rr(R, 140, 158), rr(R, 60, 200), rr(R, 140, 158), 'rgba(20,8,2,0.5)', 0.8);
  c.restore();
  // open book
  const bk = poly([76, 150, 108, 146, 110, 138, 80, 142]);
  shade(c, bk, '#e6d8b0', { R, grime: 0.5, form: 0.3, line: 0.8 });
  const bk2 = poly([108, 146, 136, 150, 134, 142, 110, 138]);
  shade(c, bk2, '#d8c8a0', { R, grime: 0.5, form: 0.3, line: 0.8 });
  for (let i = 0; i < 3; i++) {
    line(c, 84, 143 + i * 2, 104, 140 + i * 2, 'rgba(40,20,10,0.5)', 0.6);
    line(c, 114, 140 + i * 2, 130, 143 + i * 2, 'rgba(40,20,10,0.5)', 0.6);
  }
  // goblet
  const gb = new Path2D();
  gb.moveTo(176, 126);
  gb.quadraticCurveTo(178, 140, 184, 140);
  gb.quadraticCurveTo(190, 140, 192, 126);
  gb.closePath();
  withBox(gb, 176, 126, 192, 140);
  shade(c, gb, cyl(c, 176, 0, 192, 0, PAL.brass, 0.3), { R, rim: 0.5 });
  line(c, 184, 140, 184, 148, PAL.brass.m, 2.5);
  shade(c, ell(184, 149, 6, 2), PAL.brass.l, { R, form: 0.3 });
  // candles in holders
  for (const [x, y, h] of [[58, 146, 34], [150, 144, 24], [206, 148, 40]]) {
    const hol = ell(x, y, 9, 3);
    shade(c, hol, cyl(c, x - 9, 0, x + 9, 0, PAL.iron, 0.3), { R, form: 0.2 });
    candle(f, R, x, y - 1, h, 8, fr);
  }
  // wax puddles
  c.fillStyle = 'rgba(240,230,200,0.7)';
  c.beginPath();
  c.ellipse(64, 150, 8, 2, 0, 0, TAU);
  c.fill();
}

function decoStatue(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 86, 9);
  const P = PAL.stone;
  // pedestal
  const ped = poly([62, 256, 194, 256, 194, 236, 184, 226, 72, 226, 62, 236]);
  shade(c, ped, plate(c, 62, 226, 194, 256, P), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 12 });
  const ped2 = rrect(76, 186, 104, 44, 3);
  shade(c, ped2, cyl(c, 76, 0, 180, 0, P, 0.3), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 10 });
  c.save();
  c.fillStyle = 'rgba(0,0,0,0.45)';
  c.font = 'bold 11px serif';
  c.textAlign = 'center';
  c.fillText('ᚹ ᚨ ᛞ', 128, 212);
  c.restore();
  // wings (behind)
  for (const sx of [-1, 1]) {
    const w = new Path2D();
    w.moveTo(128 + sx * 16, 112);
    w.bezierCurveTo(128 + sx * 50, 60, 128 + sx * 90, 40, 128 + sx * 104, 30);
    w.lineTo(128 + sx * 96, 70);
    w.lineTo(128 + sx * 104, 78);
    w.lineTo(128 + sx * 88, 104);
    w.lineTo(128 + sx * 94, 118);
    w.lineTo(128 + sx * 72, 132);
    w.lineTo(128 + sx * 70, 150);
    w.quadraticCurveTo(128 + sx * 44, 140, 128 + sx * 26, 150);
    w.closePath();
    withBox(w, Math.min(128 + sx * 104, 128 + sx * 16), 30, Math.max(128 + sx * 104, 128 + sx * 16), 150);
    shade(c, w, lg(c, 128, 30, 128 + sx * 100, 150, [[0, P.l], [0.5, P.m], [1, P.d]]), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 10 });
    c.save();
    c.clip(w);
    c.strokeStyle = 'rgba(0,0,0,0.45)';
    c.lineWidth = 1.5;
    for (const [tx, ty] of [[96, 70], [88, 104], [72, 132]]) {
      c.beginPath();
      c.moveTo(128 + sx * 20, 118);
      c.quadraticCurveTo(128 + sx * (tx - 20), ty - 10, 128 + sx * tx, ty);
      c.stroke();
    }
    c.restore();
  }
  // crouched body
  const body = blob([128, 96, 154, 110, 164, 140, 162, 176, 146, 190, 110, 190, 94, 176, 92, 140, 102, 110]);
  shade(c, body, rg(c, 116, 124, 80, [[0, P.s], [0.3, P.l], [0.75, P.m], [1, P.d]]), { R, cast: [2, 4, 6, 0.6], grime: 0.65, scratches: 16, rimR: 0.25 });
  // legs / haunches
  for (const sx of [-1, 1]) {
    const leg = blob([128 + sx * 20, 150, 128 + sx * 44, 156, 128 + sx * 46, 184, 128 + sx * 38, 192, 128 + sx * 16, 188]);
    shade(c, leg, rg(c, 128 + sx * 30, 160, 40, [[0, P.l], [1, P.d]]), { R, cast: [2, 4, 6, 0.5], grime: 0.6 });
    // claws
    for (let i = 0; i < 3; i++) {
      const cx = 128 + sx * (22 + i * 8);
      const cl = poly([cx - 3, 186, cx + 3, 186, cx + sx * 2, 194]);
      shade(c, cl, P.d, { R, form: 0.2, rim: 0.3 });
    }
  }
  // arms clutching knees
  for (const sx of [-1, 1]) {
    const arm = tube(128 + sx * 28, 120, 16, 128 + sx * 18, 168, 12, 1);
    shade(c, arm, lg(c, 128 + sx * 36, 0, 128 + sx * 10, 0, [[0, P.l], [1, P.d]]), { R, cast: [2, 4, 6, 0.6], grime: 0.6 });
  }
  // head with horns
  for (const sx of [-1, 1]) {
    const horn = new Path2D();
    horn.moveTo(128 + sx * 8, 80);
    horn.quadraticCurveTo(128 + sx * 30, 70, 128 + sx * 34, 44);
    horn.quadraticCurveTo(128 + sx * 24, 64, 128 + sx * 14, 90);
    horn.closePath();
    withBox(horn, 128 + Math.min(sx * 8, sx * 34), 44, 128 + Math.max(sx * 8, sx * 34), 90);
    shade(c, horn, lg(c, 128, 90, 128 + sx * 34, 44, [[0, P.m], [1, P.l]]), { R, cast: [2, 3, 5, 0.5], grime: 0.5 });
  }
  const head = blob([128, 72, 146, 82, 148, 104, 138, 118, 128, 122, 118, 118, 108, 104, 110, 82]);
  shade(c, head, rg(c, 122, 90, 30, [[0, P.s], [0.4, P.l], [1, P.d]]), { R, cast: [2, 4, 6, 0.6], grime: 0.6, scratches: 6 });
  // brow, snout, fangs
  c.fillStyle = 'rgba(0,0,0,0.6)';
  c.beginPath();
  c.moveTo(112, 92);
  c.lineTo(126, 96);
  c.lineTo(126, 100);
  c.lineTo(114, 98);
  c.closePath();
  c.moveTo(144, 92);
  c.lineTo(130, 96);
  c.lineTo(130, 100);
  c.lineTo(142, 98);
  c.closePath();
  c.fill();
  c.fillStyle = 'rgba(0,0,0,0.55)';
  c.fillRect(118, 108, 20, 4);
  c.fillStyle = P.l;
  for (const x of [120, 134]) {
    c.beginPath();
    c.moveTo(x, 108);
    c.lineTo(x + 2, 116);
    c.lineTo(x + 4, 108);
    c.fill();
  }
  // faint ember eyes
  glowBoth(f, 119, 97, 6, '#ff3010', 0.9, '#ffb080', 0.25, 0.6);
  glowBoth(f, 137, 97, 6, '#ff3010', 0.9, '#ffb080', 0.25, 0.6);
  // moss / bird droppings
  c.save();
  c.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 30; i++) {
    c.fillStyle = R() < 0.5 ? `rgba(60,90,30,${rr(R, 0.15, 0.35)})` : `rgba(220,220,210,${rr(R, 0.1, 0.25)})`;
    c.beginPath();
    c.ellipse(rr(R, 70, 190), rr(R, 60, 230), rr(R, 1, 4), rr(R, 1, 3), 0, 0, TAU);
    c.fill();
  }
  c.restore();
}

function decoCage(f, R) {
  const c = f.c;
  // chain
  for (let i = 0; i < 5; i++) {
    const y = i * 10;
    const lk = new Path2D();
    lk.ellipse(128, y + 5, i % 2 ? 2 : 4, 6, 0, 0, TAU);
    lk.ellipse(128, y + 5, i % 2 ? 0.5 : 2, 4, 0, 0, TAU);
    withBox(lk, 122, y - 1, 134, y + 11);
    shade(c, lk, PAL.iron.l, { R, form: 0.3, rim: 0.4 });
  }
  const top = new Path2D();
  top.moveTo(80, 76);
  top.quadraticCurveTo(128, 30, 176, 76);
  top.closePath();
  withBox(top, 80, 46, 176, 76);
  // back bars
  for (let i = 0; i < 7; i++) {
    const x = 84 + i * 14.6;
    line(c, x, 76, x, 210, '#16120e', 3);
  }
  // skeleton inside (slumped)
  skull(c, R, 118, 128, 0.8, -0.35);
  c.save();
  c.strokeStyle = PAL.bone.l;
  c.lineCap = 'round';
  c.lineWidth = 4;
  c.beginPath();
  c.moveTo(124, 150);
  c.quadraticCurveTo(132, 170, 130, 196);
  c.stroke();
  c.lineWidth = 2.5;
  for (let i = 0; i < 5; i++) {
    c.beginPath();
    c.arc(130, 160 + i * 7, 14 - i, Math.PI * 0.15, Math.PI * 0.85);
    c.stroke();
  }
  c.restore();
  boneShape(c, R, 112, 152, 96, 186, 5);
  boneShape(c, R, 96, 186, 104, 204, 4);
  boneShape(c, R, 144, 158, 156, 190, 5);
  boneShape(c, R, 120, 200, 150, 204, 6);
  // cage floor
  const fl = new Path2D();
  fl.ellipse(128, 210, 50, 12, 0, 0, TAU);
  withBox(fl, 78, 198, 178, 222);
  shade(c, fl, cyl(c, 78, 0, 178, 0, PAL.iron, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 8 });
  // front bars
  for (let i = 0; i < 7; i++) {
    const x = 80 + i * 16;
    const b = rrect(x - 2.5, 72, 5, 140, 2);
    shade(c, b, cyl(c, x - 2.5, 0, x + 2.5, 0, PAL.iron, 0.3), { R, form: 0.2, rim: 0.4, line: 0.6 });
  }
  shade(c, top, cyl(c, 80, 0, 176, 0, PAL.iron, 0.3), { R, scratches: 8, cast: [2, 4, 6, 0.5] });
  for (const y of [76, 140, 206]) {
    const ring = rrect(78, y - 3, 100, 7, 3);
    shade(c, ring, cyl(c, 0, y - 3, 0, y + 4, PAL.iron, 0.3), { R, rim: 0.5, scratches: 6 });
  }
  // hanging arm bone through bars
  boneShape(c, R, 150, 170, 186, 214, 4);
  const ring = ell(128, 48, 8, 8);
  shade(c, ring, PAL.iron.m, { R, form: 0.3, rim: 0.4 });
}

function decoCrystal(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 80, 9);
  glowBoth(f, 128, 170, 120, '#8a3aff', 0.35, '#e0c0ff', 0.02, 0.3);
  // rock base
  const rock = blob([50, 248, 70, 214, 110, 204, 150, 206, 196, 216, 210, 248]);
  shade(c, rock, rg(c, 110, 210, 90, [[0, '#5a5450'], [0.6, '#2a2624'], [1, '#0e0c0a']]), { R, cast: [2, 4, 6, 0.5], grime: 0.6, scratches: 14 });
  const crystals = [[100, 222, -0.35, 26, 120], [150, 220, 0.3, 24, 110], [128, 216, 0.02, 32, 180], [76, 236, -0.7, 16, 70], [180, 234, 0.75, 16, 74], [114, 230, -0.15, 14, 60], [160, 234, 0.1, 12, 50]];
  crystals.sort((a, b) => b[4] - a[4]);
  for (const [x, y, ang, w, h] of crystals) {
    c.save();
    c.translate(x, y);
    c.rotate(ang);
    const L = poly([-w / 2, 0, -w / 2, -h * 0.8, 0, -h, 0, 0]);
    const Rr = poly([0, 0, 0, -h, w / 2, -h * 0.8, w / 2, 0]);
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.save();
      ctx.fillStyle = lg(ctx, 0, 0, 0, -h, [[0, k ? 'rgba(80,20,200,0.6)' : '#3a1a8a'], [0.6, k ? '#a060ff' : '#8a5aff'], [1, k ? '#f0e0ff' : '#e8d8ff']]);
      ctx.fill(L);
      ctx.fillStyle = lg(ctx, 0, 0, 0, -h, [[0, k ? 'rgba(40,10,120,0.5)' : '#1a0a4a'], [0.6, k ? '#6a2ad0' : '#4a2aa0'], [1, k ? '#c8a0ff' : '#a888ff']]);
      ctx.fill(Rr);
      if (k) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = lg(ctx, 0, 0, 0, -h, [[0, 'rgba(160,100,255,0)'], [1, 'rgba(255,240,255,0.6)']]);
        ctx.fillRect(-w / 2, -h, w, h);
      }
      ctx.restore();
    }
    c.strokeStyle = 'rgba(30,0,80,0.9)';
    c.lineWidth = 1.2;
    c.stroke(L);
    c.stroke(Rr);
    line(c, -w / 4, -h * 0.1, -w / 4, -h * 0.85, 'rgba(255,255,255,0.4)', 1.2);
    line(c, 0, 0, 0, -h, 'rgba(255,255,255,0.5)', 0.8);
    c.restore();
  }
  for (let i = 0; i < 6; i++) sparkle(f, rr(R, 70, 190), rr(R, 50, 200), rr(R, 4, 9), '#e0c8ff', 0.9);
}

function decoSkullPole(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 40, 7);
  // rock mound at base
  const mound = blob([86, 252, 100, 232, 128, 226, 156, 232, 170, 252]);
  shade(c, mound, rg(c, 120, 230, 50, [[0, '#4a3a2e'], [1, '#14100c']]), { R, cast: [2, 3, 5, 0.5], grime: 0.6 });
  // spike pole
  const pole = poly([122, 240, 134, 240, 130, 26, 128, 6, 126, 26]);
  woodPart(c, R, pole, Math.PI / 2, DWOOD, { cast: [2, 4, 6, 0.5], lines: 10 });
  const tip = poly([126, 30, 130, 30, 128, 4]);
  shade(c, tip, PAL.iron.l, { R, form: 0.3, rim: 0.4 });
  // impaled skulls
  for (const [y, s, r] of [[200, 1.0, 0.08], [140, 1.05, -0.1], [80, 0.95, 0.15]]) {
    skull(c, R, 128, y, s, r);
  }
  // bindings
  for (const y of [230, 170, 112, 56]) {
    for (let i = 0; i < 3; i++) line(c, 120, y + i * 3, 136, y + i * 3 + 2, '#2a1a0c', 1.6);
  }
  // blood drips
  c.save();
  for (let i = 0; i < 8; i++) {
    const x = 124 + rr(R, -2, 8), y0 = rr(R, 30, 200);
    const L = rr(R, 8, 30);
    c.strokeStyle = `rgba(${rr(R, 90, 140) | 0},0,0,0.85)`;
    c.lineWidth = rr(R, 1.2, 2.4);
    c.beginPath();
    c.moveTo(x, y0);
    c.lineTo(x, y0 + L);
    c.stroke();
    c.fillStyle = c.strokeStyle;
    c.beginPath();
    c.arc(x, y0 + L, c.lineWidth * 0.9, 0, TAU);
    c.fill();
  }
  c.restore();
  // candle glow eyes on the top skull
  glowBoth(f, 120, 75, 6, '#ffa030', 0.6, '#ffe0a0', 0.2, 0.4);
  glowBoth(f, 136, 75, 6, '#ffa030', 0.6, '#ffe0a0', 0.2, 0.4);
}

function decoArmorStand(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 60, 8);
  const base = poly([84, 252, 172, 252, 166, 238, 90, 238]);
  woodPart(c, R, base, 0, DWOOD, { cast: [2, 3, 5, 0.5], lines: 10 });
  ironStand(c, R, 128, 60, 240, 8);
  const S = PAL.steel;
  // legs (greaves)
  for (const sx of [-1, 1]) {
    const lgp = tube(128 + sx * 16, 172, 24, 128 + sx * 18, 236, 18, 0);
    shade(c, lgp, cyl(c, 128 + sx * 16 - 14, 0, 128 + sx * 16 + 14, 0, S, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 10 });
    const knee = ell(128 + sx * 16, 200, 13, 9);
    shade(c, knee, rg(c, 124 + sx * 16, 196, 14, [[0, S.s], [0.3, S.l], [1, S.d]]), { R, rim: 0.4 });
    const boot = rrect(128 + sx * 18 - 13, 232, 26, 10, 4);
    shade(c, boot, cyl(c, 0, 232, 0, 242, S, 0.3), { R, form: 0.2 });
  }
  // tassets / skirt
  const sk = poly([94, 150, 162, 150, 170, 186, 86, 186]);
  shade(c, sk, cyl(c, 86, 0, 170, 0, S, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 12 });
  c.save();
  c.clip(sk);
  for (let i = 0; i < 3; i++) line(c, 80, 160 + i * 10, 176, 160 + i * 10, 'rgba(0,0,0,0.6)', 2);
  line(c, 128, 150, 128, 186, 'rgba(0,0,0,0.6)', 2);
  c.restore();
  // breastplate
  const bp = new Path2D();
  bp.moveTo(92, 92);
  bp.quadraticCurveTo(128, 84, 164, 92);
  bp.quadraticCurveTo(170, 126, 160, 154);
  bp.quadraticCurveTo(128, 162, 96, 154);
  bp.quadraticCurveTo(86, 126, 92, 92);
  bp.closePath();
  withBox(bp, 86, 84, 170, 162);
  shade(c, bp, rg(c, 116, 110, 60, [[0, S.s], [0.2, S.l], [0.6, S.m], [1, S.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 20, grime: 0.45, rimR: 0.3 });
  line(c, 128, 90, 128, 158, 'rgba(255,255,255,0.35)', 1.5);
  // tabard
  const tb = poly([116, 120, 140, 120, 144, 214, 128, 204, 112, 214]);
  shade(c, tb, lg(c, 0, 120, 0, 214, [[0, '#8a1010'], [1, '#3a0404']]), { R, grime: 0.5, form: 0.3, line: 0.8 });
  c.fillStyle = PAL.gold.l;
  c.beginPath();
  c.moveTo(128, 136);
  c.lineTo(134, 146);
  c.lineTo(128, 160);
  c.lineTo(122, 146);
  c.closePath();
  c.fill();
  // pauldrons
  for (const sx of [-1, 1]) {
    for (let i = 2; i >= 0; i--) {
      const p = new Path2D();
      const x = 128 + sx * (44 + i * 2), y = 96 + i * 10;
      p.ellipse(x, y, 24 - i * 2, 14, sx * 0.3, Math.PI, TAU);
      p.closePath();
      withBox(p, x - 24, y - 14, x + 24, y);
      shade(c, p, cyl(c, x - 24, 0, x + 24, 0, S, 0.3), { R, cast: [2, 3, 5, 0.6], scratches: 6, rim: 0.6 });
    }
    // gauntlet arm hanging
    const arm = tube(128 + sx * 50, 120, 18, 128 + sx * 52, 170, 14, 1);
    shade(c, arm, cyl(c, 128 + sx * 50 - 10, 0, 128 + sx * 50 + 10, 0, S, 0.3), { R, cast: [2, 4, 6, 0.5], scratches: 6 });
  }
  // gorget + helmet
  const gor = rrect(110, 74, 36, 16, 5);
  shade(c, gor, cyl(c, 110, 0, 146, 0, S, 0.3), { R, cast: [2, 3, 5, 0.6] });
  const helm = new Path2D();
  helm.moveTo(108, 78);
  helm.quadraticCurveTo(104, 30, 128, 26);
  helm.quadraticCurveTo(152, 30, 148, 78);
  helm.quadraticCurveTo(128, 84, 108, 78);
  helm.closePath();
  withBox(helm, 104, 26, 152, 84);
  shade(c, helm, rg(c, 120, 44, 40, [[0, S.s], [0.25, S.l], [0.7, S.m], [1, S.d]]), { R, cast: [2, 4, 6, 0.6], scratches: 10 });
  // visor slit + crest
  c.fillStyle = '#050505';
  c.fillRect(112, 52, 32, 4);
  for (let i = 0; i < 5; i++) c.fillRect(118 + i * 4.5, 60, 2, 10);
  const crest = new Path2D();
  crest.moveTo(126, 26);
  crest.quadraticCurveTo(128, 6, 150, 4);
  crest.quadraticCurveTo(140, 14, 132, 28);
  crest.closePath();
  withBox(crest, 126, 4, 150, 28);
  shade(c, crest, '#8a1010', { R, form: 0.3, rim: 0.3 });
}

function decoBloodPool(f, R) {
  const c = f.c;
  // flat decal near the floor line
  const pts = [];
  const n = 18;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const r = rr(R, 0.7, 1.05);
    pts.push(128 + Math.cos(a) * 104 * r, 228 + Math.sin(a) * 22 * r);
  }
  const p = blob(pts);
  c.save();
  c.fillStyle = rg(c, 120, 226, 110, [[0, '#6a0408'], [0.6, '#4a0206'], [1, '#2a0003']]);
  c.fill(p);
  c.clip(p);
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = 'rgba(255,120,120,0.18)';
  c.beginPath();
  c.ellipse(100, 222, 40, 5, -0.05, 0, TAU);
  c.fill();
  c.restore();
  c.strokeStyle = 'rgba(20,0,0,0.8)';
  c.lineWidth = 1.5;
  c.stroke(p);
  // satellite droplets
  for (let i = 0; i < 14; i++) {
    const a = rr(R, 0, TAU), d = rr(R, 1.05, 1.35);
    const x = 128 + Math.cos(a) * 104 * d, y = 228 + Math.sin(a) * 22 * d;
    c.fillStyle = 'rgba(70,2,6,0.95)';
    c.beginPath();
    c.ellipse(x, y, rr(R, 2, 6), rr(R, 1, 2), 0, 0, TAU);
    c.fill();
  }
  // specular highlight
  c.fillStyle = 'rgba(255,200,200,0.35)';
  c.beginPath();
  c.ellipse(96, 220, 14, 2, 0, 0, TAU);
  c.fill();
}

function decoTree(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 60, 8);
  const segs = [];
  const branch = (x, y, ang, len, w, d) => {
    if (d <= 0 || len < 5) return;
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    segs.push([x, y, x2, y2, w, d]);
    const n = d > 4 ? 2 : R() < 0.75 ? 2 : 1;
    for (let i = 0; i < n; i++) branch(x2, y2, ang + rr(R, -0.75, 0.75) * (i === 0 ? 1 : -1), len * rr(R, 0.62, 0.82), w * 0.66, d - 1);
  };
  branch(128, 252, -Math.PI / 2, 70, 26, 7);
  branch(126, 200, -Math.PI / 2 - 0.9, 46, 12, 5);
  branch(132, 176, -Math.PI / 2 + 0.8, 42, 11, 5);
  segs.sort((a, b) => b[4] - a[4]);
  for (const [x, y, x2, y2, w] of segs) {
    const t = tube(x, y, w, x2, y2, w * 0.68, 1);
    shade(c, t, cyl(c, x - w, y, x + w, y, { d: '#0c0805', m: '#2e2218', l: '#5a4634', s: '#8a7258' }, 0.3), { R, grime: 0.4, form: 0.2, rim: 0.2, dark: 0.15, line: w > 4 ? 0.8 : 0, scratches: w > 8 ? 6 : 0, scratchDir: Math.atan2(y2 - y, x2 - x) });
  }
  // roots
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const t = tube(128 + sx * 6, 236, 12 - i * 4, 128 + sx * (34 + i * 18), 252, 4, 1);
      shade(c, t, '#2a1e14', { R, form: 0.3, rim: 0.2 });
    }
  }
  // hollow + bark texture
  const hol = ell(122, 214, 6, 11);
  shade(c, hol, '#050302', { R, form: 0, rim: 0, line: 1 });
  // hanging noose rope
  c.strokeStyle = '#6a5636';
  c.lineWidth = 2;
  const top = segs.find((s) => s[5] === 5 && s[2] > 150) || segs[3];
  c.beginPath();
  c.moveTo(top[2] - 6, top[3] + 4);
  c.lineTo(top[2] - 8, top[3] + 60);
  c.stroke();
  c.beginPath();
  c.ellipse(top[2] - 8, top[3] + 68, 6, 9, 0, 0, TAU);
  c.stroke();
}

function decoBanner(f, R) {
  const c = f.c;
  floorShadow(c, 128, 250, 50, 7);
  // tripod base
  for (const sx of [-1, 1, 0]) {
    const leg = tube(128, 210, 7, 128 + sx * 36, 250, 5);
    shade(c, leg, PAL.iron.m, { R, form: 0.3, rim: 0.3, cast: [2, 3, 5, 0.5] });
  }
  ironStand(c, R, 128, 12, 216, 8);
  const fin = poly([122, 14, 134, 14, 128, -2]);
  shade(c, fin, cyl(c, 122, 0, 134, 0, PAL.gold, 0.3), { R, rim: 0.5 });
  // crossbar
  const cb = rrect(56, 24, 144, 8, 3);
  shade(c, cb, cyl(c, 0, 24, 0, 32, PAL.iron, 0.3), { R, cast: [2, 3, 5, 0.6], rim: 0.5 });
  for (const x of [56, 200]) shade(c, ell(x, 28, 6, 6), rg(c, x - 2, 26, 6, [[0, PAL.gold.s], [1, PAL.gold.d]]), { R, rim: 0.3 });
  // banner cloth with swallowtail
  const cl = new Path2D();
  cl.moveTo(62, 32);
  cl.lineTo(194, 32);
  cl.bezierCurveTo(196, 90, 190, 140, 194, 196);
  cl.lineTo(128, 172);
  cl.lineTo(62, 196);
  cl.bezierCurveTo(66, 140, 60, 90, 62, 32);
  cl.closePath();
  withBox(cl, 60, 32, 196, 196);
  shade(c, cl, lg(c, 62, 0, 194, 0, [[0, '#4a0406'], [0.2, '#9a1418'], [0.4, '#6a0a0c'], [0.6, '#a8181c'], [0.8, '#5a0608'], [1, '#2a0204']]), { R, grime: 0.55, form: 0.5, rim: 0.2, cast: [3, 5, 8, 0.6], line: 1 });
  // gold border
  c.save();
  c.clip(cl);
  c.strokeStyle = PAL.gold.l;
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(70, 34);
  c.lineTo(70, 182);
  c.lineTo(128, 162);
  c.lineTo(186, 182);
  c.lineTo(186, 34);
  c.stroke();
  // wolf sigil
  c.translate(128, 100);
  c.fillStyle = PAL.gold.l;
  const w = new Path2D();
  w.moveTo(0, -36);
  w.lineTo(10, -22);
  w.lineTo(24, -34);
  w.lineTo(22, -6);
  w.lineTo(30, 8);
  w.lineTo(10, 30);
  w.lineTo(0, 22);
  w.lineTo(-10, 30);
  w.lineTo(-30, 8);
  w.lineTo(-22, -6);
  w.lineTo(-24, -34);
  w.lineTo(-10, -22);
  w.closePath();
  withBox(w, -30, -36, 30, 30);
  shade(c, w, lg(c, -30, -36, 30, 30, [[0, PAL.gold.s], [0.4, PAL.gold.l], [1, PAL.gold.d]]), { R, grime: 0.3, rim: 0.4, form: 0.3 });
  c.fillStyle = '#3a0204';
  for (const sx of [-1, 1]) {
    c.beginPath();
    c.moveTo(sx * 6, -4);
    c.lineTo(sx * 16, -8);
    c.lineTo(sx * 13, 2);
    c.closePath();
    c.fill();
  }
  c.fillRect(-4, 12, 8, 4);
  c.restore();
  // tear + tassels
  for (const x of [80, 176]) {
    line(c, x, 32, x, 44, PAL.gold.m, 1.5);
  }
}

function decoComputer(f, R, fr) {
  const c = f.c;
  floorShadow(c, 128, 250, 96, 9);
  // cabinet
  const cab = poly([44, 250, 212, 250, 212, 60, 200, 44, 56, 44, 44, 60]);
  shade(c, cab, lg(c, 44, 0, 212, 0, [[0, '#4a525a'], [0.15, '#8a96a2'], [0.3, '#3a424a'], [0.8, '#1a1e24'], [1, '#0c0e10']]), { R, cast: [2, 4, 6, 0.5], scratches: 30, grime: 0.5, rimR: 0.3 });
  // screen bezel
  const bz = rrect(62, 60, 132, 92, 8);
  shade(c, bz, cyl(c, 62, 0, 194, 0, PAL.gun, 0.3), { R, cast: [2, 3, 5, 0.6], scratches: 8 });
  const scr = rrect(72, 68, 112, 76, 10);
  shade(c, scr, '#021208', { R, form: 0, rim: 0, grime: 0, line: 1.5 });
  const RS = rng(900 + fr * 31);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(scr);
    ctx.fillStyle = rg(ctx, 128, 106, 70, [[0, 'rgba(20,120,40,0.75)'], [1, 'rgba(0,40,10,0.6)']]);
    ctx.fillRect(72, 68, 112, 76);
    ctx.globalCompositeOperation = 'lighter';
    // text lines
    const RT = rng(900 + fr * 31);
    ctx.fillStyle = k ? '#60ff80' : 'rgba(120,255,140,0.9)';
    for (let i = 0; i < 6; i++) {
      let x = 78;
      const y = 74 + i * 7;
      while (x < 160) {
        const w = rr(RT, 3, 14);
        if (RT() < 0.8) ctx.fillRect(x, y, w, 3);
        x += w + 3;
      }
    }
    // waveform
    ctx.strokeStyle = k ? '#a0ffb0' : 'rgba(180,255,190,0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = 76; x < 180; x += 2) {
      const y = 126 + Math.sin(x * 0.12 + fr * 1.6) * 8 * Math.sin(x * 0.03 + fr) + (RS() - 0.5) * 3;
      if (x === 76) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // cursor blink
    if (fr % 2 === 0) ctx.fillRect(78 + 6 * 7, 116, 6, 4);
    // scanlines
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    for (let y = 68; y < 144; y += 3) ctx.fillRect(72, y, 112, 1);
    ctx.restore();
  }
  // glass reflection
  c.save();
  c.clip(scr);
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = lg(c, 72, 68, 130, 120, [[0, 'rgba(255,255,255,0.18)'], [0.5, 'rgba(255,255,255,0.0)']]);
  c.fillRect(72, 68, 112, 76);
  c.restore();
  glow(E(f), 128, 106, 80, '#20ff50', 0.25 + (fr % 2) * 0.05, '#a0ffb0', 0.02);
  // keyboard deck
  const deck = poly([44, 170, 212, 170, 222, 196, 34, 196]);
  shade(c, deck, plate(c, 34, 170, 222, 196, PAL.gun), { R, cast: [2, 4, 6, 0.6], scratches: 10 });
  for (let r = 0; r < 3; r++) for (let i = 0; i < 12; i++) {
    const x = 56 + i * 12 - r * 2, y = 174 + r * 7;
    const key = rrect(x, y, 9, 5, 1);
    shade(c, key, lg(c, 0, y, 0, y + 5, [[0, '#9aa0a8'], [1, '#3a3e44']]), { R, form: 0, rim: 0, grime: 0.3, line: 0.5, grain: 0 });
  }
  // blinking lights
  const RL = rng(40 + fr);
  for (let i = 0; i < 10; i++) {
    const x = 64 + i * 13, y = 212;
    const on = RL() < 0.55;
    const col = ['#ff3030', '#ffb020', '#30ff60', '#30a0ff'][i % 4];
    const b = ell(x, y, 3.5, 3.5);
    shade(c, b, on ? light(col, 0.3) : dark(col, 0.6), { R, form: 0, rim: 0.2, grime: 0, line: 0.8 });
    if (on) glowBoth(f, x, y, 9, col, 0.9, '#ffffff', 0.2, 0.5);
  }
  // vents + reels
  for (let i = 0; i < 4; i++) line(c, 60, 226 + i * 5, 120, 226 + i * 5, 'rgba(0,0,0,0.7)', 2);
  for (const x of [156, 188]) {
    const reel = ell(x, 232, 13, 13);
    shade(c, reel, cyl(c, x - 13, 0, x + 13, 0, PAL.steel, 0.3), { R, rim: 0.4 });
    const a = fr * 0.8 + x;
    for (let i = 0; i < 3; i++) {
      const aa = a + (i * TAU) / 3;
      const hole = ell(x + Math.cos(aa) * 6, 232 + Math.sin(aa) * 6, 2.6, 2.6);
      shade(c, hole, '#111', { R, form: 0, rim: 0 });
    }
  }
  for (const [x, y] of [[52, 54], [204, 54], [52, 240], [204, 240]]) screwHead(c, x, y, 2.2, R);
}

function decoLavaPot(f, R, fr) {
  const c = f.c;
  floorShadow(c, 128, 250, 92, 10);
  // fire beneath
  fireBoth(f, 128, 250, 90, 40, fr / 4, 500 + fr, 0.8);
  // legs
  for (const sx of [-1, 1]) {
    const leg = tube(128 + sx * 54, 200, 12, 128 + sx * 66, 250, 8);
    shade(c, leg, PAL.iron.m, { R, form: 0.3, rim: 0.3, cast: [2, 3, 5, 0.5] });
  }
  // cauldron
  const pot = new Path2D();
  pot.moveTo(44, 120);
  pot.bezierCurveTo(30, 200, 80, 232, 128, 232);
  pot.bezierCurveTo(176, 232, 226, 200, 212, 120);
  pot.closePath();
  withBox(pot, 30, 120, 226, 232);
  shade(c, pot, cyl(c, 34, 0, 222, 0, PAL.iron, 0.3), { R, cast: [3, 5, 8, 0.6], scratches: 26, grime: 0.6, rimR: 0.35 });
  // glow from below on pot
  lightPool(c, 128, 250, 120, '#ff6a20', 0.22);
  // rim
  const rimP = new Path2D();
  rimP.ellipse(128, 120, 88, 20, 0, 0, TAU);
  withBox(rimP, 40, 100, 216, 140);
  shade(c, rimP, cyl(c, 40, 0, 216, 0, PAL.iron, 0.3), { R, rim: 0.6, scratches: 10 });
  const lava = ell(128, 120, 80, 16);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(lava);
    ctx.fillStyle = rg(ctx, 128, 120, 80, [[0, '#fff0a0'], [0.3, '#ffa020'], [0.7, '#e03a08'], [1, '#6a0a02']]);
    ctx.fillRect(40, 100, 176, 40);
    // crust plates
    const RC = rng(61 + fr);
    ctx.fillStyle = k ? 'rgba(40,4,0,0.7)' : 'rgba(30,6,2,0.85)';
    for (let i = 0; i < 9; i++) {
      ctx.beginPath();
      ctx.ellipse(128 + rr(RC, -66, 66), 120 + rr(RC, -10, 10), rr(RC, 6, 16), rr(RC, 2, 4), 0, 0, TAU);
      ctx.fill();
    }
    // bubbles (animated)
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
      const ph = (fr / 4 + i * 0.27) % 1;
      const bx = 128 + Math.sin(i * 2.3) * 50, by = 120 + Math.cos(i * 1.7) * 7;
      const br = 3 + ph * 8;
      ctx.strokeStyle = `rgba(255,240,180,${1 - ph})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(bx, by - ph * 3, br, br * 0.45, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }
  glowBoth(f, 128, 112, 110, '#ff5a10', 0.6, '#ffd080', 0.05, 0.35);
  // splash droplets
  for (let i = 0; i < 3; i++) {
    const ph = (fr / 4 + i * 0.33) % 1;
    const x = 110 + i * 18, y = 112 - Math.sin(ph * Math.PI) * 36;
    glowBoth(f, x, y, 5, '#ffa020', 1 - ph * 0.5, '#fff0c0', 0.3, 0.8);
  }
  // handles
  for (const sx of [-1, 1]) {
    const h = new Path2D();
    h.ellipse(128 + sx * 96, 140, 12, 16, 0, 0, TAU);
    h.ellipse(128 + sx * 96, 140, 7, 11, 0, 0, TAU);
    withBox(h, 128 + sx * 96 - 12, 124, 128 + sx * 96 + 12, 156);
    shade(c, h, PAL.iron.m, { R, form: 0.3, rim: 0.4, cast: [2, 3, 4, 0.5] });
  }
  // runes on pot
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.clip(pot);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = k ? 'rgba(255,90,20,0.9)' : 'rgba(255,120,40,0.6)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const x = 76 + i * 26, y = 172 + Math.sin(i * 0.8) * 4;
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x, y + 8);
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x + 6, y - 9 + (i % 2) * 10);
      ctx.stroke();
    }
    ctx.restore();
  }
  // smoke
  for (let i = 0; i < 3; i++) cloudPuff(c, 128 + Math.sin(fr + i) * 16, 86 - i * 26 - fr * 3, 20 + i * 6, '#3a302a', 0.3 - i * 0.07, rng(fr * 9 + i));
}

const DECOR = {
  torch: [decoTorch, 4],
  brazier: [decoBrazier, 4],
  barrel: [decoBarrel, 1],
  barrel_burst: [decoBarrelBurst, 1],
  pillar: [decoPillar, 1],
  tech_pillar: [decoTechPillar, 1],
  lamp: [decoLamp, 1],
  chandelier: [decoChandelier, 1],
  plant: [decoPlant, 1],
  bones: [decoBones, 1],
  table: [decoTable, 1],
  statue: [decoStatue, 1],
  cage: [decoCage, 1],
  crystal: [decoCrystal, 1],
  skull_pole: [decoSkullPole, 1],
  armor_stand: [decoArmorStand, 1],
  blood_pool: [decoBloodPool, 1],
  tree_dead: [decoTree, 1],
  banner_stand: [decoBanner, 1],
  computer: [decoComputer, 4],
  lava_pot: [decoLavaPot, 4],
};

export function makeDecorationFrames(id, quality = 1) {
  const d = DECOR[id];
  if (!d) throw new Error('unknown decoration ' + id);
  const out = [];
  for (let i = 0; i < d[1]; i++) {
    const f = newF(256, 256, quality);
    d[0](f, rng(hashStr('dc_' + id)), i);
    out.push(outF(f));
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Projectiles (64 x 64, centred, 4 frames, mostly emissive)                */
/* ------------------------------------------------------------------------ */

function energyBall(f, x, y, r, cols, R, fr, o = {}) {
  // cols: [deep, mid, hot]
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    const A = k ? 1 : 0.85;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = A * 0.7;
    ctx.fillStyle = rg(ctx, x, y, r * 2.2, [[0, cols[1]], [0.3, rgba(cols[0], 0.5)], [1, rgba(cols[0], 0)]]);
    ctx.fillRect(x - r * 2.2, y - r * 2.2, r * 4.4, r * 4.4);
    ctx.globalAlpha = A;
    // turbulent shell
    const RR = rng(o.seed ?? 1);
    const n = o.lobes ?? 9;
    ctx.fillStyle = rg(ctx, x, y, r * 1.25, [[0, cols[2]], [0.45, cols[1]], [0.85, rgba(cols[0], 0.6)], [1, rgba(cols[0], 0)]]);
    ctx.beginPath();
    for (let i = 0; i <= n * 3; i++) {
      const a = (i / (n * 3)) * TAU + fr * 0.4;
      const w = 1 + 0.18 * Math.sin(a * n * 0.33 * 3 + fr * 1.9 + RR() * 0.3);
      const px = x + Math.cos(a) * r * w * 1.15, py = y + Math.sin(a) * r * w * 1.15;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.fill();
    // core
    ctx.fillStyle = rg(ctx, x, y, r * 0.7, [[0, '#ffffff'], [0.5, cols[2]], [1, rgba(cols[1], 0)]]);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.75, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
}

function projFireball(f, R, fr) {
  // trailing flame to the left/back, core at centre
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.translate(34, 32);
    ctx.rotate(-Math.PI / 2);
    fireCluster(ctx, 0, 4, 22, 34, rng(10 + fr), fr / 4, k ? 1 : 0.85);
    ctx.restore();
  }
  energyBall(f, 38, 32, 10, ['#ff2a00', '#ff9a20', '#fff2b0'], R, fr, { seed: 3 + fr });
  for (let i = 0; i < 4; i++) {
    const RR = rng(fr * 11 + i);
    glowBoth(f, 32 - rr(RR, 8, 26), 32 + rr(RR, -10, 10), rr(RR, 1.5, 3), '#ff8a20', 0.9, '#fff0c0', 0.3, 0.7);
  }
}
function projPlasma(f, R, fr) {
  energyBall(f, 32, 32, 12, ['#0a3aff', '#3ab0ff', '#e0fbff'], R, fr, { seed: 20 + fr, lobes: 7 });
  const RB = rng(40 + fr);
  for (let i = 0; i < 3; i++) {
    const a = rr(RB, 0, TAU);
    boltBoth(f, 32, 32, 32 + Math.cos(a) * 24, 32 + Math.sin(a) * 24, RB, { col: '#7ad0ff', w: 0.8, disp: 10, forks: 0 });
  }
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#9ae0ff', k ? 0.8 : 0.5);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(32, 32, 20, 7, fr * 0.8, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
}
function projRocket(f, R, fr) {
  const c = f.c;
  // exhaust flame
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.translate(20, 32);
    ctx.rotate(-Math.PI / 2);
    fireCluster(ctx, 0, 0, 10, 18 + (fr % 2) * 5, rng(60 + fr), fr / 4, k ? 1 : 0.9, ['#ff4a05', '#ff9a20', '#ffe080', '#ffffff']);
    ctx.restore();
  }
  glowBoth(f, 16, 32, 14, '#ff8a20', 0.9, '#ffffff', 0.15, 0.6);
  // smoke puffs trailing
  for (let i = 0; i < 3; i++) cloudPuff(c, 6 - i * 3 + (fr % 2), 32 + Math.sin(fr + i) * 2, 6 + i * 2, '#6a6460', 0.45 - i * 0.1, rng(fr * 3 + i));
  rocketAt(f, R, 38, 32, 0, 0.36);
}
function projAcid(f, R, fr) {
  const c = f.c;
  const blobP = [];
  const n = 10;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const r = 11 + Math.sin(a * 3 + fr * 1.6) * 2.4 + Math.cos(a * 2 - fr) * 1.5;
    blobP.push(32 + Math.cos(a) * r * 1.1, 32 + Math.sin(a) * r);
  }
  const p = blob(blobP);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    if (k) ctx.globalAlpha = 0.75;
    ctx.fillStyle = rg(ctx, 28, 27, 16, [[0, '#f0ffb0'], [0.35, '#8aff20'], [0.8, '#2a9a08'], [1, '#0a3a02']]);
    ctx.fill(p);
    ctx.restore();
  }
  // drips
  for (let i = 0; i < 4; i++) {
    const RR = rng(i * 7 + fr);
    const x = 32 + rr(RR, -18, 18) - 8, y = 32 + rr(RR, -14, 14);
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : c;
      ctx.fillStyle = k ? 'rgba(120,255,40,0.8)' : '#6ae020';
      ctx.beginPath();
      ctx.arc(x - 10, y, rr(RR, 1.5, 3), 0, TAU);
      ctx.fill();
    }
  }
  c.save();
  c.fillStyle = 'rgba(255,255,255,0.7)';
  c.beginPath();
  c.ellipse(27, 26, 4, 2.4, -0.5, 0, TAU);
  c.fill();
  c.restore();
  glowBoth(f, 32, 32, 26, '#60ff20', 0.5, '#d0ffa0', 0.05, 0.3);
}
function projShadow(f, R, fr) {
  const c = f.c;
  // dark core with violet corona
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rg(ctx, 32, 32, 28, [[0, 'rgba(0,0,0,0)'], [0.4, rgba('#b040ff', k ? 0.9 : 0.6)], [0.6, rgba('#5a10c0', 0.5)], [1, 'rgba(40,0,90,0)']]);
    ctx.fillRect(0, 0, 64, 64);
    // wisps
    const RR = rng(80 + fr);
    ctx.strokeStyle = rgba('#d080ff', k ? 0.8 : 0.5);
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + fr * 0.5;
      ctx.beginPath();
      ctx.moveTo(32 + Math.cos(a) * 12, 32 + Math.sin(a) * 12);
      ctx.quadraticCurveTo(32 + Math.cos(a + 0.6) * 22, 32 + Math.sin(a + 0.6) * 22, 32 + Math.cos(a + rr(RR, 0.8, 1.4)) * 28, 32 + Math.sin(a + 1.2) * 26);
      ctx.stroke();
    }
    ctx.restore();
  }
  const core = ell(32, 32, 11, 11);
  c.fillStyle = rg(c, 30, 30, 12, [[0, '#000000'], [0.7, '#12001e'], [1, '#3a0a6a']]);
  c.fill(core);
  // eye-like glints
  glowBoth(f, 29, 30, 3, '#ff40ff', 0.9, '#ffffff', 0.3, 0.6);
}
function projLightning(f, R, fr) {
  const RB = rng(120 + fr * 17);
  glowBoth(f, 32, 32, 26, '#5a8cff', 0.6, '#ffffff', 0.08, 0.4);
  for (let i = 0; i < 5; i++) {
    const a = rr(RB, 0, TAU), b = a + Math.PI + rr(RB, -0.8, 0.8);
    boltBoth(f, 32 + Math.cos(a) * 28, 32 + Math.sin(a) * 28, 32 + Math.cos(b) * 28, 32 + Math.sin(b) * 28, RB, { col: '#8ab0ff', w: 1.4, disp: 18, forks: 1 });
  }
  glowBoth(f, 32, 32, 9, '#bcd0ff', 1, '#ffffff', 0.4, 0.8);
}
function projCannonBall(f, R, fr) {
  // rays
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(32, 32);
    ctx.rotate(fr * 0.2);
    for (let i = 0; i < 10; i++) {
      ctx.rotate(TAU / 10);
      ctx.fillStyle = lg(ctx, 0, 0, 31, 0, [[0, rgba('#c0ffb0', k ? 0.9 : 0.6)], [1, 'rgba(40,255,60,0)']]);
      ctx.beginPath();
      ctx.moveTo(0, -2.5);
      ctx.lineTo(31 - (i % 2) * 8, 0);
      ctx.lineTo(0, 2.5);
      ctx.fill();
    }
    ctx.restore();
  }
  energyBall(f, 32, 32, 16, ['#06a018', '#40ff40', '#f0ffe0'], R, fr, { seed: 200 + fr, lobes: 11 });
  const RB = rng(220 + fr);
  for (let i = 0; i < 3; i++) {
    const a = rr(RB, 0, TAU);
    boltBoth(f, 32, 32, 32 + Math.cos(a) * 30, 32 + Math.sin(a) * 30, RB, { col: '#80ff80', w: 1, disp: 12, forks: 1 });
  }
}
function projBossFire(f, R, fr) {
  // flaming skull: flames streaming back (up), skull in front
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    fireCluster(ctx, 32, 44, 40, 44, rng(300 + fr), fr / 4, k ? 1 : 0.9);
  }
  glowBoth(f, 32, 34, 30, '#ff5a10', 0.6, '#ffd080', 0.05, 0.4);
  skull(f.c, R, 32, 36, 0.62, Math.sin(fr * 1.57) * 0.08, { cast: null });
  const e = E(f);
  e.save();
  e.globalCompositeOperation = 'destination-out';
  e.fillStyle = rg(e, 32, 34, 18, [[0, 'rgba(0,0,0,0.92)'], [0.75, 'rgba(0,0,0,0.85)'], [1, 'rgba(0,0,0,0)']]);
  e.beginPath();
  e.ellipse(32, 34, 17, 21, 0, 0, TAU);
  e.fill();
  e.restore();
  // burning eyes
  glowBoth(f, 26.5, 33, 5, '#ffcc30', 1, '#ffffff', 0.3, 0.9);
  glowBoth(f, 37.5, 33, 5, '#ffcc30', 1, '#ffffff', 0.3, 0.9);
  lightPool(f.c, 32, 30, 30, '#ff8a30', 0.35);
}
function projTracer(f, R, fr) {
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const len = 26 + (fr % 2) * 4;
    ctx.fillStyle = lg(ctx, 32 - len, 0, 40, 0, [[0, 'rgba(255,140,20,0)'], [0.7, rgba('#ffc040', k ? 0.9 : 0.7)], [1, '#ffffff']]);
    ctx.beginPath();
    ctx.ellipse(32 - len / 2 + 4, 32, len, 2.4, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  glowBoth(f, 38, 32, 8, '#ffb030', 1, '#ffffff', 0.3, 0.7);
}

const PROJ = {
  fireball: projFireball, plasma: projPlasma, rocket: projRocket, acid: projAcid, shadow_orb: projShadow,
  lightning_bolt: projLightning, cannon_ball: projCannonBall, boss_fire: projBossFire, bullet_tracer: projTracer,
};

export function makeProjectileFrames(id, quality = 1) {
  const fn = PROJ[id];
  if (!fn) throw new Error('unknown projectile ' + id);
  const out = [];
  for (let i = 0; i < 4; i++) {
    const f = newF(64, 64, quality);
    fn(f, rng(hashStr('pj_' + id)), i);
    out.push(outF(f, true));
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Effects                                                                  */
/* ------------------------------------------------------------------------ */

function fireballCloud(f, cx, cy, r, t, seed, o = {}) {
  // t: 0..1 life. hot → orange → dark smoke
  const R = rng(seed);
  const n = o.n ?? 14;
  const heat = Math.max(0, 1 - t * 1.35);
  const smoke = clamp((t - 0.2) * 1.8, 0, 1);
  const fade = t > 0.75 ? 1 - (t - 0.75) / 0.32 : 1;
  const puffs = [];
  for (let i = 0; i < n; i++) {
    const a = rr(R, 0, TAU), d = Math.sqrt(R()) * r * 0.5;
    puffs.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.85 - t * r * 0.25 * R(), r * rr(R, 0.35, 0.55)]);
  }
  // smoke layer: dark body + warm lit underside + cool top highlight
  if (smoke > 0) {
    const RS = rng(seed + 3);
    for (const [x, y, pr] of puffs) {
      const yy = y - smoke * r * 0.15, rad = pr * (1 + smoke * 0.4);
      cloudPuff(f.c, x, yy, rad, mix('#4a3a30', '#1e1a18', smoke), Math.min(1, smoke * 2) * fade, RS);
      cloudPuff(f.c, x - rad * 0.2, yy - rad * 0.25, rad * 0.6, '#6a625a', 0.35 * Math.min(1, smoke * 2) * fade, RS);
    }
    if (heat > 0) {
      f.c.save();
      f.c.globalCompositeOperation = 'source-atop';
      f.c.globalAlpha = heat * 0.6;
      f.c.fillStyle = rg(f.c, cx, cy + r * 0.2, r, [[0, '#ff7a20'], [1, 'rgba(255,80,0,0)']]);
      f.c.fillRect(cx - r * 1.5, cy - r * 1.5, r * 3, r * 3);
      f.c.restore();
    }
  }
  // fire layer
  if (heat > 0) {
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : f.c;
      const RR = rng(seed + 9);
      for (const [x, y, pr] of puffs) {
        const col = mix('#ff3a08', '#ffb030', heat * rr(RR, 0.6, 1));
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        cloudPuff(ctx, x, y, pr * (0.8 + heat * 0.3), col, (k ? 0.9 : 0.75) * heat, RR);
        ctx.restore();
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = heat;
      ctx.fillStyle = rg(ctx, cx, cy, r * 0.6, [[0, '#fff8e0'], [0.4, '#ffc040'], [1, 'rgba(255,80,0,0)']]);
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.restore();
    }
  }
}
function effExplosion(f, R, i, n, S) {
  const t = i / (n - 1);
  const c = S / 2;
  const r = S * (0.27 + 0.13 * Math.pow(t, 0.6));
  if (i === 0) {
    // flash
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : f.c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = rg(ctx, c, c, S * 0.48, [[0, '#ffffff'], [0.2, '#fff4c0'], [0.5, rgba('#ffa030', 0.6)], [1, 'rgba(255,80,0,0)']]);
      ctx.fillRect(0, 0, S, S);
      ctx.restore();
    }
    // star rays
    muzzleFlash(f, c, c, S * 0.32, 5, FLASH.fire, { petals: 10, squash: 1, sparks: 12 });
    return;
  }
  fireballCloud(f, c, c + S * 0.04, r, t, 77, { n: 14 });
  // debris sparks
  if (t < 0.6) {
    const RS = rng(91);
    for (const k of [0, 1]) {
      const ctx = k ? E(f) : f.c;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (let j = 0; j < 14; j++) {
        const a = rr(RS, 0, TAU), d = (0.3 + t * 0.9) * S * 0.45 * rr(RS, 0.6, 1);
        const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d + t * t * S * 0.15;
        ctx.strokeStyle = rgba('#ffd080', (1 - t / 0.6) * (k ? 1 : 0.8));
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(a) * 6, y - Math.sin(a) * 6);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
function effBlood(f, R, i, n, S, pal = ['#3a0004', '#8a0a0c', '#d02020'], emis = null) {
  const t = (i + 0.6) / n;
  const c = S / 2;
  const RR = rng(5);
  for (let j = 0; j < 40; j++) {
    const a = rr(RR, -Math.PI * 1.05, Math.PI * 0.05), sp = rr(RR, 0.25, 1);
    const d = sp * t * S * 0.46;
    const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d * 0.8 + t * t * S * 0.28;
    const r = rr(RR, 0.6, 2.4) * (1 - t * 0.3) * S / 64;
    const L = r * (2 + sp * 5) * (1.2 - t * 0.6);
    for (const k of emis ? [0, 1] : [0]) {
      const ctx = k ? E(f) : f.c;
      ctx.save();
      if (k) ctx.globalAlpha = 0.6;
      ctx.translate(x, y);
      ctx.rotate(a + t * 0.6);
      ctx.fillStyle = lg(ctx, -L, 0, r, 0, [[0, rgba(pal[1], 0)], [0.5, pal[1]], [0.85, pal[2]], [1, pal[1]]]);
      ctx.beginPath();
      ctx.moveTo(-L, 0);
      ctx.quadraticCurveTo(-L * 0.3, -r, 0, -r);
      ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
      ctx.quadraticCurveTo(-L * 0.3, r, -L, 0);
      ctx.fill();
      ctx.restore();
    }
  }
  // central burst mist
  const mist = (1 - t) * 0.55;
  f.c.save();
  f.c.globalAlpha = mist;
  f.c.fillStyle = rg(f.c, c, c, S * 0.25 * (0.5 + t), [[0, rgba(pal[1], 0.9)], [1, rgba(pal[0], 0)]]);
  f.c.fillRect(0, 0, S, S);
  f.c.restore();
  if (emis) glow(E(f), c, c, S * 0.3, emis, 0.4 * (1 - t));
}
function effSparks(f, R, i, n, S) {
  const t = (i + 0.5) / n;
  const c = S / 2;
  const RR = rng(15);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let j = 0; j < 18; j++) {
      const a = rr(RR, 0, TAU), sp = rr(RR, 0.4, 1);
      const d = sp * (0.2 + t) * S * 0.42;
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d + t * t * S * 0.2;
      const L = (1 - t) * 8 * sp + 2;
      ctx.strokeStyle = rgba(j % 3 ? '#ffd060' : '#ffffff', (1 - t * 0.8) * (k ? 1 : 0.8));
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - Math.cos(a) * L, y - Math.sin(a) * L);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (i < 2) glowBoth(f, c, c, S * 0.3 * (1 - t), '#ffa030', 1 - t, '#ffffff', 0.15, 0.6);
  if (i > 0) cloudPuff(f.c, c, c - t * 8, S * 0.18 * (0.6 + t), '#6a6460', 0.35 * (1 - t), rng(3));
}
function effSmoke(f, R, i, n, S, col = '#5a5550', a0 = 0.7) {
  const t = (i + 0.5) / n;
  const c = S / 2;
  const RR = rng(21);
  for (let j = 0; j < 6; j++) {
    const x = c + rr(RR, -0.15, 0.15) * S * (0.5 + t), y = c + rr(RR, -0.12, 0.12) * S - t * S * 0.15;
    cloudPuff(f.c, x, y, S * (0.18 + t * 0.2) * rr(RR, 0.8, 1.2), col, a0 * (1 - t * 0.8), RR);
  }
}
function effTeleport(f, R, i, n, S) {
  const t = i / (n - 1);
  const c = S / 2;
  const inten = Math.sin(Math.PI * (0.12 + t * 0.76));
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const w = S * 0.22 * (0.4 + inten * 0.6);
    ctx.fillStyle = lg(ctx, c - w, 0, c + w, 0, [[0, 'rgba(40,200,255,0)'], [0.3, rgba('#40d0ff', 0.5 * inten)], [0.5, rgba('#f0ffff', 0.95 * inten)], [0.7, rgba('#40d0ff', 0.5 * inten)], [1, 'rgba(40,200,255,0)']]);
    ctx.fillRect(c - w, 0, w * 2, S);
    // vertical fade top
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = lg(ctx, 0, 0, 0, S, [[0, 'rgba(0,0,0,1)'], [0.35, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0)']]);
    ctx.fillRect(0, 0, S, S);
    ctx.globalCompositeOperation = 'lighter';
    // base ring
    ctx.strokeStyle = rgba('#80e8ff', 0.9 * inten);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(c, S * 0.9, S * 0.3 * (0.5 + t * 0.5), S * 0.06, 0, 0, TAU);
    ctx.stroke();
    // rising particles
    const RR = rng(31);
    for (let j = 0; j < 24; j++) {
      const x = c + rr(RR, -0.3, 0.3) * S;
      const y = S - ((rr(RR, 0, 1) + t * 0.7) % 1) * S;
      ctx.fillStyle = rgba(j % 2 ? '#ffffff' : '#80e0ff', inten * rr(RR, 0.5, 1));
      ctx.fillRect(x, y, 1.6, rr(RR, 3, 8));
    }
    ctx.restore();
  }
}
function effXpBurst(f, R, i, n, S) {
  const t = (i + 0.5) / n;
  const c = S / 2;
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#c080ff', (1 - t) * (k ? 1 : 0.7));
    ctx.lineWidth = 3 * (1 - t) + 0.5;
    ctx.beginPath();
    ctx.arc(c, c, S * 0.42 * t + 2, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
  const RR = rng(41);
  for (let j = 0; j < 10; j++) {
    const a = rr(RR, 0, TAU), d = S * 0.4 * t * rr(RR, 0.5, 1.1);
    sparkle(f, c + Math.cos(a) * d, c + Math.sin(a) * d, (1 - t) * 6 + 2, '#e0b0ff', 1 - t * 0.6);
  }
  if (i < 2) glowBoth(f, c, c, S * 0.3, '#9a4aff', 1 - t, '#ffffff', 0.1, 0.5);
}
function effPlasmaSplash(f, R, i, n, S) {
  const t = (i + 0.5) / n;
  const c = S / 2;
  glowBoth(f, c, c, S * 0.45 * (1 - t * 0.5), '#2a8cff', 1 - t, '#ffffff', 0.1 * (1 - t), 0.6);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#9ae0ff', (1 - t) * (k ? 1 : 0.7));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(c, c, S * 0.4 * t + 3, (S * 0.4 * t + 3) * 0.6, 0, 0, TAU);
    ctx.stroke();
    const RR = rng(51);
    for (let j = 0; j < 12; j++) {
      const a = rr(RR, 0, TAU), d = S * 0.45 * t * rr(RR, 0.6, 1.1);
      ctx.fillStyle = rgba('#c8f4ff', 1 - t);
      ctx.beginPath();
      ctx.arc(c + Math.cos(a) * d, c + Math.sin(a) * d, 1.6 * (1 - t) + 0.6, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }
  if (i > 0 && i < 3) {
    const RB = rng(60 + i);
    for (let j = 0; j < 2; j++) {
      const a = rr(RB, 0, TAU);
      boltBoth(f, c, c, c + Math.cos(a) * S * 0.4, c + Math.sin(a) * S * 0.4, RB, { col: '#7ad0ff', w: 0.8 * (1 - t), disp: 8, forks: 0 });
    }
  }
}
function effMagic(f, R, i, n, S) {
  const t = i / (n - 1);
  const c = S / 2;
  const inten = 1 - t * 0.85;
  glowBoth(f, c, c, S * 0.45, '#c020ff', inten * 0.7, '#ffd0ff', 0.05, 0.5);
  for (const k of [0, 1]) {
    const ctx = k ? E(f) : f.c;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(c, c);
    ctx.rotate(t * 1.2);
    const r = S * (0.18 + t * 0.26);
    ctx.strokeStyle = rgba('#e080ff', inten * (k ? 1 : 0.7));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.8, 0, TAU);
    ctx.stroke();
    // pentagram-ish star
    ctx.beginPath();
    for (let j = 0; j <= 5; j++) {
      const a = (j * 2 * TAU) / 5 - Math.PI / 2;
      if (j) ctx.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8); else ctx.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
    }
    ctx.stroke();
    // runes on the ring
    ctx.fillStyle = rgba('#ffd0ff', inten);
    for (let j = 0; j < 10; j++) {
      ctx.save();
      ctx.rotate((j / 10) * TAU);
      ctx.translate(0, -r * 0.9);
      ctx.fillRect(-1, -3, 2, 6);
      ctx.fillRect(-3, -1, 6, 1.5);
      ctx.restore();
    }
    ctx.restore();
  }
  const RR = rng(71);
  for (let j = 0; j < 8; j++) {
    const a = rr(RR, 0, TAU), d = S * 0.45 * (0.3 + t * 0.7) * rr(RR, 0.6, 1);
    sparkle(f, c + Math.cos(a) * d, c + Math.sin(a) * d, 6 * inten + 2, '#f0a0ff', inten);
  }
}

const EFFECTS = {
  explosion: [128, 8, (f, R, i) => effExplosion(f, R, i, 8, 128)],
  big_explosion: [256, 8, (f, R, i) => {
    effExplosion(f, R, i, 8, 256);
    if (i > 0 && i < 6) {
      // secondary blasts
      const t = i / 7;
      fireballCloud(f, 128 + 60 * t, 128 - 40 * t, 50 * (0.5 + t), Math.min(1, t * 1.3 + 0.1), 99, { n: 8 });
      fireballCloud(f, 128 - 70 * t, 128 + 10 * t, 44 * (0.5 + t), Math.min(1, t * 1.3), 199, { n: 8 });
    }
  }],
  blood: [64, 4, (f, R, i) => effBlood(f, R, i, 4, 64)],
  ichor_green: [64, 4, (f, R, i) => effBlood(f, R, i, 4, 64, ['#0a2a02', '#3a9a10', '#a0ff40'], '#60ff20')],
  sparks: [64, 4, (f, R, i) => effSparks(f, R, i, 4, 64)],
  smoke: [64, 4, (f, R, i) => effSmoke(f, R, i, 4, 64)],
  teleport: [128, 6, (f, R, i) => effTeleport(f, R, i, 6, 128)],
  xp_burst: [64, 4, (f, R, i) => effXpBurst(f, R, i, 4, 64)],
  muzzle_smoke: [64, 4, (f, R, i) => effSmoke(f, R, i, 4, 64, '#8a8680', 0.45)],
  plasma_splash: [64, 4, (f, R, i) => effPlasmaSplash(f, R, i, 4, 64)],
  magic_burst: [128, 6, (f, R, i) => effMagic(f, R, i, 6, 128)],
};

export function makeEffectFrames(id, quality = 1) {
  const d = EFFECTS[id];
  if (!d) throw new Error('unknown effect ' + id);
  const out = [];
  for (let i = 0; i < d[1]; i++) {
    const f = newF(d[0], d[0], quality);
    d[2](f, rng(hashStr('fx_' + id)), i);
    out.push(outF(f));
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Id lists (handy for preloading)                                          */
/* ------------------------------------------------------------------------ */
export const PICKUP_IDS = Object.keys(PICKUP_DRAW).filter((id) => id !== 'w_knife');
export const DECORATION_IDS = Object.keys(DECOR);
export const PROJECTILE_IDS = Object.keys(PROJ);
export const EFFECT_IDS = Object.keys(EFFECTS);
