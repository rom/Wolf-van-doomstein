# Installation

## Requirements

- Linux (amd64 or arm64) for the hardened server; it also builds on other
  systems without the sandbox.
- Go 1.24 or newer and `make` to build. No cgo, no other runtime dependency.
- Players need a browser with WebGL 2 (any current desktop or mobile
  browser).

## Build and run

```bash
make build
```

```bash
./bin/wolfvandoomstein -port 8080 -data-dir ./data
```

Open <http://localhost:8080/>. The client is embedded in the binary;
during development use `make run` or `-static-dir web/static` to serve the
files from disk without rebuilding.

Other targets: `make test` (Go tests, including the sandbox test), `make
lint` (go vet, gofmt, `node --check` of the client, shellcheck), `make dist`
(a tarball), `make certs` (a self-signed certificate in `./certs`), `make
install` / `make uninstall`.

## Install as a hardened system service

```bash
sudo scripts/install.sh
```

The installer:

1. creates the system user `wolfvandoomstein`;
2. installs the binary to `/usr/local/bin`, the configuration to
   `/etc/wolfvandoomstein/config.json` (kept if it already exists) and the
   state directory `/var/lib/wolfvandoomstein` (0700);
3. installs `deploy/systemd/wolfvandoomstein.service` and the certificate
   reload units, plus a drop-in that allows binding only the configured
   ports and removes all capabilities when every port is ≥ 1024;
4. loads the SELinux module (`deploy/selinux`) or the AppArmor profile
   (`deploy/apparmor`) when that MAC system is active;
5. validates the configuration as the service user and starts the service.

Options: `-b BIN` (use a prebuilt binary), `-c` (use `setcap
cap_net_bind_service` instead of systemd ambient capabilities), `-M` (skip
the MAC policy), `-n` (do not start), `--uninstall`.

Afterwards:

```bash
systemctl status wolfvandoomstein
```

```bash
journalctl -u wolfvandoomstein -f
```

```bash
systemd-analyze security wolfvandoomstein.service
```

To change the port, edit `"port"` in `/etc/wolfvandoomstein/config.json`
and restart (rerun the installer if the new port is below 1024, so the
port drop-in is updated). `deploy/systemd/wolfvandoomstein-port443.conf.example`
shows serving 443 directly.

## HTTPS

### Self-signed (LAN, testing)

```bash
scripts/gen-selfsigned.sh -o /etc/wolfvandoomstein/tls game.example.lan 192.168.1.20
```

The script creates (and reuses) a small local CA plus a server certificate
for the given names and IP addresses (EC P-256 by default, `-k rsa` for
RSA, `-D days`, `-f` to overwrite). Import the CA certificate on the
players' devices to avoid warnings. Then set in the configuration:

```json
{ "tls": true, "port": 8443,
  "tlsCert": "/etc/wolfvandoomstein/tls/fullchain.pem",
  "tlsKey": "/etc/wolfvandoomstein/tls/privkey.pem" }
```

### Let's Encrypt

```bash
sudo scripts/letsencrypt.sh -d game.example.com -m admin@example.com
```

The script runs certbot in webroot mode (serve the challenge from the
game's own redirect port with `"httpRedirectPort": 80, "acmeWebroot":
"/var/lib/wolfvandoomstein-acme"`, the default of `-w`) or standalone mode (`-S`), with `-s` for
the staging CA. Its deploy hook copies the certificate into
`/etc/wolfvandoomstein/tls` with the right owner and permissions and
reloads the server (SIGHUP — no dropped connections). Renewals run through
certbot's timer; the `wolfvandoomstein-certs-reload.path` unit also reloads
when the files change.

### Behind a reverse proxy

`deploy/nginx/wolfvandoomstein.conf` is an example. Set
`"trustedProxies": ["127.0.0.1/32", "::1/128"]` so the rate limiter sees
real client addresses.

## In the arcade launcher

See [`deploy/arcadelauncher/README.md`](../deploy/arcadelauncher/README.md):
append `deploy/arcadelauncher/catalog-entry.json` to the launcher's game
catalog, copy the cover `deploy/arcadelauncher/wolf-van-doomstein.jpg` to its
`web/img/covers/`, and run the launcher's `make games`. The launcher builds
this repository with `make build`, starts the binary on a loopback port with
its own sandbox, health-checks `/healthz`, shows the scores in its hall of
fame and frames the game on its own origin.
