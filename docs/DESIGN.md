# Design and architecture

Wolf van Doomstein is a first-person shooter that runs in the browser. A
single static Go binary serves the game client, stores the high scores and
confines itself with several Linux sandboxing layers. Everything the player
sees and hears — textures, monsters, weapons, music and sound effects — is
generated procedurally at load time, so the repository contains no image or
audio assets at all.

```
 ┌──────────────────────────── browser ────────────────────────────┐
 │  main.js  ── app controller: boot, menus, loading, game loop     │
 │   ├─ levels.js    40 deterministic levels (5 layout generators)  │
 │   ├─ game.js      simulation: player, weapons, AI, bosses, doors │
 │   ├─ renderer.js  WebGL2: lightmaps, normal maps, sprites, HDR   │
 │   │    └─ shaders.js                                             │
 │   ├─ assets.js    runs the art generators, caches, packs atlas   │
 │   │    └─ art/textures.js · art/monsters.js · art/objects.js     │
 │   ├─ audio.js     Web Audio synth: SFX, 40+ procedural songs     │
 │   ├─ input.js     keyboard/mouse, gamepad, touch                 │
 │   ├─ ui.js        HUD, minimap/automap, menus                    │
 │   └─ settings.js  persisted settings, themes, quality presets   │
 └───────────────▲───────────────────────────────▲─────────────────┘
                 │ GET /, /js/*, /css/*          │ GET/POST /api/scores, GET /api/config
 ┌───────────────┴───────────────────────────────┴─────────────────┐
 │  wolfvandoomstein (Go, CGO_ENABLED=0)                            │
 │   cmd/wolfvandoomstein   wiring, signals, startup order          │
 │   internal/config        defaults < JSON file < WVD_* env < flags│
 │   internal/server        routing, security headers, TLS reload,  │
 │                          rate limit, static files (go:embed)     │
 │   internal/scores        top-N tables per difficulty, atomic save│
 │   internal/sandbox       setuid drop, no_new_privs, caps,        │
 │                          Landlock, seccomp-bpf                   │
 └──────────────────────────────────────────────────────────────────┘
```

## 1. Goals

- **A real FPS in a browser tab**: smooth movement, mouse look, many
  monsters, many weapons, dynamic lights and big explosions, at 60 fps on
  desktops and playable on phones.
- **High visual quality without asset files**: procedural, painterly art;
  a modern lighting pipeline (baked directional light maps, normal mapping,
  shadowed dynamic lights, HDR bloom, tone mapping).
- **One binary, no dependencies at runtime**: the client is embedded in the
  server, the only state is one JSON file.
- **Hardened by default** (see [SECURITY.md](SECURITY.md)).
- **Good citizen in the arcade launcher** (section 9).

## 2. The server

