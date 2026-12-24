// Wolf van Doomstein — procedural surface materials (all original, generated at load time).
//
// makeMaterial(id, size) returns:
//   albedo   : canvas, opaque sRGB base colour.
//   normal   : canvas, tangent-space normal map, RGB = n * 0.5 + 0.5.
//              OpenGL convention: +X = right (U+), +Y = UP in the image (green = up, i.e. towards
//              the top row of the canvas), +Z out of the surface. Derived (Sobel, wrap-around) from the
//              same height field that drives the albedo, so relief and colour line up exactly.
//   spec     : canvas, R = specular intensity (0..1), G = roughness (0 mirror .. 1 matte),
//              B = height (0 low .. 1 high, usable for parallax), A = 255.
//   emissive : canvas (RGB glow, black = none) or null when the material has no glowing parts.
//   id, size, hasEmissive
// Every texture tiles seamlessly in U and V (all noise is lattice-periodic over the tile; all
// stamps/strokes are drawn with wrap-around). Generation is deterministic (seeded from the id).
// Results are cached per (id, size). Size is rounded to a power of two (128 / 256 / 512 ...).

import { t } from '../i18n.js';
const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
const fract = (v) => v - Math.floor(v);
const hexc = (s) => { const n = parseInt(s.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function ihash(x, y, s) {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul((s | 0) + 0x3c6ef372, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------- canvas helpers
function newCanvas(w, h) {
  if (typeof document !== 'undefined' && document.createElement) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
}
function ctx2d(c, read) { return c.getContext('2d', read ? { willReadFrequently: true } : undefined); }
// Draw white shapes on black with Canvas2D; returns Float32 coverage 0..1 (red channel).
function drawMask(S, fn) {
  const c = newCanvas(S, S), x = ctx2d(c, true);
  x.fillStyle = '#000'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.strokeStyle = '#fff';
  fn(x, S);
  const d = x.getImageData(0, 0, S, S).data, out = new Float32Array(S * S);
  for (let i = 0, k = 0; i < out.length; i++, k += 4) out[i] = d[k] / 255;
  return out;
}
// Draw something 9 times (wrapped) so it tiles.
function tiled(x, S, fn) { for (let dy = -S; dy <= S; dy += S) for (let dx = -S; dx <= S; dx += S) { x.save(); x.translate(dx, dy); fn(); x.restore(); } }

// ---------------------------------------------------------------- periodic noise
function perlinAdd(S, fx, fy, seed, out, amp, ridged) {
  const m = S - 1, G = fx * fy, gx = new Float32Array(G), gy = new Float32Array(G);
  for (let j = 0; j < fy; j++) for (let i = 0; i < fx; i++) { const a = ihash(i, j, seed) * TAU; gx[j * fx + i] = Math.cos(a); gy[j * fx + i] = Math.sin(a); }
  const ox = (ihash(seed, 1, 9) * S) | 0, oy = (ihash(seed, 2, 9) * S) | 0;
  const X0 = new Int32Array(S), X1 = new Int32Array(S), TX = new Float32Array(S), SX = new Float32Array(S);
  const Y0 = new Int32Array(S), Y1 = new Int32Array(S), TY = new Float32Array(S), SY = new Float32Array(S);
  for (let x = 0; x < S; x++) {
    let u = ((x + ox) & m) * fx / S, i = Math.floor(u), t = u - i; X0[x] = i % fx; X1[x] = (i + 1) % fx; TX[x] = t; SX[x] = t * t * t * (t * (t * 6 - 15) + 10);
    u = ((x + oy) & m) * fy / S; i = Math.floor(u); t = u - i; Y0[x] = (i % fy) * fx; Y1[x] = ((i + 1) % fy) * fx; TY[x] = t; SY[x] = t * t * t * (t * (t * 6 - 15) + 10);
  }
  for (let y = 0, k = 0; y < S; y++) {
    const j0 = Y0[y], j1 = Y1[y], ty = TY[y], ty1 = ty - 1, sy = SY[y];
    for (let x = 0; x < S; x++, k++) {
      const i0 = X0[x], i1 = X1[x], t = TX[x], t1 = t - 1, s = SX[x];
      const a00 = j0 + i0, a10 = j0 + i1, a01 = j1 + i0, a11 = j1 + i1;
      const g00 = gx[a00] * t + gy[a00] * ty, g10 = gx[a10] * t1 + gy[a10] * ty;
      const g01 = gx[a01] * t + gy[a01] * ty1, g11 = gx[a11] * t1 + gy[a11] * ty1;
      const a = g00 + (g10 - g00) * s, b = g01 + (g11 - g01) * s;
      let v = a + (b - a) * sy;
      if (ridged) { v = 1 - Math.abs(v * 1.5); v *= v; }
      out[k] += v * amp;
    }
  }
}
function normalize(a) {
  let lo = Infinity, hi = -Infinity; for (let i = 0; i < a.length; i++) { const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = hi > lo ? 1 / (hi - lo) : 0; for (let i = 0; i < a.length; i++) a[i] = (a[i] - lo) * k; return a;
}
function fbmField(S, fx, fy, oct, seed, ridged) {
  const out = new Float32Array(S * S); let amp = 1;
  for (let o = 0; o < oct; o++) {
    const ffx = fx << o, ffy = fy << o;
    if (o > 0 && Math.max(ffx, ffy) > S / 4) break;
    perlinAdd(S, Math.min(ffx, S), Math.min(ffy, S), seed * 131 + o * 7919 + 17, out, amp, ridged);
    amp *= ridged ? 0.6 : 0.5;
  }
  return normalize(out);
}
function bil(f, S, x, y) {
  const m = S - 1, x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const xa = x0 & m, xb = (x0 + 1) & m, ya = (y0 & m) * S, yb = ((y0 + 1) & m) * S;
  const a = f[ya + xa] + (f[ya + xb] - f[ya + xa]) * tx, b = f[yb + xa] + (f[yb + xb] - f[yb + xa]) * tx;
  return a + (b - a) * ty;
}
function warpField(S, src, wx, wy, amt) {
  const out = new Float32Array(S * S);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) out[i] = bil(src, S, x + (wx[i] - 0.5) * amt, y + (wy[i] - 0.5) * amt);
  return out;
}
// Periodic Worley / Voronoi: f1, f2 (cell units), edge (distance to nearest bisector, cell units), id, rnd per cell.
// Works cell by cell: the 3x3 neighbour points and all bisector planes are prepared once per cell.
function worleyField(S, n, seed, jit) {
  const N = S * S, cs = S / n, px = new Float32Array(n * n), py = new Float32Array(n * n), rnd = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    px[k] = (i + 0.5 + (ihash(i, j, seed) - 0.5) * jit) * cs; py[k] = (j + 0.5 + (ihash(i, j, seed + 7) - 0.5) * jit) * cs; rnd[k] = ihash(i, j, seed + 13);
  }
  const f1 = new Float32Array(N), f2 = new Float32Array(N), edge = new Float32Array(N), id = new Int32Array(N);
  const qx = new Float64Array(9), qy = new Float64Array(9), qi = new Int32Array(9), inv = 1 / cs;
  const pdx = new Float64Array(81), pdy = new Float64Array(81), pc = new Float64Array(81);
  for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) {
    let q = 0;
    for (let dj = -1; dj <= 1; dj++) {
      let jj = cy + dj, sy = 0; if (jj < 0) { jj += n; sy = -S; } else if (jj >= n) { jj -= n; sy = S; }
      for (let di = -1; di <= 1; di++, q++) {
        let ii = cx + di, sx = 0; if (ii < 0) { ii += n; sx = -S; } else if (ii >= n) { ii -= n; sx = S; }
        const pi = jj * n + ii; qx[q] = px[pi] + sx; qy[q] = py[pi] + sy; qi[q] = pi;
      }
    }
    for (let a = 0; a < 9; a++) for (let t = 0; t < 9; t++) {
      const k = a * 9 + t; if (a === t) { pdx[k] = 0; pdy[k] = 0; pc[k] = 1e9; continue; }
      let dx = qx[t] - qx[a], dy = qy[t] - qy[a]; const l = Math.sqrt(dx * dx + dy * dy) || 1e-6; dx /= l; dy /= l;
      pdx[k] = dx; pdy[k] = dy; pc[k] = (qx[a] + qx[t]) * 0.5 * dx + (qy[a] + qy[t]) * 0.5 * dy;
    }
    const x0 = Math.ceil(cx * cs - 0.5), x1 = Math.ceil((cx + 1) * cs - 0.5), y0 = Math.ceil(cy * cs - 0.5), y1 = Math.ceil((cy + 1) * cs - 0.5);
    for (let y = y0; y < y1 && y < S; y++) {
      const fy = y + 0.5;
      for (let x = x0, k = y * S + x0; x < x1 && x < S; x++, k++) {
        const fx = x + 0.5; let b1 = 1e18, b2 = 1e18, bi = 0;
        for (let t = 0; t < 9; t++) { const dx = qx[t] - fx, dy = qy[t] - fy, d = dx * dx + dy * dy; if (d < b1) { b2 = b1; b1 = d; bi = t; } else if (d < b2) b2 = d; }
        let e = 1e9; const o = bi * 9;
        for (let t = 0; t < 9; t++) { const v = pc[o + t] - fx * pdx[o + t] - fy * pdy[o + t]; if (v < e) e = v; }
        f1[k] = Math.sqrt(b1) * inv; f2[k] = Math.sqrt(b2) * inv; edge[k] = e * inv; id[k] = qi[bi];
      }
    }
  }
  return { f1, f2, edge, id, rnd, n, px, py, cs };
}

const FIELDS = new Map();
function getFields(S) {
  let F = FIELDS.get(S); if (F) return F;
  const cache = new Map();
  const get = (k, fn) => { let v = cache.get(k); if (!v) { v = fn(); cache.set(k, v); } return v; };
  // One expensive base field per noise signature; other seeds are cheap variants of it
  // (random periodic shift + mirror/transpose), which look unrelated but cost ~0.1 ms.
  const variant = (base, seed, iso) => {
    const m = S - 1, out = new Float32Array(S * S), ox = (ihash(seed, 3, 1) * S) | 0, oy = (ihash(seed, 4, 1) * S) | 0, t = (ihash(seed, 5, 1) * 8) | 0;
    const sw = iso && (t & 1), fx = t & 2 ? -1 : 1, fy = t & 4 ? -1 : 1;
    for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
      const X = (fx * x + ox) & m, Y = (fy * y + oy) & m; out[i] = sw ? base[X * S + Y] : base[Y * S + X];
    }
    return out;
  };
  F = {
    S,
    fbm: (fx, fy, oct, seed, ridged = false) => get(`f${fx},${fy},${oct},${seed},${+ridged}`, () => {
      const base = get(`b${fx},${fy},${oct},${+ridged}`, () => fbmField(S, fx, fy, oct, 7, ridged));
      return variant(base, seed, fx === fy);
    }),
    worley: (n, seed, jit = 0.85) => get(`w${n},${seed},${jit}`, () => worleyField(S, n, seed, jit)),
    // domain-warped fbm; amt = warp distance as fraction of tile
    wfbm: (f, oct, seed, amt, ridged = false) => get(`wf${f},${oct},${seed},${amt},${+ridged}`, () =>
      warpField(S, F.fbm(f, f, oct, seed, ridged), F.fbm(3, 3, 4, 1000 + (seed % 4) * 2), F.fbm(3, 3, 4, 1001 + (seed % 4) * 2), amt * S)),
  };
  FIELDS.set(S, F); return F;
}

// ---------------------------------------------------------------- raster helpers (wrap-around)
// capsule from (x0,y0) to (x1,y1), radius w (px). mode 0: AA coverage, 1: dome profile.
function seg(mask, S, x0, y0, x1, y1, w, val = 1, dome = false) {
  const m = S - 1, minx = Math.floor(Math.min(x0, x1) - w - 1), maxx = Math.ceil(Math.max(x0, x1) + w + 1);
  const miny = Math.floor(Math.min(y0, y1) - w - 1), maxy = Math.ceil(Math.max(y0, y1) + w + 1);
  const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
  for (let py = miny; py <= maxy; py++) {
    const row = (py & m) * S, cy = py + 0.5 - y0;
    for (let px = minx; px <= maxx; px++) {
      const cx = px + 0.5 - x0; let t = (cx * dx + cy * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = cx - t * dx, ey = cy - t * dy, d = Math.sqrt(ex * ex + ey * ey);
      let v;
      if (dome) { if (d >= w) continue; const q = d / w; v = Math.sqrt(1 - q * q) * val; }
      else { const a = w + 0.5 - d; if (a <= 0) continue; v = (a > 1 ? 1 : a) * val; }
      const k = row + (px & m); if (v > mask[k]) mask[k] = v;
    }
  }
}
function blur(src, S, r, passes = 2) {
  r = Math.max(1, Math.round(r)); const m = S - 1, N = S * S, inv = 1 / (2 * r + 1);
  let a = Float32Array.from(src), b = new Float32Array(N);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < S; y++) {
      const row = y * S; let s = 0; for (let k = -r; k <= r; k++) s += a[row + (k & m)];
      for (let x = 0; x < S; x++) { b[row + x] = s * inv; s += a[row + ((x + r + 1) & m)] - a[row + ((x - r) & m)]; }
    }
    for (let x = 0; x < S; x++) {
      let s = 0; for (let k = -r; k <= r; k++) s += b[(k & m) * S + x];
      for (let y = 0; y < S; y++) { a[y * S + x] = s * inv; s += b[((y + r + 1) & m) * S + x] - b[((y - r) & m) * S + x]; }
    }
  }
  return a;
}
// wide blur done at 1/f resolution then bilinearly upsampled (periodic)
function lowBlur(src, S, f, r) {
  const s = S / f, low = new Float32Array(s * s), k = 1 / (f * f), out = new Float32Array(S * S);
  for (let y = 0, i = 0; y < S; y++) { const row = ((y / f) | 0) * s; for (let x = 0; x < S; x++, i++) low[row + ((x / f) | 0)] += src[i] * k; }
  const bl = blur(low, s, Math.max(1, r), 2);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) out[i] = bil(bl, s, (x + 0.5) / f - 0.5, (y + 0.5) / f - 0.5);
  return out;
}
function crackMask(S, R, count, o = {}) {
  const mask = new Float32Array(S * S), P = S / 256, len = (o.len || 60) * P, w0 = o.w || 0.6, br = o.branch ?? 0.3, wig = o.wiggle ?? 0.8;
  const step = 2.5 * P;
  const walk = (x, y, a, L, w, depth) => {
    for (let s = 0; s < L; s += step) {
      a += (R() - 0.5) * wig;
      const nx = x + Math.cos(a) * step, ny = y + Math.sin(a) * step;
      seg(mask, S, x, y, nx, ny, Math.max(0.25, w * P * (1 - 0.6 * s / L)), 1);
      x = nx; y = ny;
      if (depth < 3 && R() < br * 0.05) walk(x, y, a + (R() < 0.5 ? -1 : 1) * (0.5 + R() * 0.7), (L - s) * 0.6, w * 0.7, depth + 1);
    }
  };
  for (let c = 0; c < count; c++) walk(R() * S, R() * S, R() * TAU, len * (0.5 + R()), w0 * (0.7 + R() * 0.6), 0);
  return mask;
}
// row-based block layout (bricks, stones, planks). Pixel centres; exact tiling.
function rowLayout(S, o) {
  const R = rng(o.seed || 1), N = S * S, rows = o.rows;
  const id = new Int32Array(N), ex = new Float32Array(N), ey = new Float32Array(N), lu = new Float32Array(N), lv = new Float32Array(N);
  const hs = []; let hsum = 0; for (let r = 0; r < rows; r++) { const v = 1 + (R() - 0.5) * 2 * (o.rowJit || 0); hs.push(v); hsum += v; }
  let y0 = 0, nid = 0; const colId = new Int32Array(S), cl = new Float32Array(S), cr = new Float32Array(S);
  for (let r = 0; r < rows; r++) {
    const y1 = r === rows - 1 ? S : y0 + hs[r] * S / hsum;
    const c = o.cols[0] + Math.floor(R() * (o.cols[1] - o.cols[0] + 1));
    const ws = []; let wsum = 0; for (let k = 0; k < c; k++) { const v = 1 + (R() - 0.5) * 2 * (o.jit || 0); ws.push(v); wsum += v; }
    let s = o.stagger != null ? (r % 2) * o.stagger * S / c + (o.offset || 0) * S : R() * S;
    for (let k = 0; k < c; k++) {
      const w = ws[k] * S / wsum;
      for (let px = Math.ceil(s - 0.5); px + 0.5 < s + w; px++) { const xx = ((px % S) + S) % S; colId[xx] = nid + k; cl[xx] = px + 0.5 - s; cr[xx] = s + w - px - 0.5; }
      s += w;
    }
    for (let y = Math.ceil(y0 - 0.5); y + 0.5 < y1; y++) {
      const dy = Math.min(y + 0.5 - y0, y1 - y - 0.5), v = (y + 0.5 - y0) / (y1 - y0);
      for (let x = 0; x < S; x++) {
        const i = o.transpose ? x * S + y : y * S + x;
        id[i] = colId[x]; lu[i] = cl[x] / (cl[x] + cr[x]); lv[i] = v; const dx = Math.min(cl[x], cr[x]);
        if (o.transpose) { ex[i] = dy; ey[i] = dx; const t = lu[i]; lu[i] = lv[i]; lv[i] = t; } else { ex[i] = dx; ey[i] = dy; }
      }
    }
    nid += c; y0 = y1;
  }
  const cell = new Float32Array(nid * 8); for (let i = 0; i < cell.length; i++) cell[i] = R();
  return { id, ex, ey, lu, lv, cell, n: nid };
}
function roundEdge(ex, ey, r) { if (ex >= r && ey >= r) return Math.min(ex, ey); const qx = ex < r ? r - ex : 0, qy = ey < r ? r - ey : 0; return r - Math.sqrt(qx * qx + qy * qy); }
// signed distance to rounded rect (px), negative inside
function sdBox(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
  const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0;
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// ---------------------------------------------------------------- material context
// Scratch buffers are pooled per size (materials are generated one after another; results live in canvases).
const POOL = new Map();
function poolBuf(S, k) {
  let p = POOL.get(S); if (!p) { p = []; POOL.set(S, p); }
  while (p.length <= k) p.push(new Float32Array(S * S));
  return p[k].fill(0);
}
function makeCtx(S, seed) {
  const N = S * S;
  return {
    S, N, m: S - 1, P: S / 256, R: rng(seed), seed,
    h: poolBuf(S, 0), r: poolBuf(S, 1), g: poolBuf(S, 2), b: poolBuf(S, 3),
    spec: poolBuf(S, 4), rough: poolBuf(S, 5).fill(0.8),
    er: null, eg: null, eb: null, normal: 1, ao: 0.9,
  };
}
function emis(C) { if (!C.er) { C.er = poolBuf(C.S, 6); C.eg = poolBuf(C.S, 7); C.eb = poolBuf(C.S, 8); } return C; }
function fill(C, col, h = 0.5, spec = 0.1, rough = 0.8) { C.r.fill(col[0]); C.g.fill(col[1]); C.b.fill(col[2]); C.h.fill(h); C.spec.fill(spec); C.rough.fill(rough); }

// vertical grime / water streaks (periodic)
function grime(C, F, amt, seed = 7, col = [0.08, 0.07, 0.06]) {
  const st = F.fbm(24, 2, 3, seed), bl = F.fbm(3, 3, 4, seed + 1), { r, g, b, rough } = C;
  for (let i = 0; i < C.N; i++) {
    const s = sstep(0.5, 0.92, st[i]) * sstep(0.2, 0.9, bl[i]) * amt * 0.8;
    r[i] = lerp(r[i], col[0], s); g[i] = lerp(g[i], col[1], s); b[i] = lerp(b[i], col[2], s); rough[i] = Math.min(1, rough[i] + s * 0.2);
  }
}
function applyCracks(C, mask, depth = 0.3, dark = 0.6, col = null) {
  const { h, r, g, b, rough } = C;
  for (let i = 0; i < C.N; i++) {
    const c = mask[i]; if (c <= 0) continue;
    h[i] -= c * depth;
    if (col) { r[i] = lerp(r[i], col[0], c * dark); g[i] = lerp(g[i], col[1], c * dark); b[i] = lerp(b[i], col[2], c * dark); }
    else { const k = 1 - c * dark; r[i] *= k; g[i] *= k; b[i] *= k; }
    rough[i] = Math.max(rough[i], 0.9 * c);
  }
}
// smoothly tint by mask
function tint(C, mask, col, amt = 1) {
  const { r, g, b } = C; for (let i = 0; i < C.N; i++) { const t = mask[i] * amt; if (t <= 0) continue; r[i] = lerp(r[i], col[0], t); g[i] = lerp(g[i], col[1], t); b[i] = lerp(b[i], col[2], t); }
}

// ---------------------------------------------------------------- finalisation -> canvases
function toCanvas(S, data) { const c = newCanvas(S, S), x = ctx2d(c); const im = x.createImageData(S, S); im.data.set(data); x.putImageData(im, 0, 0); return c; }
function finalize(C, id) {
  const { S, N, m, h, r, g, b } = C;
  for (let i = 0; i < N; i++) if (!(h[i] === h[i])) h[i] = 0;
  if (C.ao > 0) {
    const b1 = blur(h, S, 2 * C.P + 0.5, 1), b2 = lowBlur(h, S, 4, 2.5 * C.P), k = C.ao;
    for (let i = 0; i < N; i++) {
      const cav = (b1[i] - h[i]) * 1.6 + (b2[i] - h[i]) * 0.9;
      const f = cav > 0 ? 1 - Math.min(0.75, cav * k) : Math.min(1.12, 1 - cav * k * 0.25);
      r[i] *= f; g[i] *= f; b[i] *= f;
    }
  }
  const A = new Uint8ClampedArray(N * 4), Nm = new Uint8ClampedArray(N * 4), Sp = new Uint8ClampedArray(N * 4);
  const A32 = new Uint32Array(A.buffer), N32 = new Uint32Array(Nm.buffer), S32 = new Uint32Array(Sp.buffer);
  let hmin = Infinity, hmax = -Infinity; for (let i = 0; i < N; i++) { const v = h[i]; if (v < hmin) hmin = v; if (v > hmax) hmax = v; }
  const hk = hmax > hmin ? 1 / (hmax - hmin) : 0;
  const K = C.normal * 0.5 * S / 256, spec = C.spec, rough = C.rough;
  for (let y = 0, i = 0; y < S; y++) {
    const ym = ((y - 1) & m) * S, y0 = y * S, yp = ((y + 1) & m) * S;
    for (let x = 0; x < S; x++, i++) {
      const xm = (x - 1) & m, xp = (x + 1) & m;
      const dx = (h[ym + xp] + 2 * h[y0 + xp] + h[yp + xp]) - (h[ym + xm] + 2 * h[y0 + xm] + h[yp + xm]);
      const dy = (h[yp + xm] + 2 * h[yp + x] + h[yp + xp]) - (h[ym + xm] + 2 * h[ym + x] + h[ym + xp]);
      const nx = -dx * K, ny = dy * K, l = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      // normal components are always within 0..255; others are clamped explicitly
      N32[i] = 0xff000000 | (((l * 0.5 + 0.5) * 255 + 0.5) << 16) | (((ny * l * 0.5 + 0.5) * 255 + 0.5) << 8) | ((nx * l * 0.5 + 0.5) * 255 + 0.5);
      let vr = (r[i] * 255 + 0.5) | 0, vg = (g[i] * 255 + 0.5) | 0, vb = (b[i] * 255 + 0.5) | 0;
      vr = vr < 0 ? 0 : vr > 255 ? 255 : vr; vg = vg < 0 ? 0 : vg > 255 ? 255 : vg; vb = vb < 0 ? 0 : vb > 255 ? 255 : vb;
      A32[i] = 0xff000000 | (vb << 16) | (vg << 8) | vr;
      let sp = (spec[i] * 255 + 0.5) | 0, ro = (rough[i] * 255 + 0.5) | 0; const hv = ((h[i] - hmin) * hk * 255 + 0.5) | 0;
      sp = sp < 0 ? 0 : sp > 255 ? 255 : sp; ro = ro < 0 ? 0 : ro > 255 ? 255 : ro;
      S32[i] = 0xff000000 | (hv << 16) | (ro << 8) | sp;
    }
  }
  let emissive = null;
  if (C.er) {
    const E = new Uint8ClampedArray(N * 4);
    const E32 = new Uint32Array(E.buffer), q8 = (v) => { v = (v * 255 + 0.5) | 0; return v < 0 ? 0 : v > 255 ? 255 : v; };
    for (let i = 0; i < N; i++) E32[i] = 0xff000000 | (q8(C.eb[i]) << 16) | (q8(C.eg[i]) << 8) | q8(C.er[i]);
    emissive = toCanvas(S, E);
  }
  return { id, size: S, albedo: toCanvas(S, A), normal: toCanvas(S, Nm), spec: toCanvas(S, Sp), emissive, hasEmissive: !!emissive };
}

// ================================================================= MATERIAL PAINTERS
// ---- masonry (stone blocks / bricks)
function masonry(C, F, o) {
  const { S, m, P, h, r, g, b, spec, rough } = C;
  const L = rowLayout(S, o.layout);
  const ns = o.ns ?? 1;
  const big = F.fbm(4, 4, 5, ns), mid = F.fbm(12, 12, 4, ns + 1), fine = F.fbm(48, 48, 2, 3), spk = F.fbm(128, 128, 1, ns + 2);
  const pits = F.worley(o.pitN ?? 24, 5);
  const mort = o.mortar * S, bev = o.bevel * S, chip = (o.chip ?? 0.01) * S, rad = (o.round ?? 0.02) * S;
  const pal = o.palette, np = pal.length, mc = o.mortarColor, tv = o.toneVar ?? 0.25, cell = L.cell;
  const faceH = o.faceH ?? 0.7, rel = o.relief ?? 1, sp = o.spec ?? 0.12, ro = o.rough ?? 0.75, pitAmt = o.pits ?? 1;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const c = L.id[i] * 8;
    const j = ((y + ((cell[c] * S) | 0)) & m) * S + ((x + ((cell[c + 1] * S) | 0)) & m);
    const nb = big[j], nm = mid[j], nf = fine[i];
    const ed = roundEdge(L.ex[i], L.ey[i], rad) - mort + (nm - 0.5) * chip * 2.4 + (nf - 0.5) * chip * 0.9;
    const t = sstep(0, bev, ed), tt = Math.sqrt(t);
    const pf = pits.f1[j], pr = pits.rnd[pits.id[j]];
    const pd = pr < 0.22 && pf < 0.2 ? (1 - pf / 0.2) * pitAmt * 0.7 : 0;
    const fh = faceH + (cell[c + 2] - 0.5) * 0.1 + (L.lu[i] - 0.5) * (cell[c + 3] - 0.5) * 0.25 + (L.lv[i] - 0.5) * (cell[c + 4] - 0.5) * 0.25
      + ((nb - 0.5) * 0.3 + (nm - 0.5) * 0.16 + (nf - 0.5) * 0.07) * rel - pd * pd * 0.18;
    const mh = 0.08 + (nf - 0.5) * 0.08 + (nm - 0.5) * 0.04;
    h[i] = mh + (fh - mh) * tt;
    const pc = pal[(cell[c + 5] * np) | 0];
    const tone = 1 + (cell[c + 6] - 0.5) * tv + (nb - 0.5) * 0.4 + (nm - 0.5) * 0.22 + (nf - 0.5) * 0.2 + (spk[j] - 0.5) * (o.speckle ?? 0.22) - pd * 0.3 + t * (1 - t) * 0.5;
    const mt = 0.8 + nf * 0.35 + (nm - 0.5) * 0.2;
    r[i] = lerp(mc[0] * mt, pc[0] * tone, t); g[i] = lerp(mc[1] * mt, pc[1] * tone, t); b[i] = lerp(mc[2] * mt, pc[2] * tone, t);
    spec[i] = lerp(0.03, sp, t) * (0.7 + nm * 0.6); rough[i] = lerp(0.97, ro, t);
  }
  return L;
}
const STONE = { layout: { rows: 4, cols: [2, 3], jit: 0.3, rowJit: 0.18, seed: 11 }, mortar: 0.009, bevel: 0.028, chip: 0.012, round: 0.03,
  palette: [[0.46, 0.45, 0.43], [0.42, 0.42, 0.42], [0.5, 0.48, 0.45], [0.4, 0.39, 0.38], [0.47, 0.46, 0.47]], mortarColor: [0.26, 0.24, 0.21] };

