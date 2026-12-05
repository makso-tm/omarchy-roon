#!/usr/bin/env bash
# Stops and removes the roon-bridge user service. With --purge it also
# deletes its configuration, pairing state and album art cache.
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/roon-bridge"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/roon-bridge"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/roon-bridge"
UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/roon-bridge.service"

systemctl --user disable --now roon-bridge.service 2>/dev/null || true
rm -f "$UNIT"
systemctl --user daemon-reload
echo "removed the roon-bridge service"

if [[ ${1:-} == --purge ]]; then
  rm -rf "$CONFIG_DIR" "$STATE_DIR" "$CACHE_DIR"
  echo "removed $CONFIG_DIR, $STATE_DIR and $CACHE_DIR"
else
  echo "kept $CONFIG_DIR, $STATE_DIR and $CACHE_DIR (use --purge to remove them)"
fi
