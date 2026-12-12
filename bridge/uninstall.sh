#!/usr/bin/env bash
# Stops and removes the roon-bridge user service. With --purge it also
# deletes its configuration, pairing state and album art cache.
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/roon-bridge"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/roon-bridge"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/roon-bridge"

# The user manager's configuration root, as in install.sh: the unit lives there.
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

# Only a unit install.sh wrote is removed: it carries the installer's
# description. Another file of the same name is the user's and stays.
remove_unit() {
  [[ $1 == */roon-bridge.service && -f $1 ]] || return 0
  if grep -qx 'Description=Roon bridge for the Omarchy shell' "$1"; then
    rm -f "$1" "$(dirname "$1")/default.target.wants/roon-bridge.service"
  else
    echo "kept $1: not written by install.sh" >&2
  fi
}

# The unit file the user manager loaded, wherever install.sh put it.
fragment=$(systemctl --user show -p FragmentPath --value roon-bridge.service 2>/dev/null) || true
systemctl --user disable --now roon-bridge.service 2>/dev/null || true
# Also the copies an older installer may have left under another root.
remove_unit "$fragment"
for unit in "$(manager_config_home)/systemd/user/roon-bridge.service" \
            "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/roon-bridge.service" \
            "$HOME/.config/systemd/user/roon-bridge.service"; do
  remove_unit "$unit"
done
systemctl --user daemon-reload
echo "removed the roon-bridge service"

if [[ ${1:-} == --purge ]]; then
  # The settings.json copies install.sh set aside under another root, as it
  # recorded them. Only such a file is removed, then its directory if empty.
  if [[ -f $CONFIG_DIR/migrated ]]; then
    while IFS= read -r copy; do
      [[ $copy == /*/roon-bridge/settings.json.migrated && -f $copy && ! -L $copy ]] || continue
      rm -f -- "$copy"
      rmdir -- "$(dirname "$copy")" 2>/dev/null || true
      echo "removed $copy"
    done < "$CONFIG_DIR/migrated"
  fi
  rm -rf "$CONFIG_DIR" "$STATE_DIR" "$CACHE_DIR"
  echo "removed $CONFIG_DIR, $STATE_DIR and $CACHE_DIR"
else
  echo "kept $CONFIG_DIR, $STATE_DIR and $CACHE_DIR (use --purge to remove them)"
fi
