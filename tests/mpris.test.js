// Unit tests for bridge/mpris.js, run with `node --test tests/*.test.js`.
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const EventEmitter = require("node:events")
const mpris = require("../bridge/mpris")

const zone = (over = {}) => Object.assign({
  id: "z1", name: "Kitchen", state: "playing",
  canPlay: false, canPause: true, canPrevious: true, canNext: true, canSeek: true,
  shuffle: false, loop: "disabled",
  nowPlaying: { title: "Northern Lights", artist: "The Quiet Hours / Ada Vale", album: "Long Exposure", length: 287, seek: 100, image: "img1" },
  outputs: [{ id: "o1", name: "Kitchen", volume: { type: "number", min: 0, max: 100, value: 40, step: 1, muted: false } }],
}, over)

const art = key => `http://127.0.0.1:47811/image/${key}?s=512`
const meta = z => Object.fromEntries(mpris.metadata(z, art).map(([k, v]) => [k, v.value]))

test("playbackStatus", () => {
  assert.equal(mpris.playbackStatus(zone()), "Playing")
  assert.equal(mpris.playbackStatus(zone({ state: "loading" })), "Playing")
  assert.equal(mpris.playbackStatus(zone({ state: "paused" })), "Paused")
  assert.equal(mpris.playbackStatus(zone({ state: "stopped" })), "Stopped")
  assert.equal(mpris.playbackStatus(zone({ nowPlaying: null })), "Stopped")
  assert.equal(mpris.playbackStatus(null), "Stopped")
})

test("loop status maps both ways", () => {
  assert.equal(mpris.loopStatus(zone({ loop: "disabled" })), "None")
  assert.equal(mpris.loopStatus(zone({ loop: "loop" })), "Playlist")
  assert.equal(mpris.loopStatus(zone({ loop: "loop_one" })), "Track")
  for (const l of ["disabled", "loop", "loop_one"]) assert.equal(mpris.MPRIS_TO_LOOP[mpris.loopStatus(zone({ loop: l }))], l)
})

test("metadata", () => {
  const m = meta(zone())
  assert.equal(m["xesam:title"], "Northern Lights")
  assert.deepEqual([...m["xesam:artist"]], ["The Quiet Hours", "Ada Vale"])
  assert.equal(m["xesam:album"], "Long Exposure")
  assert.equal(m["mpris:length"], 287000000)
  assert.equal(m["mpris:artUrl"], "http://127.0.0.1:47811/image/img1?s=512")
  assert.match(m["mpris:trackid"], /^\/org\/mpris\/MediaPlayer2\/roon\/track\/t[0-9a-f]{16}$/)
  assert.deepEqual(Object.keys(meta(zone({ nowPlaying: null }))), ["mpris:trackid"])
  assert.equal(meta(null)["mpris:trackid"], mpris.NO_TRACK)
})

test("trackId changes with the track, not with the position", () => {
  const a = mpris.trackId(zone())
  assert.equal(mpris.trackId(zone({ nowPlaying: Object.assign({}, zone().nowPlaying, { seek: 5 }) })), a)
  assert.notEqual(mpris.trackId(zone({ nowPlaying: Object.assign({}, zone().nowPlaying, { title: "Other" }) })), a)
  assert.notEqual(mpris.trackId(zone({ id: "z2" })), a)
})

test("volume is 0..1 from the first output with a volume control", () => {
  assert.equal(mpris.volume(zone()), 0.4)
  const db = { id: "o2", volume: { type: "db", min: -80, max: 0, value: -20, step: 0.5 } }
  assert.equal(mpris.volume(zone({ outputs: [{ id: "fixed", volume: null }, db] })), 0.75)
  assert.equal(mpris.volume(zone({ outputs: [] })), 0)
})

test("artists splits Roon's joined artist line", () => {
  assert.deepEqual(mpris.artists("A / B / C"), ["A", "B", "C"])
  assert.deepEqual(mpris.artists("AC/DC"), ["AC/DC"])
  assert.deepEqual(mpris.artists(""), [])
})

// A stand-in for dbus.Bus that records what the player sends.
function fakeBus() {
  const bus = new EventEmitter()
  bus.sent = []
  bus.reply = (to, signature, body) => bus.sent.push({ kind: "reply", to: to.serial, signature, body })
  bus.error = (to, name) => bus.sent.push({ kind: "error", to: to.serial, name })
  bus.signal = (path, iface, member, signature, body) => bus.sent.push({ kind: "signal", iface, member, body })
  let serial = 0
  bus.call = (iface, member, signature, body, p = mpris.OBJECT_PATH) => {
    const s = ++serial
    bus.emit("call", { serial: s, flags: 0, path: p, interface: iface, member, signature, body: body || [] })
    return bus.sent.filter(m => m.to === s).pop()
  }
  return bus
}

