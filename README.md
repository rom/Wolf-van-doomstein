# Wolf van Doomstein

A fast, gory, first-person shooter for the browser, in the spirit of the
classic dungeon shooters — with forty levels of dungeons, mazes, haunted
manors, tech bases and hell, fourteen kinds of monsters, eight weapons,
three bosses and a final megaboss. A single hardened Go binary serves it.

- **40 levels** in five layouts (dungeon, maze, house, cave, boss arena)
  and six visual themes, with locked doors and keys, secrets, treasure,
  lava, slime and explosive barrels.
- **Bosses** on levels 10, 20 and 30 and the **megaboss Doomstein** on 40.
- **Character growth**: XP, Strength and Stamina increase with every level
  you win; ranks from Recruit to Doomslayer of Legend.
- **Six difficulties**: Super Easy, Easy, Normal, Hard, Super Hard, Insane.
- **Top 10** lists overall and per difficulty, stored by the server.
- **Graphics**: WebGL 2 renderer with normal-mapped materials, baked
  directional light maps with ambient occlusion, shadowed dynamic lights,
  HDR bloom, ACES tone mapping, MSAA, animated sprites, particles and a
  procedural sky — all art generated procedurally at load time.
- **Music for every level** and synthesized sound effects with positional
  audio, generated live with the Web Audio API.
- **Settings**: rebind every key, mouse/gamepad/touch sensitivity, eight
  colour themes and a custom accent colour, HUD size, crosshair, graphics
  quality presets up to 4K, audio volumes.
- **Everywhere**: keyboard and mouse, gamepads, touch controls on phones and
  tablets, responsive layout up to 4K TVs.
- **Hardened**: Landlock, seccomp-bpf, capability drop, no_new_privs,
  privilege drop, a locked-down systemd unit, SELinux and AppArmor policies,
  strict CSP, rate limits.
- **English and Swedish**: follows the browser, or pick a flag in the top
  right corner of the menus.
- **Arcade ready**: drops into
  [rom/arcadelauncher](https://github.com/rom/arcadelauncher) and returns to
  it cleanly.

## Quick start

Requirements: Go 1.24+ and make.

```bash
make build
```

```bash
./bin/wolfvandoomstein -port 8080
```

Open <http://localhost:8080/>.

Configuration works through flags, a JSON file (`-config`) or `WVD_*`
environment variables, for example `-port 9000`, `WVD_PORT=9000` or
`"port": 9000`. Run `./bin/wolfvandoomstein -h` for all options.

## Documentation

- [docs/USAGE.md](docs/USAGE.md) – playing, controls, difficulties, weapons,
  in-game settings, every server option.
- [docs/INSTALL.md](docs/INSTALL.md) – building, installing as a hardened
  systemd service, self-signed and Let's Encrypt certificates, reverse
  proxy, arcade launcher.
- [docs/DESIGN.md](docs/DESIGN.md) – architecture: server, level generator,
  simulation, renderer, procedural art and audio, UI, arcade integration.
- [docs/SECURITY.md](docs/SECURITY.md) – threat model and hardening layers.

## Layout

| Path | Contents |
|---|---|
| `cmd/wolfvandoomstein` | the server binary |
| `internal/` | `config`, `server`, `scores`, `sandbox` |
| `web/static` | the game client (embedded into the binary) |
| `web/static/js/art` | procedural textures, monsters, weapons and objects |
| `configs/` | example configuration |
| `deploy/` | systemd units, SELinux module, AppArmor profile, nginx example, arcade launcher entry |
| `scripts/` | installer, self-signed and Let's Encrypt certificate scripts |
| `tools/` | headless tests for the level generator and simulation |
| `docs/` | documentation |

## Tests

```bash
make test
```

```bash
node --test tools/i18n.test.mjs && node tools/simtest.mjs && node tools/bosstest.mjs
```

The second command (also `make test-js`) checks that every text has a Swedish translation
and that all 40 levels are solvable at every difficulty, and runs the game simulation and boss fights headlessly.

## Licence

GPL-3.0, see [LICENSE](LICENSE).