function stoneWall(C, F, o = {}) {
  const L = masonry(C, F, Object.assign({}, STONE, o));
  applyCracks(C, crackMask(C.S, rng(o.crackSeed ?? 5), o.cracks ?? 5, { len: 45, w: 0.55 }), 0.25, 0.55);
  grime(C, F, o.grime ?? 0.45, 7);
  return L;
}

// blood: list of draw ops, drawn wrapped
function bloodOps(S, R, o) {
  const P = S / 256, ops = [];
  for (let k = 0; k < (o.splats || 0); k++) {
    const cx = R() * S, cy = R() * S, rad = (6 + R() * 12) * P * (o.scale || 1);
    for (let e = 0; e < 7; e++) ops.push({ t: 'e', x: cx + (R() - 0.5) * rad * 1.2, y: cy + (R() - 0.5) * rad * 1.2, rx: rad * (0.25 + R() * 0.55), ry: rad * (0.2 + R() * 0.45), a: R() * TAU, al: 0.85 });
    const nd = 10 + (R() * 25) | 0;
    for (let d = 0; d < nd; d++) { const an = R() * TAU, dist = rad * (0.9 + R() * R() * 3.5), rr = (0.6 + R() * 2.2) * P * (1.3 - dist / (rad * 5)); ops.push({ t: 'e', x: cx + Math.cos(an) * dist, y: cy + Math.sin(an) * dist, rx: rr * (1 + R()), ry: rr, a: an, al: 0.9 }); }
    if (o.drips) {
      const ndr = 3 + (R() * 6) | 0;
      for (let d = 0; d < ndr; d++) {
        const x0 = cx + (R() - 0.5) * rad * 1.6, y0 = cy + R() * rad * 0.4, len = (12 + R() * 70) * P, w = (0.8 + R() * 1.8) * P;
        ops.push({ t: 'l', x0, y0, x1: x0 + (R() - 0.5) * 2 * P, y1: y0 + len, w, al: 0.8 });
        ops.push({ t: 'e', x: x0, y: y0 + len, rx: w * 1.5, ry: w * 2.0, a: 0, al: 0.95 });
      }
    }
  }
  for (let k = 0; k < (o.smears || 0); k++) {
    let x0 = R() * S, y0 = R() * S, a = R() * TAU; const len = (50 + R() * 70) * P, fingers = 3 + (R() * 2) | 0, sp = (4 + R() * 3) * P;
    const pts = []; for (let s = 0; s <= 12; s++) { pts.push([x0, y0]); a += (R() - 0.5) * 0.35; x0 += Math.cos(a) * len / 12; y0 += Math.sin(a) * len / 12; }
    for (let f = 0; f < fingers; f++) {
      const off = (f - (fingers - 1) / 2) * sp;
      for (let s = 0; s < 12; s++) {
        const [ax, ay] = pts[s], [bx, by] = pts[s + 1], dx = by - ay, dy = -(bx - ax), l = Math.hypot(dx, dy) || 1;
        ops.push({ t: 'l', x0: ax + dx / l * off, y0: ay + dy / l * off, x1: bx + dx / l * off, y1: by + dy / l * off, w: (1.6 + R() * 1.4) * P * (1 - s / 16), al: 0.55 * (1 - s / 14) + 0.1 });
      }
    }
  }
  for (let k = 0; k < (o.pools || 0); k++) {
    const cx = R() * S, cy = R() * S, rad = (14 + R() * 24) * P;
    for (let e = 0; e < 9; e++) ops.push({ t: 'e', x: cx + (R() - 0.5) * rad * 1.5, y: cy + (R() - 0.5) * rad, rx: rad * (0.3 + R() * 0.5), ry: rad * (0.25 + R() * 0.4), a: R() * TAU, al: 1 });
  }
  return ops;
}
function drawOps(x, S, ops) {
  tiled(x, S, () => {
    for (const p of ops) {
      x.globalAlpha = p.al;
      if (p.t === 'e') { x.beginPath(); x.ellipse(p.x, p.y, Math.max(0.3, p.rx), Math.max(0.3, p.ry), p.a, 0, TAU); x.fill(); }
      else { x.lineWidth = p.w * 2; x.lineCap = 'round'; x.beginPath(); x.moveTo(p.x0, p.y0); x.lineTo(p.x1, p.y1); x.stroke(); }
    }
  });
}
function applyBlood(C, F, mask, wet = 1) {
  const { h, r, g, b, spec, rough } = C, mott = F.fbm(16, 16, 4, 61), bl = blur(mask, C.S, 1.5 * C.P, 1);
  for (let i = 0; i < C.N; i++) {
    const a = bl[i]; if (a < 0.02) continue;
    const thick = c01(a * (0.7 + mott[i] * 0.6));
    const t = sstep(0.02, 0.35, thick);
    const fr = sstep(0.4, 0.95, thick);
    const br = lerp(0.24, 0.3, fr) * (0.8 + mott[i] * 0.4), bg = lerp(0.03, 0.012, fr), bb = lerp(0.02, 0.012, fr);
    const k = 0.45 + 0.55 * (1 - t);
    r[i] = lerp(r[i], r[i] * k * 0.3 + br, t); g[i] = lerp(g[i], g[i] * k * 0.1 + bg, t); b[i] = lerp(b[i], b[i] * k * 0.1 + bb, t);
    h[i] += thick * 0.04;
    spec[i] = lerp(spec[i], 0.55 * wet, fr); rough[i] = lerp(rough[i], lerp(0.6, 0.18, wet), fr);
  }
}

function mossify(C, F, amt, seed = 21) {
  const { S, h, r, g, b, spec, rough } = C;
  const w = F.wfbm(6, 5, seed, 0.12), fine = F.fbm(64, 64, 2, 23), cl = F.fbm(24, 24, 3, 24), hb = blur(h, S, 6 * C.P, 1);
  for (let i = 0; i < C.N; i++) {
    const cav = (hb[i] - h[i]) * 3 + (0.5 - h[i]) * 0.6;
    const v = w[i] + cav * 0.35 + (cl[i] - 0.5) * 0.25;
    const t = sstep(0.62 - amt * 0.25, 0.72 - amt * 0.25, v), damp = sstep(0.45 - amt * 0.25, 0.62 - amt * 0.25, v);
    if (damp > 0) { const k = 1 - damp * 0.35; r[i] *= k * 0.95; g[i] *= k; b[i] *= k * 0.9; }
    if (t <= 0) continue;
    const f = fine[i], c = cl[i];
    const mr = lerp(0.12, 0.34, c) * (0.7 + f * 0.6), mg = lerp(0.2, 0.4, c) * (0.75 + f * 0.5), mb = lerp(0.05, 0.1, c) * (0.7 + f * 0.5);
    r[i] = lerp(r[i], mr, t); g[i] = lerp(g[i], mg, t); b[i] = lerp(b[i], mb, t);
    h[i] += t * (0.06 + f * 0.1 + c * 0.04);
    spec[i] = lerp(spec[i], 0.02, t); rough[i] = lerp(rough[i], 1, t);
  }
}

const MAT = {};
MAT.stone = (C, F) => { stoneWall(C, F); };
MAT.secret = (C, F) => {
  stoneWall(C, F);
  // a faint jagged outline of a hidden door + hairline cracks, barely visible
  const S = C.S, R = rng(99), P = C.P;
  const mask = drawMask(S, (x) => {
    x.lineWidth = 0.9 * P; x.lineJoin = 'round'; x.globalAlpha = 0.9;
    const L = 0.2 * S, Rr = 0.8 * S, T = 0.12 * S, B = 0.98 * S, pts = [];
    const jag = (ax, ay, bx, by) => { const n = 18; for (let k = 0; k <= n; k++) { const t = k / n; pts.push([lerp(ax, bx, t) + (R() - 0.5) * 2.2 * P, lerp(ay, by, t) + (R() - 0.5) * 2.2 * P]); } };
    jag(L, B, L, T); jag(L, T, Rr, T); jag(Rr, T, Rr, B);
    x.beginPath(); pts.forEach((p, k) => (k ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]))); x.stroke();
  });
  applyCracks(C, mask, 0.12, 0.28);
};
MAT.stone_moss = (C, F) => { stoneWall(C, F, { layout: { rows: 4, cols: [2, 3], jit: 0.3, rowJit: 0.18, seed: 12 }, ns: 4, crackSeed: 6, grime: 0.6 }); mossify(C, F, 0.55); };
MAT.stone_blood = (C, F) => {
  stoneWall(C, F, { layout: { rows: 4, cols: [2, 3], jit: 0.3, rowJit: 0.18, seed: 13 }, ns: 6, crackSeed: 8 });
  const R = rng(1313); const ops = bloodOps(C.S, R, { splats: 2, drips: true, smears: 2 });
  applyBlood(C, F, drawMask(C.S, (x) => drawOps(x, C.S, ops)), 0.9);
};
MAT.brick_red = (C, F) => {
  masonry(C, F, { layout: { rows: 10, cols: [4, 4], jit: 0.05, stagger: 0.5, seed: 21 }, ns: 8, mortar: 0.012, bevel: 0.012, chip: 0.008, round: 0.012, relief: 0.5, faceH: 0.75, pitN: 48,
    palette: [[0.55, 0.22, 0.14], [0.48, 0.17, 0.11], [0.6, 0.28, 0.17], [0.4, 0.15, 0.1], [0.52, 0.24, 0.17], [0.32, 0.13, 0.1]], mortarColor: [0.56, 0.53, 0.48], toneVar: 0.3, spec: 0.08, rough: 0.85 });
  // efflorescence (salt haze) and soot
  const ef = F.wfbm(5, 4, 31, 0.1), { r, g, b } = C;
  for (let i = 0; i < C.N; i++) { const t = sstep(0.7, 0.9, ef[i]) * 0.35; r[i] = lerp(r[i], 0.75, t); g[i] = lerp(g[i], 0.72, t); b[i] = lerp(b[i], 0.68, t); }
  applyCracks(C, crackMask(C.S, rng(77), 3, { len: 30, w: 0.5 }), 0.2, 0.5);
  grime(C, F, 0.4, 9);
};
MAT.brick_dark = (C, F) => {
  masonry(C, F, { layout: { rows: 10, cols: [4, 5], jit: 0.12, stagger: 0.5, seed: 22 }, ns: 9, mortar: 0.011, bevel: 0.013, chip: 0.012, round: 0.012, relief: 0.6, faceH: 0.75, pitN: 48,
    palette: [[0.22, 0.18, 0.16], [0.17, 0.14, 0.13], [0.27, 0.21, 0.17], [0.2, 0.17, 0.17], [0.3, 0.2, 0.15]], mortarColor: [0.2, 0.19, 0.18], toneVar: 0.35, spec: 0.1, rough: 0.8 });
  grime(C, F, 0.8, 10, [0.03, 0.03, 0.03]);
  applyCracks(C, crackMask(C.S, rng(78), 4, { len: 40, w: 0.5 }), 0.2, 0.5);
};
MAT.ceil_stone = (C, F) => {
  masonry(C, F, Object.assign({}, STONE, { layout: { rows: 3, cols: [2, 3], jit: 0.35, rowJit: 0.15, seed: 31 }, ns: 12,
    palette: [[0.36, 0.35, 0.33], [0.32, 0.31, 0.3], [0.4, 0.38, 0.35], [0.3, 0.29, 0.29]], mortarColor: [0.18, 0.17, 0.15] }));
  applyCracks(C, crackMask(C.S, rng(31), 4, { len: 50 }), 0.25, 0.5);
  const soot = F.wfbm(4, 5, 33, 0.15), { r, g, b } = C;
  for (let i = 0; i < C.N; i++) { const t = sstep(0.55, 0.9, soot[i]) * 0.4; r[i] *= 1 - t; g[i] *= 1 - t; b[i] *= 1 - t * 0.95; }
};
// ---- wood
const G = { hh: 0 };
function woodGrain(F, seed, rings = 6, warp = 2.2) {
  const S = F.S, m = S - 1, wA = F.fbm(3, 1, 4, seed), wB = F.fbm(8, 2, 3, seed + 1), fib = F.fbm(128, 4, 2, seed + 2), fib2 = F.fbm(32, 2, 3, seed + 3);
  return (x, y, ox, oy, hor) => {
    let X = hor ? y : x, Y = hor ? x : y; X = (X + ox) & m; Y = (Y + oy) & m;
    const j = Y * S + X, p = fract(X * rings / S + wA[j] * warp + wB[j] * 0.35);
    const band = p < 0.82 ? sstep(0.4, 0.82, p) : 1 - (p - 0.82) / 0.18;
    const f = fib[j], f2 = fib2[j];
    G.hh = -band * 0.05 + (f - 0.5) * 0.07;
    return c01(0.78 - band * 0.42 - (f - 0.5) * 0.5 - (f2 - 0.5) * 0.4);
  };
}
function setWood(C, i, tone, dark, light, k = 1) {
  C.r[i] = lerp(dark[0], light[0], tone) * k; C.g[i] = lerp(dark[1], light[1], tone) * k; C.b[i] = lerp(dark[2], light[2], tone) * k;
}
MAT.floor_wood = (C, F) => {
  const { S, P, h, spec, rough } = C, W = woodGrain(F, 61, 5);
  const L = rowLayout(S, { rows: 6, cols: [1, 2], jit: 0.45, seed: 62 }), wear = F.fbm(3, 3, 4, 63), sc = F.fbm(6, 48, 3, 64);
  const dark = [0.17, 0.09, 0.045], light = [0.5, 0.31, 0.16];
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const c = L.id[i] * 8, cl = L.cell;
    const tone = W(x, y, (cl[c] * S) | 0, (cl[c + 1] * S) | 0, true);
    const gap = sstep(0.4 * P, 1.6 * P, L.ey[i]) * sstep(0.3 * P, 1.4 * P, L.ex[i]);
    const pk = 0.8 + cl[c + 2] * 0.35, hue = (cl[c + 3] - 0.5) * 0.08;
    setWood(C, i, tone, dark, light, pk * lerp(0.25, 1, gap));
    C.r[i] *= 1 + hue; C.b[i] *= 1 - hue;
    const wv = sstep(0.45, 0.8, wear[i]) * 0.25 + sstep(0.6, 0.9, sc[i]) * 0.1;
    C.r[i] = lerp(C.r[i], 0.42, wv * 0.5); C.g[i] = lerp(C.g[i], 0.3, wv * 0.5); C.b[i] = lerp(C.b[i], 0.2, wv * 0.5);
    h[i] = 0.6 + G.hh + (cl[c + 4] - 0.5) * 0.06 + (L.lv[i] - 0.5) * 0.03 - (1 - gap) * 0.45 + (1 - sstep(0, 5 * P, Math.min(L.ey[i], L.ex[i]))) * -0.04;
    spec[i] = lerp(0.05, 0.45, gap) * (1 - wv); rough[i] = lerp(0.3, 0.7, wv) + (1 - gap) * 0.3;
  }
  // nail pairs near butt joints
  const nm = new Float32Array(C.N);
  for (let r = 0; r < 6; r++) {
    // nails: scan row for each plank start
    const yc = (r + 0.5) * S / 6;
    for (let x = 0; x < S; x++) { const i = (yc | 0) * S + x; if (Math.abs(L.ex[i] - 7 * P) < 0.5 && L.lu[i] < 0.5) { disc2(nm, S, x, yc - S / 24, 1.6 * P); disc2(nm, S, x, yc + S / 24, 1.6 * P); } }
  }
  for (let i = 0; i < C.N; i++) if (nm[i] > 0) { const t = nm[i]; C.r[i] = lerp(C.r[i], 0.1, t); C.g[i] = lerp(C.g[i], 0.09, t); C.b[i] = lerp(C.b[i], 0.08, t); h[i] += t * 0.03; spec[i] = lerp(spec[i], 0.6, t); }
  C.normal = 1.2;
};
function disc2(mask, S, cx, cy, rad, val = 1, dome = false) { seg(mask, S, cx, cy, cx, cy, rad, val, dome); }

