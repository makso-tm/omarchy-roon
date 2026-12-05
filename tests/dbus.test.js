// Unit tests for bridge/dbus.js, run with `node --test tests/*.test.js`.
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const net = require("node:net")
const os = require("node:os")
const fs = require("node:fs")
const path = require("node:path")
const dbus = require("../bridge/dbus")

test("splitSignature", () => {
  assert.deepEqual(dbus.splitSignature(""), [])
  assert.deepEqual(dbus.splitSignature("sa{sv}as"), ["s", "a{sv}", "as"])
  assert.deepEqual(dbus.splitSignature("a(yv)ox"), ["a(yv)", "o", "x"])
  assert.deepEqual(dbus.splitSignature("aa{s(ii)}"), ["aa{s(ii)}"])
  for (const bad of ["a", "(", "()", "z", "a{s"]) assert.throws(() => dbus.splitSignature(bad), bad)
})

test("marshalBody aligns as the spec says", () => {
  // y then u: the u32 starts at offset 4.
  assert.equal(dbus.marshalBody("yu", [1, 2]).toString("hex"), "01000000" + "02000000")
  // a string: length, bytes, NUL.
  assert.equal(dbus.marshalBody("s", ["ab"]).toString("hex"), "02000000" + "616200")
  // an array of int64: length 8, then padding to 8 before the element.
  assert.equal(dbus.marshalBody("ax", [[1]]).toString("hex"), "08000000" + "00000000" + "0100000000000000")
  // an empty array of structs still pads to the element alignment.
  assert.equal(dbus.marshalBody("a(yy)", [[]]).toString("hex"), "00000000" + "00000000")
  // a variant: signature, then the value.
  assert.equal(dbus.marshalBody("v", [{ sig: "b", value: true }]).toString("hex"), "016200" + "00" + "01000000")
  assert.throws(() => dbus.marshalBody("ss", ["one"]))
  assert.throws(() => dbus.marshalBody("v", [{ sig: "ss", value: "x" }]))
})

test("messages round-trip", () => {
  const body = [
    "org.mpris.MediaPlayer2.Player",
    [
      ["Metadata", { sig: "a{sv}", value: [
        ["mpris:trackid", { sig: "o", value: "/org/mpris/MediaPlayer2/roon/track/t1" }],
        ["mpris:length", { sig: "x", value: 287000000 }],
        ["xesam:artist", { sig: "as", value: ["Ada Vale", "Marlow"] }],
        ["xesam:title", { sig: "s", value: "Příliš žluťoučký kůň" }],
      ] }],
      ["Volume", { sig: "d", value: 0.42 }],
      ["Shuffle", { sig: "b", value: false }],
      ["Track", { sig: "u", value: 7 }],
      ["Negative", { sig: "i", value: -5 }],
      ["Byte", { sig: "y", value: 255 }],
    ],
    [],
  ]
  const buf = dbus.encodeMessage({
    type: "signal", serial: 9, path: "/org/mpris/MediaPlayer2",
    interface: "org.freedesktop.DBus.Properties", member: "PropertiesChanged",
    signature: "sa{sv}as", body,
  })
  assert.equal(dbus.messageLength(buf), buf.length)
  assert.equal(dbus.messageLength(buf.subarray(0, 10)), 0)
  const msg = dbus.decodeMessage(buf)
  assert.equal(msg.type, "signal")
  assert.equal(msg.serial, 9)
  assert.equal(msg.path, "/org/mpris/MediaPlayer2")
  assert.equal(msg.member, "PropertiesChanged")
  assert.equal(msg.signature, "sa{sv}as")
  assert.equal(JSON.stringify(msg.body), JSON.stringify(body))
})

test("decodeMessage rejects truncated messages", () => {
  const buf = dbus.encodeMessage({ type: "call", serial: 1, path: "/", member: "Ping", signature: "s", body: ["x"] })
  assert.throws(() => dbus.decodeMessage(buf.subarray(0, buf.length - 2)))
})

