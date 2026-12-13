#!/usr/bin/env bash
# Sets up the roon-bridge user service for the Roon bar widget.
# Safe to run again; run it after every `omarchy plugin update`. It fetches
# the dependencies again when their pinned versions changed (or always with
# --refresh-deps). Touches only:
#   ~/.config/roon-bridge/env            (created from env.example if missing)
#   ~/.config/roon-bridge/migrated       (where an older settings.json was set aside)
#   ~/.config/systemd/user/roon-bridge.service  (the user configuration
#                                               directory in the user manager's
#                                               unit search path)
# It does not change the bar or any other configuration.
set -euo pipefail

BRIDGE_DIR="$(dirname "$(readlink -f "$0")")"
# A directory in one spelling: symlinks resolved, no trailing or doubled
# slashes, so the same root written two ways compares equal.
canon() { realpath -m -- "$1"; }
# The service gets this root too, so the bridge writes settings.json next to the
# env file even when the user manager has another (or no) XDG_CONFIG_HOME.
CONFIG_ROOT=$(canon "${XDG_CONFIG_HOME:-$HOME/.config}")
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
  canon "$v"
}

# The directories the running user manager loads units from, one per line.
# systemctl prints them space-separated and quotes one that needs it the way
# show-environment does, so they are split by a shell-like reader.
manager_unit_path() {
  systemctl --user show -p UnitPath --value 2>/dev/null | node -e '
    const s = require("fs").readFileSync(0, "utf8").trim()
    const out = []
    let cur = null, i = 0
    while (i < s.length) {
      const c = s[i++]
      if (/\s/.test(c)) { if (cur !== null) out.push(cur); cur = null; continue }
      cur = cur || ""
      if (c === "\\") cur += s[i++] || ""
      else if (c === "\x27") { const j = s.indexOf("\x27", i); cur += s.slice(i, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1 }
      else if (c === "\"") { while (i < s.length && s[i] !== "\"") cur += s[i] === "\\" ? s[++i] : s[i], i++; i++ }
      else cur += c
    }
    if (cur !== null) out.push(cur)
    for (const p of out) if (p.startsWith("/")) console.log(p)
  ' | while IFS= read -r p; do canon "$p"; done || true
}

# The unit goes where the user manager looks for it: its user configuration
# directory, as its unit search path lists it. That follows the manager's own
# XDG_CONFIG_HOME, which is not always the one show-environment reports, so the
# likely roots are only candidates and must appear in the search path. Both
# sides are compared fully resolved, so a systemd/user that links to a
# directory of another name still matches. With no match, the first user
# directory ending in systemd/user outside the system trees is taken. Nothing
# is written when there is none.
manager_root=$(manager_config_home)
UNIT_PATHS=$(manager_unit_path)
unit_dir() {
  local p c
  for c in "$manager_root" "$CONFIG_ROOT" "$(canon "$HOME/.config")"; do
    p=$(canon "$c/systemd/user")
    if grep -qxF -- "$p" <<<"$UNIT_PATHS"; then printf '%s\n' "$p"; return; fi
  done
  while IFS= read -r p; do
    case $p in
      /etc/*|/usr/*|/lib/*|/run/*) ;;
      */systemd/user) printf '%s\n' "$p"; return ;;
    esac
  done <<<"$UNIT_PATHS"
}
unit_dir=$(unit_dir)
if [[ -z $unit_dir ]]; then
  echo "found no user unit directory in the user manager's search path;" >&2
  echo "check: systemctl --user show -p UnitPath" >&2
  exit 1
fi
UNIT="$unit_dir/roon-bridge.service"
DESCRIPTION="Roon bridge for the Omarchy shell"
# Copies an older installer wrote under another root: they carry its
# description, as uninstall.sh checks. Another file of that name is the
# user's and stays. The same file reached another way (a symlinked root, say)
# is not one of them.
OLD_UNITS=()
for c in "$CONFIG_ROOT" "$manager_root" "$(canon "$HOME/.config")"; do
  old="$c/systemd/user/roon-bridge.service"
  [[ -f $old && $old != "$UNIT" && ! $old -ef $UNIT ]] || continue
  grep -qxF "Description=$DESCRIPTION" "$old" || continue
  [[ " ${OLD_UNITS[*]} " != *" $old "* ]] && OLD_UNITS+=("$old")
done

