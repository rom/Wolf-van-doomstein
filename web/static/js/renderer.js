// WebGL2 renderer: normal-mapped, light-mapped world geometry, dynamic
// shadowed point lights, billboarded sprite atlas, sky, first-person weapon
// and an HDR post-processing chain (bloom, ACES tone mapping, vignette,
// grain, chromatic aberration, damage/pickup flashes).
'use strict';
import * as S from './shaders.js';
import { mat4, clamp, makeCanvas } from './util.js';
import { WALL, DOOR, SECRET, SKY, NONE } from './levels.js';

const LIQUIDS = new Set(['lava', 'slime', 'water']);
const PAGE = 2048;

function compile(gl, vs, fs, name) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const nm = info.name.replace(/\[0\]$/, '');
    u[nm] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

/** Shelf packer for sprite atlas pages. */
class Packer {
  constructor(size, pad) { this.size = size; this.pad = pad; this.pages = []; this.newPage(); }
  newPage() { this.pages.push({ x: 0, y: 0, rowH: 0 }); }
  add(w, h) {
    const p = this.pad;
    let pg = this.pages[this.pages.length - 1];
    if (pg.x + w + p * 2 > this.size) { pg.x = 0; pg.y += pg.rowH; pg.rowH = 0; }
    if (pg.y + h + p * 2 > this.size) { this.newPage(); pg = this.pages[this.pages.length - 1]; }
    const r = { page: this.pages.length - 1, x: pg.x + p, y: pg.y + p, w, h };
    pg.x += w + p * 2;
    pg.rowH = Math.max(pg.rowH, h + p * 2);
    return r;
  }
}

