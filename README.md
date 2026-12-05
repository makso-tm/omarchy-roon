# Roon for Omarchy

An Omarchy shell bar widget that controls [Roon](https://roon.app) zones: what
plays where, play/pause, previous/next, seek, shuffle, repeat, Roon Radio,
per-output volume and mute, a queue preview, zone transfer and grouping.

Plugin ID: `io.github.makso-tm.roon`

![The Roon widget in the bar with its card open](preview.png)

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

Then:

1. Set `ROON_HOST` in `~/.config/roon-bridge/env` to your Roon Core's address
   and run `systemctl --user restart roon-bridge`.
2. In Roon, open **Settings → Extensions** and **Enable** “Omarchy”.

## Update

```bash
omarchy plugin update io.github.makso-tm.roon
~/.config/omarchy/plugins/io.github.makso-tm.roon/bridge/install.sh
omarchy restart shell
```

Run `install.sh --refresh-deps` when the changelog says the dependencies changed.

## Usage

In the bar: **left click** opens the card, **middle click** plays/pauses,
the **wheel** changes the volume, **right click** switches to the next zone.

## Configuration

`~/.config/roon-bridge/env`:

- `ROON_HOST`: the Roon Core address (required; Roon's discovery does not cross subnets)
- `ROON_PORT`: default `9330`
- `BRIDGE_PORT`: default `47811`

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

- **Network:** the bridge connects only to `ROON_HOST`. Its HTTP API listens on
  `127.0.0.1` only and rejects requests that carry an `Origin` header or a
  foreign `Host`, so web pages cannot drive it.
- **Background process:** the `roon-bridge` systemd user service (no root, no sudo).
- **Files:** `~/.config/roon-bridge/env`, `~/.config/systemd/user/roon-bridge.service`,
  the pairing token in `~/.local/state/roon-bridge/config.json`, and album art in
  `~/.cache/roon-bridge/`.
- **Shell:** the widget shows Roon's text as plain text and only talks to the local bridge.

## Bridge API

- `GET /events`: newline-delimited JSON with `state` snapshots and `seek` ticks
- `GET /state`: the current snapshot
- `GET /image/<key>?s=<32-512>`: album art as JPEG
- `POST /command` with `{"op": ...}`: `control`, `seek`, `volume`, `mute`,
  `settings`, `transfer`, `group` or `ungroup`

## License

MIT, see [LICENSE](LICENSE). The Roon API libraries fetched at install time are
Apache-2.0 licensed by Roon Labs; `ws` is MIT licensed.