| Package | Responsibility |
|---------|----------------|
| `cmd/wolfvandoomstein` | Loads the configuration, opens the listeners, applies the sandbox, starts the HTTP servers, handles `SIGHUP` (certificate reload) and `SIGTERM`/`SIGINT` (graceful shutdown). |
| `internal/config` | Every option exists as a flag, a JSON key and a `WVD_*` environment variable. Strict validation; unknown JSON keys are errors. `-print-config` and `-check-config` help operators. |
| `internal/server` | Routes, security headers (CSP, Referrer-Policy, Permissions-Policy, CORP, HSTS), panic recovery, request logging, real client IP from trusted proxies only, TLS 1.2+/1.3 with hot reload, HTTP→HTTPS redirect with an ACME webroot. |
| `internal/scores` | High score tables per difficulty, top N (default 10), plausibility checks, name sanitizing, atomic writes (`temp + fsync + rename`, mode 0600). |
| `internal/sandbox` | Privilege drop, `PR_SET_NO_NEW_PRIVS`, capability drop, Landlock (filesystem and TCP ports), seccomp-bpf deny list. Every layer degrades gracefully with a warning (for example inside the arcade launcher's own sandbox) unless `-sandbox-strict` is set. |
| `web` | `go:embed` of `web/static`. `-static-dir` serves a directory instead (development). |

Startup order matters: configuration → data directory → listeners (so a
privileged port can be bound) → drop user/group → sandbox → serve. After
the sandbox is in place the process cannot execute programs, open files
outside its data, static and certificate directories, or bind other ports.

### API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/healthz` | Liveness (`ok`). |
| GET | `/api/config` | Client defaults: title, version, default difficulty, start level, music/sfx defaults, theme, unlock-all-levels, maximum name length. |
| GET | `/api/scores?difficulty=all\|<id>` | `{"difficulty", "scores":[{name, score, level, difficulty, kills, secrets, timeSec, xp, won, date}]}`. `all` merges all difficulties. |
| POST | `/api/scores` | Submits a finished run. Same-origin check, JSON only, size limit, per-IP rate limit, plausibility checks. Answers `{accepted, rank, difficulty, scores}`. |

## 3. Levels

`levels.js` builds each level from a seeded PRNG keyed on the level number,
so level 17 is always the same maze for everyone; the population (monster
count, items) is seeded with the difficulty as well.

| Levels | Theme | Notes |
|--------|-------|-------|
| 1–9 | Dungeon, crypt, caves | Stone, moss, torches, water |
| 10 | Boss arena | **The Iron Warden** (golem: fireball volleys, ground slam) |
| 11–19 | Haunted manor, crypts | Wallpaper, portraits, stained glass, courtyards under a night sky |
| 20 | Boss arena | **The Brood Queen** (acid fans, summons spiders) |
| 21–29 | Tech base | Steel, pipes, hazard stripes, toxic slime |
| 30 | Boss arena | **The Archlich** (homing orbs, teleports, summons) |
| 31–39 | Hell | Lava, flesh, bone, red burning sky |
| 40 | Megaboss arena | **Doomstein** (rockets, cannon, fire storms, burning skulls, 3 rage phases) |

Five layout generators are mixed through the bands:

- **dungeon** – random non-overlapping rooms joined by a minimum spanning
  tree of corridors plus a few loops;
- **maze** – recursive backtracker on a 2- or 3-cell lattice (1- or 2-wide
  corridors), loops knocked through, chambers carved in;
- **house** – recursive division of a building into rooms separated by
  one-cell walls with doorways; large rooms may become open courtyards;
- **cave** – cellular automaton, largest connected region kept;
- **arena** – antechamber, corridor and a huge pillared hall with supply
  alcoves and a lava/slime pool (wall height 2.2).

Post-processing then places, in order: the exit switch on a wall next to the
cell farthest from the start; doors at room/corridor choke points; **locked
doors and keys** (a door on the start→exit path is accepted only if blocking
it really disconnects the exit, and its key is placed in the region still
reachable); **secret closets** behind pushable walls with rewards;
liquid pools; light-emitting and decorative props (a solid prop is only
placed if it does not reduce reachability); dim invisible corridor lights;
monsters (weighted by theme, newly introduced types appear more often);
health, ammo, armour, treasure, weapons (each weapon is guaranteed on the
level where it is introduced). A test (`simtest`, see the README) verifies
that all 40 levels at all difficulties are solvable.

## 4. Gameplay simulation (`game.js`)

- **Grid world** of 1×1 cells; walls, sliding doors (mid-cell slabs, keyed
  or not, auto-closing), secret walls that sink into the floor.
- **Player**: acceleration/friction movement, sprint with a stamina pool,
  circle-vs-grid collision with wall sliding, head and weapon bob, armour
  absorption, power-ups (berserk, invulnerability, haste), lives.
- **Weapons**: knife, pistol, shotgun (7 pellets), chaingun (spread grows
  with recoil), rocket launcher (splash, self-damage), plasma rifle, tesla
  coilgun (beam), Doom Cannon (charged, huge splash). Hitscan uses a DDA
  ray cast that knows door slabs; projectiles are sub-stepped.
- **Monsters**: 14 types plus minions and 4 bosses. Idle monsters notice the
  player by line of sight within a field of view, or by gunfire noise
  propagated through the **flow field** (a BFS from the player cell,
  refreshed every 0.3 s, through doors monsters can open). Chasing follows
  the flow field, then direct steering and strafing when in view.
  Attacks: hitscan, bursts, beams, projectiles (homing for cultists,
  reapers, the lich), melee; knights block frontal damage; reapers teleport.
- **Bosses** have timers for special moves and three phases (100/66/33 %)
  that make them faster and fiercer.
- **Progression**: winning a level raises XP (150·level plus kill and secret
  bonuses), Strength (+1, +1 more for all secrets, +2 for a boss) and
  Stamina (+1, +1 more for 100 % kills, +2 for a boss). Strength adds 3 %
  damage (6 % melee) per point; Stamina adds 2 max health, 4 max stamina and
  faster recovery per point. Ranks are earned from XP.
- **Scoring**: kills and treasure (× difficulty multiplier), secrets, and
  level-end bonuses for the level, 100 % kills, all secrets and time under par.

## 5. Renderer (`renderer.js`, `shaders.js`)

WebGL 2 only. Per level:

1. **Material arrays**: the level's materials (typically 15–20) are
   generated as albedo (sRGB), tangent-space normal, specular/roughness and
   emissive maps and uploaded into four `TEXTURE_2D_ARRAY`s with mipmaps and
   anisotropic filtering. Texture size follows the quality preset
   (128/256/512).
2. **Static mesh**: one interleaved buffer with floors, ceilings (skipped
   under open sky) and every wall face that borders open space, each with a
   tangent frame and a material layer. Liquids are flagged for animated,
   emissive, reflective shading.
3. **Baked light map**: four texels per cell. Every static light (torches,
   braziers, lamps, chandeliers, crystals, tech lights, glowing liquids,
   moon or hell-sky light outdoors) is accumulated with grid ray-cast
   occlusion. Alongside the HDR colour (RGBA16F) a second texture stores the
   **dominant light direction** and **ambient occlusion**, so the normal
   maps react to baked light, not only to dynamic light.
4. **Occupancy texture** (one texel per cell) used by the fragment shaders
   to march **shadow rays for dynamic lights** (muzzle flashes,
   projectiles, explosions, flickering torches, boss glow).
5. **Sprite atlas**: monsters, items, decorations, projectiles and effects
   are shelf-packed into 2048² pages (premultiplied alpha, mipmapped) with
   a half-resolution emissive atlas.

Each frame: optional procedural sky (night sky with moon, stars and clouds,
or a burning hell sky) → world (normal mapping, baked + up to 12 dynamic
lights with shadows, specular, wall/floor ambient occlusion, exponential
fog) → doors and the exit switch → instanced camera-facing sprites in three
passes (alpha-tested with alpha-to-coverage, translucent back-to-front,
additive) with blob shadows and particles → first-person weapon (lit by the
light map at the player plus muzzle flash) → MSAA resolve → bloom (soft
threshold, 6-level down/up chain) → composite (ACES tone mapping, colour
grade per theme, saturation, damage/pickup flashes, vignette, chromatic
aberration, film grain, gamma).

Resolution follows `devicePixelRatio` × render scale, capped by the quality
preset (1080p, 1440p-class, or native 4K for *Ultra*); **dynamic
resolution** lowers the scale when frames take longer than ~24 ms.

## 6. Procedural art (`art/*.js`)

- `textures.js`: ~50 tileable materials from periodic noise, Worley cells,
  domain warping and height fields; normals come from the same height field
  (Sobel), so relief lines up with the painting.
- `monsters.js`: parametric rigs (biped, quadruped, floater, arachnid,
  serpentine…) painted with layered gradients, rim light and emissive eyes
  and runes; idle, walk, attack, pain and six-frame death animations.
- `objects.js`: first-person weapon view models with fire animations and
  muzzle flashes, pickups, keys, treasure, decorations (animated fire,
  computer screens), projectiles, explosion/blood/spark/teleport effects and
  HUD icons.

## 7. Audio (`audio.js`)

Web Audio only: sounds are synthesized once (oscillators, filtered noise,
pitch and filter envelopes, wave shaping), cached as buffers with a few
random variants, then played with stereo panning, distance attenuation and
a distance/behind low-pass relative to the listener. A voice limiter, a
compressor/limiter/soft clipper chain and a generated convolution reverb
keep the mix clean. Music is sequenced live with a look-ahead scheduler:
every level has its own deterministic song (key, mode, tempo, meter,
progression, riffs, form), styled by its band; boss levels and level 40
have heavier arrangements; combat **intensity** fades drums and lead layers
in and out.

## 8. User interface

DOM overlays over the canvas (`ui.js`, `style.css`): a title screen over an
**attract mode** (a demo camera wanders through a real level), difficulty
cards, level select, Top 10 tables (per difficulty and overall, with a local
fallback when the server is unreachable), settings (game, controls with key
rebinding for every action, video, audio, themes and HUD), pause menu,
level tally with animated gains, game over / victory with name entry.

The HUD shows health/armour/stamina bars, rank, XP, strength, stamina,
lives, the current weapon and ammo, weapon slots, an ammo table, keys,
power-up timers, a boss bar, messages, a rotating minimap and a full-screen
automap (only explored cells, or everything after finding a map). A 2D
overlay canvas draws the crosshair, damage direction indicators, cannon
charge ring and floating score numbers projected from 3D.

**Responsive design**: one CSS unit derived from the smaller screen side
(`--u`, clamped from 6 to 30 px) sizes everything, so the same layout works
on a phone and a 4K TV; compact HUD rules for small screens and portrait;
safe-area insets for notched phones; touch controls (floating stick, drag
to turn, fire/use/run/weapon/map/pause buttons); spatial focus navigation
for keyboards, TV remotes and gamepads in every menu.

Eight colour themes (plus a custom accent colour), HUD scale and opacity,
crosshair style and colour, and reduced motion are configurable.

## 9. Arcade launcher integration

The game fits [rom/arcadelauncher](https://github.com/rom/arcadelauncher)'s
contract:

- it takes `-listen`, `-port` and `-data-dir`, answers `GET /healthz` and
  serves its client from `/`;
- its score list (`GET /api/scores?difficulty=all` → `scores[]` with
  `name`, `score`, `date`, `difficulty`) feeds the launcher's hall of fame,
  and `POST /api/scores` is the `submitPath` the bridge watches to detect
  the end of a round;
- it reads the gamepad itself (`nativeGamepad: true`);
- **Esc** pauses on a tap, so the launcher's hold-Esc-to-exit gesture works;
  when framed, the title and pause menus also offer **Exit to arcade**,
  which posts the bridge's own `{source:'arcade-bridge', type:'exit'}`
  message to the launcher;
- the client starts quickly (the bridge's `ready` fires at DOMContentLoaded),
  stops its pointer lock when paused, and pauses itself and its audio when
  hidden.

The catalog entry is in `deploy/arcadelauncher/catalog-entry.json`.
