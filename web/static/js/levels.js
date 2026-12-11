// Procedural level generator: 40 deterministic levels built from five layout
// generators (dungeon, maze, house, cave, boss arena), with locked doors and
// keys, secrets, lights, monsters, items and decorations.
'use strict';
import { rng, hashString } from './util.js';
import { LEVELS, THEMES, DECOR, MONSTERS, BOSS_OF_LEVEL, WEAPON_LEVEL, difficulty, DIFFICULTIES } from './data.js';

export const FLOOR = 0, WALL = 1, DOOR = 2, SECRET = 3;
export const SKY = 255, NONE = 255;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const ACCENTS = new Set(['banner_red', 'portrait', 'window_stained', 'bookshelf', 'stone_blood', 'bone_wall', 'hazard', 'tech_pipes', 'ice']);
const LIGHT_DECOR = { dungeon: ['torch', 'brazier'], manor: ['lamp', 'chandelier', 'table'], tech: ['tech_pillar', 'computer', 'lamp'], hell: ['brazier', 'lava_pot', 'crystal'], cave: ['crystal', 'torch'], crypt: ['brazier', 'torch', 'crystal'] };
const CORRIDOR_LIGHT = { dungeon: [1, 0.6, 0.3], manor: [1, 0.85, 0.6], tech: [0.4, 0.75, 1], hell: [1, 0.35, 0.15], cave: [0.5, 0.6, 1], crypt: [0.6, 1, 0.75] };

export const LEVEL_COUNT = LEVELS.length;

class Grid {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.cells = new Uint8Array(w * h).fill(WALL);
    this.room = new Int16Array(w * h).fill(-2); // -2 wall, -1 corridor, >=0 room index
  }
  idx(x, y) { return y * this.w + x; }
  in(x, y) { return x > 0 && y > 0 && x < this.w - 1 && y < this.h - 1; }
  get(x, y) { return (x < 0 || y < 0 || x >= this.w || y >= this.h) ? WALL : this.cells[y * this.w + x]; }
  carve(x, y, room) {
    if (!this.in(x, y)) return;
    const i = this.idx(x, y);
    if (this.cells[i] === WALL) { this.cells[i] = FLOOR; this.room[i] = room; } else if (room >= 0 && this.room[i] < 0) this.room[i] = room;
  }
  rect(x0, y0, w, h, room) { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.carve(x, y, room); }
  passable(x, y) { const c = this.get(x, y); return c === FLOOR || c === DOOR; }
}

// ---------------------------------------------------------------- layouts

function layoutDungeon(g, r, rooms) {
  const target = Math.floor((g.w * g.h) / 110) + 4;
  for (let tries = 0; tries < 600 && rooms.length < target; tries++) {
    const w = r.int(4, 10), h = r.int(4, 9);
    const x = r.int(2, g.w - w - 3), y = r.int(2, g.h - h - 3);
    if (rooms.some((o) => x < o.x + o.w + 2 && x + w + 2 > o.x && y < o.y + o.h + 2 && y + h + 2 > o.y)) continue;
    rooms.push({ x, y, w, h });
  }
  rooms.forEach((rm, i) => g.rect(rm.x, rm.y, rm.w, rm.h, i));
  // connect rooms (Prim's MST on centers), plus a few loops
  const c = rooms.map((rm) => [rm.x + (rm.w >> 1), rm.y + (rm.h >> 1)]);
  const linked = [0], rest = rooms.map((_, i) => i).slice(1);
  const edges = [];
  while (rest.length) {
    let best = null;
    for (const a of linked) for (const b of rest) {
      const d = Math.abs(c[a][0] - c[b][0]) + Math.abs(c[a][1] - c[b][1]);
      if (!best || d < best[2]) best = [a, b, d];
    }
    edges.push(best); linked.push(best[1]); rest.splice(rest.indexOf(best[1]), 1);
  }
  for (let k = 0; k < Math.max(1, rooms.length / 5); k++) {
    const a = r.int(0, rooms.length - 1), b = r.int(0, rooms.length - 1);
    if (a !== b) edges.push([a, b, 0]);
  }
  for (const [a, b] of edges) corridor(g, r, c[a][0], c[a][1], c[b][0], c[b][1], r.chance(0.2) ? 2 : 1);
}

function corridor(g, r, x0, y0, x1, y1, width) {
  const horizFirst = r.chance(0.5);
  const seg = (ax, ay, bx, by) => {
    const dx = Math.sign(bx - ax), dy = Math.sign(by - ay);
    let x = ax, y = ay;
    for (;;) {
      for (let k = 0; k < width; k++) g.carve(x + (dy ? k : 0), y + (dx ? k : 0), -1);
      if (x === bx && y === by) break;
      x += dx; y += dy;
    }
  };
  if (horizFirst) { seg(x0, y0, x1, y0); seg(x1, y0, x1, y1); } else { seg(x0, y0, x0, y1); seg(x0, y1, x1, y1); }
}

