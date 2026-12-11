// Wolf van Doomstein — procedural monster art.
// Every creature is painted at load time with Canvas 2D from a shared parametric
// rig (biped / quadruped / arachnid / floater). No image files, no dependencies.
//
//   import { MONSTER_TYPES, MONSTER_ART, makeMonsterFrames } from './art/monsters.js';
//   const f = makeMonsterFrames('grunt', 1);
//   // f.idle[0].color  -> canvas (lit albedo, transparent background)
//   // f.idle[0].emissive -> canvas or null (unlit glow, feeds bloom)
//
// Canvas = size*quality px square, representing worldSize world units; the
// creature stands with its feet on the bottom edge, horizontally centered.

const TAU = Math.PI * 2, PI = Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const lp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
const ease = (t) => t * t * (3 - 2 * t);
const rotv = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0] * c - v[1] * s, v[0] * s + v[1] * c]; };

// ---------------------------------------------------------------- canvases
function mkCanvas(w, h) {
  if (typeof document !== 'undefined' && document.createElement) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d', { willReadFrequently: true }); return c;
  }
  const c = new OffscreenCanvas(w, h); c.getContext('2d', { willReadFrequently: true }); return c;
}
const SCRATCH = new Map();
function scratch(S, slot) {
  const k = S + ':' + slot;
  let c = SCRATCH.get(k);
  if (!c) { c = mkCanvas(S, S); SCRATCH.set(k, c); }
  const x = c.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
  x.clearRect(0, 0, S, S);
  return c;
}

// ---------------------------------------------------------------- PRNG
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

// ---------------------------------------------------------------- colour
const hx = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mul = (c, f) => [Math.min(255, c[0] * f), Math.min(255, c[1] * f), Math.min(255, c[2] * f)];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const cs = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

// material: a base colour expanded into a painterly ramp (warm lights, cool shadows)
function mat(h, o = {}) {
  const b = hx(h), cool = o.cool ? hx(o.cool) : [26, 20, 46], warm = o.warm ? hx(o.warm) : [255, 234, 204];
  const hi = mix(mul(b, 1.62), warm, 0.2);
  return {
    b, hiA: hi,
    hi: cs(hi), lt: cs(mix(mul(b, 1.22), warm, 0.06)), base: cs(b),
    sh: cs(mix(mul(b, 0.5), cool, 0.32)), dk: cs(mix(mul(b, 0.2), cool, 0.5)),
    spec: o.spec || 0, specC: cs(mix(hi, [255, 252, 245], o.spec || 0)),
    bulge: o.bulge || 0, tex: o.tex || null, texA: o.texA ?? 0.35, tex2: o.tex2 || null, tex2A: o.tex2A ?? 0.25,
  };
}

// ---------------------------------------------------------------- textures
let TEX = null;
function vnoise(n, f, r) {
  const g = new Float32Array(f * f); for (let i = 0; i < g.length; i++) g[i] = r();
  const o = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const fy = (y / n) * f, iy = fy | 0, ty = fy - iy, sy = ty * ty * (3 - 2 * ty), y0 = iy % f, y1 = (iy + 1) % f;
    for (let x = 0; x < n; x++) {
      const fx = (x / n) * f, ix = fx | 0, tx = fx - ix, sx = tx * tx * (3 - 2 * tx), x0 = ix % f, x1 = (ix + 1) % f;
      const a = g[y0 * f + x0], b = g[y0 * f + x1], c = g[y1 * f + x0], d = g[y1 * f + x1];
      o[y * n + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return o;
}
function tile(n, fn) {
  const cv = mkCanvas(n, n), x = cv.getContext('2d'); fn(x, n);
  return x.createPattern(cv, 'repeat');
}
function pixTile(n, fn) {
  return tile(n, (x) => {
    const id = x.createImageData(n, n), d = id.data;
    for (let i = 0; i < n * n; i++) { const px = fn(i % n, (i / n) | 0, i); d[i * 4] = px[0]; d[i * 4 + 1] = px[1]; d[i * 4 + 2] = px[2]; d[i * 4 + 3] = px[3]; }
    x.putImageData(id, 0, 0);
  });
}
function wrapStroke(x, n, draw) { for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { x.save(); x.translate(ox * n, oy * n); draw(); x.restore(); } }
function textures() {
  if (TEX) return TEX;
  const r = mulberry(90210), N = 128;
  const fbm = (() => { const a = vnoise(N, 4, r), b = vnoise(N, 8, r), c = vnoise(N, 16, r), d = vnoise(N, 32, r); const o = new Float32Array(N * N); for (let i = 0; i < o.length; i++) o[i] = a[i] * 0.45 + b[i] * 0.28 + c[i] * 0.17 + d[i] * 0.1; return o; })();
  const fine = vnoise(N, 64, r);
  TEX = {};
  TEX.grain = pixTile(N, (x, y, i) => { const v = r(); return v > 0.975 ? [255, 246, 230, 70] : [0, 0, 0, (v * v * 120) | 0]; });
  TEX.blotch = pixTile(N, (x, y, i) => { const b = fbm[i] * 0.85 + fine[i] * 0.15; return b > 0.5 ? [10, 6, 4, clamp((b - 0.5) * 520, 0, 230) | 0] : [255, 236, 214, clamp((0.5 - b) * 260, 0, 120) | 0]; });
  TEX.rust = pixTile(N, (x, y, i) => { const b = fbm[(i * 7 + 33) % (N * N)]; return b > 0.52 ? [96, 40, 14, clamp((b - 0.52) * 700, 0, 230) | 0] : [0, 0, 0, (fine[i] * 50) | 0]; });
  TEX.flesh = pixTile(N, (x, y, i) => { const b = fbm[(i + 4096) % (N * N)], f = fine[i]; return f > 0.62 ? [120, 20, 30, ((f - 0.62) * 420) | 0] : b > 0.55 ? [30, 8, 12, ((b - 0.55) * 500) | 0] : [255, 220, 200, ((0.45 - Math.min(0.45, b)) * 160) | 0]; });
  TEX.crack = tile(N, (x, n) => {
    x.lineCap = 'round';
    for (let k = 0; k < 16; k++) {
      let px = r() * n, py = r() * n, a = r() * TAU; const pts = [[px, py]];
      const len = 6 + r() * 14;
      for (let j = 0; j < len; j++) { a += (r() - 0.5) * 1.1; px += Math.cos(a) * 3; py += Math.sin(a) * 3; pts.push([px, py]); }
      wrapStroke(x, n, () => {
        x.beginPath(); pts.forEach((p, j) => (j ? x.lineTo(p[0] + 0.8, p[1] + 0.8) : x.moveTo(p[0] + 0.8, p[1] + 0.8)));
        x.strokeStyle = 'rgba(255,240,220,0.35)'; x.lineWidth = 0.9; x.stroke();
        x.beginPath(); pts.forEach((p, j) => (j ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])));
        x.strokeStyle = 'rgba(0,0,0,0.85)'; x.lineWidth = 1.1; x.stroke();
      });
    }
  });
  TEX.scratch = tile(N, (x, n) => {
    for (let k = 0; k < 140; k++) {
      const px = r() * n, py = r() * n, a = (r() - 0.5) * 1.2 + (r() < 0.5 ? 0 : PI / 2), l = 2 + r() * 9;
      wrapStroke(x, n, () => { x.beginPath(); x.moveTo(px, py); x.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l); x.strokeStyle = r() < 0.55 ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.35)'; x.lineWidth = 0.7; x.stroke(); });
    }
  });
  TEX.scales = tile(32, (x, n) => {
    for (let row = 0; row < 5; row++) for (let col = -1; col < 5; col++) {
      const cx = col * 8 + (row % 2) * 4, cy = row * 8;
      x.beginPath(); x.arc(cx, cy, 5.5, 0.15 * PI, 0.85 * PI); x.strokeStyle = 'rgba(0,0,0,0.6)'; x.lineWidth = 1.2; x.stroke();
      x.beginPath(); x.arc(cx, cy - 1, 4.5, 0.25 * PI, 0.75 * PI); x.strokeStyle = 'rgba(255,240,220,0.25)'; x.lineWidth = 0.8; x.stroke();
    }
  });
  TEX.veins = tile(N, (x, n) => {
    x.lineCap = 'round';
    const branch = (px, py, a, w, d) => {
      if (d > 4 || w < 0.3) return;
      const pts = [[px, py]]; const l = 5 + r() * 8;
      for (let j = 0; j < l; j++) { a += (r() - 0.5) * 0.7; px += Math.cos(a) * 2.5; py += Math.sin(a) * 2.5; pts.push([px, py]); }
      wrapStroke(x, n, () => { x.beginPath(); pts.forEach((p, j) => (j ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]))); x.strokeStyle = 'rgba(70,10,40,0.55)'; x.lineWidth = w; x.stroke(); });
      branch(px, py, a + 0.6, w * 0.7, d + 1); branch(px, py, a - 0.6, w * 0.65, d + 1);
    };
    for (let k = 0; k < 7; k++) branch(r() * n, r() * n, r() * TAU, 1.6, 0);
  });
  return TEX;
}

// ---------------------------------------------------------------- painting primitives
const LX = -0.55, LY = -0.83; // key light direction (from upper-left, slightly front)

