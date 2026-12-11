#!/usr/bin/env bash
# Sets up the roon-bridge user service for the Roon bar widget.
# Safe to run again; run it after every `omarchy plugin update`. It fetches
# the dependencies again when their pinned versions changed (or always with
# --refresh-deps). Touches only:
#   ~/.config/roon-bridge/env            (created from env.example if missing)
#   ~/.config/systemd/user/roon-bridge.service  (under the user manager's
#                                               XDG_CONFIG_HOME, if it has one)
# It does not change the bar or any other configuration.
set -euo pipefail

BRIDGE_DIR="$(dirname "$(readlink -f "$0")")"
# The service gets this root too, so the bridge writes settings.json next to the
# env file even when the user manager has another (or no) XDG_CONFIG_HOME.
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_DIR="$CONFIG_ROOT/roon-bridge"

for cmd in node git curl openssl tar systemctl; do
  command -v "$cmd" >/dev/null || { echo "missing dependency: $cmd" >&2; exit 1; }
done
node_major=$(node -p 'process.versions.node.split(".")[0]')
(( node_major >= 20 )) || { echo "Node.js 20 or newer is required (found $(node -v))" >&2; exit 1; }

# Fetch the dependencies when they are missing or fetch-deps.sh pins a
# different set than the one installed (after `omarchy plugin update`).
pinned=$(sha256sum "$BRIDGE_DIR/fetch-deps.sh" | cut -d' ' -f1)
if [[ ${1:-} == --refresh-deps || "$(cat "$BRIDGE_DIR/node_modules/.pinned" 2>/dev/null)" != "$pinned" ]]; then
  "$BRIDGE_DIR/fetch-deps.sh"
fi

# The user manager's configuration root: its XDG_CONFIG_HOME, else ~/.config.
# show-environment quotes a value with spaces or other special characters for
# the shell ("..." with \ escapes, or $'...' when it holds control characters),
# so the quoting is undone here.
manager_config_home() {
  local v
  v=$(systemctl --user show-environment 2>/dev/null | sed -n 's/^XDG_CONFIG_HOME=//p' | head -n 1) || true
  if [[ $v == \"*\" ]]; then
    # shellcheck disable=SC2001  # a backreference is needed to unescape
    v=$(sed 's/\\\(.\)/\1/g' <<<"${v:1:${#v}-2}")
  elif [[ $v == \$\'*\' ]]; then
    v=$(printf '%b' "${v:2:${#v}-3}")
  fi
  [[ $v == /* ]] || v=$HOME/.config
  printf '%s\n' "$v"
}

# The unit goes where the user manager looks for it, which follows the
# manager's root, not the installer's.
manager_root=$(manager_config_home)
UNIT="$manager_root/systemd/user/roon-bridge.service"
OLD_UNIT="$CONFIG_ROOT/systemd/user/roon-bridge.service"

if [[ ! -f $CONFIG_DIR/env ]]; then
  mkdir -p "$CONFIG_DIR"
  cp "$BRIDGE_DIR/env.example" "$CONFIG_DIR/env"
  echo "created $CONFIG_DIR/env"
fi

# Older units took XDG_CONFIG_HOME from the user manager, so the address saved
# from the widget may sit under that root. Bring it along once, never over a
# settings.json already here.
if [[ $manager_root != "$CONFIG_ROOT" && -f $manager_root/roon-bridge/settings.json && ! -e $CONFIG_DIR/settings.json ]]; then
  install -m 600 "$manager_root/roon-bridge/settings.json" "$CONFIG_DIR/settings.json"
  echo "copied the saved Roon Core address from $manager_root/roon-bridge"
fi

# Quotes one value for a systemd unit line: backslashes and quotes are
# escaped and % doubled, so systemd takes it literally. A $ needs nothing:
# Environment= never expands variables, and ExecStart= is written with the ":"
# prefix, which turns expansion off for the executable and its arguments alike.
unit_quote() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//%/%%}
  printf '"%s"' "$s"
}

mkdir -p "$(dirname "$UNIT")"
rm -f "$UNIT"
# An older installer wrote the unit under its own root, where the manager may
# never have seen it; drop that copy so only the current one is left.
if [[ $OLD_UNIT != "$UNIT" && -f $OLD_UNIT ]]; then
  rm -f "$OLD_UNIT"
  echo "removed the old unit $OLD_UNIT"
fi
cat > "$UNIT" <<UNIT
[Unit]
Description=Roon bridge for the Omarchy shell
After=network-online.target

[Service]
Type=simple
EnvironmentFile=${CONFIG_DIR//%/%%}/env
Environment=$(unit_quote "XDG_CONFIG_HOME=$CONFIG_ROOT")
ExecStart=:$(unit_quote "$(command -v node)") $(unit_quote "$BRIDGE_DIR/bridge.js")
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
echo "wrote $UNIT"

systemctl --user daemon-reload
systemctl --user enable roon-bridge.service >/dev/null

systemctl --user restart roon-bridge.service
echo "roon-bridge: $(systemctl --user is-active roon-bridge.service)"
echo "The bridge searches your network for the Roon Core; open the widget's"
echo "card to see it or to set a fixed address. Then, in Roon:"
echo "Settings > Extensions > Omarchy > Enable"