function layoutMaze(g, r, rooms) {
  const cell = r.chance(0.5) ? 2 : 3; // corridor 1 or 2 wide
  const cw = Math.floor((g.w - 2) / cell), ch = Math.floor((g.h - 2) / cell);
  const seen = new Uint8Array(cw * ch);
  const open = (cx, cy) => { for (let y = 0; y < cell - 1; y++) for (let x = 0; x < cell - 1; x++) g.carve(1 + cx * cell + x, 1 + cy * cell + y, -1); };
  const stack = [[0, 0]]; seen[0] = 1; open(0, 0);
  while (stack.length) {
    const [cx, cy] = stack[stack.length - 1];
    const nb = r.shuffle(DIRS.slice()).filter(([dx, dy]) => {
      const nx = cx + dx, ny = cy + dy;
      return nx >= 0 && ny >= 0 && nx < cw && ny < ch && !seen[ny * cw + nx];
    });
    if (!nb.length) { stack.pop(); continue; }
    const [dx, dy] = nb[0], nx = cx + dx, ny = cy + dy;
    seen[ny * cw + nx] = 1; open(nx, ny);
    // knock the wall between
    for (let k = 0; k < cell - 1; k++) {
      const wx = 1 + cx * cell + (dx > 0 ? cell - 1 : dx < 0 ? -1 : k);
      const wy = 1 + cy * cell + (dy > 0 ? cell - 1 : dy < 0 ? -1 : k);
      g.carve(wx, wy, -1);
    }
    stack.push([nx, ny]);
  }
  // loops: remove some walls
  for (let i = 0; i < (g.w * g.h) / 40; i++) {
    const x = r.int(2, g.w - 3), y = r.int(2, g.h - 3);
    if (g.get(x, y) !== WALL) continue;
    if ((g.passable(x - 1, y) && g.passable(x + 1, y) && !g.passable(x, y - 1) && !g.passable(x, y + 1)) ||
        (g.passable(x, y - 1) && g.passable(x, y + 1) && !g.passable(x - 1, y) && !g.passable(x + 1, y))) g.carve(x, y, -1);
  }
  // a few chambers
  const n = r.int(3, 6);
  for (let i = 0; i < n * 4 && rooms.length < n; i++) {
    const w = r.int(4, 7), h = r.int(4, 7), x = r.int(2, g.w - w - 2), y = r.int(2, g.h - h - 2);
    if (rooms.some((o) => x < o.x + o.w + 1 && x + w + 1 > o.x && y < o.y + o.h + 1 && y + h + 1 > o.y)) continue;
    rooms.push({ x, y, w, h });
    g.rect(x, y, w, h, rooms.length - 1);
  }
  if (!rooms.length) { rooms.push({ x: 2, y: 2, w: 4, h: 4 }); g.rect(2, 2, 4, 4, 0); }
}

function layoutHouse(g, r, rooms, theme) {
  // recursive division into rooms separated by 1-thick walls with doorways
  const leaves = [];
  const split = (x, y, w, h, depth) => {
    const canV = w >= 11, canH = h >= 11;
    if ((!canV && !canH) || (depth > 2 && w * h < 70 && r.chance(0.4))) { leaves.push({ x, y, w, h }); return; }
    const vert = canV && (!canH || (w > h ? r.chance(0.8) : r.chance(0.2)));
    if (vert) {
      const s = r.int(x + 4, x + w - 5);
      split(x, y, s - x, h, depth + 1); split(s + 1, y, x + w - s - 1, h, depth + 1);
    } else {
      const s = r.int(y + 4, y + h - 5);
      split(x, y, w, s - y, depth + 1); split(x, s + 1, w, y + h - s - 1, depth + 1);
    }
  };
  split(1, 1, g.w - 2, g.h - 2, 0);
  for (const lf of leaves) { rooms.push(lf); g.rect(lf.x, lf.y, lf.w, lf.h, rooms.length - 1); }
  // doorways between adjacent rooms: collect shared wall segments
  const pairs = new Map();
  for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) {
    if (g.get(x, y) !== WALL) continue;
    const i = g.idx(x, y);
    let a = -1, b = -1;
    if (g.get(x - 1, y) === FLOOR && g.get(x + 1, y) === FLOOR) { a = g.room[i - 1]; b = g.room[i + 1]; } else if (g.get(x, y - 1) === FLOOR && g.get(x, y + 1) === FLOOR) { a = g.room[i - g.w]; b = g.room[i + g.w]; }
    if (a < 0 || b < 0 || a === b) continue;
    const key = a < b ? a * 1000 + b : b * 1000 + a;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push([x, y]);
  }
  // spanning tree over room adjacency + some extra openings
  const parent = rooms.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const keys = r.shuffle([...pairs.keys()]);
  for (const k of keys) {
    const a = Math.floor(k / 1000), b = k % 1000;
    const cand = pairs.get(k).filter(([x, y]) => !(g.get(x - 1, y - 1) === FLOOR && g.get(x + 1, y + 1) === FLOOR && false));
    if (cand.length < 3) continue;
    const join = find(a) !== find(b);
    if (!join && !r.chance(0.18)) continue;
    parent[find(a)] = find(b);
    const [x, y] = cand[r.int(1, cand.length - 2)];
    g.carve(x, y, -1);
    if (r.chance(0.2)) { const [x2, y2] = cand[r.int(1, cand.length - 2)]; g.carve(x2, y2, -1); }
  }
  // courtyards (outdoor) for themes with sky
  if (theme.sky) for (const rm of rooms) rm.outdoor = rm.w >= 8 && rm.h >= 8 && r.chance(0.35);
}

