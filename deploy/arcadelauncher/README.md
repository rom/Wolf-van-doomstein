# Running Wolf van Doomstein in the Arcade launcher

[`arcadelauncher`](https://github.com/rom/arcadelauncher) starts, supervises
and sandboxes browser games and serves each one on its own origin. Wolf van
Doomstein is built to run as one of its managed games.

## Add the game

1. Append the object in [`catalog-entry.json`](catalog-entry.json) to the
   `games` array of the launcher's `configs/arcade.json` (or
   `/etc/arcade/config.json` on an installed launcher).
2. Put a cover image named `wolf-van-doomstein.jpg` into the launcher's
   `web/img/covers/` (same size as the other covers), or change `cover`.
3. Build and install the game binary with the launcher's tooling:

   ```sh
   make games            # in the launcher: clones this repository, runs
                         # "make build" and installs bin/wolfvandoomstein
   ```

   or by hand: `make build` here, then copy `bin/wolfvandoomstein` to
   `<gamesDir>/wolf-van-doomstein/wolfvandoomstein`.
4. Check and restart the launcher:

   ```sh
   arcade -config configs/arcade.json -check-config
   systemctl restart arcade      # installed launcher
   ```

## How the launcher runs the game

The launcher starts the server as

    wolfvandoomstein -listen {address} -port {port} -data-dir {data} \
        -trusted-proxies 127.0.0.1/32,::1/128

on a loopback port, waits for `GET /healthz` to answer `ok`, and proxies the
game's public origin to it (adding `X-Forwarded-For`, which the game trusts
only from loopback because of `-trusted-proxies`).

* **High scores**: the launcher's hall of fame polls
  `GET /api/scores?difficulty=all` (`scores[].name/score/date/difficulty`),
  and its bridge script notices `POST /api/scores` from the game page.
* **Framing**: the launcher rewrites the game's CSP `frame-ancestors` to its
  own origin; the game sends no `X-Frame-Options`, so it can be framed.
* **Sandbox**: the launcher confines the game process (Landlock, seccomp,
  rlimits) before it starts. The game then applies its own sandbox on top;
  mechanisms the outer sandbox forbids (for example `capset`) are logged as
  warnings and skipped, never fatal. Pass `-sandbox-strict` only outside the
  launcher.
* **Gamepad**: `nativeGamepad: true` because the client reads the Gamepad API
  itself; the `keys` map is used by the launcher's virtual buttons
  (touch/keyboard remapping).
* Other options (difficulty preset, start level, music, ...) can be added
  to `args`, e.g.
  `"args": [..., "-default-difficulty", "hard", "-unlock-all-levels"]`.
