#!/usr/bin/env bash
# Links this checkout into place and (re)starts the bridge. Safe to run again.
set -euo pipefail

REPO="$(dirname "$(readlink -f "$0")")"
PLUGIN_ID="makso.roon"

link() { # target link
  mkdir -p "$(dirname "$2")"
  if [ -e "$2" ] && [ ! -L "$2" ]; then
    mv "$2" "$2.bak.$(date +%s)"
    echo "backed up existing $2"
  fi
  ln -sfn "$1" "$2"
  echo "linked $2 -> $1"
}

[ -d "$REPO/bridge/node_modules" ] || "$REPO/bridge/fetch-deps.sh"

if [ ! -f "$HOME/.config/roon-bridge/env" ]; then
  mkdir -p "$HOME/.config/roon-bridge"
  cp "$REPO/bridge/env.example" "$HOME/.config/roon-bridge/env"
  echo "created ~/.config/roon-bridge/env: set ROON_HOST there"
fi

link "$REPO/plugin" "$HOME/.config/omarchy/plugins/$PLUGIN_ID"
link "$REPO/bridge" "$HOME/.local/share/roon-bridge"
link "$REPO/systemd/roon-bridge.service" "$HOME/.config/systemd/user/roon-bridge.service"

systemctl --user daemon-reload
systemctl --user enable roon-bridge.service >/dev/null
systemctl --user restart roon-bridge.service
echo "roon-bridge: $(systemctl --user is-active roon-bridge.service)"

omarchy bar put "$PLUGIN_ID" --section center >/dev/null 2>&1 || true
echo "done; run 'omarchy restart shell' if the bar shows an old version"