function player() {
  const bus = fakeBus()
  const calls = []
  const actions = {
    control: (id, what) => calls.push(["control", id, what]),
    seek: (id, s) => calls.push(["seek", id, s]),
    volume: (id, v) => calls.push(["volume", id, v]),
    settings: (id, s) => calls.push(["settings", id, s]),
  }
  const p = new mpris.MprisPlayer(bus, actions, art)
  return { bus, calls, p }
}

const PLAYER = "org.mpris.MediaPlayer2.Player"
const PROPS = "org.freedesktop.DBus.Properties"

test("properties: Get, GetAll, Identity, Position", () => {
  const { bus, p } = player()
  p.update(zone())
  const status = bus.call(PROPS, "Get", "ss", [PLAYER, "PlaybackStatus"])
  assert.deepEqual(status.body[0], { sig: "s", value: "Playing" })
  const all = Object.fromEntries(bus.call(PROPS, "GetAll", "s", [PLAYER]).body[0])
  assert.equal(all.CanGoNext.value, true)
  assert.ok(all.Position.value >= 100000000 && all.Position.value < 101000000)
  const id = bus.call(PROPS, "Get", "ss", ["org.mpris.MediaPlayer2", "Identity"])
  assert.equal(id.body[0].value, "Roon")
  assert.equal(bus.call(PROPS, "Get", "ss", [PLAYER, "Nope"]).name, "org.freedesktop.DBus.Error.UnknownProperty")
  assert.match(bus.call("org.freedesktop.DBus.Introspectable", "Introspect", "").body[0], /org\.mpris\.MediaPlayer2\.Player/)
  assert.match(bus.call("org.freedesktop.DBus.Introspectable", "Introspect", "", [], "/org").body[0], /<node name="mpris"\/>/)
  assert.equal(bus.call(PLAYER, "Play", "", [], "/elsewhere").name, "org.freedesktop.DBus.Error.UnknownObject")
})

test("methods drive the followed zone", () => {
  const { bus, calls, p } = player()
  p.update(zone())
  bus.call(PLAYER, "PlayPause", "")
  bus.call(PLAYER, "Next", "")
  bus.call(PLAYER, "Previous", "")
  bus.call(PLAYER, "Seek", "x", [-30000000])
  bus.call(PLAYER, "SetPosition", "ox", [mpris.trackId(zone()), 10000000])
  bus.call(PLAYER, "SetPosition", "ox", ["/stale/track", 10000000])
  bus.call(PROPS, "Set", "ssv", [PLAYER, "Volume", { sig: "d", value: 1.5 }])
  bus.call(PROPS, "Set", "ssv", [PLAYER, "LoopStatus", { sig: "s", value: "Track" }])
  bus.call(PROPS, "Set", "ssv", [PLAYER, "Shuffle", { sig: "b", value: true }])
  assert.equal(bus.call(PLAYER, "OpenUri", "s", ["file:///x"]).name, "org.freedesktop.DBus.Error.NotSupported")
  assert.deepEqual(calls.slice(0, 3), [["control", "z1", "playpause"], ["control", "z1", "next"], ["control", "z1", "previous"]])
  assert.equal(calls[3][0], "seek")
  assert.ok(Math.abs(calls[3][2] - 70) < 1)
  assert.deepEqual(calls.slice(4), [["seek", "z1", 10], ["volume", "z1", 1], ["settings", "z1", { loop: "loop_one" }], ["settings", "z1", { shuffle: true }]])
})

test("without a zone, methods do nothing and Set is refused", () => {
  const { bus, calls, p } = player()
  p.update(null)
  assert.equal(bus.call(PLAYER, "PlayPause", "").kind, "reply")
  assert.equal(bus.call(PROPS, "Set", "ssv", [PLAYER, "Volume", { sig: "d", value: 0.5 }]).kind, "error")
  assert.deepEqual(calls, [])
})

test("update signals only what changed, and Seeked on a jump", () => {
  const { bus, p } = player()
  p.update(zone())
  bus.sent.length = 0
  p.update(zone())
  assert.equal(bus.sent.length, 0, "nothing changed")
  p.update(zone({ state: "paused" }))
  const changed = bus.sent.find(m => m.member === "PropertiesChanged")
  assert.deepEqual(changed.body[1].map(([k]) => k), ["PlaybackStatus"])
  bus.sent.length = 0
  p.updateSeek(101)
  assert.equal(bus.sent.length, 0, "small drift is not a seek")
  p.updateSeek(200)
  const seeked = bus.sent.find(m => m.member === "Seeked")
  assert.deepEqual([...seeked.body], [200000000])
  bus.sent.length = 0
  p.update(zone({ state: "paused", nowPlaying: Object.assign({}, zone().nowPlaying, { title: "Next one", seek: 0 }) }))
  assert.ok(!bus.sent.some(m => m.member === "Seeked"), "a new track is not a seek")
  assert.ok(bus.sent.find(m => m.member === "PropertiesChanged").body[1].some(([k]) => k === "Metadata"))
})
