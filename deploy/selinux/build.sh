#!/usr/bin/env bash
# Builds and installs the Wolf van Doomstein SELinux policy module, labels
# the game port(s) and the installed files. Requires selinux-policy-devel
# (Fedora/RHEL) or selinux-policy-dev (Debian).
#
# Usage: sudo deploy/selinux/build.sh [PORT]...
#   PORT  TCP port(s) or ranges the server listens on (default: 8080).
#         Ports 80 and 443 are already http_port_t, which the module allows.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v make >/dev/null || [ ! -f /usr/share/selinux/devel/Makefile ]; then
  echo "error: SELinux policy development files not found (install selinux-policy-devel)" >&2
  exit 1
fi
[ "$(id -u)" -eq 0 ] || { echo "error: run as root" >&2; exit 1; }
ports=("$@")
[ ${#ports[@]} -eq 0 ] && ports=(8080)

make -f /usr/share/selinux/devel/Makefile wolfvandoomstein.pp
semodule -i wolfvandoomstein.pp

for p in "${ports[@]}"; do
  [[ "$p" =~ ^[0-9]+(-[0-9]+)?$ ]] || { echo "error: invalid port $p" >&2; exit 1; }
  case "$p" in 80|443) continue ;; esac
  semanage port -a -t wolfvandoomstein_port_t -p tcp "$p" 2>/dev/null ||
    semanage port -m -t wolfvandoomstein_port_t -p tcp "$p"
done

for path in /usr/local/bin/wolfvandoomstein /etc/wolfvandoomstein /var/lib/wolfvandoomstein \
            /var/lib/private/wolfvandoomstein /var/lib/wolfvandoomstein-acme; do
  if [ -e "$path" ]; then restorecon -RF "$path"; fi
done
echo "SELinux module installed. Check with:"
echo "  semodule -l | grep wolfvandoomstein"
echo "  ps -eZ | grep wolfvandoomstein_t"