export class Renderer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.hdr = !!gl.getExtension('EXT_color_buffer_float');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.maxSamples = this.hdr ? gl.getParameter(gl.MAX_SAMPLES) : 0;
    this.opts = { renderScale: 1, msaa: 4, bloom: true, shadows: true, lights: S.MAX_LIGHTS, grain: 0.035, vignette: 0.55, aberration: 0.15, brightness: 1, fov: 90, ...opts };
    this.progs = {
      world: compile(gl, S.worldVS, S.worldFS, 'world'),
      sprite: compile(gl, S.spriteVS, S.spriteFS, 'sprite'),
      sky: compile(gl, S.fullVS, S.skyFS, 'sky'),
      weapon: compile(gl, S.weaponVS, S.weaponFS, 'weapon'),
      bright: compile(gl, S.fullVS, S.brightFS, 'bright'),
      down: compile(gl, S.fullVS, S.downFS, 'down'),
      up: compile(gl, S.fullVS, S.upFS, 'up'),
      comp: compile(gl, S.fullVS, S.compositeFS, 'composite'),
    };
    this.emptyVAO = gl.createVertexArray();
    // sprite quad + instance buffer
    this.spriteVAO = gl.createVertexArray();
    gl.bindVertexArray(this.spriteVAO);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, 0, 0.5, 0, -0.5, 1, 0.5, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 64, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    this.instData = new Float32Array(16 * 4096);
    // weapon quad
    this.weaponVAO = gl.createVertexArray();
    gl.bindVertexArray(this.weaponVAO);
    const wq = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, wq);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    // door box meshes (thin along z or x) and secret cube
    this.boxes = {};
    this.frames = new Map();
    this.weaponTex = null;
    this.level = null;
    this.size = [1, 1];
    this.targets = null;
    this.lightsU = { pos: new Float32Array(S.MAX_LIGHTS * 4), col: new Float32Array(S.MAX_LIGHTS * 4) };
  }

  setOptions(o) {
    const needResize = (o.renderScale !== undefined && o.renderScale !== this.opts.renderScale) || (o.msaa !== undefined && o.msaa !== this.opts.msaa);
    Object.assign(this.opts, o);
    if (needResize) this.resize(true);
  }

  // ------------------------------------------------------------ textures
  _texArray(w, h, layers, srgb, mips) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    const levels = mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, w, h, Math.max(1, layers));
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (this.aniso && mips) gl.texParameterf(gl.TEXTURE_2D_ARRAY, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return t;
  }

  _upload(tex, layer, src, w, h, premult) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!premult);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    let img = src;
    if (src.width !== w || src.height !== h) {
      const c = makeCanvas(w, h);
      c.getContext('2d').drawImage(src, 0, 0, w, h);
      img = c;
    }
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  /** materials: array of {albedo, normal, spec, emissive} in level slot order. */
  setMaterials(materials, size) {
    const gl = this.gl;
    for (const k of ['alb', 'nrm', 'spc', 'ems']) if (this[k]) gl.deleteTexture(this[k]);
    const n = materials.length;
    this.alb = this._texArray(size, size, n, true, true);
    this.nrm = this._texArray(size, size, n, false, true);
    this.spc = this._texArray(size, size, n, false, true);
    this.ems = this._texArray(size, size, n, true, true);
    const black = makeCanvas(4, 4);
    const bctx = black.getContext('2d'); bctx.fillStyle = '#000'; bctx.fillRect(0, 0, 4, 4);
    materials.forEach((m, i) => {
      this._upload(this.alb, i, m.albedo, size, size);
      this._upload(this.nrm, i, m.normal, size, size);
      this._upload(this.spc, i, m.spec || black, size, size);
      this._upload(this.ems, i, m.emissive || black, size, size);
    });
    for (const t of [this.alb, this.nrm, this.spc, this.ems]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
  }

  /** frames: Map name -> {color, emissive}. Packs them into atlas pages. */
  setSprites(frames) {
    const gl = this.gl;
    if (this.atlas) { gl.deleteTexture(this.atlas); gl.deleteTexture(this.atlasE); }
    const list = [...frames.entries()].sort((a, b) => b[1].color.height - a[1].color.height);
    const packer = new Packer(PAGE, 3);
    const placed = list.map(([name, f]) => [name, f, packer.add(f.color.width, f.color.height)]);
    const pages = packer.pages.length;
    const ES = PAGE / 2; // emissive at half resolution
    this.atlas = this._texArray(PAGE, PAGE, pages, true, true);
    this.atlasE = this._texArray(ES, ES, pages, true, true);
    for (const t of [this.atlas, this.atlasE]) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, 4);
    }
    // compose page canvases then upload whole pages
    const pc = makeCanvas(PAGE, PAGE), pctx = pc.getContext('2d');
    const ec = makeCanvas(ES, ES), ectx = ec.getContext('2d');
    this.frames = new Map();
    for (let p = 0; p < pages; p++) {
      pctx.clearRect(0, 0, PAGE, PAGE);
      ectx.fillStyle = '#000'; ectx.fillRect(0, 0, ES, ES);
      for (const [name, f, r] of placed) {
        if (r.page !== p) continue;
        pctx.drawImage(f.color, r.x, r.y);
        if (f.emissive) ectx.drawImage(f.emissive, r.x / 2, r.y / 2, r.w / 2, r.h / 2);
        this.frames.set(name, { page: p, u0: (r.x + 0.5) / PAGE, v0: (r.y + 0.5) / PAGE, u1: (r.x + r.w - 0.5) / PAGE, v1: (r.y + r.h - 0.5) / PAGE, w: r.w, h: r.h });
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, p, PAGE, PAGE, 1, gl.RGBA, gl.UNSIGNED_BYTE, pc);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasE);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, p, ES, ES, 1, gl.RGBA, gl.UNSIGNED_BYTE, ec);
    }
    for (const t of [this.atlas, this.atlasE]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
    this.atlasPages = pages;
  }

  hasFrame(name) { return this.frames.has(name); }

  /** frames: [{color, emissive}] for the current weapon (idle, fire..., etc). */
  setWeaponFrames(list) {
    const gl = this.gl;
    if (this.weaponTex) { gl.deleteTexture(this.weaponTex); gl.deleteTexture(this.weaponTexE); }
    const w = list[0].color.width, h = list[0].color.height;
    this.weaponTex = this._texArray(w, h, list.length, true, true);
    this.weaponTexE = this._texArray(w >> 1, h >> 1, list.length, true, true);
    for (const t of [this.weaponTex, this.weaponTexE]) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const black = makeCanvas(4, 4);
    list.forEach((f, i) => {
      this._upload(this.weaponTex, i, f.color, w, h, true);
      this._upload(this.weaponTexE, i, f.emissive || black, w >> 1, h >> 1);
    });
    for (const t of [this.weaponTex, this.weaponTexE]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
    this.weaponAspect = w / h;
  }

  // ------------------------------------------------------------ level
  setLevel(L) {
    const gl = this.gl;
    this.level = L;
    const W = L.width, H = L.height, WH = L.wallHeight;
    const verts = [];
    const vScale = Math.max(1, Math.round(WH)) / WH;
    const flagOf = (slot) => (LIQUIDS.has(L.materials[slot]) ? 1 : 0);
    // quad helper: 4 corners p0..p3 (counter-clockwise seen from the front), uvs, normal, tangent(+w)
    const quad = (p, uv, n, t, layer, flags) => {
      const idx = [0, 1, 2, 0, 2, 3];
      for (const k of idx) verts.push(p[k][0], p[k][1], p[k][2], uv[k][0], uv[k][1], n[0], n[1], n[2], t[0], t[1], t[2], t[3], layer, flags);
    };
    const solidAt = (x, y) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return true;
      const c = L.cells[y * W + x];
      return c === WALL;
    };
    const styleWall = (i) => (L.room[i] >= 0 ? L.styles[L.room[i]].wall : L.corridorStyle.wall);
    const sw = L.exit.switch;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const c = L.cells[i];
      if (c === WALL) continue;
      // floor
      const fl = L.floorMat[i];
      quad([[x, 0, y + 1], [x + 1, 0, y + 1], [x + 1, 0, y], [x, 0, y]], [[x, y + 1], [x + 1, y + 1], [x + 1, y], [x, y]], [0, 1, 0], [1, 0, 0, 1], fl, flagOf(fl));
      // ceiling
      const cl = L.ceilMat[i];
      if (cl !== SKY) quad([[x, WH, y], [x + 1, WH, y], [x + 1, WH, y + 1], [x, WH, y + 1]], [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]], [0, -1, 0], [1, 0, 0, -1], cl, 0);
      // walls around this open cell, facing into it
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (!solidAt(nx, ny)) continue;
        const ni = ny * W + nx;
        let mat = (nx >= 0 && ny >= 0 && nx < W && ny < H && L.wallMat[ni] !== NONE) ? L.wallMat[ni] : styleWall(i);
        if (c === DOOR) mat = L.materials.indexOf('metal_panel') >= 0 ? L.materials.indexOf('metal_panel') : styleWall(i);
        if (sw && nx === sw.x && ny === sw.y) mat = styleWall(i); // the switch itself is a separate overlay quad
        const n = [-dx, 0, -dy];
        // face plane at the shared edge
        const ex = dx > 0 ? x + 1 : dx < 0 ? x : null;
        const ez = dy > 0 ? y + 1 : dy < 0 ? y : null;
        let a, b; // bottom corners left->right as seen from the open cell
        if (dx > 0) { a = [ex, y]; b = [ex, y + 1]; } else if (dx < 0) { a = [ex, y + 1]; b = [ex, y]; } else if (dy > 0) { a = [x + 1, ez]; b = [x, ez]; } else { a = [x, ez]; b = [x + 1, ez]; }
        const t = [b[0] - a[0], 0, b[1] - a[1], 1];
        const vTop = 0, vBot = WH * vScale;
        quad([[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], WH, b[1]], [a[0], WH, a[1]]], [[0, vBot], [1, vBot], [1, vTop], [0, vTop]], n, t, mat, 0);
      }
    }
    const data = new Float32Array(verts);
    if (this.worldVAO) { gl.deleteVertexArray(this.worldVAO); gl.deleteBuffer(this.worldBuf); }
    this.worldVAO = gl.createVertexArray();
    gl.bindVertexArray(this.worldVAO);
    this.worldBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = 14 * 4;
    const attr = (loc, size, off) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); };
    attr(0, 3, 0); attr(1, 2, 3); attr(2, 3, 5); attr(3, 4, 8); attr(4, 2, 12);
    this.worldCount = data.length / 14;

    // door slabs and secret blocks: one small mesh each kind, drawn with an offset
    this._buildBoxes(WH, vScale);
    // exit switch overlay quad
    this._buildSwitch(L, WH);
    gl.bindVertexArray(null);
    this._bakeLight(L);
    this._buildOcc(L);
  }

  _meshVAO(verts) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    const stride = 14 * 4;
    const attr = (loc, size, off) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); };
    attr(0, 3, 0); attr(1, 2, 3); attr(2, 3, 5); attr(3, 4, 8); attr(4, 2, 12);
    gl.bindVertexArray(null);
    return { vao, count: verts.length / 14 };
  }

  _box(sx, sy, sz, uvScaleV) {
    // axis-aligned box centred on x/z, from y=0 to sy; faces with outward normals
    const v = [];
    const hx = sx / 2, hz = sz / 2;
    const face = (p, n, t, uw) => {
      const uv = [[0, uvScaleV], [uw, uvScaleV], [uw, 0], [0, 0]];
      for (const k of [0, 1, 2, 0, 2, 3]) v.push(p[k][0], p[k][1], p[k][2], uv[k][0], uv[k][1], n[0], n[1], n[2], t[0], t[1], t[2], 1, 0, 0);
    };
    face([[-hx, 0, hz], [hx, 0, hz], [hx, sy, hz], [-hx, sy, hz]], [0, 0, 1], [1, 0, 0], sx);   // +z
    face([[hx, 0, -hz], [-hx, 0, -hz], [-hx, sy, -hz], [hx, sy, -hz]], [0, 0, -1], [-1, 0, 0], sx); // -z
    face([[hx, 0, hz], [hx, 0, -hz], [hx, sy, -hz], [hx, sy, hz]], [1, 0, 0], [0, 0, -1], sz);   // +x
    face([[-hx, 0, -hz], [-hx, 0, hz], [-hx, sy, hz], [-hx, sy, -hz]], [-1, 0, 0], [0, 0, 1], sz); // -x
    return this._meshVAO(v);
  }

  _buildBoxes(WH, vScale) {
    for (const b of Object.values(this.boxes)) this.gl.deleteVertexArray(b.vao);
    const T = 0.14;
    this.boxes = {
      doorX: this._box(1, WH, T, 1), // slab spanning x (walls above/below in z)
      doorZ: this._box(T, WH, 1, 1), // slab spanning z
      secret: this._box(1, WH, 1, WH * vScale),
    };
  }

  _buildSwitch(L, WH) {
    const sw = L.exit.switch;
    const [dx, dy] = sw.dir; // direction from the wall into the open cell
    const cx = sw.x + 0.5 + dx * 0.505, cz = sw.y + 0.5 + dy * 0.505;
    const n = [dx, 0, dy];
    const t = [dy, 0, -dx]; // u direction (viewer's right)
    const hw = 0.5, y0 = 0, y1 = Math.min(1, WH);
    const a = [cx - t[0] * hw, cz - t[2] * hw], b = [cx + t[0] * hw, cz + t[2] * hw];
    const v = [];
    const p = [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]];
    const uv = [[0, 1], [1, 1], [1, 0], [0, 0]];
    for (const k of [0, 1, 2, 0, 2, 3]) v.push(p[k][0], p[k][1], p[k][2], uv[k][0], uv[k][1], n[0], n[1], n[2], t[0], t[1], t[2], 1, 0, 0);
    if (this.switchMesh) this.gl.deleteVertexArray(this.switchMesh.vao);
    this.switchMesh = this._meshVAO(v);
  }

  _buildOcc(L) {
    const gl = this.gl;
    const W = L.width, H = L.height;
    this.occData = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) this.occData[i] = (L.cells[i] === WALL || L.cells[i] === SECRET || L.cells[i] === DOOR) ? 255 : 0;
    if (this.occTex) gl.deleteTexture(this.occTex);
    this.occTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.occTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, this.occData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Marks a cell open (0) or blocking (1) for dynamic shadows (doors). */
  setOcc(x, y, blocking) {
    const L = this.level, i = y * L.width + x, v = blocking ? 255 : 0;
    if (this.occData[i] === v) return;
    this.occData[i] = v;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.occTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, 1, 1, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([v]));
  }

  /** Bakes static lights into a light map (4 texels per tile) with occlusion. */
  _bakeLight(L) {
    const gl = this.gl;
    const R = 4, W = L.width, H = L.height, TW = W * R, TH = H * R;
    const rgb = new Float32Array(TW * TH * 4);
    const dir = new Float32Array(TW * TH * 2);
    const solid = (x, y) => { const c = L.cells[y * W + x]; return c === WALL || c === SECRET; };
    const visible = (x0, y0, x1, y1) => {
      // DDA through the grid from (x0,y0) to (x1,y1)
      let cx = Math.floor(x0), cy = Math.floor(y0);
      const ex = Math.floor(x1), ey = Math.floor(y1);
      const dx = x1 - x0, dy = y1 - y0;
      const sx = Math.sign(dx), sy = Math.sign(dy);
      const tdx = dx !== 0 ? Math.abs(1 / dx) : 1e9, tdy = dy !== 0 ? Math.abs(1 / dy) : 1e9;
      let tx = dx > 0 ? (cx + 1 - x0) * tdx : (x0 - cx) * tdx;
      let ty = dy > 0 ? (cy + 1 - y0) * tdy : (y0 - cy) * tdy;
      for (let k = 0; k < 64; k++) {
        if (cx === ex && cy === ey) return true;
        if (tx < ty) { tx += tdx; cx += sx; } else { ty += tdy; cy += sy; }
        if (cx === ex && cy === ey) return true;
        if (solid(cx, cy)) return false;
      }
      return true;
    };
    const lights = L.lights.filter((l) => !l.exit).slice();
    // liquids glow
    const liq = L.liquid;
    const liqColor = { lava: [1.0, 0.35, 0.08], slime: [0.25, 0.9, 0.2], water: [0.1, 0.18, 0.25] }[liq];
    for (let i = 0; i < W * H; i++) {
      if (L.floorMat[i] === L.liquidSlot && L.cells[i] !== WALL && (i % 2 === 0 || liq !== 'water')) {
        lights.push({ x: (i % W) + 0.5, y: Math.floor(i / W) + 0.5, h: 0.15, color: liqColor.map((c) => c * 0.35), radius: 2.6, soft: true });
      }
    }
    // outdoor moonlight / hellfire sky
    const skyCol = L.sky === 'hell' ? [0.45, 0.14, 0.06] : [0.12, 0.15, 0.25];
    for (let ty = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++) {
      const ci = Math.floor(ty / R) * W + Math.floor(tx / R);
      if (L.ceilMat[ci] === SKY && L.cells[ci] !== WALL) {
        const o = (ty * TW + tx) * 4;
        rgb[o] += skyCol[0]; rgb[o + 1] += skyCol[1]; rgb[o + 2] += skyCol[2];
        dir[(ty * TW + tx) * 2] += 0.15; dir[(ty * TW + tx) * 2 + 1] -= 0.25;
      }
    }
    for (const l of lights) {
      const r = l.radius, lx = l.x, ly = l.y;
      const x0 = Math.max(0, Math.floor((lx - r) * R)), x1 = Math.min(TW - 1, Math.ceil((lx + r) * R));
      const y0 = Math.max(0, Math.floor((ly - r) * R)), y1 = Math.min(TH - 1, Math.ceil((ly + r) * R));
      const inten = l.soft ? 1 : 1.35;
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
        const px = (tx + 0.5) / R, py = (ty + 0.5) / R;
        const dx = lx - px, dy = ly - py;
        const d = Math.hypot(dx, dy);
        if (d >= r) continue;
        const cx = Math.floor(px), cy = Math.floor(py);
        if (solid(cx, cy)) {
          // texels inside walls: sample from the nearest open side so wall faces get light
        } else if (!visible(px, py, lx, ly)) continue;
        if (solid(cx, cy) && !visible(cx + 0.5 + Math.sign(dx) * 0.6, cy + 0.5 + Math.sign(dy) * 0.6, lx, ly)) continue;
        let att = 1 - d / r; att *= att;
        att *= inten * (0.6 + 0.4 * (l.h / Math.sqrt(l.h * l.h + d * d * 0.25)));
        const o = (ty * TW + tx) * 4;
        rgb[o] += l.color[0] * att; rgb[o + 1] += l.color[1] * att; rgb[o + 2] += l.color[2] * att;
        const lum = (l.color[0] + l.color[1] + l.color[2]) * att;
        const dd = Math.max(d, 0.05);
        dir[(ty * TW + tx) * 2] += (dx / dd) * lum;
        dir[(ty * TW + tx) * 2 + 1] += (dy / dd) * lum;
      }
    }
    // pack: rgb hdr, alpha unused; direction + ambient occlusion
    const dirBytes = new Uint8Array(TW * TH * 4);
    for (let ty = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++) {
      const k = ty * TW + tx;
      const lum = rgb[k * 4] + rgb[k * 4 + 1] + rgb[k * 4 + 2] + 1e-4;
      let ddx = dir[k * 2] / lum, ddy = dir[k * 2 + 1] / lum;
      const m = Math.hypot(ddx, ddy);
      if (m > 1) { ddx /= m; ddy /= m; }
      dirBytes[k * 4] = Math.round((ddx * 0.5 + 0.5) * 255);
      dirBytes[k * 4 + 1] = Math.round((ddy * 0.5 + 0.5) * 255);
      // ambient occlusion: distance to nearest solid within 1 tile
      const px = (tx + 0.5) / R, py = (ty + 0.5) / R;
      const cx = Math.floor(px), cy = Math.floor(py);
      let md = 1;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const nx = cx + ox, ny = cy + oy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || !solid(nx, ny)) continue;
        const qx = clamp(px, nx, nx + 1), qy = clamp(py, ny, ny + 1);
        md = Math.min(md, Math.hypot(px - qx, py - qy));
      }
      dirBytes[k * 4 + 2] = Math.round(clamp(md / 0.55, 0, 1) ** 0.7 * 255);
      dirBytes[k * 4 + 3] = 255;
    }
    const mk = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    if (this.lmTex) { gl.deleteTexture(this.lmTex); gl.deleteTexture(this.ldTex); }
    this.lmTex = mk();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, TW, TH, 0, gl.RGBA, gl.FLOAT, rgb);
    this.ldTex = mk();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, TW, TH, 0, gl.RGBA, gl.UNSIGNED_BYTE, dirBytes);
    // CPU copy for weapon / HUD lighting queries
    this.lmCPU = { rgb, TW, TH, R };
  }

  /** Static light at a world position (for the weapon and sprites tinting on the CPU). */
  lightAt(x, z) {
    const m = this.lmCPU;
    if (!m) return [1, 1, 1];
    const tx = clamp(Math.floor(x * m.R), 0, m.TW - 1), ty = clamp(Math.floor(z * m.R), 0, m.TH - 1);
    const o = (ty * m.TW + tx) * 4;
    return [m.rgb[o], m.rgb[o + 1], m.rgb[o + 2]];
  }

  // ------------------------------------------------------------ targets
  resize(force) {
    const gl = this.gl;
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth || window.innerWidth, ch = this.canvas.clientHeight || window.innerHeight;
    let scale = this.opts.renderScale;
    let w = Math.max(1, Math.round(cw * dpr * scale)), h = Math.max(1, Math.round(ch * dpr * scale));
    const maxPix = this.opts.maxPixels || 8.3e6; // up to native 4K
    if (w * h > maxPix) { const k = Math.sqrt(maxPix / (w * h)); w = Math.round(w * k); h = Math.round(h * k); }
    if (!force && w === this.size[0] && h === this.size[1]) return;
    this.size = [w, h];
    this.canvas.width = w; this.canvas.height = h;
    this._makeTargets(w, h);
  }

  _makeTargets(w, h) {
    const gl = this.gl;
    if (this.targets) {
      const t = this.targets;
      for (const x of [t.sceneTex, ...t.bloom.map((b) => b.tex)]) gl.deleteTexture(x);
      for (const x of [t.sceneFB, t.msFB, ...t.bloom.map((b) => b.fb)]) if (x) gl.deleteFramebuffer(x);
      for (const x of [t.depth, t.msColor, t.msDepth]) if (x) gl.deleteRenderbuffer(x);
    }
    const fmt = this.hdr ? gl.RGBA16F : gl.RGBA8;
    const tex = (tw, th) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, tw, th);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const t = { w, h };
    t.sceneTex = tex(w, h);
    t.sceneFB = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.sceneFB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.sceneTex, 0);
    t.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depth);
    const samples = Math.min(this.opts.msaa | 0, this.maxSamples | 0);
    if (samples > 1) {
      t.msFB = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFB);
      t.msColor = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.msColor);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.msColor);
      t.msDepth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.msDepth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.msDepth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { gl.deleteFramebuffer(t.msFB); t.msFB = null; }
    }
    t.bloom = [];
    let bw = w >> 1, bh = h >> 1;
    for (let i = 0; i < 6 && bw > 4 && bh > 4; i++) {
      const bt = tex(bw, bh);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bt, 0);
      t.bloom.push({ tex: bt, fb, w: bw, h: bh });
      bw >>= 1; bh >>= 1;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.targets = t;
  }

  // ------------------------------------------------------------ frame
  /**
   * view: { x, z, eye, angle, bob, roll }
   * scene: { sprites: [...instances], doors: [{x,y,axis,open,mat,kind,push}], lights: [{x,y,z,r,g,b,radius,shadow}],
   *          weapon: {layer, bobX, bobY, flash, tint}, flash: [r,g,b,a], time, switchOn, effects... }
   */
  render(view, scene) {
    const gl = this.gl, L = this.level;
    this.resize(false);
    const t = this.targets, [w, h] = this.size;
    const aspect = w / h;
    const fovH = (this.opts.fov * Math.PI) / 180;
    let fovY = 2 * Math.atan(Math.tan(fovH / 2) / aspect);
    fovY = clamp(fovY, 0.6, 1.75);
    const proj = mat4.perspective(fovY, aspect, 0.03, 120);
    const cx = Math.cos(view.angle), cz = Math.sin(view.angle);
    const ey = view.eye;
    const viewM = mat4.lookAt(view.x, ey, view.z, view.x + cx, ey + (view.pitch || 0), view.z + cz, Math.sin(view.roll || 0) * -cz * 0 + 0, 1, 0);
    const vp = mat4.multiply(proj, viewM);
    this.lastVP = vp;
    const theme = L.themeDef;

    gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFB || t.sceneFB);
    gl.viewport(0, 0, w, h);
    gl.clearColor(theme.fog[0], theme.fog[1], theme.fog[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // sky
    if (L.sky) {
      const p = this.progs.sky;
      gl.useProgram(p.p);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.uniformMatrix4fv(p.u.uInvVP, false, mat4.invert(vp));
      gl.uniform1f(p.u.uTime, scene.time);
      gl.uniform1i(p.u.uKind, L.sky === 'hell' ? 1 : 0);
      gl.bindVertexArray(this.emptyVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // lights uniforms
    const lp = this.lightsU.pos, lc = this.lightsU.col;
    const nl = Math.min(scene.lights.length, this.opts.lights);
    for (let i = 0; i < nl; i++) {
      const l = scene.lights[i];
      lp.set([l.x, l.y, l.z, l.radius], i * 4);
      lc.set([l.r, l.g, l.b, l.shadow && this.opts.shadows ? 1 : 0], i * 4);
    }
    const setCommon = (p) => {
      const u = p.u;
      gl.uniformMatrix4fv(u.uVP, false, vp);
      gl.uniform2f(u.uMapSize, L.width, L.height);
      gl.uniform3f(u.uCam, view.x, ey, view.z);
      gl.uniform1f(u.uTime, scene.time);
      const amb = theme.ambient, b = this.opts.brightness;
      gl.uniform3f(u.uAmbient, amb[0] * b, amb[1] * b, amb[2] * b);
      gl.uniform3fv(u.uFogColor, theme.fog);
      gl.uniform1f(u.uFogDensity, theme.fogDensity * (scene.fogMul || 1));
      gl.uniform1i(u.uNumLights, nl);
      gl.uniform4fv(u.uLightPos, lp);
      gl.uniform4fv(u.uLightCol, lc);
      gl.uniform1i(u.uShadows, this.opts.shadows ? 1 : 0);
      gl.uniform1f(u.uBrightness, b);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.lmTex); gl.uniform1i(u.uLM, 4);
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.ldTex); gl.uniform1i(u.uLD, 5);
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, this.occTex); gl.uniform1i(u.uOcc, 6);
    };

    // world
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    const wp = this.progs.world;
    gl.useProgram(wp.p);
    setCommon(wp);
    const bindArr = (unit, tex, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex); gl.uniform1i(wp.u[name], unit); };
    bindArr(0, this.alb, 'uAlb'); bindArr(1, this.nrm, 'uNrm'); bindArr(2, this.spc, 'uSpc'); bindArr(3, this.ems, 'uEms');
    gl.uniform1f(wp.u.uWallH, L.wallHeight);
    gl.uniform1f(wp.u.uEmisBoost, 1.6);
    gl.uniform3f(wp.u.uOffset, 0, 0, 0);
    gl.uniform1f(wp.u.uLayerOverride, -1);
    gl.bindVertexArray(this.worldVAO);
    gl.drawArrays(gl.TRIANGLES, 0, this.worldCount);
    // doors
    gl.disable(gl.CULL_FACE);
    for (const d of scene.doors) {
      if (d.kind === 'secret') {
        if (d.open >= 0.999) continue;
        gl.uniform3f(wp.u.uOffset, d.x + 0.5, -d.open * L.wallHeight * 1.01, d.y + 0.5);
        gl.uniform1f(wp.u.uLayerOverride, d.styleWall);
        gl.bindVertexArray(this.boxes.secret.vao);
        gl.drawArrays(gl.TRIANGLES, 0, this.boxes.secret.count);
      } else {
        if (d.open >= 0.999) continue;
        const slide = d.open * 0.96;
        // axis 'z' => walls on left/right (x±1) => slab spans x, slides along x
        const box = d.axis === 'z' ? this.boxes.doorX : this.boxes.doorZ;
        const px = d.x + 0.5 + (d.axis === 'z' ? slide : 0), pz = d.y + 0.5 + (d.axis === 'z' ? 0 : slide);
        gl.uniform3f(wp.u.uOffset, px, 0, pz);
        gl.uniform1f(wp.u.uLayerOverride, d.mat);
        gl.bindVertexArray(box.vao);
        gl.drawArrays(gl.TRIANGLES, 0, box.count);
      }
    }
    // exit switch overlay
    gl.uniform3f(wp.u.uOffset, 0, 0, 0);
    gl.uniform1f(wp.u.uLayerOverride, L.materials.indexOf(scene.switchOn ? 'switch_on' : 'switch_off'));
    gl.bindVertexArray(this.switchMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.switchMesh.count);
    gl.uniform1f(wp.u.uLayerOverride, -1);
    gl.enable(gl.CULL_FACE);

    // sprites
    this._drawSprites(scene.sprites, setCommon, view);

    // weapon
    if (scene.weapon && this.weaponTex) this._drawWeapon(scene.weapon, w, h);

    // resolve MSAA
    if (t.msFB) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.msFB);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.sceneFB);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    this._post(scene);
  }

  _drawSprites(list, setCommon, view) {
    const gl = this.gl;
    if (!list.length || !this.atlas) return;
    const p = this.progs.sprite;
    gl.useProgram(p.p);
    setCommon(p);
    gl.uniform3f(p.u.uCamRight, -Math.sin(view.angle), 0, Math.cos(view.angle));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas); gl.uniform1i(p.u.uAtlas, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasE); gl.uniform1i(p.u.uAtlasE, 1);
    gl.bindVertexArray(this.spriteVAO);
    gl.disable(gl.CULL_FACE);
    const cx = Math.cos(view.angle), cz = Math.sin(view.angle);
    const passes = [[], [], []];
    for (const s of list) {
      const f = this.frames.get(s.frame);
      if (!f) continue;
      s._f = f;
      s._d = (s.x - view.x) * cx + (s.z - view.z) * cz;
      if (s._d < -1.5) continue;
      passes[s.pass || 0].push(s);
    }
    passes[1].sort((a, b) => b._d - a._d);
    passes[2].sort((a, b) => b._d - a._d);
    for (let pass = 0; pass < 3; pass++) {
      const arr = passes[pass];
      if (!arr.length) continue;
      if (pass === 0) { gl.disable(gl.BLEND); gl.depthMask(true); if (this.targets.msFB) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); }
      else if (pass === 1) { gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      else { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false); }
      gl.uniform1i(p.u.uPass, pass);
      const need = arr.length * 16;
      if (this.instData.length < need) this.instData = new Float32Array(need * 2);
      const d = this.instData;
      let o = 0;
      for (const s of arr) {
        const f = s._f;
        const hgt = s.h !== undefined ? s.h : s.w * (f.h / f.w);
        d[o++] = s.x; d[o++] = s.y; d[o++] = s.z; d[o++] = s.w;
        d[o++] = hgt; d[o++] = f.page; d[o++] = s.flags || 0; d[o++] = s.alpha === undefined ? 1 : s.alpha;
        d[o++] = f.u0; d[o++] = f.v0; d[o++] = f.u1; d[o++] = f.v1;
        const tn = s.tint || [1, 1, 1];
        d[o++] = tn[0]; d[o++] = tn[1]; d[o++] = tn[2]; d[o++] = s.emis === undefined ? 1 : s.emis;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
      gl.bufferData(gl.ARRAY_BUFFER, d.subarray(0, o), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, arr.length);
    }
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
  }

  _drawWeapon(wpn, w, h) {
    const gl = this.gl;
    const p = this.progs.weapon;
    gl.useProgram(p.p);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // weapon covers a fixed fraction of screen height; keep its aspect
    const aspect = w / h;
    const hh = Math.min(1.25, 1.25 * (aspect < 1 ? aspect * 1.2 : 1)); // NDC height (of 2)
    const ww = hh * this.weaponAspect / aspect;
    const x0 = -ww / 2 + wpn.bobX, y0 = -1 - 0.02 + wpn.bobY - (wpn.lower || 0) * hh;
    gl.uniform4f(p.u.uRect, x0, y0, x0 + ww, y0 + hh);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.weaponTex); gl.uniform1i(p.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.weaponTexE); gl.uniform1i(p.u.uTexE, 1);
    gl.uniform1f(p.u.uLayer, wpn.layer);
    const b = this.opts.brightness;
    gl.uniform3f(p.u.uLight, wpn.light[0] * b, wpn.light[1] * b, wpn.light[2] * b);
    gl.uniform3fv(p.u.uTint, wpn.tint || [1, 1, 1]);
    gl.uniform1f(p.u.uFlash, wpn.flash || 0);
    gl.bindVertexArray(this.weaponVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }

  _post(scene) {
    const gl = this.gl, t = this.targets;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.emptyVAO);
    const useBloom = this.opts.bloom && t.bloom.length > 2;
    if (useBloom) {
      // bright pass to half res
      let p = this.progs.bright;
      gl.useProgram(p.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloom[0].fb);
      gl.viewport(0, 0, t.bloom[0].w, t.bloom[0].h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.sceneTex);
      gl.uniform1i(p.u.uSrc, 0);
      gl.uniform1f(p.u.uThreshold, this.hdr ? 0.85 : 0.7);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      p = this.progs.down;
      gl.useProgram(p.p);
      for (let i = 1; i < t.bloom.length; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloom[i].fb);
        gl.viewport(0, 0, t.bloom[i].w, t.bloom[i].h);
        gl.bindTexture(gl.TEXTURE_2D, t.bloom[i - 1].tex);
        gl.uniform1i(p.u.uSrc, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      p = this.progs.up;
      gl.useProgram(p.p);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = t.bloom.length - 1; i > 0; i--) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloom[i - 1].fb);
        gl.viewport(0, 0, t.bloom[i - 1].w, t.bloom[i - 1].h);
        gl.bindTexture(gl.TEXTURE_2D, t.bloom[i].tex);
        gl.uniform1i(p.u.uSrc, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.disable(gl.BLEND);
    }
    const p = this.progs.comp;
    gl.useProgram(p.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, t.w, t.h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.sceneTex); gl.uniform1i(p.u.uScene, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, useBloom ? t.bloom[0].tex : t.sceneTex); gl.uniform1i(p.u.uBloom, 1);
    gl.uniform1f(p.u.uBloomStrength, useBloom ? 0.55 : 0);
    gl.uniform1f(p.u.uExposure, scene.exposure || 1.15);
    gl.uniform1f(p.u.uTime, scene.time);
    gl.uniform1f(p.u.uGrain, this.opts.grain);
    gl.uniform1f(p.u.uVignette, this.opts.vignette);
    gl.uniform1f(p.u.uAberration, this.opts.aberration + (scene.aberration || 0));
    gl.uniform1f(p.u.uSaturation, scene.saturation === undefined ? 1.08 : scene.saturation);
    gl.uniform4fv(p.u.uFlash, scene.flash || [0, 0, 0, 0]);
    gl.uniform3fv(p.u.uGrade, scene.grade || [1, 1, 1]);
    gl.uniform2f(p.u.uRes, t.w, t.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