function layoutCave(g, r, rooms) {
  const tmp = new Uint8Array(g.w * g.h);
  for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) tmp[y * g.w + x] = r.chance(0.44) ? 1 : 0;
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (!g.in(x, y)) tmp[y * g.w + x] = 1;
  for (let it = 0; it < 5; it++) {
    const nxt = tmp.slice();
    for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) n += tmp[(y + dy) * g.w + x + dx];
      nxt[y * g.w + x] = n >= 5 ? 1 : 0;
    }
    tmp.set(nxt);
  }
  for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) if (!tmp[y * g.w + x]) g.carve(x, y, -1);
  // keep the largest region
  const comp = new Int32Array(g.w * g.h).fill(-1);
  let best = -1, bestSize = 0, id = 0;
  for (let i = 0; i < comp.length; i++) {
    if (g.cells[i] !== FLOOR || comp[i] >= 0) continue;
    const q = [i]; comp[i] = id; let size = 0;
    while (q.length) {
      const c = q.pop(); size++;
      for (const [dx, dy] of DIRS) {
        const n = c + dx + dy * g.w;
        if (g.cells[n] === FLOOR && comp[n] < 0) { comp[n] = id; q.push(n); }
      }
    }
    if (size > bestSize) { bestSize = size; best = id; }
    id++;
  }
  for (let i = 0; i < comp.length; i++) if (g.cells[i] === FLOOR && comp[i] !== best) { g.cells[i] = WALL; g.room[i] = -2; }
  // define "rooms" as open blobs for placement purposes (sample a few wide spots)
  for (let t = 0; t < 400 && rooms.length < 8; t++) {
    const x = r.int(3, g.w - 7), y = r.int(3, g.h - 7);
    let ok = true;
    for (let yy = y; yy < y + 4 && ok; yy++) for (let xx = x; xx < x + 4; xx++) if (g.get(xx, yy) !== FLOOR) { ok = false; break; }
    if (!ok || rooms.some((o) => Math.abs(o.x - x) < 8 && Math.abs(o.y - y) < 8)) continue;
    rooms.push({ x, y, w: 4, h: 4 });
    for (let yy = y; yy < y + 4; yy++) for (let xx = x; xx < x + 4; xx++) g.room[g.idx(xx, yy)] = rooms.length - 1;
  }
  if (!rooms.length) {
    for (let i = 0; i < g.cells.length; i++) if (g.cells[i] === FLOOR) { rooms.push({ x: i % g.w, y: Math.floor(i / g.w), w: 1, h: 1 }); break; }
  }
}

function layoutArena(g, r, rooms) {
  // antechamber (start) -> corridor -> huge arena with pillars and side alcoves
  const ax = 3, ay = (g.h >> 1) - 3;
  rooms.push({ x: ax, y: ay, w: 7, h: 7 });
  g.rect(ax, ay, 7, 7, 0);
  const arena = { x: 16, y: 5, w: g.w - 21, h: g.h - 10, arena: true };
  rooms.push(arena);
  g.rect(arena.x, arena.y, arena.w, arena.h, 1);
  corridor(g, r, ax + 6, ay + 3, arena.x, ay + 3, 2);
  // pillars in rings
  const cx = arena.x + arena.w / 2, cy = arena.y + arena.h / 2;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + Math.PI / 8, rad = Math.min(arena.w, arena.h) * 0.3;
    const px = Math.round(cx + Math.cos(a) * rad), py = Math.round(cy + Math.sin(a) * rad);
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { const i = g.idx(px + dx, py + dy); g.cells[i] = WALL; g.room[i] = -2; }
  }
  // supply alcoves north/south
  for (const side of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      const x = arena.x + 4 + k * (arena.w - 12);
      const y = side < 0 ? arena.y - 4 : arena.y + arena.h + 1;
      rooms.push({ x, y, w: 4, h: 3, alcove: true });
      g.rect(x, y, 4, 3, rooms.length - 1);
      g.carve(x + 1, side < 0 ? arena.y - 1 : arena.y + arena.h, -1);
      g.carve(x + 2, side < 0 ? arena.y - 1 : arena.y + arena.h, -1);
    }
  }
}

// ---------------------------------------------------------------- analysis

