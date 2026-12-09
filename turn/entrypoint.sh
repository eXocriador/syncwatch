#!/bin/sh
# Builds the runtime config so the secret is in neither argv (ps on the host shows it) nor the image.
set -eu
: "${TURN_SECRET:?}" "${TURN_REALM:?}" "${TURN_PUBLIC_IP:?}"
# A newline in any value would inject config lines: whole-value character classes, not grep per line.
fail() { echo "$1" >&2; exit 1; }
case "$TURN_SECRET" in *[!A-Za-z0-9+/=]*) fail 'TURN_SECRET: base64 only' ;; esac
[ "${#TURN_SECRET}" -ge 32 ] || fail 'TURN_SECRET: 32+ chars'
case "$TURN_REALM" in *[!a-z0-9.-]*) fail 'TURN_REALM: a host name' ;; esac
case "$TURN_PUBLIC_IP" in *[!0-9.]* | *.*.*.*.* ) fail 'TURN_PUBLIC_IP: IPv4' ;; *.*.*.*) ;; *) fail 'TURN_PUBLIC_IP: IPv4' ;; esac
conf=/tmp/turnserver.conf
umask 077
{
  cat /etc/coturn/turnserver.conf
  echo "static-auth-secret=$TURN_SECRET"
  echo "realm=$TURN_REALM"
  echo "listening-ip=$TURN_PUBLIC_IP"
  echo "relay-ip=$TURN_PUBLIC_IP"
  # Relay to relay (both peers on TURN) goes to this address; only UDP relays exist.
  echo "allowed-peer-ip=$TURN_PUBLIC_IP"
} > "$conf"
unset TURN_SECRET
exec turnserver -c "$conf" "$@"
