.pragma library

// Pure helpers for the Roon widget, kept apart so they can be tested.

function clampText(v, max) {
  return typeof v === "string" ? v.slice(0, max || 300) : ""
}

// Parses one line of the bridge's event stream. Returns null for anything
// that is not a well-formed message.
function parseLine(line) {
  if (typeof line !== "string" || line.length === 0 || line.length > 512 * 1024) return null
  var msg
  try { msg = JSON.parse(line) } catch (e) { return null }
  if (!msg || typeof msg !== "object") return null
  if (msg.type === "state") {
    if (!Array.isArray(msg.zones)) msg.zones = []
    msg.zones = msg.zones.slice(0, 64).filter(function(z) { return z && typeof z.id === "string" })
    return msg
  }
  if (msg.type === "seek" && typeof msg.zone === "string") return msg
  return null
}

// The zone to show: the one picked before (by id, then by name, since Roon
// gives a zone a new id when it is grouped), else one that is playing, else
// the first.
function pickZone(zones, wantedId, wantedName) {
  if (!zones || zones.length === 0) return null
  var i
  for (i = 0; i < zones.length; i++) if (wantedId && zones[i].id === wantedId) return zones[i]
  for (i = 0; i < zones.length; i++) if (wantedName && zones[i].name === wantedName) return zones[i]
  for (i = 0; i < zones.length; i++) if (zones[i].state === "playing") return zones[i]
  return zones[0]
}

function nextZone(zones, current) {
  if (!zones || zones.length === 0) return null
  if (!current) return zones[0]
  for (var i = 0; i < zones.length; i++)
    if (zones[i].id === current.id) return zones[(i + 1) % zones.length]
  return zones[0]
}

function previousZone(zones, current) {
  if (!zones || zones.length === 0) return null
  if (!current) return zones[zones.length - 1]
  for (var i = 0; i < zones.length; i++)
    if (zones[i].id === current.id) return zones[(i + zones.length - 1) % zones.length]
  return zones[zones.length - 1]
}

function formatTime(seconds) {
  if (typeof seconds !== "number" || !isFinite(seconds) || seconds < 0) return "–:––"
  var s = Math.floor(seconds)
  var h = Math.floor(s / 3600)
  var m = Math.floor((s % 3600) / 60)
  var r = s % 60
  var mm = h > 0 && m < 10 ? "0" + m : String(m)
  return (h > 0 ? h + ":" : "") + mm + ":" + (r < 10 ? "0" : "") + r
}

function formatVolume(volume) {
  if (!volume || typeof volume.value !== "number") return ""
  var v = Math.round(volume.value * 10) / 10
  return volume.type === "db" ? v + " dB" : String(v)
}

// Outputs that can join `zone`: those its first output may group with that
// are not already in it, resolved to names from every zone.
function groupCandidates(zones, zone) {
  if (!zone || !zone.outputs || zone.outputs.length === 0) return []
  var inZone = {}
  zone.outputs.forEach(function(o) { inZone[o.id] = true })
  var byId = {}
  zones.forEach(function(z) { (z.outputs || []).forEach(function(o) { byId[o.id] = o }) })
  var allowed = zone.outputs[0].canGroupWith || []
  var out = []
  allowed.forEach(function(id) {
    if (!inZone[id] && byId[id]) out.push(byId[id])
  })
  return out
}

// Whether the widget must tell the bridge to follow `zoneId` (#25). `acked` is
// the zone the bridge confirmed (cleared whenever a new request goes out),
// `pending` one whose request is out or waiting to be retried, `inFlight`
// whether a request is out. Requests go one at a time: while one is out,
// nothing is sent (its answer checks the selection again); while a retry
// waits, only a different selection sends another.
function needsFollow(zoneId, acked, pending, inFlight) {
  if (!zoneId || inFlight) return false
  return pending ? zoneId !== pending : zoneId !== acked
}

// What a connection choice ("auto" or "manual") does (#28): while a save is
// out, the newest choice waits and is decided again when the save answers, so
// the last choice wins. Otherwise it is sent, unless it is the automatic
// search the bridge already uses. `savedMode` is the mode of the last save
// the bridge confirmed but has not reported yet ("" when none), which counts
// over the bridge's possibly older `bridgeMode`.
function connectionAction(choice, bridgeMode, savedMode, inFlight) {
  if (inFlight) return "queue"
  var current = savedMode || bridgeMode
  return choice === "auto" && current === "auto" ? "skip" : "send"
}

// The `savedMode` after a save of `choice` ends with HTTP `status` (#33).
// Saved (200): the choice. Refused by the bridge (4xx): nothing changed, so
// the previous value stays. No clear answer (lost, aborted, a server error):
// "unknown", so the next choice is sent rather than skipped as already in
// effect; it stays until the bridge reports a change or a later save answers.
function savedModeAfter(previous, choice, status) {
  if (status === 200) return choice
  if (status >= 400 && status < 500) return previous
  return "unknown"
}

function nextLoop(loop) {
  return loop === "disabled" ? "loop" : loop === "loop" ? "loop_one" : "disabled"
}

// Host names and IPv4 addresses, as the bridge accepts them (bridge/settings.js),
// including a fully qualified name with one trailing dot.
var HOST_RE = /^(?=.{1,253}\.?$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/

// The longest host HOST_RE accepts: 253 characters and a trailing dot. Host
// names from the bridge are clamped to this, so a valid one stays whole.
var MAX_HOST = 254

// "host" or "host:port" typed by the user -> { host, port }, or null.
function parseAddress(text, defaultPort) {
  var t = String(text || "").trim()
  if (t === "") return null
  var host = t
  var port = defaultPort || 9330
  var m = /^(.*):([0-9]{1,5})$/.exec(t)
  if (m) { host = m[1]; port = parseInt(m[2], 10) }
  if (!HOST_RE.test(host) || port < 1 || port > 65535) return null
  return { host: host, port: port }
}

function formatAddress(host, port) {
  if (!host) return ""
  return port && port !== 9330 ? host + ":" + port : host
}

// Snaps a slider value to the output's volume step, counted from its minimum,
// and clamps it to the range. Keeps fractional steps such as 0.5 dB and trims
// floating-point noise (-20.499999 becomes -20.5).
function snapVolume(value, volume) {
  var v = volume || {}
  var min = typeof v.min === "number" ? v.min : 0
  var max = typeof v.max === "number" ? v.max : 100
  var step = typeof v.step === "number" && v.step > 0 ? v.step : 1
  var snapped = min + Math.round((value - min) / step) * step
  snapped = Math.max(min, Math.min(max, snapped))
  return Math.round(snapped * 1e6) / 1e6
}