function bfs(g, sx, sy, block) {
  const dist = new Int32Array(g.w * g.h).fill(-1);
  const q = new Int32Array(g.w * g.h);
  let h = 0, t = 0;
  const s = g.idx(sx, sy);
  dist[s] = 0; q[t++] = s;
  while (h < t) {
    const c = q[h++];
    for (const [dx, dy] of DIRS) {
      const n = c + dx + dy * g.w;
      if (dist[n] >= 0) continue;
      const v = g.cells[n];
      if (v !== FLOOR && v !== DOOR) continue;
      if (block && block.has(n)) continue;
      dist[n] = dist[c] + 1; q[t++] = n;
    }
  }
  return dist;
}

function pathTo(g, dist, ex, ey) {
  const path = [];
  let c = g.idx(ex, ey);
  if (dist[c] < 0) return path;
  while (dist[c] > 0) {
    path.push(c);
    for (const [dx, dy] of DIRS) { const n = c + dx + dy * g.w; if (dist[n] === dist[c] - 1) { c = n; break; } }
  }
  path.push(c);
  return path.reverse();
}

const isChoke = (g, i) => {
  const x = i % g.w, y = (i / g.w) | 0;
  const wl = g.get(x - 1, y) === WALL, wr = g.get(x + 1, y) === WALL, wu = g.get(x, y - 1) === WALL, wd = g.get(x, y + 1) === WALL;
  return (wl && wr && !wu && !wd) || (wu && wd && !wl && !wr);
};

// ---------------------------------------------------------------- main

export function levelInfo(n) {
  const [name, theme, layout] = LEVELS[n - 1];
  return { n, name, theme, layout, boss: BOSS_OF_LEVEL[n] || null };
}

