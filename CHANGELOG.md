# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [2.7.4] - 2026-12-13

### Fixed
- Choosing automatic discovery while a fixed address is being saved takes
  effect even when the save gets no answer (#33).

## [2.7.3] - 2026-12-12

### Fixed
- Running `bridge/install.sh` again no longer removes the service unit it has
  just written, or sets the saved Core address aside, when the configuration
  root is written two ways (for example with a trailing slash) (#31).
- `bridge/install.sh` stops with an error, instead of restarting the old
  service and reporting success, when the user manager loads another
  `roon-bridge.service` than the one it wrote (#31).
- `bridge/uninstall.sh` removes only service units the installer wrote; another
  unit of the same name is kept (#31).

## [2.7.2] - 2026-12-12

### Fixed
- The bridge service starts when the path to Node.js contains a `$` (#22).
- Media keys follow the zone shown in the widget again after the bridge reconnects,
  even when the first request fails: the widget retries until the bridge confirms it (#25).
- A fixed Roon Core address written as a fully qualified name with a trailing dot
  (`core.example.com.`) is accepted, also from an older `env` file (#26).
- The bridge saves the widget's Core address in the configuration directory chosen
  at install time, next to its `env` file. Run `bridge/install.sh` again to apply;
  an address saved before is carried over (#27).
- `bridge/install.sh` puts the service unit in the user directory of the systemd user
  manager's unit search path, also when the installer runs with another
  `XDG_CONFIG_HOME`, and removes an older copy only once the manager finds the new
  one (#27).
- A carried-over Core address is set aside (`settings.json.migrated`) so it does not
  come back after `uninstall.sh --purge` and a new install (#27).
- `ROON_PORT` in the `env` file must be a whole number; any other value is ignored and
  the bridge searches the network (#26).
- When saving a fixed address fails, the address field stays open with what was
  typed, so it can be saved again (#28).
- Choosing automatic discovery while a fixed address is still being saved is no
  longer lost: the last choice wins (#28).

## [2.7.1] - 2026-12-06

### Fixed
- Transferring playback selects the destination zone only after Roon
  confirms the transfer; a failed transfer keeps the current zone (#16).
- The MPRIS player retries when the session bus hangs up during
  authentication, instead of staying unavailable until a restart (#17).
- The generated `roon-bridge` unit quotes its paths, so the bridge starts
  from a directory whose path contains spaces (#18).
- The volume slider sends fractional steps (such as 0.5 dB) as they are,
  instead of rounding them to whole numbers (#19).
- A failed MPRIS name registration closes its D-Bus connection before the
  retry, so failed attempts no longer leave connections open (#20).

### Upgrade notes
- Run `bridge/install.sh` after updating, so the unit is rewritten and the
  bridge restarts with the fixes.

## [2.7.0] - 2026-12-05

### Added
- The bridge publishes an MPRIS player (`org.mpris.MediaPlayer2.roon`) for
  the zone the widget shows, so the media keys, the shell's media controls
  and `playerctl` control Roon. `BRIDGE_MPRIS=0` turns it off.
- `bridge/dbus.js`, a small D-Bus client with no dependencies, and unit
  tests for it and for the MPRIS mapping.
- Bridge command `follow`, which the widget sends when its zone changes.

### Changed
- `tests/check.sh` checks every bridge file and limits each test to 10 s.

### Upgrade notes
- Run `bridge/install.sh` (or `systemctl --user restart roon-bridge`) after
  updating, so the running bridge picks up the MPRIS player.

## [2.6.0] - 2026-12-05

### Added
- Shell IPC functions `nextZone` and `previousZone`; the README binds them
  to Super+Alt+Z and Super+Shift+Alt+Z.
- After switching the zone with right click or the keyboard, the bar shows
  the new zone's name for a moment.

## [2.5.0] - 2026-12-05

### Added
- Keyboard navigation in library search: Down/Up move through the results,
  Enter opens one, Alt+Left or Backspace goes back and highlights the result
  opened before. Ctrl+F in the card opens the search view.
- Shell IPC function `search`, which opens the card in the search view.
- Unit tests for `Model.js` and `tests/check.sh`, which GitHub Actions runs
  on every pull request.

## [2.4.0] - 2026-12-05

### Added
- Shell IPC functions `volumeUp`, `volumeDown` and `toggleMute` for the zone
  the widget shows; the README binds them to Ctrl + the volume keys.

## [2.3.0] - 2026-12-05

### Added
- Shell IPC target `io.github.makso-tm.roon` with `playPause`, `next`,
  `previous` and `toggle`, for keyboard shortcuts; the README shows a
  Hyprland binding.
- Issue forms for bug reports and feature requests; blank issues point to
  the Roon community and Omarchy instead.

## [2.2.0] - 2026-12-05

### Added
- Library search in the card (search button): searches the Roon library,
  drills into artists, albums and tracks, and runs Roon's actions (Play Now,
  Add Next, Queue, Start Radio) on the card's zone. Album art in the results.
- Bridge endpoint `POST /browse` using Roon's browse service.
- Dependency `node-roon-api-browse`, pinned like the others.
- New `preview.png`: the player with the connection settings, and library
  search (fictional zones, tracks and artwork).

### Changed
- `install.sh` fetches the dependencies again whenever `fetch-deps.sh` pins a
  different set, so a plain re-run after `omarchy plugin update` is enough.

### Upgrade notes
- The extension now also uses Roon's browse service, so Roon asks to enable
  it again: **Settings → Extensions → Omarchy → Enable**.
- Run `bridge/install.sh` after updating, to fetch the new dependency.

## [2.1.0] - 2026-12-05

### Added
- The bridge finds the Roon Core automatically by searching the network
  (Roon's own discovery); no configuration is needed when the Core is on the
  same network segment.
- "Roon Core" settings in the widget's card (gear button, and shown on its
  own while nothing is connected): connection status, "Find automatically"
  or "Fixed address" with host or IPv4 address and optional port.
- Bridge endpoint `POST /config`; the choice is saved in
  `~/.config/roon-bridge/settings.json` and applied without a restart.
- `preview.png` for the Omarchy marketplace, made with fictional zones,
  tracks and album art.

### Changed
- `ROON_HOST` is no longer required. In `~/.config/roon-bridge/env` it is now
  only a default for when no address has been saved from the widget.
- When discovery finds more than one Core, the bridge stays with the first.
- The card is now a `KeyboardPanel` instead of a `PopupCard`, so its address
  field takes typing; Escape closes it.

## [2.0.0] - 2026-12-05

### Changed
- **Breaking:** the plugin ID is now `io.github.makso-tm.roon` (was `makso.roon`).
  Remove the old widget from the bar and add the new one.
- Repository layout follows the Omarchy marketplace: `manifest.json` and the
  QML files sit in the repository root, so `omarchy plugin add <url>` installs it.
- The bridge is set up with `bridge/install.sh`, which writes the systemd unit
  for wherever the plugin is installed and no longer changes the bar.
- `fetch-deps.sh` checks out each pinned commit detached and verifies it.

### Added
- MIT `LICENSE`, `bridge/uninstall.sh` (with `--purge`), and README sections on
  requirements, dependencies, update, removal and what the plugin touches.

### Removed
- Top-level `install.sh` and `systemd/roon-bridge.service`.

## [1.0.0] - 2026-12-05

### Added
- `makso.roon` bar widget: now playing label, card with zones, album art,
  seek, transport (shuffle, repeat, Roon Radio), per-output volume and mute,
  queue preview, transfer and grouping. Slovak and English strings.
- `roon-bridge` service: Roon extension with a local HTTP API, album art cache.
- `install.sh` and `bridge/fetch-deps.sh` for symlink-based installs with
  pinned dependencies.