MAT.wood_panel = (C, F) => {
  const { S, P, h, spec, rough } = C, W = woodGrain(F, 41, 7), sh = F.fbm(4, 4, 3, 44);
  const dark = [0.12, 0.05, 0.025], light = [0.44, 0.21, 0.1];
  const rects = [[0.06, 0.075, 0.44, 0.5], [0.56, 0.075, 0.94, 0.5], [0.06, 0.61, 0.44, 0.88], [0.56, 0.61, 0.94, 0.88]];
  const bw = 0.045 * S;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    let hh = 0.6, hor = false, ox = 0, oy = 0, k = 1, sp = 0.4;
    if (v < 0.04) { hor = true; const t = v / 0.04; hh = 0.72 + 0.12 * Math.sin(t * Math.PI) - (t > 0.45 && t < 0.55 ? 0.08 : 0); oy = 37; }
    else if (v > 0.51 && v < 0.6) { hor = true; const t = (v - 0.51) / 0.09; hh = 0.66 + 0.26 * Math.pow(Math.sin(t * Math.PI), 0.6) - (Math.abs(t - 0.3) < 0.04 || Math.abs(t - 0.7) < 0.04 ? 0.07 : 0); oy = 91; }
    else if (v > 0.915) { hor = true; const t = (v - 0.915) / 0.085; hh = 0.8 + (t < 0.15 ? -0.12 * (1 - t / 0.15) : 0) - (t > 0.97 ? 0.1 : 0); oy = 151; k = 0.85; }
    else {
      let inPanel = -1, d = -1e9;
      for (let q = 0; q < 4; q++) { const [a, bq, c, e] = rects[q]; const dd = Math.min(x + 0.5 - a * S, c * S - x - 0.5, y + 0.5 - bq * S, e * S - y - 0.5); if (dd > d) { d = dd; inPanel = q; } }
      if (d > 0) {
        ox = inPanel * 53; oy = inPanel * 29;
        if (d < 1.5 * P) hh = 0.42; else if (d < 3 * P) hh = 0.3; else if (d < 3 * P + bw) hh = 0.32 + 0.3 * sstep(0, 1, (d - 3 * P) / bw); else hh = 0.63;
        k = 1.05;
      } else {
        if (d > -2.5 * P) { const q = (d + 1.25 * P) / (1.25 * P); hh = 0.6 + 0.08 * Math.sqrt(Math.max(0, 1 - q * q)); }
        const du = Math.min(Math.abs(u - 0.5), Math.min(u, 1 - u));
        hor = du > 0.06 + 0.001; ox = 7; oy = hor ? 13 : 0;
      }
    }
    const tone = W(x, y, ox, oy, hor);
    setWood(C, i, tone, dark, light, k * (0.9 + sh[i] * 0.2));
    h[i] = hh + G.hh * 0.5; spec[i] = sp * (0.8 + sh[i] * 0.4); rough[i] = 0.35;
  }
};

// ---- damask wallpaper over a wooden dado
function damaskMotif(x) {
  x.beginPath(); x.moveTo(0, -0.5);
  x.bezierCurveTo(0.18, -0.32, 0.34, -0.12, 0.22, 0.08); x.bezierCurveTo(0.13, 0.24, 0.04, 0.32, 0, 0.48);
  x.bezierCurveTo(-0.04, 0.32, -0.13, 0.24, -0.22, 0.08); x.bezierCurveTo(-0.34, -0.12, -0.18, -0.32, 0, -0.5); x.fill();
  x.fillStyle = '#000'; x.beginPath(); x.moveTo(0, -0.36);
  x.bezierCurveTo(0.12, -0.22, 0.22, -0.08, 0.14, 0.06); x.bezierCurveTo(0.08, 0.16, 0.03, 0.22, 0, 0.32);
  x.bezierCurveTo(-0.03, 0.22, -0.08, 0.16, -0.14, 0.06); x.bezierCurveTo(-0.22, -0.08, -0.12, -0.22, 0, -0.36); x.fill();
  x.fillStyle = '#fff';
  x.beginPath(); x.moveTo(0, -0.24); x.bezierCurveTo(0.07, -0.12, 0.08, 0.0, 0, 0.18); x.bezierCurveTo(-0.08, 0.0, -0.07, -0.12, 0, -0.24); x.fill();
  for (const s of [-1, 1]) {
    x.save(); x.scale(s, 1);
    x.beginPath(); x.ellipse(0.075, -0.02, 0.05, 0.022, -0.6, 0, TAU); x.fill();
    x.beginPath(); x.ellipse(0.34, -0.3, 0.11, 0.04, -0.9, 0, TAU); x.fill();
    x.beginPath(); x.ellipse(0.36, 0.22, 0.1, 0.035, 0.8, 0, TAU); x.fill();
    x.lineWidth = 0.028; x.beginPath(); x.arc(0.3, 0.0, 0.1, -1.9, 1.6); x.stroke();
    x.beginPath(); x.arc(0.38, 0.03, 0.035, 0, TAU); x.fill();
    x.lineWidth = 0.02; x.beginPath(); x.moveTo(0.22, 0.08); x.quadraticCurveTo(0.42, 0.1, 0.48, -0.08); x.stroke();
    x.restore();
  }
  x.beginPath(); x.arc(0, -0.56, 0.04, 0, TAU); x.fill();
  x.beginPath(); x.moveTo(-0.06, -0.52); x.quadraticCurveTo(0, -0.66, 0.06, -0.52); x.fill();
}
function smallFlower(x) { for (let k = 0; k < 4; k++) { x.save(); x.rotate(k * Math.PI / 2); x.beginPath(); x.ellipse(0, -0.12, 0.05, 0.11, 0, 0, TAU); x.fill(); x.restore(); } x.beginPath(); x.arc(0, 0, 0.04, 0, TAU); x.fill(); }
function wallpaper(C, F, o) {
  const { S, P, h, r, g, b, spec, rough } = C;
  const motif = drawMask(S, (x) => tiled(x, S, () => {
    const ms = 0.36 * S;
    for (let cx = 0; cx < 2; cx++) for (let cy = 0; cy < 2; cy++) {
      x.save(); x.translate((cx * 0.5 + 0.25) * S, (cy * 0.5 + (cx ? 0.5 : 0.25)) * S); x.scale(ms, ms); damaskMotif(x); x.restore();
      x.save(); x.translate(cx * 0.5 * S, (cy * 0.5 + (cx ? 0.125 : 0.375)) * S); x.scale(ms * 0.8, ms * 0.8); smallFlower(x); x.restore();
    }
  }));
  const W = woodGrain(F, 71, 6), fade = F.fbm(3, 3, 4, 72), stain = F.wfbm(4, 5, 73, 0.1), peel = F.wfbm(5, 5, 74, 0.08), fine = F.fbm(64, 64, 2, 75), pap = F.fbm(128, 128, 1, 76);
  const dark = [0.1, 0.05, 0.025], light = [0.38, 0.19, 0.09];
  const ground = o.ground, ink = o.ink, PV = 0.635;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    if (v < PV) {
      let mt = motif[i];
      if (o.stripes) { const su = fract(u * 8); mt = Math.max(mt * 0.9, (su > 0.46 && su < 0.54 ? 0.55 : 0)); }
      const fd = sstep(0.3, 0.9, fade[i]) * 0.45;
      let cr = lerp(ground[0], ink[0], mt), cg = lerp(ground[1], ink[1], mt), cb = lerp(ground[2], ink[2], mt);
      cr = lerp(cr, 0.62, fd); cg = lerp(cg, 0.58, fd); cb = lerp(cb, 0.5, fd);
      const pn = 0.93 + pap[i] * 0.1 + (fine[i] - 0.5) * 0.08; cr *= pn; cg *= pn; cb *= pn;
      // water stain with tide line
      const s = stain[i], st = sstep(0.68, 0.76, s), tide = sstep(0.68, 0.71, s) * (1 - sstep(0.71, 0.76, s));
      cr = lerp(cr, cr * 0.85 + 0.08, st * 0.6) - tide * 0.12; cg = lerp(cg, cg * 0.8 + 0.05, st * 0.6) - tide * 0.13; cb = lerp(cb, cb * 0.6, st * 0.6) - tide * 0.12;
      // vertical seams + peeling
      const ds = Math.min(Math.abs(u - 0.5), Math.min(u, 1 - u));
      const pv = peel[i] + sstep(0.06, 0, ds) * 0.28 + sstep(0.12, 0, v) * 0.22 + sstep(PV - 0.08, PV, v) * 0.1;
      let hh = 0.55 + mt * 0.02 + (fine[i] - 0.5) * 0.02;
      let sp = 0.08 + mt * o.inkSpec, ro = 0.8 - mt * 0.3;
      if (ds < 0.0025) { cr *= 0.7; cg *= 0.7; cb *= 0.7; hh -= 0.02; }
      const TH = 0.86;
      if (pv > TH) { // exposed plaster
        const pl = 0.62 + (fine[i] - 0.5) * 0.15 + (pap[i] - 0.5) * 0.05;
        const sh = sstep(TH + 0.04, TH, pv) * 0.45; // shadow under the curled edge
        cr = pl * 0.95 * (1 - sh); cg = pl * 0.9 * (1 - sh); cb = pl * 0.8 * (1 - sh); hh = 0.45 + (fine[i] - 0.5) * 0.06; sp = 0.02; ro = 0.95;
      } else if (pv > TH - 0.03) { // curled paper rim, showing its pale back
        const t = (pv - (TH - 0.03)) / 0.03;
        cr = lerp(cr, 0.72, t * 0.8); cg = lerp(cg, 0.68, t * 0.8); cb = lerp(cb, 0.6, t * 0.8); hh += 0.12 * Math.sin(t * Math.PI * 0.9);
      }
      r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = sp; rough[i] = ro;
    } else if (v < PV + 0.055) { // chair rail
      const t = (v - PV) / 0.055, tone = W(x, y, 3, 77, true);
      setWood(C, i, tone, dark, light, 1.05);
      h[i] = 0.7 + 0.25 * Math.pow(Math.sin(t * Math.PI), 0.5) - (Math.abs(t - 0.25) < 0.05 ? 0.06 : 0) + G.hh * 0.4; spec[i] = 0.45; rough[i] = 0.3;
    } else if (v > 0.925) { // baseboard
      const t = (v - 0.925) / 0.075, tone = W(x, y, 5, 33, true);
      setWood(C, i, tone, dark, light, 0.85); h[i] = 0.78 - (t < 0.12 ? (1 - t / 0.12) * 0.12 : 0) + G.hh * 0.4; spec[i] = 0.4; rough[i] = 0.35;
    } else { // beadboard
      const pu = fract(u * 8), pi = Math.floor(u * 8), tone = W(x, y, pi * 41, pi * 17, false);
      const dg = Math.min(pu, 1 - pu) * S / 8;
      setWood(C, i, tone, dark, light, 0.95 + ihash(pi, 3, 3) * 0.12);
      let hh = 0.62; if (dg < 1.2 * P) hh = 0.38; else if (dg < 3.5 * P) hh = 0.5 + 0.1 * Math.sin((dg - 1.2 * P) / (2.3 * P) * Math.PI);
      h[i] = hh + G.hh * 0.4; spec[i] = 0.4; rough[i] = 0.35;
    }
  }
  // grime above the rail & on the paper top
  const gm = F.fbm(32, 2, 3, 78);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const v = y / S; if (v < PV) { const t = (sstep(PV - 0.12, PV, v) * 0.3 + sstep(0.08, 0, v) * 0.3) * gm[i]; r[i] *= 1 - t; g[i] *= 1 - t; b[i] *= 1 - t * 0.9; } }
  applyCracks(C, crackMask(S, rng(79), 3, { len: 40, w: 0.45 }), 0.1, 0.4);
}
MAT.wallpaper = (C, F) => wallpaper(C, F, { ground: [0.36, 0.08, 0.09], ink: [0.62, 0.46, 0.24], inkSpec: 0.3 });
MAT.wallpaper_green = (C, F) => wallpaper(C, F, { ground: [0.17, 0.26, 0.19], ink: [0.5, 0.48, 0.3], inkSpec: 0.2, stripes: true });

MAT.ceil_wood = (C, F) => {
  const { S, P, h, spec, rough } = C, W = woodGrain(F, 81, 6), Wb = woodGrain(F, 85, 4, 3), sh = F.fbm(5, 5, 4, 82), adze = F.fbm(16, 4, 3, 83);
  const dark = [0.08, 0.045, 0.025], light = [0.32, 0.18, 0.09], bd = [0.06, 0.035, 0.02], bl = [0.25, 0.14, 0.07];
  const bwid = 0.17 * S;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const ly = (y + 0.5) % (S / 2), db = Math.abs(ly - S / 4); // beams centred at S/4 and 3S/4 (rows)
    if (db < bwid / 2) {
      const e = bwid / 2 - db, ch = 3 * P;
      const tone = Wb(x, y, 0, y < S / 2 ? 0 : 97, true);
      setWood(C, i, tone, bd, bl, 0.9 + (adze[i] - 0.5) * 0.25);
      h[i] = 0.75 + (e < ch ? -0.25 * (1 - e / ch) : 0) + (adze[i] - 0.5) * 0.08 + G.hh * 0.6; spec[i] = 0.1; rough[i] = 0.7;
    } else {
      const pu = fract((x + 0.5) / S * 6), pi = Math.floor((x + 0.5) / S * 6), dg = Math.min(pu, 1 - pu) * S / 6;
      const tone = W(x, y, pi * 31, pi * 57, false);
      const dist = db - bwid / 2, sha = 1 - 0.45 * Math.exp(-dist / (8 * P));
      setWood(C, i, tone, dark, light, (0.85 + ihash(pi, 7, 7) * 0.25) * sha * (dg < 1.2 * P ? 0.4 : 1));
      h[i] = 0.25 + G.hh * 0.5 - (dg < 1.2 * P ? 0.12 : 0); spec[i] = 0.12; rough[i] = 0.7;
    }
    C.r[i] *= 0.85 + sh[i] * 0.3; C.g[i] *= 0.85 + sh[i] * 0.3; C.b[i] *= 0.85 + sh[i] * 0.3;
  }
  // iron nails along beams
  const nm = new Float32Array(C.N);
  for (let k = 0; k < 6; k++) for (const yy of [S / 4, 3 * S / 4]) { const xx = (k + 0.5) * S / 6; disc2(nm, S, xx, yy - bwid * 0.3, 2.2 * P, 1, true); disc2(nm, S, xx, yy + bwid * 0.3, 2.2 * P, 1, true); }
  for (let i = 0; i < C.N; i++) if (nm[i] > 0) { const t = Math.min(1, nm[i] * 3); C.r[i] = lerp(C.r[i], 0.12, t); C.g[i] = lerp(C.g[i], 0.11, t); C.b[i] = lerp(C.b[i], 0.1, t); h[i] += nm[i] * 0.08; spec[i] = lerp(spec[i], 0.5, t); }
};

MAT.bookshelf = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(505), W = woodGrain(F, 51, 6), fine = F.fbm(64, 64, 2, 52), lea = F.fbm(24, 24, 3, 53);
  const dark = [0.1, 0.05, 0.025], light = [0.36, 0.19, 0.09];
  const shelves = 4, uh = S / shelves, board = 0.05 * S, post = 0.035 * S;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const ly = (y + 0.5) % uh;
    if (ly >= uh - board) { const t = (ly - (uh - board)) / board; const tone = W(x, y, 0, Math.floor(y / uh) * 61, true); setWood(C, i, tone, dark, light, 1); h[i] = 0.9 + (t < 0.15 ? -0.2 * (1 - t / 0.15) : 0) + G.hh * 0.4 - (t > 0.93 ? 0.15 : 0); spec[i] = 0.3; rough[i] = 0.45; }
    else if (x + 0.5 < post || x + 0.5 > S - post) { const dd = Math.min(x + 0.5, S - x - 0.5); const tone = W(x, y, 23, 0, false); setWood(C, i, tone, dark, light, 1); h[i] = 0.95 - (Math.abs(dd - post) < 1.5 * P ? 0.2 : 0) + G.hh * 0.4; spec[i] = 0.3; rough[i] = 0.45; }
    else { const tone = W(x, y, 77, 5, false); const sh = sstep(uh - board, 0, ly); setWood(C, i, tone, dark, light, 0.25 + 0.15 * (1 - sh)); h[i] = 0.02; spec[i] = 0.05; rough[i] = 0.9; }
  }
  const pal = [[0.42, 0.07, 0.06], [0.1, 0.24, 0.13], [0.33, 0.2, 0.1], [0.08, 0.1, 0.24], [0.1, 0.085, 0.075], [0.5, 0.4, 0.26], [0.3, 0.06, 0.15], [0.45, 0.25, 0.08], [0.2, 0.28, 0.3]];
  for (let s = 0; s < shelves; s++) {
    const bottom = (s + 1) * uh - board, top = s * uh + 3 * P, avail = bottom - top;
    let x = post + R() * 2 * P;
    while (true) {
      const w = (5 + R() * R() * 14) * P; if (x + w > S - post - 1) break;
      if (R() < 0.06) { x += w * 1.2; continue; }
      const bh = avail * (0.6 + R() * 0.36), y0 = bottom - bh, col = pal[(R() * pal.length) | 0], gilt = R() < 0.6, tk = 0.85 + R() * 0.3;
      const bands = R() < 0.7, lab = R() < 0.55, labC = R() < 0.6 ? [0.05, 0.04, 0.035] : [col[0] * 0.45, col[1] * 0.45, col[2] * 0.45];
      const gold = gilt ? [0.75, 0.56, 0.22] : [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55];
      for (let py = Math.floor(y0); py < Math.ceil(bottom); py++) for (let px = Math.floor(x); px < Math.ceil(x + w); px++) {
        const fx = px + 0.5, fy = py + 0.5; if (fx < x || fx > x + w || fy < y0) continue;
        const i = py * S + (px & C.m), t = (fx - x) / w, ty = (fy - y0) / bh, prof = Math.sqrt(Math.max(0, 1 - (2 * t - 1) * (2 * t - 1)));
        let cr = col[0] * tk, cg = col[1] * tk, cb = col[2] * tk, hh = 0.45 + 0.22 * Math.sqrt(prof), sp = 0.22, ro = 0.55;
        const lt = (lea[i] - 0.5) * 0.35 + (fine[i] - 0.5) * 0.15; cr *= 1 + lt; cg *= 1 + lt; cb *= 1 + lt;
        const edgeW = 1 - prof; cr += edgeW * 0.05; cg += edgeW * 0.04; cb += edgeW * 0.03;
        if (ty < 0.02) { hh -= 0.05; cr *= 0.7; cg *= 0.7; cb *= 0.7; }
        const bandAt = (c) => Math.abs(ty - c) < 2.2 * P / bh;
        if (bands && (bandAt(0.1) || bandAt(0.9) || bandAt(0.14) || bandAt(0.86))) { cr = gold[0]; cg = gold[1]; cb = gold[2]; hh += 0.04; sp = gilt ? 0.75 : 0.3; ro = 0.35; }
        if (lab && ty > 0.28 && ty < 0.42 && t > 0.15 && t < 0.85) {
          cr = labC[0]; cg = labC[1]; cb = labC[2]; hh -= 0.015;
          if (gilt && (Math.abs(ty - 0.295) < 0.005 || Math.abs(ty - 0.405) < 0.005)) { cr = gold[0]; cg = gold[1]; cb = gold[2]; sp = 0.7; }
        }
        r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = sp; rough[i] = ro;
      }
      x += w + (R() < 0.2 ? R() * 1.5 * P : 0.3 * P);
    }
  }
  // dust on boards
  const d = F.fbm(16, 16, 3, 54);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const ly = (y + 0.5) % uh; if (ly >= uh - board && ly < uh - board + 2 * P) { const t = d[i] * 0.4; r[i] = lerp(r[i], 0.4, t); g[i] = lerp(g[i], 0.36, t); b[i] = lerp(b[i], 0.3, t); } }
  C.ao = 1.1;
};

