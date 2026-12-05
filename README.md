# omarchy-roon

Control [Roon](https://roon.app) zones from the Omarchy bar: what plays where,
transport, seek, per-output volume, queue preview, zone transfer and grouping.

```
Roon Core (LAN) ⇄ roon-bridge (Node, systemd user service) ⇄ 127.0.0.1:47811 ⇄ makso.roon (QML bar widget)
```

## Parts

| Path | What |
|------|------|
| `plugin/` | Omarchy shell bar widget `makso.roon` (QML) |
| `bridge/bridge.js` | Roon extension; exposes a small local HTTP API |
| `bridge/fetch-deps.sh` | Fetches pinned Roon Labs libraries and `ws` (no npm needed) |
| `systemd/roon-bridge.service` | User service for the bridge |
| `install.sh` | Links everything into place, (re)starts the bridge |

## Install

```bash
./install.sh                      # fetches deps, links plugin/bridge/service
$EDITOR ~/.config/roon-bridge/env # set ROON_HOST if it was just created
systemctl --user restart roon-bridge
omarchy restart shell
```

Then in Roon: **Settings → Extensions → Omarchy → Enable**.

## Configuration

`~/.config/roon-bridge/env` (see `bridge/env.example`):

- `ROON_HOST` – Roon Core address (required; discovery does not cross subnets)
- `ROON_PORT` – default `9330`
- `BRIDGE_PORT` – default `47811`

Widget options in `~/.config/omarchy/shell.json`: `bridge` (local URL only),
`maxLabelWidth`. The chosen zone is saved there as `zone` / `zoneName`.

State: pairing token in `~/.local/state/roon-bridge/config.json`, album art
cache in `~/.cache/roon-bridge/`.

## Bridge API

Listens on `127.0.0.1` only; rejects requests with an `Origin` header or a
foreign `Host`.

- `GET /events` – newline-delimited JSON: `state` snapshots and `seek` ticks
- `GET /state` – current snapshot
- `GET /image/<key>?s=<32-512>` – album art (JPEG)
- `POST /command` – `{"op": ...}`: `control`, `seek`, `volume`, `mute`,
  `settings`, `transfer`, `group`, `ungroup`

## Bar controls

Left click: card · middle click: play/pause · wheel: volume · right click: next zone.
