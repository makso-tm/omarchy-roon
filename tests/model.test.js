// Unit tests for Model.js, run with `node --test tests/*.test.js`
// Model.js is a QML JavaScript library; its first line (".pragma library") is
// QML-only, so it is dropped and the rest runs as plain JavaScript.
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8")
assert.match(source, /^\.pragma library\n/)
const M = {}
vm.runInNewContext(source.replace(/^\.pragma library\n/, ""), M)

// Values made inside the vm context have its own Array prototype; copy them
// into this realm before comparing.
const ids = list => Array.from(list, o => o.id)
const zone = (id, name, state, outputs) => ({ id, name, state: state || "stopped", outputs: outputs || [] })

test("clampText", () => {
  assert.equal(M.clampText("abc", 2), "ab")
  assert.equal(M.clampText("x".repeat(400)).length, 300)
  assert.equal(M.clampText(42), "")
  assert.equal(M.clampText(null), "")
})

test("parseLine: state messages", () => {
  const msg = M.parseLine(JSON.stringify({ type: "state", zones: [{ id: "a" }, { name: "no id" }, null, { id: 5 }] }))
  assert.equal(msg.type, "state")
  assert.deepEqual(ids(msg.zones), ["a"])
  assert.equal(M.parseLine('{"type":"state"}').zones.length, 0)
  const many = Array.from({ length: 100 }, (_, i) => ({ id: "z" + i }))
  assert.equal(M.parseLine(JSON.stringify({ type: "state", zones: many })).zones.length, 64)
})

test("parseLine: seek messages", () => {
  assert.equal(M.parseLine('{"type":"seek","zone":"a","seek":3}').seek, 3)
  assert.equal(M.parseLine('{"type":"seek","zone":1}'), null)
})

test("parseLine: rejects anything else", () => {
  for (const line of ["", "not json", "null", "42", '"text"', '{"type":"other"}', undefined, 7])
    assert.equal(M.parseLine(line), null, String(line))
  assert.equal(M.parseLine("x".repeat(512 * 1024 + 1)), null)
})

test("pickZone: id, then name, then playing, then first", () => {
  const zones = [zone("1", "Kitchen"), zone("2", "Office", "playing"), zone("3", "Den")]
  assert.equal(M.pickZone(zones, "3", "Kitchen").id, "3")
  assert.equal(M.pickZone(zones, "gone", "Kitchen").id, "1")
  assert.equal(M.pickZone(zones, "", "").id, "2")
  assert.equal(M.pickZone([zone("1", "A"), zone("2", "B")], "", "").id, "1")
  assert.equal(M.pickZone([], "1", "A"), null)
  assert.equal(M.pickZone(null), null)
})

test("nextZone wraps around", () => {
  const zones = [zone("1"), zone("2"), zone("3")]
  assert.equal(M.nextZone(zones, zones[0]).id, "2")
  assert.equal(M.nextZone(zones, zones[2]).id, "1")
  assert.equal(M.nextZone(zones, null).id, "1")
  assert.equal(M.nextZone(zones, zone("gone")).id, "1")
  assert.equal(M.nextZone([], zones[0]), null)
})

test("previousZone wraps around", () => {
  const zones = [zone("1"), zone("2"), zone("3")]
  assert.equal(M.previousZone(zones, zones[1]).id, "1")
  assert.equal(M.previousZone(zones, zones[0]).id, "3")
  assert.equal(M.previousZone(zones, null).id, "3")
  assert.equal(M.previousZone(zones, zone("gone")).id, "3")
  assert.equal(M.previousZone([zone("1")], zone("1")).id, "1")
  assert.equal(M.previousZone([], zones[0]), null)
})

test("nextZone and previousZone undo each other", () => {
  const zones = [zone("1"), zone("2"), zone("3")]
  for (const z of zones) {
    assert.equal(M.previousZone(zones, M.nextZone(zones, z)).id, z.id)
    assert.equal(M.nextZone(zones, M.previousZone(zones, z)).id, z.id)
  }
})

