# Playing and configuring

## Starting a game

Open the server's address in a browser (Chrome, Edge, Firefox or Safari
with WebGL 2). Choose **New game**, pick a difficulty and begin. **Continue**
resumes the run saved at the start of your last level; **Level select**
starts at any level you have reached (all levels if the server runs with
`-unlock-all-levels`), arriving with the gear and growth a veteran would
have.

Find the **exit switch** on each level (it glows red, or green once usable)
and press **Use** on it. Coloured doors need the key of the same colour.
Levels 10, 20 and 30 end with a boss, level 40 with the megaboss Doomstein;
their exit opens only when the boss is dead.

### Difficulties

| Difficulty | Monsters (HP / damage / count) | Supplies | Lives | Score |
|---|---|---|---|---|
| Super Easy | 50 % / 35 % / 55 % | ×2 | 5 | ×0.5 |
| Easy | 75 % / 60 % / 75 % | ×1.5 | 4 | ×0.75 |
| Normal | 100 % | ×1 | 3 | ×1 |
| Hard | 125 % / 130 % / 125 % | ×0.85 | 3 | ×1.5 |
| Super Hard | 150 % / 170 % / 150 % | ×0.75 | 2 | ×2 |
| Insane | 200 % / 220 % / 180 %, faster and quicker to react | ×0.6 | 1 | ×3 |

### Growing stronger

Every level you win increases your **XP**, **Strength** and **Stamina**:

- XP: 150 × level number, plus kill and secret bonuses. XP from kills,
  treasure and orbs raises your rank, from *Recruit* up to
  *Doomslayer of Legend*.
- Strength: +1 per level, +1 for finding all secrets, +2 for beating a boss.
  Each point adds 3 % weapon damage and 6 % knife damage.
- Stamina: +1 per level, +1 for killing everything, +2 for beating a boss.
  Each point adds 2 maximum health, 4 maximum sprint stamina and faster
  recovery.

Dying costs a life and restarts the level with the stats you entered it
with (you keep most of the score). When the last life is lost, or after
level 40, enter your name for the **Top 10** (overall and per difficulty).

### Weapons

| Slot | Weapon | Ammo | Notes |
|---|---|---|---|
| 1 | Trench Knife | – | Silent; strength counts double |
| 2 | Service Pistol | bullets | Accurate |
| 3 | Coach Gun | shells | 7 pellets, found on level 2 |
| 4 | Rotary Chaingun | bullets | Spread grows while firing, level 5 |
| 5 | Rocket Launcher | rockets | Splash damage (also to you), level 8 |
| 6 | Plasma Rifle | cells | Fast bolts, level 14 |
| 7 | Tesla Coilgun | cells | Continuous beam, short range, level 21 |
| 8 | Doom Cannon | 40 cells | Hold to charge; devastating, level 29 |

Power-ups: **Berserk** (double damage, quadruple knife, full health),
**Invulnerability**, **Haste** (endless sprint, faster fire), **Megasphere**
(+200 health and armour), **extra life**, **map**. Explosive barrels hurt
everything nearby. Lava and toxic slime hurt you; water slows you.

## Controls

| Action | Keyboard / mouse | Gamepad | Touch |
|---|---|---|---|
| Move / strafe | W A S D, ↑ ↓ | Left stick, D-pad | Left side: floating stick |
| Turn | Mouse, ← → | Right stick | Drag on the right side (also while holding FIRE) |
| Fire | Left mouse, L-Ctrl | RT | FIRE |
| Use / open | Space, E | A or X | USE, or tap the right side |
| Run | Shift | LT or L3 | RUN (toggle) or push the stick fully |
| Weapons | 1–8, wheel, Q / Z | LB / RB | ◀ ▶ |
| Automap | M, Tab | Y or Back | MAP |
| Pause | Esc, P | Start | ❚❚ |

Click the game to capture the mouse. Every keyboard action can be
rebound (two slots each, keys, mouse buttons or the wheel) under
**Settings → Controls**. All menus work with the keyboard, a gamepad or a
TV remote's arrow keys.

## Settings (in the game)

- **Game**: default difficulty, player name, head bob, screen shake, FPS
  counter, reduced UI motion.
- **Controls**: mouse, keyboard-turn, gamepad and touch sensitivity, gamepad
  inversion, touch controls (auto/on/off) and their opacity, key bindings.
- **Video**: quality preset (Automatic, Low, Medium, High, Ultra), resolution
  scale, dynamic resolution, field of view, brightness, bloom, dynamic
  shadows, MSAA, film grain, vignette, chromatic aberration.
- **Audio**: master, music and effects volumes; music and effects on/off.
- **Theme & HUD**: eight colour themes (Classic Inferno, Hellfire, Arctic
  Steel, Toxic Lab, Royal Crypt, Blood Moon, Retro VGA, High Contrast), a
  custom accent colour, HUD size and opacity, crosshair style and colour,
  minimap.

