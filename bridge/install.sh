#!/usr/bin/env bash
# Sets up the roon-bridge user service for the Roon bar widget.
# Safe to run again (also after `omarchy plugin update`). Pass --refresh-deps
# to fetch the pinned dependencies again. Touches only:
#   ~/.config/roon-bridge/env            (created from env.example if missing)
#   ~/.config/systemd/user/roon-bridge.service
# It does not change the bar or any other configuration.
set -euo pipefail

BRIDGE_DIR="$(dirname "$(readlink -f "$0")")"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/roon-bridge"
UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/roon-bridge.service"

for cmd in node git curl openssl tar systemctl; do
  command -v "$cmd" >/dev/null || { echo "missing dependency: $cmd" >&2; exit 1; }
done
node_major=$(node -p 'process.versions.node.split(".")[0]')
(( node_major >= 20 )) || { echo "Node.js 20 or newer is required (found $(node -v))" >&2; exit 1; }

if [[ ${1:-} == --refresh-deps || ! -d $BRIDGE_DIR/node_modules ]]; then
  "$BRIDGE_DIR/fetch-deps.sh"
fi

if [[ ! -f $CONFIG_DIR/env ]]; then
  mkdir -p "$CONFIG_DIR"
  cp "$BRIDGE_DIR/env.example" "$CONFIG_DIR/env"
  echo "created $CONFIG_DIR/env"
fi

mkdir -p "$(dirname "$UNIT")"
rm -f "$UNIT"
cat > "$UNIT" <<UNIT
[Unit]
Description=Roon bridge for the Omarchy shell
After=network-online.target

[Service]
Type=simple
EnvironmentFile=$CONFIG_DIR/env
ExecStart=$(command -v node) $BRIDGE_DIR/bridge.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
echo "wrote $UNIT"

systemctl --user daemon-reload
systemctl --user enable roon-bridge.service >/dev/null

if grep -q '^ROON_HOST=192\.168\.x\.x' "$CONFIG_DIR/env"; then
  echo "Set ROON_HOST in $CONFIG_DIR/env, then run: systemctl --user restart roon-bridge"
  exit 0
fi

systemctl --user restart roon-bridge.service
echo "roon-bridge: $(systemctl --user is-active roon-bridge.service)"
echo "First time? In Roon: Settings > Extensions > Omarchy > Enable"