export function generateLevel(n, diffId = 'normal') {
  const info = levelInfo(n);
  const theme = THEMES[info.theme];
  const diff = difficulty(diffId);
  const r = rng(hashString(`wolf-van-doomstein/level/${n}`));
  const pr = rng(hashString(`wolf-van-doomstein/pop/${n}/${DIFFICULTIES.indexOf(diff)}`));

  let w = Math.min(92, 34 + Math.round(n * 1.25)), h = Math.min(84, 30 + Math.round(n * 1.1));
  if (info.layout === 'arena') { w = 46; h = 36; }
  if (info.layout === 'maze') { w |= 1; h |= 1; }
  const g = new Grid(w, h);
  const rooms = [];
  ({ dungeon: layoutDungeon, maze: layoutMaze, house: layoutHouse, cave: layoutCave, arena: layoutArena }[info.layout])(g, r, rooms, theme);

  // --- materials palette
  const mats = [];
  const slot = (id) => { let i = mats.indexOf(id); if (i < 0) { i = mats.length; mats.push(id); } return i; };
  const baseWalls = theme.walls.filter((m) => !ACCENTS.has(m));
  const accentWalls = theme.walls.filter((m) => ACCENTS.has(m));
  if (!baseWalls.length) baseWalls.push(theme.walls[0]);
  const corridorStyle = { wall: slot(baseWalls[0]), floor: slot(theme.floor[0]), ceil: slot(theme.ceil[0]) };
  const styles = rooms.map((rm) => {
    if (rm.outdoor) return { wall: slot(r.pick(baseWalls)), floor: slot(theme.outdoor ? theme.outdoor.floor : 'floor_dirt'), ceil: SKY, outdoor: true };
    return { wall: slot(r.pick(baseWalls)), floor: slot(r.pick(theme.floor)), ceil: slot(r.pick(theme.ceil)) };
  });
  const floorMat = new Uint8Array(w * h), ceilMat = new Uint8Array(w * h), wallMat = new Uint8Array(w * h).fill(NONE);
  const styleOf = (i) => (g.room[i] >= 0 ? styles[g.room[i]] : corridorStyle);
  for (let i = 0; i < w * h; i++) { const s = styleOf(i); floorMat[i] = s.floor; ceilMat[i] = s.ceil; }
  // face materials are taken from the floor-side style; accents on some wall cells
  if (accentWalls.length) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = g.idx(x, y);
    if (g.cells[i] === WALL && r.chance(0.07)) {
      let open = 0;
      for (const [dx, dy] of DIRS) if (g.get(x + dx, y + dy) === FLOOR) open++;
      if (open === 1) wallMat[i] = slot(r.pick(accentWalls));
    }
  }

  // --- start & exit
  const startRoom = rooms[0];
  const sx = startRoom.x + (startRoom.w >> 1), sy = startRoom.y + (startRoom.h >> 1);
  let dist = bfs(g, sx, sy);
  let ex = sx, ey = sy, best = -1;
  if (info.layout === 'arena') {
    const ar = rooms[1]; ex = ar.x + ar.w - 2; ey = ar.y + (ar.h >> 1);
  } else {
    for (let i = 0; i < w * h; i++) {
      if (dist[i] <= best) continue;
      const x = i % w, y = (i / w) | 0;
      let wallN = 0;
      for (const [dx, dy] of DIRS) if (g.get(x + dx, y + dy) === WALL && g.in(x + dx, y + dy) && wallMat[g.idx(x + dx, y + dy)] === NONE) wallN++;
      if (wallN) { best = dist[i]; ex = x; ey = y; }
    }
  }
  // exit switch on an adjacent wall
  let exitSwitch = null;
  for (const [dx, dy] of r.shuffle(DIRS.slice())) {
    const wx = ex + dx, wy = ey + dy;
    if (g.get(wx, wy) === WALL && g.in(wx, wy)) { exitSwitch = { x: wx, y: wy, dir: [-dx, -dy] }; break; }
  }
  if (!exitSwitch) { // fall back: make one
    exitSwitch = { x: ex + 1, y: ey, dir: [-1, 0] };
    g.cells[g.idx(ex + 1, ey)] = WALL;
  }
  wallMat[g.idx(exitSwitch.x, exitSwitch.y)] = slot('switch_off');
  slot('switch_on');

  // --- doors between rooms and corridors (normal doors)
  const doors = [];
  const doorAt = new Map();
  const addDoor = (i, kind) => {
    if (doorAt.has(i)) { doorAt.get(i).kind = kind; return doorAt.get(i); }
    const x = i % w, y = (i / w) | 0;
    const axis = g.get(x - 1, y) === WALL ? 'z' : 'x'; // 'z': walls left/right -> door plane spans x... see renderer
    const d = { x, y, kind, axis };
    g.cells[i] = DOOR; doors.push(d); doorAt.set(i, d);
    return d;
  };
  if (info.layout !== 'cave') {
    const p = { dungeon: 0.75, house: 1, maze: 0.0, arena: 1 }[info.layout];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = g.idx(x, y);
      if (g.cells[i] !== FLOOR || g.room[i] !== -1 || !isChoke(g, i)) continue;
      if (Math.abs(x - sx) + Math.abs(y - sy) < 2 || (x === ex && y === ey)) continue;
      let nearRoom = false;
      for (const [dx, dy] of DIRS) { const n = g.idx(x + dx, y + dy); if (g.room[n] >= 0) nearRoom = true; }
      let nearDoor = false;
      for (const [dx, dy] of DIRS) if (doorAt.has(g.idx(x + dx, y + dy))) nearDoor = true;
      if (nearRoom && !nearDoor && r.chance(p)) addDoor(i, 'normal');
    }
  }

  // --- locks & keys along the start->exit path
  const keyColors = ['red', 'blue', 'gold'];
  const wantLocks = info.layout === 'arena' ? 0 : n < 3 ? 0 : n < 12 ? 1 : n < 25 ? r.int(1, 2) : r.int(2, 3);
  const keys = [];
  const blocked = new Set();
  dist = bfs(g, sx, sy);
  let path = pathTo(g, dist, ex, ey);
  let lo = 0.25;
  for (let k = 0; k < wantLocks; k++) {
    let placed = false;
    const cands = path.filter((i, pi) => pi > path.length * lo && pi < path.length * 0.92 && isChoke(g, i) && !blocked.has(i));
    for (const c of cands) {
      const test = new Set(blocked); test.add(c);
      const d2 = bfs(g, sx, sy, test);
      if (d2[g.idx(ex, ey)] >= 0) continue; // not a chokepoint
      // key goes somewhere reachable now, but not trivially near
      const region = [];
      for (let i = 0; i < w * h; i++) if (d2[i] > 6 && g.cells[i] === FLOOR && (k === 0 || !keys.some((kk) => kk.regionHas && kk.regionHas[i]))) region.push(i);
      if (!region.length) continue;
      region.sort((a, b) => d2[b] - d2[a]);
      const ki = region[r.int(0, Math.min(region.length - 1, Math.floor(region.length * 0.3)))];
      const d = addDoor(c, keyColors[k]);
      d.kind = keyColors[k];
      blocked.add(c);
      keys.push({ color: keyColors[k], x: ki % w, y: (ki / w) | 0 });
      lo = path.indexOf(c) / path.length + 0.05;
      placed = true;
      break;
    }
    if (!placed) break;
  }

  // --- secrets: closets carved behind room walls, opened by a secret door
  const secrets = [];
  const nSecrets = info.layout === 'arena' ? 0 : Math.min(4, 1 + Math.floor(n / 9));
  for (let t = 0; t < 400 && secrets.length < nSecrets; t++) {
    const x = r.int(2, w - 3), y = r.int(2, h - 3);
    const i = g.idx(x, y);
    if (g.cells[i] !== WALL || wallMat[i] !== NONE) continue;
    const dir = DIRS.find(([dx, dy]) => g.get(x - dx, y - dy) === FLOOR && g.room[g.idx(x - dx, y - dy)] >= 0);
    if (!dir) continue;
    const [dx, dy] = dir, sz = r.int(2, 3);
    // closet extends in direction dir, must be solid rock with margin
    let ok = true;
    const cx0 = dx === 0 ? x - 1 : dx > 0 ? x + 1 : x - sz, cy0 = dy === 0 ? y - 1 : dy > 0 ? y + 1 : y - sz;
    const cw = dx === 0 ? 3 : sz, chh = dy === 0 ? 3 : sz;
    for (let yy = cy0 - 1; yy <= cy0 + chh && ok; yy++) for (let xx = cx0 - 1; xx <= cx0 + cw; xx++) {
      if (!g.in(xx, yy) || g.get(xx, yy) !== WALL || (xx === x && yy === y)) { if (!(xx === x && yy === y)) { ok = false; break; } }
    }
    if (!ok) continue;
    const sroom = rooms.length;
    rooms.push({ x: cx0, y: cy0, w: cw, h: chh, secret: true });
    styles.push({ wall: slot(baseWalls[0]), floor: slot(theme.floor[0]), ceil: slot(theme.ceil[0]) });
    g.rect(cx0, cy0, cw, chh, sroom);
    for (let yy = cy0; yy < cy0 + chh; yy++) for (let xx = cx0; xx < cx0 + cw; xx++) { const j = g.idx(xx, yy); floorMat[j] = styles[sroom].floor; ceilMat[j] = styles[sroom].ceil; }
    g.cells[i] = SECRET;
    floorMat[i] = styles[sroom].floor; ceilMat[i] = styles[sroom].ceil;
    const sd = { x, y, kind: 'secret', axis: 'x', push: [dx, dy] };
    doors.push(sd); doorAt.set(i, sd);
    secrets.push({ room: sroom, door: sd, x: cx0 + (cw >> 1), y: cy0 + (chh >> 1) });
  }

  // --- liquids: pools inside some rooms (never in start/exit room or arena center)
  const liquidSlot = slot(theme.liquid);
  for (let k = 1; k < rooms.length; k++) {
    const rm = rooms[k];
    if (rm.secret || rm.alcove || rm.w < 6 || rm.h < 6 || !r.chance(info.layout === 'arena' ? 1 : 0.22)) continue;
    const pw = r.int(2, rm.w - 4), ph = r.int(2, rm.h - 4);
    const px = rm.x + r.int(2, rm.w - pw - 2), py = rm.y + r.int(2, rm.h - ph - 2);
    for (let yy = py; yy < py + ph; yy++) for (let xx = px; xx < px + pw; xx++) {
      const j = g.idx(xx, yy);
      if (g.cells[j] === FLOOR && !(Math.abs(xx - ex) < 2 && Math.abs(yy - ey) < 2)) floorMat[j] = liquidSlot;
    }
    if (info.layout === 'arena') break;
  }

  // --- population helpers
  const occupied = new Uint8Array(w * h);
  occupied[g.idx(sx, sy)] = 1;
  for (const d of doors) occupied[g.idx(d.x, d.y)] = 1;
  const things = [];
  const lights = [];
  const free = (i) => g.cells[i] === FLOOR && !occupied[i] && floorMat[i] !== liquidSlot;
  const putThing = (t, i) => { occupied[i] = 1; t.x = (i % w) + 0.5; t.y = ((i / w) | 0) + 0.5; things.push(t); return t; };
  const regionCells = (filter) => { const out = []; for (let i = 0; i < w * h; i++) if (free(i) && filter(i)) out.push(i); return out; };
  const distS = bfs(g, sx, sy, blocked);
  const distAll = bfs(g, sx, sy);
  const keyRegion = (i) => distS[i] >= 0; // reachable before any lock

  // --- decorations, with lights
  const lightDecor = LIGHT_DECOR[info.theme] || ['torch'];
  const wallNeighbors = (x, y) => DIRS.reduce((s, [dx, dy]) => s + (g.get(x + dx, y + dy) === WALL ? 1 : 0), 0);
  const blockDecor = (i) => {
    // never block connectivity: check flood count with this cell blocked
    const test = new Set(blocked); test.add(i);
    for (const t of things) if (t.solid) test.add(g.idx(Math.floor(t.x), Math.floor(t.y)));
    const before = bfs(g, sx, sy, new Set([...test].filter((c) => c !== i)));
    const after = bfs(g, sx, sy, test);
    let a = 0, b = 0;
    for (let k = 0; k < w * h; k++) { if (before[k] >= 0) a++; if (after[k] >= 0) b++; }
    return a - b <= 1;
  };
  rooms.forEach((rm, k) => {
    if (rm.secret) return;
    const area = rm.w * rm.h;
    const nLights = rm.outdoor ? 1 : Math.max(1, Math.min(4, Math.round(area / 26)));
    const decorList = rm.outdoor && theme.outdoor ? theme.outdoor.decor : theme.decor;
    const cells = r.shuffle(regionCells((i) => g.room[i] === k));
    let placedLights = 0, placedDecor = 0;
    for (const i of cells) {
      const x = i % w, y = (i / w) | 0;
      if (Math.abs(x - sx) <= 1 && Math.abs(y - sy) <= 1) continue;
      if (Math.abs(x - ex) <= 1 && Math.abs(y - ey) <= 1) continue;
      const nearWall = wallNeighbors(x, y) > 0;
      if (placedLights < nLights) {
        const kind = r.pick(lightDecor);
        const def = DECOR[kind];
        if (def.top ? nearWall : !nearWall && !(kind === 'torch')) continue;
        if (kind === 'torch' && !nearWall) continue;
        if (def.block && !blockDecor(i)) continue;
        putThing({ type: 'decor', kind, solid: !!def.block }, i);
        placedLights++;
        continue;
      }
      if (placedDecor < area / 26 && r.chance(0.3)) {
        const kind = r.pick(decorList);
        const def = DECOR[kind];
        if (def.top && !nearWall && rm.outdoor) continue;
        if (def.block && !blockDecor(i)) continue;
        putThing({ type: 'decor', kind, solid: !!def.block }, i);
        placedDecor++;
      }
    }
  });
  // corridor lights (invisible, dim) every ~7 cells of corridor so nothing is pitch black
  {
    const lc = CORRIDOR_LIGHT[info.theme] || [1, 0.8, 0.6];
    const placed = [];
    for (let i = 0; i < w * h; i++) {
      if (g.cells[i] !== FLOOR || g.room[i] !== -1) continue;
      const x = i % w, y = (i / w) | 0;
      if (placed.some(([px, py]) => Math.abs(px - x) + Math.abs(py - y) < 7)) continue;
      placed.push([x, y]);
      lights.push({ x: x + 0.5, y: y + 0.5, h: 0.9, color: lc.map((c) => c * 0.55), radius: 4.5, flicker: 0 });
    }
  }

  // --- keys
  for (const k of keys) {
    const i = g.idx(k.x, k.y);
    occupied[i] = 0;
    putThing({ type: 'item', kind: `key_${k.color}` }, i);
  }

  // --- monsters
  const monsterRoster = Object.entries(MONSTERS).filter(([, m]) => !m.boss && !m.minion && m.from <= n);
  const themeBias = { tech: ['grunt', 'trooper', 'eye', 'mutant', 'hound'], manor: ['wraith', 'cultist', 'skeleton', 'spider', 'imp'], hell: ['imp', 'brute', 'reaper', 'gargoyle', 'hound', 'knight'], crypt: ['skeleton', 'wraith', 'cultist', 'knight', 'reaper'], cave: ['spider', 'hound', 'imp', 'mutant', 'gargoyle'], dungeon: ['grunt', 'imp', 'skeleton', 'hound', 'knight'] }[info.theme] || [];
  const weights = monsterRoster.map(([id, m]) => {
    let wgt = themeBias.includes(id) ? 3 : 1;
    if (n - m.from < 3) wgt *= 1.6; // newly introduced monsters show up a lot
    if (m.hp > 300) wgt *= 0.45;
    return [id, wgt];
  });
  let nMon = Math.round((6 + n * 0.85 + (w * h) / 260) * diff.count);
  if (info.boss) nMon = Math.round((4 + n * 0.15) * diff.count);
  const monCells = r.shuffle(regionCells((i) => distAll[i] > 8 && !rooms[g.room[i]]?.secret));
  let mc = 0;
  for (let k = 0; k < nMon && mc < monCells.length; k++) {
    const i = monCells[mc++];
    const kind = pr.weighted(weights);
    putThing({ type: 'monster', kind, angle: pr.range(0, Math.PI * 2), ambush: pr.chance(0.25) }, i);
  }
  if (info.boss) {
    const ar = rooms[1];
    const bi = g.idx(ar.x + ar.w - 5, ar.y + (ar.h >> 1));
    occupied[bi] = 0;
    putThing({ type: 'monster', kind: info.boss, angle: Math.PI, boss: true }, bi);
  }

  // --- items
  const itemCells = r.shuffle(regionCells(() => true));
  const earlyCells = itemCells.filter((i) => keyRegion(i));
  let ic = 0, ec = 0;
  const placeItem = (kind, early = false) => {
    const list = early && earlyCells.length ? earlyCells : itemCells;
    for (let tries = 0; tries < 40; tries++) {
      const i = early ? list[ec++ % list.length] : list[ic++ % list.length];
      if (free(i)) return putThing({ type: 'item', kind }, i);
    }
    return null;
  };
  const nHealth = Math.round((3 + n * 0.12 + nMon * 0.12) * diff.health);
  for (let k = 0; k < nHealth; k++) placeItem(pr.chance(0.7) ? 'health_small' : 'health_large', k < 2);
  const ammoKinds = [['ammo_bullets', 3]];
  if (n >= WEAPON_LEVEL.shotgun) ammoKinds.push(['ammo_shells', 3]);
  if (n >= WEAPON_LEVEL.rocket) ammoKinds.push(['ammo_rockets', 1.5]);
  if (n >= WEAPON_LEVEL.plasma) ammoKinds.push(['ammo_cells', 2]);
  const nAmmo = Math.round((4 + n * 0.15 + nMon * 0.2) * diff.ammo);
  for (let k = 0; k < nAmmo; k++) placeItem(pr.weighted(ammoKinds), k < 3);
  for (let k = 0; k < (n > 5 ? 2 : 1); k++) placeItem(pr.chance(0.7) ? 'armor_light' : 'armor_heavy');
  for (const [wid, lvl] of Object.entries(WEAPON_LEVEL)) {
    if (n === lvl) placeItem(`w_${wid}`, true);
    else if (n > lvl && r.chance(0.3)) placeItem(`w_${wid}`);
  }
  const nTreasure = 3 + Math.floor(n / 4);
  for (let k = 0; k < nTreasure; k++) placeItem(r.weighted([['treasure_coin', 5], ['treasure_chalice', 3], ['treasure_gem', 1.2]]));
  if (r.chance(0.5)) placeItem('xp_orb');
  if (r.chance(0.25)) placeItem('map');
  // secret rewards
  for (const s of secrets) {
    const i = g.idx(s.x, s.y);
    const reward = r.weighted([['treasure_crown', 1], ['megasphere', n >= 8 ? 1 : 0.2], ['power_strength', 1], ['power_shield', 0.7], ['power_haste', 0.8], ['lifeup', n % 5 === 0 ? 2 : 0.4], ['treasure_gem', 1.5], ['xp_orb', 1]]);
    putThing({ type: 'item', kind: reward, secret: true }, i);
    const rm = rooms[s.room];
    for (let yy = rm.y; yy < rm.y + rm.h; yy++) for (let xx = rm.x; xx < rm.x + rm.w; xx++) {
      const j = g.idx(xx, yy);
      if (free(j) && r.chance(0.5)) putThing({ type: 'item', kind: r.pick(['treasure_coin', 'treasure_chalice', 'health_large', 'ammo_shells', 'ammo_bullets']) }, j);
    }
    lights.push({ x: s.x + 0.5, y: s.y + 0.5, h: 0.8, color: [0.9, 0.75, 0.3], radius: 3.5, flicker: 0 });
  }
  if (info.boss) { // generous supplies in alcoves for boss fights
    rooms.forEach((rm, k) => {
      if (!rm.alcove && k !== 0) return;
      const cells = regionCells((i) => g.room[i] === k);
      const pool = ['health_large', 'ammo_rockets', 'ammo_cells', 'ammo_shells', 'armor_heavy', 'ammo_bullets', 'health_large'];
      cells.slice(0, k === 0 ? 6 : 4).forEach((i, j) => putThing({ type: 'item', kind: pool[(j + k) % pool.length] }, i));
    });
  }

  // decorative lights from decor things
  for (const t of things) {
    if (t.type !== 'decor') continue;
    const def = DECOR[t.kind];
    if (def.light) lights.push({ x: t.x, y: t.y, h: def.top ? 0.95 : def.light[4], color: def.light.slice(0, 3), radius: def.light[3], flicker: def.flicker ? 1 : 0 });
  }
  // the exit switch glows
  lights.push({ x: exitSwitch.x + 0.5 + exitSwitch.dir[0] * 0.7, y: exitSwitch.y + 0.5 + exitSwitch.dir[1] * 0.7, h: 0.6, color: [1, 0.25, 0.2], radius: 3.5, flicker: 0, exit: true });

  // materials for doors
  const doorMat = { normal: slot(theme.door), red: slot('door_red'), blue: slot('door_blue'), gold: slot('door_gold'), secret: slot('secret') };
  for (const d of doors) {
    d.mat = doorMat[d.kind];
    if (d.kind === 'secret') { // secret blocks look like the surrounding wall style
      const nb = DIRS.map(([dx, dy]) => g.idx(d.x - d.push[0], d.y - d.push[1])).find((j) => g.room[j] >= 0);
      d.mat = doorMat.secret;
      d.styleWall = nb !== undefined ? styleOf(nb).wall : corridorStyle.wall;
    }
  }

  const monsters = things.filter((t) => t.type === 'monster').length;
  const treasures = things.filter((t) => t.type === 'item' && t.kind.startsWith('treasure')).length;
  const wallHeight = { dungeon: 1, maze: 1, house: 1.2, cave: 1.35, arena: 2.2 }[info.layout];

  return {
    ...info, width: w, height: h, cells: g.cells, room: g.room, rooms, styles, corridorStyle,
    wallMat, floorMat, ceilMat, materials: mats, liquidSlot, liquid: theme.liquid,
    doors, exit: { x: ex, y: ey, switch: exitSwitch }, start: { x: sx + 0.5, y: sy + 0.5, angle: startAngle(g, sx, sy) },
    things, lights, secrets: secrets.length, totalMonsters: monsters, totalTreasure: treasures,
    themeDef: theme, wallHeight, sky: theme.sky && styles.some((s) => s.outdoor) ? theme.sky : null,
  };
}

function startAngle(g, sx, sy) {
  let best = 0, bestLen = -1;
  DIRS.forEach(([dx, dy], k) => {
    let len = 0;
    while (g.passable(sx + dx * (len + 1), sy + dy * (len + 1)) && len < 30) len++;
    if (len > bestLen) { bestLen = len; best = k; }
  });
  return Math.atan2(DIRS[best][1], DIRS[best][0]);
}