test("socketPath and sessionBusPath", () => {
  assert.equal(dbus.socketPath("unix:path=/run/user/1000/bus"), "/run/user/1000/bus")
  assert.equal(dbus.socketPath("tcp:host=x;unix:path=/tmp/b%20us"), "/tmp/b us")
  assert.equal(dbus.socketPath("unix:abstract=/tmp/dbus-x,guid=1"), "\0/tmp/dbus-x")
  assert.equal(dbus.socketPath("tcp:host=x"), null)
  assert.equal(dbus.sessionBusPath({ XDG_RUNTIME_DIR: "/run/user/5" }), "/run/user/5/bus")
  assert.equal(dbus.sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/x" }), "/x")
})

// A fake bus daemon: accepts SASL EXTERNAL, answers Hello and RequestName,
// and hands every other message to `onMessage`.
function fakeBus(onMessage) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbus-test-"))
  const sock = path.join(dir, "bus")
  const conns = new Set()
  const server = net.createServer(c => {
    conns.add(c)
    c.on("close", () => conns.delete(c))
    c.on("end", () => c.end())
    let authed = false
    let buf = Buffer.alloc(0)
    let serial = 100
    const reply = (to, signature, body) => c.write(dbus.encodeMessage({
      type: "return", serial: ++serial, replySerial: to.serial, signature, body }))
    c.on("data", d => {
      if (!authed) {
        const t = d.toString("latin1")
        if (t.startsWith("\0AUTH EXTERNAL ")) c.write("OK 0123456789abcdef0123456789abcdef\r\n")
        if (!t.includes("BEGIN\r\n")) return
        // The client may send its first message in the same chunk as BEGIN.
        authed = true
        d = d.subarray(d.indexOf("BEGIN\r\n") + 7)
      }
      buf = Buffer.concat([buf, d])
      for (;;) {
        const n = dbus.messageLength(buf)
        if (!n || buf.length < n) break
        const msg = dbus.decodeMessage(buf.subarray(0, n))
        buf = buf.subarray(n)
        if (msg.member === "Hello") reply(msg, "s", [":1.42"])
        else if (msg.member === "RequestName" && msg.body[0].endsWith(".broken")) c.write(dbus.encodeMessage({
          type: "error", serial: ++serial, replySerial: msg.serial, errorName: "org.freedesktop.DBus.Error.AccessDenied",
          signature: "s", body: ["denied"] }))
        else if (msg.member === "RequestName") reply(msg, "u", [msg.body[0].endsWith(".taken") ? 3 : 1])
        else onMessage(msg, c, reply)
      }
    })
  })
  return new Promise(resolve => server.listen(sock, () => resolve({
    sock, conns, close: () => { for (const c of conns) c.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }) } })))
}

test("connect, own a name, answer a call, emit a signal", async () => {
  const seen = []
  const fake = await fakeBus(msg => seen.push(msg))
  const bus = await dbus.connect(fake.sock)
  assert.equal(bus.name, ":1.42")
  assert.equal(await bus.requestName("org.mpris.MediaPlayer2.roon"), true)
  assert.equal(await bus.requestName("org.mpris.MediaPlayer2.taken"), false)

  // An incoming call (fed to the connection as if the daemon sent it) is
  // emitted, and the reply goes back to its sender with its serial.
  const called = new Promise(resolve => bus.once("call", resolve))
  bus.onData(dbus.encodeMessage({ type: "call", serial: 77, sender: ":1.9", path: "/org/mpris/MediaPlayer2",
    interface: "org.freedesktop.DBus.Peer", member: "Ping" }))
  const call = await called
  assert.equal(call.member, "Ping")
  bus.reply(call, "", [])
  bus.signal("/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", "Seeked", "x", [5000000])
  await new Promise(r => setTimeout(r, 100))
  const ret = seen.find(m => m.type === "return")
  assert.equal(ret.replySerial, 77)
  assert.equal(ret.destination, ":1.9")
  const sig = seen.find(m => m.type === "signal")
  assert.equal(sig.member, "Seeked")
  assert.deepEqual([...sig.body], [5000000])
  bus.close()
  fake.close()
})

test("connect fails cleanly without a bus", async () => {
  await assert.rejects(dbus.connect(path.join(os.tmpdir(), "no-such-bus-" + process.pid)))
})

// Waits until the fake bus has no open connections (or fails after 2 s).
async function drained(fake) {
  for (let i = 0; i < 40 && fake.conns.size; i++) await new Promise(r => setTimeout(r, 50))
  assert.equal(fake.conns.size, 0, "connection left open")
}

test("connect rejects when the bus hangs up during authentication", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbus-test-"))
  const sock = path.join(dir, "bus")
  const server = net.createServer(c => c.once("data", () => c.destroy()))
  await new Promise(r => server.listen(sock, r))
  try {
    await assert.rejects(dbus.connect(sock), /during authentication/)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("connectOwning falls back to the next name", async () => {
  const fake = await fakeBus(() => {})
  const bus = await dbus.connectOwning(["org.mpris.MediaPlayer2.taken", "org.mpris.MediaPlayer2.roon"], fake.sock)
  assert.equal(bus.name, ":1.42")
  bus.close()
  await drained(fake)
  fake.close()
})

test("connectOwning closes the connection when no name is free", async () => {
  const fake = await fakeBus(() => {})
  await assert.rejects(dbus.connectOwning(["a.taken", "b.taken"], fake.sock), /could not own/)
  await drained(fake)
  fake.close()
})

test("connectOwning closes the connection when RequestName fails", async () => {
  const fake = await fakeBus(() => {})
  await assert.rejects(dbus.connectOwning(["a.broken", "b.roon"], fake.sock), /denied/)
  await drained(fake)
  fake.close()
})
