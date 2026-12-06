# Roon for Omarchy

An Omarchy shell bar widget that controls [Roon](https://roon.app) zones: what
plays where, play/pause, previous/next, seek, shuffle, repeat, Roon Radio,
per-output volume and mute, a queue preview, library search, zone transfer
and grouping. The media keys control Roon too (MPRIS).

Plugin ID: `io.github.makso-tm.roon`

![The Roon widget in the bar; the card with connection settings and the player, and the card searching the library](preview.png)

```
Roon Core (LAN) ⇄ roon-bridge (Node.js, systemd user service) ⇄ 127.0.0.1:47811 ⇄ bar widget (QML)
```

The Omarchy shell cannot speak Roon's protocol itself, so a small companion
service, `roon-bridge` (in `bridge/`), registers with your Roon Core as an
extension and offers the widget a local HTTP API.

## Requirements

- Omarchy with the Quickshell-based shell
- A Roon Core reachable on your network
- Node.js 20 or newer, `git`, `curl`, `openssl`, `tar`, and a systemd user session

### External dependencies

`bridge/fetch-deps.sh` downloads these into `bridge/node_modules/` (not part
of the repository) at pinned versions:

| Package | Source | Pinned to | License |
|---------|--------|-----------|---------|
| node-roon-api | github.com/RoonLabs/node-roon-api | commit `055dae6c` | Apache-2.0 |
| node-roon-api-status | github.com/RoonLabs/node-roon-api-status | commit `504c918d` | Apache-2.0 |
| node-roon-api-transport | github.com/RoonLabs/node-roon-api-transport | commit `2ee60008` | Apache-2.0 |
| node-roon-api-image | github.com/RoonLabs/node-roon-api-image | commit `a5f0efaf` | Apache-2.0 |
| node-roon-api-browse | github.com/RoonLabs/node-roon-api-browse | commit `98adcbab` | Apache-2.0 |
| ws | registry.npmjs.org | 8.23.1, sha512 checked | MIT |

npm is not needed. Downloaded code is never piped into a shell; git
dependencies are checked out at full commit hashes and `ws` is verified
against its published checksum before it is unpacked.

## Install

```bash
omarchy plugin add https://github.com/makso-tm/omarchy-roon.git --enable
~/.config/omarchy/plugins/io.github.makso-tm.roon/bridge/install.sh
```

`install.sh` fetches the dependencies, creates `~/.config/roon-bridge/env`
from `bridge/env.example` if it does not exist, and installs and starts the
`roon-bridge` user service. It does not change the bar or any other
configuration.

The bridge then searches your network for the Roon Core. In Roon, open
**Settings → Extensions** and **Enable** “Omarchy”.

If the Core is not found (it is on another subnet or VLAN, or behind a VPN;
Roon's search only reaches the local network segment), open the widget's card,
choose **Fixed address**, and enter the Core's host name or IP address.

## Update

```bash
omarchy plugin update io.github.makso-tm.roon
~/.config/omarchy/plugins/io.github.makso-tm.roon/bridge/install.sh
omarchy restart shell
```

`install.sh` fetches the dependencies again whenever their pinned versions
changed. When an update adds a Roon service (as 2.2.0 did with browsing),
Roon asks to enable the extension again under **Settings → Extensions**.

## Usage

In the bar: **left click** opens the card, **middle click** plays/pauses,
the **wheel** changes the volume, **right click** switches to the next zone
(the bar shows its name for a moment).

In the card, the **search** button searches your Roon library (local files and
streaming services you added to Roon). Results drill down the way they do in
Roon: artist → albums → tracks. Albums and tracks offer Roon's own actions:
**Play Now**, **Add Next**, **Queue**, **Start Radio**. They act on the zone
shown in the card. **Escape** closes the card.

Search from the keyboard: **Ctrl+F** opens the search view. Type and press
**Enter**. **Down** and **Up** move through the results (past the last one,
more load), **Enter** opens the highlighted one, and **Alt+Left**, or
**Backspace** while a result is highlighted, goes back one level. Typing a
new query clears the highlight, so Enter searches again.

### Media keys

The bridge publishes an MPRIS player, `org.mpris.MediaPlayer2.roon`, for the
zone the widget shows. The media keys (play/pause, next, previous), the
shell's media controls and tools such as `playerctl` drive that zone, with no
configuration. When another player is playing too, the shell picks one; press
**Shift + Play** to switch the media keys to the other source. To turn the
MPRIS player off, set `BRIDGE_MPRIS=0` in `~/.config/roon-bridge/env`.

### Keyboard shortcuts

The widget answers shell IPC on the target `io.github.makso-tm.roon`:

- `playPause`, `next` and `previous` act on the zone the widget shows. They
  return `ok` once the command is sent to the bridge, or `unhandled` while no
  zone is connected. Roon's own errors show in the card.
- `volumeUp` and `volumeDown` step every output of the zone by one Roon
  volume step, like the mouse wheel. `toggleMute` mutes them all, or unmutes
  them when all are muted. They return `ok` once sent, or `unhandled` while no
  zone is connected or its outputs have fixed volume.
- `nextZone` and `previousZone` switch the zone the widget controls, in the
  same order as right click; the bar shows the new zone's name for a moment.
  They return `unhandled` when there is no zone.
- `toggle` opens or closes the card and always returns `ok`.
- `search` opens the card in the search view, ready to type, or returns
  `unhandled` until the bridge is paired with a Core.

```bash
omarchy-shell io.github.makso-tm.roon playPause
```

The plugin adds no key bindings itself. To bind them, add them to
`~/.config/hypr/bindings.lua`, for example:

```lua
o.bind("SUPER + ALT + P", "Roon play/pause", { ipc = "io.github.makso-tm.roon.playPause" }, { locked = true })
o.bind("SUPER + ALT + N", "Roon next track", { ipc = "io.github.makso-tm.roon.next" }, { locked = true })
o.bind("SUPER + ALT + B", "Roon previous track", { ipc = "io.github.makso-tm.roon.previous" }, { locked = true })
o.bind("SUPER + ALT + R", "Roon card", { ipc = "io.github.makso-tm.roon.toggle" })
o.bind("SUPER + ALT + Z", "Roon next zone", { ipc = "io.github.makso-tm.roon.nextZone" })
o.bind("SUPER + SHIFT + ALT + Z", "Roon previous zone", { ipc = "io.github.makso-tm.roon.previousZone" })
o.bind("CTRL + XF86AudioRaiseVolume", "Roon volume up", { ipc = "io.github.makso-tm.roon.volumeUp" }, { locked = true, repeating = true })
o.bind("CTRL + XF86AudioLowerVolume", "Roon volume down", { ipc = "io.github.makso-tm.roon.volumeDown" }, { locked = true, repeating = true })
o.bind("CTRL + XF86AudioMute", "Roon mute", { ipc = "io.github.makso-tm.roon.toggleMute" }, { locked = true })
```

Check first that the keys are free (`omarchy menu keybindings --print`).
`locked = true` keeps playback keys working on the lock screen, and
`repeating = true` repeats a volume step while the key is held.

These act on the widget's zone even while another MPRIS player has the media
keys.

## Configuration

**Finding the Roon Core.** Open the card and use the gear button (the settings
also show on their own while nothing is connected):

- **Find automatically** (default): Roon's own discovery on the local network.
- **Fixed address**: a host name or IPv4 address, with an optional `:port`
  (default `9330`), such as `192.168.1.20` or `roon-core.local:9330`.

The choice is saved in `~/.config/roon-bridge/settings.json` and applied at
once. Switching between the two keeps the pairing, so Roon does not ask again.

`~/.config/roon-bridge/env` (see `bridge/env.example`), all optional:

- `ROON_HOST`, `ROON_PORT`: a default fixed address, used only while
  `settings.json` does not exist
- `BRIDGE_PORT`: the bridge's local port, default `47811`
- `BRIDGE_MPRIS=0`: no MPRIS player, so the media keys leave Roon alone

Widget options in `~/.config/omarchy/shell.json`: `bridge` (a local
`http://127.0.0.1:<port>` or `http://localhost:<port>` URL only) and
`maxLabelWidth`. The widget stores the chosen zone there as `zone` and `zoneName`.

## Removal

```bash
~/.config/omarchy/plugins/io.github.makso-tm.roon/bridge/uninstall.sh --purge
omarchy plugin remove io.github.makso-tm.roon
```

Without `--purge`, the configuration, the pairing token and the album art
cache stay in place. Finally, disable or remove “Omarchy” under
**Settings → Extensions** in Roon.

## What it touches

- **Network:** until it finds a Core, the bridge sends Roon's discovery queries
  (UDP port 9003, broadcast and multicast 239.255.90.90) on the local network,
  unless a fixed address is set. It connects only to that one Core. Its HTTP API listens on
  `127.0.0.1` only and rejects requests that carry an `Origin` header or a
  foreign `Host`, so web pages cannot drive it.
- **Background process:** the `roon-bridge` systemd user service, running as
  the user without elevated privileges.
- **Session bus:** the bridge owns `org.mpris.MediaPlayer2.roon` (or
  `org.mpris.MediaPlayer2.roon.instance<pid>` if that name is taken), unless
  `BRIDGE_MPRIS=0`.
- **Files:** `~/.config/roon-bridge/env`, `~/.config/roon-bridge/settings.json`,
  `~/.config/systemd/user/roon-bridge.service`,
  the pairing token in `~/.local/state/roon-bridge/config.json`, and album art in
  `~/.cache/roon-bridge/`.
- **Shell:** the widget shows Roon's text as plain text and only talks to the local bridge.

## Bridge API

- `GET /events`: newline-delimited JSON with `state` snapshots and `seek` ticks
- `GET /state`: the current snapshot
- `GET /image/<key>?s=<32-512>`: album art as JPEG
- `POST /command` with `{"op": ...}`: `control`, `seek`, `volume`, `mute`,
  `settings`, `transfer`, `group` or `ungroup`; `follow` (`zone`) sets the zone
  the MPRIS player follows
- `POST /config` with `{"host": "", "port": 9330}`: an empty host searches the
  network, otherwise the bridge connects to that address; saved and applied at once
- `POST /browse` with `{"op": ..., "zone": "<zone id>"}`: `search` (`query`),
  `open` (`itemKey`), `back`, or `more` (`offset`). It replies with the list
  (`title`, `level`, `count`, `items`), a `message`, or `none` after an action

## Development

```bash
tests/check.sh
```

runs the unit tests for `Model.js` (Node's built-in test runner, no
dependencies), `node --check` on the bridge, `bash -n` and ShellCheck on the
scripts, and checks that the JSON files parse, that the translations have the
same keys, and that the manifest version has a CHANGELOG entry. GitHub
Actions runs the same script on every pull request. The QML needs the shell:
check it with `omarchy plugin validate .` and `omarchy agent look plugin .`.

Releases are weekly. Pull requests do not change the version or `CHANGELOG.md`:
a change users notice adds a fragment in `changelog.d/` (see its README), and one
release pull request a week bumps the version, collects the fragments into
`CHANGELOG.md` and brings the changes to `main`. Urgent fixes go out at once as a
hotfix.

## Reporting problems

Open an issue with the **Bug report** or **Feature request** form. The bug
form asks for the plugin, Omarchy and Node.js versions and the bridge log;
remove IP addresses and zone names from logs before pasting them.

## License

MIT, see [LICENSE](LICENSE). The Roon API libraries fetched at install time are
Apache-2.0 licensed by Roon Labs; `ws` is MIT licensed.
