#!/usr/bin/env bash
# Creates a private CA and a TLS server certificate for Wolf van Doomstein.
#
# Usage: scripts/gen-selfsigned.sh [-o DIR] [-k ec|rsa] [-D DAYS] [-f] [NAME|IP]...
#   NAME|IP   host names and IP addresses for the certificate's subject
#             alternative names (default: localhost, the host's FQDN,
#             127.0.0.1 and ::1). A leading "*." makes a wildcard name.
#   -o DIR    output directory                       (default: ./certs)
#   -k TYPE   key type: ec (P-256) or rsa (3072 bit)  (default: ec)
#   -D DAYS   validity of the server certificate     (default: 397, the
#             longest browsers accept; the CA lives 10 years)
#   -f        create a new CA even if DIR already holds one
#
# An existing CA in DIR (ca.pem + ca.key) is reused, so browsers that trust
# it keep trusting renewed certificates. Output:
#   DIR/ca.pem         import into the browser/OS trust store to avoid warnings
#   DIR/ca.key         CA private key (0600; keep it safe)
#   DIR/fullchain.pem  server certificate + CA certificate
#   DIR/privkey.pem    server private key (0600, or 0640 group
#                      wolfvandoomstein when run as root and the group exists)
set -euo pipefail

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }

dir=./certs days=397 keytype=ec force=0
while getopts "o:k:D:fh" o; do
  case "$o" in
    o) dir=$OPTARG ;;
    k) keytype=$OPTARG ;;
    D) days=$OPTARG ;;
    f) force=1 ;;
    h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
shift $((OPTIND - 1))

command -v openssl >/dev/null || { echo "error: openssl is required" >&2; exit 1; }
case "$keytype" in ec|rsa) ;; *) echo "error: -k must be ec or rsa" >&2; exit 1 ;; esac
[[ "$days" =~ ^[0-9]+$ ]] && [ "$days" -ge 1 ] || { echo "error: -D must be a positive number" >&2; exit 1; }

valid_name='^(\*\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
valid_ip4='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
valid_ip6='^[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*$'
names=() ips=()
if [ $# -eq 0 ]; then
  names=(localhost)
  fqdn=$(hostname -f 2>/dev/null || hostname 2>/dev/null || true)
  if [ -n "$fqdn" ] && [ "$fqdn" != localhost ] && [[ "$fqdn" =~ $valid_name ]]; then names+=("$fqdn"); fi
  ips=(127.0.0.1 ::1)
fi
for a in "$@"; do
  if [[ "$a" =~ $valid_ip4 ]] || [[ "$a" =~ $valid_ip6 ]]; then ips+=("$a")
  elif [[ "$a" =~ $valid_name ]]; then names+=("$a")
  else echo "error: not a host name or IP address: $a" >&2; exit 1
  fi
done
cn=${names[0]:-${ips[0]}}

umask 077
mkdir -p "$dir"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

genkey() {
  if [ "$keytype" = rsa ]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$1" 2>/dev/null
  else
    openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1"
  fi
}

# 1. local CA (reused when present)
if [ "$force" -eq 0 ] && [ -s "$dir/ca.pem" ] && [ -s "$dir/ca.key" ]; then
  echo "reusing CA $dir/ca.pem"
else
  genkey "$tmp/ca.key"
  openssl req -x509 -new -key "$tmp/ca.key" -sha256 -days 3650 \
    -subj "/CN=Wolf van Doomstein local CA $(date +%Y%m%d%H%M%S)" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out "$tmp/ca.pem"
  install -m 0600 "$tmp/ca.key" "$dir/ca.key"
  install -m 0644 "$tmp/ca.pem" "$dir/ca.pem"
fi

# 2. server certificate
san=""
for n in "${names[@]}"; do san+="DNS:$n,"; done
for i in "${ips[@]}"; do san+="IP:$i,"; done
san=${san%,}
genkey "$tmp/privkey.pem"
openssl req -new -key "$tmp/privkey.pem" -subj "/CN=$cn" -out "$tmp/server.csr"
ku=digitalSignature
if [ "$keytype" = rsa ]; then ku+=",keyEncipherment"; fi
cat > "$tmp/ext.cnf" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,$ku
extendedKeyUsage=serverAuth
subjectAltName=$san
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EXT
openssl x509 -req -in "$tmp/server.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days "$days" -sha256 \
  -extfile "$tmp/ext.cnf" -out "$tmp/cert.pem" 2>/dev/null
cat "$tmp/cert.pem" "$dir/ca.pem" > "$tmp/fullchain.pem"

# Atomic replacement, so a running server never reads half a file.
keymode=0600
if [ "$(id -u)" -eq 0 ] && getent group wolfvandoomstein >/dev/null 2>&1; then
  keymode=0640
fi
install -m 0644 "$tmp/fullchain.pem" "$dir/.fullchain.pem.new"
install -m "$keymode" "$tmp/privkey.pem" "$dir/.privkey.pem.new"
if [ "$keymode" = 0640 ]; then chgrp wolfvandoomstein "$dir/.privkey.pem.new"; fi
mv -f "$dir/.privkey.pem.new" "$dir/privkey.pem"
mv -f "$dir/.fullchain.pem.new" "$dir/fullchain.pem"

cat <<MSG
Created in $dir:
  fullchain.pem  certificate chain
  privkey.pem    private key
  ca.pem         trust this CA in your browser/OS to avoid warnings
SANs: $san

Run:
  wolfvandoomstein -tls -tls-cert $dir/fullchain.pem -tls-key $dir/privkey.pem -port 8443
or in the configuration file:
  "tls": true, "tlsCert": "$dir/fullchain.pem", "tlsKey": "$dir/privkey.pem"
A running server picks up the new files on SIGHUP or within seconds by itself.
MSG