MAT.door_wood = (C, F) => {
  const { S, P, h, spec, rough } = C, W = woodGrain(F, 91, 5), rust = F.wfbm(8, 4, 92, 0.06), fine = F.fbm(64, 64, 2, 93), sh = F.fbm(4, 4, 3, 94);
  const dark = [0.1, 0.055, 0.03], light = [0.36, 0.21, 0.11];
  const bands = [0.14, 0.5, 0.86], bh = 0.036 * S, planks = 5, pw = S / planks;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const v = (y + 0.5) / S, pi = Math.floor((x + 0.5) / pw), pu = ((x + 0.5) - pi * pw), dg = Math.min(pu, pw - pu);
    let band = -1; for (const bc of bands) { const d = bh - Math.abs(v * S - bc * S); if (d > 0) band = d; }
    if (band > 0) {
      const ir = c01((rust[i] - 0.55) * 4 + (fine[i] - 0.5) * 0.6), t = 0.15 + fine[i] * 0.06;
      C.r[i] = lerp(t, 0.36, ir); C.g[i] = lerp(t, 0.17, ir); C.b[i] = lerp(t * 1.05, 0.07, ir);
      h[i] = 0.82 + Math.min(band, 2.5 * P) / (2.5 * P) * 0.08 + (fine[i] - 0.5) * 0.05 * (1 + ir); spec[i] = lerp(0.5, 0.08, ir); rough[i] = lerp(0.45, 0.9, ir);
    } else {
      const tone = W(x, y, pi * 47, pi * 13, false);
      setWood(C, i, tone, dark, light, (0.85 + ihash(pi, 1, 9) * 0.25) * (0.85 + sh[i] * 0.3) * (dg < 1.4 * P ? 0.35 : 1));
      h[i] = 0.55 + G.hh * 0.9 + (dg < 1.4 * P ? -0.25 : dg < 3 * P ? -0.06 * (1 - (dg - 1.4 * P) / (1.6 * P)) : 0); spec[i] = 0.12; rough[i] = 0.7;
    }
    // edge gap of the door leaf
    const de = Math.min(x + 0.5, S - x - 0.5, y + 0.5, S - y - 0.5);
    if (de < 2 * P) { const k = de / (2 * P); C.r[i] *= 0.3 + k * 0.7; C.g[i] *= 0.3 + k * 0.7; C.b[i] *= 0.3 + k * 0.7; h[i] -= (1 - k) * 0.2; }
  }
  // rivets on bands, ring pull
  const rv = new Float32Array(C.N);
  for (const bc of bands) for (let k = 0; k < planks; k++) { disc2(rv, S, (k + 0.5) * pw, bc * S, 3.4 * P, 1, true); }
  const ring = new Float32Array(C.N);
  const cx = 0.78 * S, cy = 0.66 * S, RR = 0.055 * S;
  for (let a = 0; a < 64; a++) { const a0 = a / 64 * TAU, a1 = (a + 1) / 64 * TAU; seg(ring, S, cx + Math.sin(a0) * RR, cy - RR + RR - Math.cos(a0) * RR + RR * 0, cx + Math.sin(a1) * RR, cy - Math.cos(a1) * RR, 2.6 * P, 1, true); }
  disc2(rv, S, cx, cy - RR, 6 * P, 1, true);
  for (let i = 0; i < C.N; i++) {
    const t = Math.max(rv[i], ring[i]); if (t <= 0) continue;
    const k = Math.min(1, t * 4);
    C.r[i] = lerp(C.r[i], 0.2 + t * 0.12, k); C.g[i] = lerp(C.g[i], 0.19 + t * 0.1, k); C.b[i] = lerp(C.b[i], 0.18 + t * 0.1, k);
    h[i] = Math.max(h[i], 0.85 + t * 0.15 + (ring[i] > 0 ? 0.05 : 0)); spec[i] = 0.6; rough[i] = 0.35;
  }
  C.normal = 1.2;
};
// ---- metal / tech
function metalBase(C, F, o) {
  const { h, r, g, b, spec, rough } = C, sd = o.seed || 101;
  const br = F.fbm(2, 96, 2, sd), mott = F.fbm(6, 6, 4, sd + 1), fine = F.fbm(64, 64, 2, 103), col = o.color;
  for (let i = 0; i < C.N; i++) {
    const t = 1 + (br[i] - 0.5) * (o.brush ?? 0.14) + (mott[i] - 0.5) * 0.3 + (fine[i] - 0.5) * 0.07;
    r[i] = col[0] * t; g[i] = col[1] * t; b[i] = col[2] * t;
    h[i] = 0.5 + (mott[i] - 0.5) * 0.04 + (fine[i] - 0.5) * 0.01;
    spec[i] = (o.spec ?? 0.6) * (0.75 + mott[i] * 0.5); rough[i] = (o.rough ?? 0.35) + (fine[i] - 0.5) * 0.12 + (1 - mott[i]) * 0.1;
  }
}
function scratches(C, R, count, o = {}) {
  const S = C.S, P = C.P, mask = new Float32Array(C.N);
  for (let k = 0; k < count; k++) {
    let x = R() * S, y = R() * S, a = o.dir != null ? o.dir + (R() - 0.5) * 0.6 : R() * TAU; const L = (8 + R() * (o.len || 40)) * P, n = 4;
    for (let s = 0; s < n; s++) { a += (R() - 0.5) * 0.15; const nx = x + Math.cos(a) * L / n, ny = y + Math.sin(a) * L / n; seg(mask, S, x, y, nx, ny, 0.35 * P, 0.4 + R() * 0.6); x = nx; y = ny; }
  }
  const { h, r, g, b, spec, rough } = C, br = o.bright ?? 0.25;
  for (let i = 0; i < C.N; i++) { const t = mask[i]; if (t <= 0) continue; r[i] += t * br; g[i] += t * br; b[i] += t * br; h[i] -= t * 0.03; spec[i] = Math.min(1, spec[i] + t * 0.3); rough[i] = lerp(rough[i], 0.25, t); }
}
function rustify(C, F, mask, amt = 1) {
  const { h, r, g, b, spec, rough } = C, n = F.fbm(24, 24, 3, 111), n2 = F.fbm(96, 96, 1, 112);
  for (let i = 0; i < C.N; i++) {
    const t = c01(mask[i] * amt); if (t <= 0) continue;
    const q = n[i], tt = sstep(0.1, 0.5, t + (n2[i] - 0.5) * 0.4);
    const rr = lerp(0.24, 0.5, q), gg = lerp(0.1, 0.24, q), bb = lerp(0.04, 0.08, q);
    r[i] = lerp(r[i], rr, tt); g[i] = lerp(g[i], gg, tt); b[i] = lerp(b[i], bb, tt);
    h[i] += tt * (n2[i] - 0.3) * 0.05; spec[i] = lerp(spec[i], 0.05, tt); rough[i] = lerp(rough[i], 0.95, tt);
  }
}
// raised (o.h > base) or recessed block, coordinates in uv. o.col colour; o.groove draws a seam gap around it.
function panel(C, x0, y0, x1, y1, o = {}) {
  const { S, P, m, h, r, g, b, spec, rough } = C;
  const X0 = x0 * S, Y0 = y0 * S, X1 = x1 * S, Y1 = y1 * S, cx = (X0 + X1) / 2, cy = (Y0 + Y1) / 2, hw = (X1 - X0) / 2, hh = (Y1 - Y0) / 2;
  const rad = (o.radius || 0) * S, bev = Math.max(0.6, (o.bevel ?? 0.008) * S), gr = o.groove ? 1.6 * P : 0;
  for (let py = Math.floor(Y0 - gr - 2); py <= Math.ceil(Y1 + gr + 2); py++) for (let px = Math.floor(X0 - gr - 2); px <= Math.ceil(X1 + gr + 2); px++) {
    const d = -sdBox(px + 0.5, py + 0.5, cx, cy, hw, hh, rad), i = (py & m) * S + (px & m);
    if (gr && d > -gr && d < 0.6 * P) { const k = 1 - Math.abs(d + gr * 0.35) / gr; h[i] -= 0.12 * c01(k + 0.3); r[i] *= 0.45; g[i] *= 0.45; b[i] *= 0.45; }
    if (d <= 0) continue;
    const t = o.hard ? c01(d + 0.5) : sstep(0, bev, d);
    if (o.h != null) h[i] = lerp(h[i], o.h + (o.hn ? o.hn[i] * 0.02 : 0), t);
    if (o.col) { const c = o.col, k = o.shade ? 1 + (o.shade[i] - 0.5) * 0.25 : 1; r[i] = lerp(r[i], c[0] * k, t); g[i] = lerp(g[i], c[1] * k, t); b[i] = lerp(b[i], c[2] * k, t); }
    if (o.edge && t < 1 && t > 0) { const e = t * (1 - t) * 4 * o.edge; r[i] += e; g[i] += e; b[i] += e; }
    if (o.spec != null) spec[i] = lerp(spec[i], o.spec, t);
    if (o.rough != null) rough[i] = lerp(rough[i], o.rough, t);
    if (o.fn) o.fn(i, d, t, (px + 0.5 - X0) / (X1 - X0), (py + 0.5 - Y0) / (Y1 - Y0));
  }
}
function setE(C, i, c, k = 1) { emis(C); C.er[i] = Math.max(C.er[i], c[0] * k); C.eg[i] = Math.max(C.eg[i], c[1] * k); C.eb[i] = Math.max(C.eb[i], c[2] * k); }
// domed light / LED (glass) with emissive glow
function lamp(C, cx, cy, rad, col, intensity = 1, housing = true) {
  const { S, P } = C, R = rad * S;
  if (housing) panel(C, cx - rad * 1.5, cy - rad * 1.5, cx + rad * 1.5, cy + rad * 1.5, { radius: rad * 1.5, h: 0.62, col: [0.06, 0.06, 0.065], bevel: 0.004, spec: 0.5, rough: 0.4 });
  const mk = new Float32Array(C.N); disc2(mk, S, cx * S, cy * S, R, 1, true);
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const t = mk[i]; if (t <= 0) continue;
    const k = c01(t * 3);
    C.r[i] = lerp(C.r[i], col[0] * 0.6 + 0.1, k); C.g[i] = lerp(C.g[i], col[1] * 0.6 + 0.1, k); C.b[i] = lerp(C.b[i], col[2] * 0.6 + 0.1, k);
    C.h[i] = Math.max(C.h[i], 0.62 + t * 0.12); C.spec[i] = 0.95; C.rough[i] = 0.08;
    const e = intensity * (0.55 + 0.45 * t) * k; C.er[i] = Math.max(C.er[i], Math.min(1, col[0] * e + t * t * 0.35 * intensity)); C.eg[i] = Math.max(C.eg[i], Math.min(1, col[1] * e + t * t * 0.35 * intensity)); C.eb[i] = Math.max(C.eb[i], Math.min(1, col[2] * e + t * t * 0.35 * intensity));
  }
}
function screws(C, pts, rad = 0.011) {
  const { S, P } = C, mk = new Float32Array(C.N), sl = new Float32Array(C.N);
  for (const [x, y, a = 0.6] of pts) { disc2(mk, S, x * S, y * S, rad * S, 1, true); const R = rad * S * 0.75; seg(sl, S, x * S - Math.cos(a) * R, y * S - Math.sin(a) * R, x * S + Math.cos(a) * R, y * S + Math.sin(a) * R, 0.5 * P, 1); }
  for (let i = 0; i < C.N; i++) {
    const t = mk[i]; if (t <= 0) continue; const k = c01(t * 4);
    C.r[i] = lerp(C.r[i], 0.42, k); C.g[i] = lerp(C.g[i], 0.42, k); C.b[i] = lerp(C.b[i], 0.43, k);
    C.h[i] = Math.max(C.h[i], C.h[i] + t * 0.08) - sl[i] * t * 0.08; C.spec[i] = 0.7; C.rough[i] = 0.3;
    if (sl[i] > 0 && t > 0.2) { C.r[i] *= 0.4; C.g[i] *= 0.4; C.b[i] *= 0.4; }
  }
}
function rivetField(C, pts, rad) {
  const { S } = C, mk = new Float32Array(C.N);
  for (const [x, y] of pts) disc2(mk, S, x, y, rad, 1, true);
  for (let i = 0; i < C.N; i++) { const t = mk[i]; if (t <= 0) continue; C.h[i] += t * 0.16; const k = 1 + t * 0.25; C.r[i] *= k; C.g[i] *= k; C.b[i] *= k; C.spec[i] = Math.min(1, C.spec[i] + t * 0.2); }
  return mk;
}
function plates(C, L, w, P) { // seam grooves between layout cells
  for (let i = 0; i < C.N; i++) {
    const e = Math.min(L.ex[i], L.ey[i]);
    if (e < w) { const k = e / w; C.h[i] -= (1 - k) * 0.25; const f = 0.35 + 0.65 * k; C.r[i] *= f; C.g[i] *= f; C.b[i] *= f; }
    else if (e < w + 2 * P) { const k = 1 - (e - w) / (2 * P); C.r[i] += k * 0.06; C.g[i] += k * 0.06; C.b[i] += k * 0.06; }
  }
}
MAT.metal_panel = (C, F) => {
  const { S, P } = C, R = rng(201);
  metalBase(C, F, { color: [0.42, 0.44, 0.46], seed: 201 });
  const L = rowLayout(S, { rows: 2, cols: [2, 2], stagger: 0.5, seed: 202 });
  for (let i = 0; i < C.N; i++) { const c = L.id[i] * 8; const t = 0.9 + L.cell[c] * 0.18; C.r[i] *= t; C.g[i] *= t; C.b[i] *= t * (0.98 + L.cell[c + 1] * 0.04); C.h[i] += (L.lu[i] - 0.5) * (L.cell[c + 2] - 0.5) * 0.06; }
  plates(C, L, 1.6 * P, P);
  // rivets along plate edges
  const pts = [], inset = 0.035 * S, n = 8;
  for (let rI = 0; rI < 2; rI++) { const y0 = rI * S / 2; for (let k = 0; k < n * 2; k++) { pts.push([(k + 0.5) * S / (n * 2), y0 + inset], [(k + 0.5) * S / (n * 2), y0 + S / 2 - inset]); } for (let k = 0; k < n / 2; k++) { const xo = (rI % 2) * S / 4; for (const xx of [xo + inset, xo + S / 2 - inset]) pts.push([xx, y0 + (k + 0.5) * S / 2 / (n / 2) * 1, 0]); } }
  const rm = rivetField(C, pts.map((p) => [p[0], p[1]]), 2.6 * P);
  // rust around rivets, seams and drip streaks
  const st = new Float32Array(C.N);
  for (const [x, y] of pts) if (R() < 0.2) seg(st, S, x, y, x, y + (8 + R() * R() * 50) * P, (0.8 + R() * 1.2) * P, 0.35 + R() * 0.45);
  const sb = blur(st, S, 1.5 * P, 2), rn = F.wfbm(6, 4, 205, 0.08), mask = new Float32Array(C.N), bl = blur(rm, S, 3 * P, 1);
  for (let i = 0; i < C.N; i++) { const e = Math.min(L.ex[i], L.ey[i]); mask[i] = Math.max(sb[i] * 1.2, bl[i] * rn[i] * 1.6, sstep(4 * P, 0, e) * sstep(0.45, 0.8, rn[i]), sstep(0.8, 0.95, rn[i]) * 0.7); }
  rustify(C, F, mask, 1);
  scratches(C, R, 40, { len: 30 });
  grime(C, F, 0.35, 207);
  C.normal = 1.2;
};
MAT.hazard = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(211);
  metalBase(C, F, { color: [0.4, 0.41, 0.42], seed: 211, spec: 0.55 });
  const chip = F.wfbm(12, 4, 212, 0.05), big = F.fbm(4, 4, 3, 213), fine = F.fbm(64, 64, 2, 214);
  const per = S / 4;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const s = fract((x + y + 1) / per), d = Math.min(Math.abs(s - 0.5), s, 1 - s) * per / Math.SQRT2;
    const yel = s < 0.5, aa = sstep(-0.6, 0.6, d);
    const yc = [0.85, 0.62, 0.06], bc = [0.06, 0.055, 0.05];
    let cr = yel ? lerp(bc[0], yc[0], aa * 0.5 + 0.5) : lerp(yc[0], bc[0], aa * 0.5 + 0.5), cg = yel ? lerp(bc[1], yc[1], aa * 0.5 + 0.5) : lerp(yc[1], bc[1], aa * 0.5 + 0.5), cb = yel ? lerp(bc[2], yc[2], aa * 0.5 + 0.5) : lerp(yc[2], bc[2], aa * 0.5 + 0.5);
    const t = 0.9 + (big[i] - 0.5) * 0.25 + (fine[i] - 0.5) * 0.08; cr *= t; cg *= t; cb *= t;
    const worn = sstep(0.71, 0.76, chip[i] + (big[i] - 0.5) * 0.15);
    r[i] = lerp(cr, r[i] * 0.9, worn); g[i] = lerp(cg, g[i] * 0.9, worn); b[i] = lerp(cb, b[i] * 0.9, worn);
    h[i] += (1 - worn) * 0.04; spec[i] = lerp(0.25, spec[i], worn); rough[i] = lerp(0.6, rough[i], worn);
  }
  const L = rowLayout(S, { rows: 1, cols: [1, 1], seed: 215, stagger: 0 });
  plates(C, L, 1.8 * P, P);
  const pts = []; for (const yy of [0.04, 0.96]) for (let k = 0; k < 6; k++) pts.push([(k + 0.5) / 6 * S, yy * S]);
  const rm = rivetField(C, pts, 3 * P);
  rustify(C, F, blur(rm, S, 3 * P, 1).map((v, i) => v * 1.5 * chip[i] + sstep(0.78, 0.9, chip[i]) * 0.6), 1);
  scratches(C, R, 50, { len: 25, bright: 0.2 });
  grime(C, F, 0.5, 216);
};
MAT.tech_panel = (C, F) => {
  const { S, P } = C, R = rng(221), sh = F.fbm(5, 5, 3, 222);
  metalBase(C, F, { color: [0.15, 0.16, 0.18], seed: 221, spec: 0.5, rough: 0.4 });
  const lg = [0.43, 0.46, 0.5], mg = [0.3, 0.32, 0.35];
  panel(C, 0.035, 0.035, 0.475, 0.625, { h: 0.68, col: lg, shade: sh, groove: true, bevel: 0.01, edge: 0.08, spec: 0.55, rough: 0.35 });
  panel(C, 0.08, 0.08, 0.43, 0.3, { h: 0.6, col: mg, bevel: 0.008, edge: 0.05 });
  for (let k = 0; k < 5; k++) panel(C, 0.1, 0.37 + k * 0.045, 0.41, 0.39 + k * 0.045, { h: 0.35, col: [0.03, 0.03, 0.035], radius: 0.01, bevel: 0.006, rough: 0.9 });
  // screen
  panel(C, 0.525, 0.045, 0.965, 0.385, { h: 0.72, col: [0.07, 0.075, 0.08], groove: true, bevel: 0.008, edge: 0.06 });
  const scr = [0.56, 0.08, 0.93, 0.35];
  emis(C);
  const txt = F.fbm(64, 64, 1, 224);
  panel(C, ...scr, { h: 0.52, col: [0.015, 0.03, 0.03], bevel: 0.01, spec: 0.95, rough: 0.05, fn: (i, d, t, u, v) => {
    const py = v * (scr[3] - scr[1]) * S, px = u * (scr[2] - scr[0]) * S, line = Math.floor(py / (6 * C.P)), ly = py - line * 6 * C.P;
    let e = 0;
    if (v < 0.62) {
      const ch = Math.floor(px / (4 * C.P)), lx = px - ch * 4 * C.P, len = 6 + ihash(line, 0, 5) * 20;
      if (ch > 1 && ch < len && ly > 1.2 * C.P && ly < 4.8 * C.P && lx < 3 * C.P && ihash(ch, line, 7) > 0.25) e = ihash(ch * 3 + Math.floor(ly / C.P), line, 8) > 0.35 ? 0.9 : 0.3;
    } else {
      const wv = 0.8 + 0.08 * Math.sin(u * 37) * Math.cos(u * 11 + 1) + 0.05 * Math.sin(u * 91);
      const dd = Math.abs(v - wv) * (scr[3] - scr[1]) * S; e = Math.max(c01(1.2 - dd / C.P), 0.25 * c01(1 - dd / (5 * C.P)));
      if (Math.abs(fract(u * 10)) < 0.02 || Math.abs(v - 0.8) < 0.006) e = Math.max(e, 0.18);
    }
    const scan = 0.85 + 0.15 * Math.sin(py * 1.6 / C.P);
    const bg = 0.08 * (1 - u * 0.5);
    C.er[i] = (e * 0.25 + bg * 0.3) * scan * t; C.eg[i] = (e * 0.95 + bg) * scan * t; C.eb[i] = (e * 0.8 + bg * 0.9) * scan * t;
    C.r[i] += C.er[i] * 0.1; C.g[i] += C.eg[i] * 0.15; C.b[i] += C.eb[i] * 0.15;
  } });
  // status LEDs
  const cols = [[0.2, 1, 0.3], [0.2, 1, 0.3], [1, 0.65, 0.1], [1, 0.12, 0.08], [0.2, 0.7, 1]];
  for (let k = 0; k < 5; k++) lamp(C, 0.585 + k * 0.08, 0.45, 0.014, cols[k], k === 3 ? 1.0 : 0.85);
  // caution label
  panel(C, 0.53, 0.515, 0.96, 0.6, { h: 0.66, bevel: 0.003, spec: 0.3, rough: 0.6, fn: (i, d, t, u, v) => {
    const s = fract((u * 0.43 * S + v * 0.085 * S) / (10 * C.P)), yel = s < 0.5 || u > 0.38;
    const c = u > 0.38 ? [0.8, 0.78, 0.7] : yel ? [0.82, 0.6, 0.06] : [0.05, 0.05, 0.05];
    if (u > 0.38 && v > 0.3 && v < 0.7 && ihash(Math.floor(u * 60), Math.floor(v * 4), 3) > 0.4) { c[0] = c[1] = c[2] = 0.1; }
    C.r[i] = lerp(C.r[i], c[0], t); C.g[i] = lerp(C.g[i], c[1], t); C.b[i] = lerp(C.b[i], c[2], t);
  } });
  // lower ribbed panel + light seam
  panel(C, 0.035, 0.685, 0.965, 0.965, { h: 0.66, col: mg, shade: sh, groove: true, bevel: 0.008, edge: 0.08 });
  for (let k = 0; k < 14; k++) panel(C, 0.08 + k * 0.04, 0.72, 0.1 + k * 0.04, 0.93, { h: 0.8, col: lg, radius: 0.008, bevel: 0.009, spec: 0.6, rough: 0.3 });
  panel(C, 0.7, 0.75, 0.92, 0.9, { h: 0.45, col: [0.05, 0.05, 0.055], radius: 0.03, bevel: 0.012 });
  panel(C, 0.73, 0.795, 0.89, 0.855, { h: 0.75, col: [0.5, 0.52, 0.55], radius: 0.03, bevel: 0.01, spec: 0.8, rough: 0.2 });
  panel(C, 0.0, 0.645, 1.0, 0.665, { h: 0.4, col: [0.05, 0.06, 0.07], bevel: 0.002, spec: 0.9, rough: 0.1, fn: (i, d, t, u, v) => { const e = Math.sin(v * Math.PI) * t; setE(C, i, [0.25, 0.75, 1], e * 0.9); C.r[i] += e * 0.15; C.g[i] += e * 0.4; C.b[i] += e * 0.5; } });
  screws(C, [[0.06, 0.06], [0.45, 0.06], [0.06, 0.6], [0.45, 0.6], [0.06, 0.94], [0.94, 0.94], [0.06, 0.71], [0.94, 0.71]]);
  scratches(C, R, 30, { len: 20, bright: 0.15 });
  grime(C, F, 0.35, 226);
  C.normal = 1.1;
};
MAT.tech_pipes = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(231);
  metalBase(C, F, { color: [0.14, 0.15, 0.16], seed: 231, spec: 0.35, rough: 0.55 });
  // ribbed backing wall
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const t = fract((x + 0.5) / S * 16); h[i] = 0.1 + 0.05 * Math.sin(t * Math.PI); const k = 0.8 + 0.25 * Math.sin(t * Math.PI); r[i] *= k; g[i] *= k; b[i] *= k; }
  // horizontal bracket rail
  panel(C, -0.1, 0.8, 1.1, 0.86, { h: 0.45, col: [0.25, 0.24, 0.22], bevel: 0.006, spec: 0.5, rough: 0.5 });
  const pipes = [
    { x: 0.11, r: 0.075, col: [0.6, 0.33, 0.18], sp: 0.8, ro: 0.3, fl: [0.25, 0.7] },
    { x: 0.27, r: 0.04, col: [0.5, 0.52, 0.55], sp: 0.8, ro: 0.25, fl: [0.12] },
    { x: 0.46, r: 0.11, col: [0.28, 0.36, 0.3], sp: 0.4, ro: 0.5, fl: [0.06, 0.62], glow: [0.27, 0.45] },
    { x: 0.66, r: 0.032, col: [0.55, 0.1, 0.07], sp: 0.45, ro: 0.45, fl: [0.4] },
    { x: 0.765, r: 0.032, col: [0.55, 0.1, 0.07], sp: 0.45, ro: 0.45, fl: [0.4] },
    { x: 0.9, r: 0.06, col: [0.48, 0.5, 0.52], sp: 0.75, ro: 0.3, fl: [0.3, 0.9] },
  ];
  const fine = F.fbm(64, 8, 2, 232), mott = F.fbm(4, 8, 3, 233);
  for (const p of pipes) {
    const X = p.x * S, RR = p.r * S, fr = RR * 1.22;
    for (let y = 0; y < S; y++) {
      const v = (y + 0.5) / S;
      let flange = 0; for (const f of p.fl) { const d = Math.abs(v - f) * S; if (d < 0.018 * S) flange = Math.max(flange, d < 0.014 * S ? 1 : 0.6); }
      const glow = p.glow && v > p.glow[0] && v < p.glow[1];
      const rad = flange ? fr : RR;
      for (let px = Math.floor(X - rad - 2); px <= Math.ceil(X + rad + 2); px++) {
        const dx = (px + 0.5 - X) / rad; const i = y * S + (px & C.m);
        if (Math.abs(dx) >= 1) { const sh = Math.abs(dx) < 1.35 ? (1.35 - Math.abs(dx)) / 0.35 * 0.5 : 0; r[i] *= 1 - sh; g[i] *= 1 - sh; b[i] *= 1 - sh; continue; }
        const prof = Math.sqrt(1 - dx * dx), hh = 0.3 + prof * rad / S * 6.5;
        if (hh < h[i]) continue;
        h[i] = hh;
        const t = 0.85 + (fine[i] - 0.5) * 0.2 + (mott[i] - 0.5) * 0.3;
        let c = p.col; if (flange) c = [p.col[0] * 0.8, p.col[1] * 0.8, p.col[2] * 0.8];
        r[i] = c[0] * t; g[i] = c[1] * t; b[i] = c[2] * t; spec[i] = p.sp; rough[i] = p.ro;
        if (glow && Math.abs(dx) < 0.72 && !flange) {
          const ww = (0.72 - Math.abs(dx)) / 0.72, wave = 0.7 + 0.3 * Math.sin(v * S / (3 * P) + dx * 2);
          r[i] = 0.1; g[i] = 0.35; b[i] = 0.12; spec[i] = 0.95; rough[i] = 0.05; setE(C, i, [0.35, 1, 0.3], c01(ww * 3) * wave);
        }
        if (glow && Math.abs(dx) >= 0.72 && Math.abs(dx) < 0.82) { r[i] *= 0.5; g[i] *= 0.5; b[i] *= 0.5; h[i] += 0.03; }
      }
    }
  }
  const bolts = []; for (const p of pipes) for (const f of p.fl) for (const s of [-0.75, 0.75]) bolts.push([p.x * S + s * p.r * S * 1.22, f * S]);
  rivetField(C, bolts, 2.2 * P);
  // condensation / rust streaks
  const st = new Float32Array(C.N);
  for (const p of pipes) for (const f of p.fl) if (R() < 0.7) { const xx = p.x * S + (R() - 0.5) * p.r * S; seg(st, S, xx, f * S, xx, f * S + (15 + R() * 50) * P, 1.5 * P, 0.7); }
  rustify(C, F, blur(st, S, 2 * P, 2).map((v) => v * 1.5), 1);
  grime(C, F, 0.4, 236);
  C.normal = 1.3;
};
function bladeDoorBase(C, F, col) {
  const { S, P } = C, sh = F.fbm(5, 5, 3, 242);
  metalBase(C, F, { color: col, seed: 241, spec: 0.6, rough: 0.35 });
  panel(C, 0.06, 0.06, 0.94, 0.94, { h: 0.62, col: [col[0] * 1.15, col[1] * 1.15, col[2] * 1.15], shade: sh, groove: true, bevel: 0.008, edge: 0.06 });
  const de = (x, y) => Math.min(x + 0.5, C.S - x - 0.5, y + 0.5, C.S - y - 0.5);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const d = de(x, y); if (d < 2 * P) { const k = d / (2 * P); C.r[i] *= 0.3 + 0.7 * k; C.g[i] *= 0.3 + 0.7 * k; C.b[i] *= 0.3 + 0.7 * k; C.h[i] -= (1 - k) * 0.25; } }
}
function hazardBand(C, y0, y1, a, bcol = [0.05, 0.05, 0.05]) {
  const S = C.S;
  panel(C, -0.05, y0, 1.05, y1, { h: 0.66, bevel: 0.004, spec: 0.3, rough: 0.6, fn: (i, d, t) => {
    const x = i % S, y = (i / S) | 0, s = fract((x + y) / (S / 8)), yel = s < 0.5;
    const c = yel ? a : bcol; C.r[i] = lerp(C.r[i], c[0], t); C.g[i] = lerp(C.g[i], c[1], t); C.b[i] = lerp(C.b[i], c[2], t);
  } });
}
MAT.door_metal = (C, F) => {
  const { S, P, h, r, g, b } = C, R = rng(251);
  metalBase(C, F, { color: [0.34, 0.36, 0.38], seed: 251, spec: 0.6, rough: 0.35 });
  // two halves meeting at a zig-zag seam
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const tri = Math.abs(fract((y + 0.5) / S * 6) - 0.5) * 2, sx = 0.5 + (tri - 0.5) * 0.08, d = ((x + 0.5) / S - sx) * S;
    const left = d < 0, ad = Math.abs(d);
    if (left) { r[i] *= 0.92; g[i] *= 0.92; b[i] *= 0.95; }
    if (ad < 1.4 * P) { h[i] -= 0.35; r[i] *= 0.2; g[i] *= 0.2; b[i] *= 0.2; } else if (ad < 3.5 * P) { h[i] -= 0.08 * (1 - (ad - 1.4 * P) / (2.1 * P)); }
  }
  for (const [y0, y1] of [[0.17, 0.25], [0.75, 0.83]]) { panel(C, 0.0, y0, 0.44, y1, { h: 0.78, bevel: 0.01, edge: 0.07, col: [0.42, 0.44, 0.46] }); panel(C, 0.56, y0, 1.0, y1, { h: 0.78, bevel: 0.01, edge: 0.07, col: [0.42, 0.44, 0.46] }); }
  for (const [x0, x1] of [[0.07, 0.38], [0.62, 0.93]]) panel(C, x0, 0.3, x1, 0.7, { h: 0.4, bevel: 0.012, edge: 0.05, col: [0.26, 0.27, 0.29], groove: true });
  hazardBand(C, 0.0, 0.08, [0.85, 0.6, 0.06]); hazardBand(C, 0.92, 1.0, [0.85, 0.6, 0.06]);
  const bolts = []; for (const yy of [0.21, 0.79]) for (let k = 0; k < 8; k++) bolts.push([(k + 0.5) / 8 * S, yy * S]);
  rivetField(C, bolts, 2.8 * P);
  for (const x of [0.2, 0.8]) lamp(C, x, 0.04, 0.012, [1, 0.6, 0.1], 0.9);
  scratches(C, R, 60, { len: 30, dir: 0 });
  const rn = F.wfbm(6, 4, 253, 0.08); rustify(C, F, rn.map((v) => sstep(0.72, 0.9, v) * 0.7), 1);
  grime(C, F, 0.45, 254);
  C.normal = 1.2;
};
function keyDoor(C, F, kc) {
  const { S, P } = C, R = rng(261);
  bladeDoorBase(C, F, [0.2, 0.21, 0.23]);
  hazardBand(C, 0.86, 0.93, [kc[0] * 0.7, kc[1] * 0.7, kc[2] * 0.7]);
  // glowing side tubes
  for (const xc of [0.13, 0.87]) {
    panel(C, xc - 0.022, 0.1, xc + 0.022, 0.82, { h: 0.35, col: [0.03, 0.03, 0.035], radius: 0.02, bevel: 0.006 });
    panel(C, xc - 0.011, 0.12, xc + 0.011, 0.8, { h: 0.55, col: [kc[0] * 0.5 + 0.2, kc[1] * 0.5 + 0.2, kc[2] * 0.5 + 0.2], radius: 0.011, bevel: 0.008, spec: 0.95, rough: 0.05,
      fn: (i, d, t, u, v) => { const w = Math.sin(u * Math.PI); setE(C, i, kc, (0.6 + 0.4 * w) * t); } });
  }
  // emblem plate with embossed glowing key
  const ec = [0.5, 0.45], er = 0.19;
  panel(C, ec[0] - er, ec[1] - er, ec[0] + er, ec[1] + er, { radius: er, h: 0.72, bevel: 0.015, edge: 0.1, col: [0.3, 0.31, 0.33], groove: true });
  panel(C, ec[0] - er * 0.8, ec[1] - er * 0.8, ec[0] + er * 0.8, ec[1] + er * 0.8, { radius: er * 0.8, h: 0.6, bevel: 0.01, col: [0.06, 0.06, 0.07], spec: 0.8, rough: 0.2 });
  const key = drawMask(S, (x) => {
    x.save(); x.translate(ec[0] * S, ec[1] * S); x.rotate(-Math.PI / 4); x.scale(S, S);
    x.lineWidth = 0.022; x.beginPath(); x.arc(0, -0.075, 0.048, 0, TAU); x.stroke();
    x.fillRect(-0.012, -0.03, 0.024, 0.16);
    x.fillRect(0, 0.085, 0.04, 0.02); x.fillRect(0, 0.115, 0.03, 0.018);
    x.restore();
  });
  const kb = blur(key, S, 1 * P, 1), halo = blur(key, S, 5 * P, 2);
  for (let i = 0; i < C.N; i++) {
    const t = kb[i], hl = halo[i];
    if (hl > 0.01) setE(C, i, kc, Math.min(1, hl * 0.6));
    if (t <= 0.01) continue;
    C.h[i] += t * 0.12; C.r[i] = lerp(C.r[i], kc[0] * 0.8 + 0.2, t); C.g[i] = lerp(C.g[i], kc[1] * 0.8 + 0.2, t); C.b[i] = lerp(C.b[i], kc[2] * 0.8 + 0.2, t);
    C.spec[i] = 0.9; C.rough[i] = 0.15; setE(C, i, [Math.min(1, kc[0] + 0.25), Math.min(1, kc[1] + 0.25), Math.min(1, kc[2] + 0.25)], t);
  }
  const bolts = []; for (let k = 0; k < 8; k++) { const a = k / 8 * TAU + 0.2; bolts.push([(ec[0] + Math.cos(a) * er * 0.9) * S, (ec[1] + Math.sin(a) * er * 0.9) * S]); }
  for (let k = 0; k < 6; k++) bolts.push([(k + 0.5) / 6 * S, 0.035 * S], [(k + 0.5) / 6 * S, 0.965 * S]);
  rivetField(C, bolts, 2.6 * P);
  scratches(C, R, 50, { len: 25 });
  grime(C, F, 0.4, 264);
  C.normal = 1.2;
}
MAT.door_red = (C, F) => keyDoor(C, F, [1, 0.12, 0.08]);
MAT.door_blue = (C, F) => keyDoor(C, F, [0.15, 0.45, 1]);
MAT.door_gold = (C, F) => keyDoor(C, F, [1, 0.75, 0.15]);
MAT.door_exit = (C, F) => {
  const { S, P } = C, R = rng(271);
  bladeDoorBase(C, F, [0.24, 0.23, 0.22]);
  // sign box
  panel(C, 0.18, 0.08, 0.82, 0.27, { h: 0.8, col: [0.08, 0.08, 0.085], groove: true, bevel: 0.01, edge: 0.08, spec: 0.5, rough: 0.4 });
  panel(C, 0.21, 0.105, 0.79, 0.245, { h: 0.66, col: [0.03, 0.01, 0.01], bevel: 0.006, spec: 0.95, rough: 0.06 });
  const txt = drawMask(S, (x) => { x.font = `bold ${Math.round(0.115 * S)}px "Arial Black", Impact, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(t('EXIT'), 0.5 * S, 0.178 * S); });
  const halo = blur(txt, S, 4 * P, 2), ec = [1, 0.18, 0.06];
  for (let i = 0; i < C.N; i++) {
    const x = i % S, y = (i / S) | 0; if (x < 0.21 * S || x > 0.79 * S || y < 0.105 * S || y > 0.245 * S) continue;
    const t = txt[i], hl = halo[i];
    setE(C, i, ec, Math.min(1, t + hl * 0.5));
    C.r[i] = lerp(C.r[i], 0.9, t); C.g[i] = lerp(C.g[i], 0.3, t); C.b[i] = lerp(C.b[i], 0.2, t);
  }
  // runic frame around the sign, faint orange
  const rune = drawMask(S, (x) => {
    x.lineWidth = 0.7 * P; const rr = rng(272);
    for (let k = 0; k < 14; k++) {
      const cx = (0.24 + k * 0.04) * S;
      for (const cy of [0.29 * S, 0.06 * S]) { x.beginPath(); x.moveTo(cx, cy - 4 * P); for (let s = 0; s < 3; s++) x.lineTo(cx + (rr() - 0.5) * 6 * P, cy + (rr() - 0.5) * 8 * P); x.stroke(); }
    }
  });
  for (let i = 0; i < C.N; i++) if (rune[i] > 0.05) { C.h[i] -= rune[i] * 0.06; C.r[i] *= 0.5; C.g[i] *= 0.4; C.b[i] *= 0.4; setE(C, i, [1, 0.35, 0.05], rune[i] * 0.55); }
  // push bar
  panel(C, 0.12, 0.54, 0.88, 0.6, { h: 0.7, col: [0.15, 0.15, 0.16], bevel: 0.006, radius: 0.01 });
  panel(C, 0.14, 0.552, 0.86, 0.588, { h: 0.9, col: [0.65, 0.66, 0.68], bevel: 0.016, radius: 0.018, spec: 0.85, rough: 0.2 });
  hazardBand(C, 0.86, 0.93, [0.8, 0.12, 0.06]);
  const bolts = []; for (let k = 0; k < 6; k++) bolts.push([(k + 0.5) / 6 * S, 0.035 * S], [(k + 0.5) / 6 * S, 0.965 * S]);
  rivetField(C, bolts, 2.6 * P);
  scratches(C, R, 50, { len: 25 });
  grime(C, F, 0.45, 274);
  C.normal = 1.2;
};
function switchWall(C, F, on) {
  const { S, P } = C, R = rng(281);
  metalBase(C, F, { color: [0.3, 0.31, 0.33], seed: 281 });
  const L = rowLayout(S, { rows: 2, cols: [1, 1], seed: 282, stagger: 0 });
  plates(C, L, 1.5 * P, P);
  rustify(C, F, F.wfbm(6, 4, 283, 0.08).map((v) => sstep(0.75, 0.9, v) * 0.7), 1);
  panel(C, 0.27, 0.16, 0.73, 0.84, { h: 0.78, col: [0.2, 0.21, 0.23], radius: 0.03, bevel: 0.014, edge: 0.1, groove: true, spec: 0.5, rough: 0.4 });
  panel(C, 0.33, 0.33, 0.67, 0.76, { h: 0.62, col: [0.12, 0.12, 0.13], radius: 0.02, bevel: 0.01 });
  hazardBand(C, 0.79, 0.815, [0.85, 0.6, 0.06]);
  panel(C, 0.47, 0.38, 0.53, 0.71, { h: 0.2, col: [0.02, 0.02, 0.02], radius: 0.03, bevel: 0.008, rough: 0.9 });
  // lever
  const lev = new Float32Array(C.N), kn = new Float32Array(C.N), px = 0.5 * S, py = 0.545 * S, ky = (on ? 0.67 : 0.42) * S;
  seg(lev, S, px, py, px, ky, 0.016 * S, 1, true);
  disc2(kn, S, px, ky, 0.042 * S, 1, true);
  disc2(lev, S, px, py, 0.03 * S, 1, true);
  const kc = on ? [0.12, 0.12, 0.12] : [0.12, 0.12, 0.12];
  for (let i = 0; i < C.N; i++) {
    if (lev[i] > 0) { const t = lev[i]; C.h[i] = Math.max(C.h[i], 0.7 + t * 0.2); const k = c01(t * 4); C.r[i] = lerp(C.r[i], 0.55, k); C.g[i] = lerp(C.g[i], 0.56, k); C.b[i] = lerp(C.b[i], 0.58, k); C.spec[i] = 0.85; C.rough[i] = 0.2; }
    if (kn[i] > 0) { const t = kn[i]; C.h[i] = Math.max(C.h[i], 0.85 + t * 0.15); const k = c01(t * 4); C.r[i] = lerp(C.r[i], on ? 0.08 : 0.5, k); C.g[i] = lerp(C.g[i], on ? 0.35 : 0.06, k); C.b[i] = lerp(C.b[i], on ? 0.1 : 0.04, k); C.spec[i] = 0.7; C.rough[i] = 0.25; }
  }
  // labels
  const lab = drawMask(S, (x) => { x.font = `bold ${Math.round(0.045 * S)}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(t('OFF'), 0.6 * S, 0.37 * S); x.fillText(t('ON'), 0.6 * S + 0.005 * S, 0.72 * S); });
  for (let i = 0; i < C.N; i++) if (lab[i] > 0.05) { const t = lab[i]; C.r[i] = lerp(C.r[i], 0.75, t); C.g[i] = lerp(C.g[i], 0.75, t); C.b[i] = lerp(C.b[i], 0.7, t); }
  const lc = on ? [0.2, 1, 0.25] : [1, 0.1, 0.06];
  lamp(C, 0.5, 0.245, 0.035, lc, 1);
  lamp(C, 0.36, 0.245, 0.012, on ? [0.2, 1, 0.25] : [0.25, 0.05, 0.05], on ? 0.9 : 0.15);
  lamp(C, 0.64, 0.245, 0.012, on ? [0.25, 0.05, 0.05] : [1, 0.1, 0.06], on ? 0.15 : 0.9);
  screws(C, [[0.3, 0.19], [0.7, 0.19], [0.3, 0.81], [0.7, 0.81]]);
  scratches(C, R, 40, { len: 25 });
  grime(C, F, 0.4, 284);
  C.normal = 1.2;
}
MAT.switch_off = (C, F) => switchWall(C, F, false);
MAT.switch_on = (C, F) => switchWall(C, F, true);