The language (English or Swedish) follows the browser until you pick a flag
in the top right corner of a menu.

Settings, the saved run and an offline copy of your scores are kept in the
browser's local storage.

| Preset | Textures | Sprites | Render scale | MSAA | Bloom | Shadows | Max resolution |
|---|---|---|---|---|---|---|---|
| Low (phones) | 128 | ½ | 60 % | – | – | – | 1080p |
| Medium (tablets) | 256 | ½ | 80 % | – | ✓ | – | 1080p |
| High (desktop) | 256 | full | 100 % | 4× | ✓ | ✓ | ~1440p |
| Ultra (4K TV) | 512 | full | 100 % | 4× | ✓ | ✓ | native 4K |

## Server configuration

Every option can be given as a command-line flag, a key in a JSON
configuration file (`-config FILE` or `WVD_CONFIG`) or an environment
variable `WVD_<FLAG_IN_UPPER_SNAKE_CASE>`. Precedence: defaults < file <
environment < flags. `wolfvandoomstein -h` prints the full manual;
`-print-config` prints the effective configuration (which can be saved as a
config file); `-check-config` validates it. A complete example is
[`configs/wolfvandoomstein.json`](../configs/wolfvandoomstein.json).

### Changing the port

```bash
wolfvandoomstein -port 9000
```

```bash
WVD_PORT=9000 wolfvandoomstein
```

or `"port": 9000` in the JSON file.

### All options

| Flag | JSON key | Default | Meaning |
|---|---|---|---|
| `-listen` | `listen` | `0.0.0.0` | IP address to listen on (`::` for all IPv6) |
| `-port` | `port` | `8080` | Port of the game (HTTPS when TLS is on) |
| `-data-dir` | `dataDir` | `./data` | Directory for `scores.json` (created 0700) |
| `-static-dir` | `staticDir` | – | Serve the client from a directory instead of the embedded copy |
| `-tls` | `tls` | `false` | Serve HTTPS |
| `-tls-cert`, `-tls-key` | `tlsCert`, `tlsKey` | – | PEM certificate chain and key; reloaded on SIGHUP and when the files change |
| `-tls-min-version` | `tlsMinVersion` | `1.2` | `1.2` or `1.3` |
| `-http-redirect-port` | `httpRedirectPort` | `0` | Extra HTTP port redirecting to HTTPS (and serving ACME challenges) |
| `-acme-webroot` | `acmeWebroot` | – | Directory served at `/.well-known/acme-challenge/` on the redirect port |
| `-hsts` | `hsts` | `true` | Strict-Transport-Security when TLS is on |
| `-trusted-proxies` | `trustedProxies` | – | CIDRs whose `X-Forwarded-For`/`X-Real-IP` are believed |
| `-frame-ancestors` | `frameAncestors` | `'self'` | Who may frame the game (CSP) |
| `-log-level` | `logLevel` | `info` | `debug`, `info`, `warn`, `error` |
| `-log-format` | `logFormat` | `text` | `text` or `json` |
| `-access-log` | `accessLog` | `false` | Log every request |
| `-max-scores-per-table` | `maxScoresPerTable` | `10` | Size of each Top list |
| `-max-name-length` | `maxNameLength` | `16` | Longest player name |
| `-score-rate-limit` | `scoreRateLimit` | `6` | Score submissions per minute per IP (0 = unlimited) |
| `-allow-score-submit` | `allowScoreSubmit` | `true` | Accept new scores |
| `-title` | `title` | `Wolf van Doomstein` | Title shown by the client |
| `-default-difficulty` | `defaultDifficulty` | `normal` | Preselected difficulty |
| `-start-level` | `startLevel` | `1` | Level a new game starts at (1–40) |
| `-unlock-all-levels` | `unlockAllLevels` | `false` | Level select offers all 40 levels |
| `-music`, `-sfx` | `music`, `sfx` | `true` | Defaults for new players |
| `-default-theme` | `defaultTheme` | `classic` | UI colour theme for new players |
| `-read-timeout`, `-read-header-timeout`, `-write-timeout`, `-idle-timeout`, `-shutdown-timeout` | … | 30s, 10s, 1m, 2m, 10s | HTTP timeouts |
| `-max-body-bytes`, `-max-header-bytes` | … | 4096, 16384 | Request size limits |
| `-sandbox` | `sandbox` | `true` | Master switch for the four layers below |
| `-landlock`, `-seccomp`, `-no-new-privs`, `-drop-capabilities` | … | `true` | Individual sandbox layers |
| `-sandbox-strict` | `sandboxStrict` | `false` | Exit if a sandbox layer is unavailable |
| `-user`, `-group` | `user`, `group` | – | Switch to this user/group after binding (when started as root) |
| `-allow-root` | `allowRoot` | `false` | Allow running as root without `-user` |

Signals: **SIGHUP** reloads the TLS certificate, **SIGTERM/SIGINT** shut down
gracefully.