if [[ ! -f $CONFIG_DIR/env ]]; then
  mkdir -p "$CONFIG_DIR"
  cp "$BRIDGE_DIR/env.example" "$CONFIG_DIR/env"
  echo "created $CONFIG_DIR/env"
fi

# Older units took XDG_CONFIG_HOME from the user manager, so the address saved
# from the widget may sit under that root. Bring it along once, never over a
# settings.json already here. The old copy is then renamed to settings.json.migrated, so it is not brought
# along again (after `uninstall.sh --purge`, for one); the bridge no longer
# reads it either way. Its path is recorded in $CONFIG_DIR/migrated, one per
# line, so `uninstall.sh --purge` can remove it too.
# A copy an earlier installer already renamed there is recorded as well.
old_settings="$manager_root/roon-bridge/settings.json"
if [[ $manager_root != "$CONFIG_ROOT" && ! $manager_root/roon-bridge -ef $CONFIG_DIR ]]; then
  if [[ -f $old_settings ]]; then
    if [[ ! -e $CONFIG_DIR/settings.json ]]; then
      install -m 600 "$old_settings" "$CONFIG_DIR/settings.json"
      echo "copied the saved Roon Core address from $manager_root/roon-bridge"
    fi
    mv -f "$old_settings" "$old_settings.migrated"
  fi
  if [[ -f $old_settings.migrated || -L $old_settings.migrated ]]; then
    touch "$CONFIG_DIR/migrated"
    grep -qxF -- "$old_settings.migrated" "$CONFIG_DIR/migrated" ||
      printf '%s\n' "$old_settings.migrated" >> "$CONFIG_DIR/migrated"
  fi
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
cat > "$UNIT" <<UNIT
[Unit]
Description=$DESCRIPTION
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

# An older copy elsewhere is set aside, with its enable link when that link
# points to it, so the user manager finds the new unit. Both come back if the
# new unit is not found or cannot be enabled, and go only once it is enabled.
OLD_LINK_TARGETS=()   # per old unit: its enable link's target, or empty
wants_link() { printf '%s\n' "$(dirname "$1")/default.target.wants/roon-bridge.service"; }
restore_old_units() {
  local i old link
  for i in "${!OLD_UNITS[@]}"; do
    old=${OLD_UNITS[i]} link=$(wants_link "${OLD_UNITS[i]}")
    if [[ -e $old.install-backup ]]; then mv -f -- "$old.install-backup" "$old"; fi
    if [[ -n ${OLD_LINK_TARGETS[i]} && ! -e $link && ! -L $link ]]; then ln -s -- "${OLD_LINK_TARGETS[i]}" "$link"; fi
  done
  systemctl --user daemon-reload || true
  echo "kept the old unit ${OLD_UNITS[*]}" >&2
}
restore_on_failure() {
  local status=$?
  (( status == 0 )) || restore_old_units
  exit "$status"
}
(( ${#OLD_UNITS[@]} == 0 )) || trap restore_on_failure EXIT
for old in "${OLD_UNITS[@]}"; do
  link=$(wants_link "$old")
  if [[ -L $link && $link -ef $old ]]; then
    OLD_LINK_TARGETS+=("$(readlink -- "$link")")
    rm -f -- "$link"
  else
    OLD_LINK_TARGETS+=("")
  fi
  mv -f -- "$old" "$old.install-backup"
done
systemctl --user daemon-reload
if ! fragment=$(systemctl --user cat roon-bridge.service 2>/dev/null | head -n 1) || [[ -z $fragment ]]; then
  echo "the user manager does not find roon-bridge.service in $unit_dir" >&2
  exit 1
fi
# Another unit of this name that the manager prefers would keep running the
# old command: stop here rather than restart it and report success.
loaded=${fragment#\# }
if [[ $loaded != "$UNIT" && ! $loaded -ef $UNIT ]]; then
  echo "the user manager loads $loaded instead of $UNIT;" >&2
  echo "remove or rename that file, then run this installer again" >&2
  exit 1
fi
systemctl --user enable roon-bridge.service >/dev/null
trap - EXIT
for old in "${OLD_UNITS[@]}"; do
  rm -f -- "$old.install-backup"
  echo "removed the old unit $old"
done

systemctl --user restart roon-bridge.service
echo "roon-bridge: $(systemctl --user is-active roon-bridge.service)"
echo "The bridge searches your network for the Roon Core; open the widget's"
echo "card to see it or to set a fixed address. Then, in Roon:"
echo "Settings > Extensions > Omarchy > Enable"