MAT.floor_metal = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(291);
  metalBase(C, F, { color: [0.4, 0.41, 0.42], seed: 291, spec: 0.55, rough: 0.4, brush: 0.05 });
  const n = 8, cs = S / n, dirt = F.wfbm(6, 4, 292, 0.1), fine = F.fbm(64, 64, 2, 293);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const ci = Math.floor((x + 0.5) / cs), cj = Math.floor((y + 0.5) / cs), lx = (x + 0.5) / cs - ci - 0.5, ly = (y + 0.5) / cs - cj - 0.5;
    const s = (ci + cj) & 1 ? 1 : -1, a = (lx + s * ly) * Math.SQRT1_2, bb = (lx - s * ly) * Math.SQRT1_2;
    const e = (a / 0.34) * (a / 0.34) + (bb / 0.07) * (bb / 0.07);
    const dd = dirt[i];
    if (e < 1) { const p = Math.sqrt(1 - e); h[i] = 0.5 + Math.min(1, p * 1.6) * 0.3; const k = 1 + Math.min(1, p * 2) * 0.18; r[i] *= k; g[i] *= k; b[i] *= k; spec[i] = 0.8; rough[i] = 0.22; }
    else { const t = sstep(0.5, 0.85, dd) * 0.55; r[i] = lerp(r[i], 0.12, t); g[i] = lerp(g[i], 0.1, t); b[i] = lerp(b[i], 0.08, t); rough[i] = lerp(rough[i], 0.9, t); spec[i] *= 1 - t; }
  }
  scratches(C, R, 80, { len: 40, bright: 0.18 });
  rustify(C, F, dirt.map((v, i) => sstep(0.75, 0.92, v + (fine[i] - 0.5) * 0.2)), 0.8);
  C.normal = 1.2;
};
MAT.floor_grate = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(301);
  const fine = F.fbm(64, 64, 2, 302), mott = F.fbm(6, 6, 4, 303), deep = F.fbm(4, 4, 4, 304);
  const pitch = S / 16, frame = S / 2;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const fx = (x + 0.5) % frame, fy = (y + 0.5) % frame, df = Math.min(fx, frame - fx, fy, frame - fy);
    const gx = (x + 0.5) % pitch, gy = (y + 0.5) % pitch, dx = Math.min(gx, pitch - gx), dy = Math.min(gy, pitch - gy);
    const paint = [0.24, 0.25, 0.24], t = 0.85 + (mott[i] - 0.5) * 0.35 + (fine[i] - 0.5) * 0.1;
    let hh, cr = paint[0] * t, cg = paint[1] * t, cb = paint[2] * t, sp = 0.45, ro = 0.45;
    if (df < 0.03 * S) { const e = df / (0.03 * S); hh = 0.95 - (e > 0.85 ? 0 : 0) - (1 - sstep(0, 0.25, e)) * 0.15; cr *= 1.15; cg *= 1.15; cb *= 1.15; if (e < 0.25) { const w = (1 - e / 0.25) * 0.25; cr += w; cg += w; cb += w; } }
    else if (dy < 0.13 * pitch) { const p = Math.sqrt(1 - (dy / (0.13 * pitch)) ** 2); hh = 0.7 + p * 0.12; const w = p > 0.85 ? 0.12 : 0; cr += w; cg += w; cb += w; }
    else if (dx < 0.09 * pitch) { const p = Math.sqrt(1 - (dx / (0.09 * pitch)) ** 2); hh = 0.55 + p * 0.1; cr *= 0.8; cg *= 0.8; cb *= 0.8; }
    else { hh = 0.0; const d = 0.02 + deep[i] * 0.05; cr = d * 0.9; cg = d; cb = d * 1.1; sp = 0.1; ro = 0.9; const ex = Math.min(dx - 0.09 * pitch, dy - 0.13 * pitch); const sh = c01(ex / (2 * P)); cr *= 0.4 + 0.6 * (1 - sh) * 0 + 0.6 * sh; }
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = sp; rough[i] = ro;
  }
  scratches(C, R, 40, { len: 30, bright: 0.12 });
  rustify(C, F, F.wfbm(6, 4, 305, 0.1).map((v, i) => sstep(0.7, 0.88, v) * 0.8 * (C.h[i] > 0.3 ? 1 : 0)), 1);
  C.normal = 1.1; C.ao = 0.5;
};
MAT.ceil_tech = (C, F) => {
  const { S, P } = C, R = rng(311), sh = F.fbm(5, 5, 3, 312);
  metalBase(C, F, { color: [0.2, 0.21, 0.23], seed: 311, spec: 0.5, rough: 0.4 });
  for (const [x0, y0] of [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]) {
    panel(C, x0 + 0.02, y0 + 0.02, x0 + 0.48, y0 + 0.48, { h: 0.6, col: [0.36, 0.38, 0.41], shade: sh, groove: true, bevel: 0.008, edge: 0.06 });
    const vert = (x0 + y0) % 1 === 0.5;
    if ((x0 === 0 && y0 === 0) || (x0 === 0.5 && y0 === 0.5)) {
      panel(C, x0 + 0.06, y0 + 0.2, x0 + 0.44, y0 + 0.3, { h: 0.4, col: [0.05, 0.05, 0.06], bevel: 0.006, radius: 0.01 });
      panel(C, x0 + 0.075, y0 + 0.215, x0 + 0.425, y0 + 0.285, { h: 0.55, col: [0.75, 0.82, 0.85], bevel: 0.006, radius: 0.012, spec: 0.9, rough: 0.1,
        fn: (i, d, t, u, v) => { const rib = 0.85 + 0.15 * Math.cos(u * 60); setE(C, i, [0.75, 0.9, 1], t * rib * (0.75 + 0.25 * Math.sin(v * Math.PI))); } });
    } else {
      for (let k = 0; k < 7; k++) panel(C, x0 + 0.08, y0 + 0.08 + k * 0.048, x0 + 0.42, y0 + 0.1 + k * 0.048, { h: 0.3, col: [0.02, 0.02, 0.025], radius: 0.01, bevel: 0.005, rough: 0.9 });
    }
    screws(C, [[x0 + 0.045, y0 + 0.045], [x0 + 0.455, y0 + 0.045], [x0 + 0.045, y0 + 0.455], [x0 + 0.455, y0 + 0.455]], 0.009);
  }
  scratches(C, R, 20, { len: 20 });
  grime(C, F, 0.3, 316);
};
// ---- organic / hell / natural
const heat = (t) => [c01(t * 2.2), c01(t * 1.6 - 0.35) * 0.92, c01(t * 2 - 1.3) * 0.75];
// sample a periodic field through a domain warp (bilinear)
function warpedSampler(F, amt, s1, s2) { const S = F.S, wx = F.fbm(3, 3, 4, s1), wy = F.fbm(3, 3, 4, s2), A = amt * S; return (f, i) => bil(f, S, (i % S) + (wx[i] - 0.5) * A, ((i / S) | 0) + (wy[i] - 0.5) * A); }
MAT.flesh = (C, F) => {
  const { S, h, r, g, b, spec, rough } = C;
  const W = F.worley(8, 401, 0.9), V = F.worley(5, 402, 0.9), V2 = F.worley(11, 403, 0.9), fine = F.fbm(48, 48, 3, 405), pus = F.worley(22, 406), big = F.fbm(3, 3, 4, 407), fib = F.fbm(4, 4, 4, 408);
  const ws = warpedSampler(F, 0.12, 409, 410), wv = warpedSampler(F, 0.2, 411, 412);
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const e = ws(W.edge, i), bulge = sstep(0.0, 0.55, e), crev = 1 - sstep(0.0, 0.12, e);
    const v1 = 1 - sstep(0.0, 0.06, wv(V.edge, i)), v2 = (1 - sstep(0.0, 0.045, wv(V2.edge, i))) * 0.7, vv = Math.max(v1, v2);
    const x = i % S, y = (i / S) | 0, st = 0.5 + 0.5 * Math.sin(TAU * ((x + y * 0.3) / S * 24 + fib[i] * 5));
    let hh = 0.15 + Math.sqrt(bulge) * 0.5 + (fine[i] - 0.5) * 0.06 + st * 0.03 * bulge + Math.sqrt(vv) * 0.14;
    const q = bulge * 0.55 + fine[i] * 0.2 + big[i] * 0.35 + st * 0.08;
    let cr = lerp(0.36, 0.72, q), cg = lerp(0.05, 0.27, q * q), cb = lerp(0.07, 0.25, q * q);
    cr = lerp(cr, 0.2, crev * 0.8); cg = lerp(cg, 0.015, crev * 0.8); cb = lerp(cb, 0.035, crev * 0.8);
    cr = lerp(cr, 0.22, vv * 0.9); cg = lerp(cg, 0.03, vv * 0.9); cb = lerp(cb, 0.2, vv * 0.9);
    const pf = pus.f1[i], pr = pus.rnd[pus.id[i]];
    if (pr < 0.1 && pf < 0.22) { const t = Math.sqrt(1 - (pf / 0.22) ** 2); hh += t * 0.1; cr = lerp(cr, 0.75, t * 0.8); cg = lerp(cg, 0.58, t * 0.8); cb = lerp(cb, 0.3, t * 0.8); }
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = 0.45 + bulge * 0.3; rough[i] = 0.22;
    const em = crev * 0.22 + v1 * 0.22 + v2 * 0.1;
    C.er[i] = em; C.eg[i] = em * 0.15; C.eb[i] = em * 0.08;
  }
  C.normal = 1.4; C.ao = 0.8;
};
function lavaCracks(C, F, o) {
  const { h, r, g, b, spec, rough } = C;
  const W = F.worley(o.n, o.seed, 0.9), warp = F.fbm(6, 6, 4, o.seed + 1), fine = F.fbm(64, 64, 2, 413), ves = F.worley(40, 414), big = F.fbm(4, 4, 5, o.seed + 2);
  const cm = crackMask(C.S, rng(o.seed + 3), o.cracks ?? 6, { len: 50, w: 0.7 }), cmb = blur(cm, C.S, 2 * C.P, 1);
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const e = W.edge[i] + (warp[i] - 0.5) * 0.12, w = o.w * (0.5 + big[i] * 1.0);
    const crack = 1 - sstep(0, w, e), core = 1 - sstep(0, w * 0.5, e), rim = 1 - sstep(0, w * 3.5, e);
    const vp = ves.f1[i] < 0.18 && ves.rnd[ves.id[i]] < 0.5 ? 1 - ves.f1[i] / 0.18 : 0;
    const fc = Math.max(cm[i], 0), hot = Math.max(crack, fc * 0.8);
    let hh = 0.35 + sstep(0, 0.2, e) * 0.35 + (big[i] - 0.5) * 0.25 + (fine[i] - 0.5) * 0.12 - vp * 0.1 - fc * 0.15;
    hh = lerp(hh, 0.05, crack);
    const t = 0.75 + fine[i] * 0.5 + (big[i] - 0.5) * 0.3;
    let cr = o.rock[0] * t, cg = o.rock[1] * t, cb = o.rock[2] * t;
    cr = lerp(cr, 0.32, rim * 0.6 + cmb[i] * 0.5); cg = lerp(cg, 0.05, rim * 0.5); cb = lerp(cb, 0.02, rim * 0.5);
    const ht = heat(Math.max(core * 0.9 + crack * 0.25, fc * 0.6) * (0.75 + big[i] * 0.35));
    cr = lerp(cr, ht[0], hot); cg = lerp(cg, ht[1], hot); cb = lerp(cb, ht[2], hot);
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = lerp(0.12, 0.05, hot); rough[i] = lerp(0.8, 0.5, hot);
    const ei = hot * (0.6 + 0.4 * core) + rim * 0.12 + cmb[i] * 0.15;
    C.er[i] = c01(ht[0] * ei + rim * 0.1); C.eg[i] = c01(ht[1] * ei); C.eb[i] = c01(ht[2] * ei);
  }
  C.normal = 1.3;
}
MAT.lava_rock = (C, F) => lavaCracks(C, F, { n: 6, seed: 411, w: 0.035, rock: [0.075, 0.07, 0.07], cracks: 5 });
MAT.floor_hellrock = (C, F) => {
  lavaCracks(C, F, { n: 5, seed: 421, w: 0.045, rock: [0.15, 0.08, 0.06], cracks: 8 });
  const ash = F.wfbm(8, 4, 425, 0.1);
  for (let i = 0; i < C.N; i++) { const t = sstep(0.55, 0.8, ash[i]) * 0.5 * (C.h[i] > 0.4 ? 1 : 0.3); C.r[i] = lerp(C.r[i], 0.3, t); C.g[i] = lerp(C.g[i], 0.27, t); C.b[i] = lerp(C.b[i], 0.25, t); C.rough[i] = lerp(C.rough[i], 1, t); }
};
MAT.lava = (C, F) => {
  const { h, r, g, b, spec, rough } = C;
  const flow = F.wfbm(4, 6, 431, 0.3), flow2 = F.wfbm(8, 4, 432, 0.2, true), W = F.worley(7, 433, 0.9), wp = F.fbm(5, 5, 4, 434), fine = F.fbm(64, 64, 2, 435);
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const e = W.edge[i] + (wp[i] - 0.5) * 0.2;
    const crust = sstep(0.08, 0.2, e) * sstep(0.5, 0.7, W.rnd[W.id[i]] * 0.6 + wp[i] * 0.6);
    const tmp = c01(0.45 + (flow[i] - 0.5) * 1.1 + sstep(0.75, 0.95, flow2[i]) * 0.35);
    const ht = heat(tmp * (1 - crust * 0.85));
    const cc = 0.06 + fine[i] * 0.06;
    r[i] = lerp(ht[0], cc + 0.04, crust); g[i] = lerp(ht[1], cc, crust); b[i] = lerp(ht[2], cc, crust);
    h[i] = 0.3 + flow[i] * 0.12 + crust * (0.3 + fine[i] * 0.1); spec[i] = lerp(0.3, 0.05, crust); rough[i] = lerp(0.35, 0.9, crust);
    const crk = crust * (1 - sstep(0.12, 0.2, e)) * 0.6;
    const ek = (1 - crust) * (0.75 + tmp * 0.35) + crk;
    C.er[i] = c01(ht[0] * ek + crk * 0.3); C.eg[i] = c01(ht[1] * ek); C.eb[i] = c01(ht[2] * ek);
  }
  C.normal = 0.8; C.ao = 0.3;
};
MAT.slime = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(441);
  const flow = F.wfbm(4, 6, 442, 0.3), sw = F.wfbm(8, 4, 443, 0.25, true), fine = F.fbm(32, 32, 3, 444);
  const bub = new Float32Array(C.N), ring = new Float32Array(C.N);
  for (let k = 0; k < 40; k++) { const x = R() * S, y = R() * S, rr = (1.5 + R() * R() * 7) * P; disc2(bub, S, x, y, rr, 1, true); }
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const t = flow[i], s = sstep(0.75, 0.95, sw[i]);
    const q = c01(t * 0.8 + s * 0.4 + (fine[i] - 0.5) * 0.15);
    r[i] = lerp(0.08, 0.45, q * q); g[i] = lerp(0.3, 0.85, q); b[i] = lerp(0.04, 0.12, q);
    h[i] = 0.4 + t * 0.15 + s * 0.04 + bub[i] * 0.12;
    if (bub[i] > 0) { const k = bub[i]; r[i] = lerp(r[i], 0.5, k * 0.5); g[i] = lerp(g[i], 0.95, k * 0.5); b[i] = lerp(b[i], 0.3, k * 0.5); }
    spec[i] = 0.85; rough[i] = 0.12;
    const e = 0.15 + q * 0.5 + bub[i] * 0.25; C.er[i] = e * 0.3; C.eg[i] = e * 0.9; C.eb[i] = e * 0.12;
  }
  C.normal = 0.9; C.ao = 0.2;
};
MAT.water = (C, F) => {
  const { S, h, r, g, b, spec, rough } = C, R = rng(451);
  const waves = []; for (let k = 0; k < 10; k++) { const a = R() * TAU, f = 2 + (R() * 6) | 0; waves.push([Math.round(Math.cos(a) * f), Math.round(Math.sin(a) * f), R() * TAU, 1 / f]); }
  const n = F.wfbm(6, 5, 452, 0.15), dk = F.fbm(3, 3, 4, 453), cs = F.wfbm(8, 4, 454, 0.1, true);
  const wsum = new Float32Array(C.N);
  for (const [kx, ky, ph, a] of waves) {
    const sx = new Float32Array(S), cx = new Float32Array(S), sy = new Float32Array(S), cy = new Float32Array(S);
    for (let t = 0; t < S; t++) { sx[t] = Math.sin(TAU * kx * t / S); cx[t] = Math.cos(TAU * kx * t / S); sy[t] = Math.sin(TAU * ky * t / S + ph) * a; cy[t] = Math.cos(TAU * ky * t / S + ph) * a; }
    for (let y = 0, i = 0; y < S; y++) { const s1 = sy[y], c1 = cy[y]; for (let x = 0; x < S; x++, i++) wsum[i] += sx[x] * c1 + cx[x] * s1; }
  }
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const w = wsum[i];
    h[i] = 0.5 + w * 0.14 + (n[i] - 0.5) * 0.2;
    const d = 0.7 + dk[i] * 0.5, c = sstep(0.8, 0.98, cs[i]) * 0.08;
    r[i] = 0.04 * d + c * 0.4; g[i] = 0.1 * d + c * 0.8; b[i] = 0.11 * d + c + (w + 1) * 0.01; spec[i] = 0.95; rough[i] = 0.06;
  }
  C.normal = 2.2; C.ao = 0;
};
// bones & skulls
function skullAt(lx, ly) { // local, skull ~ radius 1; returns height or -1; G.hh = cavity
  const d1 = Math.hypot(lx, (ly + 0.18) / 0.95) - 0.62, d2 = sdBox(lx, ly, 0, 0.28, 0.36, 0.26, 0.16), d3 = sdBox(lx, ly, 0, 0.56, 0.25, 0.1, 0.05);
  const smin = (a, b, k) => { const hh = c01(0.5 + 0.5 * (b - a) / k); return lerp(b, a, hh) - k * hh * (1 - hh); };
  const d = smin(smin(d1, d2, 0.14), d3, 0.06);
  if (d > 0) return -1;
  let hh = 0.4 + 0.55 * Math.sqrt(c01(-d / 0.5)), cav = 0;
  const de = Math.hypot((Math.abs(lx) - 0.235) / 1.0, (ly - 0.07) / 0.85) - 0.15;
  if (de < 0.03) { const t = sstep(0.03, -0.07, de); hh -= t * 0.55; cav = Math.max(cav, t); }
  const dn = Math.hypot((Math.abs(lx) - 0.035) / 0.6, (ly - 0.32) / 1.4) - 0.055;
  if (dn < 0.02) { const t = sstep(0.02, -0.03, dn); hh -= t * 0.35; cav = Math.max(cav, t); }
  if (ly > 0.47 && ly < 0.66 && Math.abs(lx) < 0.24) { const f = fract((lx + 0.24) / 0.06); if (f < 0.16 || Math.abs(ly - 0.565) < 0.012) { hh -= 0.12; cav = Math.max(cav, 0.6); } }
  const dt = Math.abs(Math.hypot(lx * 1.1, ly + 0.05) - 0.5); if (ly < 0.02 && Math.abs(lx) > 0.38 && dt < 0.015) { hh -= 0.04; cav = Math.max(cav, 0.3); }
  G.hh = cav; return hh;
}
MAT.bone_wall = (C, F) => {
  const { S, P, m, h, r, g, b, spec, rough } = C, R = rng(461), fine = F.fbm(48, 48, 3, 462), big = F.fbm(4, 4, 4, 463), grime2 = F.wfbm(6, 4, 464, 0.1);
  for (let i = 0; i < C.N; i++) { const t = 0.7 + fine[i] * 0.4 + (big[i] - 0.5) * 0.3; r[i] = 0.12 * t; g[i] = 0.09 * t; b[i] = 0.07 * t; h[i] = 0.05 + fine[i] * 0.08; spec[i] = 0.05; rough[i] = 0.95; }
  const bone = (i, hh, tone) => { if (hh <= h[i]) return false; h[i] = hh; const t = tone * (0.85 + fine[i] * 0.25); r[i] = 0.74 * t; g[i] = 0.67 * t; b[i] = 0.52 * t; spec[i] = 0.25; rough[i] = 0.55; return true; };
  // long bones
  for (let k = 0; k < 46; k++) {
    const x0 = R() * S, y0 = R() * S, a = R() * TAU, L = (0.1 + R() * 0.18) * S, rad = (0.01 + R() * 0.012) * S, tone = 0.6 + R() * 0.35, base = 0.2 + R() * 0.25;
    const x1 = x0 + Math.cos(a) * L, y1 = y0 + Math.sin(a) * L, nx = -Math.sin(a), ny = Math.cos(a);
    const knobs = [[x0 + nx * rad * 0.7, y0 + ny * rad * 0.7], [x0 - nx * rad * 0.7, y0 - ny * rad * 0.7], [x1 + nx * rad * 0.7, y1 + ny * rad * 0.7], [x1 - nx * rad * 0.7, y1 - ny * rad * 0.7]];
    const bx0 = Math.floor(Math.min(x0, x1) - rad * 3), bx1 = Math.ceil(Math.max(x0, x1) + rad * 3), by0 = Math.floor(Math.min(y0, y1) - rad * 3), by1 = Math.ceil(Math.max(y0, y1) + rad * 3);
    const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
    for (let py = by0; py <= by1; py++) for (let px = bx0; px <= bx1; px++) {
      const cx = px + 0.5, cy = py + 0.5; let t = ((cx - x0) * dx + (cy - y0) * dy) / L2; t = c01(t);
      const ex = cx - x0 - t * dx, ey = cy - y0 - t * dy; let best = 1 - (ex * ex + ey * ey) / (rad * rad);
      for (const [kx, ky] of knobs) { const q = 1 - ((cx - kx) ** 2 + (cy - ky) ** 2) / (rad * rad * 1.6); if (q > best) best = q; }
      if (best <= 0) continue;
      bone((py & m) * S + (px & m), base + Math.sqrt(best) * 0.3, tone);
    }
  }
  // skulls
  const rows = 3, cols = 3;
  for (let rI = 0; rI < rows; rI++) for (let cI = 0; cI < cols; cI++) {
    const cx = ((cI + 0.5 + (rI % 2) * 0.5) / cols + (R() - 0.5) * 0.05) * S, cy = ((rI + 0.5) / rows + (R() - 0.5) * 0.04) * S;
    const sc = (0.135 + R() * 0.025) * S, ang = (R() - 0.5) * 0.5, ca = Math.cos(ang), sa = Math.sin(ang), tone = 0.8 + R() * 0.25, hb = 0.25 + R() * 0.1;
    const ext = Math.ceil(sc * 1.05);
    for (let py = Math.floor(cy - ext); py <= cy + ext; py++) for (let px = Math.floor(cx - ext); px <= cx + ext; px++) {
      const dx = (px + 0.5 - cx) / sc, dy = (py + 0.5 - cy) / sc, lx = dx * ca + dy * sa, ly = -dx * sa + dy * ca;
      const hh = skullAt(lx, ly); if (hh < 0) continue;
      const i = (py & m) * S + (px & m), cav = G.hh;
      if (bone(i, hb + hh * 0.75, tone)) { const k = 1 - cav * 0.88; r[i] *= k; g[i] *= k * 0.95; b[i] *= k * 0.9; if (cav > 0.3) rough[i] = 0.95; }
    }
  }
  for (let i = 0; i < C.N; i++) { const t = sstep(0.5, 0.85, grime2[i]) * 0.5; r[i] = lerp(r[i], r[i] * 0.45 + 0.04, t); g[i] = lerp(g[i], g[i] * 0.4 + 0.025, t); b[i] = lerp(b[i], b[i] * 0.35 + 0.015, t); }
  applyCracks(C, crackMask(S, rng(465), 8, { len: 25, w: 0.45 }), 0.08, 0.5);
  C.normal = 1.3; C.ao = 1.2;
};
// marble
function marble(F, seed) {
  const S = F.S, v1 = F.wfbm(2, 6, seed, 0.35, true), v2 = F.wfbm(5, 5, seed + 1, 0.2, true), cl = F.fbm(4, 4, 5, seed + 2), m = S - 1;
  return (x, y, ox, oy) => {
    const j = ((y + oy) & m) * S + ((x + ox) & m), a = v1[j];
    G.hh = sstep(0.84, 0.95, v2[j]);
    return [sstep(0.7, 0.86, a) * (0.6 + 0.4 * sstep(0.86, 0.95, a)), sstep(0.35, 0.8, a), cl[j]];
  };
}
MAT.marble = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, M = marble(F, 471);
  const L = rowLayout(S, { rows: 2, cols: [2, 2], stagger: 0, seed: 472 });
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const c = L.id[i] * 8, [mn, sf, cl] = M(x, y, (L.cell[c] * S) | 0, (L.cell[c + 1] * S) | 0), sec = G.hh;
    let cr = 0.86 - cl * 0.08, cg = 0.85 - cl * 0.08, cb = 0.82 - cl * 0.06;
    cr = lerp(cr, 0.66, sf * 0.45); cg = lerp(cg, 0.66, sf * 0.45); cb = lerp(cb, 0.66, sf * 0.45);
    cr = lerp(cr, 0.36, mn * 0.75); cg = lerp(cg, 0.37, mn * 0.75); cb = lerp(cb, 0.4, mn * 0.75);
    cr = lerp(cr, 0.62, sec * 0.5); cg = lerp(cg, 0.55, sec * 0.5); cb = lerp(cb, 0.45, sec * 0.5);
    const e = Math.min(L.ex[i], L.ey[i]), jt = sstep(0.4 * P, 1.5 * P, e);
    r[i] = cr * lerp(0.35, 1, jt); g[i] = cg * lerp(0.35, 1, jt); b[i] = cb * lerp(0.35, 1, jt);
    h[i] = 0.6 - (1 - jt) * 0.3 - mn * 0.01; spec[i] = 0.85 * jt; rough[i] = lerp(0.6, 0.07, jt);
  }
  C.normal = 0.8; C.ao = 0.4;
};
MAT.floor_tile = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, M = marble(F, 481), dirt = F.fbm(6, 6, 4, 482);
  const n = 4, cs = S / n;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const ci = Math.floor(x / cs), cj = Math.floor(y / cs), lx = x + 0.5 - ci * cs, ly = y + 0.5 - cj * cs, e = Math.min(lx, cs - lx, ly, cs - ly);
    const white = ((ci + cj) & 1) === 0, [mn, sf, cl] = M(x, y, ci * 97 + cj * 31, cj * 53), sec = G.hh;
    let cr, cg, cb;
    if (white) { cr = 0.84 - cl * 0.08; cg = 0.83 - cl * 0.08; cb = 0.8 - cl * 0.06; cr = lerp(cr, 0.68, sf * 0.3); cg = lerp(cg, 0.67, sf * 0.3); cb = lerp(cb, 0.66, sf * 0.3); cr = lerp(cr, 0.4, mn * 0.8); cg = lerp(cg, 0.4, mn * 0.8); cb = lerp(cb, 0.42, mn * 0.8); }
    else { cr = 0.05 + cl * 0.03; cg = 0.05 + cl * 0.03; cb = 0.055 + cl * 0.03; cr = lerp(cr, 0.12, sf * 0.4); cg = lerp(cg, 0.12, sf * 0.4); cb = lerp(cb, 0.13, sf * 0.4); cr = lerp(cr, 0.6, mn * 0.7); cg = lerp(cg, 0.58, mn * 0.7); cb = lerp(cb, 0.56, mn * 0.7); }
    cr = lerp(cr, 0.55, sec * 0.35); cg = lerp(cg, 0.5, sec * 0.35); cb = lerp(cb, 0.42, sec * 0.35);
    const jt = sstep(0.5 * P, 2 * P, e), dd = sstep(0.5, 0.85, dirt[i]) * 0.25;
    const gc = 0.45; r[i] = lerp(gc * 0.9, cr, jt) * (1 - dd); g[i] = lerp(gc * 0.85, cg, jt) * (1 - dd); b[i] = lerp(gc * 0.75, cb, jt) * (1 - dd * 1.2);
    h[i] = 0.6 - (1 - jt) * 0.25 + (1 - sstep(0, 4 * P, e)) * -0.02; spec[i] = 0.8 * jt * (1 - dd); rough[i] = lerp(0.8, 0.1 + dd, jt);
  }
  C.normal = 0.9; C.ao = 0.4;
};
// rock: faceted chunks (voronoi planes) + warped fbm + strata + cracks
function rockBase(C, F, o) {
  const { S, P, h, r, g, b, spec, rough } = C;
  const big = F.wfbm(3, 6, o.seed, 0.2), mid = F.fbm(10, 10, 4, o.seed + 1), fine = F.fbm(64, 64, 2, o.seed + 2), str = F.fbm(2, 2, 3, o.seed + 4), damp = F.fbm(4, 4, 4, o.seed + 6);
  const W = F.worley(o.lumps || 5, o.seed + 3, 0.95), W2 = F.worley(13, o.seed + 7, 0.9), ws = warpedSampler(F, 0.06, o.seed + 8, o.seed + 9);
  const half = S / 2;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    let hh = 0, fc = 0;
    for (const [Wv, amp] of [[W, 0.55], [W2, 0.2]]) {
      const id = Wv.id[i]; let dx = x + 0.5 - Wv.px[id], dy = y + 0.5 - Wv.py[id];
      if (dx > half) dx -= S; else if (dx < -half) dx += S; if (dy > half) dy -= S; else if (dy < -half) dy += S;
      const a = ihash(id, 1, o.seed) * TAU, sl = 0.3 + ihash(id, 2, o.seed) * 0.5;
      hh += (ihash(id, 3, o.seed) * 0.5 + (Math.cos(a) * dx + Math.sin(a) * dy) / Wv.cs * sl - Wv.f1[i] * 0.4) * amp;
      if (amp > 0.5) fc = ihash(id, 4, o.seed);
    }
    const e1 = ws(W.edge, i), crack = (1 - sstep(0, 0.015 + mid[i] * 0.03, e1)) * sstep(0.3, 0.55, damp[(i + (S >> 1) * S + (S >> 2)) % C.N]), crk2 = (1 - sstep(0, 0.02, W2.edge[i])) * 0.3 * sstep(0.5, 0.7, mid[i]);
    const s = Math.sin(TAU * (y / S * (o.strata || 5)) + str[i] * 8 + big[i] * 3), ledge = sstep(-0.3, 0.5, s);
    hh += big[i] * 0.55 + ledge * (o.ledge ?? 0.1) + (mid[i] - 0.5) * 0.18 + (fine[i] - 0.5) * 0.07 - crack * 0.35 - crk2 * 0.08;
    const q = c01(0.25 + hh * 0.55 + (mid[i] - 0.5) * 0.35), band = 0.5 + 0.5 * Math.sin(TAU * (y / S * (o.strata || 5)) * 2 + str[i] * 6);
    const lo = o.lo, hi = o.hi, fv = 0.88 + fc * 0.24;
    let cr = lerp(lo[0], hi[0], q) * fv, cg = lerp(lo[1], hi[1], q) * fv, cb = lerp(lo[2], hi[2], q) * (0.9 + (1 - fc) * 0.2);
    const bt = 0.9 + band * 0.15; cr *= bt * (1 + (band - 0.5) * 0.08); cg *= bt; cb *= bt * (1 - (band - 0.5) * 0.08);
    const ft = 0.82 + fine[i] * 0.36; cr *= ft; cg *= ft; cb *= ft;
    const ck = 1 - Math.max(crack * 0.7, crk2 * 0.5); cr *= ck; cg *= ck; cb *= ck;
    const wet = sstep(0.62, 0.8, damp[i]) * (1 - q * 0.5);
    cr *= 1 - wet * 0.35; cg *= 1 - wet * 0.33; cb *= 1 - wet * 0.28;
    if (fine[i] > 0.86 && mid[i] > 0.55) { cr += 0.1; cg += 0.1; cb += 0.09; }
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = 0.08 + wet * 0.45; rough[i] = lerp(0.9, 0.35, wet);
  }
  C.normal = o.normal ?? 1.6;
}
MAT.cave_rock = (C, F) => rockBase(C, F, { seed: 491, lo: [0.12, 0.1, 0.085], hi: [0.46, 0.4, 0.33], strata: 5 });
MAT.ceil_rock = (C, F) => {
  rockBase(C, F, { seed: 501, lo: [0.07, 0.065, 0.06], hi: [0.32, 0.29, 0.26], strata: 3, lumps: 6, ledge: 0.04 });
  const W = F.worley(9, 503, 0.9), ns = F.fbm(16, 16, 3, 504);
  for (let i = 0; i < C.N; i++) { const rr = W.rnd[W.id[i]], rad = 0.25 + ns[i] * 0.2, f = W.f1[i]; if (rr < 0.3 && f < rad) { const t = Math.sqrt(1 - (f / rad) ** 2); C.h[i] += t * 0.35; C.spec[i] = lerp(C.spec[i], 0.55, t * t); C.rough[i] = lerp(C.rough[i], 0.3, t * t); const k = 1 + t * 0.12; C.r[i] *= k; C.g[i] *= k; C.b[i] *= k; } }
};
MAT.ceil_hell = (C, F) => {
  const { S, h, r, g, b, spec, rough } = C;
  const W = F.worley(7, 511, 0.9), V = F.worley(5, 512, 0.9), fine = F.fbm(48, 48, 3, 514), big = F.fbm(3, 3, 4, 515), drip = F.fbm(24, 2, 3, 516);
  const ws = warpedSampler(F, 0.12, 517, 518), wv = warpedSampler(F, 0.22, 519, 520);
  emis(C);
  for (let i = 0; i < C.N; i++) {
    const f1 = ws(W.f1, i), e = ws(W.edge, i), bulge = Math.sqrt(c01(1 - f1 * 1.15)), v = 1 - sstep(0, 0.04, wv(V.edge, i));
    const q = bulge * 0.45 + fine[i] * 0.3 + big[i] * 0.35;
    let cr = lerp(0.07, 0.32, q), cg = lerp(0.025, 0.07, q), cb = lerp(0.02, 0.05, q);
    const ht = heat(0.3 + v * 0.45);
    cr = lerp(cr, ht[0] * 0.75, v); cg = lerp(cg, ht[1] * 0.75, v); cb = lerp(cb, ht[2] * 0.75, v);
    const cv = 1 - sstep(0, 0.1, e); cr = lerp(cr, 0.3, cv * 0.5); cg = lerp(cg, 0.03, cv * 0.5); cb = lerp(cb, 0.02, cv * 0.5);
    const wet = sstep(0.6, 0.85, drip[i]);
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = 0.2 + bulge * 0.5 + (fine[i] - 0.5) * 0.1 - v * 0.06;
    spec[i] = 0.2 + bulge * 0.2 + wet * 0.4; rough[i] = 0.45 - wet * 0.25;
    const em = v * 0.9 + cv * 0.2; C.er[i] = c01(ht[0] * em); C.eg[i] = c01(ht[1] * em * 0.8); C.eb[i] = c01(ht[2] * em * 0.5);
  }
  C.normal = 1.3;
};
// ice
function iceBase(C, F, o) {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(o.seed);
  const big = F.wfbm(3, 5, o.seed, 0.2), W = F.worley(o.n || 4, o.seed + 1, 0.9), str = F.fbm(o.vert ? 12 : 6, o.vert ? 1 : 6, 3, o.seed + 2), fine = F.fbm(64, 64, 2, o.seed + 3), frost = F.wfbm(8, 4, o.seed + 4, 0.1);
  const cm = crackMask(S, R, o.cracks || 8, { len: 60, w: 0.5, wiggle: 0.5 }), cmb = blur(cm, S, 2.5 * P, 1);
  const bub = new Float32Array(C.N); for (let k = 0; k < 70; k++) disc2(bub, S, R() * S, R() * S, (0.8 + R() * R() * 3) * P, 0.6 + R() * 0.4, true);
  for (let i = 0; i < C.N; i++) {
    const d = c01(big[i] * 0.8 + str[i] * 0.4 - 0.1);
    let cr = lerp(0.25, 0.72, d), cg = lerp(0.48, 0.86, d), cb = lerp(0.66, 0.95, d);
    const pl = 1 - sstep(0, 0.03, W.edge[i]); // fracture planes: bright inner lines
    cr = lerp(cr, 0.9, pl * 0.25); cg = lerp(cg, 0.96, pl * 0.25); cb = lerp(cb, 1, pl * 0.25);
    const ck = cmb[i] * 0.5 + cm[i] * 0.4; cr = lerp(cr, 0.92, ck); cg = lerp(cg, 0.97, ck); cb = lerp(cb, 1.0, ck);
    const fr = sstep(0.6, 0.8, frost[i] + cmb[i] * 0.3) * (o.frost ?? 1);
    cr = lerp(cr, 0.88 + fine[i] * 0.1, fr); cg = lerp(cg, 0.92 + fine[i] * 0.08, fr); cb = lerp(cb, 0.97, fr);
    cr += bub[i] * 0.2; cg += bub[i] * 0.2; cb += bub[i] * 0.15;
    r[i] = cr; g[i] = cg; b[i] = cb;
    h[i] = 0.5 + big[i] * 0.15 + (str[i] - 0.5) * 0.06 - cm[i] * 0.08 - pl * 0.03 + fr * (fine[i] * 0.06) + bub[i] * 0.02;
    spec[i] = lerp(0.9, 0.3, fr); rough[i] = lerp(0.08, 0.7, fr);
  }
  if (o.scratch) scratches(C, R, o.scratch, { len: 50, bright: 0.12 });
  C.normal = o.normal ?? 1.2; C.ao = 0.3;
}
MAT.ice = (C, F) => iceBase(C, F, { seed: 521, n: 3, vert: true, cracks: 6, frost: 0.6 });
MAT.floor_ice = (C, F) => iceBase(C, F, { seed: 531, n: 5, cracks: 12, frost: 0.55, scratch: 70 });
// flagstones (voronoi)
function flagstones(C, F, o) {
  const { S, P, h, r, g, b, spec, rough } = C;
  const W = F.worley(o.n || 5, o.seed, 0.9), wp = F.fbm(8, 8, 4, o.seed + 1), big = F.fbm(4, 4, 5, o.seed + 2), mid = F.fbm(16, 16, 3, o.seed + 3), fine = F.fbm(64, 64, 2, 3);
  const pal = o.palette, cs = W.cs;
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const id = W.id[i], rr = W.rnd[id], e = (W.edge[i] + (wp[i] - 0.5) * 0.06 + (mid[i] - 0.5) * 0.03) * cs;
    const gap = (o.gap || 0.012) * S, t = sstep(gap, gap + 3 * P, e);
    const ox = ihash(id, 1, 5) - 0.5, oy = ihash(id, 2, 5) - 0.5, dx = (x - W.px[id]) / cs, dy = (y - W.py[id]) / cs;
    const face = 0.6 + (ox * dx + oy * dy) * 0.15 + (big[i] - 0.5) * 0.2 + (mid[i] - 0.5) * 0.1 + (fine[i] - 0.5) * 0.04 - (1 - sstep(gap, gap + 10 * P, e)) * 0.1;
    const mh = 0.1 + fine[i] * 0.08;
    h[i] = lerp(mh, face, Math.sqrt(t));
    const pc = pal[(rr * pal.length) | 0], tone = 0.85 + ihash(id, 3, 5) * 0.3 + (big[i] - 0.5) * 0.35 + (mid[i] - 0.5) * 0.2 + (fine[i] - 0.5) * 0.15;
    const dc = o.gapColor, dt = 0.7 + fine[i] * 0.5;
    r[i] = lerp(dc[0] * dt, pc[0] * tone, t); g[i] = lerp(dc[1] * dt, pc[1] * tone, t); b[i] = lerp(dc[2] * dt, pc[2] * tone, t);
    spec[i] = lerp(0.03, 0.18 + big[i] * 0.1, t); rough[i] = lerp(1, 0.6, t);
  }
  applyCracks(C, crackMask(S, rng(o.seed + 9), o.cracks ?? 6, { len: 45, w: 0.6 }), 0.25, 0.55);
  C.normal = 1.2;
}
const FLAG = { n: 6, gap: 0.007, seed: 541, palette: [[0.42, 0.4, 0.37], [0.36, 0.36, 0.36], [0.46, 0.42, 0.36], [0.33, 0.33, 0.34], [0.4, 0.37, 0.32], [0.38, 0.39, 0.36], [0.48, 0.45, 0.4]], gapColor: [0.16, 0.13, 0.1] };
MAT.floor_flagstone = (C, F) => { flagstones(C, F, FLAG); grime(C, F, 0.15, 545); };
MAT.floor_blood = (C, F) => {
  flagstones(C, F, Object.assign({}, FLAG, { seed: 551 }));
  const R = rng(552), ops = bloodOps(C.S, R, { pools: 2, splats: 3, smears: 1, scale: 1.3 });
  applyBlood(C, F, drawMask(C.S, (x) => drawOps(x, C.S, ops)), 1);
};
MAT.floor_dirt = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, R = rng(561);
  const big = F.wfbm(4, 5, 562, 0.15), mid = F.fbm(16, 16, 3, 563), fine = F.fbm(64, 64, 2, 564), W = F.worley(16, 565, 0.9), W2 = F.worley(40, 566, 0.9), damp = F.fbm(3, 3, 4, 567);
  for (let i = 0; i < C.N; i++) {
    const q = big[i] * 0.6 + mid[i] * 0.3 + fine[i] * 0.2;
    let cr = lerp(0.17, 0.36, q), cg = lerp(0.12, 0.27, q), cb = lerp(0.08, 0.18, q), hh = q * 0.4 + (fine[i] - 0.5) * 0.08;
    const wt = sstep(0.55, 0.75, damp[i]); cr *= 1 - wt * 0.35; cg *= 1 - wt * 0.35; cb *= 1 - wt * 0.3;
    let sp = 0.04 + wt * 0.2, ro = 0.95 - wt * 0.3;
    for (const [Wv, thr, prob, ht] of [[W, 0.36, 0.28, 0.35], [W2, 0.3, 0.08, 0.2]]) {
      const id = Wv.id[i], rr = Wv.rnd[id], rad = thr * (0.6 + ihash(id, 1, 1) * 0.5) * (0.75 + mid[i] * 0.5), f = Wv.f1[i];
      if (rr < prob && f < rad) {
        const t = Math.sqrt(1 - (f / rad) ** 2), k = ihash(id, 2, 2);
        const pc = k < 0.4 ? [0.36, 0.34, 0.31] : k < 0.7 ? [0.32, 0.26, 0.2] : [0.44, 0.4, 0.35];
        const tone = 0.8 + fine[i] * 0.3 + t * 0.15, a = c01(t * 4);
        cr = lerp(cr, pc[0] * tone, a); cg = lerp(cg, pc[1] * tone, a); cb = lerp(cb, pc[2] * tone, a);
        hh = Math.max(hh, hh + t * ht); sp = lerp(sp, 0.15, a); ro = lerp(ro, 0.6, a);
      }
    }
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = sp; rough[i] = ro;
  }
  const tw = new Float32Array(C.N); for (let k = 0; k < 14; k++) { const x = R() * S, y = R() * S, a = R() * TAU, L = (6 + R() * 16) * P; seg(tw, S, x, y, x + Math.cos(a) * L, y + Math.sin(a) * L, 0.7 * P, 1, true); }
  for (let i = 0; i < C.N; i++) if (tw[i] > 0) { const t = c01(tw[i] * 3); r[i] = lerp(r[i], 0.32, t); g[i] = lerp(g[i], 0.25, t); b[i] = lerp(b[i], 0.13, t); h[i] += tw[i] * 0.08; }
  C.normal = 1.4;
};
// ---- manor ornaments
MAT.ceil_plaster = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, cell = S / 2;
  const fine = F.fbm(64, 64, 2, 571), mid = F.fbm(12, 12, 4, 572), stain = F.wfbm(3, 5, 573, 0.15);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const lx = (x + 0.5) % cell, ly = (y + 0.5) % cell, dx = Math.min(lx, cell - lx), dy = Math.min(ly, cell - ly), d = Math.min(dx, dy) / cell;
    const along = (dx < dy ? ly : lx) / cell;
    let hh;
    if (d < 0.07) hh = 0.9 + 0.04 * Math.cos(d / 0.07 * Math.PI * 0.5);
    else if (d < 0.1) hh = 0.9 - (d - 0.07) / 0.03 * 0.15;
    else if (d < 0.11) hh = 0.72;
    else if (d < 0.15) { const e = (d - 0.11) / 0.04, eg = Math.max(0, Math.cos(along * TAU * 18)); hh = 0.62 + Math.sin(e * Math.PI) * (0.04 + 0.08 * Math.pow(eg, 0.6)); }
    else if (d < 0.17) hh = 0.56 - (d - 0.15) / 0.02 * 0.1;
    else hh = 0.42;
    const cx = lx / cell - 0.5, cy = ly / cell - 0.5, rr = Math.hypot(cx, cy), th = Math.atan2(cy, cx);
    if (rr < 0.13) { const pet = 0.5 + 0.5 * Math.cos(8 * th), pet2 = 0.5 + 0.5 * Math.cos(16 * th + 0.4); const k = Math.pow(1 - rr / 0.13, 0.6); hh += k * (0.18 + 0.14 * (rr > 0.06 ? pet : pet2)); if (rr < 0.03) hh += 0.1 * Math.sqrt(1 - (rr / 0.03) ** 2); }
    if (d > 0.17 && d < 0.18) hh -= 0.03;
    hh += (fine[i] - 0.5) * 0.015 + (mid[i] - 0.5) * 0.01;
    const t = 0.92 + (mid[i] - 0.5) * 0.12 + (fine[i] - 0.5) * 0.06;
    let cr = 0.84 * t, cg = 0.8 * t, cb = 0.71 * t;
    const s = stain[i], st = sstep(0.62, 0.72, s), tide = sstep(0.62, 0.65, s) * (1 - sstep(0.65, 0.72, s));
    cr = lerp(cr, 0.62, st * 0.5) - tide * 0.12; cg = lerp(cg, 0.53, st * 0.5) - tide * 0.14; cb = lerp(cb, 0.36, st * 0.5) - tide * 0.15;
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh; spec[i] = 0.06; rough[i] = 0.85;
  }
  applyCracks(C, crackMask(S, rng(575), 5, { len: 60, w: 0.5 }), 0.1, 0.45);
  C.normal = 1.1; C.ao = 1.1;
};
MAT.floor_carpet = (C, F) => {
  const { S, P, h, r, g, b, spec, rough } = C, cell = S / 2;
  const pile = F.fbm(128, 128, 1, 581), mid = F.fbm(16, 16, 3, 582), wear = F.wfbm(3, 5, 583, 0.2), dirt = F.fbm(6, 6, 4, 584);
  const RED = [0.46, 0.06, 0.06], DRED = [0.26, 0.03, 0.04], NAVY = [0.07, 0.09, 0.22], GOLD = [0.7, 0.5, 0.17], IVORY = [0.78, 0.71, 0.57], GREEN = [0.12, 0.25, 0.18];
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const s = ((x + 0.5) % cell) / cell * 2 - 1, t = ((y + 0.5) % cell) / cell * 2 - 1, as = Math.abs(s), at = Math.abs(t);
    const ad = as + at, rr = Math.hypot(s, t), th = Math.atan2(t, s);
    let c;
    if (ad < 0.24) { const pet = Math.cos(8 * th); c = rr < 0.09 + 0.04 * pet ? GOLD : rr < 0.15 + 0.03 * Math.cos(4 * th) ? DRED : NAVY; if (rr < 0.035) c = IVORY; }
    else if (ad < 0.3) c = NAVY;
    else if (ad < 0.33) c = IVORY;
    else if (ad < 0.62) { const v = Math.cos(s * Math.PI * 7) * Math.cos(t * Math.PI * 7); c = v > 0.72 ? GOLD : v < -0.8 ? RED : NAVY; if (Math.abs(as - at) < 0.025 && ad > 0.38 && ad < 0.58) c = IVORY; }
    else if (ad < 0.69) { const n = fract((s - t) * 5 + (s + t) * 0.0); c = n < 0.28 ? NAVY : GOLD; if (Math.abs(ad - 0.655) < 0.012) c = DRED; }
    else if (ad < 0.73) c = IVORY;
    else {
      const cs = 1 - as, ct = 1 - at, cd = cs + ct, cr2 = Math.hypot(cs, ct);
      c = RED;
      const fl = Math.cos(s * Math.PI * 10) * Math.cos(t * Math.PI * 10); if (fl > 0.86) c = GOLD; else if (fl < -0.88) c = NAVY;
      if (cd < 0.5) { const tt = Math.atan2(ct, cs); c = cr2 < 0.22 + 0.06 * Math.cos(8 * tt) ? NAVY : cd < 0.42 ? GREEN : IVORY; if (cr2 < 0.08) c = GOLD; }
    }
    const pl = pile[i], wt = sstep(0.55, 0.85, wear[i]) * 0.45, k = 0.82 + pl * 0.3 + (mid[i] - 0.5) * 0.12;
    let cr = c[0] * k, cg = c[1] * k, cb = c[2] * k;
    const lum = (cr + cg + cb) / 3; cr = lerp(cr, lum * 1.1 + 0.06, wt); cg = lerp(cg, lum + 0.05, wt); cb = lerp(cb, lum * 0.9 + 0.04, wt);
    const dd = sstep(0.6, 0.9, dirt[i]) * 0.3; cr *= 1 - dd; cg *= 1 - dd; cb *= 1 - dd;
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = 0.5 + pl * 0.12 - wt * 0.08 + (mid[i] - 0.5) * 0.04; spec[i] = 0.03; rough[i] = 1;
  }
  for (const ch of [C.r, C.g, C.b]) { const bl = blur(ch, S, 0.6 * P + 0.4, 1); for (let i = 0; i < C.N; i++) ch[i] = lerp(ch[i], bl[i], 0.6); }
  C.normal = 0.7; C.ao = 0.4;
};
MAT.portrait = (C, F) => {
  const { S, P, m, h, r, g, b, spec, rough } = C, W = woodGrain(F, 591, 7), sh = F.fbm(4, 4, 3, 592), fine = F.fbm(64, 64, 2, 593), wn = F.fbm(16, 16, 3, 594);
  const dark = [0.09, 0.045, 0.025], light = [0.3, 0.16, 0.08];
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const pu = fract((x + 0.5) / S * 4), pi = Math.floor((x + 0.5) / S * 4), dg = Math.min(pu, 1 - pu) * S / 4;
    const tone = W(x, y, pi * 37, pi * 11, false);
    setWood(C, i, tone, dark, light, (0.85 + ihash(pi, 0, 3) * 0.2) * (0.85 + sh[i] * 0.3) * (dg < 1.2 * P ? 0.4 : 1));
    h[i] = 0.4 + G.hh * 0.5 - (dg < 1.2 * P ? 0.12 : 0); spec[i] = 0.3; rough[i] = 0.4;
  }
  const O = [0.2, 0.07, 0.8, 0.9], fw = 0.075, I = [O[0] + fw, O[1] + fw, O[2] - fw, O[3] - fw];
  // shadow cast on the wall
  const fm = new Float32Array(C.N);
  for (let y = Math.floor(O[1] * S); y < O[3] * S; y++) for (let x = Math.floor(O[0] * S); x < O[2] * S; x++) fm[y * S + x] = 1;
  const shd = blur(fm, S, 5 * P, 2);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const s = shd[((y - Math.round(4 * P)) & m) * S + ((x - Math.round(2 * P)) & m)] * 0.65; r[i] *= 1 - s; g[i] *= 1 - s; b[i] *= 1 - s; }
  // painting
  const iw = Math.round((I[2] - I[0]) * S), ih = Math.round((I[3] - I[1]) * S), pc = newCanvas(iw, ih), x = ctx2d(pc, true);
  let gr = x.createRadialGradient(iw * 0.45, ih * 0.35, 0, iw * 0.5, ih * 0.45, ih * 0.75); gr.addColorStop(0, '#4a3f2c'); gr.addColorStop(0.5, '#221c14'); gr.addColorStop(1, '#0a0806');
  x.fillStyle = gr; x.fillRect(0, 0, iw, ih);
  x.fillStyle = '#1c1512'; x.beginPath(); x.ellipse(iw * 0.5, ih * 0.29, iw * 0.2, ih * 0.16, 0, 0, TAU); x.fill(); // hair
  gr = x.createLinearGradient(0, ih * 0.55, 0, ih); gr.addColorStop(0, '#16110f'); gr.addColorStop(1, '#070505');
  x.fillStyle = gr; x.beginPath(); x.moveTo(iw * 0.02, ih); x.bezierCurveTo(iw * 0.08, ih * 0.7, iw * 0.25, ih * 0.62, iw * 0.4, ih * 0.6); x.lineTo(iw * 0.6, ih * 0.6);
  x.bezierCurveTo(iw * 0.75, ih * 0.62, iw * 0.92, ih * 0.7, iw * 0.98, ih); x.closePath(); x.fill();
  x.fillStyle = '#8f8670'; x.beginPath(); x.moveTo(iw * 0.4, ih * 0.6); x.lineTo(iw * 0.5, ih * 0.78); x.lineTo(iw * 0.6, ih * 0.6); x.closePath(); x.fill(); // collar
  x.fillStyle = '#3a0f0c'; x.beginPath(); x.moveTo(iw * 0.47, ih * 0.64); x.lineTo(iw * 0.5, ih * 0.75); x.lineTo(iw * 0.53, ih * 0.64); x.closePath(); x.fill();
  x.fillStyle = '#6d5d4c'; x.fillRect(iw * 0.43, ih * 0.5, iw * 0.14, ih * 0.11); // neck
  gr = x.createRadialGradient(iw * 0.44, ih * 0.37, ih * 0.02, iw * 0.5, ih * 0.4, ih * 0.2); gr.addColorStop(0, '#d8c6ab'); gr.addColorStop(0.55, '#a08a70'); gr.addColorStop(1, '#3e3226');
  x.fillStyle = gr; x.beginPath(); x.ellipse(iw * 0.5, ih * 0.4, iw * 0.15, ih * 0.165, 0, 0, TAU); x.fill(); // face
  x.fillStyle = '#1c1512'; x.beginPath(); x.ellipse(iw * 0.5, ih * 0.255, iw * 0.17, ih * 0.06, 0, Math.PI, TAU); x.fill();
  x.fillStyle = 'rgba(30,20,15,0.55)'; for (const s of [-1, 1]) { x.beginPath(); x.ellipse(iw * (0.5 + s * 0.065), ih * 0.375, iw * 0.05, ih * 0.025, 0, 0, TAU); x.fill(); x.beginPath(); x.ellipse(iw * (0.5 + s * 0.1), ih * 0.45, iw * 0.03, ih * 0.05, 0, 0, TAU); x.fill(); }
  x.fillStyle = '#0c0606'; for (const s of [-1, 1]) { x.beginPath(); x.ellipse(iw * (0.5 + s * 0.062), ih * 0.38, iw * 0.03, ih * 0.011, 0, 0, TAU); x.fill(); }
  x.fillStyle = '#e83018'; for (const s of [-1, 1]) { x.beginPath(); x.arc(iw * (0.5 + s * 0.062), ih * 0.38, Math.max(0.8, iw * 0.009), 0, TAU); x.fill(); }
  x.strokeStyle = 'rgba(40,25,20,0.7)'; x.lineWidth = Math.max(0.7, iw * 0.006); x.beginPath(); x.moveTo(iw * 0.5, ih * 0.39); x.lineTo(iw * 0.49, ih * 0.44); x.lineTo(iw * 0.51, ih * 0.445); x.stroke();
  x.strokeStyle = '#2a1410'; x.beginPath(); x.moveTo(iw * 0.45, ih * 0.495); x.quadraticCurveTo(iw * 0.5, ih * 0.488, iw * 0.55, ih * 0.5); x.stroke();
  const pd = x.getImageData(0, 0, iw, ih).data, cq = F.worley(28, 595, 0.9);
  const X0 = Math.round(I[0] * S), Y0 = Math.round(I[1] * S);
  emis(C);
  for (let py = 0; py < ih; py++) for (let px = 0; px < iw; px++) {
    const i = (Y0 + py) * S + X0 + px, q = (py * iw + px) * 4;
    let cr = pd[q] / 255, cg = pd[q + 1] / 255, cb = pd[q + 2] / 255;
    const eye = c01((cr - cg - 0.3) * 3) * (py < ih * 0.42 ? 1 : 0);
    const crack = (1 - sstep(0, 0.02, cq.edge[i])) * 0.5, weave = 0.94 + 0.06 * Math.sin(px * 2.2) * Math.sin(py * 2.2);
    cr = cr * 0.9 + 0.03; cg = cg * 0.85 + 0.025; cb = cb * 0.65 + 0.01; // yellowed varnish
    const k = weave * (1 - crack * 0.4) * (0.9 + wn[i] * 0.15);
    r[i] = cr * k; g[i] = cg * k; b[i] = cb * k; h[i] = 0.5 + (fine[i] - 0.5) * 0.02 - crack * 0.03 + (weave - 1) * 0.3; spec[i] = 0.55; rough[i] = 0.25;
    if (eye > 0) setE(C, i, [1, 0.15, 0.05], eye * 0.9);
  }
  // gilded frame
  const ornament = F.fbm(32, 32, 2, 596);
  for (let y = Math.floor(O[1] * S); y < O[3] * S; y++) for (let x2 = Math.floor(O[0] * S); x2 < O[2] * S; x2++) {
    const u = (x2 + 0.5) / S, v = (y + 0.5) / S, d = Math.min(u - O[0], O[2] - u, v - O[1], O[3] - v); if (d >= fw) continue;
    const i = y * S + x2, t = c01(d / fw), along = (Math.min(u - O[0], O[2] - u) < Math.min(v - O[1], O[3] - v) ? v : u) * S;
    let hh = 0.55 + 0.32 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.25)), 0.6);
    if (t > 0.18 && t < 0.62) hh += 0.07 * Math.pow(Math.max(0, Math.sin(along / (2.6 * P))), 2) * Math.sin((t - 0.18) / 0.44 * Math.PI) + (ornament[i] - 0.5) * 0.05;
    if (t > 0.74 && t < 0.88) hh += 0.05 * Math.sin((t - 0.74) / 0.14 * Math.PI) * (0.6 + 0.4 * Math.cos(along / (1.3 * P)));
    if (t > 0.92) hh = 0.52;
    if (t < 0.04) hh -= 0.1;
    const gl = 0.75 + (fine[i] - 0.5) * 0.25 + (hh - 0.6) * 0.8;
    let cr = 0.78 * gl, cg = 0.56 * gl, cb = 0.2 * gl;
    const worn = sstep(0.72, 0.85, wn[i]) * sstep(0.8, 0.9, hh); cr = lerp(cr, 0.42, worn); cg = lerp(cg, 0.14, worn); cb = lerp(cb, 0.07, worn);
    r[i] = cr; g[i] = cg; b[i] = cb; h[i] = hh + 0.25; spec[i] = lerp(0.85, 0.2, worn); rough[i] = lerp(0.28, 0.6, worn);
  }
  C.normal = 1.2; C.ao = 1.0;
};
MAT.banner_red = (C, F) => {
  stoneWall(C, F, { layout: { rows: 4, cols: [2, 3], jit: 0.3, rowJit: 0.18, seed: 14 }, ns: 7, crackSeed: 9 });
  const { S, P, m, h, r, g, b, spec, rough } = C, fine = F.fbm(64, 64, 2, 601), fold = F.fbm(6, 2, 3, 602), stain = F.wfbm(5, 4, 603, 0.1);
  const X0 = 0.28, X1 = 0.72, Y0 = 0.075, bot = (u) => 0.88 - 0.1 * (1 - Math.abs(u - 0.5) / 0.22);
  const mk = new Float32Array(C.N);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const u = (x + 0.5) / S, v = (y + 0.5) / S; if (u > X0 && u < X1 && v > Y0 && v < bot(u)) mk[i] = 1; }
  const shd = blur(mk, S, 4 * P, 2);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) { const s = shd[((y - Math.round(5 * P)) & m) * S + ((x - Math.round(2 * P)) & m)] * 0.7; r[i] *= 1 - s; g[i] *= 1 - s; b[i] *= 1 - s; }
  const em = drawMask(S, (x) => {
    x.save(); x.translate(0.5 * S, 0.43 * S); x.scale(S, S);
    x.lineWidth = 0.012; x.beginPath(); x.arc(0, 0, 0.1, 0, TAU); x.stroke();
    x.beginPath(); x.moveTo(-0.075, -0.045); x.lineTo(-0.04, 0.06); x.lineTo(0, -0.01); x.lineTo(0.04, 0.06); x.lineTo(0.075, -0.045); x.lineTo(0.05, -0.045); x.lineTo(0.035, 0.01); x.lineTo(0, -0.05); x.lineTo(-0.035, 0.01); x.lineTo(-0.05, -0.045); x.closePath(); x.fill();
    x.beginPath(); x.moveTo(-0.03, -0.065); x.lineTo(0, -0.1); x.lineTo(0.03, -0.065); x.closePath(); x.fill();
    for (let k = 0; k < 8; k++) { x.save(); x.rotate(k * Math.PI / 4 + Math.PI / 8); x.beginPath(); x.moveTo(0, -0.115); x.lineTo(0.012, -0.135); x.lineTo(0, -0.155); x.lineTo(-0.012, -0.135); x.closePath(); x.fill(); x.restore(); }
    x.restore();
  });
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    if (!mk[i]) continue;
    const u = (x + 0.5) / S, v = (y + 0.5) / S, lu = (u - X0) / (X1 - X0), lv = (v - Y0) / (bot(u) - Y0);
    const amp = 0.05 + 0.08 * lv, fd = Math.sin(lu * Math.PI * 7 + fold[i] * 3 + 0.4) * amp + Math.sin(lu * Math.PI * 13 + 1) * amp * 0.25;
    const de = Math.min(u - X0, X1 - u) * S, db = (bot(u) - v) * S;
    const weave = 0.93 + 0.07 * Math.sin((x + 0.5) * 2.4) * Math.sin((y + 0.5) * 2.4);
    let cr = 0.52, cg = 0.045, cb = 0.04;
    const trim = de < 0.016 * S || db < 0.022 * S || (v - Y0) * S < 0.03 * S;
    if (trim) { cr = 0.72; cg = 0.52; cb = 0.18; if (db < 0.022 * S && fract((x + 0.5) / (2 * P)) < 0.45) { cr *= 0.6; cg *= 0.6; cb *= 0.6; } }
    const e = em[i]; cr = lerp(cr, 0.78, e); cg = lerp(cg, 0.58, e); cb = lerp(cb, 0.2, e);
    const shade = 0.85 + fd * 2.0 + (fine[i] - 0.5) * 0.1, st = sstep(0.65, 0.85, stain[i]) * 0.35;
    r[i] = cr * shade * weave * (1 - st); g[i] = cg * shade * weave * (1 - st); b[i] = cb * shade * weave * (1 - st * 0.8);
    h[i] = 0.82 + fd + e * 0.02 + (weave - 1) * 0.2 + (trim ? 0.02 : 0) - sstep(4 * P, 0, db) * 0.05;
    spec[i] = trim || e > 0.3 ? 0.55 : 0.08; rough[i] = trim || e > 0.3 ? 0.35 : 0.9;
  }
  const rod = new Float32Array(C.N); seg(rod, S, 0.24 * S, Y0 * S, 0.76 * S, Y0 * S, 0.011 * S, 1, true); disc2(rod, S, 0.24 * S, Y0 * S, 0.02 * S, 1, true); disc2(rod, S, 0.76 * S, Y0 * S, 0.02 * S, 1, true);
  for (let i = 0; i < C.N; i++) if (rod[i] > 0) { const t = rod[i], k = c01(t * 4); h[i] = Math.max(h[i], 0.9 + t * 0.12); r[i] = lerp(r[i], 0.2 + t * 0.1, k); g[i] = lerp(g[i], 0.18 + t * 0.08, k); b[i] = lerp(b[i], 0.16 + t * 0.06, k); spec[i] = 0.6; rough[i] = 0.35; }
  C.normal = 1.2;
};
MAT.window_stained = (C, F) => {
  masonry(C, F, Object.assign({}, STONE, { layout: { rows: 5, cols: [2, 3], jit: 0.3, rowJit: 0.15, seed: 15 }, ns: 13 }));
  grime(C, F, 0.4, 611);
  const { S, P, h, r, g, b, spec, rough } = C, W = F.worley(7, 612, 0.9), streak = F.fbm(4, 32, 3, 613), fine = F.fbm(64, 64, 2, 614), bub = F.worley(48, 615);
  const yS = 0.42, hw = 0.24, rr = 0.32, cxL = 0.5 - hw + rr, cxR = 0.5 + hw - rr, yB = 0.88, rose = [0.5, 0.3, 0.1];
  const sd = (u, v) => { // signed distance (uv), positive inside the lancet
    let d = Math.min(hw - Math.abs(u - 0.5), yB - v);
    if (v < yS) d = Math.min(d, rr - Math.hypot(u - cxL, v - yS), rr - Math.hypot(u - cxR, v - yS));
    return d;
  };
  const pal = [[0.1, 0.25, 0.85], [0.8, 0.1, 0.1], [0.95, 0.7, 0.15], [0.15, 0.6, 0.25], [0.45, 0.15, 0.65], [0.12, 0.45, 0.9], [0.85, 0.35, 0.1]];
  emis(C);
  for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
    const u = (x + 0.5) / S, v = (y + 0.5) / S, d = sd(u, v) * S, rev = 0.035 * S;
    if (v > yB && v < yB + 0.045 && Math.abs(u - 0.5) < hw + 0.05) { // sill
      const e = Math.min((v - yB) * S, (yB + 0.045 - v) * S, (hw + 0.05 - Math.abs(u - 0.5)) * S), t = sstep(0, 3 * P, e);
      h[i] = lerp(h[i], 0.95, t); const k = 1.15; r[i] = lerp(r[i], 0.5 * k * (0.9 + fine[i] * 0.2), t); g[i] = lerp(g[i], 0.48 * k * (0.9 + fine[i] * 0.2), t); b[i] = lerp(b[i], 0.45 * k * (0.9 + fine[i] * 0.2), t); continue;
    }
    if (d < -rev) continue;
    if (d < 0) { // reveal: smooth dressed stone sloping inward
      const t = (d + rev) / rev; h[i] = 0.8 - t * 0.45 + (fine[i] - 0.5) * 0.03; const k = (0.95 - t * 0.35) * (0.9 + fine[i] * 0.2); r[i] = 0.5 * k; g[i] = 0.48 * k; b[i] = 0.45 * k; spec[i] = 0.12; rough[i] = 0.8; continue;
    }
    // glass + lead
    const dr = Math.hypot(u - rose[0], v - rose[1]);
    let lead = 0, col;
    if (dr < rose[2] + 0.01) {
      const th = Math.atan2(v - rose[1], u - rose[0]), sec = Math.floor((th / TAU + 0.5) * 8 + 0.5) % 8, sf = fract((th / TAU + 0.5) * 8 + 0.5);
      if (Math.abs(dr - rose[2]) * S < 1.6 * P || Math.abs(dr - rose[2] * 0.45) * S < 1.3 * P || (dr > rose[2] * 0.45 && Math.min(sf, 1 - sf) * dr * TAU / 8 * S < 1.2 * P)) lead = 1;
      col = dr < rose[2] * 0.45 ? [0.95, 0.75, 0.2] : sec % 2 ? [0.8, 0.1, 0.12] : [0.15, 0.3, 0.9];
    } else {
      if (W.edge[i] * W.cs < 1.3 * P) lead = 1;
      if (Math.abs(v - 0.62) * S < 2.2 * P) lead = 2;
      col = pal[(W.rnd[W.id[i]] * pal.length) | 0];
    }
    if (d < 2.2 * P) lead = 1;
    if (lead) {
      const k = lead === 2 ? 0.2 : 0.15; r[i] = k * (0.9 + fine[i] * 0.3); g[i] = k * (0.9 + fine[i] * 0.3); b[i] = k * (0.95 + fine[i] * 0.3); h[i] = lead === 2 ? 0.62 : 0.52; spec[i] = 0.5; rough[i] = 0.45;
    } else {
      const sk = 0.75 + (streak[i] - 0.5) * 0.5 + (fine[i] - 0.5) * 0.15, bb = bub.f1[i] < 0.1 && bub.rnd[bub.id[i]] < 0.3 ? 0.25 : 0;
      r[i] = col[0] * 0.3 * sk; g[i] = col[1] * 0.3 * sk; b[i] = col[2] * 0.3 * sk; h[i] = 0.4 + (streak[i] - 0.5) * 0.04; spec[i] = 0.95; rough[i] = 0.06;
      const ek = (0.65 + 0.35 * sk + bb) * (0.8 + 0.2 * (1 - v));
      C.er[i] = c01(col[0] * ek); C.eg[i] = c01(col[1] * ek); C.eb[i] = c01(col[2] * ek);
    }
  }
  C.normal = 1.2;
};