test("formatTime", () => {
  assert.equal(M.formatTime(0), "0:00")
  assert.equal(M.formatTime(65.9), "1:05")
  assert.equal(M.formatTime(3599), "59:59")
  assert.equal(M.formatTime(3600), "1:00:00")
  assert.equal(M.formatTime(3725), "1:02:05")
  for (const bad of [-1, NaN, Infinity, "12", null, undefined])
    assert.equal(M.formatTime(bad), "–:––", String(bad))
})

test("formatVolume", () => {
  assert.equal(M.formatVolume({ type: "number", value: 42 }), "42")
  assert.equal(M.formatVolume({ type: "db", value: -20.25 }), "-20.2 dB")
  assert.equal(M.formatVolume({ type: "db", value: -3 }), "-3 dB")
  assert.equal(M.formatVolume({ type: "number" }), "")
  assert.equal(M.formatVolume(null), "")
})

test("groupCandidates", () => {
  const a = { id: "oa", name: "A", canGroupWith: ["oa", "ob", "oc", "gone"] }
  const b = { id: "ob", name: "B" }
  const c = { id: "oc", name: "C" }
  const zones = [zone("za", "A", "playing", [a]), zone("zb", "B", "stopped", [b]), zone("zc", "C", "stopped", [c])]
  assert.deepEqual(ids(M.groupCandidates(zones, zones[0])), ["ob", "oc"])
  const grouped = zone("zab", "A + B", "playing", [a, b])
  assert.deepEqual(ids(M.groupCandidates([grouped, zones[2]], grouped)), ["oc"])
  assert.equal(M.groupCandidates(zones, zone("zx", "X")).length, 0)
  assert.equal(M.groupCandidates(zones, null).length, 0)
})

test("nextLoop cycles disabled → loop → loop_one → disabled", () => {
  assert.equal(M.nextLoop("disabled"), "loop")
  assert.equal(M.nextLoop("loop"), "loop_one")
  assert.equal(M.nextLoop("loop_one"), "disabled")
  assert.equal(M.nextLoop(undefined), "disabled")
})

test("parseAddress accepts host names and IPv4 addresses", () => {
  assert.deepEqual({ ...M.parseAddress("192.168.1.20") }, { host: "192.168.1.20", port: 9330 })
  assert.deepEqual({ ...M.parseAddress("  roon-core.local:9100 ") }, { host: "roon-core.local", port: 9100 })
  assert.deepEqual({ ...M.parseAddress("core", 1234) }, { host: "core", port: 1234 })
})

test("parseAddress rejects bad input", () => {
  for (const bad of ["", "   ", null, "host:0", "host:65536", "-bad.local", "bad-.local", "a b", "http://core",
                     "core:port", "[::1]:9330", "a".repeat(64), "x.".repeat(127) + "xy"])
    assert.equal(M.parseAddress(bad), null, String(bad))
})

test("parseAddress accepts one trailing dot on a host name (#26)", () => {
  assert.deepEqual({ ...M.parseAddress("core.example.com.") }, { host: "core.example.com.", port: 9330 })
  assert.deepEqual({ ...M.parseAddress("core.example.com.:9100") }, { host: "core.example.com.", port: 9100 })
  for (const bad of ["core.example.com..", ".", "..", ".core", "core..lan"])
    assert.equal(M.parseAddress(bad), null, bad)
})

test("formatAddress hides the default port", () => {
  assert.equal(M.formatAddress("core", 9330), "core")
  assert.equal(M.formatAddress("core", 9100), "core:9100")
  assert.equal(M.formatAddress("core"), "core")
  assert.equal(M.formatAddress("", 9100), "")
})

test("parseAddress and formatAddress round-trip", () => {
  for (const text of ["core", "core:9100", "10.0.0.5", "10.0.0.5:1"]) {
    const a = M.parseAddress(text)
    assert.equal(M.formatAddress(a.host, a.port), text)
  }
})