// texture overlay for the part just filled: source-atop on the same path (no clip mask needed);
// both texture layers are pre-merged into one pattern per material
function matPattern(m) {
  if (m.pat !== undefined) return m.pat;
  if (!m.tex) return (m.pat = null);
  const n = 128, cv = mkCanvas(n, n), x = cv.getContext('2d');
  x.globalAlpha = m.texA; x.fillStyle = TEX[m.tex]; x.fillRect(0, 0, n, n);
  if (m.tex2) { x.globalAlpha = m.tex2A; x.fillStyle = TEX[m.tex2]; x.fillRect(0, 0, n, n); }
  return (m.pat = x.createPattern(cv, 'repeat'));
}
function applyTex(c, m, area = 1e9) {
  if (area < 90) return; // too small for texture to read
  const p = matPattern(m); if (!p) return;
  const op = c.globalCompositeOperation; c.globalCompositeOperation = 'source-atop'; c.fillStyle = p; c.fill(); c.globalCompositeOperation = op;
}
function linGrad(c, x0, y0, x1, y1, m) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, m.lt); g.addColorStop(0.17, m.hi);
  if (m.spec) { g.addColorStop(0.24, m.specC); g.addColorStop(0.32, m.hi); }
  g.addColorStop(0.5, m.base); g.addColorStop(0.82, m.sh); g.addColorStop(1, m.dk);
  return g;
}
function capsule(c, x1, y1, r1, x2, y2, r2) {
  const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1e-3, a = Math.atan2(dy, dx);
  const s = Math.asin(clamp((r1 - r2) / d, -0.95, 0.95)), h = PI / 2 - s;
  c.beginPath();
  c.arc(x1, y1, r1, a + h, a - h + TAU);
  c.arc(x2, y2, r2, a - h, a + h);
  c.closePath();
}
function aoCapsule(c, a, ra, b, rb, k = 0.38) {
  const R = Math.max(ra, rb);
  c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = `rgba(10,4,12,${k})`;
  capsule(c, a[0] + R * 0.3, a[1] + R * 0.5, ra * 1.18, b[0] + R * 0.3, b[1] + R * 0.5, rb * 1.18); c.fill(); c.restore();
}
// shaded tapered cylinder between two joints; materials with .bulge get a muscle-belly profile
function limb(c, a, ra, b, rb, m, ao = 0.3) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1e-3, ux = dx / d, uy = dy / d;
  let nx = -uy, ny = ux; const flip = nx * LX + ny * LY < 0;
  const R = Math.max(ra, rb), bg = m.bulge || 0;
  if (ao && R > 2.5) aoCapsule(c, a, ra, b, rb, ao);
  if (bg && d > R * 1.2) {
    const an = Math.atan2(dy, dx), L = [], Rr = [];
    for (let i = 1; i < 8; i++) { const t = i / 8, w = lerp(ra, rb, t) + bg * R * Math.pow(Math.sin(PI * Math.pow(t, 0.8)), 1.4) * (m.bulgeAsym ? 1 : 1);
      const px = a[0] + dx * t, py = a[1] + dy * t; L.push([px + nx * w, py + ny * w]); Rr.push([px - nx * w * 0.9, py - ny * w * 0.9]); }
    c.beginPath(); c.arc(a[0], a[1], ra, an + PI, an + PI / 2, true);
    for (const p of L) c.lineTo(p[0], p[1]);
    c.arc(b[0], b[1], rb, an + PI / 2, an - PI / 2, true);
    for (let i = Rr.length - 1; i >= 0; i--) c.lineTo(Rr[i][0], Rr[i][1]);
    c.closePath();
  } else capsule(c, a[0], a[1], ra, b[0], b[1], rb);
  if (flip) { nx = -nx; ny = -ny; }
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, RR = R * (1 + bg * 0.8);
  c.fillStyle = linGrad(c, mx + nx * RR, my + ny * RR, mx - nx * RR, my - ny * RR, m); c.fill(); applyTex(c, m, d * R * 2);
}
// shaded ellipsoid
function ball(c, x, y, rx, ry, m, rot = 0, ao = 0.35) {
  if (ao && rx > 3) { c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = `rgba(10,4,12,${ao})`; c.beginPath(); c.ellipse(x + rx * 0.22, y + ry * 0.3, rx * 1.12, ry * 1.12, rot, 0, TAU); c.fill(); c.restore(); }
  c.save(); c.translate(x, y); c.rotate(rot); c.scale(1, ry / rx);
  const lv = rotv([LX, LY], -rot);
  c.beginPath(); c.arc(0, 0, rx, 0, TAU);
  const g = c.createRadialGradient(lv[0] * rx * 0.45, lv[1] * rx * 0.5, rx * 0.02, 0, 0, rx * 1.04);
  g.addColorStop(0, m.spec ? m.specC : m.hi); g.addColorStop(m.spec ? 0.12 : 0.08, m.hi);
  g.addColorStop(0.42, m.base); g.addColorStop(0.83, m.sh); g.addColorStop(1, m.dk);
  c.fillStyle = g; c.fill(); applyTex(c, m, rx * ry * 3);
  c.restore();
}
function bbox(pts) { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[0] > x1) x1 = p[0]; if (p[1] > y1) y1 = p[1]; } return [x0, y0, x1, y1]; }
function smoothPath(c, pts, closed = true) {
  const n = pts.length; c.beginPath();
  if (closed) {
    const a = pts[n - 1], b = pts[0]; c.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; c.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }
    c.closePath();
  } else {
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < n - 1; i++) { const p = pts[i], q = pts[i + 1]; c.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }
    c.lineTo(pts[n - 1][0], pts[n - 1][1]);
  }
}
function polyPath(c, pts) { c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]); c.closePath(); }
// fill current path with lighting gradient over bbox. mode 'r' radial, 'v' vertical cylinder, 'h' horizontal bands
function shadeFill(c, m, bb, mode = 'r') {
  const w = bb[2] - bb[0], h = bb[3] - bb[1], cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
  let g;
  if (mode === 'v') {
    g = c.createLinearGradient(bb[0], 0, bb[2], 0);
    g.addColorStop(0, m.sh); g.addColorStop(0.12, m.lt); g.addColorStop(0.3, m.hi);
    if (m.spec) g.addColorStop(0.36, m.specC);
    g.addColorStop(0.52, m.base); g.addColorStop(0.84, m.sh); g.addColorStop(1, m.dk);
  } else if (mode === 'd') { // dark, top-lit drape
    g = c.createLinearGradient(0, bb[1], 0, bb[3]);
    g.addColorStop(0, m.hi); g.addColorStop(0.25, m.base); g.addColorStop(0.75, m.sh); g.addColorStop(1, m.dk);
  } else {
    const R = Math.max(w, h) * 0.7;
    g = c.createRadialGradient(cx - w * 0.2, cy - h * 0.26, R * 0.03, cx, cy, R);
    g.addColorStop(0, m.spec ? m.specC : m.hi); g.addColorStop(0.1, m.hi); g.addColorStop(0.42, m.base); g.addColorStop(0.8, m.sh); g.addColorStop(1, m.dk);
  }
  c.fillStyle = g; c.fill(); applyTex(c, m, w * h * 0.6);
}
function blob(c, pts, m, mode = 'r', smooth = true, ao = 0) {
  if (ao) { c.save(); c.globalCompositeOperation = 'source-atop'; c.translate(3, 4); (smooth ? smoothPath : polyPath)(c, pts); c.fillStyle = `rgba(10,4,12,${ao})`; c.fill(); c.restore(); }
  (smooth ? smoothPath : polyPath)(c, pts); shadeFill(c, m, bbox(pts), mode);
}
// polygon outline around a polyline with varying width
function strandPath(c, pts, w0, w1, tipRound = false) {
  const n = pts.length, L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1]; const d = Math.hypot(dx, dy) || 1e-3; dx /= d; dy /= d;
    const w = lerp(w0, w1, i / (n - 1)) / 2;
    L.push([pts[i][0] - dy * w, pts[i][1] + dx * w]); R.push([pts[i][0] + dy * w, pts[i][1] - dx * w]);
  }
  c.beginPath(); c.moveTo(L[0][0], L[0][1]);
  for (let i = 1; i < n; i++) c.lineTo(L[i][0], L[i][1]);
  if (tipRound) c.arc(pts[n - 1][0], pts[n - 1][1], w1 / 2, Math.atan2(L[n - 1][1] - pts[n - 1][1], L[n - 1][0] - pts[n - 1][0]), Math.atan2(R[n - 1][1] - pts[n - 1][1], R[n - 1][0] - pts[n - 1][0]), true);
  for (let i = n - 1; i >= 0; i--) c.lineTo(R[i][0], R[i][1]);
  c.closePath();
  return L.concat(R);
}
function curve(p, ang, len, curl, segs = 10, wob = 0, ph = 0) {
  const pts = [[p[0], p[1]]]; let x = p[0], y = p[1], a = ang;
  for (let i = 0; i < segs; i++) { a += curl / segs + Math.sin(ph + i * 0.9) * wob; x += Math.cos(a) * len / segs; y += Math.sin(a) * len / segs; pts.push([x, y]); }
  return pts;
}
// curved tapering horn with growth rings
function horn(c, p, ang, len, w, curl, m, rings = true) {
  const pts = curve(p, ang, len, curl, 12);
  const out = strandPath(c, pts, w, w * 0.06);
  shadeFill(c, m, bbox(out), 'r');
  if (rings) {
    c.save(); c.clip();
    c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = Math.max(0.6, w * 0.06);
    for (let i = 1; i < 9; i += 1) {
      const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1, ww = w * (1 - i / 12);
      c.beginPath(); c.moveTo(a[0] - dy / d * ww, a[1] + dx / d * ww); c.lineTo(a[0] + dy / d * ww, a[1] - dx / d * ww); c.stroke();
    }
    c.restore();
  }
  return pts;
}
function line(c, pts, w, col, cap = 'round') {
  c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.lineWidth = w; c.strokeStyle = col; c.lineCap = cap; c.lineJoin = 'round'; c.stroke();
}
function curveLine(c, pts, w, col) { smoothPath(c, pts, false); c.lineWidth = w; c.strokeStyle = col; c.lineCap = 'round'; c.stroke(); }
function spec(c, x, y, r, a = 0.8) {
  const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(255,252,245,${a})`); g.addColorStop(1, 'rgba(255,252,245,0)');
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
}
function rivet(c, x, y, r) {
  c.fillStyle = 'rgba(0,0,0,0.5)'; c.beginPath(); c.arc(x + r * 0.3, y + r * 0.4, r * 1.1, 0, TAU); c.fill();
  const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, 0, x, y, r); g.addColorStop(0, '#f4ece0'); g.addColorStop(0.35, '#8d8780'); g.addColorStop(1, '#2a2624');
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
}
// darken current-composite region (ambient occlusion band) via source-atop
function aoEllipse(c, x, y, rx, ry, a = 0.45) {
  c.save(); c.globalCompositeOperation = 'source-atop';
  const g = c.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry)); g.addColorStop(0, `rgba(8,3,10,${a})`); g.addColorStop(1, 'rgba(8,3,10,0)');
  c.fillStyle = g; c.translate(x, y); c.scale(1, ry / rx); c.translate(-x, -y); c.beginPath(); c.arc(x, y, rx, 0, TAU); c.fill(); c.restore();
}
function hemPts(F, x0, x1, y, n, amp, r, ph = 0) {
  const out = [];
  for (let j = 0; j <= n; j++) {
    const t = j / n, x = lerp(x0, x1, t);
    const dy = j % 2 ? amp * (0.45 + 0.55 * r()) : -amp * 0.25 * r();
    out.push(F(x + Math.sin(ph + j) * amp * 0.12, y + dy));
  }
  return out;
}
function folds(c, tops, bots, w, dark = 'rgba(8,4,10,0.45)', light = 'rgba(255,240,225,0.12)') {
  for (let i = 0; i < tops.length; i++) {
    const a = tops[i], b = bots[i], m = lp(a, b, 0.5);
    const mm = [m[0] + (b[0] - a[0]) * 0.05 + w * 0.6, m[1]];
    curveLine(c, [[a[0] + w * 0.8, a[1]], [mm[0] + w * 0.8, mm[1]], [b[0] + w * 0.8, b[1]]], w * 0.7, light);
    curveLine(c, [a, mm, b], w, dark);
  }
}

// ---------------------------------------------------------------- emissive helpers
function glow(G, x, y, r, col, inten = 1, core = true, halo = 2.6) {
  G.glow = true;
  const e = G.e, R = r * halo;
  const g = e.createRadialGradient(x, y, 0, x, y, R);
  g.addColorStop(0, cs(mix(col, [255, 255, 255], 0.65), inten)); g.addColorStop(0.22, cs(col, inten));
  g.addColorStop(0.5, cs(col, 0.32 * inten)); g.addColorStop(1, cs(col, 0));
  e.fillStyle = g; e.beginPath(); e.arc(x, y, R, 0, TAU); e.fill();
  if (core) {
    const c = G.c, g2 = c.createRadialGradient(x, y, 0, x, y, r);
    g2.addColorStop(0, cs(mix(col, [255, 255, 255], 0.75))); g2.addColorStop(0.55, cs(col)); g2.addColorStop(1, cs(col, 0));
    c.fillStyle = g2; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
}
// glowing arbitrary shape: pathFn(ctx) builds the path
function glowShape(G, pathFn, col, w = 3, inten = 1, colorFill = true) {
  G.glow = true;
  const e = G.e; e.save(); e.lineJoin = 'round';
  pathFn(e); e.strokeStyle = cs(col, 0.18 * inten); e.lineWidth = w * 2; e.stroke();
  e.strokeStyle = cs(col, 0.45 * inten); e.lineWidth = w * 1.2; e.stroke();
  e.fillStyle = cs(mix(col, [255, 255, 255], 0.45), inten); e.fill(); e.restore();
  if (colorFill) { const c = G.c; pathFn(c); c.fillStyle = cs(mix(col, [255, 255, 255], 0.35)); c.fill(); }
}
function eyeGlow(G, x, y, rx, ry, col, rot = 0, inten = 1) {
  glowShape(G, (k) => { k.beginPath(); k.ellipse(x, y, rx, ry, rot, 0, TAU); }, col, Math.max(rx, ry) * 1.2, inten);
  glow(G, x, y, Math.max(rx, ry) * 1.1, col, 0.55 * inten, false, 2.2);
  spec(G.c, x - rx * 0.3, y - ry * 0.3, Math.max(rx, ry) * 0.5, 0.9);
}
// flame tongues painted onto both canvases (teardrop tongues, three heat layers + base glow)
function flames(G, x, y, w, h, n, seed, pal, alpha = 1, onColor = true, lean = 0) {
  G.glow = true;
  const layers = [[pal[0], 1, 0.8], [pal[1], 0.7, 0.92], [pal[2], 0.4, 1]];
  for (const k of onColor ? [G.e, G.c] : [G.e]) {
    const ka = k === G.c ? 0.7 : 1; k.save(); k.globalAlpha *= ka;
    const bg = k.createRadialGradient(x, y - h * 0.15, 0, x, y - h * 0.15, w * 0.6);
    bg.addColorStop(0, cs(pal[1], 0.55 * alpha)); bg.addColorStop(1, cs(pal[0], 0));
    k.fillStyle = bg; k.beginPath(); k.arc(x, y - h * 0.15, w * 0.6, 0, TAU); k.fill();
    for (const [col, sc, a] of layers) {
      const rr = mulberry(seed);
      const g = k.createLinearGradient(0, y + w * 0.1, 0, y - h * sc);
      g.addColorStop(0, cs(col, a * alpha)); g.addColorStop(0.55, cs(col, a * alpha * 0.75)); g.addColorStop(1, cs(col, 0));
      k.fillStyle = g; k.beginPath();
      for (let j = 0; j < n; j++) {
        const t = n > 1 ? j / (n - 1) - 0.5 : 0, bx = x + t * w * sc * 0.8 + (rr() - 0.5) * w * 0.12;
        const hh = h * sc * (0.5 + 0.5 * rr()) * (1 - Math.abs(t) * 0.7), ww = w * sc * (0.12 + rr() * 0.1), sw = (rr() - 0.5) * hh * 0.45 + lean * hh + t * hh * 0.3;
        const by = y + (sc < 1 ? h * 0.05 : 0);
        k.moveTo(bx - ww, by);
        k.bezierCurveTo(bx - ww * 1.1, by - hh * 0.45, bx + sw - ww * 0.4, by - hh * 0.7, bx + sw, by - hh);
        k.bezierCurveTo(bx + sw + ww * 0.15, by - hh * 0.62, bx + ww * 1.1, by - hh * 0.4, bx + ww, by);
        k.arc(bx, by, ww, 0, PI);
      }
      k.fill();
    }
    k.restore();
  }
}
// erase emissive under an occluding shape painted after a glow (keeps bloom from shining through bodies)
function cut(G, pathFn) {
  const e = G.e; e.save(); e.globalAlpha = 1; e.globalCompositeOperation = 'destination-out'; pathFn(e); e.fillStyle = '#000'; e.fill(); e.restore();
}
function bolt(G, a, b, seed, col, w) {
  G.glow = true;
  const r = mulberry(seed), pts = [a]; const n = 9;
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), nx = -dy / d, ny = dx / d;
  for (let i = 1; i < n; i++) { const t = i / n, o = (r() - 0.5) * d * 0.22; pts.push([a[0] + dx * t + nx * o, a[1] + dy * t + ny * o]); }
  pts.push(b);
  for (const [k, ww, cc] of [[G.e, w * 4, cs(col, 0.25)], [G.e, w * 1.8, cs(col, 0.7)], [G.e, w * 0.7, 'rgba(255,255,255,1)'], [G.c, w * 0.8, cs(mix(col, [255, 255, 255], 0.7))]]) line(k, pts, ww, cc);
  return pts;
}
function burst(G, x, y, r, col, seed, spikes = 9, onColor = true) {
  G.glow = true;
  const rr = mulberry(seed);
  const pts = []; for (let i = 0; i < spikes * 2; i++) { const a = (i / (spikes * 2)) * TAU + rr() * 0.2, l = i % 2 ? r * (0.32 + rr() * 0.12) : r * (0.7 + rr() * 0.3); pts.push([x + Math.cos(a) * l, y + Math.sin(a) * l]); }
  for (const k of onColor ? [G.e, G.c] : [G.e]) {
    const g = k.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,250,1)'); g.addColorStop(0.25, cs(mix(col, [255, 255, 255], 0.5), 1)); g.addColorStop(0.6, cs(col, 0.85)); g.addColorStop(1, cs(col, 0));
    k.fillStyle = g; polyPath(k, pts); k.fill();
  }
  glow(G, x, y, r * 0.5, col, 1, false, 2.4);
}
function orb(G, x, y, r, col, dark = false) {
  G.glow = true;
  const c = G.c;
  const g = c.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
  if (dark) { g.addColorStop(0, cs(mix(col, [255, 255, 255], 0.3))); g.addColorStop(0.35, cs(mul(col, 0.4))); g.addColorStop(0.8, 'rgba(8,2,14,1)'); g.addColorStop(1, cs(col, 0.8)); }
  else { g.addColorStop(0, '#ffffff'); g.addColorStop(0.3, cs(mix(col, [255, 255, 255], 0.5))); g.addColorStop(0.85, cs(col)); g.addColorStop(1, cs(mul(col, 0.6), 0.9)); }
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  glow(G, x, y, r * (dark ? 0.9 : 1.1), col, dark ? 0.75 : 1, false, dark ? 2.4 : 2.6);
  if (dark) { const e = G.e; e.fillStyle = 'rgba(0,0,0,0.85)'; e.beginPath(); e.arc(x, y, r * 0.6, 0, TAU); e.fill(); }
}
function smoke(c, x, y, r, seed, col = [60, 60, 66], a = 0.5) {
  const rr = mulberry(seed);
  for (let i = 0; i < 6; i++) {
    const px = x + (rr() - 0.5) * r * 1.4, py = y - rr() * r * 1.4, pr = r * (0.35 + rr() * 0.4);
    const g = c.createRadialGradient(px - pr * 0.3, py - pr * 0.3, 0, px, py, pr);
    g.addColorStop(0, cs(mul(col, 1.5), a)); g.addColorStop(0.6, cs(col, a * 0.7)); g.addColorStop(1, cs(col, 0));
    c.fillStyle = g; c.beginPath(); c.arc(px, py, pr, 0, TAU); c.fill();
  }
}

// ---------------------------------------------------------------- rigs
function frame(o, ang, U) { const cr = Math.cos(ang), sr = Math.sin(ang); return (x, y) => [o[0] + (x * cr - y * sr) * U, o[1] + (x * sr + y * cr) * U]; }
function ik(a, b, l1, l2, s, out = 1, up = false) {
  const dx = b[0] - a[0], dy = b[1] - a[1]; let d = Math.hypot(dx, dy) || 1e-3; const ux = dx / d, uy = dy / d;
  d = clamp(d, Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  const al = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - al * al));
  let nx = -uy, ny = ux; if (nx * s + (up ? -ny : ny) * 0.35 < 0) { nx = -nx; ny = -ny; }
  return [a[0] + ux * al + nx * h * out, a[1] + uy * al + ny * h * out];
}
// front-view biped: joints from pose + proportions (in world units)
function rig(G, P, B) {
  const U = G.U, gy = G.gy, cr = P.crouch || 0, fly = (P.fly || 0) + (B.fly || 0);
  const ln = P.lean || 0, ht = ln + (P.head || 0);
  const pel = [G.cx + (P.sway || 0) * U, gy - (B.hip * (1 - cr * 0.38) + (P.bob || 0) + fly) * U];
  const Pv = frame(pel, ln, U), ch = Pv(0, -B.torso), T = frame(ch, ln, U), nk = T(0, -B.neck);
  const hd = [nk[0] + Math.sin(ht) * B.headR * U, nk[1] - Math.cos(ht) * B.headR * U];
  const J = { U, ln, ht, pel, ch, nk, hd, Pv, T, Hd: frame(hd, ht, U), B, P };
  for (const s of [-1, 1]) {
    const Lg = (s < 0 ? P.legL : P.legR) || {};
    const hip = Pv(s * B.hipW, 0);
    const foot = [G.cx + (P.sway || 0) * U * 0.35 + (s * (B.hipW + B.stance + (Lg.spread || 0)) + (Lg.dx || 0)) * U, gy - (B.ankle + (Lg.lift || 0) + fly) * U];
    J[s < 0 ? 'L' : 'R'] = { hip, knee: ik(hip, foot, B.thigh * U, B.shin * U, s, B.kneeOut ?? 0.55), foot, s };
    J[s < 0 ? 'aL' : 'aR'] = arm(J, s, (s < 0 ? P.armL : P.armR) || {});
  }
  return J;
}
function arm(J, s, A) {
  const B = J.B, U = J.U, sh = J.T(s * B.shW, B.shDrop || 0);
  const l1 = B.uarm * U * (A.f1 ?? 1), l2 = B.farm * U * (A.f2 ?? 1);
  if (A.to) { const tg = J.T(A.to[0], A.to[1]); return { sh, el: ik(sh, tg, l1, l2, s, A.out ?? 0.85, A.up), ha: tg, s }; }
  const dn = [-Math.sin(J.ln), Math.cos(J.ln)], a1 = A.a1 ?? 0.2, a2 = A.a2 ?? 0.2;
  const v1 = rotv(dn, -s * a1), v2 = rotv(dn, -s * (a1 + a2));
  const el = [sh[0] + v1[0] * l1, sh[1] + v1[1] * l1];
  return { sh, el, ha: [el[0] + v2[0] * l2, el[1] + v2[1] * l2], s };
}
function stdPose(anim, i, o = {}) {
  const lift = o.lift ?? 0.06, bob = o.bob ?? 0.008, a1 = o.a1 ?? 0.18, a2 = o.a2 ?? 0.25;
  const P = { anim, i, bob: 0, sway: 0, lean: 0, crouch: o.crouch || 0, head: 0, legL: { lift: 0, spread: 0 }, legR: { lift: 0, spread: 0 },
    armL: { a1, a2 }, armR: { a1, a2 }, atk: -1, pain: 0, dead: 0, k: 0, ph: 0 };
  if (anim === 'idle') { P.bob = i ? bob * 0.6 : 0; P.armL.a1 += i * 0.03; P.armR.a1 += i * 0.03; P.head = i ? 0.03 : 0; P.ph = i * 1.3; }
  else if (anim === 'walk') {
    const ph = (i * PI) / 2;
    P.legL.lift = Math.max(0, Math.sin(ph)) * lift; P.legR.lift = Math.max(0, -Math.sin(ph)) * lift;
    P.bob = i % 2 ? bob : -bob * 0.5; P.sway = [0, 0.012, 0, -0.012][i]; P.lean = [0, 0.03, 0, -0.03][i];
    P.armL.a2 = a2 + [0.25, 0, 0.25, 0.55][i]; P.armR.a2 = a2 + [0.25, 0.55, 0.25, 0][i];
    P.armL.a1 = a1 + [0, -0.05, 0, 0.08][i]; P.armR.a1 = a1 + [0, 0.08, 0, -0.05][i];
    P.head = [0, -0.03, 0, 0.03][i]; P.ph = i * 1.6;
  } else if (anim === 'attack') { P.atk = i; P.ph = 2 + i; }
  else if (anim === 'pain') { P.pain = 1; P.lean = -0.13; P.head = -0.32; P.armL.a1 = 0.95; P.armR.a1 = 0.7; P.armL.a2 = 0.7; P.armR.a2 = 0.95; P.crouch += 0.08; P.sway = -0.012; P.ph = 5; }
  else if (anim === 'death') {
    const t = i / 5; P.k = i; P.dead = t; P.lean = -0.1 - 0.12 * Math.min(1, i / 2); P.head = -0.35 - 0.35 * t;
    P.crouch += Math.min(0.55, i * 0.2); P.armL.a1 = 0.7 + 0.6 * t; P.armR.a1 = 0.5 + 0.9 * t; P.armL.a2 = 0.35; P.armR.a2 = 0.25;
    P.legL.spread = 0.03 * t; P.legR.spread = 0.05 * t; P.ph = 6 + i;
  }
  return P;
}
// paint fn() with both canvases scaled about point p (used to enlarge heads for readability)
function scaled(G, p, k, fn) {
  for (const x of [G.c, G.e]) { x.save(); x.translate(p[0], p[1]); x.scale(k, k); x.translate(-p[0], -p[1]); }
  fn(); G.c.restore(); G.e.restore();
}
// common biped parts
function boot(c, foot, s, w, a, m, toe = 0.15) {
  ball(c, foot[0] + s * w * toe, foot[1] + a * 0.42, w, a * 0.62, m, 0, 0);
  c.fillStyle = 'rgba(10,6,6,0.75)'; c.beginPath(); c.ellipse(foot[0] + s * w * toe, foot[1] + a * 0.9, w * 0.98, a * 0.14, 0, 0, TAU); c.fill();
}
function drawArm(c, A, r0, r1, r2, mU, mF) { limb(c, A.sh, r0, A.el, r1, mU); limb(c, A.el, r1 * 0.98, A.ha, r2, mF || mU); }
function claws(c, p, ang, n, len, w, m, spread = 0.5) {
  for (let i = 0; i < n; i++) {
    const a = ang + (i - (n - 1) / 2) * spread / Math.max(1, n - 1) * 2;
    const pts = curve([p[0] + Math.cos(a) * w * 0.6, p[1] + Math.sin(a) * w * 0.6], a, len, 0.7 * (i % 2 ? 1 : 0.8), 5);
    strandPath(c, pts, w, 0.3); shadeFill(c, m, bbox(pts), 'r');
  }
}
function teeth(c, x0, x1, y, h, n, up = false, col = '#e8dcc0') {
  for (let i = 0; i < n; i++) {
    const x = lerp(x0, x1, (i + 0.5) / n), w = (x1 - x0) / n * 0.48, hh = h * (0.6 + 0.4 * Math.abs(Math.sin(i * 2.3)));
    const g = c.createLinearGradient(0, y, 0, y + (up ? -hh : hh)); g.addColorStop(0, col); g.addColorStop(1, '#6b5a40');
    c.fillStyle = g; c.beginPath(); c.moveTo(x - w, y); c.lineTo(x, y + (up ? -hh : hh)); c.lineTo(x + w, y); c.closePath(); c.fill();
  }
}

// ================================================================ frame pipeline
const FRAME_COUNTS = { idle: 2, walk: 4, attack: 3, pain: 1, death: 6 };
function newG(def, q, cv, ev) {
  const S = def.size, c = cv.getContext('2d'), e = ev.getContext('2d');
  c.setTransform(q, 0, 0, q, 0, 0); e.setTransform(q, 0, 0, q, 0, 0);
  return { c, e, S, U: S / def.world, gy: S, cx: S / 2, q, glow: false, rng: mulberry(def.seed), def };
}
// global lighting pass (one pixel sweep): vertical falloff, shadow-side silhouette edge,
// rim light from above-behind. Done on ImageData: far cheaper than a chain of composites.
function post(cv, def, q) {
  const S = cv.width, c = cv.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  const top = Math.max(0, Math.floor(S * (1 - (def.h + (def.float || 0) + 0.12) / def.world))), H = S - top;
  const img = c.getImageData(0, top, S, H), d = img.data;
  const k = q * (def.size > 256 ? 1.6 : 1.1);
  const sx = Math.max(1, Math.round(k)), sy = Math.max(1, Math.round(k * 1.3));
  const rx = Math.max(1, Math.round(k * 0.9)), ry = Math.max(1, Math.round(k * 2.2));
  const rc = def.rim || [170, 185, 215], ra = def.rimA ?? 0.5, rr = rc[0] * ra, rg = rc[1] * ra, rb = rc[2] * ra;
  const W4 = S * 4, so = sy * W4 + sx * 4, ro = -ry * W4 - rx * 4;
  for (let y = 0; y < H; y++) {
    const t = y / H, f = t < 0.45 ? 1 + 0.08 * (1 - t / 0.45) : 1 - 0.3 * ((t - 0.45) / 0.55);
    const okS = y + sy < H, okR = y - ry >= 0;
    let i = y * W4;
    for (let x = 0; x < S; x++, i += 4) {
      const a = d[i + 3]; if (a === 0) continue;
      const an = okS && x + sx < S ? d[i + so + 3] : 0;
      const au = okR && x - rx >= 0 ? d[i + ro + 3] : 0;
      const m = f * (1 - 0.0024 * (255 - an)), rim = (255 - au) / 255;
      d[i] = d[i] * m + rr * rim; d[i + 1] = d[i + 1] * m + rg * rim; d[i + 2] = d[i + 2] * m + rb * rim;
    }
  }
  c.putImageData(img, 0, top);
  if (def.alpha) {
    c.save(); c.globalCompositeOperation = 'destination-in'; c.fillStyle = `rgba(0,0,0,${def.alpha})`; c.fillRect(0, 0, S, S); c.restore();
  }
}
function renderFrame(def, anim, i, q) {
  const S = def.size * q, cv = mkCanvas(S, S), ev = mkCanvas(S, S);
  const G = newG(def, q, cv, ev); def.draw(G, def.pose(anim, i));
  post(cv, def, q);
  return { color: cv, emissive: G.glow ? ev : null };
}
function drawPool(k, def, S, U, grow, seed, glowOnly) {
  const r = mulberry(seed), w = (def.pool ?? def.h * 0.45) * U * grow, h = w * 0.16, cx = S / 2 + (def.poolX || 0) * U, cy = S - h * 0.95;
  const col = def.blood;
  k.save();
  for (let j = 0; j < 5; j++) {
    const ox = (r() - 0.5) * w * 0.9, rw = w * (0.35 + r() * 0.35), rh = h * (0.55 + r() * 0.4);
    const g = k.createRadialGradient(cx + ox - rw * 0.2, cy - rh * 0.3, 0, cx + ox, cy, rw);
    if (glowOnly) { g.addColorStop(0, cs(mix(col, [255, 255, 200], 0.3), 0.8)); g.addColorStop(0.7, cs(col, 0.4)); g.addColorStop(1, cs(col, 0)); }
    else { g.addColorStop(0, cs(mul(col, 1.25))); g.addColorStop(0.55, cs(col)); g.addColorStop(0.9, cs(mul(col, 0.45))); g.addColorStop(1, cs(mul(col, 0.3), 0)); }
    k.fillStyle = g; k.beginPath(); k.ellipse(cx + ox, cy + (r() - 0.5) * h * 0.3, rw, rh, 0, 0, TAU); k.fill();
  }
  if (!glowOnly) { // wet specular sheen
    k.globalCompositeOperation = 'source-atop';
    const g = k.createRadialGradient(cx - w * 0.2, cy - h * 0.35, 0, cx - w * 0.2, cy - h * 0.35, w * 0.35);
    g.addColorStop(0, 'rgba(255,250,240,0.35)'); g.addColorStop(1, 'rgba(255,250,240,0)'); k.fillStyle = g; k.fillRect(cx - w, cy - h * 2, w * 2, h * 3);
  }
  k.restore();
}
function droplets(k, def, x, y, U, seed, n, spread, a = 1) {
  const r = mulberry(seed), col = def.blood;
  for (let j = 0; j < n; j++) {
    const ang = -PI / 2 + (r() - 0.5) * 2.6, d = r() * spread * U, rr = (0.004 + r() * 0.008) * U;
    const px = x + Math.cos(ang) * d, py = y + Math.sin(ang) * d * 0.7;
    k.fillStyle = cs(mul(col, 0.8 + r() * 0.5), a); k.beginPath(); k.ellipse(px, py, rr, rr * 1.4, ang, 0, TAU); k.fill();
  }
}
const TOPPLE_A = [0, 0.1, 0.38, 0.85, 1.32, PI / 2], TOPPLE_S = [1, 1, 0.97, 0.9, 0.76, 0.58];
const FADE = [1, 0.85, 0.6, 0.4, 0.2, 0];
function deathFrame(def, k, q) {
  const S = def.size * q, U = (def.size / def.world) * q, H = def.h * U;
  const cv = mkCanvas(S, S), ev = mkCanvas(S, S), c = cv.getContext('2d'), e = ev.getContext('2d');
  const G = newG(def, q, cv, ev);
  const dir = def.dir || 1, mode = def.death || 'topple';
  // the collapse is a transform applied while painting (no intermediate canvas)
  const xf = (x) => {
    x.setTransform(1, 0, 0, 1, 0, 0);
    if (mode === 'topple') {
      const A = TOPPLE_A[k] * dir, sq = TOPPLE_S[k], sc = lerp(1, def.lieScale ?? 0.88, k / 5);
      x.translate(0, S); x.scale(1, sq); x.translate(S / 2 - Math.sin(A) * H * 0.5 * sc, -Math.abs(Math.sin(A)) * (def.thick ?? 0.1) * U);
      x.rotate(A); x.scale(sc, sc); x.translate(-S / 2, -S);
    } else if (mode === 'drop') {
      const t = ease(Math.min(1, k / 3)), sq = [1, 1, 0.94, 0.82, 0.64, 0.5][k], A = [0, 0.05, 0.12, 0.18, 0.22, 0.25][k] * dir;
      x.translate(S / 2, S); x.scale(1 + (1 - sq) * 0.45, sq); x.rotate(A); x.translate(-S / 2, -S + (def.float || 0) * U * t);
    } else {
      const sq = [1, 1, 1, 0.97, 0.92, 0.86][k], A = [0, 0.03, 0.07, 0.1, 0.12, 0.12][k] * dir;
      x.translate(S / 2, S); x.scale(1 + (1 - sq) * 0.3, sq); x.rotate(A); x.translate(-S / 2, -S);
    }
    x.scale(q, q);
  };
  xf(c); xf(e);
  const fade = k === 5 ? (def.corpseGlow || 0) : FADE[k];
  e.globalAlpha = fade;
  def.draw(G, def.pose('death', k));
  e.setTransform(1, 0, 0, 1, 0, 0); e.globalAlpha = 1;
  let glowOut = G.glow && fade > 0;
  post(cv, def, q);
  // gore
  c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
  if (k >= 1 && k <= 3 && def.blood) droplets(c, def, S / 2 + (k - 1) * 0.08 * U * dir, S - H * (0.62 - k * 0.12), U, def.seed + k, 10 + k * 3, 0.12 + k * 0.05);
  if (k >= 3 && def.blood) {
    const grow = [0, 0, 0, 0.45, 0.8, 1][k];
    const pc = scratch(S, 'pool'); drawPool(pc.getContext('2d'), def, S, U, grow, def.seed + 7, false);
    c.globalCompositeOperation = 'destination-over'; c.drawImage(pc, 0, 0);
    c.globalCompositeOperation = 'source-over';
    if (k === 5) droplets(c, def, S / 2, S - 0.02 * U, U, def.seed + 11, 8, 0.25);
    if (def.poolGlow) { if (!glowOut) e.clearRect(0, 0, S, S); drawPool(e, def, S, U, grow, def.seed + 7, true); glowOut = true; }
  }
  c.restore();
  return { color: cv, emissive: glowOut ? ev : null };
}

// ================================================================ monsters
const DEFS = {};

// ---------------------------------------------------------------- 1 grunt
const GR = {
  coat: mat('#4f4a33', { tex: 'blotch', texA: 0.55, tex2: 'scratch', tex2A: 0.2 }), coatD: mat('#2c291e', { tex: 'blotch', texA: 0.4 }),
  trou: mat('#3c3a2e', { tex: 'blotch', texA: 0.4, bulge: 0.18 }), wrap: mat('#605842', { tex: 'scratch', texA: 0.55 }),
  boot: mat('#2a211a', { spec: 0.3, tex: 'scratch', texA: 0.35 }), skin: mat('#7e8b68', { tex: 'flesh', texA: 0.6, cool: '#2a1032' }),
  helm: mat('#4d544c', { spec: 0.5, tex: 'rust', texA: 0.5, tex2: 'scratch', tex2A: 0.3 }), web: mat('#5f4c2d', { tex: 'scratch', texA: 0.35 }),
  wood: mat('#5d3a1f', { spec: 0.25, tex: 'scratch', texA: 0.4 }), steel: mat('#3c4046', { spec: 0.65, tex: 'scratch', texA: 0.3 }),
  brass: mat('#a07e3a', { spec: 0.7 }), gore: mat('#5a1812', { spec: 0.4 }),
};
const B_GR = { hip: 0.42, hipW: 0.045, stance: 0.02, torso: 0.215, shW: 0.088, shDrop: 0.012, neck: 0.026, headR: 0.05, thigh: 0.215, shin: 0.2, uarm: 0.15, farm: 0.145, ankle: 0.03, kneeOut: 0.5 };
function drawGrunt(G, P) {
  const { c, U } = G, M = GR, J = rig(G, P, B_GR), T = J.T, V = J.Pv, h = J.Hd, r = G.rng;
  const lL = P.legL.lift || 0, lR = P.legR.lift || 0;
  // back of the coat
  blob(c, [T(-0.1, 0), T(0.1, 0), V(0.15, 0.06), ...hemPts(V, 0.17, -0.17, 0.22, 10, 0.035, r, P.ph), V(-0.15, 0.06)], M.coatD, 'v', false);
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.037 * U, L.knee, 0.031 * U, M.trou);
    limb(c, L.knee, 0.029 * U, L.foot, 0.024 * U, M.wrap);
    boot(c, L.foot, L.s, 0.04 * U, 0.03 * U, M.boot);
  }
  // front coat flaps (open in the middle, tattered hem)
  for (const s of [-1, 1]) {
    const lift = s < 0 ? lL : lR;
    const pts = [T(s * 0.102, 0), T(s * 0.03, 0.04), V(s * 0.022, -0.03), V(s * 0.034, 0.1), ...hemPts(V, s * 0.045, s * 0.178, 0.215 - lift * 0.7, 5, 0.032, r, P.ph), V(s * 0.162, 0.07), T(s * 0.11, 0.1)];
    blob(c, pts, M.coat, 'r', false, 0.3);
    folds(c, [V(s * 0.07, -0.02), V(s * 0.12, 0.0)], [V(s * 0.08, 0.2 - lift * 0.6), V(s * 0.15, 0.19 - lift * 0.6)], 0.006 * U);
  }
  // torso
  blob(c, [T(-0.106, -0.012), T(0, -0.022), T(0.106, -0.012), T(0.1, 0.09), V(0.086, -0.02), V(-0.086, -0.02), T(-0.1, 0.09)], M.coat, 'v', true);
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) { const p = T(s * 0.032, 0.03 + j * 0.042); ball(c, p[0], p[1], 0.006 * U, 0.006 * U, M.brass, 0, 0.5); }
  // webbing: cross strap, belt, pouches
  const sa = T(-0.085, -0.01), sb = V(0.07, -0.04); limb(c, sa, 0.012 * U, sb, 0.012 * U, M.web, 0.3);
  polyPath(c, [V(-0.092, -0.066), V(0.092, -0.066), V(0.094, -0.038), V(-0.094, -0.038)]); shadeFill(c, M.web, bbox([V(-0.092, -0.066), V(0.094, -0.038)]), 'v');
  { const p = V(0, -0.052); c.fillStyle = M.brass.hi; c.fillRect(p[0] - 0.012 * U, p[1] - 0.011 * U, 0.024 * U, 0.022 * U); c.fillStyle = M.brass.sh; c.fillRect(p[0] - 0.007 * U, p[1] - 0.006 * U, 0.014 * U, 0.012 * U); }
  for (const s of [-1, 1]) { const a = V(s * 0.06, -0.06), b = V(s * 0.06, -0.015); blob(c, [[a[0] - 0.02 * U, a[1]], [a[0] + 0.02 * U, a[1]], [b[0] + 0.019 * U, b[1]], [b[0] - 0.019 * U, b[1]]], M.web, 'r', false, 0.35); line(c, [[a[0] - 0.02 * U, a[1] + 0.008 * U], [a[0] + 0.02 * U, a[1] + 0.008 * U]], 0.003 * U, 'rgba(0,0,0,0.5)'); }
  // collar + neck + head
  scaled(G, J.nk, 1.2, () => {
  limb(c, J.nk, 0.021 * U, h(0, 0.025), 0.02 * U, M.skin);
  blob(c, [T(-0.064, -0.02), T(-0.03, -0.058), T(-0.006, -0.008), T(0.006, -0.008), T(0.03, -0.058), T(0.064, -0.02), T(0.05, 0.03), T(-0.05, 0.03)], M.coat, 'r', false, 0.35);
  const hc = h(0, 0.004); ball(c, hc[0], hc[1], 0.041 * U, 0.05 * U, M.skin, J.ht, 0);
  aoEllipse(c, ...h(-0.022, 0.02), 0.014 * U, 0.012 * U, 0.55); aoEllipse(c, ...h(0.022, 0.02), 0.014 * U, 0.012 * U, 0.55);
  for (const s of [-1, 1]) { const p = h(s * 0.017, -0.001); c.fillStyle = '#0b0606'; c.beginPath(); c.ellipse(p[0], p[1], 0.013 * U, 0.01 * U, J.ht + s * 0.25, 0, TAU); c.fill(); eyeGlow(G, p[0], p[1], 0.0062 * U, 0.0048 * U, [120, 255, 90], J.ht); }
  { const p = h(0, 0.013); c.fillStyle = '#140808'; c.beginPath(); c.moveTo(p[0] - 0.006 * U, p[1] + 0.008 * U); c.lineTo(p[0], p[1] - 0.004 * U); c.lineTo(p[0] + 0.006 * U, p[1] + 0.008 * U); c.fill(); }
  { // rotted mouth showing teeth, torn cheek
    const m0 = h(-0.018, 0.031), m1 = h(0.02, 0.031); c.fillStyle = '#1a0606'; c.beginPath(); c.ellipse((m0[0] + m1[0]) / 2, m0[1] + 0.004 * U, 0.021 * U, 0.009 * U, J.ht, 0, TAU); c.fill();
    teeth(c, m0[0] + 0.002 * U, m1[0] - 0.002 * U, m0[1] - 0.001 * U, 0.008 * U, 7, false, '#d6caa0');
    teeth(c, m0[0] + 0.004 * U, m1[0] - 0.003 * U, m0[1] + 0.011 * U, 0.006 * U, 6, true, '#c4b48a');
    const ch = h(0.025, 0.022); c.fillStyle = 'rgba(80,16,14,0.9)'; c.beginPath(); c.ellipse(ch[0], ch[1], 0.009 * U, 0.012 * U, 0.3, 0, TAU); c.fill();
  }
  { // helmet
    const hc2 = h(0, -0.014);
    c.save(); c.translate(hc2[0], hc2[1]); c.rotate(J.ht);
    c.beginPath(); c.ellipse(0, 0, 0.056 * U, 0.05 * U, 0, PI, TAU); c.closePath(); shadeFill(c, M.helm, [-0.056 * U, -0.05 * U, 0.056 * U, 0], 'r');
    c.beginPath(); c.ellipse(0, 0.002 * U, 0.072 * U, 0.016 * U, 0, 0, TAU); shadeFill(c, M.helm, [-0.072 * U, -0.014 * U, 0.072 * U, 0.018 * U], 'v');
    c.fillStyle = 'rgba(0,0,0,0.35)'; c.beginPath(); c.ellipse(0.012 * U, -0.03 * U, 0.012 * U, 0.007 * U, 0.4, 0, TAU); c.fill(); // dent
    spec(c, -0.022 * U, -0.03 * U, 0.016 * U, 0.55);
    c.restore();
    aoEllipse(c, ...h(0, 0.004), 0.05 * U, 0.012 * U, 0.55);
    line(c, [h(-0.04, -0.008), h(-0.036, 0.04), h(0, 0.052)], 0.0035 * U, '#2a2016');
  }
  });
  // rifle + arms
  const aim = P.anim === 'attack', dead = P.dead > 0.3;
  let hl, hr;
  if (!aim) {
    const s0 = dead ? [0.14, 0.15] : [0.08, 0.24], m0 = dead ? [0.02, -0.18] : [-0.12, -0.15];
    const S0 = T(...s0), M0 = T(...m0), at = (t) => lp(S0, M0, t);
    limb(c, S0, 0.022 * U, at(0.3), 0.016 * U, M.wood); limb(c, at(0.28), 0.014 * U, at(0.44), 0.013 * U, M.steel);
    limb(c, at(0.42), 0.012 * U, at(0.76), 0.011 * U, M.wood); limb(c, at(0.74), 0.006 * U, M0, 0.0055 * U, M.steel, 0.2);
    const bt = lp(S0, M0, 1.16); limb(c, M0, 0.004 * U, bt, 0.0015 * U, mat('#9aa0a8', { spec: 0.9 }), 0.1);
    const mg = at(0.36); limb(c, mg, 0.008 * U, [mg[0] + 0.02 * U, mg[1] + 0.03 * U], 0.007 * U, M.steel, 0.2);
    hl = [lerp(s0[0], m0[0], 0.58), lerp(s0[1], m0[1], 0.58)]; hr = [lerp(s0[0], m0[0], 0.24), lerp(s0[1], m0[1], 0.24)];
  } else {
    limb(c, T(0.088, -0.004), 0.021 * U, T(0.05, 0.04), 0.016 * U, M.wood);
    const rc = T(0.036, 0.05); ball(c, rc[0], rc[1], 0.02 * U, 0.017 * U, M.steel);
    limb(c, T(0.03, 0.052), 0.013 * U, T(0.003, 0.064), 0.012 * U, M.wood);
    const mz = T(0, 0.066); ball(c, mz[0], mz[1], 0.0135 * U, 0.0135 * U, M.steel, 0, 0.3); c.fillStyle = '#050303'; c.beginPath(); c.arc(mz[0], mz[1], 0.0065 * U, 0, TAU); c.fill();
    hr = [0.056, 0.058]; hl = [0.008, 0.08];
  }
  const aL = arm(J, -1, { to: hl }), aR = arm(J, 1, { to: hr });
  for (const A of [aL, aR]) { drawArm(c, A, 0.03 * U, 0.026 * U, 0.022 * U, M.coat); ball(c, A.ha[0], A.ha[1], 0.02 * U, 0.018 * U, M.skin, 0, 0.3); }
  if (aim) {
    const mz = T(0, 0.066);
    if (P.atk === 1) burst(G, mz[0], mz[1], 0.075 * U, [255, 190, 70], 11, 8);
    if (P.atk === 2) smoke(c, mz[0], mz[1] - 0.02 * U, 0.03 * U, 5, [90, 90, 86], 0.45);
  }
}
DEFS.grunt = { size: 256, world: 1.0, h: 0.8, blood: [92, 18, 12], rim: [170, 200, 170], dir: 1, thick: 0.1, draw: drawGrunt,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.055 }); if (a === 'attack') { P.lean = i === 1 ? -0.045 : -0.01; P.head = i === 1 ? -0.07 : 0.03; } return P; } };

// ---------------------------------------------------------------- 2 imp
const IM = {
  skin: mat('#8c2d14', { tex: 'crack', texA: 0.6, tex2: 'blotch', tex2A: 0.35, warm: '#ffc080', bulge: 0.35 }), belly: mat('#a84a22', { tex: 'flesh', texA: 0.45, warm: '#ffd090' }),
  horn: mat('#231915', { spec: 0.45, warm: '#e0c0a0' }), claw: mat('#d8c7a2', { spec: 0.5 }), dark: mat('#3a0f08', { tex: 'crack', texA: 0.5 }),
  rag: mat('#3a2a1e', { tex: 'blotch', texA: 0.5 }), bone: mat('#cfc0a0', { spec: 0.3, tex: 'grain', texA: 0.3 }),
};
const B_IM = { hip: 0.34, hipW: 0.042, stance: 0.035, torso: 0.19, shW: 0.074, shDrop: 0.012, neck: 0.022, headR: 0.044, thigh: 0.17, shin: 0.17, uarm: 0.16, farm: 0.165, ankle: 0.055, kneeOut: 0.85 };
function emberCracks(G, x0, y0, x1, y1, n, seed, inten = 0.8) {
  const r = mulberry(seed), { c, e } = G; G.glow = true;
  for (let k = 0; k < n; k++) {
    let x = lerp(x0, x1, r()), y = lerp(y0, y1, r()), a = r() * TAU; const pts = [[x, y]];
    for (let j = 0; j < 7; j++) { a += (r() - 0.5) * 0.9; x += Math.cos(a) * (x1 - x0) * 0.06; y += Math.sin(a) * (y1 - y0) * 0.06; pts.push([x, y]); }
    c.save(); c.globalCompositeOperation = 'source-atop'; line(c, pts, 1.3, 'rgba(255,130,30,0.9)'); line(c, pts, 0.5, 'rgba(255,240,170,0.9)'); c.restore();
    line(e, pts, 3.2, `rgba(255,110,20,${0.35 * inten})`); line(e, pts, 1.2, `rgba(255,200,90,${inten})`);
  }
}
function fireball(G, x, y, r, seed, col = [255, 130, 30]) {
  flames(G, x, y + r * 0.6, r * 1.6, r * 2.6, 7, seed, [[200, 40, 10], [255, 130, 20], [255, 230, 120]], 0.9);
  orb(G, x, y, r, col);
}
function drawImp(G, P) {
  const { c, U } = G, M = IM, J = rig(G, P, B_IM), T = J.T, V = J.Pv, h = J.Hd;
  // tail
  { const pts = curve(V(0.03, 0.03), 0.15 + Math.sin(P.ph) * 0.15, 0.24 * U, -2.6, 14); strandPath(c, pts, 0.022 * U, 0.006 * U); shadeFill(c, M.skin, bbox(pts));
    const tp = pts[pts.length - 1], a = Math.atan2(tp[1] - pts[pts.length - 3][1], tp[0] - pts[pts.length - 3][0]);
    polyPath(c, [[tp[0] + Math.cos(a) * 0.035 * U, tp[1] + Math.sin(a) * 0.035 * U], [tp[0] + Math.cos(a + 2.2) * 0.018 * U, tp[1] + Math.sin(a + 2.2) * 0.018 * U], tp, [tp[0] + Math.cos(a - 2.2) * 0.018 * U, tp[1] + Math.sin(a - 2.2) * 0.018 * U]]); shadeFill(c, M.horn, bbox([tp, [tp[0] + 0.04 * U, tp[1] + 0.04 * U]])); }
  // digitigrade legs
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.034 * U, L.knee, 0.022 * U, M.skin);
    limb(c, L.knee, 0.021 * U, L.foot, 0.013 * U, M.skin);
    const toe = [L.foot[0] + L.s * 0.012 * U, L.foot[1] + 0.045 * U];
    limb(c, L.foot, 0.014 * U, toe, 0.016 * U, M.dark);
    claws(c, [toe[0], toe[1] + 0.004 * U], PI / 2 + L.s * 0.15, 3, 0.022 * U, 0.008 * U, M.claw, 0.55);
    const kp = L.knee; ball(c, kp[0], kp[1], 0.018 * U, 0.016 * U, M.skin, 0, 0.2);
  }
  // loin rag + bone trinkets
  blob(c, [V(-0.06, -0.035), V(0.06, -0.035), V(0.045, 0.04), V(0.02, 0.095), V(0.0, 0.06), V(-0.025, 0.1), V(-0.05, 0.035)], M.rag, 'd', false, 0.3);
  line(c, [V(-0.062, -0.03), V(0.062, -0.03)], 0.008 * U, '#2a1a10');
  // torso: wiry chest, ribs, abdomen
  blob(c, [T(-0.09, -0.01), T(-0.04, -0.03), T(0.04, -0.03), T(0.09, -0.01), T(0.075, 0.08), V(0.05, -0.05), V(0.035, -0.02), V(-0.035, -0.02), V(-0.05, -0.05), T(-0.075, 0.08)], M.skin, 'v', true, 0.3);
  blob(c, [T(-0.035, 0.09), T(0.035, 0.09), V(0.03, -0.03), V(-0.03, -0.03)], M.belly, 'r', true);
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) curveLine(c, [T(s * 0.018, 0.04 + j * 0.022), T(s * 0.055, 0.035 + j * 0.022), T(s * 0.075, 0.05 + j * 0.02)], 0.0045 * U, 'rgba(30,6,2,0.55)');
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) curveLine(c, [T(s * 0.02, 0.034 + j * 0.022), T(s * 0.055, 0.029 + j * 0.022)], 0.003 * U, 'rgba(255,170,110,0.35)');
  emberCracks(G, ...T(-0.07, 0.0), ...T(0.07, 0.17), 7, 31, 0.7);
  // head
  scaled(G, J.nk, 1.12, () => {
  limb(c, J.nk, 0.02 * U, h(0, 0.02), 0.018 * U, M.skin);
  for (const s of [-1, 1]) { // ears
    polyPath(c, [h(s * 0.036, -0.012), h(s * 0.095, -0.04), h(s * 0.04, 0.012)]); shadeFill(c, M.skin, bbox([h(s * 0.036, -0.04), h(s * 0.095, 0.012)]));
  }
  const hp = [h(-0.042, -0.025), h(0, -0.045), h(0.042, -0.025), h(0.046, 0.005), h(0.03, 0.035), h(0.01, 0.06), h(-0.01, 0.06), h(-0.03, 0.035), h(-0.046, 0.005)];
  blob(c, hp, M.skin, 'r', true);
  aoEllipse(c, ...h(0, -0.004), 0.045 * U, 0.012 * U, 0.55);
  line(c, [h(-0.04, -0.012), h(-0.01, -0.004), h(0, -0.01), h(0.01, -0.004), h(0.04, -0.012)], 0.008 * U, 'rgba(50,10,4,0.7)');
  line(c, [h(-0.038, -0.016), h(-0.01, -0.009)], 0.003 * U, 'rgba(255,170,100,0.45)');
  for (const s of [-1, 1]) { const p = h(s * 0.019, 0.004); c.fillStyle = '#120402'; c.beginPath(); c.ellipse(p[0], p[1], 0.011 * U, 0.006 * U, J.ht + s * 0.35, 0, TAU); c.fill(); eyeGlow(G, p[0], p[1], 0.0085 * U, 0.0042 * U, [255, 210, 40], J.ht + s * 0.35); }
  { const m0 = h(-0.024, 0.03), m1 = h(0.024, 0.03), mid = h(0, 0.044); c.fillStyle = '#1a0402'; c.beginPath(); c.moveTo(m0[0], m0[1]); c.quadraticCurveTo(mid[0], mid[1] + 0.01 * U, m1[0], m1[1]); c.quadraticCurveTo(mid[0], mid[1] - 0.006 * U, m0[0], m0[1]); c.fill();
    teeth(c, m0[0] + 0.003 * U, m1[0] - 0.003 * U, m0[1] + 0.002 * U, 0.01 * U, 6, false); }
  for (const s of [-1, 1]) {
    horn(c, h(s * 0.026, -0.03), -PI / 2 + s * 0.75, 0.13 * U, 0.024 * U, -s * 1.5, M.horn);
    horn(c, h(s * 0.012, -0.04), -PI / 2 + s * 0.25, 0.035 * U, 0.01 * U, -s * 0.3, M.horn, false);
  }
  });
  // arms
  let toL = null, toR = null;
  if (P.atk === 0) toR = [0.12, -0.2];
  if (P.atk === 1) { toR = [0.03, 0.05]; toL = [-0.11, 0.1]; }
  if (P.atk === 2) toR = [0.1, 0.12];
  const aL = toL ? arm(J, -1, { to: toL }) : J.aL, aR = toR ? arm(J, 1, { to: toR, up: P.atk === 0 }) : J.aR;
  for (const A of [aL, aR]) {
    ball(c, A.sh[0], A.sh[1], 0.028 * U, 0.024 * U, M.skin, 0, 0.3);
    limb(c, A.sh, 0.024 * U, A.el, 0.018 * U, M.skin); limb(c, A.el, 0.018 * U, A.ha, 0.014 * U, M.skin);
    for (const sp of [0, 1]) { const b = lp(A.sh, A.el, 0.2 + sp * 0.3); horn(c, b, -PI / 2 + A.s * 0.9, 0.025 * U, 0.009 * U, A.s * 0.3, M.horn, false); }
    const big = P.atk === 1 && A.s > 0 ? 1.35 : 1;
    ball(c, A.ha[0], A.ha[1], 0.019 * U * big, 0.017 * U * big, M.skin, 0, 0.2);
    const ang = Math.atan2(A.ha[1] - A.el[1], A.ha[0] - A.el[0]);
    claws(c, A.ha, ang, 4, 0.03 * U * big, 0.008 * U * big, M.claw, 0.6);
  }
  if (P.atk === 0) fireball(G, aR.ha[0], aR.ha[1] - 0.035 * U, 0.03 * U, 3);
  if (P.atk === 1) fireball(G, aR.ha[0], aR.ha[1] + 0.005 * U, 0.068 * U, 4);
  if (P.atk === 2) { const r2 = mulberry(9); for (let j = 0; j < 7; j++) glow(G, aR.ha[0] + (r2() - 0.5) * 0.08 * U, aR.ha[1] - r2() * 0.1 * U, 0.004 * U, [255, 150, 40], 1, true); }
  if (P.dead < 0.8) emberCracks(G, ...h(-0.03, -0.02), ...h(0.03, 0.03), 2, 7, 0.5);
}
DEFS.imp = { size: 256, world: 1.0, h: 0.74, blood: [110, 26, 6], rim: [255, 170, 110], rimA: 0.5, dir: -1, thick: 0.09, poolGlow: false, draw: drawImp,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.06, a1: 0.32, a2: 0.35, crouch: 0.08 }); P.head += 0.0; if (a === 'attack') { P.lean = [-0.06, 0.06, 0.02][i]; P.crouch = 0.12; } return P; } };

// ---------------------------------------------------------------- 3 hound
const HO = {
  hide: mat('#3a2620', { tex: 'blotch', texA: 0.6, tex2: 'scratch', tex2A: 0.3, warm: '#ffb080', bulge: 0.3 }), flesh: mat('#7a1a14', { spec: 0.45, tex: 'flesh', texA: 0.6 }),
  bone: mat('#d2c3a0', { spec: 0.35, tex: 'grain', texA: 0.35 }), claw: mat('#1c1512', { spec: 0.5 }), dark: mat('#1e1311', { tex: 'blotch', texA: 0.4 }),
};
function drawHound(G, P) {
  const { c, U, gy } = G, M = HO, dead = P.dead || 0, at = P.atk;
  const cx = G.cx + (P.sway || 0) * U;
  const lunge = at === 1 ? 1 : 0, crouch = (P.crouch || 0) + (at === 0 ? 0.25 : 0) + dead * 0.9;
  const by = gy - (0.27 - 0.09 * crouch - 0.12 * Math.max(0, dead - 0.3)) * U - (P.bob || 0) * U;
  const sp = 1 + dead * 0.9; // leg splay
  const ph = P.ph || 0;
  // hind legs (behind)
  for (const s of [-1, 1]) {
    const lift = (s < 0 ? P.legR.lift : P.legL.lift) || 0;
    const hip = [cx + s * 0.085 * U, by - 0.03 * U], paw = [cx + s * 0.1 * U * sp, gy - 0.012 * U - lift * U];
    const kn = ik(hip, paw, 0.15 * U, 0.15 * U, s, 0.9);
    ball(c, hip[0] + s * 0.02 * U, hip[1] - 0.01 * U, 0.075 * U, 0.07 * U, M.hide);
    limb(c, hip, 0.04 * U, kn, 0.022 * U, M.hide); limb(c, kn, 0.02 * U, paw, 0.014 * U, M.dark);
    claws(c, [paw[0], paw[1] + 0.006 * U], PI / 2, 3, 0.014 * U, 0.007 * U, M.claw, 0.5);
  }
  // spine spikes rising behind shoulders
  for (let j = 0; j < 5; j++) { const x = cx + (j - 2) * 0.03 * U; horn(c, [x, by - 0.06 * U + Math.abs(j - 2) * 0.012 * U], -PI / 2 + (j - 2) * 0.32, (0.1 - Math.abs(j - 2) * 0.018) * U, 0.024 * U, (j - 2) * 0.2, M.bone); }
  // chest barrel with exposed ribs at flanks
  ball(c, cx, by, 0.135 * U, 0.1 * U, M.hide);
  for (const s of [-1, 1]) {
    c.save(); c.beginPath(); c.ellipse(cx + s * 0.085 * U, by + 0.01 * U, 0.06 * U, 0.075 * U, 0, 0, TAU); c.clip();
    ball(c, cx + s * 0.085 * U, by + 0.01 * U, 0.06 * U, 0.075 * U, M.flesh, 0, 0);
    for (let j = 0; j < 5; j++) { const y = by - 0.045 * U + j * 0.022 * U; limb(c, [cx + s * 0.04 * U, y], 0.006 * U, [cx + s * 0.135 * U, y + 0.02 * U], 0.004 * U, M.bone, 0.5); }
    c.restore();
  }
  // forelegs
  for (const s of [-1, 1]) {
    const lift = (s < 0 ? P.legL.lift : P.legR.lift) || 0;
    const sh = [cx + s * 0.1 * U, by - 0.01 * U], paw = [cx + s * (0.11 + lunge * 0.03) * U * sp, gy - 0.014 * U - lift * U];
    const el = ik(sh, paw, 0.13 * U, 0.14 * U, s, 0.7);
    ball(c, sh[0], sh[1], 0.05 * U, 0.055 * U, M.hide, 0, 0.3);
    limb(c, sh, 0.045 * U, el, 0.026 * U, M.hide); limb(c, el, 0.024 * U, paw, 0.017 * U, M.dark);
    ball(c, paw[0], paw[1] + 0.002 * U, 0.025 * U, 0.013 * U, M.dark, 0, 0);
    claws(c, [paw[0], paw[1] + 0.008 * U], PI / 2, 4, 0.016 * U, 0.008 * U, M.claw, 0.6);
  }
  // head (low, thrust forward)
  const hs = 1 + lunge * 0.22 + (at === 0 ? 0.05 : 0), tilt = (P.head || 0) + dead * 0.6;
  const hx0 = cx + Math.sin(tilt) * 0.02 * U, hy = by + (0.03 + 0.04 * lunge + dead * 0.05) * U;
  const H = frame([hx0, hy], tilt, U * hs);
  const jaw = at === 1 ? 1 : at === 0 ? 0.45 : at === 2 ? 0.3 : P.pain ? 0.55 : dead ? 0.4 : 0.12 + (P.anim === 'walk' ? 0.08 : 0);
  for (const s of [-1, 1]) horn(c, H(s * 0.045, -0.04), -PI / 2 + s * 1.1, 0.11 * U * hs, 0.022 * U * hs, -s * 1.2, M.bone);
  blob(c, [H(-0.07, -0.03), H(-0.03, -0.065), H(0.03, -0.065), H(0.07, -0.03), H(0.065, 0.02), H(0.03, 0.04), H(-0.03, 0.04), H(-0.065, 0.02)], M.hide, 'r', true, 0.4);
  // lower jaw + burning maw
  const jy = 0.06 + jaw * 0.06;
  const mawPts = [H(-0.045, 0.035), H(0.045, 0.035), H(0.04, jy + 0.02), H(0, jy + 0.035), H(-0.04, jy + 0.02)];
  smoothPath(c, mawPts); c.fillStyle = '#1a0503'; c.fill();
  { const mc = H(0, 0.04 + jaw * 0.035); glow(G, mc[0], mc[1], (0.018 + jaw * 0.022) * U * hs, [255, 110, 20], 0.9 + jaw * 0.3, true, 2.4);
    if (jaw > 0.25) flames(G, mc[0], mc[1] + 0.012 * U, 0.06 * U * hs * jaw, 0.06 * U * hs * (0.5 + jaw), 6, 21, [[220, 50, 10], [255, 140, 30], [255, 240, 150]], 0.9); }
  blob(c, [H(-0.05, jy - 0.005), H(0.05, jy - 0.005), H(0.042, jy + 0.03), H(0, jy + 0.045), H(-0.042, jy + 0.03)], M.hide, 'r', true);
  { const a = H(-0.04, jy), b = H(0.04, jy); teeth(c, a[0], b[0], a[1], 0.018 * U * hs, 7, true); }
  // snout (foreshortened, toward viewer)
  blob(c, [H(-0.048, -0.02), H(0.048, -0.02), H(0.05, 0.02), H(0.03, 0.045), H(-0.03, 0.045), H(-0.05, 0.02)], M.hide, 'r', true, 0.35);
  { const a = H(-0.04, 0.042), b = H(0.04, 0.042); teeth(c, a[0], b[0], a[1] - 0.002 * U, 0.02 * U * hs, 8, false); }
  ball(c, ...H(0, -0.002), 0.026 * U * hs, 0.016 * U * hs, M.dark, 0, 0.3);
  for (const s of [-1, 1]) { const n = H(s * 0.011, 0.002); c.fillStyle = '#050202'; c.beginPath(); c.ellipse(n[0], n[1], 0.006 * U * hs, 0.004 * U * hs, s * 0.5, 0, TAU); c.fill(); }
  for (const s of [-1, 1]) {
    const e = H(s * 0.042, -0.035); c.fillStyle = '#0a0302'; c.beginPath(); c.ellipse(e[0], e[1], 0.016 * U * hs, 0.009 * U * hs, s * 0.45 + tilt, 0, TAU); c.fill();
    if (dead < 0.6) eyeGlow(G, e[0], e[1], 0.011 * U * hs, 0.005 * U * hs, [255, 170, 30], s * 0.45 + tilt);
    line(c, [H(s * 0.02, -0.05), H(s * 0.065, -0.05)], 0.008 * U * hs, 'rgba(20,8,6,0.75)');
  }
  if (at === 1) { const mc = H(0, 0.07); burst(G, mc[0], mc[1] + 0.02 * U, 0.06 * U, [255, 120, 20], 13, 7); }
  // drool / embers
  if (dead < 0.5) { const r2 = mulberry(P.ph * 10 + 3); for (let j = 0; j < 4; j++) { const p = H((r2() - 0.5) * 0.08, jy + 0.05 + r2() * 0.03); glow(G, p[0], p[1], 0.003 * U, [255, 140, 30], 0.9, true); } }
}
DEFS.hound = { size: 256, world: 1.0, h: 0.45, blood: [100, 10, 8], rim: [255, 160, 120], dir: 1, death: 'sink', pool: 0.4, draw: drawHound,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.04, bob: 0.01 }); P.lean = 0; P.sway *= 0.5; if (a === 'pain') { P.head = 0.4; P.sway = -0.015; } if (a === 'death') { P.head = 0.3 + i * 0.08; } return P; } };

// ---------------------------------------------------------------- 4 wraith
const WR = {
  cloak: mat('#323c4e', { tex: 'blotch', texA: 0.55, cool: '#08102a', warm: '#d8e8ff' }), inner: mat('#1a2030', { tex: 'blotch', texA: 0.4, cool: '#04081a' }),
  bone: mat('#c8d0d8', { spec: 0.35, tex: 'grain', texA: 0.3, warm: '#e8f4ff', cool: '#102040' }),
};
function drawWraith(G, P) {
  const { c, U, gy, rng: r } = G, M = WR, ph = P.ph || 0, at = P.atk;
  const cx = G.cx + (P.sway || 0) * U, bob = Math.sin(ph) * 0.012 + (P.bob || 0);
  const top = gy - (0.94 + bob) * U, shY = gy - (0.72 + bob) * U, hemY = gy - (0.12 + bob) * U;
  const tilt = (P.head || 0) + (P.pain ? -0.25 : 0);
  const F = (x, y) => [cx + x * U, shY + y * U];
  // back drape + trailing tatters
  const back = [F(-0.12, -0.02), F(0.12, -0.02), F(0.2, 0.2), F(0.24, 0.45)];
  for (let j = 0; j <= 12; j++) { const t = j / 12, x = lerp(0.24, -0.24, t), len = 0.58 + 0.1 * Math.sin(j * 2.7) + (j % 2 ? 0.08 : 0); back.push(F(x + Math.sin(ph + j) * 0.015, len + Math.sin(ph * 1.3 + j * 1.7) * 0.02)); }
  back.push(F(-0.24, 0.45), F(-0.2, 0.2));
  blob(c, back, M.inner, 'd', true);
  // individual long tatters
  for (let j = 0; j < 7; j++) {
    const x = -0.15 + j * 0.05, base = F(x, 0.4), pts = curve(base, PI / 2 + Math.sin(ph + j) * 0.15, (0.18 + (j % 3) * 0.05) * U, Math.sin(ph * 0.7 + j * 2) * 0.6, 8, 0.04, ph + j);
    strandPath(c, pts, 0.045 * U, 0.004 * U); shadeFill(c, j % 2 ? M.cloak : M.inner, bbox(pts), 'd');
  }
  // front robe body tapering
  const front = [F(-0.1, 0), F(0.1, 0), F(0.13, 0.22), F(0.15, 0.42)];
  for (let j = 0; j <= 8; j++) { const t = j / 8, x = lerp(0.15, -0.15, t); front.push(F(x + Math.sin(ph + j) * 0.01, 0.44 + (j % 2 ? 0.1 : 0) + Math.sin(ph + j * 1.9) * 0.02)); }
  front.push(F(-0.15, 0.42), F(-0.13, 0.22));
  blob(c, front, M.cloak, 'v', true);
  folds(c, [F(-0.06, 0.05), F(0, 0.06), F(0.06, 0.05)], [F(-0.1, 0.48), F(0.01, 0.5), F(0.1, 0.48)], 0.007 * U, 'rgba(2,4,14,0.5)', 'rgba(200,220,255,0.1)');
  // ribs glimpsed through torn chest
  c.save(); c.beginPath(); c.ellipse(...F(0, 0.12), 0.05 * U, 0.07 * U, 0, 0, TAU); c.fillStyle = '#05070e'; c.fill(); c.clip();
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) limb(c, F(s * 0.008, 0.07 + j * 0.028), 0.005 * U, F(s * 0.055, 0.085 + j * 0.028), 0.003 * U, M.bone, 0);
  limb(c, F(0, 0.05), 0.006 * U, F(0, 0.2), 0.006 * U, M.bone, 0);
  c.restore();
  glow(G, ...F(0, 0.13), 0.02 * U, [90, 170, 255], 0.5, false, 2);
  // arms: drapey sleeves with skeletal hands
  const hands = at === 0 ? [[-0.2, -0.08], [0.2, -0.08]] : at === 1 ? [[-0.05, 0.13], [0.05, 0.13]] : at === 2 ? [[-0.15, 0.1], [0.15, 0.1]]
    : P.pain ? [[-0.22, -0.05], [0.18, -0.1]] : [[-0.17 + Math.sin(ph) * 0.01, 0.2], [0.17 - Math.sin(ph) * 0.01, 0.22]];
  for (const [k, s] of [[0, -1], [1, 1]]) {
    const sh = F(s * 0.1, 0.02), ha = F(...hands[k]);
    const el = ik(sh, ha, 0.16 * U, 0.15 * U, s, 0.8);
    const sl = [sh, el, lp(el, ha, 0.7)];
    smoothPath(c, sl, false); const out = strandPath(c, sl, 0.05 * U, 0.075 * U); shadeFill(c, M.cloak, bbox(out), 'r');
    // tattered cuff strands
    const cf = lp(el, ha, 0.72);
    for (let j = 0; j < 3; j++) { const pts = curve([cf[0] + (j - 1) * 0.02 * U, cf[1]], PI / 2 + s * 0.2, (0.05 + j * 0.02) * U, Math.sin(ph + j) * 0.5, 5); strandPath(c, pts, 0.02 * U, 0.002 * U); shadeFill(c, M.inner, bbox(pts), 'd'); }
    // bony hand + long fingers
    ball(c, ha[0], ha[1], 0.016 * U, 0.013 * U, M.bone, 0, 0.3);
    const fa = Math.atan2(ha[1] - el[1], ha[0] - el[0]);
    for (let f = 0; f < 4; f++) { const a = fa + (f - 1.5) * 0.28; const pts = curve(ha, a, 0.05 * U, 0.6 * s, 4); line(c, pts, 0.006 * U, M.bone.base); line(c, pts.map((p) => [p[0] - 0.002 * U, p[1] - 0.002 * U]), 0.002 * U, M.bone.hi); }
    if (at === 0) orb(G, ha[0], ha[1] - 0.03 * U, 0.025 * U, [120, 190, 255]);
    if (at !== 1) glow(G, ha[0], ha[1], 0.02 * U, [90, 160, 255], 0.35, false, 2);
  }
  if (at === 1) { const p = F(0, 0.17); orb(G, p[0], p[1], 0.06 * U, [130, 200, 255]); for (let j = 0; j < 6; j++) { const a = j * TAU / 6 + 0.3; bolt(G, p, [p[0] + Math.cos(a) * 0.1 * U, p[1] + Math.sin(a) * 0.09 * U], 40 + j, [150, 210, 255], 0.004 * U); } }
  // hood
  const H = frame(F(0, -0.1), tilt, U);
  const hood = [H(-0.1, 0.12), H(-0.11, 0.0), H(-0.07, -0.09), H(-0.01, -0.15), H(0.03, -0.18), H(0.04, -0.12), H(0.09, -0.06), H(0.11, 0.04), H(0.1, 0.12), H(0, 0.14)];
  blob(c, hood, M.cloak, 'r', true, 0.3);
  const vo = [H(-0.06, 0.07), H(-0.065, -0.01), H(-0.03, -0.07), H(0.03, -0.07), H(0.065, -0.01), H(0.06, 0.07), H(0, 0.1)];
  smoothPath(c, vo); const vg = c.createRadialGradient(...H(0, 0.0), 0, ...H(0, 0.0), 0.08 * U); vg.addColorStop(0, '#0a1222'); vg.addColorStop(1, '#010206'); c.fillStyle = vg; c.fill();
  // ghost skull hint
  c.save(); c.globalAlpha = 0.35; ball(c, ...H(0, 0.005), 0.035 * U, 0.04 * U, M.bone, tilt, 0); c.restore();
  c.save(); c.globalAlpha = 0.5; const t0 = H(-0.018, 0.04), t1 = H(0.018, 0.04); teeth(c, t0[0], t1[0], t0[1], 0.01 * U, 6, false, '#b8c8d8'); c.restore();
  for (const s of [-1, 1]) { const e = H(s * 0.02, -0.006); eyeGlow(G, e[0], e[1], 0.009 * U, 0.006 * U, [110, 190, 255], tilt + s * 0.3, 1); }
  // cold mist
  G.glow = true;
  const mr = mulberry(77 + (P.i || 0));
  for (let j = 0; j < 7; j++) { const x = cx + (mr() - 0.5) * 0.4 * U, y = hemY - mr() * 0.15 * U; const g = G.e.createRadialGradient(x, y, 0, x, y, 0.05 * U); g.addColorStop(0, 'rgba(80,140,255,0.25)'); g.addColorStop(1, 'rgba(80,140,255,0)'); G.e.fillStyle = g; G.e.beginPath(); G.e.arc(x, y, 0.05 * U, 0, TAU); G.e.fill(); }
  // fade the tatter ends
  c.save(); c.globalCompositeOperation = 'destination-out';
  const fg = c.createLinearGradient(0, hemY - 0.25 * U, 0, hemY + 0.08 * U); fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(1, 'rgba(0,0,0,1)');
  c.fillStyle = fg; c.fillRect(0, hemY - 0.25 * U, G.S, 0.4 * U); c.restore();
  void r;
}
DEFS.wraith = { size: 256, world: 1.1, h: 0.86, float: 0.1, alpha: 0.78, blood: [70, 120, 190], poolGlow: true, rim: [140, 190, 255], rimA: 0.6, death: 'drop', dir: 1, draw: drawWraith,
  pose: (a, i) => { const P = stdPose(a, i); P.ph = a === 'walk' ? i * PI / 2 : a === 'idle' ? i * 1.2 : P.ph; P.sway = a === 'walk' ? [0, 0.01, 0, -0.01][i] : 0; P.bob = a === 'walk' ? [0, 0.01, 0, 0.01][i] : 0; P.head = a === 'death' ? 0.3 : 0; return P; } };

// ================================================================ public API
export const MONSTER_TYPES = ['grunt', 'imp', 'hound', 'wraith', 'spider', 'knight', 'cultist', 'brute', 'eye', 'skeleton', 'mutant', 'gargoyle', 'reaper', 'trooper', 'boss_golem', 'boss_queen', 'boss_lich', 'boss_doom', 'boss_minion'];
export const MONSTER_ART = {};
export function makeMonsterFrames(id, quality = 1) {
  const def = DEFS[id];
  if (!def) throw new Error('unknown monster type: ' + id);
  textures();
  const q = Math.max(0.25, quality);
  const out = { idle: [], walk: [], attack: [], pain: [], death: [] };
  for (const anim of ['idle', 'walk', 'attack', 'pain']) for (let i = 0; i < FRAME_COUNTS[anim]; i++) out[anim].push(renderFrame(def, anim, i, q));
  for (let k = 0; k < 6; k++) out.death.push(deathFrame(def, k, q));
  return out;
}

// ---------------------------------------------------------------- 5 spider
const SP = {
  chit: mat('#2c2132', { spec: 0.65, tex: 'scales', texA: 0.35, tex2: 'scratch', tex2A: 0.25, warm: '#ffcf98', cool: '#0a0418' }),
  chitL: mat('#3b2a2c', { spec: 0.6, tex: 'scratch', texA: 0.35, warm: '#ffc890', cool: '#100418' }),
  fang: mat('#17100e', { spec: 0.8 }), sac: mat('#3c5a1a', { spec: 0.7, tex: 'veins', texA: 0.6 }), hair: mat('#1a1418', { tex: 'grain', texA: 0.5 }),
};
function arachLeg(c, root, knee, tip, s, r0, M, spike = true) {
  const ankle = lp(knee, tip, 0.74); ankle[0] += s * (tip[1] - knee[1]) * 0.05;
  limb(c, root, r0, knee, r0 * 0.72, M.chit, 0.35);
  ball(c, knee[0], knee[1], r0 * 0.78, r0 * 0.72, M.chitL, 0, 0.2);
  if (spike) horn(c, [knee[0], knee[1] - r0 * 0.4], -PI / 2 + s * 0.5, r0 * 1.6, r0 * 0.6, s * 0.3, M.fang, false);
  limb(c, knee, r0 * 0.68, ankle, r0 * 0.42, M.chitL, 0.3);
  limb(c, ankle, r0 * 0.4, tip, r0 * 0.12, M.chit, 0.2);
  for (let j = 0; j < 3; j++) { const p = lp(knee, ankle, 0.25 + j * 0.25); line(c, [p, [p[0] + s * r0 * 0.9, p[1] - r0 * 0.5]], 1, 'rgba(20,12,16,0.8)'); }
}
function drawSpider(G, P) {
  const { c, U, gy } = G, M = SP, at = P.atk, dead = ease(P.dead || 0);
  const cx = G.cx + (P.sway || 0) * U, rear = at === 0 ? 1 : at === 1 ? 0.75 : 0;
  const by = gy - (0.25 + 0.07 * rear - 0.17 * dead) * U - (P.bob || 0) * U - (P.pain ? 0.02 * U : 0);
  const ay = by - (0.11 + 0.03 * rear) * U;
  const walkA = P.anim === 'walk' && P.i === 1, walkB = P.anim === 'walk' && P.i === 3;
  const legPos = (i, s) => {
    const grpA = (i % 2 === 0) === (s < 0);
    const lift = (grpA && walkA) || (!grpA && walkB) ? 0.045 : 0;
    const root = [cx + s * (0.06 + i * 0.012) * U, by + (i - 1.5) * 0.014 * U];
    const kx = [0.17, 0.25, 0.3, 0.33][i], ky = [0.14, 0.2, 0.19, 0.14][i], tx = [0.15, 0.29, 0.38, 0.45][i];
    let knee = [cx + s * kx * U, by - (ky + lift * 0.6) * U], tip = [cx + s * tx * U, gy - (0.004 + lift) * U];
    if (i === 0 && rear) { knee = [cx + s * 0.2 * U, by - 0.3 * U * rear]; tip = [cx + s * 0.12 * U, by - 0.2 * U * rear]; }
    if (P.pain && i < 2) { knee = [knee[0] + s * 0.03 * U, knee[1] - 0.04 * U]; }
    if (dead) { knee = lp(knee, [cx + s * (0.1 + i * 0.03) * U, by - (0.13 + i * 0.02) * U], dead); tip = lp(tip, [cx + s * (0.04 + i * 0.02) * U, by - (0.06 + i * 0.03) * U], dead * 0.9); }
    return [root, knee, tip];
  };
  // abdomen
  for (let j = 0; j < 4; j++) { const x = cx + (j - 1.5) * 0.06 * U; horn(c, [x, ay - 0.12 * U + Math.abs(j - 1.5) * 0.02 * U], -PI / 2 + (j - 1.5) * 0.35, 0.07 * U, 0.025 * U, (j - 1.5) * 0.4, M.chitL); }
  ball(c, cx, ay, 0.215 * U, 0.15 * U, M.chit);
  c.save(); c.beginPath(); c.ellipse(cx, ay, 0.215 * U, 0.15 * U, 0, 0, TAU); c.clip();
  for (let j = 0; j < 4; j++) { const yy = ay - 0.09 * U + j * 0.05 * U; c.beginPath(); c.ellipse(cx, yy + 0.08 * U, 0.24 * U, 0.09 * U, 0, PI * 1.1, PI * 1.9); c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = 0.008 * U; c.stroke(); c.beginPath(); c.ellipse(cx, yy + 0.083 * U, 0.24 * U, 0.09 * U, 0, PI * 1.15, PI * 1.6); c.strokeStyle = 'rgba(255,210,160,0.22)'; c.lineWidth = 0.003 * U; c.stroke(); }
  c.restore();
  for (const s of [-1, 1]) for (let j = 0; j < 2; j++) { const p = [cx + s * (0.1 + j * 0.05) * U, ay + (0.02 - j * 0.03) * U]; ball(c, p[0], p[1], 0.022 * U, 0.016 * U, M.sac, 0, 0.3); if (dead < 0.7) glow(G, p[0], p[1], 0.012 * U, [120, 255, 60], 0.6, false, 2); }
  for (let i = 3; i >= 1; i--) for (const s of [-1, 1]) { const [r0, k, t] = legPos(i, s); arachLeg(c, r0, k, t, s, 0.029 * U, M); }
  // cephalothorax + head
  ball(c, cx, by, 0.12 * U, 0.088 * U, M.chit);
  blob(c, [[cx - 0.08 * U, by - 0.03 * U], [cx, by - 0.085 * U], [cx + 0.08 * U, by - 0.03 * U], [cx + 0.06 * U, by + 0.03 * U], [cx - 0.06 * U, by + 0.03 * U]], M.chitL, 'r', true, 0.3);
  line(c, [[cx, by - 0.08 * U], [cx, by + 0.02 * U]], 0.004 * U, 'rgba(0,0,0,0.5)');
  for (const s of [-1, 1]) { const [r0, k, t] = legPos(0, s); arachLeg(c, r0, k, t, s, 0.032 * U, M); }
  // pedipalps + chelicerae + fangs
  const open = at === 0 ? 0.5 : at === 1 ? 0.8 : P.pain ? 0.6 : 0.1;
  for (const s of [-1, 1]) {
    limb(c, [cx + s * 0.055 * U, by + 0.02 * U], 0.012 * U, [cx + s * 0.075 * U, by + 0.075 * U], 0.009 * U, M.chitL);
    const cb = [cx + s * (0.028 + open * 0.015) * U, by + 0.088 * U];
    limb(c, [cx + s * 0.03 * U, by + 0.025 * U], 0.024 * U, cb, 0.017 * U, M.chit, 0.4);
    const fp = horn(c, cb, PI / 2 + s * (0.6 + open * 0.6), 0.055 * U, 0.016 * U, -s * (1.6 + open * 0.4), M.fang, false);
    const tip = fp[fp.length - 1];
    if (dead < 0.5) { glow(G, tip[0], tip[1] + 0.006 * U, 0.006 * U, [140, 255, 60], 1, true); line(c, [tip, [tip[0], tip[1] + 0.02 * U]], 0.003 * U, 'rgba(150,255,80,0.7)'); }
  }
  // eye cluster
  const eyes = [[0.026, -0.03, 0.015], [-0.026, -0.03, 0.015], [0.055, -0.045, 0.009], [-0.055, -0.045, 0.009], [0.014, -0.058, 0.007], [-0.014, -0.058, 0.007], [0.07, -0.022, 0.006], [-0.07, -0.022, 0.006]];
  for (const [ex, ey, er] of eyes) {
    const x = cx + ex * U, y = by + ey * U; c.fillStyle = '#080305'; c.beginPath(); c.arc(x, y, er * U * 1.35, 0, TAU); c.fill();
    if (dead < 0.8) eyeGlow(G, x, y, er * U, er * U, [255, 40, 30], 0, 1 - dead); else { ball(c, x, y, er * U, er * U, mat('#300808', { spec: 0.8 }), 0, 0); }
  }
  if (at === 1) { const p = [cx, by + 0.15 * U]; orb(G, p[0], p[1], 0.04 * U, [140, 255, 50]); burst(G, p[0], p[1] - 0.01 * U, 0.07 * U, [120, 255, 40], 17, 7); droplets(c, { blood: [140, 255, 60] }, p[0], p[1], U, 5, 8, 0.1); }
  if (at === 0) glow(G, cx, by + 0.11 * U, 0.02 * U, [140, 255, 60], 0.8, true);
}
DEFS.spider = { size: 256, world: 1.2, h: 0.5, blood: [70, 130, 26], rim: [200, 170, 255], dir: 1, death: 'sink', pool: 0.55, draw: drawSpider,
  pose: (a, i) => { const P = stdPose(a, i, { bob: 0.006 }); P.sway *= 0.5; P.lean = 0; return P; } };

// ---------------------------------------------------------------- 6 knight
const KN = {
  plate: mat('#3c414b', { spec: 0.8, tex: 'scratch', texA: 0.45, cool: '#0a1228', warm: '#fff0d0' }), plateD: mat('#25272e', { spec: 0.65, tex: 'scratch', texA: 0.45 }),
  gold: mat('#a87c30', { spec: 0.85, tex: 'scratch', texA: 0.2 }), cape: mat('#5e1517', { tex: 'blotch', texA: 0.55, cool: '#10041a' }),
  mail: mat('#46474e', { tex: 'scales', texA: 0.75, spec: 0.45 }), leather: mat('#3a2618', { tex: 'scratch', texA: 0.4 }),
  blade: mat('#a3acb6', { spec: 0.95, tex: 'scratch', texA: 0.25, cool: '#202838' }), blood: mat('#4a0e0e', { spec: 0.5 }),
};
const B_KN = { hip: 0.45, hipW: 0.06, stance: 0.03, torso: 0.25, shW: 0.12, shDrop: 0.02, neck: 0.012, headR: 0.064, thigh: 0.23, shin: 0.225, uarm: 0.17, farm: 0.165, ankle: 0.04, kneeOut: 0.45 };
function greatsword(G, hand, ang, len, U, M, trail) {
  const c = G.c, d = [Math.cos(ang), Math.sin(ang)], n = [-d[1], d[0]];
  const at = (t, w) => [hand[0] + d[0] * t * U + n[0] * w * U, hand[1] + d[1] * t * U + n[1] * w * U];
  limb(c, at(-0.07, 0), 0.011 * U, at(0, 0), 0.011 * U, M.leather, 0);
  ball(c, ...at(-0.085, 0), 0.016 * U, 0.016 * U, M.gold, 0, 0);
  const bl = [at(0.03, -0.022), at(len * 0.82, -0.018), at(len, 0), at(len * 0.82, 0.018), at(0.03, 0.022)];
  polyPath(c, bl); c.fillStyle = linGrad(c, ...at(0.3, -0.024), ...at(0.3, 0.024), M.blade); c.fill(); applyTex(c, M.blade);
  line(c, [at(0.05, 0), at(len * 0.75, 0)], 0.006 * U, 'rgba(20,24,32,0.55)');
  line(c, [at(0.05, -0.017), at(len * 0.8, -0.014)], 0.003 * U, 'rgba(255,255,255,0.7)');
  if (trail) { // blood on the blade
    c.save(); polyPath(c, bl); c.clip(); c.fillStyle = 'rgba(70,8,8,0.6)'; c.beginPath(); c.ellipse(...at(len * 0.75, 0), 0.06 * U, 0.03 * U, ang, 0, TAU); c.fill(); c.restore();
  }
  limb(c, at(0.012, -0.075), 0.012 * U, at(0.012, 0.075), 0.012 * U, M.gold, 0.2);
  for (const s of [-1, 1]) ball(c, ...at(0.012, s * 0.08), 0.013 * U, 0.013 * U, M.gold, 0, 0);
  ball(c, ...at(0.012, 0), 0.016 * U, 0.016 * U, M.plateD, 0, 0);
}
function slashArc(G, cx, cy, r, a0, a1, col) {
  G.glow = true;
  for (const [k, al] of [[G.c, 0.55], [G.e, 0.45]]) {
    k.save(); k.beginPath(); k.arc(cx, cy, r, a0, a1); k.arc(cx + r * 0.08, cy - r * 0.1, r * 0.86, a1, a0, true); k.closePath();
    const g = k.createLinearGradient(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r);
    g.addColorStop(0, cs(col, 0)); g.addColorStop(0.7, cs(col, al * 0.6)); g.addColorStop(1, cs(mix(col, [255, 255, 255], 0.6), al));
    k.fillStyle = g; k.fill(); k.restore();
  }
}
function drawKnight(G, P) {
  const { c, U } = G, M = KN, J = rig(G, P, B_KN), T = J.T, V = J.Pv, h = J.Hd, r = G.rng, at = P.atk, ph = P.ph || 0;
  // cape
  const cape = [T(-0.12, -0.01), T(0.12, -0.01), T(0.19, 0.2), V(0.22, 0.25)];
  cape.push(...hemPts((x, y) => [G.cx + x * U, G.gy - y * U], 0.23, -0.23, 0.04, 12, -0.05, r, ph).map((p) => [p[0] + Math.sin(ph) * 2, p[1]]));
  cape.push(V(-0.22, 0.25), T(-0.19, 0.2));
  blob(c, cape, M.cape, 'd', true);
  folds(c, [T(-0.08, 0.05), T(0.08, 0.05), T(0, 0.04)], [[G.cx - 0.17 * U, G.gy - 0.08 * U], [G.cx + 0.16 * U, G.gy - 0.07 * U], [G.cx, G.gy - 0.06 * U]], 0.009 * U, 'rgba(10,0,8,0.5)', 'rgba(255,160,150,0.1)');
  // legs
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.048 * U, L.knee, 0.037 * U, M.plate);
    limb(c, L.knee, 0.037 * U, L.foot, 0.03 * U, M.plate);
    ball(c, L.knee[0], L.knee[1], 0.036 * U, 0.032 * U, M.plateD, 0, 0.3);
    horn(c, [L.knee[0] + L.s * 0.02 * U, L.knee[1]], L.s > 0 ? 0 : PI, 0.035 * U, 0.016 * U, 0, M.gold, false);
    boot(c, L.foot, L.s, 0.052 * U, 0.04 * U, M.plateD, 0.2);
  }
  // mail skirt + tassets
  const sk = [V(-0.1, -0.03), V(0.1, -0.03), V(0.13, 0.13), V(0.04, 0.15), V(-0.04, 0.15), V(-0.13, 0.13)];
  blob(c, sk, M.mail, 'v', false, 0.4);
  for (const s of [-1, 1]) for (let j = 2; j >= 0; j--) {
    const pts = [V(s * 0.03, -0.03 + j * 0.04), V(s * 0.125, -0.03 + j * 0.04), V(s * 0.13, 0.02 + j * 0.04), V(s * 0.03, 0.02 + j * 0.04)];
    blob(c, pts, M.plate, 'v', false, 0.4); line(c, [pts[3], pts[2]], 0.004 * U, M.gold.base);
  }
  // breastplate
  const bp = [T(-0.125, -0.01), T(0, -0.03), T(0.125, -0.01), T(0.12, 0.11), V(0.1, -0.035), V(0, -0.02), V(-0.1, -0.035), T(-0.12, 0.11)];
  blob(c, bp, M.plate, 'v', true, 0.3);
  line(c, [T(0, -0.02), T(0, 0.2)], 0.004 * U, 'rgba(255,248,230,0.55)'); line(c, [T(0.004, -0.02), T(0.004, 0.2)], 0.004 * U, 'rgba(0,0,0,0.45)');
  curveLine(c, [T(-0.11, 0.0), T(0, -0.02), T(0.11, 0.0)], 0.007 * U, M.gold.base); curveLine(c, [T(-0.11, -0.002), T(0, -0.022), T(0.11, -0.002)], 0.002 * U, M.gold.hi);
  for (const s of [-1, 1]) curveLine(c, [T(s * 0.03, 0.08), T(s * 0.1, 0.06)], 0.004 * U, 'rgba(0,0,0,0.4)');
  { const p = V(0, -0.045); limb(c, V(-0.1, -0.04), 0.014 * U, V(0.1, -0.04), 0.014 * U, M.leather, 0.3); ball(c, p[0], p[1], 0.02 * U, 0.016 * U, M.gold, 0, 0.3); }
  // head: great helm
  scaled(G, J.nk, 1.1, () => {
    ball(c, ...T(0, -0.02), 0.06 * U, 0.03 * U, M.plateD, J.ln, 0.4);
    const hp = [h(-0.055, 0.07), h(-0.06, -0.03), h(-0.04, -0.07), h(0, -0.08), h(0.04, -0.07), h(0.06, -0.03), h(0.055, 0.07), h(0, 0.078)];
    blob(c, hp, M.plate, 'v', true, 0.3);
    line(c, [h(0, -0.078), h(0, 0.075)], 0.008 * U, 'rgba(255,245,230,0.35)'); line(c, [h(0.005, -0.075), h(0.005, 0.072)], 0.005 * U, 'rgba(0,0,0,0.45)');
    for (let j = -2; j <= 2; j++) horn(c, h(j * 0.018, -0.074 + Math.abs(j) * 0.004), -PI / 2 + j * 0.25, (0.045 - Math.abs(j) * 0.008) * U, 0.013 * U, 0, M.plateD, false);
    const sl = [h(-0.047, -0.012), h(0.047, -0.012), h(0.044, 0.002), h(-0.044, 0.002)];
    polyPath(c, sl); c.fillStyle = '#050304'; c.fill();
    if ((P.dead || 0) < 0.85) glowShape(G, (k) => { polyPath(k, [h(-0.04, -0.009), h(0.04, -0.009), h(0.038, -0.001), h(-0.038, -0.001)]); }, [255, 190, 60], 0.006 * U, 1 - (P.dead || 0));
    polyPath(c, [h(-0.004, -0.001), h(0.004, -0.001), h(0.003, 0.03), h(-0.003, 0.03)]); c.fillStyle = '#060404'; c.fill();
    for (let j = 0; j < 6; j++) { const p = h(0.018 + (j % 2) * 0.012, 0.03 + Math.floor(j / 2) * 0.012); c.fillStyle = '#0a0606'; c.beginPath(); c.arc(p[0], p[1], 0.0035 * U, 0, TAU); c.fill(); }
    curveLine(c, [h(-0.056, 0.06), h(0, 0.07), h(0.056, 0.06)], 0.008 * U, M.gold.base);
    for (const s of [-1, 1]) rivet(c, ...h(s * 0.05, 0.045), 0.005 * U);
  });
  // arms + pauldrons
  let toL = null, swA = PI / 2 + 0.15, swHand;
  if (at === 0) { toL = [-0.05, -0.28]; swA = -PI / 2 + 0.55; }
  else if (at === 1) { toL = [0.07, 0.17]; swA = 0.32; }
  else if (at === 2) { toL = [-0.02, 0.21]; swA = PI / 2 - 0.45; }
  else if (P.pain) { toL = [-0.17, 0.08]; swA = PI / 2 + 0.6; }
  const aL = toL ? arm(J, -1, { to: toL, up: at === 0 }) : J.aL, aR = J.aR;
  if (at === 1) slashArc(G, J.ch[0] - 0.02 * U, J.ch[1] + 0.02 * U, 0.3 * U, -PI * 0.85, PI * 0.15, [255, 220, 150]);
  for (const A of [aL, aR]) {
    limb(c, A.sh, 0.036 * U, A.el, 0.031 * U, M.plate); ball(c, A.el[0], A.el[1], 0.031 * U, 0.028 * U, M.plateD, 0, 0.3);
    limb(c, A.el, 0.03 * U, A.ha, 0.027 * U, M.plate);
  }
  swHand = aL.ha;
  if (at !== 0) greatsword(G, swHand, swA, 0.52, U, M, (P.dead || 0) > 0);
  for (const A of [aL, aR]) {
    for (let j = 2; j >= 0; j--) { const p = [A.sh[0] + A.s * j * 0.016 * U, A.sh[1] + j * 0.022 * U]; ball(c, p[0], p[1], (0.07 - j * 0.012) * U, (0.05 - j * 0.008) * U, j ? M.plate : M.plateD, A.s * 0.35, 0.35); curveLine(c, [[p[0] - A.s * 0.05 * U, p[1] + 0.03 * U], [p[0] + A.s * 0.0 * U, p[1] + 0.045 * U], [p[0] + A.s * 0.06 * U, p[1] + 0.02 * U]], 0.004 * U, M.gold.base); }
    horn(c, [A.sh[0] + A.s * 0.01 * U, A.sh[1] - 0.035 * U], -PI / 2 + A.s * 0.35, 0.06 * U, 0.02 * U, A.s * 0.2, M.plateD, false);
    ball(c, A.ha[0], A.ha[1], 0.03 * U, 0.027 * U, M.plateD, 0, 0.3);
  }
  if (at === 0) greatsword(G, swHand, swA, 0.52, U, M, false);
  // shield on the right arm
  const sc = [aR.ha[0] + 0.01 * U, aR.ha[1] + 0.02 * U], S2 = (x, y) => [sc[0] + x * U, sc[1] + y * U];
  const sh = [S2(-0.1, -0.13), S2(0, -0.145), S2(0.1, -0.13), S2(0.1, 0.0), S2(0.07, 0.09), S2(0, 0.16), S2(-0.07, 0.09), S2(-0.1, 0.0)];
  smoothPath(c, [S2(-0.1, -0.13), S2(0.1, -0.13), S2(0.1, 0.02), S2(0, 0.16), S2(-0.1, 0.02)]);
  polyPath(c, sh); shadeFill(c, M.plateD, bbox(sh), 'v');
  c.save(); polyPath(c, sh); c.lineWidth = 0.014 * U; c.strokeStyle = M.gold.base; c.stroke(); c.lineWidth = 0.004 * U; c.strokeStyle = M.gold.hi; c.stroke(); c.restore();
  // sigil: crescent pierced by a blade, embossed
  c.save(); c.beginPath(); c.arc(sc[0], sc[1] - 0.01 * U, 0.05 * U, 0, TAU); c.arc(sc[0] + 0.015 * U, sc[1] - 0.025 * U, 0.042 * U, 0, TAU, true); c.fillStyle = '#7a1418'; c.fill(); c.restore();
  limb(c, S2(0, -0.11), 0.006 * U, S2(0, 0.1), 0.002 * U, M.blade, 0.4); limb(c, S2(-0.025, -0.08), 0.005 * U, S2(0.025, -0.08), 0.005 * U, M.gold, 0.2);
  for (const p of [S2(-0.08, -0.115), S2(0.08, -0.115), S2(-0.075, 0.02), S2(0.075, 0.02)]) rivet(c, p[0], p[1], 0.006 * U);
}
DEFS.knight = { size: 256, world: 1.2, h: 0.92, blood: [64, 8, 10], rim: [200, 210, 240], rimA: 0.55, dir: -1, thick: 0.12, draw: drawKnight,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.05, a1: 0.14, a2: 0.22 }); if (a === 'attack') { P.lean = [0.05, -0.08, -0.03][i]; P.crouch = [0, 0.12, 0.06][i]; P.head = [0.04, -0.05, 0][i]; } P.armR.a1 = 0.32; P.armR.a2 = 0.9; return P; } };

// ---------------------------------------------------------------- 7 cultist
const CU = {
  robe: mat('#33193e', { tex: 'blotch', texA: 0.5, cool: '#05020c', warm: '#e8c8ff' }), robeD: mat('#1b0e24', { tex: 'blotch', texA: 0.45 }),
  trim: mat('#8e6c2a', { spec: 0.6, tex: 'scratch', texA: 0.3 }), mask: mat('#e6dfd2', { spec: 0.55, tex: 'crack', texA: 0.22, cool: '#302040' }),
  skin: mat('#b5a596', { tex: 'flesh', texA: 0.5, cool: '#301040' }), wood: mat('#40291a', { tex: 'scratch', texA: 0.6, spec: 0.15, bulge: 0.1 }),
  rope: mat('#6b5a3a', { tex: 'scratch', texA: 0.5 }), bone: mat('#d6cbb0', { spec: 0.3 }),
};
const B_CU = { hip: 0.42, hipW: 0.04, stance: 0.02, torso: 0.22, shW: 0.078, shDrop: 0.015, neck: 0.02, headR: 0.055, thigh: 0.21, shin: 0.2, uarm: 0.15, farm: 0.14, ankle: 0.03 };
function sleeve(c, A, w0, w1, M, r, ph) {
  const pts = [A.sh, A.el, lp(A.el, A.ha, 0.78)];
  const out = strandPath(c, pts, w0, w1); shadeFill(c, M, bbox(out), 'r');
  const cf = lp(A.el, A.ha, 0.78), ang = Math.atan2(A.ha[1] - A.el[1], A.ha[0] - A.el[0]);
  for (let j = 0; j < 3; j++) { const o = (j - 1) * w1 * 0.3; const p = [cf[0] - Math.sin(ang) * o, cf[1] + Math.cos(ang) * o]; const tp = curve(p, PI / 2 + Math.sin(ph + j) * 0.2, w1 * (0.5 + 0.3 * r()), 0.3, 4); strandPath(c, tp, w1 * 0.4, 1); shadeFill(c, M, bbox(tp), 'd'); }
}
function drawCultist(G, P) {
  const { c, U, gy } = G, M = CU, J = rig(G, P, B_CU), T = J.T, V = J.Pv, h = J.Hd, r = G.rng, at = P.atk, ph = P.ph || 0;
  const lL = P.legL.lift || 0, lR = P.legR.lift || 0;
  const W = (x, y) => [G.cx + (P.sway || 0) * U * 0.5 + x * U, gy - y * U];
  // back of robe
  blob(c, [T(-0.09, 0), T(0.09, 0), W(0.17, 0.2), W(0.18, 0.02), W(-0.18, 0.02), W(-0.17, 0.2)], M.robeD, 'v', false);
  // feet
  for (const L of [J.L, J.R]) { ball(c, L.foot[0] + L.s * 0.006 * U, L.foot[1] + 0.012 * U, 0.03 * U, 0.016 * U, mat('#1a1012', { spec: 0.3 }), 0, 0); }
  // robe front with hem lifted by stepping legs
  const hem = []; for (let j = 0; j <= 10; j++) { const t = j / 10, x = lerp(0.175, -0.175, t), lift = (x < 0 ? lL : lR) * 0.8 * Math.sin(PI * clamp(Math.abs(x) / 0.175, 0, 1)); hem.push(W(x + Math.sin(ph + j) * 0.004, 0.012 + lift + (j % 2) * 0.008)); }
  const robe = [T(-0.085, -0.005), T(0.085, -0.005), V(0.11, -0.02), W(0.165, 0.15), ...hem, W(-0.165, 0.15), V(-0.11, -0.02)];
  blob(c, robe, M.robe, 'v', true);
  folds(c, [V(-0.07, 0), V(-0.03, 0.02), V(0.04, 0.02), V(0.08, 0)], [W(-0.15, 0.04 + lL * 0.6), W(-0.06, 0.03), W(0.06, 0.03), W(0.15, 0.04 + lR * 0.6)], 0.008 * U, 'rgba(6,0,12,0.5)', 'rgba(230,190,255,0.1)');
  // central trim with runes, hem trim
  const tTop = T(0, 0.02), tBot = W(0, 0.015 + (lL + lR) * 0.3);
  limb(c, tTop, 0.016 * U, tBot, 0.02 * U, M.trim, 0.3);
  for (let j = 0; j < 6; j++) { const p = lp(tTop, tBot, 0.12 + j * 0.15); glowShape(G, (k) => { k.beginPath(); k.moveTo(p[0] - 0.008 * U, p[1] - 0.008 * U); k.lineTo(p[0] + 0.008 * U, p[1]); k.lineTo(p[0] - 0.008 * U, p[1] + 0.008 * U); k.lineTo(p[0] - 0.002 * U, p[1]); k.closePath(); }, [190, 90, 255], 0.002 * U, 0.55); }
  curveLine(c, hem.map((p) => [p[0], p[1] - 0.008 * U]), 0.012 * U, M.trim.base); curveLine(c, hem.map((p) => [p[0], p[1] - 0.012 * U]), 0.003 * U, M.trim.hi);
  // rope belt and talisman
  curveLine(c, [V(-0.1, -0.03), V(0, -0.015), V(0.1, -0.03)], 0.014 * U, M.rope.base); curveLine(c, [V(-0.1, -0.034), V(0, -0.019), V(0.1, -0.034)], 0.004 * U, M.rope.hi);
  for (const s of [-1, 1]) limb(c, V(s * 0.02, -0.015), 0.006 * U, V(s * 0.035 + Math.sin(ph) * 0.01, 0.12), 0.004 * U, M.rope, 0.2);
  { const p = V(0.06, 0.07); line(c, [V(0.06, -0.025), p], 0.002 * U, '#2a2018'); ball(c, p[0], p[1] + 0.012 * U, 0.016 * U, 0.018 * U, M.bone, 0, 0.3); c.fillStyle = '#2a0a30'; c.beginPath(); c.arc(p[0], p[1] + 0.012 * U, 0.006 * U, 0, TAU); c.fill(); }
  // staff behind arm
  let staffHand = [-0.125, 0.12], tilt = 0.06, rHand = null;
  if (at === 0) { staffHand = [-0.12, -0.05]; tilt = 0.25; rHand = [0.1, 0.02]; }
  else if (at === 1) { staffHand = [-0.13, 0.08]; tilt = 0.12; rHand = [0.03, 0.06]; }
  else if (at === 2) { rHand = [0.1, 0.1]; }
  else if (P.pain) { staffHand = [-0.15, 0.06]; tilt = -0.15; }
  const aL = arm(J, -1, { to: staffHand }), aR = rHand ? arm(J, 1, { to: rHand }) : J.aR;
  const sd = [Math.sin(tilt), -Math.cos(tilt)], hp0 = aL.ha;
  const top = [hp0[0] + sd[0] * 0.36 * U, hp0[1] + sd[1] * 0.36 * U];
  const bot = [hp0[0] - sd[0] * (gy - hp0[1]) * 0.98, Math.min(gy - 0.004 * U, hp0[1] - sd[1] * (gy - hp0[1]) * 0.98)];
  limb(c, bot, 0.009 * U, top, 0.012 * U, M.wood, 0.4);
  for (let j = 0; j < 4; j++) { const p = lp(bot, top, 0.2 + j * 0.2); ball(c, p[0], p[1], 0.013 * U, 0.009 * U, M.wood, tilt, 0.2); }
  const orbR = (at === 0 ? 0.04 : at === 1 ? 0.033 : 0.03) * U, oc = [top[0] + sd[0] * 0.035 * U, top[1] + sd[1] * 0.035 * U];
  for (let j = 0; j < 4; j++) { const a = -PI / 2 + tilt + (j - 1.5) * 0.7; horn(c, top, a, 0.07 * U, 0.01 * U, (j < 2 ? 1 : -1) * 1.4, M.wood, false); }
  orb(G, oc[0], oc[1], orbR, [180, 70, 255]);
  for (let j = 0; j < 4; j++) { const a = -PI / 2 + tilt + (j - 1.5) * 0.9; const p0 = [top[0] + Math.cos(a) * 0.02 * U, top[1] + Math.sin(a) * 0.02 * U]; horn(c, p0, a, 0.05 * U, 0.008 * U, (j < 2 ? 1.8 : -1.8), M.wood, false); }
  // capelet
  const cp = [T(-0.11, 0.005), T(0, -0.025), T(0.11, 0.005), ...hemPts(T, 0.125, -0.125, 0.11, 8, 0.025, r, ph)];
  blob(c, cp, M.robeD, 'r', true, 0.4);
  // arms (bell sleeves)
  for (const A of [aL, aR]) { sleeve(c, A, 0.045 * U, 0.07 * U, M.robe, r, ph); ball(c, A.ha[0], A.ha[1], 0.017 * U, 0.016 * U, M.skin, 0, 0.4); }
  for (let j = 0; j < 3; j++) { const p = [aL.ha[0] + 0.012 * U, aL.ha[1] + (j - 1) * 0.01 * U]; ball(c, p[0], p[1], 0.006 * U, 0.005 * U, M.skin, 0, 0.2); }
  if (at === 0) orb(G, aR.ha[0], aR.ha[1] - 0.03 * U, 0.022 * U, [150, 50, 220], true);
  if (at === 1) { orb(G, aR.ha[0], aR.ha[1], 0.065 * U, [170, 60, 255], true); for (let j = 0; j < 5; j++) { const a = j * 1.25 + 0.4; const tp = curve([aR.ha[0] + Math.cos(a) * 0.06 * U, aR.ha[1] + Math.sin(a) * 0.06 * U], a, 0.06 * U, 1.5, 6); glowShape(G, (k) => strandPath(k, tp, 0.012 * U, 0.001 * U), [160, 60, 255], 0.004 * U, 0.8); } }
  if (at === 2) for (let j = 0; j < 5; j++) glow(G, aR.ha[0] + (j - 2) * 0.012 * U, aR.ha[1] - j * 0.015 * U, 0.004 * U, [180, 80, 255], 0.8);
  // hood + mask
  scaled(G, J.nk, 1.15, () => {
    const hood = [h(-0.075, 0.06), h(-0.08, -0.03), h(-0.05, -0.075), h(0.0, -0.1), h(0.05, -0.075), h(0.08, -0.03), h(0.075, 0.06), h(0.04, 0.08), h(-0.04, 0.08)];
    blob(c, hood, M.robe, 'r', true, 0.4);
    smoothPath(c, [h(-0.05, 0.06), h(-0.055, -0.02), h(0, -0.065), h(0.055, -0.02), h(0.05, 0.06), h(0, 0.075)]); c.fillStyle = '#07030a'; c.fill();
    const mp = [h(-0.034, -0.03), h(0, -0.05), h(0.034, -0.03), h(0.035, 0.02), h(0.015, 0.055), h(0, 0.06), h(-0.015, 0.055), h(-0.035, 0.02)];
    blob(c, mp, M.mask, 'r', true);
    line(c, [h(0.01, -0.048), h(0.016, -0.02), h(0.008, 0.0), h(0.018, 0.03)], 0.0025 * U, 'rgba(30,10,20,0.75)');
    for (const s of [-1, 1]) { const e = h(s * 0.015, -0.006); polyPath(c, [[e[0] - 0.011 * U, e[1]], [e[0], e[1] - 0.004 * U], [e[0] + 0.011 * U, e[1]], [e[0], e[1] + 0.004 * U]]); c.fillStyle = '#060208'; c.fill(); eyeGlow(G, e[0], e[1], 0.008 * U, 0.0025 * U, [200, 90, 255], J.ht); }
    for (let j = -1; j <= 1; j++) line(c, [h(j * 0.008, -0.04), h(j * 0.006, -0.025)], 0.003 * U, 'rgba(130,16,24,0.85)');
    aoEllipse(c, ...h(0, -0.045), 0.045 * U, 0.02 * U, 0.6);
  });
}
DEFS.cultist = { size: 256, world: 1.0, h: 0.82, blood: [96, 10, 30], rim: [210, 170, 255], rimA: 0.5, dir: 1, thick: 0.1, draw: drawCultist,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.04, a1: 0.18, a2: 0.75 }); if (a === 'attack') P.lean = [0.04, -0.05, 0][i]; return P; } };

// ---------------------------------------------------------------- 8 brute
const BR = {
  skin: mat('#7a736c', { tex: 'flesh', texA: 0.7, tex2: 'veins', tex2A: 0.6, bulge: 0.32, cool: '#1c2030', warm: '#ffe0c8' }), skinD: mat('#58504a', { tex: 'flesh', texA: 0.6, bulge: 0.3, cool: '#1c2030' }),
  steel: mat('#5b6067', { spec: 0.8, tex: 'scratch', texA: 0.45 }), rust: mat('#5e4c40', { spec: 0.35, tex: 'rust', texA: 0.8, tex2: 'scratch', tex2A: 0.4 }),
  leather: mat('#3b291d', { tex: 'blotch', texA: 0.5, bulge: 0.2 }), edge: mat('#c9cdd3', { spec: 0.95 }),
};
const B_BR = { hip: 0.44, hipW: 0.085, stance: 0.025, torso: 0.33, shW: 0.19, shDrop: 0.045, neck: 0.0, headR: 0.06, thigh: 0.23, shin: 0.22, uarm: 0.2, farm: 0.2, ankle: 0.045, kneeOut: 0.6 };
function stitches(c, pts, U) {
  line(c, pts, 0.004 * U, 'rgba(50,10,14,0.8)');
  for (let i = 0; i < pts.length - 1; i++) for (let t = 0.2; t < 1; t += 0.3) { const p = lp(pts[i], pts[i + 1], t), a = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]) + PI / 2; line(c, [[p[0] - Math.cos(a) * 0.008 * U, p[1] - Math.sin(a) * 0.008 * U], [p[0] + Math.cos(a) * 0.008 * U, p[1] + Math.sin(a) * 0.008 * U]], 0.003 * U, 'rgba(30,20,14,0.9)'); }
}
function cleaver(c, base, ang, L, W, M, U) {
  const F = (x, y) => [base[0] + (x * Math.cos(ang) - y * Math.sin(ang)) * U, base[1] + (x * Math.sin(ang) + y * Math.cos(ang)) * U];
  const pts = [F(-0.02, -W * 0.3), F(L * 0.9, -W * 0.42), F(L, -W * 0.2), F(L * 0.98, W * 0.55), F(L * 0.5, W * 0.62), F(L * 0.08, W * 0.5), F(-0.02, W * 0.3)];
  polyPath(c, pts); shadeFill(c, M.rust, bbox(pts), 'r');
  line(c, [F(L * 0.98, W * 0.53), F(L * 0.5, W * 0.6), F(L * 0.1, W * 0.48)], 0.008 * U, M.edge.hi); line(c, [F(L * 0.98, W * 0.5), F(L * 0.5, W * 0.56), F(L * 0.1, W * 0.44)], 0.004 * U, 'rgba(0,0,0,0.3)');
  for (let j = 0; j < 3; j++) { const p = F(L * (0.55 + j * 0.13), -W * 0.12); c.fillStyle = '#0a0606'; c.beginPath(); c.arc(p[0], p[1], 0.011 * U, 0, TAU); c.fill(); }
  c.save(); polyPath(c, pts); c.clip(); c.fillStyle = 'rgba(80,10,10,0.55)'; c.beginPath(); c.ellipse(...F(L * 0.7, W * 0.45), 0.08 * U, 0.03 * U, ang, 0, TAU); c.fill(); c.restore();
  for (const y of [-0.2, 0.2]) rivet(c, ...F(0.03, W * y), 0.009 * U);
}
function drawBrute(G, P) {
  const { c, U } = G, M = BR, J = rig(G, P, B_BR), T = J.T, V = J.Pv, h = J.Hd, at = P.atk;
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.07 * U, L.knee, 0.055 * U, M.leather);
    limb(c, L.knee, 0.054 * U, L.foot, 0.042 * U, M.skin);
    ball(c, L.knee[0], L.knee[1] + 0.01 * U, 0.042 * U, 0.038 * U, M.steel, 0, 0.3);
    for (const y of [-0.01, 0.025]) rivet(c, L.knee[0] + L.s * 0.02 * U, L.knee[1] + y * U, 0.006 * U);
    boot(c, L.foot, L.s, 0.062 * U, 0.045 * U, M.skinD, 0.2);
    for (let j = 0; j < 3; j++) ball(c, L.foot[0] + L.s * 0.03 * U + (j - 1) * 0.022 * U, L.foot[1] + 0.035 * U, 0.01 * U, 0.008 * U, mat('#3a2a22'), 0, 0);
  }
  // loin apron with chains
  blob(c, [V(-0.13, -0.06), V(0.13, -0.06), V(0.1, 0.12), V(0.03, 0.17), V(-0.04, 0.15), V(-0.11, 0.11)], M.leather, 'd', false, 0.4);
  for (const s of [-1, 1]) curveLine(c, [V(s * 0.12, -0.04), V(s * 0.05, 0.06), V(-s * 0.02, 0.0)], 0.008 * U, 'rgba(150,150,160,0.8)');
  // torso
  const tor = [T(-0.2, -0.03), T(-0.06, -0.06), T(0.06, -0.06), T(0.2, -0.03), T(0.2, 0.1), V(0.15, -0.12), V(0.13, -0.05), V(-0.13, -0.05), V(-0.15, -0.12), T(-0.2, 0.1)];
  blob(c, tor, M.skin, 'v', true);
  ball(c, ...V(0, -0.1), 0.15 * U, 0.12 * U, M.skin, 0, 0.3);
  for (const s of [-1, 1]) ball(c, ...T(s * 0.075, 0.07), 0.095 * U, 0.065 * U, M.skin, s * 0.15, 0.3);
  c.fillStyle = 'rgba(30,8,8,0.7)'; c.beginPath(); c.ellipse(...V(0, -0.08), 0.008 * U, 0.012 * U, 0, 0, TAU); c.fill();
  stitches(c, [T(-0.12, 0.13), T(-0.04, 0.18), V(0.05, -0.15), V(0.1, -0.08)], U); stitches(c, [T(0.03, 0.02), T(0.1, 0.06), T(0.15, 0.02)], U);
  // traps + head sunk between
  for (const s of [-1, 1]) blob(c, [T(s * 0.03, -0.09), T(s * 0.09, -0.07), T(s * 0.18, -0.02), T(s * 0.07, 0.0)], M.skin, 'r', true, 0.3);
  scaled(G, J.nk, 1.25, () => {
    ball(c, ...h(0, -0.005), 0.052 * U, 0.06 * U, M.skin, J.ht, 0.4);
    polyPath(c, [h(-0.03, -0.06), h(0.02, -0.065), h(0.035, -0.035), h(-0.02, -0.03)]); shadeFill(c, M.steel, bbox([h(-0.03, -0.065), h(0.035, -0.03)]));
    for (const p of [h(-0.022, -0.055), h(0.02, -0.058), h(0.026, -0.04), h(-0.014, -0.036)]) rivet(c, p[0], p[1], 0.004 * U);
    line(c, [h(-0.045, -0.012), h(0, -0.004), h(0.045, -0.012)], 0.012 * U, 'rgba(60,24,20,0.85)');
    for (const s of [-1, 1]) { const e = h(s * 0.02, 0.002); c.fillStyle = '#100404'; c.beginPath(); c.ellipse(e[0], e[1], 0.01 * U, 0.006 * U, 0, 0, TAU); c.fill(); if ((P.dead || 0) < 0.7) eyeGlow(G, e[0], e[1], 0.0055 * U, 0.0045 * U, [255, 200, 50]); }
    const jw = [h(-0.055, 0.012), h(0.055, 0.012), h(0.06, 0.045), h(0.03, 0.08), h(-0.03, 0.08), h(-0.06, 0.045)];
    const open = at === 1 ? 0.012 : P.pain ? 0.01 : 0;
    const jw2 = jw.map((p, i) => (i > 1 ? [p[0], p[1] + open * U] : p));
    c.fillStyle = '#1a0606'; polyPath(c, [h(-0.04, 0.012), h(0.04, 0.012), h(0.04, 0.03 + open), h(-0.04, 0.03 + open)]); c.fill();
    polyPath(c, jw2.map((p, i) => (i < 2 ? [p[0], p[1] + 0.012 * U + open * U] : p))); shadeFill(c, M.steel, bbox(jw2), 'r');
    const t0 = h(-0.042, 0.026 + open), t1 = h(0.042, 0.026 + open); teeth(c, t0[0], t1[0], t0[1], 0.016 * U, 6, true, '#e0e4e8');
    const u0 = h(-0.04, 0.012), u1 = h(0.04, 0.012); teeth(c, u0[0], u1[0], u0[1], 0.012 * U, 7, false, '#c8b890');
    for (const p of [h(-0.048, 0.035), h(0.048, 0.035), h(-0.025, 0.065), h(0.025, 0.065)]) rivet(c, p[0], p[1], 0.005 * U);
  });
  // arms
  let toL = null, bladeA = 0.1;
  if (at === 0) { toL = [-0.15, -0.3]; bladeA = -0.4; }
  else if (at === 1) { toL = [-0.02, 0.34]; bladeA = -0.2; }
  else if (at === 2) { toL = [-0.16, 0.3]; bladeA = 0.2; }
  const aL = toL ? arm(J, -1, { to: toL, up: at === 0 }) : J.aL, aR = J.aR;
  for (const A of [aL, aR]) {
    ball(c, ...T(A.s * 0.2, 0.03), 0.08 * U, 0.075 * U, M.skin, 0, 0.3);
    limb(c, A.sh, 0.066 * U, A.el, 0.055 * U, M.skin);
    limb(c, A.el, 0.056 * U, A.ha, 0.05 * U, M.skin);
  }
  { // cleaver arm
    const A = aL, ang = Math.atan2(A.ha[1] - A.el[1], A.ha[0] - A.el[0]);
    limb(c, lp(A.el, A.ha, 0.55), 0.06 * U, A.ha, 0.058 * U, M.steel);
    for (let j = 0; j < 3; j++) rivet(c, ...lp(lp(A.el, A.ha, 0.6), A.ha, j * 0.4), 0.007 * U);
    cleaver(c, A.ha, ang + bladeA, 0.36, 0.17, M, U);
    if (at === 1) slashArc(G, J.ch[0] - 0.1 * U, J.ch[1] - 0.05 * U, 0.4 * U, -PI * 0.55, PI * 0.45, [255, 230, 200]);
  }
  { const A = aR; ball(c, A.ha[0], A.ha[1] + 0.02 * U, 0.06 * U, 0.055 * U, M.skin, 0, 0.3); limb(c, [A.ha[0] - 0.045 * U, A.ha[1] + 0.045 * U], 0.014 * U, [A.ha[0] + 0.045 * U, A.ha[1] + 0.045 * U], 0.014 * U, M.steel, 0.3);
    for (let j = 0; j < 4; j++) horn(c, [A.ha[0] + (j - 1.5) * 0.028 * U, A.ha[1] + 0.055 * U], PI / 2, 0.03 * U, 0.012 * U, 0, M.steel, false); }
}
DEFS.brute = { size: 256, world: 1.3, h: 1.0, blood: [110, 14, 12], rim: [230, 200, 190], dir: 1, thick: 0.15, draw: drawBrute,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.04, a1: 0.28, a2: 0.2, bob: 0.01 }); if (a === 'attack') { P.lean = [0.08, -0.06, -0.02][i]; P.crouch = [0, 0.15, 0.1][i]; } return P; } };

// ---------------------------------------------------------------- 9 eye
const EY = {
  sclera: mat('#dacfb9', { spec: 0.85, tex: 'veins', texA: 0.9, tex2: 'blotch', tex2A: 0.25, cool: '#402030' }), shell: mat('#4a4f57', { spec: 0.8, tex: 'scratch', texA: 0.4, tex2: 'rust', tex2A: 0.35 }),
  brass: mat('#8c6c34', { spec: 0.85, tex: 'scratch', texA: 0.3 }), cable: mat('#26272d', { spec: 0.6 }), flesh: mat('#6c1c26', { spec: 0.6, tex: 'flesh', texA: 0.5, bulge: 0.2 }),
};
function drawEye(G, P) {
  const { c, U, gy } = G, M = EY, at = P.atk, ph = P.ph || 0, dead = P.dead || 0;
  const cx = G.cx + (P.sway || 0) * U + (P.pain ? -0.02 * U : 0), cy = gy - (0.52 + Math.sin(ph) * 0.015 + (P.bob || 0)) * U, R = 0.19 * U;
  // tentacles and cables
  for (let j = 0; j < 7; j++) {
    const x = (j - 3) * 0.045, base = [cx + x * U, cy + 0.12 * U], cab = j % 2 === 0;
    const pts = curve(base, PI / 2 + x * 1.2, (0.22 + (j % 3) * 0.05) * U, Math.sin(ph + j * 1.7) * 1.4, 12, 0.05, ph * 1.3 + j);
    const out = strandPath(c, pts, (cab ? 0.022 : 0.03) * U, (cab ? 0.012 : 0.004) * U); shadeFill(c, cab ? M.cable : M.flesh, bbox(out), 'r');
    if (cab) { for (let k = 2; k < pts.length - 1; k += 2) ball(c, pts[k][0], pts[k][1], 0.013 * U, 0.008 * U, M.brass, Math.atan2(pts[k + 1][1] - pts[k][1], pts[k + 1][0] - pts[k][0]) + PI / 2, 0.2); const tp = pts[pts.length - 1]; ball(c, tp[0], tp[1], 0.014 * U, 0.014 * U, M.shell, 0, 0); glow(G, tp[0], tp[1] + 0.004 * U, 0.004 * U, [120, 220, 255], 0.8 * (1 - dead)); }
  }
  // rear shell ring
  for (let j = 0; j < 10; j++) { const a = (j / 10) * TAU + 0.3; ball(c, cx + Math.cos(a) * R * 0.98, cy + Math.sin(a) * R * 0.95, 0.06 * U, 0.04 * U, M.shell, a, 0.2); }
  ball(c, cx, cy, R, R * 0.97, M.sclera, 0, 0);
  // iris + mechanical aperture
  const ic = [cx + (P.pain ? 0.02 * U : 0), cy + 0.015 * U], ir = 0.085 * U;
  c.fillStyle = '#1a0c0c'; c.beginPath(); c.arc(ic[0], ic[1], ir * 1.12, 0, TAU); c.fill();
  const ig = c.createRadialGradient(ic[0], ic[1], 0, ic[0], ic[1], ir); ig.addColorStop(0, '#9ff8ff'); ig.addColorStop(0.45, '#1aa0b8'); ig.addColorStop(0.85, '#0a3848'); ig.addColorStop(1, '#041018');
  c.fillStyle = ig; c.beginPath(); c.arc(ic[0], ic[1], ir, 0, TAU); c.fill();
  for (let j = 0; j < 28; j++) { const a = (j / 28) * TAU; line(c, [[ic[0] + Math.cos(a) * ir * 0.45, ic[1] + Math.sin(a) * ir * 0.45], [ic[0] + Math.cos(a) * ir * 0.95, ic[1] + Math.sin(a) * ir * 0.95]], 0.002 * U, j % 2 ? 'rgba(0,20,30,0.5)' : 'rgba(180,255,255,0.3)'); }
  const pr = ir * (at === 0 ? 0.25 : at === 1 ? 0.15 : P.pain ? 0.2 : dead ? 0.7 : 0.45);
  const blades = []; for (let j = 0; j < 6; j++) { const a = (j / 6) * TAU + ph * 0.2; blades.push([ic[0] + Math.cos(a) * pr, ic[1] + Math.sin(a) * pr]); }
  polyPath(c, blades); c.fillStyle = '#020406'; c.fill();
  for (let j = 0; j < 6; j++) line(c, [blades[j], [ic[0] + Math.cos((j / 6) * TAU + 0.9) * ir * 0.7, ic[1] + Math.sin((j / 6) * TAU + 0.9) * ir * 0.7]], 0.002 * U, 'rgba(0,0,0,0.6)');
  if (dead < 0.6) {
    const inten = at === 0 ? 1 : at === 1 ? 1 : at === 2 ? 0.4 : 0.65;
    G.glow = true; const e = G.e, g = e.createRadialGradient(ic[0], ic[1], pr, ic[0], ic[1], ir * 1.3);
    g.addColorStop(0, `rgba(160,255,255,${inten})`); g.addColorStop(0.5, `rgba(40,200,240,${0.6 * inten})`); g.addColorStop(1, 'rgba(20,120,200,0)');
    e.fillStyle = g; e.beginPath(); e.arc(ic[0], ic[1], ir * 1.3, 0, TAU); e.fill(); e.fillStyle = '#000'; polyPath(e, blades); e.fill();
  }
  // lens sheen
  c.save(); c.beginPath(); c.arc(ic[0], ic[1], ir * 1.12, 0, TAU); c.clip(); spec(c, ic[0] - ir * 0.4, ic[1] - ir * 0.45, ir * 0.5, 0.75); c.restore();
  c.strokeStyle = M.brass.base; c.lineWidth = 0.008 * U; c.beginPath(); c.arc(ic[0], ic[1], ir * 1.16, 0, TAU); c.stroke();
  c.strokeStyle = M.brass.hi; c.lineWidth = 0.002 * U; c.beginPath(); c.arc(ic[0], ic[1], ir * 1.13, PI * 1.05, PI * 1.6); c.stroke();
  for (let j = 0; j < 8; j++) { const a = (j / 8) * TAU; rivet(c, ic[0] + Math.cos(a) * ir * 1.16, ic[1] + Math.sin(a) * ir * 1.16, 0.004 * U); }
  // metal eyelid cap (top) and lower jaw plate
  const lid = at === 0 || at === 1 ? -0.1 : dead ? 0.03 : P.pain ? 0.0 : -0.07;
  c.save(); c.beginPath(); c.arc(cx, cy, R * 1.04, 0, TAU); c.clip();
  const lidPts = []; for (let j = 0; j <= 16; j++) { const a = PI + (j / 16) * PI; lidPts.push([cx + Math.cos(a) * R * 1.05, cy + Math.sin(a) * R * 1.05]); }
  lidPts.push([cx + R * 1.05, cy + (lid + 0.02) * U], [cx, cy + (lid + 0.045) * U], [cx - R * 1.05, cy + (lid + 0.02) * U]);
  smoothPath(c, lidPts); shadeFill(c, M.shell, bbox(lidPts), 'r');
  curveLine(c, [[cx - R, cy + (lid + 0.02) * U], [cx, cy + (lid + 0.045) * U], [cx + R, cy + (lid + 0.02) * U]], 0.01 * U, M.brass.base);
  for (let j = -3; j <= 3; j++) rivet(c, cx + j * 0.045 * U, cy + (lid + 0.02 + 0.025 * (1 - Math.abs(j) / 3.5)) * U - 0.012 * U, 0.005 * U);
  line(c, [[cx - 0.02 * U, cy - R], [cx - 0.01 * U, cy + (lid + 0.03) * U]], 0.004 * U, 'rgba(0,0,0,0.5)');
  const low = [[cx - R * 1.05, cy + 0.12 * U], [cx, cy + 0.1 * U], [cx + R * 1.05, cy + 0.12 * U], [cx + R, cy + R * 1.05], [cx - R, cy + R * 1.05]];
  polyPath(c, low); shadeFill(c, M.shell, bbox(low), 'v');
  curveLine(c, [[cx - R, cy + 0.12 * U], [cx, cy + 0.1 * U], [cx + R, cy + 0.12 * U]], 0.008 * U, M.brass.base);
  c.restore();
  aoEllipse(c, cx, cy + (lid + 0.05) * U, R * 0.9, 0.03 * U, 0.5);
  // side antennae / manipulators
  for (const s of [-1, 1]) { const b = [cx + s * R * 0.95, cy - 0.02 * U]; const pts = curve(b, s > 0 ? -0.3 : PI + 0.3, 0.1 * U, s * 0.8 * (at === 0 ? -1 : 1), 6); limb(c, pts[0], 0.014 * U, pts[3], 0.01 * U, M.shell, 0.2); limb(c, pts[3], 0.01 * U, pts[6], 0.006 * U, M.brass, 0.2); glow(G, pts[6][0], pts[6][1], 0.006 * U, [120, 230, 255], dead ? 0 : 0.9); }
  if (P.pain || dead) { c.save(); c.globalCompositeOperation = 'source-atop'; for (let j = 0; j < 6; j++) { const a = j * 1.1; curveLine(c, [ic, [ic[0] + Math.cos(a) * ir * 0.8, ic[1] + Math.sin(a) * ir * 0.8], [ic[0] + Math.cos(a + 0.3) * ir * 1.6, ic[1] + Math.sin(a + 0.3) * ir * 1.6]], 0.004 * U, 'rgba(140,10,20,0.75)'); } c.restore(); }
  if (at === 1) { for (let j = 0; j < 6; j++) { const a = (j / 6) * TAU + 0.4; bolt(G, ic, [ic[0] + Math.cos(a) * 0.3 * U, ic[1] + Math.sin(a) * 0.26 * U], 60 + j, [140, 230, 255], 0.006 * U); } burst(G, ic[0], ic[1], 0.12 * U, [150, 240, 255], 23, 10); }
  if (at === 0) { for (let j = 0; j < 4; j++) { const a = (j / 4) * TAU + 0.8; bolt(G, [ic[0] + Math.cos(a) * ir * 1.3, ic[1] + Math.sin(a) * ir * 1.3], [ic[0] + Math.cos(a) * ir * 0.5, ic[1] + Math.sin(a) * ir * 0.5], 70 + j, [140, 230, 255], 0.003 * U); } }
}
DEFS.eye = { size: 256, world: 1.0, h: 0.5, float: 0.22, blood: [120, 20, 30], rim: [180, 220, 255], dir: 1, death: 'drop', draw: drawEye,
  pose: (a, i) => { const P = stdPose(a, i); P.ph = a === 'walk' ? i * PI / 2 : a === 'idle' ? i * 1.5 : P.ph; P.sway = a === 'walk' ? [0, 0.012, 0, -0.012][i] : 0; P.bob = 0; return P; } };

// ---------------------------------------------------------------- 10 skeleton
const SK = {
  bone: mat('#d6caa8', { spec: 0.35, tex: 'blotch', texA: 0.45, tex2: 'crack', tex2A: 0.35, cool: '#302418' }), boneD: mat('#a8987a', { tex: 'blotch', texA: 0.5 }),
  rust: mat('#5a3e2a', { spec: 0.4, tex: 'rust', texA: 0.85, tex2: 'scratch', tex2A: 0.35 }), mail: mat('#4c443c', { tex: 'scales', texA: 0.8, tex2: 'rust', tex2A: 0.5, spec: 0.3 }),
  wood: mat('#4a3020', { tex: 'scratch', texA: 0.5 }), steel: mat('#7a7f86', { spec: 0.85, tex: 'rust', texA: 0.55 }), leather: mat('#3a2418', { tex: 'scratch', texA: 0.4 }),
};
const B_SK = { hip: 0.43, hipW: 0.042, stance: 0.025, torso: 0.22, shW: 0.082, shDrop: 0.012, neck: 0.035, headR: 0.05, thigh: 0.215, shin: 0.205, uarm: 0.15, farm: 0.145, ankle: 0.025, kneeOut: 0.5 };
function boneLimb(c, a, b, r, M) {
  limb(c, a, r, b, r * 0.85, M.bone, 0.3);
  ball(c, a[0], a[1], r * 1.5, r * 1.3, M.bone, 0, 0.25); ball(c, b[0], b[1], r * 1.4, r * 1.2, M.bone, 0, 0.25);
}
function battleAxe(c, hand, ang, len, U, M) {
  const d = [Math.cos(ang), Math.sin(ang)], n = [-d[1], d[0]];
  const at = (t, w) => [hand[0] + d[0] * t * U + n[0] * w * U, hand[1] + d[1] * t * U + n[1] * w * U];
  limb(c, at(-0.08, 0), 0.011 * U, at(len, 0), 0.012 * U, M.wood, 0.3);
  for (let j = 0; j < 3; j++) limb(c, at(-0.02 + j * 0.03, 0), 0.013 * U, at(-0.005 + j * 0.03, 0), 0.013 * U, M.leather, 0);
  const hd = [at(len - 0.1, 0.012), at(len - 0.14, 0.09), at(len - 0.05, 0.14), at(len + 0.04, 0.12), at(len + 0.02, 0.06), at(len - 0.02, 0.012)];
  smoothPath(c, hd); shadeFill(c, M.steel, bbox(hd), 'r');
  curveLine(c, [at(len - 0.13, 0.095), at(len - 0.05, 0.138), at(len + 0.035, 0.118)], 0.006 * U, 'rgba(255,250,235,0.7)');
  const sp = [at(len - 0.06, -0.012), at(len - 0.03, -0.075), at(len - 0.01, -0.012)]; polyPath(c, sp); shadeFill(c, M.steel, bbox(sp), 'r');
  ball(c, ...at(len - 0.04, 0), 0.016 * U, 0.016 * U, M.rust, 0, 0.2);
}
function drawSkeleton(G, P) {
  const { c, U } = G, M = SK, J = rig(G, P, B_SK), T = J.T, V = J.Pv, h = J.Hd, r = G.rng, at = P.atk, dead = P.dead || 0;
  for (const L of [J.L, J.R]) {
    boneLimb(c, L.hip, L.knee, 0.013 * U, M); limb(c, lp(L.knee, L.foot, 0.05), 0.006 * U, [L.foot[0] + L.s * 0.012 * U, L.foot[1] - 0.01 * U], 0.005 * U, M.boneD, 0.2);
    boneLimb(c, L.knee, L.foot, 0.011 * U, M);
    for (let j = 0; j < 4; j++) limb(c, L.foot, 0.006 * U, [L.foot[0] + L.s * (j - 1) * 0.012 * U, L.foot[1] + 0.024 * U], 0.004 * U, M.bone, 0.2);
  }
  // pelvis + spine
  for (const s of [-1, 1]) { ball(c, ...V(s * 0.035, -0.012), 0.042 * U, 0.032 * U, M.bone, s * 0.4, 0.3); c.fillStyle = '#120c08'; c.beginPath(); c.ellipse(...V(s * 0.03, 0.005), 0.01 * U, 0.013 * U, 0, 0, TAU); c.fill(); }
  for (let j = 0; j < 7; j++) { const p = lp(V(0, -0.02), T(0, 0.02), j / 6); ball(c, p[0], p[1], 0.012 * U, 0.009 * U, M.bone, J.ln, 0.4); }
  // rusted mail skirt (tattered)
  blob(c, [V(-0.085, -0.04), V(0.085, -0.04), V(0.1, 0.05), ...hemPts(V, 0.105, -0.105, 0.11, 9, 0.04, r, P.ph), V(-0.1, 0.05)], M.mail, 'v', false, 0.3);
  limb(c, V(-0.09, -0.04), 0.012 * U, V(0.09, -0.04), 0.012 * U, M.leather, 0.3);
  // ribcage
  c.fillStyle = 'rgba(10,6,4,0.85)'; smoothPath(c, [T(-0.07, 0.0), T(0.07, 0.0), T(0.08, 0.1), T(0.05, 0.16), T(-0.05, 0.16), T(-0.08, 0.1)]); c.fill();
  for (let j = 0; j < 6; j++) for (const s of [-1, 1]) {
    const y = 0.015 + j * 0.026, w = 0.075 - Math.abs(j - 2) * 0.006;
    const pts = [T(s * 0.008, y), T(s * w * 0.7, y - 0.01), T(s * w, y + 0.012), T(s * w * 0.8, y + 0.03)];
    smoothPath(c, pts, false); c.lineWidth = 0.011 * U; c.strokeStyle = M.boneD.dk; c.lineCap = 'round'; c.stroke();
    c.lineWidth = 0.008 * U; c.strokeStyle = M.bone.base; c.stroke(); c.lineWidth = 0.003 * U; c.strokeStyle = M.bone.hi; c.save(); c.translate(-0.001 * U, -0.002 * U); c.stroke(); c.restore();
  }
  limb(c, T(0, 0.0), 0.011 * U, T(0, 0.13), 0.008 * U, M.bone, 0.3);
  for (const s of [-1, 1]) boneLimb(c, T(s * 0.01, -0.006), T(s * 0.078, 0.008), 0.007 * U, M);
  limb(c, T(-0.07, 0.0), 0.01 * U, V(0.06, -0.06), 0.01 * U, M.leather, 0.3);
  // arms
  let toL = null, axA = PI / 2 + 0.12;
  if (at === 0) { toL = [-0.03, -0.27]; axA = -PI / 2 - 0.5; }
  else if (at === 1) { toL = [0.07, 0.17]; axA = 0.5; }
  else if (at === 2) { toL = [-0.02, 0.21]; axA = PI / 2 - 0.2; }
  else if (P.pain) { toL = [-0.17, 0.05]; axA = PI / 2 + 0.9; }
  const aL = toL ? arm(J, -1, { to: toL, up: at === 0 }) : J.aL, aR = J.aR;
  if (at === 1) slashArc(G, J.ch[0], J.ch[1], 0.28 * U, -PI * 0.9, PI * 0.2, [255, 170, 90]);
  if (dead < 0.6 || at >= 0) battleAxe(c, aL.ha, axA, 0.36, U, M);
  for (const A of [aL, aR]) {
    boneLimb(c, A.sh, A.el, 0.011 * U, M);
    const ang = Math.atan2(A.ha[1] - A.el[1], A.ha[0] - A.el[0]), n = [-Math.sin(ang), Math.cos(ang)];
    limb(c, [A.el[0] + n[0] * 0.006 * U, A.el[1] + n[1] * 0.006 * U], 0.007 * U, [A.ha[0] + n[0] * 0.005 * U, A.ha[1] + n[1] * 0.005 * U], 0.006 * U, M.bone, 0.2);
    limb(c, [A.el[0] - n[0] * 0.006 * U, A.el[1] - n[1] * 0.006 * U], 0.007 * U, [A.ha[0] - n[0] * 0.005 * U, A.ha[1] - n[1] * 0.005 * U], 0.006 * U, M.boneD, 0.2);
    for (let j = 0; j < 4; j++) limb(c, A.ha, 0.006 * U, [A.ha[0] + Math.cos(ang + (j - 1.5) * 0.35) * 0.03 * U, A.ha[1] + Math.sin(ang + (j - 1.5) * 0.35) * 0.03 * U], 0.004 * U, M.bone, 0.15);
  }
  // pauldron on the right shoulder
  ball(c, aR.sh[0] + 0.012 * U, aR.sh[1] - 0.004 * U, 0.05 * U, 0.036 * U, M.rust, 0.35, 0.4);
  ball(c, aR.sh[0] + 0.02 * U, aR.sh[1] + 0.018 * U, 0.04 * U, 0.025 * U, M.rust, 0.4, 0.3);
  for (let j = 0; j < 3; j++) rivet(c, aR.sh[0] - 0.02 * U + j * 0.02 * U, aR.sh[1] - 0.012 * U + j * 0.006 * U, 0.004 * U);
  // skull
  scaled(G, J.nk, 1.22, () => {
    for (let j = 0; j < 3; j++) { const p = lp(J.nk, h(0, 0.04), j / 2); ball(c, p[0], p[1], 0.01 * U, 0.007 * U, M.bone, 0, 0.3); }
    ball(c, ...h(0, -0.01), 0.044 * U, 0.042 * U, M.bone, J.ht, 0.3);
    blob(c, [h(-0.04, 0.0), h(0.04, 0.0), h(0.036, 0.03), h(0.02, 0.042), h(-0.02, 0.042), h(-0.036, 0.03)], M.bone, 'r', true);
    const jaw = at === 1 || P.pain ? 0.018 : at === 0 ? 0.008 : dead ? 0.02 : 0;
    blob(c, [h(-0.03, 0.038 + jaw), h(0.03, 0.038 + jaw), h(0.026, 0.06 + jaw), h(0, 0.066 + jaw), h(-0.026, 0.06 + jaw)], M.boneD, 'r', true);
    if (jaw) { c.fillStyle = '#0c0604'; polyPath(c, [h(-0.022, 0.04), h(0.022, 0.04), h(0.022, 0.04 + jaw), h(-0.022, 0.04 + jaw)]); c.fill(); }
    const t0 = h(-0.024, 0.037), t1 = h(0.024, 0.037); teeth(c, t0[0], t1[0], t0[1], 0.01 * U, 8, false, '#e8dcbc');
    const b0 = h(-0.02, 0.041 + jaw), b1 = h(0.02, 0.041 + jaw); teeth(c, b0[0], b1[0], b0[1], 0.008 * U, 7, true, '#cfc29e');
    for (const s of [-1, 1]) { const e = h(s * 0.018, 0.004); c.fillStyle = '#0a0503'; c.beginPath(); c.ellipse(e[0], e[1], 0.014 * U, 0.012 * U, s * 0.2, 0, TAU); c.fill(); if (dead < 0.8) { eyeGlow(G, e[0], e[1] + 0.002 * U, 0.0055 * U, 0.0055 * U, [255, 120, 20], 0, 1 - dead); flames(G, e[0], e[1] - 0.004 * U, 0.012 * U, 0.03 * U, 3, 50 + s + (P.i || 0) * 3, [[200, 50, 10], [255, 130, 30], [255, 230, 140]], 0.7 * (1 - dead), false); } }
    polyPath(c, [h(0, 0.018), h(-0.007, 0.03), h(0.007, 0.03)]); c.fillStyle = '#100806'; c.fill();
    // rusted half-helm with broken rim
    const hm = [h(-0.05, -0.01), h(-0.048, -0.04), h(-0.025, -0.062), h(0.02, -0.064), h(0.046, -0.042), h(0.052, -0.01), h(0.03, -0.018), h(0.018, -0.006), h(0.0, -0.016), h(-0.03, -0.012)];
    blob(c, hm, M.rust, 'r', false, 0.35);
    limb(c, h(0, -0.06), 0.008 * U, h(0, 0.012), 0.005 * U, M.rust, 0.3);
    for (const s of [-1, 1]) rivet(c, ...h(s * 0.035, -0.025), 0.004 * U);
  });
}
DEFS.skeleton = { size: 256, world: 1.0, h: 0.8, blood: [74, 66, 54], rim: [255, 200, 150], dir: 1, thick: 0.08, draw: drawSkeleton,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.06, a1: 0.18, a2: 0.3 }); if (a === 'attack') { P.lean = [0.04, -0.07, -0.02][i]; P.crouch = [0, 0.1, 0.05][i]; } return P; } };

// ---------------------------------------------------------------- 11 mutant
const MU = {
  skin: mat('#8f9a4e', { tex: 'flesh', texA: 0.65, tex2: 'veins', tex2A: 0.55, bulge: 0.3, cool: '#20203a', warm: '#fff0b0' }), skinD: mat('#6a7438', { tex: 'flesh', texA: 0.6, bulge: 0.3 }),
  tank: mat('#525a60', { spec: 0.8, tex: 'rust', texA: 0.6, tex2: 'scratch', tex2A: 0.4 }), hose: mat('#2a2c2a', { spec: 0.5, tex: 'scratch', texA: 0.3 }),
  strap: mat('#3a2a1c', { tex: 'scratch', texA: 0.4 }), rag: mat('#4a4632', { tex: 'blotch', texA: 0.6 }), brass: mat('#8a6a30', { spec: 0.8 }),
};
const B_MU = { hip: 0.33, hipW: 0.07, stance: 0.03, torso: 0.27, shW: 0.14, shDrop: 0.04, neck: 0.0, headR: 0.048, thigh: 0.17, shin: 0.165, uarm: 0.15, farm: 0.15, ankle: 0.035, kneeOut: 0.7 };
function drawMutant(G, P) {
  const { c, U } = G, M = MU, J = rig(G, P, B_MU), T = J.T, V = J.Pv, h = J.Hd, at = P.atk, dead = P.dead || 0;
  // tanks on the back
  for (const s of [-1, 1]) {
    const a = T(s * 0.085, 0.06), b = T(s * 0.09, -0.15);
    limb(c, a, 0.04 * U, b, 0.04 * U, M.tank, 0);
    ball(c, b[0], b[1], 0.04 * U, 0.018 * U, M.tank, J.ln, 0);
    const w0 = lp(a, b, 0.3), w1 = lp(a, b, 0.75);
    c.save(); smoothPath(c, [[w0[0] - 0.016 * U, w0[1]], [w1[0] - 0.016 * U, w1[1]], [w1[0] + 0.016 * U, w1[1]], [w0[0] + 0.016 * U, w0[1]]]); c.fillStyle = '#0c1404'; c.fill(); c.restore();
    const lvl = 0.55 + 0.1 * Math.sin((P.ph || 0) + s);
    const fl = lp(w0, w1, 1 - lvl);
    glowShape(G, (k) => { k.beginPath(); k.rect(w0[0] - 0.013 * U, fl[1], 0.026 * U, w0[1] - fl[1]); }, [130, 255, 40], 0.003 * U, 0.8 * (1 - dead * 0.8));
    spec(c, w1[0] - 0.008 * U, w1[1] + 0.01 * U, 0.008 * U, 0.6);
    for (let j = 0; j < 3; j++) { const p = lp(a, b, 0.1 + j * 0.42); limb(c, [p[0] - 0.04 * U, p[1]], 0.005 * U, [p[0] + 0.04 * U, p[1]], 0.005 * U, M.brass, 0); }
    limb(c, b, 0.01 * U, [b[0], b[1] - 0.03 * U], 0.012 * U, M.brass, 0.2);
  }
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.06 * U, L.knee, 0.05 * U, M.skin); limb(c, L.knee, 0.048 * U, L.foot, 0.04 * U, M.skinD);
    limb(c, lp(L.knee, L.foot, 0.6), 0.042 * U, L.foot, 0.042 * U, M.rag, 0.3);
    boot(c, L.foot, L.s, 0.05 * U, 0.035 * U, M.rag, 0.1);
  }
  // body
  blob(c, [T(-0.15, -0.01), T(0, -0.05), T(0.15, -0.01), T(0.17, 0.12), V(0.17, -0.06), V(0.1, 0.0), V(-0.1, 0.0), V(-0.17, -0.06), T(-0.17, 0.12)], M.skin, 'v', true);
  ball(c, ...V(0, -0.08), 0.165 * U, 0.15 * U, M.skin, 0, 0.3);
  for (const s of [-1, 1]) ball(c, ...T(s * 0.07, 0.07), 0.08 * U, 0.055 * U, M.skin, s * 0.2, 0.25);
  // pustules
  const pr = mulberry(404); for (let j = 0; j < 9; j++) { const p = V((pr() - 0.5) * 0.24, -0.04 - pr() * 0.2), rr = (0.008 + pr() * 0.012) * U; ball(c, p[0], p[1], rr, rr, mat('#b8b060', { spec: 0.8 }), 0, 0.3); if (j % 2 && dead < 0.5) glow(G, p[0] - rr * 0.2, p[1] - rr * 0.2, rr * 0.5, [170, 255, 60], 0.6, true); }
  // harness
  for (const s of [-1, 1]) limb(c, T(s * 0.1, -0.03), 0.014 * U, V(-s * 0.05, -0.18), 0.014 * U, M.strap, 0.3);
  ball(c, ...T(0, 0.1), 0.02 * U, 0.02 * U, M.brass, 0, 0.3);
  // hoses from tanks over shoulders to jaw and arm
  for (const s of [-1, 1]) { const pts = [T(s * 0.09, -0.17), T(s * 0.13, -0.15), T(s * 0.1, -0.06), h(s * 0.035, 0.03)]; smoothPath(c, pts, false); c.lineWidth = 0.02 * U; c.strokeStyle = M.hose.dk; c.lineCap = 'round'; c.stroke(); c.lineWidth = 0.014 * U; c.strokeStyle = M.hose.base; c.stroke(); c.lineWidth = 0.004 * U; c.strokeStyle = M.hose.hi; c.stroke(); }
  // head
  const open = at === 1 ? 1 : at === 2 ? 0.45 : P.pain ? 0.6 : at === 0 ? 0 : 0.2;
  scaled(G, J.nk, 1.15, () => {
    ball(c, ...h(0, 0), 0.052 * U, 0.056 * U, M.skin, 0, 0.4);
    for (const s of [-1, 1]) ball(c, ...h(s * 0.03, 0.02), (0.022 + (at === 0 ? 0.01 : 0)) * U, 0.02 * U, M.skin, 0, 0.2);
    for (const s of [-1, 1]) { const e = h(s * 0.02, -0.018); c.fillStyle = '#1a1a08'; c.beginPath(); c.ellipse(e[0], e[1], 0.009 * U, 0.006 * U, 0, 0, TAU); c.fill(); ball(c, e[0], e[1], 0.005 * U, 0.004 * U, mat('#e0e0a0', { spec: 0.9 }), 0, 0); }
    const m0 = h(-0.025, 0.02), m1 = h(0.025, 0.02), mb = h(0, 0.03 + open * 0.035);
    c.fillStyle = '#140a04'; c.beginPath(); c.moveTo(m0[0], m0[1]); c.quadraticCurveTo(mb[0], m0[1] - 0.004 * U, m1[0], m1[1]); c.quadraticCurveTo(mb[0], mb[1] + 0.01 * U, m0[0], m0[1]); c.fill();
    teeth(c, m0[0] + 0.004 * U, m1[0] - 0.004 * U, m0[1] - 0.001 * U, 0.008 * U, 5, false, '#c8c090');
    for (const s of [-1, 1]) { const p = h(s * 0.035, 0.03); ball(c, p[0], p[1], 0.008 * U, 0.008 * U, M.brass, 0, 0.3); }
    if (dead < 0.6) { glow(G, mb[0], mb[1] - 0.004 * U, 0.007 * U * (0.6 + open), [150, 255, 50], 0.7, true); line(c, [[mb[0] + 0.004 * U, mb[1]], [mb[0] + 0.006 * U, mb[1] + 0.03 * U]], 0.004 * U, 'rgba(170,240,70,0.8)'); }
  });
  // arms
  let toL = null, toR = null;
  if (at === 0) { toL = [-0.17, -0.02]; toR = [0.17, -0.02]; }
  if (at === 1) { toL = [-0.16, 0.16]; toR = [0.16, 0.16]; }
  const aL = toL ? arm(J, -1, { to: toL }) : J.aL, aR = toR ? arm(J, 1, { to: toR }) : J.aR;
  for (const A of [aL, aR]) {
    ball(c, ...T(A.s * 0.14, 0.02), 0.06 * U, 0.055 * U, M.skin, 0, 0.3);
    limb(c, A.sh, 0.05 * U, A.el, 0.042 * U, M.skin); limb(c, A.el, 0.045 * U, A.ha, 0.04 * U, M.skin);
    ball(c, A.ha[0], A.ha[1], 0.032 * U, 0.028 * U, M.skinD, 0, 0.3);
    for (let j = 0; j < 3; j++) ball(c, A.ha[0] + (j - 1) * 0.018 * U, A.ha[1] + 0.025 * U, 0.01 * U, 0.012 * U, M.skinD, 0, 0.2);
  }
  { const pts = [T(0.09, -0.15), T(0.2, -0.05), lp(aR.el, aR.ha, 0.4)]; smoothPath(c, pts, false); c.lineWidth = 0.014 * U; c.strokeStyle = M.hose.base; c.stroke(); c.lineWidth = 0.004 * U; c.strokeStyle = M.hose.hi; c.stroke(); }
  if (at === 1) { // acid vomit stream toward viewer
    const mo = J.Hd(0, 0.05);
    const pts = [mo, [mo[0] + 0.01 * U, mo[1] + 0.06 * U], [mo[0] - 0.01 * U, mo[1] + 0.14 * U], [mo[0] + 0.02 * U, mo[1] + 0.24 * U]];
    glowShape(G, (k) => strandPath(k, pts, 0.03 * U, 0.09 * U), [140, 255, 40], 0.01 * U, 1);
    orb(G, pts[3][0], pts[3][1], 0.05 * U, [150, 255, 50]);
    droplets(c, { blood: [150, 255, 60] }, pts[3][0], pts[3][1], U, 77, 14, 0.12);
    burst(G, pts[3][0], pts[3][1], 0.08 * U, [130, 255, 40], 88, 7, false);
  }
}
DEFS.mutant = { size: 256, world: 1.1, h: 0.76, blood: [110, 170, 30], poolGlow: true, corpseGlow: 0.25, rim: [210, 240, 160], dir: -1, thick: 0.14, draw: drawMutant,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.035, a1: 0.32, a2: 0.25, bob: 0.01 }); if (a === 'attack') { P.lean = [0, 0.04, 0.02][i]; P.head = [-0.25, 0.15, 0.08][i]; P.crouch = [0, 0.08, 0.04][i]; } return P; } };

// ---------------------------------------------------------------- 12 gargoyle
const GA = {
  stone: mat('#6f6a64', { tex: 'crack', texA: 0.75, tex2: 'blotch', tex2A: 0.5, bulge: 0.28, cool: '#1a1a2a', warm: '#ffe0c0' }), stoneD: mat('#4a4642', { tex: 'crack', texA: 0.7, tex2: 'blotch', tex2A: 0.45, bulge: 0.2 }),
  wing: mat('#3a3632', { tex: 'blotch', texA: 0.6, tex2: 'crack', tex2A: 0.5 }), horn: mat('#2c2824', { spec: 0.35, tex: 'crack', texA: 0.4 }), claw: mat('#1a1612', { spec: 0.5 }),
};
const B_GA = { hip: 0.36, hipW: 0.055, stance: 0.04, torso: 0.22, shW: 0.1, shDrop: 0.02, neck: 0.02, headR: 0.055, thigh: 0.17, shin: 0.18, uarm: 0.16, farm: 0.16, ankle: 0.06, kneeOut: 0.95 };
function lavaVeins(G, x0, y0, x1, y1, n, seed, inten) {
  const r = mulberry(seed), { c, e } = G; G.glow = true;
  for (let k = 0; k < n; k++) {
    let x = lerp(x0, x1, r()), y = lerp(y0, y1, r()), a = r() * TAU; const pts = [[x, y]];
    for (let j = 0; j < 8; j++) { a += (r() - 0.5) * 1.0; x += Math.cos(a) * Math.abs(x1 - x0) * 0.055; y += Math.sin(a) * Math.abs(y1 - y0) * 0.055; pts.push([x, y]); if (j === 4) { const b = [x + Math.cos(a + 1) * Math.abs(x1 - x0) * 0.08, y + Math.sin(a + 1) * Math.abs(y1 - y0) * 0.08]; pts.push(b, [x, y]); } }
    c.save(); c.globalCompositeOperation = 'source-atop'; line(c, pts, 2.2, 'rgba(60,10,0,0.7)'); line(c, pts, 1.2, `rgba(255,120,20,${0.9 * inten + 0.1})`); line(c, pts, 0.5, `rgba(255,230,140,${inten})`); c.restore();
    line(e, pts, 3, `rgba(255,90,10,${0.4 * inten})`); line(e, pts, 1.1, `rgba(255,190,80,${inten})`);
  }
}
function drawGargoyle(G, P) {
  const { c, U } = G, M = GA, J = rig(G, P, B_GA), T = J.T, V = J.Pv, h = J.Hd, at = P.atk, dead = P.dead || 0;
  const wa = at === 0 ? 1 : at === 1 ? 0.6 : at === 2 ? 0.3 : P.pain ? 0.8 : P.anim === 'walk' ? [0.9, 0.3, -0.5, 0.3][P.i] : P.anim === 'idle' ? [0.2, 0.05][P.i] : -0.6 * dead;
  const vi = 1 - dead;
  // wings
  for (const s of [-1, 1]) {
    const W = (x, y) => T(s * x, y);
    const S = W(0.06, 0.02), E = W(0.17, -0.07 - 0.07 * wa), Wr = W(0.27, -0.17 - 0.12 * wa);
    const tips = [W(0.44, -0.12 - 0.15 * wa), W(0.45, 0.02 - 0.1 * wa), W(0.38, 0.14 - 0.06 * wa), W(0.25, 0.22 - 0.02 * wa)];
    const mem = [S, E, Wr, tips[0]];
    for (let j = 1; j < 4; j++) { const m = lp(tips[j - 1], tips[j], 0.5), cc = lp(m, Wr, 0.22); mem.push(cc, tips[j]); }
    mem.push(W(0.08, 0.2));
    c.beginPath(); c.moveTo(mem[0][0], mem[0][1]); c.lineTo(E[0], E[1]); c.lineTo(Wr[0], Wr[1]); c.lineTo(tips[0][0], tips[0][1]);
    for (let j = 1; j < 4; j++) { const m = lp(tips[j - 1], tips[j], 0.5), cc = lp(m, Wr, 0.25); c.quadraticCurveTo(cc[0], cc[1], tips[j][0], tips[j][1]); }
    { const m = lp(tips[3], W(0.08, 0.2), 0.5), cc = lp(m, S, 0.3); c.quadraticCurveTo(cc[0], cc[1], ...W(0.08, 0.2)); }
    c.closePath(); shadeFill(c, M.wing, bbox(mem), 'r');
    if (vi > 0.2) lavaVeins(G, ...W(0.14, -0.1), ...W(0.36, 0.12), 3, 70 + s, 0.45 * vi);
    limb(c, S, 0.03 * U, E, 0.022 * U, M.stone); limb(c, E, 0.02 * U, Wr, 0.014 * U, M.stone);
    for (const t of tips) limb(c, Wr, 0.009 * U, t, 0.004 * U, M.stoneD, 0.2);
    horn(c, Wr, -PI / 2 + s * 0.3, 0.05 * U, 0.016 * U, s * 0.4, M.horn, false);
  }
  // tail
  { const pts = curve(V(-0.02, 0.02), PI * 0.75, 0.26 * U, -2.2 + Math.sin(P.ph || 0) * 0.4, 14); strandPath(c, pts, 0.03 * U, 0.006 * U); shadeFill(c, M.stoneD, bbox(pts)); for (let j = 3; j < 13; j += 3) horn(c, pts[j], -PI / 2 - 0.4, 0.02 * U, 0.01 * U, 0, M.horn, false); }
  // crouched legs with talons
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.045 * U, L.knee, 0.034 * U, M.stone);
    limb(c, L.knee, 0.03 * U, L.foot, 0.02 * U, M.stone);
    const toe = [L.foot[0] + L.s * 0.012 * U, L.foot[1] + 0.05 * U]; limb(c, L.foot, 0.02 * U, toe, 0.022 * U, M.stoneD);
    claws(c, [toe[0], toe[1] + 0.006 * U], PI / 2 + L.s * 0.1, 3, 0.03 * U, 0.01 * U, M.claw, 0.7);
    ball(c, L.knee[0], L.knee[1], 0.03 * U, 0.028 * U, M.stone, 0, 0.2);
  }
  // torso
  blob(c, [T(-0.11, -0.01), T(0, -0.04), T(0.11, -0.01), T(0.1, 0.1), V(0.06, -0.03), V(0, 0.0), V(-0.06, -0.03), T(-0.1, 0.1)], M.stone, 'v', true);
  for (const s of [-1, 1]) ball(c, ...T(s * 0.05, 0.05), 0.058 * U, 0.045 * U, M.stone, s * 0.2, 0.25);
  for (let j = 0; j < 3; j++) for (const s of [-1, 1]) ball(c, ...T(s * 0.025, 0.12 + j * 0.03), 0.022 * U, 0.013 * U, M.stone, 0, 0.3);
  if (vi > 0.1) lavaVeins(G, ...T(-0.09, 0.0), ...T(0.09, 0.2), 5, 77, 0.9 * vi);
  // head
  scaled(G, J.nk, 1.15, () => {
    for (const s of [-1, 1]) horn(c, h(s * 0.035, -0.035), -PI / 2 + s * 1.2, 0.1 * U, 0.022 * U, s * 3.4, M.horn);
    for (const s of [-1, 1]) { polyPath(c, [h(s * 0.04, -0.015), h(s * 0.09, -0.05), h(s * 0.05, 0.01)]); shadeFill(c, M.stone, bbox([h(s * 0.04, -0.05), h(s * 0.09, 0.01)])); }
    blob(c, [h(-0.048, -0.035), h(0, -0.055), h(0.048, -0.035), h(0.05, 0.01), h(0.03, 0.05), h(-0.03, 0.05), h(-0.05, 0.01)], M.stone, 'r', true, 0.35);
    const open = at === 1 ? 0.02 : at === 0 ? 0.012 : P.pain ? 0.015 : 0.004;
    blob(c, [h(-0.032, 0.012), h(0.032, 0.012), h(0.03, 0.05 + open), h(0, 0.062 + open), h(-0.03, 0.05 + open)], M.stoneD, 'r', true);
    c.fillStyle = '#1a0602'; c.beginPath(); c.ellipse(...h(0, 0.042), 0.022 * U, (0.004 + open * 0.5) * U, 0, 0, TAU); c.fill();
    if (vi > 0.2) glow(G, ...h(0, 0.042), (0.006 + open * 0.5) * U, [255, 120, 20], 0.8 * vi, true);
    { const a = h(-0.022, 0.038), b = h(0.022, 0.038); teeth(c, a[0], b[0], a[1], 0.012 * U, 6, false, '#bab0a0'); }
    { const a = h(-0.02, 0.046 + open), b = h(0.02, 0.046 + open); teeth(c, a[0], b[0], a[1], 0.01 * U, 5, true, '#a8a090'); }
    ball(c, ...h(0, 0.015), 0.016 * U, 0.012 * U, M.stoneD, 0, 0.3);
    line(c, [h(-0.045, -0.018), h(-0.01, -0.006), h(0, -0.012), h(0.01, -0.006), h(0.045, -0.018)], 0.012 * U, 'rgba(30,26,22,0.8)');
    for (const s of [-1, 1]) { const e = h(s * 0.022, -0.004); c.fillStyle = '#100402'; c.beginPath(); c.ellipse(e[0], e[1], 0.011 * U, 0.006 * U, s * 0.3, 0, TAU); c.fill(); if (vi > 0.2) eyeGlow(G, e[0], e[1], 0.008 * U, 0.0045 * U, [255, 140, 20], s * 0.3, vi); }
  });
  // arms
  let toL = null, toR = null;
  if (at === 0) { toL = [-0.17, -0.12]; toR = [0.17, -0.12]; }
  else if (at === 1) { toL = [-0.05, 0.12]; toR = [0.06, 0.1]; }
  else if (at === 2) { toL = [-0.14, 0.16]; toR = [0.13, 0.17]; }
  const aL = toL ? arm(J, -1, { to: toL, up: at === 0 }) : J.aL, aR = toR ? arm(J, 1, { to: toR, up: at === 0 }) : J.aR;
  for (const A of [aL, aR]) {
    ball(c, A.sh[0], A.sh[1], 0.04 * U, 0.035 * U, M.stone, 0, 0.3);
    limb(c, A.sh, 0.034 * U, A.el, 0.026 * U, M.stone); limb(c, A.el, 0.026 * U, A.ha, 0.02 * U, M.stone);
    horn(c, A.el, A.s > 0 ? 0.3 : PI - 0.3, 0.04 * U, 0.014 * U, 0, M.horn, false);
    ball(c, A.ha[0], A.ha[1], 0.026 * U, 0.022 * U, M.stoneD, 0, 0.2);
    claws(c, A.ha, Math.atan2(A.ha[1] - A.el[1], A.ha[0] - A.el[0]), 4, 0.045 * U, 0.011 * U, M.claw, 0.6);
  }
  if (at === 1) { for (const A of [aL, aR]) for (let j = 0; j < 3; j++) { const o = (j - 1) * 0.025 * U; glowShape(G, (k) => strandPath(k, [[A.ha[0] + o - A.s * 0.06 * U, A.ha[1] - 0.1 * U], [A.ha[0] + o, A.ha[1]], [A.ha[0] + o + A.s * 0.02 * U, A.ha[1] + 0.08 * U]], 0.001 * U, 0.008 * U), [255, 150, 60], 0.003 * U, 0.6); } }
}
DEFS.gargoyle = { size: 256, world: 1.2, h: 0.78, blood: [255, 100, 20], poolGlow: true, corpseGlow: 0.3, rim: [255, 190, 140], dir: 1, thick: 0.1, draw: drawGargoyle,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.03, a1: 0.35, a2: 0.4, crouch: 0.18, bob: 0.015 }); if (a === 'walk') { P.bob = [0.0, 0.02, 0.03, 0.02][i]; P.legL.lift = 0.02 + P.bob; P.legR.lift = 0.02 + P.bob; } if (a === 'attack') P.lean = [-0.05, 0.08, 0.02][i]; return P; } };

// ---------------------------------------------------------------- 13 reaper
const RE = {
  cloak: mat('#22241f', { tex: 'blotch', texA: 0.6, cool: '#020608', warm: '#c0d8b0' }), cloakD: mat('#121411', { tex: 'blotch', texA: 0.5 }),
  bone: mat('#cbc3a6', { spec: 0.4, tex: 'blotch', texA: 0.4, tex2: 'crack', tex2A: 0.3 }), skin: mat('#4a4a42', { tex: 'flesh', texA: 0.5, bulge: 0.1 }),
  wood: mat('#2e2218', { tex: 'scratch', texA: 0.6, spec: 0.2 }), blade: mat('#5a6268', { spec: 0.9, tex: 'scratch', texA: 0.4, tex2: 'rust', tex2A: 0.3 }), iron: mat('#3a3a3c', { spec: 0.7 }),
};
const B_RE = { hip: 0.5, hipW: 0.04, stance: 0.02, torso: 0.28, shW: 0.09, shDrop: 0.015, neck: 0.035, headR: 0.05, thigh: 0.25, shin: 0.25, uarm: 0.2, farm: 0.2, ankle: 0.03 };
function scythe(G, a, b, U, M, glowA) {
  const c = G.c; limb(c, a, 0.01 * U, b, 0.012 * U, M.wood, 0.3);
  for (let j = 0; j < 3; j++) { const p = lp(a, b, 0.3 + j * 0.25); ball(c, p[0], p[1], 0.014 * U, 0.01 * U, M.iron, Math.atan2(b[1] - a[1], b[0] - a[0]) + PI / 2, 0.2); }
  const d = Math.atan2(b[1] - a[1], b[0] - a[0]), n = d + PI / 2;
  const F = (t, w) => [b[0] + Math.cos(d) * t * U + Math.cos(n) * w * U, b[1] + Math.sin(d) * t * U + Math.sin(n) * w * U];
  const bl = [F(0.0, -0.02), F(0.06, -0.08), F(0.05, -0.2), F(-0.02, -0.32), F(-0.1, -0.38), F(-0.03, -0.28), F(-0.005, -0.16), F(-0.02, -0.05), F(-0.03, -0.01)];
  smoothPath(c, bl); shadeFill(c, M.blade, bbox(bl), 'r');
  const edge = [F(-0.02, -0.04), F(-0.005, -0.16), F(-0.03, -0.28), F(-0.1, -0.38)];
  if (glowA > 0) glowShape(G, (k) => strandPath(k, edge, 0.004 * U, 0.002 * U), [120, 255, 120], 0.006 * U, glowA);
  for (let j = 0; j < 3; j++) { const p = F(0.02, -0.08 - j * 0.07); glowShape(G, (k) => { k.beginPath(); k.arc(p[0], p[1], 0.006 * U, 0, TAU); }, [100, 255, 120], 0.002 * U, glowA * 0.7); }
  ball(c, ...F(0.0, 0.0), 0.02 * U, 0.02 * U, M.iron, 0, 0.3); horn(c, F(0.01, 0.01), d + 0.6, 0.06 * U, 0.014 * U, 0.4, M.iron, false);
}
function drawReaper(G, P) {
  const { c, U, gy } = G, M = RE, J = rig(G, P, B_RE), T = J.T, V = J.Pv, h = J.Hd, r = G.rng, at = P.atk, ph = P.ph || 0, dead = P.dead || 0, vi = 1 - dead;
  const W = (x, y) => [G.cx + (P.sway || 0) * U * 0.6 + x * U, gy - y * U];
  // cloak back and tatters
  const back = [T(-0.11, -0.02), T(0.11, -0.02), T(0.2, 0.18), W(0.23, 0.12), ...hemPts(W, 0.24, -0.24, 0.02, 14, -0.06, r, ph), W(-0.23, 0.12), T(-0.2, 0.18)];
  blob(c, back, M.cloakD, 'd', true);
  // skeletal feet
  for (const L of [J.L, J.R]) for (let j = 0; j < 3; j++) limb(c, [L.foot[0] + L.s * j * 0.008 * U, L.foot[1] + 0.005 * U], 0.005 * U, [L.foot[0] + L.s * (j - 1) * 0.012 * U, L.foot[1] + 0.028 * U], 0.004 * U, M.bone, 0.2);
  // inner gaunt body through open cloak
  blob(c, [T(-0.06, 0.0), T(0.06, 0.0), V(0.05, -0.05), V(0.03, 0.12), V(-0.03, 0.12), V(-0.05, -0.05)], M.skin, 'v', true);
  for (let j = 0; j < 5; j++) for (const s of [-1, 1]) curveLine(c, [T(s * 0.008, 0.03 + j * 0.03), T(s * 0.04, 0.025 + j * 0.03), T(s * 0.06, 0.04 + j * 0.03)], 0.006 * U, M.bone.sh);
  for (let j = 0; j < 5; j++) for (const s of [-1, 1]) curveLine(c, [T(s * 0.008, 0.027 + j * 0.03), T(s * 0.04, 0.021 + j * 0.03)], 0.003 * U, M.bone.lt);
  curveLine(c, [V(-0.05, -0.04), V(0, -0.02), V(0.05, -0.04)], 0.01 * U, '#3a3226');
  for (let j = 0; j < 3; j++) { const p = V(-0.03 + j * 0.03, -0.015); ball(c, p[0], p[1] + 0.012 * U, 0.01 * U, 0.011 * U, M.bone, 0, 0.3); }
  // cloak front panels
  for (const s of [-1, 1]) {
    const lift = (s < 0 ? P.legL.lift : P.legR.lift) || 0;
    const pts = [T(s * 0.11, -0.02), T(s * 0.04, 0.0), T(s * 0.055, 0.12), V(s * 0.05, 0.0), W(s * 0.05, 0.08 + lift), ...hemPts(W, s * 0.06, s * 0.21, 0.035 + lift * 0.6, 6, -0.05, r, ph), W(s * 0.2, 0.2), T(s * 0.16, 0.2)];
    blob(c, pts, M.cloak, 'r', true, 0.3);
    folds(c, [T(s * 0.08, 0.05), T(s * 0.13, 0.1)], [W(s * 0.1, 0.1 + lift), W(s * 0.18, 0.08)], 0.008 * U, 'rgba(0,0,0,0.5)', 'rgba(200,230,190,0.08)');
  }
  // scythe + arms
  let sa, sb;
  if (at === 0) { sa = W(0.2, 0.55); sb = W(-0.18, 1.02); }
  else if (at === 1) { sa = W(-0.24, 0.42); sb = W(0.3, 0.28); }
  else if (at === 2) { sa = W(-0.1, 0.06); sb = W(0.2, 0.62); }
  else if (P.pain) { sa = W(0.2, 0.15); sb = W(-0.08, 0.95); }
  else { sa = W(0.15 + (P.sway || 0) * 0.5, 0.04); sb = W(-0.13, 0.98 + (P.bob || 0)); }
  if (at === 1) slashArc(G, J.pel[0], J.pel[1] - 0.05 * U, 0.33 * U, PI * 0.95, PI * 2.1, [120, 255, 130]);
  const hl = lp(sa, sb, 0.66), hr = lp(sa, sb, 0.33);
  const inv = (p) => { const d = [p[0] - J.ch[0], p[1] - J.ch[1]], cr = Math.cos(-J.ln), sr = Math.sin(-J.ln); return [(d[0] * cr - d[1] * sr) / U, (d[0] * sr + d[1] * cr) / U]; };
  const aL = arm(J, -1, { to: inv(hl) }), aR = arm(J, 1, { to: inv(hr) });
  scythe(G, sa, sb, U, M, vi * (at >= 0 ? 1 : 0.7));
  for (const A of [aL, aR]) {
    sleeve(c, { sh: A.sh, el: A.el, ha: lp(A.el, A.ha, 0.6) }, 0.045 * U, 0.06 * U, M.cloak, r, ph);
    limb(c, lp(A.el, A.ha, 0.4), 0.008 * U, A.ha, 0.007 * U, M.bone, 0.2);
    ball(c, A.ha[0], A.ha[1], 0.015 * U, 0.013 * U, M.bone, 0, 0.3);
    for (let j = 0; j < 4; j++) limb(c, A.ha, 0.004 * U, [A.ha[0] + (j - 1.5) * 0.009 * U, A.ha[1] + 0.022 * U], 0.003 * U, M.bone, 0.1);
  }
  // hood + skull + soulfire
  scaled(G, J.nk, 1.15, () => {
    const hood = [h(-0.07, 0.07), h(-0.075, -0.02), h(-0.04, -0.08), h(0.02, -0.11), h(0.035, -0.135), h(0.05, -0.08), h(0.075, -0.02), h(0.07, 0.07), h(0, 0.08)];
    blob(c, hood, M.cloak, 'r', true, 0.35);
    smoothPath(c, [h(-0.05, 0.065), h(-0.055, -0.02), h(0, -0.07), h(0.055, -0.02), h(0.05, 0.065), h(0, 0.08)]); c.fillStyle = '#030403'; c.fill();
    ball(c, ...h(0, -0.004), 0.036 * U, 0.04 * U, M.bone, J.ht, 0.2);
    blob(c, [h(-0.032, 0.012), h(0.032, 0.012), h(0.022, 0.045), h(0, 0.052), h(-0.022, 0.045)], M.bone, 'r', true);
    { const a = h(-0.02, 0.03), b = h(0.02, 0.03); teeth(c, a[0], b[0], a[1], 0.009 * U, 7, false, '#dcd4b8'); }
    polyPath(c, [h(0, 0.008), h(-0.006, 0.02), h(0.006, 0.02)]); c.fillStyle = '#0a0806'; c.fill();
    aoEllipse(c, ...h(0, -0.04), 0.045 * U, 0.02 * U, 0.7);
    for (const s of [-1, 1]) { const e = h(s * 0.015, -0.006); c.fillStyle = '#040604'; c.beginPath(); c.ellipse(e[0], e[1], 0.011 * U, 0.01 * U, 0, 0, TAU); c.fill(); if (vi > 0.2) { eyeGlow(G, e[0], e[1], 0.006 * U, 0.006 * U, [110, 255, 120], 0, vi); flames(G, e[0], e[1] - 0.002 * U, 0.012 * U, 0.045 * U, 3, 90 + s * 7 + (P.i || 0) * 2, [[20, 140, 40], [80, 255, 100], [200, 255, 210]], 0.8 * vi, false, s * 0.3); } }
  });
}
DEFS.reaper = { size: 256, world: 1.25, h: 0.98, blood: [26, 40, 24], rim: [160, 255, 170], rimA: 0.45, dir: 1, thick: 0.1, draw: drawReaper,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.04 }); if (a === 'attack') { P.lean = [0.06, -0.06, 0.02][i]; P.crouch = [0, 0.12, 0.05][i]; } return P; } };

// ---------------------------------------------------------------- 14 trooper
const TR = {
  armor: mat('#4b5661', { spec: 0.75, tex: 'scratch', texA: 0.5, tex2: 'blotch', tex2A: 0.25, cool: '#0a1020', warm: '#fff0e0' }), armorD: mat('#2c333a', { spec: 0.6, tex: 'scratch', texA: 0.4 }),
  suit: mat('#202326', { tex: 'scales', texA: 0.25, spec: 0.3, bulge: 0.2 }), hazard: mat('#b8952a', { spec: 0.5, tex: 'scratch', texA: 0.5 }),
  steel: mat('#6a7078', { spec: 0.9, tex: 'scratch', texA: 0.3 }), hose: mat('#1a1c1e', { spec: 0.5 }), brass: mat('#b08a3a', { spec: 0.85 }), skin: mat('#9a8a7a', { tex: 'flesh', texA: 0.5 }),
};
const B_TR = { hip: 0.4, hipW: 0.055, stance: 0.03, torso: 0.24, shW: 0.115, shDrop: 0.02, neck: 0.02, headR: 0.052, thigh: 0.2, shin: 0.195, uarm: 0.16, farm: 0.15, ankle: 0.035, kneeOut: 0.5 };
function drawTrooper(G, P) {
  const { c, U } = G, M = TR, J = rig(G, P, B_TR), T = J.T, V = J.Pv, h = J.Hd, at = P.atk, dead = P.dead || 0, vi = 1 - dead;
  // backpack (visible above shoulders) and ammo feed
  blob(c, [T(-0.1, -0.06), T(0.1, -0.06), T(0.11, 0.08), T(-0.11, 0.08)], M.armorD, 'v', false);
  for (const s of [-1, 1]) { limb(c, T(s * 0.06, -0.06), 0.012 * U, T(s * 0.06, -0.1), 0.012 * U, M.steel, 0); glow(G, ...T(s * 0.06, -0.1), 0.004 * U, [255, 60, 40], 0.8 * vi); }
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.042 * U, L.knee, 0.034 * U, M.suit); limb(c, L.knee, 0.032 * U, L.foot, 0.028 * U, M.suit);
    limb(c, lp(L.hip, L.knee, 0.1), 0.04 * U, lp(L.hip, L.knee, 0.8), 0.034 * U, M.armor, 0.3);
    limb(c, lp(L.knee, L.foot, 0.15), 0.033 * U, lp(L.knee, L.foot, 0.85), 0.03 * U, M.armor, 0.3);
    limb(c, [L.knee[0] + L.s * 0.03 * U, L.knee[1]], 0.005 * U, [L.foot[0] + L.s * 0.03 * U, L.foot[1] - 0.02 * U], 0.004 * U, M.steel, 0.2);
    ball(c, L.knee[0], L.knee[1], 0.033 * U, 0.03 * U, M.armorD, 0, 0.3);
    boot(c, L.foot, L.s, 0.05 * U, 0.04 * U, M.armorD, 0.2);
  }
  // pelvis armor
  blob(c, [V(-0.09, -0.05), V(0.09, -0.05), V(0.08, 0.05), V(0.0, 0.08), V(-0.08, 0.05)], M.armorD, 'v', false, 0.3);
  // chest plate + abs plates
  blob(c, [T(-0.12, -0.02), T(0, -0.04), T(0.12, -0.02), T(0.12, 0.1), T(0.07, 0.13), T(-0.07, 0.13), T(-0.12, 0.1)], M.armor, 'v', true, 0.3);
  for (let j = 0; j < 3; j++) blob(c, [T(-0.06 + j * 0.002, 0.13 + j * 0.035), T(0.06 - j * 0.002, 0.13 + j * 0.035), T(0.055, 0.16 + j * 0.035), T(-0.055, 0.16 + j * 0.035)], j % 2 ? M.armorD : M.armor, 'v', false, 0.35);
  for (let j = 0; j < 4; j++) { polyPath(c, [T(0.02 + j * 0.022, 0.02), T(0.032 + j * 0.022, 0.02), T(0.022 + j * 0.022, 0.05), T(0.01 + j * 0.022, 0.05)]); c.fillStyle = j % 2 ? '#1a1a14' : M.hazard.base; c.fill(); }
  { const p = T(-0.06, 0.05); c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = 'rgba(160,20,20,0.85)'; c.fillRect(p[0] - 0.02 * U, p[1] - 0.01 * U, 0.04 * U, 0.02 * U); c.restore(); }
  for (const p of [T(-0.1, 0.0), T(0.1, 0.0), T(-0.1, 0.09), T(0.1, 0.09)]) rivet(c, p[0], p[1], 0.005 * U);
  // head: helmet, red visor, respirator
  scaled(G, J.nk, 1.15, () => {
    limb(c, J.nk, 0.025 * U, h(0, 0.02), 0.024 * U, M.suit, 0.4);
    ball(c, ...h(0, -0.004), 0.05 * U, 0.054 * U, M.armor, J.ht, 0.3);
    polyPath(c, [h(-0.05, -0.022), h(0.05, -0.022), h(0.046, 0.006), h(-0.046, 0.006)]); c.fillStyle = '#0a0202'; c.fill();
    if (vi > 0.15) glowShape(G, (k) => polyPath(k, [h(-0.045, -0.017), h(0.045, -0.017), h(0.042, 0.002), h(-0.042, 0.002)]), [255, 30, 20], 0.005 * U, vi);
    c.save(); polyPath(c, [h(-0.045, -0.017), h(0.045, -0.017), h(0.042, 0.002), h(-0.042, 0.002)]); c.clip(); c.fillStyle = 'rgba(255,255,255,0.35)'; c.fillRect(...h(-0.04, -0.017), 0.03 * U, 0.004 * U); c.restore();
    blob(c, [h(-0.03, 0.014), h(0.03, 0.014), h(0.024, 0.05), h(0, 0.058), h(-0.024, 0.05)], M.armorD, 'r', true, 0.3);
    for (let j = 0; j < 4; j++) line(c, [h(-0.014, 0.026 + j * 0.007), h(0.014, 0.026 + j * 0.007)], 0.003 * U, '#050505');
    for (const s of [-1, 1]) { const pts = [h(s * 0.026, 0.038), T(s * 0.05, -0.01), T(s * 0.06, 0.03)]; smoothPath(c, pts, false); c.lineWidth = 0.01 * U; c.strokeStyle = M.hose.base; c.lineCap = 'round'; c.stroke(); c.lineWidth = 0.003 * U; c.strokeStyle = M.hose.hi; c.stroke(); }
    limb(c, h(0.045, -0.03), 0.003 * U, h(0.06, -0.1), 0.002 * U, M.steel, 0);
  });
  // arms: chain-gun on the left (viewer), support arm on the right
  const aim = at >= 0;
  const gunTo = aim ? [-0.035, 0.06] : P.pain ? [-0.16, 0.12] : [-0.07, 0.17];
  const aL = arm(J, -1, { to: gunTo }), aR = arm(J, 1, { to: aim ? [0.0, 0.09] : [0.02, 0.2] });
  for (const A of [aL, aR]) { ball(c, A.sh[0], A.sh[1], 0.055 * U, 0.045 * U, M.armor, A.s * 0.3, 0.35); polyPath(c, [[A.sh[0] - 0.04 * U, A.sh[1] - 0.005 * U], [A.sh[0] + 0.04 * U, A.sh[1] - 0.005 * U], [A.sh[0] + 0.035 * U, A.sh[1] + 0.008 * U], [A.sh[0] - 0.035 * U, A.sh[1] + 0.008 * U]]); c.fillStyle = M.hazard.base; c.fill(); }
  for (const A of [aL, aR]) limb(c, A.sh, 0.032 * U, A.el, 0.028 * U, M.suit);
  limb(c, aR.el, 0.028 * U, aR.ha, 0.024 * U, M.armor); ball(c, aR.el[0], aR.el[1], 0.026 * U, 0.024 * U, M.armorD, 0, 0.3);
  // chain-gun: housing from elbow, rotary barrel cluster facing the viewer
  const gEl = aL.el, mz = aL.ha;
  limb(c, gEl, 0.04 * U, mz, 0.034 * U, M.armorD, 0.4);
  limb(c, lp(gEl, mz, 0.3), 0.042 * U, lp(gEl, mz, 0.6), 0.042 * U, M.armor, 0.3);
  { const pts = [T(-0.08, -0.04), T(-0.19, 0.0), lp(gEl, mz, 0.45)]; for (let j = 0; j < 7; j++) { const p = lp(lp(pts[0], pts[1], j / 7), lp(pts[1], pts[2], j / 7), j / 7); ball(c, p[0], p[1], 0.008 * U, 0.012 * U, M.brass, 0.5, 0.2); } }
  const br = aim ? 0.04 : 0.033, spin = (P.i || 0) * 0.5 + (at >= 0 ? at * 0.9 : 0);
  ball(c, mz[0], mz[1], br * U, br * U * (aim ? 1 : 0.8), M.armorD, 0, 0.3);
  for (let j = 0; j < 6; j++) { const a = spin + (j / 6) * TAU, p = [mz[0] + Math.cos(a) * br * 0.55 * U, mz[1] + Math.sin(a) * br * 0.55 * U * (aim ? 1 : 0.8)]; ball(c, p[0], p[1], 0.01 * U, 0.01 * U, M.steel, 0, 0); c.fillStyle = '#050505'; c.beginPath(); c.arc(p[0], p[1], 0.0045 * U, 0, TAU); c.fill(); }
  rivet(c, mz[0], mz[1], 0.007 * U);
  ball(c, aR.ha[0], aR.ha[1], 0.022 * U, 0.02 * U, M.armorD, 0, 0.3);
  if (at === 0) burst(G, mz[0], mz[1], 0.06 * U, [255, 200, 80], 31, 6);
  if (at === 1) { burst(G, mz[0], mz[1], 0.095 * U, [255, 180, 60], 32, 9); for (let j = 0; j < 4; j++) ball(c, mz[0] + 0.06 * U + j * 0.015 * U, mz[1] - 0.04 * U - j * 0.02 * U, 0.004 * U, 0.008 * U, M.brass, 0.6 * j, 0); }
  if (at === 2) { smoke(c, mz[0], mz[1] - 0.02 * U, 0.035 * U, 9, [90, 90, 95], 0.5); glow(G, mz[0], mz[1], 0.02 * U, [255, 100, 30], 0.6, false); }
}
DEFS.trooper = { size: 256, world: 1.1, h: 0.8, blood: [70, 16, 14], rim: [255, 170, 160], dir: -1, thick: 0.12, draw: drawTrooper,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.05 }); if (a === 'attack') { P.lean = [-0.02, -0.05, -0.01][i]; P.crouch = 0.1; P.legL.spread = 0.02; P.legR.spread = 0.02; } return P; } };

// ================================================================ bosses
// ---------------------------------------------------------------- 15 The Iron Warden
const GO = {
  iron: mat('#3d3936', { spec: 0.7, tex: 'rust', texA: 0.7, tex2: 'scratch', tex2A: 0.4, cool: '#0a0a18', warm: '#ffe0c0' }), ironD: mat('#24211f', { spec: 0.55, tex: 'rust', texA: 0.6, tex2: 'scratch', tex2A: 0.3 }),
  stone: mat('#6c655c', { tex: 'crack', texA: 0.8, tex2: 'blotch', tex2A: 0.55, bulge: 0.18, cool: '#141428' }), stoneD: mat('#4c4640', { tex: 'crack', texA: 0.75, tex2: 'blotch', tex2A: 0.5, bulge: 0.15 }),
  brass: mat('#8e6a30', { spec: 0.85, tex: 'scratch', texA: 0.35 }),
};
const B_GO = { hip: 0.95, hipW: 0.2, stance: 0.06, torso: 0.82, shW: 0.5, shDrop: 0.12, neck: 0.0, headR: 0.14, thigh: 0.5, shin: 0.47, uarm: 0.45, farm: 0.45, ankle: 0.1, kneeOut: 0.4 };
function ironBand(c, a, b, t, r, M) { const p = lp(a, b, t), d = Math.atan2(b[1] - a[1], b[0] - a[0]); limb(c, [p[0] - Math.sin(d) * r, p[1] + Math.cos(d) * r], r * 0.16, [p[0] + Math.sin(d) * r, p[1] - Math.cos(d) * r], r * 0.16, M.iron, 0.4); }
function drawGolem(G, P) {
  const { c, U } = G, M = GO, J = rig(G, P, B_GO), T = J.T, V = J.Pv, h = J.Hd, at = P.atk, dead = P.dead || 0, vi = 1 - dead;
  const fire = at === 0 ? 1.3 : at === 1 ? 1.6 : at === 2 ? 1.1 : P.pain ? 0.7 : 0.9;
  // chimneys with smoke and embers
  for (const s of [-1, 1]) {
    const a = T(s * 0.26, 0.05), b = T(s * 0.32, -0.42);
    limb(c, a, 0.075 * U, b, 0.07 * U, M.iron, 0.3); ball(c, b[0], b[1], 0.085 * U, 0.03 * U, M.ironD, J.ln, 0);
    for (let j = 0; j < 3; j++) ironBand(c, a, b, 0.2 + j * 0.3, 0.078 * U, M);
    if (vi > 0.2) { smoke(c, b[0], b[1] - 0.06 * U, 0.12 * U, 13 + s + (P.i || 0), [50, 48, 46], 0.5 * vi); glow(G, b[0], b[1] - 0.01 * U, 0.04 * U, [255, 120, 30], 0.7 * vi * fire, true); flames(G, b[0], b[1], 0.08 * U, 0.14 * U * fire, 4, 20 + s + (P.i || 0), [[200, 50, 10], [255, 140, 30], [255, 230, 140]], 0.8 * vi, true); }
  }
  // legs
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.2 * U, L.knee, 0.165 * U, M.stone);
    limb(c, L.knee, 0.16 * U, L.foot, 0.15 * U, M.stone);
    for (const t of [0.35, 0.7]) ironBand(c, L.hip, L.knee, t, 0.19 * U, M);
    ironBand(c, L.knee, L.foot, 0.5, 0.16 * U, M);
    ball(c, L.knee[0], L.knee[1], 0.15 * U, 0.13 * U, M.iron, 0, 0.3);
    for (let j = 0; j < 5; j++) { const a = (j / 5) * TAU; rivet(c, L.knee[0] + Math.cos(a) * 0.1 * U, L.knee[1] + Math.sin(a) * 0.09 * U, 0.012 * U); }
    const f = L.foot, fp = [[f[0] - 0.17 * U, f[1] + 0.1 * U], [f[0] - 0.15 * U, f[1] - 0.05 * U], [f[0] + 0.15 * U, f[1] - 0.05 * U], [f[0] + 0.17 * U, f[1] + 0.1 * U]];
    blob(c, fp.map((p) => [p[0] + L.s * 0.03 * U, p[1]]), M.iron, 'v', false, 0.3);
    for (let j = 0; j < 4; j++) rivet(c, f[0] + L.s * 0.03 * U + (j - 1.5) * 0.08 * U, f[1] - 0.01 * U, 0.014 * U);
  }
  // pelvis girdle
  blob(c, [V(-0.32, -0.12), V(0.32, -0.12), V(0.28, 0.14), V(-0.28, 0.14)], M.iron, 'v', false, 0.4);
  for (let j = 0; j < 7; j++) rivet(c, ...V(-0.27 + j * 0.09, -0.07), 0.014 * U);
  // torso: stone barrel + iron furnace breastplate
  blob(c, [T(-0.52, -0.05), T(-0.25, -0.18), T(0.25, -0.18), T(0.52, -0.05), T(0.48, 0.45), V(0.3, -0.12), V(-0.3, -0.12), T(-0.48, 0.45)], M.stone, 'v', true);
  const bp = [T(-0.33, -0.06), T(0.33, -0.06), T(0.36, 0.5), T(0.18, 0.72), T(-0.18, 0.72), T(-0.36, 0.5)];
  blob(c, bp, M.iron, 'v', false, 0.4);
  for (let j = 0; j < 9; j++) { const t = j / 8; rivet(c, ...lp(T(-0.3, -0.02), T(0.3, -0.02), t), 0.014 * U); }
  for (let j = 0; j < 5; j++) { rivet(c, ...T(-0.32, 0.06 + j * 0.1), 0.013 * U); rivet(c, ...T(0.32, 0.06 + j * 0.1), 0.013 * U); }
  // furnace mouth
  const fm = [T(-0.2, 0.18), T(0.2, 0.18), T(0.22, 0.42), T(0.12, 0.56), T(-0.12, 0.56), T(-0.22, 0.42)];
  smoothPath(c, fm); c.fillStyle = '#120402'; c.fill();
  if (vi > 0.05) {
    const fc = T(0, 0.4); G.glow = true;
    for (const k of [G.e, G.c]) { const g = k.createRadialGradient(fc[0], fc[1], 0, fc[0], fc[1], 0.26 * U); g.addColorStop(0, `rgba(255,250,200,${vi})`); g.addColorStop(0.35, `rgba(255,170,40,${vi})`); g.addColorStop(0.75, `rgba(220,60,10,${0.85 * vi})`); g.addColorStop(1, 'rgba(120,20,0,0)'); k.fillStyle = g; smoothPath(k, fm); k.fill(); }
    flames(G, fc[0], T(0, 0.56)[1], 0.3 * U, 0.3 * U * fire, 7, 99 + (P.i || 0) + (at >= 0 ? 10 : 0), [[220, 60, 10], [255, 150, 30], [255, 240, 170]], vi, true);
    glow(G, fc[0], fc[1], 0.18 * U, [255, 130, 30], 0.5 * vi * fire, false, 2.2);
  }
  for (let j = 0; j < 6; j++) { const x = -0.17 + j * 0.068; limb(c, T(x, 0.16), 0.016 * U, T(x * 0.8, 0.57), 0.016 * U, M.ironD, 0.4); }
  limb(c, T(-0.22, 0.17), 0.022 * U, T(0.22, 0.17), 0.022 * U, M.iron, 0.4);
  // shoulders + head
  for (const s of [-1, 1]) { ball(c, ...T(s * 0.5, 0.03), 0.25 * U, 0.22 * U, M.stone, 0, 0.3); ball(c, ...T(s * 0.5, -0.04), 0.23 * U, 0.15 * U, M.iron, s * 0.25, 0.3); for (let j = 0; j < 5; j++) rivet(c, ...T(s * (0.36 + j * 0.06), -0.11 + Math.abs(j - 2) * 0.02), 0.013 * U); }
  ball(c, ...h(0, 0.02), 0.14 * U, 0.13 * U, M.stoneD, 0, 0.5);
  const hb = [h(-0.12, -0.1), h(0.12, -0.1), h(0.13, 0.08), h(0.08, 0.13), h(-0.08, 0.13), h(-0.13, 0.08)];
  blob(c, hb, M.iron, 'v', false, 0.4);
  line(c, [h(-0.11, -0.02), h(0.11, -0.02)], 0.03 * U, '#0c0402');
  if (vi > 0.1) glowShape(G, (k) => { polyPath(k, [h(-0.1, -0.03), h(-0.025, -0.022), h(-0.03, -0.01), h(-0.1, -0.012)]); }, [255, 150, 40], 0.012 * U, vi), glowShape(G, (k) => { polyPath(k, [h(0.1, -0.03), h(0.025, -0.022), h(0.03, -0.01), h(0.1, -0.012)]); }, [255, 150, 40], 0.012 * U, vi);
  for (let j = 0; j < 5; j++) line(c, [h(-0.06 + j * 0.03, 0.04), h(-0.06 + j * 0.03, 0.11)], 0.01 * U, '#140804');
  for (const p of [h(-0.1, -0.08), h(0.1, -0.08), h(-0.1, 0.1), h(0.1, 0.1)]) rivet(c, p[0], p[1], 0.012 * U);
  // arms with huge fists
  let toL = null, toR = null;
  if (at === 0) { toL = [-0.32, -0.62]; toR = [0.32, -0.62]; }
  else if (at === 1) { toL = [-0.3, 0.98]; toR = [0.3, 0.98]; }
  else if (at === 2) { toL = [-0.5, 0.75]; toR = [0.5, 0.75]; }
  const aL = toL ? arm(J, -1, { to: toL, up: at === 0 }) : J.aL, aR = toR ? arm(J, 1, { to: toR, up: at === 0 }) : J.aR;
  for (const A of [aL, aR]) {
    limb(c, A.sh, 0.17 * U, A.el, 0.15 * U, M.stone); ball(c, A.el[0], A.el[1], 0.13 * U, 0.12 * U, M.iron, 0, 0.3);
    limb(c, A.el, 0.15 * U, A.ha, 0.15 * U, M.stone);
    limb(c, lp(A.el, A.ha, 0.35), 0.16 * U, lp(A.el, A.ha, 0.8), 0.165 * U, M.iron, 0.3);
    for (const t of [0.35, 0.8]) ironBand(c, A.el, A.ha, t, 0.165 * U, M);
    const f = A.ha; ball(c, f[0], f[1] + 0.06 * U, 0.2 * U, 0.18 * U, M.stone, 0, 0.35);
    blob(c, [[f[0] - 0.18 * U, f[1] + 0.02 * U], [f[0] + 0.18 * U, f[1] + 0.02 * U], [f[0] + 0.17 * U, f[1] + 0.12 * U], [f[0] - 0.17 * U, f[1] + 0.12 * U]], M.iron, 'v', false, 0.3);
    for (let j = 0; j < 4; j++) { rivet(c, f[0] + (j - 1.5) * 0.09 * U, f[1] + 0.07 * U, 0.016 * U); }
  }
  if (at === 1) for (const A of [aL, aR]) { burst(G, A.ha[0], Math.min(A.ha[1] + 0.2 * U, G.gy - 0.06 * U), 0.25 * U, [255, 170, 70], 61 + A.s, 11); smoke(c, A.ha[0], G.gy - 0.05 * U, 0.2 * U, 6 + A.s, [80, 72, 64], 0.6); }
  if (vi > 0.2) lavaVeins(G, ...T(-0.45, 0.0), ...T(-0.3, 0.6), 2, 111, 0.6 * vi), lavaVeins(G, ...T(0.3, 0.0), ...T(0.45, 0.6), 2, 112, 0.6 * vi);
}
DEFS.boss_golem = { size: 512, world: 2.6, h: 2.3, blood: [255, 110, 20], poolGlow: true, corpseGlow: 0.4, rim: [255, 190, 140], rimA: 0.45, dir: 1, thick: 0.35, lieScale: 0.8, pool: 1.1, draw: drawGolem,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.09, bob: 0.02, a1: 0.2, a2: 0.15 }); if (a === 'attack') { P.lean = [-0.04, 0.06, 0.02][i]; P.crouch = [0, 0.2, 0.1][i]; } if (a === 'pain') P.lean = -0.08; return P; } };

// ---------------------------------------------------------------- 16 The Brood Queen
const QU = {
  chit: mat('#2e1418', { spec: 0.7, tex: 'scales', texA: 0.35, tex2: 'scratch', tex2A: 0.3, warm: '#ffc8a0', cool: '#0a0418' }), chitL: mat('#5a2a20', { spec: 0.6, tex: 'scratch', texA: 0.35, warm: '#ffd8b0' }),
  carap: mat('#1e1418', { spec: 0.75, tex: 'scales', texA: 0.3, tex2: 'scratch', tex2A: 0.3 }), flesh: mat('#6e5658', { tex: 'flesh', texA: 0.6, tex2: 'veins', tex2A: 0.5, bulge: 0.2, cool: '#200828' }),
  sac: mat('#4a6a1a', { spec: 0.8, tex: 'veins', texA: 0.7 }), bone: mat('#d0c0a0', { spec: 0.5, tex: 'blotch', texA: 0.35 }), fang: mat('#140c0c', { spec: 0.8 }),
};
function drawQueen(G, P) {
  const { c, U, gy } = G, M = QU, at = P.atk, dead = ease(P.dead || 0), vi = 1 - dead, ph = P.ph || 0;
  const cx = G.cx + (P.sway || 0) * U;
  const by = gy - (0.62 - 0.4 * dead) * U - (P.bob || 0) * U, ay = by - 0.4 * U;
  const walkA = P.anim === 'walk' && P.i === 1, walkB = P.anim === 'walk' && P.i === 3;
  // abdomen with acid sacs
  ball(c, cx, ay, 0.8 * U, 0.5 * U, M.carap);
  c.save(); c.beginPath(); c.ellipse(cx, ay, 0.8 * U, 0.5 * U, 0, 0, TAU); c.clip();
  for (let j = 0; j < 5; j++) { c.beginPath(); c.ellipse(cx, ay - 0.25 * U + j * 0.13 * U, 0.8 * U, 0.2 * U, 0, PI * 1.05, PI * 1.95); c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 0.02 * U; c.stroke(); c.strokeStyle = 'rgba(255,200,170,0.15)'; c.lineWidth = 0.008 * U; c.beginPath(); c.ellipse(cx, ay - 0.245 * U + j * 0.13 * U, 0.8 * U, 0.2 * U, 0, PI * 1.1, PI * 1.6); c.stroke(); }
  c.restore();
  const sacs = [[-0.45, -0.05, 0.11], [0.45, -0.05, 0.11], [-0.25, -0.22, 0.09], [0.25, -0.22, 0.09], [-0.58, 0.12, 0.07], [0.58, 0.12, 0.07], [0, -0.3, 0.08]];
  for (const [x, y, r] of sacs) { const p = [cx + x * U, ay + y * U]; ball(c, p[0], p[1], r * U, r * U * 0.85, M.sac, 0, 0.3); if (vi > 0.1) { glow(G, p[0], p[1], r * U * 0.55, [130, 255, 50], 0.75 * vi, false, 1.8); G.e.fillStyle = `rgba(200,255,120,${0.6 * vi})`; G.e.beginPath(); G.e.arc(p[0] - r * U * 0.2, p[1] - r * U * 0.2, r * U * 0.25, 0, TAU); G.e.fill(); } }
  for (let j = 0; j < 7; j++) { const x = (j - 3) * 0.16; horn(c, [cx + x * U, ay - (0.4 - Math.abs(j - 3) * 0.04) * U], -PI / 2 + (j - 3) * 0.25, 0.14 * U, 0.04 * U, (j - 3) * 0.15, M.chitL); }
  // legs
  const legPos = (i, s) => {
    const grpA = (i % 2 === 0) === (s < 0), lift = (grpA && walkA) || (!grpA && walkB) ? 0.08 : 0;
    const root = [cx + s * (0.14 + i * 0.03) * U, by + (i - 1.5) * 0.03 * U];
    let knee = [cx + s * [0.55, 0.78, 0.92, 1.0][i] * U, by - ([0.35, 0.5, 0.48, 0.38][i] + lift * 0.6) * U], tip = [cx + s * [0.45, 0.85, 1.12, 1.3][i] * U, gy - (0.01 + lift) * U];
    if (P.pain && i < 2) knee = [knee[0], knee[1] - 0.08 * U];
    if (dead) { knee = lp(knee, [cx + s * (0.3 + i * 0.08) * U, by - (0.35 + i * 0.04) * U], dead); tip = lp(tip, [cx + s * (0.15 + i * 0.06) * U, by - (0.15 + i * 0.05) * U], dead * 0.9); }
    return [root, knee, tip];
  };
  for (let i = 3; i >= 0; i--) for (const s of [-1, 1]) { const [r0, k, t] = legPos(i, s); arachLeg(c, r0, k, t, s, 0.078 * U, { chit: M.carap, chitL: M.chit, fang: M.fang }); }
  // cephalothorax
  ball(c, cx, by, 0.32 * U, 0.2 * U, M.chit);
  for (const s of [-1, 1]) { const p = [cx + s * 0.18 * U, by + 0.05 * U]; horn(c, p, PI / 2 + s * 0.4, 0.12 * U, 0.05 * U, -s * 1.2, M.fang, false); }
  // humanoid torso rising from the front
  const slump = dead * 0.5 + (P.pain ? -0.12 : 0) + (at === 0 ? -0.06 : at === 1 ? 0.08 : 0);
  const TT = frame([cx, by - 0.1 * U], slump, U * 1.3);
  const tor = [TT(-0.14, 0.0), TT(-0.22, -0.32), TT(-0.3, -0.58), TT(-0.18, -0.72), TT(0.18, -0.72), TT(0.3, -0.58), TT(0.22, -0.32), TT(0.14, 0.0)];
  blob(c, tor, M.flesh, 'v', true, 0.3);
  for (let j = 0; j < 4; j++) blob(c, [TT(-0.1 + j * 0.008, -0.08 - j * 0.075), TT(0.1 - j * 0.008, -0.08 - j * 0.075), TT(0.085, -0.03 - j * 0.075), TT(0, -0.015 - j * 0.075), TT(-0.085, -0.03 - j * 0.075)], M.carap, 'r', true, 0.3);
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) curveLine(c, [TT(s * 0.11, -0.42 - j * 0.06), TT(s * 0.2, -0.44 - j * 0.06), TT(s * 0.26, -0.4 - j * 0.06)], 0.01 * U, M.carap.base);
  blob(c, [TT(-0.28, -0.72), TT(0, -0.66), TT(0.28, -0.72), TT(0.24, -0.5), TT(0, -0.45), TT(-0.24, -0.5)], M.chit, 'r', true, 0.35);
  if (vi > 0.1) { G.glow = true; for (let j = 0; j < 4; j++) line(G.e, [TT(-0.1 + j * 0.07, -0.45), TT(-0.08 + j * 0.05, -0.12)], 0.006 * U, `rgba(120,255,60,${0.35 * vi})`); }
  // arms: upper pair = great scythe claws, lower pair = grasping hands
  const raise = at === 0 ? 1 : at === 1 ? 0.4 : P.pain ? 0.7 : 0.15 + 0.05 * Math.sin(ph);
  for (const s of [-1, 1]) {
    const sh = TT(s * 0.27, -0.66), el = TT(s * (0.55 - raise * 0.05), -0.62 - raise * 0.35), wr = TT(s * (0.62 - raise * 0.25), -0.25 - raise * 0.75);
    limb(c, sh, 0.06 * U, el, 0.045 * U, M.chit); limb(c, el, 0.045 * U, wr, 0.035 * U, M.chitL);
    ball(c, el[0], el[1], 0.05 * U, 0.045 * U, M.carap, 0, 0.3);
    const ca = raise > 0.5 ? -PI / 2 + s * 0.5 : PI / 2 - s * 0.7;
    const pts = horn(c, wr, ca, 0.5 * U, 0.08 * U, raise > 0.5 ? -s * 1.4 : s * 1.3, M.bone, false);
    for (let j = 2; j < 10; j += 2) horn(c, pts[j], Math.atan2(pts[j + 1][1] - pts[j][1], pts[j + 1][0] - pts[j][0]) - s * 1.3, 0.04 * U, 0.015 * U, 0, M.fang, false);
    const sh2 = TT(s * 0.2, -0.38), hand = at === 1 ? TT(s * 0.12, -0.15) : TT(s * 0.3, -0.12 + 0.03 * Math.sin(ph + s));
    const el2 = ik(sh2, hand, 0.22 * U, 0.22 * U, s, 0.8);
    limb(c, sh2, 0.035 * U, el2, 0.03 * U, M.flesh); limb(c, el2, 0.03 * U, hand, 0.025 * U, M.flesh);
    claws(c, hand, Math.atan2(hand[1] - el2[1], hand[0] - el2[0]), 4, 0.06 * U, 0.014 * U, M.fang, 0.6);
  }
  // head with crown of horns
  const HH = frame(TT(0, -0.84), slump * 1.4 + (P.head || 0), U * 2.1);
  limb(c, TT(0, -0.7), 0.06 * U, HH(0, 0.05), 0.05 * U, M.flesh);
  for (let j = 0; j < 7; j++) { const a = -PI / 2 + (j - 3) * 0.32; horn(c, HH((j - 3) * 0.035, -0.08), a, (0.26 - Math.abs(j - 3) * 0.04) * U, 0.045 * U, (j - 3) * 0.18, M.carap); }
  blob(c, [HH(-0.1, -0.06), HH(0, -0.12), HH(0.1, -0.06), HH(0.1, 0.04), HH(0.05, 0.12), HH(0, 0.15), HH(-0.05, 0.12), HH(-0.1, 0.04)], M.chitL, 'r', true, 0.3);
  const open = at === 1 ? 1 : at === 0 ? 0.6 : P.pain ? 0.7 : 0.15;
  for (const s of [-1, 1]) horn(c, HH(s * 0.04, 0.1), PI / 2 + s * (0.3 + open * 0.5), 0.12 * U, 0.03 * U, -s * 1.6, M.fang, false);
  c.fillStyle = '#100404'; c.beginPath(); c.ellipse(...HH(0, 0.1), 0.03 * U, (0.01 + open * 0.03) * U, 0, 0, TAU); c.fill();
  const eyes = [[-0.04, -0.01, 0.018], [0.04, -0.01, 0.018], [-0.07, -0.04, 0.011], [0.07, -0.04, 0.011], [-0.025, -0.055, 0.01], [0.025, -0.055, 0.01]];
  for (const [x, y, r] of eyes) { const p = HH(x, y); c.fillStyle = '#060204'; c.beginPath(); c.arc(p[0], p[1], r * U * 1.3, 0, TAU); c.fill(); if (vi > 0.2) eyeGlow(G, p[0], p[1], r * U, r * U * 0.8, [255, 50, 40], 0, vi); }
  if (at === 1) { const m = HH(0, 0.12), pts = [m, [m[0] + 0.02 * U, m[1] + 0.12 * U], [m[0] - 0.02 * U, m[1] + 0.25 * U]]; glowShape(G, (k) => strandPath(k, pts, 0.04 * U, 0.1 * U), [140, 255, 40], 0.02 * U, 1); orb(G, pts[2][0], pts[2][1], 0.08 * U, [150, 255, 60]); burst(G, pts[2][0], pts[2][1], 0.18 * U, [130, 255, 40], 71, 9, false); droplets(c, { blood: [150, 255, 60] }, pts[2][0], pts[2][1], U, 72, 16, 0.2); }
  if (at === 0) glow(G, ...HH(0, 0.1), 0.03 * U, [140, 255, 60], 0.9, true);
}
DEFS.boss_queen = { size: 512, world: 2.8, h: 2.3, blood: [90, 170, 30], poolGlow: true, corpseGlow: 0.3, rim: [255, 170, 160], dir: 1, death: 'sink', pool: 1.6, draw: drawQueen,
  pose: (a, i) => { const P = stdPose(a, i, { bob: 0.015 }); P.sway *= 0.6; P.lean = 0; if (a === 'pain') P.head = -0.3; if (a === 'death') P.head = 0.4; return P; } };

// ---------------------------------------------------------------- 17 The Archlich
const LI = {
  robe: mat('#2a1838', { tex: 'blotch', texA: 0.55, cool: '#04020e', warm: '#e0d0ff' }), robeD: mat('#140a1e', { tex: 'blotch', texA: 0.5 }),
  gold: mat('#b08a36', { spec: 0.9, tex: 'scratch', texA: 0.3 }), bone: mat('#d8d0bc', { spec: 0.45, tex: 'crack', texA: 0.35, tex2: 'blotch', tex2A: 0.35 }),
  iron: mat('#3a3a44', { spec: 0.8, tex: 'scratch', texA: 0.4 }), trim: mat('#5a3a70', { spec: 0.4, tex: 'scales', texA: 0.3 }),
};
function fireSkull(G, x, y, r, seed, col = [255, 140, 40], inten = 1, flame = true) {
  const c = G.c, M = LI;
  if (flame) flames(G, x, y + r * 0.2, r * 2.0, r * 3.6, 7, seed, col[1] > 200 ? [[30, 160, 200], [80, 220, 255], [210, 250, 255]] : [[200, 40, 10], [255, 130, 30], [255, 230, 140]], 0.9 * inten, true);
  ball(c, x, y - r * 0.1, r, r * 0.95, M.bone, 0, 0.2);
  blob(c, [[x - r * 0.8, y + r * 0.1], [x + r * 0.8, y + r * 0.1], [x + r * 0.55, y + r * 0.85], [x - r * 0.55, y + r * 0.85]], M.bone, 'r', true);
  for (const s of [-1, 1]) { c.fillStyle = '#080404'; c.beginPath(); c.ellipse(x + s * r * 0.38, y + r * 0.05, r * 0.3, r * 0.26, s * 0.2, 0, TAU); c.fill(); glow(G, x + s * r * 0.38, y + r * 0.08, r * 0.14, col, inten, true, 3); }
  c.fillStyle = '#100808'; c.beginPath(); c.moveTo(x, y + r * 0.3); c.lineTo(x - r * 0.12, y + r * 0.52); c.lineTo(x + r * 0.12, y + r * 0.52); c.fill();
  teeth(c, x - r * 0.45, x + r * 0.45, y + r * 0.66, r * 0.22, 6, false, '#e8e0c8');
}
function drawLich(G, P) {
  const { c, U, gy } = G, M = LI, at = P.atk, ph = P.ph || 0, dead = P.dead || 0, vi = 1 - dead;
  const cx = G.cx + (P.sway || 0) * U, bob = Math.sin(ph) * 0.03 + (P.bob || 0);
  const base = gy - (0.3 + bob) * U; const F = (x, y) => [cx + x * U, base - y * U];
  const ch = F(0, 1.45), tilt = (P.head || 0) + (P.pain ? -0.2 : 0);
  const runeI = (at === 0 ? 1 : at === 1 ? 0.9 : 0.55) * vi;
  // arcane rune ring behind
  if (runeI > 0.05) {
    G.glow = true; const rc = F(0, 1.45), R = 0.95 * U;
    for (const [k, a] of [[G.c, 0.35], [G.e, 1]]) {
      k.save(); k.globalAlpha = a * runeI; k.strokeStyle = 'rgba(90,230,255,0.9)'; k.lineWidth = 0.012 * U; k.beginPath(); k.arc(rc[0], rc[1], R, 0, TAU); k.stroke(); k.lineWidth = 0.006 * U; k.beginPath(); k.arc(rc[0], rc[1], R * 0.88, 0, TAU); k.stroke();
      for (let j = 0; j < 18; j++) { const a2 = (j / 18) * TAU + ph * 0.15, p = [rc[0] + Math.cos(a2) * R * 0.94, rc[1] + Math.sin(a2) * R * 0.94]; k.save(); k.translate(p[0], p[1]); k.rotate(a2 + PI / 2); k.beginPath(); const g = j % 4; if (g === 0) { k.moveTo(-0.02 * U, 0.02 * U); k.lineTo(0, -0.025 * U); k.lineTo(0.02 * U, 0.02 * U); } else if (g === 1) { k.moveTo(0, -0.025 * U); k.lineTo(0, 0.025 * U); k.moveTo(-0.015 * U, -0.01 * U); k.lineTo(0.015 * U, 0.01 * U); } else if (g === 2) { k.arc(0, 0, 0.016 * U, 0, PI * 1.5); } else { k.moveTo(-0.018 * U, -0.02 * U); k.lineTo(0.018 * U, -0.02 * U); k.lineTo(-0.018 * U, 0.02 * U); k.lineTo(0.018 * U, 0.02 * U); } k.stroke(); k.restore(); }
      for (let j = 0; j < 6; j++) { const a2 = (j / 6) * TAU - ph * 0.1; k.beginPath(); k.moveTo(rc[0] + Math.cos(a2) * R * 0.88, rc[1] + Math.sin(a2) * R * 0.88); k.lineTo(rc[0] + Math.cos(a2 + TAU / 3) * R * 0.88, rc[1] + Math.sin(a2 + TAU / 3) * R * 0.88); k.stroke(); }
      k.restore();
    }
  }
  // orbiting skull-fire orbs: back ones first
  const orbs = []; for (let j = 0; j < 4; j++) { const a = ph * 0.5 + (j / 4) * TAU + (at === 0 ? 0.3 : 0); const rr = at === 0 ? 0.6 : 0.8; orbs.push({ x: Math.cos(a) * rr, y: 1.35 + Math.sin(a * 2 + j) * 0.12 - (at === 0 ? 0.15 : 0), z: Math.sin(a), j }); }
  const drawOrb = (o) => { const s = 1 + o.z * 0.18; fireSkull(G, ...F(o.x, o.y), 0.075 * U * s, 300 + o.j * 7 + (P.i || 0), [120, 230, 255], vi * (0.75 + 0.25 * s), vi > 0.3); };
  for (const o of orbs) if (o.z < 0 && vi > 0.3) drawOrb(o);
  // robe: back drape, wide flowing body with tattered hem
  const back = [F(-0.32, 1.6), F(0.32, 1.6), F(0.62, 0.8), F(0.72, 0.15), ...hemPts(F, 0.74, -0.74, 0.04, 16, 0.1, G.rng, ph), F(-0.72, 0.15), F(-0.62, 0.8)];
  blob(c, back, M.robeD, 'd', true);
  cut(G, (k) => smoothPath(k, back));
  const front = [F(-0.25, 1.5), F(0.25, 1.5), F(0.42, 0.9), F(0.55, 0.2), ...hemPts(F, 0.56, -0.56, 0.1, 12, 0.08, G.rng, ph + 1), F(-0.55, 0.2), F(-0.42, 0.9)];
  blob(c, front, M.robe, 'v', true);
  folds(c, [F(-0.2, 1.2), F(-0.08, 1.1), F(0.08, 1.1), F(0.2, 1.2)], [F(-0.45, 0.15), F(-0.15, 0.1), F(0.15, 0.1), F(0.45, 0.15)], 0.02 * U, 'rgba(4,0,10,0.5)', 'rgba(220,190,255,0.1)');
  // embroidered gold bands
  for (const s of [-1, 1]) { const pts = [F(s * 0.09, 1.45), F(s * 0.11, 0.8), F(s * 0.14, 0.12)]; curveLine(c, pts, 0.05 * U, M.gold.sh); curveLine(c, pts, 0.035 * U, M.gold.base); curveLine(c, pts.map((p) => [p[0] - 0.006 * U, p[1]]), 0.008 * U, M.gold.hi); for (let j = 0; j < 6; j++) { const p = lp(pts[0], pts[2], 0.08 + j * 0.16); ball(c, p[0], p[1], 0.016 * U, 0.016 * U, M.trim, 0, 0); if (vi > 0.2) glow(G, p[0], p[1], 0.008 * U, [110, 230, 255], 0.7 * vi, true); } }
  curveLine(c, hemPts(F, 0.54, -0.54, 0.14, 12, 0.0, mulberry(5), 0), 0.03 * U, M.gold.base);
  // ribcage beneath torn chest
  const rib = [F(-0.12, 1.42), F(0.12, 1.42), F(0.13, 1.18), F(0, 1.1), F(-0.13, 1.18)];
  smoothPath(c, rib); c.fillStyle = '#06030a'; c.fill();
  for (let j = 0; j < 4; j++) for (const s of [-1, 1]) curveLine(c, [F(s * 0.01, 1.38 - j * 0.06), F(s * 0.08, 1.4 - j * 0.06), F(s * 0.11, 1.35 - j * 0.06)], 0.016 * U, M.bone.base);
  if (vi > 0.1) glow(G, ...F(0, 1.27), 0.05 * U, [110, 230, 255], 0.9 * vi, true, 2.6);
  // mantle with spiked high collar
  for (let j = 0; j < 7; j++) { const a = -PI / 2 + (j - 3) * 0.33; horn(c, F((j - 3) * 0.07, 1.62), a, (0.25 - Math.abs(j - 3) * 0.03) * U, 0.05 * U, (j - 3) * 0.08, M.robeD, false); }
  blob(c, [F(-0.3, 1.5), F(-0.2, 1.62), F(0.2, 1.62), F(0.3, 1.5), F(0, 1.4)], M.trim, 'r', true, 0.4);
  for (const s of [-1, 1]) {
    for (let j = 0; j < 3; j++) horn(c, F(s * (0.3 + j * 0.07), 1.58 - j * 0.03), -PI / 2 + s * (0.5 + j * 0.25), (0.22 - j * 0.04) * U, 0.05 * U, s * 0.3, M.bone, true);
    ball(c, ...F(s * 0.36, 1.5), 0.17 * U, 0.11 * U, M.iron, s * 0.3, 0.4);
    curveLine(c, [F(s * 0.22, 1.45), F(s * 0.38, 1.42), F(s * 0.5, 1.48)], 0.018 * U, M.gold.base);
    fireSkull(G, ...F(s * 0.38, 1.53), 0.055 * U, 3, [120, 230, 255], vi * 0.6, false);
  }
  // arms
  const hands = at === 0 ? [[-0.55, 1.85], [0.55, 1.85]] : at === 1 ? [[-0.45, 1.2], [0.15, 1.2]] : at === 2 ? [[-0.45, 1.0], [0.4, 1.05]] : P.pain ? [[-0.55, 1.5], [0.5, 1.6]] : [[-0.42, 0.95 + bob * 0.5], [0.42, 1.05 - bob * 0.5]];
  const staffTop = at === 0 ? F(-0.62, 2.35) : F(hands[0][0] - 0.04, hands[0][1] + 0.85);
  { const hb = F(...hands[0]); const bot = [hb[0] + (hb[0] - staffTop[0]) * 0.8, hb[1] + (hb[1] - staffTop[1]) * 0.8]; limb(c, bot, 0.02 * U, staffTop, 0.024 * U, M.iron, 0.3);
    for (let j = 0; j < 4; j++) { const a = -PI / 2 + (j - 1.5) * 0.6; horn(c, staffTop, a, 0.16 * U, 0.025 * U, (j < 2 ? 1 : -1) * 1.8, M.gold, false); }
    orb(G, staffTop[0], staffTop[1] - 0.08 * U, 0.06 * U * (at === 0 ? 1.3 : 1), [120, 235, 255]); }
  for (const [k, s] of [[0, -1], [1, 1]]) {
    const sh = F(s * 0.32, 1.48), ha = F(...hands[k]), el = ik(sh, ha, 0.38 * U, 0.38 * U, s, 0.8, at === 0);
    sleeve(c, { sh, el, ha: lp(el, ha, 0.7) }, 0.13 * U, 0.2 * U, M.robe, G.rng, ph);
    curveLine(c, [lp(el, ha, 0.45), lp(el, ha, 0.55)], 0.03 * U, M.gold.base);
    limb(c, lp(el, ha, 0.55), 0.016 * U, ha, 0.014 * U, M.bone, 0.2); ball(c, ha[0], ha[1], 0.035 * U, 0.03 * U, M.bone, 0, 0.3);
    for (let j = 0; j < 4; j++) { const a = (s > 0 ? -0.3 : PI + 0.3) + (j - 1.5) * 0.35 * s + (at === 0 ? -s * 1.2 : 0); limb(c, ha, 0.009 * U, [ha[0] + Math.cos(a) * 0.08 * U, ha[1] + Math.sin(a) * 0.08 * U], 0.006 * U, M.bone, 0.1); }
    for (let j = 0; j < 2; j++) ball(c, ha[0] + s * 0.01 * U, ha[1] + 0.02 * U + j * 0.015 * U, 0.01 * U, 0.008 * U, M.gold, 0, 0);
    if (k === 1 && (at === 0 || at === 1)) { orb(G, ha[0] + s * 0.03 * U, ha[1] - 0.06 * U, (at === 1 ? 0.12 : 0.07) * U, [130, 240, 255]); if (at === 1) for (let j = 0; j < 7; j++) { const a = (j / 7) * TAU; bolt(G, [ha[0], ha[1] - 0.06 * U], [ha[0] + Math.cos(a) * 0.35 * U, ha[1] - 0.06 * U + Math.sin(a) * 0.3 * U], 500 + j, [140, 230, 255], 0.012 * U); } }
  }
  // skull + crown
  const H = frame(F(0, 1.78), tilt, U * 1.3);
  ball(c, ...H(0, -0.02), 0.14 * U, 0.14 * U, M.bone, tilt, 0.3);
  blob(c, [H(-0.12, 0.02), H(0.12, 0.02), H(0.09, 0.12), H(0.04, 0.16), H(-0.04, 0.16), H(-0.09, 0.12)], M.bone, 'r', true);
  { const a = H(-0.07, 0.11), b = H(0.07, 0.11); teeth(c, a[0], b[0], a[1], 0.035 * U, 9, false, '#ece4cc'); }
  polyPath(c, [H(0, 0.05), H(-0.022, 0.09), H(0.022, 0.09)]); c.fillStyle = '#0a0606'; c.fill();
  for (const s of [-1, 1]) { const e = H(s * 0.052, 0.0); c.fillStyle = '#040206'; c.beginPath(); c.ellipse(e[0], e[1], 0.042 * U, 0.036 * U, s * 0.15, 0, TAU); c.fill(); if (vi > 0.2) eyeGlow(G, e[0], e[1] + 0.004 * U, 0.016 * U, 0.016 * U, [120, 240, 255], 0, vi); }
  const cr = [H(-0.15, -0.06), H(0.15, -0.06), H(0.16, -0.12), H(-0.16, -0.12)];
  blob(c, cr, M.gold, 'v', false, 0.3);
  for (let j = 0; j < 7; j++) { const x = (j - 3) * 0.05, ht = 0.12 + (j % 2 ? 0 : 0.08) + (j === 3 ? 0.08 : 0); const sp = [H(x - 0.025, -0.11), H(x, -0.11 - ht), H(x + 0.025, -0.11)]; polyPath(c, sp); shadeFill(c, M.gold, bbox(sp), 'r'); }
  for (let j = 0; j < 3; j++) { const p = H((j - 1) * 0.1, -0.09); ball(c, p[0], p[1], 0.018 * U, 0.018 * U, mat('#2a8aa8', { spec: 0.9 }), 0, 0); if (vi > 0.2) glow(G, p[0], p[1], 0.012 * U, [110, 230, 255], 0.9 * vi, true); }
  for (const o of orbs) if (o.z >= 0 && vi > 0.3) drawOrb(o);
}
DEFS.boss_lich = { size: 512, world: 2.6, h: 2.25, float: 0.3, blood: [70, 40, 96], rim: [170, 220, 255], rimA: 0.55, dir: 1, death: 'drop', pool: 1.3, draw: drawLich,
  pose: (a, i) => { const P = stdPose(a, i); P.lean = 0; P.ph = a === 'walk' ? i * PI / 2 : a === 'idle' ? i * 1.6 : a === 'attack' ? 1 + i * 0.4 : P.ph; P.sway = a === 'walk' ? [0, 0.02, 0, -0.02][i] : 0; P.bob = 0; if (a === 'death') P.head = 0.4; return P; } };

// ---------------------------------------------------------------- 18 Doomstein
const DO = {
  iron: mat('#2c2c31', { spec: 0.85, tex: 'scratch', texA: 0.5, tex2: 'blotch', tex2A: 0.3, cool: '#06060e', warm: '#ffe4c8' }), ironD: mat('#1a1a1e', { spec: 0.7, tex: 'scratch', texA: 0.4 }),
  mask: mat('#7a7c82', { spec: 0.9, tex: 'scratch', texA: 0.45, tex2: 'rust', tex2A: 0.3 }), crimson: mat('#701414', { tex: 'blotch', texA: 0.55, cool: '#140010' }),
  gold: mat('#a87e34', { spec: 0.9, tex: 'scratch', texA: 0.3 }), horn: mat('#2a2420', { spec: 0.5, tex: 'crack', texA: 0.45, warm: '#ffd8b0' }),
  flesh: mat('#5a2420', { tex: 'flesh', texA: 0.6, bulge: 0.25 }), bone: mat('#cfc2a2', { spec: 0.4, tex: 'blotch', texA: 0.35 }), mail: mat('#3a3a40', { tex: 'scales', texA: 0.7, spec: 0.5 }),
  copper: mat('#8a4a28', { spec: 0.85, tex: 'scratch', texA: 0.3 }),
};
const B_DO = { hip: 1.2, hipW: 0.2, stance: 0.08, torso: 0.85, shW: 0.47, shDrop: 0.1, neck: 0.04, headR: 0.17, thigh: 0.62, shin: 0.6, uarm: 0.5, farm: 0.48, ankle: 0.1, kneeOut: 0.5 };
function warBanner(G, top, w, len, ph, seed, M, U) {
  const c = G.c, r = mulberry(seed);
  const pts = [[top[0] - w / 2, top[1]], [top[0] + w / 2, top[1]]];
  const n = 7; for (let j = 0; j <= n; j++) { const t = j / n, x = top[0] + w / 2 - w * t + Math.sin(ph + t * 4) * 0.02 * U; pts.push([x, top[1] + len * (0.75 + 0.25 * r()) + (j % 2 ? 0.08 * U : 0) + Math.sin(ph * 1.3 + j) * 0.02 * U]); }
  const wave = pts.map((p, i) => (i < 2 ? p : [p[0] + Math.sin(ph + (p[1] - top[1]) / len * 3) * 0.03 * U, p[1]]));
  blob(c, wave, M.crimson, 'd', false, 0.3);
  folds(c, [[top[0] - w * 0.25, top[1] + 0.02 * U], [top[0] + w * 0.2, top[1] + 0.02 * U]], [[top[0] - w * 0.3, top[1] + len * 0.8], [top[0] + w * 0.25, top[1] + len * 0.75]], 0.012 * U, 'rgba(10,0,4,0.5)', 'rgba(255,160,140,0.1)');
  const sc = [top[0], top[1] + len * 0.38];
  c.fillStyle = '#0c0606'; c.beginPath(); c.arc(sc[0], sc[1], w * 0.28, 0, TAU); c.fill();
  c.fillStyle = M.gold.base; c.beginPath(); c.arc(sc[0], sc[1], w * 0.2, 0, TAU); c.fill(); c.fillStyle = '#0c0606'; c.beginPath(); c.arc(sc[0], sc[1], w * 0.14, 0, TAU); c.fill();
  for (let j = 0; j < 3; j++) { const a = -PI / 2 + (j - 1) * 0.7; polyPath(c, [[sc[0] + Math.cos(a - 0.2) * w * 0.18, sc[1] + Math.sin(a - 0.2) * w * 0.18], [sc[0] + Math.cos(a) * w * 0.42, sc[1] + Math.sin(a) * w * 0.42], [sc[0] + Math.cos(a + 0.2) * w * 0.18, sc[1] + Math.sin(a + 0.2) * w * 0.18]]); c.fillStyle = M.gold.base; c.fill(); }
  line(c, [[top[0] - w / 2, top[1] + 0.02 * U], [top[0] + w / 2, top[1] + 0.02 * U]], 0.025 * U, M.gold.base);
}
function drawDoom(G, P) {
  const { c, U } = G, M = DO, J = rig(G, P, B_DO), T = J.T, V = J.Pv, h = J.Hd, at = P.atk, ph = P.ph || 0, dead = P.dead || 0, vi = 1 - dead;
  const core = (at === 0 ? 1.3 : at === 1 ? 1.5 : 1) * vi;
  // wings of smoke and embers
  for (const s of [-1, 1]) {
    const root = T(s * 0.3, 0.05);
    for (let j = 0; j < 5; j++) {
      const a = (s < 0 ? PI : 0) - s * (1.0 - j * 0.32) + Math.sin(ph + j) * 0.05 * s - s * (at === 0 ? 0.15 : 0), len = (1.25 - j * 0.12) * U;
      const pts = curve(root, a, len, s * (0.9 - j * 0.1), 10, 0.03, ph + j);
      strandPath(c, pts, 0.34 * U, 0.02 * U);
      const tp = pts[pts.length - 1], g = c.createLinearGradient(root[0], root[1], tp[0], tp[1]);
      g.addColorStop(0, 'rgba(26,20,20,0.95)'); g.addColorStop(0.6, 'rgba(40,32,30,0.8)'); g.addColorStop(1, 'rgba(60,50,46,0)');
      c.fillStyle = g; c.fill();
      if (vi > 0.2) { const r2 = mulberry(800 + j * 3 + s + (P.i || 0)); for (let k = 0; k < 5; k++) { const p = pts[4 + ((r2() * 6) | 0)]; glow(G, p[0] + (r2() - 0.5) * 0.1 * U, p[1] + (r2() - 0.5) * 0.1 * U, 0.008 * U, [255, 120, 30], 0.9 * vi, true, 2.5); } }
    }
    smoke(c, root[0] + s * 0.3 * U, root[1] - 0.4 * U, 0.35 * U, 900 + s + (P.i || 0), [36, 30, 30], 0.55);
  }
  // war banners on back poles
  for (const s of [-1, 1]) {
    const a = T(s * 0.22, 0.1), b = T(s * 0.46, -1.06); limb(c, a, 0.025 * U, b, 0.022 * U, M.ironD, 0.2);
    limb(c, [b[0] - 0.17 * U, b[1] + 0.05 * U], 0.018 * U, [b[0] + 0.17 * U, b[1] + 0.05 * U], 0.018 * U, M.iron, 0.2);
    horn(c, b, -PI / 2 + s * 0.15, 0.12 * U, 0.03 * U, 0, M.iron, false);
    warBanner(G, [b[0], b[1] + 0.06 * U], 0.3 * U, 0.58 * U, ph + s, 40 + s, M, U);
  }
  // legs
  for (const L of [J.L, J.R]) {
    limb(c, L.hip, 0.21 * U, L.knee, 0.16 * U, M.flesh); limb(c, lp(L.hip, L.knee, 0.15), 0.205 * U, lp(L.hip, L.knee, 0.85), 0.16 * U, M.iron, 0.3);
    limb(c, L.knee, 0.15 * U, L.foot, 0.12 * U, M.iron);
    ball(c, L.knee[0], L.knee[1], 0.15 * U, 0.135 * U, M.ironD, 0, 0.3);
    horn(c, [L.knee[0], L.knee[1] - 0.04 * U], -PI / 2 + L.s * 0.25, 0.16 * U, 0.06 * U, L.s * 0.2, M.horn);
    for (let j = 0; j < 3; j++) curveLine(c, [lp(L.knee, L.foot, 0.3 + j * 0.2).map((v, i) => v + (i ? 0 : -0.08 * U)), lp(L.knee, L.foot, 0.32 + j * 0.2), lp(L.knee, L.foot, 0.3 + j * 0.2).map((v, i) => v + (i ? 0 : 0.08 * U))], 0.012 * U, 'rgba(0,0,0,0.5)');
    const f = L.foot; blob(c, [[f[0] - 0.17 * U, f[1] + 0.1 * U], [f[0] - 0.14 * U, f[1] - 0.06 * U], [f[0] + 0.14 * U, f[1] - 0.06 * U], [f[0] + 0.17 * U, f[1] + 0.1 * U]], M.ironD, 'v', false, 0.3);
    claws(c, [f[0], f[1] + 0.07 * U], PI / 2, 3, 0.07 * U, 0.035 * U, M.horn, 0.7);
  }
  // war skirt: mail + tattered crimson strips + trophy skulls
  blob(c, [V(-0.28, -0.1), V(0.28, -0.1), V(0.34, 0.3), V(-0.34, 0.3)], M.mail, 'v', false, 0.4);
  for (let j = 0; j < 6; j++) { const x = -0.25 + j * 0.1, pts = curve(V(x, -0.08), PI / 2 + Math.sin(ph + j) * 0.08, (0.45 + (j % 3) * 0.08) * U, Math.sin(ph * 0.7 + j) * 0.3, 6); const o = strandPath(c, pts, 0.11 * U, 0.05 * U); shadeFill(c, j % 2 ? M.crimson : M.ironD, bbox(o), 'd'); }
  blob(c, [V(-0.3, -0.16), V(0.3, -0.16), V(0.3, -0.06), V(-0.3, -0.06)], M.iron, 'v', false, 0.3);
  for (let j = 0; j < 3; j++) { const p = V(-0.18 + j * 0.18, 0.0); line(c, [V(-0.18 + j * 0.18, -0.08), p], 0.008 * U, '#2a2020'); fireSkull(G, p[0], p[1] + 0.05 * U, 0.05 * U, 7 + j, [255, 120, 30], 0, false); }
  // torso: breastplate with burning core
  const bp = [T(-0.5, -0.02), T(-0.2, -0.12), T(0.2, -0.12), T(0.5, -0.02), T(0.44, 0.45), V(0.3, -0.14), V(0, -0.1), V(-0.3, -0.14), T(-0.44, 0.45)];
  blob(c, bp, M.iron, 'v', true, 0.3);
  for (let j = 0; j < 3; j++) blob(c, [T(-0.3 + j * 0.02, 0.5 + j * 0.1), T(0.3 - j * 0.02, 0.5 + j * 0.1), T(0.28 - j * 0.02, 0.58 + j * 0.1), T(-0.28 + j * 0.02, 0.58 + j * 0.1)], j % 2 ? M.ironD : M.iron, 'v', false, 0.35);
  for (const s of [-1, 1]) { curveLine(c, [T(s * 0.08, 0.0), T(s * 0.32, 0.05), T(s * 0.42, 0.25)], 0.016 * U, M.gold.base); curveLine(c, [T(s * 0.08, -0.004), T(s * 0.32, 0.046)], 0.005 * U, M.gold.hi); }
  const cc = T(0, 0.3), cr = 0.14 * U;
  c.fillStyle = '#100202'; c.beginPath(); c.arc(cc[0], cc[1], cr * 1.15, 0, TAU); c.fill();
  if (vi > 0.05) {
    G.glow = true;
    for (const k of [G.e, G.c]) { const g = k.createRadialGradient(cc[0], cc[1], 0, cc[0], cc[1], cr); g.addColorStop(0, `rgba(255,255,220,${Math.min(1, core)})`); g.addColorStop(0.35, `rgba(255,190,60,${Math.min(1, core)})`); g.addColorStop(0.8, `rgba(230,70,10,${0.9 * vi})`); g.addColorStop(1, 'rgba(120,20,0,0.9)'); k.fillStyle = g; k.beginPath(); k.arc(cc[0], cc[1], cr, 0, TAU); k.fill(); }
    glow(G, cc[0], cc[1], cr * 1.1, [255, 140, 30], 0.6 * core, false, 2.4);
    lavaVeins(G, ...T(-0.4, 0.05), ...T(0.4, 0.62), 7, 333, 0.85 * vi);
  }
  for (let j = 0; j < 8; j++) { const a = (j / 8) * TAU + 0.2; horn(c, [cc[0] + Math.cos(a) * cr * 1.15, cc[1] + Math.sin(a) * cr * 1.15], a, 0.06 * U, 0.03 * U, 0, M.ironD, false); }
  c.strokeStyle = M.gold.base; c.lineWidth = 0.02 * U; c.beginPath(); c.arc(cc[0], cc[1], cr * 1.12, 0, TAU); c.stroke();
  // head: iron helm, mask, great horns
  const H = h;
  scaled(G, J.nk, 1.28, () => {
  for (const s of [-1, 1]) { horn(c, H(s * 0.13, -0.07), -PI / 2 + s * 1.5, 0.66 * U, 0.17 * U, -s * 2.5, M.horn); }
  for (let j = -2; j <= 2; j++) horn(c, H(j * 0.05, -0.15), -PI / 2 + j * 0.2, (0.2 - Math.abs(j) * 0.04) * U, 0.04 * U, 0, M.ironD, false);
  ball(c, ...H(0, -0.04), 0.17 * U, 0.15 * U, M.iron, J.ht, 0.4);
  const mk = [H(-0.14, -0.06), H(0, -0.09), H(0.14, -0.06), H(0.15, 0.05), H(0.1, 0.15), H(0.04, 0.2), H(-0.04, 0.2), H(-0.1, 0.15), H(-0.15, 0.05)];
  blob(c, mk, M.mask, 'r', false, 0.4);
  line(c, [H(0, -0.09), H(0, 0.2)], 0.01 * U, 'rgba(0,0,0,0.4)'); line(c, [H(-0.004, -0.085), H(-0.004, 0.19)], 0.005 * U, 'rgba(255,255,255,0.3)');
  for (const s of [-1, 1]) {
    const eye = [H(s * 0.035, -0.015), H(s * 0.12, -0.035), H(s * 0.11, -0.005), H(s * 0.04, 0.005)];
    polyPath(c, eye); c.fillStyle = '#060202'; c.fill();
    if (vi > 0.1) glowShape(G, (k) => polyPath(k, eye.map((p, i) => [p[0] - s * (i % 3 === 0 ? 0.004 : -0.004) * U, p[1]])), [255, 200, 60], 0.016 * U, vi);
    line(c, [H(s * 0.06, 0.04), H(s * 0.12, 0.1)], 0.008 * U, 'rgba(0,0,0,0.45)');
  }
  polyPath(c, [H(-0.07, 0.1), H(0.07, 0.1), H(0.05, 0.17), H(-0.05, 0.17)]); c.fillStyle = '#140404'; c.fill();
  for (let j = 0; j < 6; j++) line(c, [H(-0.055 + j * 0.022, 0.1), H(-0.045 + j * 0.018, 0.17)], 0.008 * U, M.ironD.base);
  if (vi > 0.1) glow(G, ...H(0, 0.135), 0.04 * U, [255, 90, 20], 0.5 * core, false, 2);
  });
  // arms
  const aim = at >= 0;
  const aL = aim ? arm(J, -1, { to: [-0.2, 0.3], f2: 0.5 }) : P.pain ? arm(J, -1, { to: [-0.75, 0.35] }) : J.aL, aR = J.aR;
  for (const A of [aL, aR]) {
    limb(c, A.sh, 0.13 * U, A.el, 0.115 * U, M.flesh); limb(c, lp(A.sh, A.el, 0.2), 0.13 * U, lp(A.sh, A.el, 0.85), 0.115 * U, M.iron, 0.3);
    ball(c, A.el[0], A.el[1], 0.11 * U, 0.1 * U, M.ironD, 0, 0.3);
  }
  // right: clawed gauntlet
  limb(c, aR.el, 0.11 * U, aR.ha, 0.1 * U, M.iron); ball(c, aR.ha[0], aR.ha[1] + 0.03 * U, 0.11 * U, 0.1 * U, M.ironD, 0, 0.3);
  claws(c, [aR.ha[0], aR.ha[1] + 0.06 * U], PI / 2 - 0.2, 4, 0.16 * U, 0.04 * U, M.horn, 0.8);
  // left: mechanical arm cannon
  if (!aim) {
    const a = aL.el, b = lp(aL.el, aL.ha, 1.25);
    limb(c, a, 0.15 * U, b, 0.13 * U, M.iron, 0.4);
    for (let j = 0; j < 4; j++) { const p = lp(a, b, 0.15 + j * 0.22), d = Math.atan2(b[1] - a[1], b[0] - a[0]); limb(c, [p[0] - Math.sin(d) * 0.15 * U, p[1] + Math.cos(d) * 0.15 * U], 0.025 * U, [p[0] + Math.sin(d) * 0.15 * U, p[1] - Math.cos(d) * 0.15 * U], 0.025 * U, M.copper, 0.3); }
    limb(c, lp(a, b, 0.05), 0.02 * U, lp(a, b, 0.9), 0.02 * U, M.copper, 0.2);
    if (vi > 0.2) for (let j = 0; j < 3; j++) { const p = lp(a, b, 0.25 + j * 0.22); glow(G, p[0] + 0.07 * U, p[1], 0.025 * U, [255, 110, 30], 0.7 * vi, true); }
    ball(c, b[0], b[1], 0.13 * U, 0.08 * U, M.ironD, Math.atan2(b[1] - a[1], b[0] - a[0]) + PI / 2, 0.3);
    c.fillStyle = '#080202'; c.beginPath(); c.ellipse(b[0], b[1] + 0.01 * U, 0.08 * U, 0.04 * U, 0, 0, TAU); c.fill();
    if (vi > 0.2) glow(G, b[0], b[1] + 0.01 * U, 0.04 * U, [255, 120, 30], 0.6 * vi, true);
  } else {
    const mz = aL.ha, R = 0.2 * U;
    limb(c, aL.el, 0.15 * U, mz, 0.18 * U, M.iron, 0.4);
    ball(c, mz[0], mz[1], R, R, M.iron, 0, 0.4);
    for (let j = 0; j < 10; j++) { const a = (j / 10) * TAU; horn(c, [mz[0] + Math.cos(a) * R * 0.95, mz[1] + Math.sin(a) * R * 0.95], a, 0.05 * U, 0.03 * U, 0, M.ironD, false); }
    c.strokeStyle = M.copper.base; c.lineWidth = 0.03 * U; c.beginPath(); c.arc(mz[0], mz[1], R * 0.75, 0, TAU); c.stroke();
    c.fillStyle = '#060101'; c.beginPath(); c.arc(mz[0], mz[1], R * 0.55, 0, TAU); c.fill();
    const ci = at === 0 ? 0.7 : at === 1 ? 1 : 0.35;
    glow(G, mz[0], mz[1], R * 0.5 * ci, [255, 140, 40], ci, true, 2.2);
    if (at === 0) for (let j = 0; j < 6; j++) { const a = (j / 6) * TAU + 0.3; bolt(G, [mz[0] + Math.cos(a) * R * 1.4, mz[1] + Math.sin(a) * R * 1.4], [mz[0] + Math.cos(a) * R * 0.5, mz[1] + Math.sin(a) * R * 0.5], 600 + j, [255, 160, 60], 0.01 * U); }
    if (at === 1) burst(G, mz[0], mz[1], 0.6 * U, [255, 160, 50], 601, 12);
    if (at === 2) smoke(c, mz[0], mz[1] - 0.1 * U, 0.25 * U, 602, [70, 64, 60], 0.6);
  }
  // pauldrons
  for (const A of [aL, aR]) {
    for (let j = 2; j >= 0; j--) { const p = [A.sh[0] + A.s * j * 0.04 * U, A.sh[1] - 0.04 * U + j * 0.07 * U]; ball(c, p[0], p[1], (0.25 - j * 0.04) * U, (0.16 - j * 0.025) * U, j ? M.iron : M.ironD, A.s * 0.3, 0.4); curveLine(c, [[p[0] - A.s * 0.18 * U, p[1] + 0.08 * U], [p[0], p[1] + 0.13 * U], [p[0] + A.s * 0.2 * U, p[1] + 0.06 * U]], 0.014 * U, M.gold.base); }
    for (let j = 0; j < 3; j++) horn(c, [A.sh[0] + A.s * (j * 0.08 - 0.04) * U, A.sh[1] - 0.15 * U + j * 0.02 * U], -PI / 2 + A.s * (0.2 + j * 0.3), (0.26 - j * 0.05) * U, 0.06 * U, A.s * 0.3, M.horn);
  }
}
DEFS.boss_doom = { size: 512, world: 3.2, h: 2.85, blood: [255, 90, 20], poolGlow: true, corpseGlow: 0.4, rim: [255, 170, 130], rimA: 0.5, dir: -1, thick: 0.4, lieScale: 0.72, pool: 1.3, draw: drawDoom,
  pose: (a, i) => { const P = stdPose(a, i, { lift: 0.1, bob: 0.025, a1: 0.22, a2: 0.2 }); if (a === 'attack') { P.lean = [0.02, -0.05, -0.02][i]; P.crouch = [0.05, 0.1, 0.05][i]; } return P; } };

// ---------------------------------------------------------------- 19 minion (flaming skull)
function drawMinion(G, P) {
  const { c, U, gy } = G, at = P.atk, ph = P.ph || 0, dead = P.dead || 0, vi = 1 - dead;
  const k = P.k || 0, fallen = P.anim === 'death' ? ease(Math.min(1, k / 3)) : 0;
  const sc = at === 1 ? 1.18 : 1;
  const r = 0.112 * U * sc, cx = G.cx + (P.sway || 0) * U, cy = lerp(gy - (0.27 + Math.sin(ph) * 0.025) * U, gy - r * 0.95, fallen);
  const tilt = (P.pain ? -0.3 : 0) + fallen * 0.5;
  if (vi > 0.05) flames(G, cx, cy - r * 0.35, r * 2.0, r * (at === 0 ? 2.6 : 2.2) * vi, 11, 77 + (P.i || 0) + (at >= 0 ? 5 : 0), [[200, 40, 10], [255, 130, 30], [255, 235, 150]], vi, true, P.pain ? 0.3 : 0);
  c.save(); c.translate(cx, cy); c.rotate(tilt); c.translate(-cx, -cy);
  G.e.save(); G.e.translate(cx, cy); G.e.rotate(tilt); G.e.translate(-cx, -cy);
  const B = mat('#d8ccaa', { spec: 0.45, tex: 'crack', texA: 0.45, tex2: 'blotch', tex2A: 0.35 });
  ball(c, cx, cy - r * 0.15, r, r * 0.92, B, 0, 0);
  cut(G, (k) => { k.beginPath(); k.ellipse(cx, cy - r * 0.15, r * 0.97, r * 0.9, 0, 0, TAU); k.rect(cx - r * 0.7, cy, r * 1.4, r * 0.8); });
  const jaw = at === 0 ? 0.25 : at === 1 ? 0.45 : P.pain ? 0.3 : dead ? 0.35 : 0.08 + 0.05 * Math.sin(ph * 2);
  blob(c, [[cx - r * 0.75, cy + r * 0.1], [cx + r * 0.75, cy + r * 0.1], [cx + r * 0.55, cy + r * 0.75], [cx - r * 0.55, cy + r * 0.75]], B, 'r', true);
  blob(c, [[cx - r * 0.55, cy + r * (0.7 + jaw)], [cx + r * 0.55, cy + r * (0.7 + jaw)], [cx + r * 0.45, cy + r * (1.0 + jaw)], [cx, cy + r * (1.08 + jaw)], [cx - r * 0.45, cy + r * (1.0 + jaw)]], mat('#b8ac8a', { tex: 'blotch', texA: 0.4 }), 'r', true);
  c.fillStyle = '#120402'; c.fillRect(cx - r * 0.45, cy + r * 0.72, r * 0.9, r * jaw);
  if (vi > 0.1 && jaw > 0.15) glow(G, cx, cy + r * (0.72 + jaw / 2), r * 0.3, [255, 120, 20], 0.8 * vi, true);
  teeth(c, cx - r * 0.45, cx + r * 0.45, cy + r * 0.7, r * 0.22, 7, false, '#ece0c0'); teeth(c, cx - r * 0.4, cx + r * 0.4, cy + r * (0.74 + jaw), r * 0.18, 6, true, '#d0c4a0');
  for (const s of [-1, 1]) { c.fillStyle = '#080202'; c.beginPath(); c.ellipse(cx + s * r * 0.36, cy + r * 0.05, r * 0.3, r * 0.27, s * 0.25, 0, TAU); c.fill(); if (vi > 0.1) { eyeGlow(G, cx + s * r * 0.36, cy + r * 0.08, r * 0.12, r * 0.12, [255, 150, 30], 0, vi); flames(G, cx + s * r * 0.36, cy + r * 0.02, r * 0.3, r * 0.5, 3, 40 + s + (P.i || 0), [[220, 60, 10], [255, 160, 40], [255, 240, 170]], vi, true); } }
  polyPath(c, [[cx, cy + r * 0.32], [cx - r * 0.12, cy + r * 0.55], [cx + r * 0.12, cy + r * 0.55]]); c.fillStyle = '#100404'; c.fill();
  for (const s of [-1, 1]) horn(c, [cx + s * r * 0.5, cy - r * 0.7], -PI / 2 + s * 0.5, r * 0.45, r * 0.18, s * 0.6, mat('#3a3028', { spec: 0.5 }), false);
  c.save(); c.globalCompositeOperation = 'source-atop'; line(c, [[cx + r * 0.1, cy - r * 0.95], [cx + r * 0.2, cy - r * 0.6], [cx + r * 0.05, cy - r * 0.4]], r * 0.04, 'rgba(30,14,8,0.8)'); c.restore();
  if (dead > 0.5) { c.save(); c.globalCompositeOperation = 'source-atop'; line(c, [[cx - r * 0.6, cy - r * 0.8], [cx - r * 0.1, cy - r * 0.2], [cx + r * 0.4, cy + r * 0.1]], r * 0.08, '#140806'); c.restore(); }
  c.restore(); G.e.restore();
  if (vi > 0.3) flames(G, cx, cy - r * 0.55, r * 1.2, r * 0.9 * vi, 5, 131 + (P.i || 0), [[220, 60, 10], [255, 150, 40], [255, 240, 170]], 0.75 * vi, true);
  if (P.anim === 'death' && k >= 3) { const rr = mulberry(9); for (let j = 0; j < 6; j++) ball(c, cx + (rr() - 0.5) * r * 3, gy - r * 0.12, r * (0.08 + rr() * 0.1), r * 0.07, B, rr(), 0); smoke(c, cx, cy - r * 0.6, r * 0.8, 11 + k, [60, 56, 52], 0.5 * (1 - (k - 3) / 3)); }
}
DEFS.boss_minion = { size: 256, world: 0.6, h: 0.45, blood: [72, 66, 60], rim: [255, 180, 120], rimA: 0.5, death: 'sink', dir: 1, pool: 0.25, draw: drawMinion,
  pose: (a, i) => { const P = stdPose(a, i); P.lean = 0; P.ph = a === 'walk' ? i * PI / 2 : a === 'idle' ? i * 2 : P.ph; P.sway = a === 'walk' ? [0, 0.02, 0, -0.02][i] : 0; return P; } };

// ---------------------------------------------------------------- metadata
for (const id of MONSTER_TYPES) {
  const d = DEFS[id];
  d.seed = hashStr(id);
  MONSTER_ART[id] = { size: d.size, worldSize: d.world, frames: { ...FRAME_COUNTS } };
}