// ================================================================= registry / API
export const WALL_IDS = ['stone', 'stone_moss', 'stone_blood', 'brick_red', 'brick_dark', 'wood_panel', 'wallpaper', 'wallpaper_green', 'bookshelf',
  'metal_panel', 'tech_panel', 'tech_pipes', 'hazard', 'flesh', 'lava_rock', 'bone_wall', 'marble', 'cave_rock', 'ice', 'portrait', 'banner_red',
  'window_stained', 'door_wood', 'door_metal', 'door_red', 'door_blue', 'door_gold', 'door_exit', 'switch_off', 'switch_on', 'secret'];
export const DOOR_IDS = ['door_wood', 'door_metal', 'door_red', 'door_blue', 'door_gold', 'door_exit'];
export const FLOOR_IDS = ['floor_flagstone', 'floor_wood', 'floor_carpet', 'floor_tile', 'floor_metal', 'floor_grate', 'floor_dirt', 'floor_hellrock',
  'floor_ice', 'floor_blood', 'lava', 'slime', 'water'];
export const LIQUID_IDS = ['lava', 'slime', 'water'];
export const CEIL_IDS = ['ceil_stone', 'ceil_wood', 'ceil_plaster', 'ceil_tech', 'ceil_rock', 'ceil_hell'];
export const MATERIAL_IDS = [...WALL_IDS, ...FLOOR_IDS, ...CEIL_IDS];