test("snapVolume keeps fractional steps", () => {
  const half = { min: -80, max: 0, step: 0.5 }
  assert.equal(M.snapVolume(-20.5, half), -20.5)
  assert.equal(M.snapVolume(-20.499999, half), -20.5)
  assert.equal(M.snapVolume(-20.3, half), -20.5)
  assert.equal(M.snapVolume(-20.2, half), -20)
  const whole = { min: 0, max: 100, step: 1 }
  assert.equal(M.snapVolume(42.4, whole), 42)
  assert.equal(M.snapVolume(42.6, whole), 43)
  assert.equal(M.snapVolume(150, whole), 100)
  assert.equal(M.snapVolume(-3, whole), 0)
  assert.equal(M.snapVolume(7.4, {}), 7)
})

test("needsFollow sends until the bridge confirms the selected zone (#25)", () => {
  assert.equal(M.needsFollow("a", "", ""), true)            // first time after a reconnect
  assert.equal(M.needsFollow("a", "a", ""), false)          // confirmed: no duplicates
  assert.equal(M.needsFollow("a", "", "a"), false)          // already on its way
  assert.equal(M.needsFollow("b", "a", ""), true)           // another zone selected
  assert.equal(M.needsFollow("b", "a", "c"), true)          // selection changed while one is out
  assert.equal(M.needsFollow("a", "a", "b"), true)          // back to the confirmed zone overrides b
  assert.equal(M.needsFollow("", "a", ""), false)
})

test("the longest valid host name survives the widget's clamp (#26)", () => {
  const label = "a".repeat(63)
  const name = [label, label, label, "a".repeat(61)].join(".") + "."   // 253 characters and the dot
  assert.equal(name.length, 254)
  assert.equal(M.parseAddress(name).host, name)
  assert.equal(M.clampText(name, M.MAX_HOST), name)
})

test("needsFollow sends one request at a time (#25)", () => {
  assert.equal(M.needsFollow("b", "", "a", true), false)    // a is out: b waits for its answer
  assert.equal(M.needsFollow("b", "a", "", false), true)    // a confirmed: b goes out next
  assert.equal(M.needsFollow("a", "a", "", false), false)   // back on a before the answer: nothing to send
  assert.equal(M.needsFollow("b", "", "", false), true)     // a failed while b was selected: b right away
})

test("connectionAction: the last connection choice wins (#28)", () => {
  // Automatic search chosen while a fixed address is still being saved: it
  // waits instead of being dropped because the bridge still reports "auto".
  assert.equal(M.connectionAction("auto", "auto", "", true), "queue")
  assert.equal(M.connectionAction("manual", "auto", "", true), "queue")
  // Decided again when the save answers: after the fixed address was saved it
  // is sent, even before the bridge reports the new mode ...
  assert.equal(M.connectionAction("auto", "auto", "manual", false), "send")
  // ... and after a failed save the bridge still searches, so nothing is sent.
  assert.equal(M.connectionAction("auto", "auto", "", false), "skip")
  assert.equal(M.connectionAction("auto", "manual", "", false), "send")
  assert.equal(M.connectionAction("auto", "manual", "auto", false), "skip")
  assert.equal(M.connectionAction("manual", "manual", "", false), "send")
  assert.equal(M.connectionAction("manual", "auto", "auto", false), "send")
})

test("savedModeAfter: a save without a clear answer does not hide the next choice (#33)", () => {
  // A fixed address is saved while the bridge searches; automatic search is
  // chosen meanwhile and waits. The save's answer is lost (aborted: status 0),
  // so whether the bridge saved it is unknown and the waiting choice is sent.
  let saved = M.savedModeAfter("", "manual", 0)
  assert.equal(saved, "unknown")
  assert.equal(M.connectionAction("auto", "auto", saved, false), "send")
  // A server error is no clear answer either.
  assert.equal(M.savedModeAfter("", "manual", 500), "unknown")
  assert.equal(M.savedModeAfter("auto", "manual", 503), "unknown")
  // A confirmed save counts as the new mode ...
  assert.equal(M.savedModeAfter("", "manual", 200), "manual")
  assert.equal(M.savedModeAfter("unknown", "auto", 200), "auto")
  // ... and one the bridge refused changes nothing.
  assert.equal(M.savedModeAfter("", "manual", 400), "")
  assert.equal(M.savedModeAfter("manual", "manual", 400), "manual")
  assert.equal(M.connectionAction("auto", "auto", M.savedModeAfter("", "manual", 400), false), "skip")
})
