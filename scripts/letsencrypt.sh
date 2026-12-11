#!/usr/bin/env bash
# Obtains and renews a Let's Encrypt certificate for Wolf van Doomstein with
# certbot, installs it into /etc/wolfvandoomstein/tls and makes the running
# server reload it (SIGHUP; no connections are dropped).
#
# Usage:
#   sudo scripts/letsencrypt.sh -d game.example.com [-d www.game.example.com]
#                               [-m admin@example.com] [-w DIR | -S] [-s] [-r]
# Options:
#   -d DOMAIN  host name (repeatable; the first one names the certificate)
#   -m EMAIL   account e-mail for expiry notices (recommended)
#   -w DIR     webroot mode (default, DIR = /var/lib/wolfvandoomstein-acme):
#              the running server answers the http-01 challenge itself.
#              Configure it with
#                "tls": true, "httpRedirectPort": 80, "acmeWebroot": "DIR"
#              (see deploy/systemd/wolfvandoomstein-port443.conf.example).
#              For the very first certificate, when the server cannot start
#              with TLS yet, use -S.
#   -S         standalone mode: certbot listens on port 80 itself (port 80
#              must be free, i.e. the server's redirect port is not running)
#   -t DIR     target directory          (default /etc/wolfvandoomstein/tls)
#   -s         use the Let's Encrypt staging environment (testing)
#   -r         only (re)install the renewal deploy hook
#
# Renewals run from certbot's own timer/cron job; the deploy hook copies the
# new files atomically and reloads the server.
set -euo pipefail

usage() { sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; }

domains=() email="" webroot=/var/lib/wolfvandoomstein-acme standalone=0 staging=0 hook_only=0
target=/etc/wolfvandoomstein/tls
while getopts "d:m:w:St:srh" o; do
  case "$o" in
    d) domains+=("$OPTARG") ;;
    m) email=$OPTARG ;;
    w) webroot=$OPTARG ;;
    S) standalone=1 ;;
    t) target=$OPTARG ;;
    s) staging=1 ;;
    r) hook_only=1 ;;
    h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "error: run as root" >&2; exit 1; }
[ ${#domains[@]} -gt 0 ] || { echo "error: at least one -d DOMAIN is required" >&2; exit 1; }
command -v certbot >/dev/null || { echo "error: certbot not found (e.g. apt install certbot)" >&2; exit 1; }
name_re='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
for d in "${domains[@]}"; do
  [[ "$d" =~ $name_re ]] || { echo "error: invalid domain: $d" >&2; exit 1; }
done
case "$target$webroot" in *[!A-Za-z0-9/._-]*) echo "error: paths may only contain A-Z a-z 0-9 / . _ -" >&2; exit 1 ;; esac

install -d -m 0750 "$target"
if getent group wolfvandoomstein >/dev/null 2>&1; then chgrp wolfvandoomstein "$target"; fi

# deploy hook: certbot runs it after every successful issue/renewal
hook=/etc/letsencrypt/renewal-hooks/deploy/wolfvandoomstein.sh
install -d /etc/letsencrypt/renewal-hooks/deploy
cat > "$hook" <<HOOK
#!/bin/sh
# Installed by Wolf van Doomstein's scripts/letsencrypt.sh: copies the
# renewed certificate into $target and reloads the server.
set -e
[ -n "\${RENEWED_LINEAGE:-}" ] || exit 0
# only the lineage of this certificate (certbot may manage others)
[ "\$(basename "\$RENEWED_LINEAGE")" = "${domains[0]}" ] || exit 0
umask 077
grp=root
getent group wolfvandoomstein >/dev/null 2>&1 && grp=wolfvandoomstein
install -m 0644 "\$RENEWED_LINEAGE/fullchain.pem" "$target/.fullchain.pem.new"
install -m 0640 -g "\$grp" "\$RENEWED_LINEAGE/privkey.pem" "$target/.privkey.pem.new"
mv -f "$target/.privkey.pem.new" "$target/privkey.pem"
mv -f "$target/.fullchain.pem.new" "$target/fullchain.pem"
if command -v restorecon >/dev/null 2>&1; then restorecon -R "$target" || true; fi
systemctl reload wolfvandoomstein.service 2>/dev/null || pkill -HUP -x wolfvandoomstein || true
HOOK
chmod 0755 "$hook"
echo "deploy hook installed: $hook"
[ "$hook_only" -eq 1 ] && exit 0

args=(certonly --non-interactive --agree-tos --keep-until-expiring --expand
      --cert-name "${domains[0]}" --key-type ecdsa)
for d in "${domains[@]}"; do args+=(-d "$d"); done
if [ -n "$email" ]; then args+=(-m "$email"); else args+=(--register-unsafely-without-email); fi
[ "$staging" -eq 1 ] && args+=(--staging)
if [ "$standalone" -eq 1 ]; then
  args+=(--standalone --preferred-challenges http)
else
  install -d -m 0755 "$webroot/.well-known/acme-challenge"
  if command -v restorecon >/dev/null 2>&1; then restorecon -R "$webroot" || true; fi
  args+=(--webroot -w "$webroot")
fi
echo "requesting a certificate for: ${domains[*]}"
certbot "${args[@]}"
RENEWED_LINEAGE=/etc/letsencrypt/live/${domains[0]} "$hook"

cat <<MSG

Certificate installed in $target. Configure /etc/wolfvandoomstein/config.json:
  "port": 443, "tls": true,
  "tlsCert": "$target/fullchain.pem", "tlsKey": "$target/privkey.pem",
  "httpRedirectPort": 80, "acmeWebroot": "$webroot"
and allow ports 80/443 in the systemd unit (see
deploy/systemd/wolfvandoomstein-port443.conf.example), then
  systemctl restart wolfvandoomstein
Renewals are automatic (certbot timer); check with: certbot renew --dry-run
MSG