// Suggested palettes per level theme. fog/ambient/light are linear-ish 0..1 RGB floats.
export const THEMES = {
  dungeon: { walls: ['stone', 'stone_moss', 'stone_blood', 'brick_dark', 'banner_red'], floor: ['floor_flagstone', 'floor_dirt', 'floor_blood'], ceil: ['ceil_stone', 'ceil_wood'],
    doors: ['door_wood', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'secret', liquid: 'water',
    fog: [0.045, 0.04, 0.035], ambient: [0.16, 0.145, 0.13], light: [1.0, 0.76, 0.48] },
  manor: { walls: ['wood_panel', 'wallpaper', 'wallpaper_green', 'bookshelf', 'portrait', 'window_stained', 'marble'], floor: ['floor_wood', 'floor_carpet', 'floor_tile'], ceil: ['ceil_plaster', 'ceil_wood'],
    doors: ['door_wood', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'wood_panel', liquid: 'water',
    fog: [0.06, 0.05, 0.042], ambient: [0.17, 0.15, 0.13], light: [1.0, 0.84, 0.62] },
  tech: { walls: ['metal_panel', 'tech_panel', 'tech_pipes', 'hazard'], floor: ['floor_metal', 'floor_grate'], ceil: ['ceil_tech'],
    doors: ['door_metal', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'metal_panel', liquid: 'slime',
    fog: [0.03, 0.045, 0.06], ambient: [0.12, 0.15, 0.18], light: [0.78, 0.9, 1.0] },
  hell: { walls: ['flesh', 'lava_rock', 'bone_wall', 'stone_blood', 'brick_red'], floor: ['floor_hellrock', 'floor_blood'], ceil: ['ceil_hell', 'ceil_rock'],
    doors: ['door_metal', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'lava_rock', liquid: 'lava',
    fog: [0.16, 0.035, 0.02], ambient: [0.22, 0.09, 0.06], light: [1.0, 0.48, 0.22] },
  cave: { walls: ['cave_rock', 'stone_moss'], floor: ['floor_dirt', 'floor_flagstone'], ceil: ['ceil_rock'],
    doors: ['door_wood', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'cave_rock', liquid: 'water',
    fog: [0.035, 0.045, 0.04], ambient: [0.11, 0.125, 0.115], light: [0.92, 0.86, 0.7] },
  ice: { walls: ['ice', 'cave_rock', 'marble'], floor: ['floor_ice', 'floor_flagstone'], ceil: ['ceil_rock'],
    doors: ['door_metal', 'door_red', 'door_blue', 'door_gold', 'door_exit'], secret: 'ice', liquid: 'water',
    fog: [0.32, 0.4, 0.48], ambient: [0.22, 0.27, 0.33], light: [0.8, 0.9, 1.0] },
};

const MAT_CACHE = new Map();
function pow2(n) { n = Math.max(32, Math.min(2048, n | 0)); let p = 32; while (p * 2 <= n) p *= 2; return (n - p) > (p * 2 - n) ? p * 2 : p; }
export function makeMaterial(id, size = 256) {
  const S = pow2(size), key = id + '@' + S;
  let mat = MAT_CACHE.get(key); if (mat) return mat;
  const gen = MAT[id]; if (!gen) throw new Error('textures: unknown material id ' + id);
  const C = makeCtx(S, hashStr(id));
  gen(C, getFields(S));
  mat = finalize(C, id);
  MAT_CACHE.set(key, mat);
  return mat;
}
export function makeAllMaterials(size = 256) { const out = {}; for (const id of MATERIAL_IDS) out[id] = makeMaterial(id, size); return out; }
export function clearTextureCache() { MAT_CACHE.clear(); FIELDS.clear(); }
