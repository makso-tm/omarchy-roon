// A small D-Bus client: enough to own a name on the session bus, answer
// method calls and emit signals. It speaks the wire protocol directly over the
// bus socket (SASL EXTERNAL, little-endian messages), so the bridge needs no
// D-Bus library.
//
// Values by type code:
//   y n q i u d      number          b            boolean
//   x t              number (or BigInt when marshalling)
//   s o g            string          v            { sig, value }
//   a<T>             array           a{KV}        array of [key, value] pairs
//                                                 (an object is accepted too)
//   (...)            array of the struct's fields
"use strict";

const net = require("net");
const EventEmitter = require("events");

const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_DEPTH = 32;

// ------------------------------------------------------------ signatures ---

// The end index of the single complete type starting at `i`.
function typeEnd(sig, i) {
  const c = sig[i];
  if (c === undefined) throw new Error("signature ends early");
  if ("ybnqiuxtdsogvh".includes(c)) return i + 1;
  if (c === "a") return typeEnd(sig, i + 1);
  if (c === "(" || c === "{") {
    const close = c === "(" ? ")" : "}";
    let j = i + 1;
    if (sig[j] === close) throw new Error("empty struct");
    while (sig[j] !== close) j = typeEnd(sig, j);
    return j + 1;
  }
  throw new Error(`bad type code ${JSON.stringify(c)}`);
}

// Splits a signature into its single complete types.
function splitSignature(sig) {
  const out = [];
  for (let i = 0; i < sig.length; ) {
    const end = typeEnd(sig, i);
    out.push(sig.slice(i, end));
    i = end;
  }
  return out;
}

function alignment(type) {
  switch (type[0]) {
    case "y": case "g": case "v": return 1;
    case "n": case "q": return 2;
    case "x": case "t": case "d": case "(": case "{": return 8;
    default: return 4;
  }
}

// ---------------------------------------------------------------- writer ---

class Writer {
  constructor() { this.buf = Buffer.alloc(256); this.len = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    const next = Buffer.alloc(Math.max(this.buf.length * 2, this.len + n));
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
  align(n) {
    const pad = (n - (this.len % n)) % n;
    this.ensure(pad);
    this.buf.fill(0, this.len, this.len + pad);
    this.len += pad;
  }
  bytes(b) { this.ensure(b.length); b.copy(this.buf, this.len); this.len += b.length; }
  u8(v) { this.ensure(1); this.buf.writeUInt8(v, this.len); this.len += 1; }
  u32(v) { this.align(4); this.ensure(4); this.buf.writeUInt32LE(v, this.len); this.len += 4; }
  result() { return this.buf.subarray(0, this.len); }
}

function marshal(w, type, value, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error("nesting too deep");
  switch (type[0]) {
    case "y": w.u8(value & 0xff); return;
    case "b": w.u32(value ? 1 : 0); return;
    case "n": w.align(2); w.ensure(2); w.buf.writeInt16LE(value, w.len); w.len += 2; return;
    case "q": w.align(2); w.ensure(2); w.buf.writeUInt16LE(value, w.len); w.len += 2; return;
    case "i": w.align(4); w.ensure(4); w.buf.writeInt32LE(value, w.len); w.len += 4; return;
    case "u": w.u32(value); return;
    case "x": w.align(8); w.ensure(8); w.buf.writeBigInt64LE(BigInt(Math.trunc(Number(value))), w.len); w.len += 8; return;
    case "t": w.align(8); w.ensure(8); w.buf.writeBigUInt64LE(BigInt(Math.trunc(Number(value))), w.len); w.len += 8; return;
    case "d": w.align(8); w.ensure(8); w.buf.writeDoubleLE(value, w.len); w.len += 8; return;
    case "s": case "o": {
      const b = Buffer.from(String(value), "utf8");
      w.u32(b.length); w.bytes(b); w.u8(0); return;
    }
    case "g": {
      const b = Buffer.from(String(value), "ascii");
      if (b.length > 255) throw new Error("signature too long");
      w.u8(b.length); w.bytes(b); w.u8(0); return;
    }
    case "v": {
      if (splitSignature(value.sig).length !== 1) throw new Error("variant holds one type");
      marshal(w, "g", value.sig, depth + 1);
      marshal(w, value.sig, value.value, depth + 1);
      return;
    }
    case "a": {
      const elem = type.slice(1);
      let items = value;
      if (elem[0] === "{" && !Array.isArray(value)) items = Object.entries(value);
      w.u32(0);
      const lenAt = w.len - 4;
      w.align(alignment(elem));
      const start = w.len;
      for (const item of items) marshal(w, elem, item, depth + 1);
      w.buf.writeUInt32LE(w.len - start, lenAt);
      return;
    }
    case "(": case "{": {
      w.align(8);
      const fields = splitSignature(type.slice(1, -1));
      if (!Array.isArray(value) || value.length !== fields.length) throw new Error(`struct ${type} needs ${fields.length} fields`);
      fields.forEach((f, i) => marshal(w, f, value[i], depth + 1));
      return;
    }
    default:
      throw new Error(`cannot marshal ${type}`);
  }
}

// Marshals `values` by `sig` into a fresh buffer that starts 8-aligned.
function marshalBody(sig, values) {
  const w = new Writer();
  const types = splitSignature(sig || "");
  if (types.length !== (values || []).length) throw new Error(`signature ${sig} needs ${types.length} values`);
  types.forEach((t, i) => marshal(w, t, values[i]));
  return w.result();
}

// ---------------------------------------------------------------- reader ---

class Reader {
  constructor(buf, le, offset) { this.buf = buf; this.le = le; this.pos = offset || 0; this.base = offset || 0; }
  align(n) { this.pos += (n - ((this.pos - this.base) % n)) % n; }
  need(n) { if (this.pos + n > this.buf.length) throw new Error("message too short"); }
  u8() { this.need(1); return this.buf[this.pos++]; }
  u32() {
    this.align(4); this.need(4);
    const v = this.le ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos);
    this.pos += 4; return v;
  }
}

function unmarshal(r, type, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error("nesting too deep");
  const le = r.le;
  switch (type[0]) {
    case "y": return r.u8();
    case "b": return r.u32() !== 0;
    case "n": { r.align(2); r.need(2); const v = le ? r.buf.readInt16LE(r.pos) : r.buf.readInt16BE(r.pos); r.pos += 2; return v; }
    case "q": { r.align(2); r.need(2); const v = le ? r.buf.readUInt16LE(r.pos) : r.buf.readUInt16BE(r.pos); r.pos += 2; return v; }
    case "i": { r.align(4); r.need(4); const v = le ? r.buf.readInt32LE(r.pos) : r.buf.readInt32BE(r.pos); r.pos += 4; return v; }
    case "u": case "h": return r.u32();
    case "x": { r.align(8); r.need(8); const v = le ? r.buf.readBigInt64LE(r.pos) : r.buf.readBigInt64BE(r.pos); r.pos += 8; return Number(v); }
    case "t": { r.align(8); r.need(8); const v = le ? r.buf.readBigUInt64LE(r.pos) : r.buf.readBigUInt64BE(r.pos); r.pos += 8; return Number(v); }
    case "d": { r.align(8); r.need(8); const v = le ? r.buf.readDoubleLE(r.pos) : r.buf.readDoubleBE(r.pos); r.pos += 8; return v; }
    case "s": case "o": {
      const n = r.u32(); r.need(n + 1);
      const s = r.buf.toString("utf8", r.pos, r.pos + n); r.pos += n + 1; return s;
    }
    case "g": {
      const n = r.u8(); r.need(n + 1);
      const s = r.buf.toString("ascii", r.pos, r.pos + n); r.pos += n + 1; return s;
    }
    case "v": {
      const sig = unmarshal(r, "g", depth + 1);
      if (splitSignature(sig).length !== 1) throw new Error("bad variant signature");
      return { sig, value: unmarshal(r, sig, depth + 1) };
    }
    case "a": {
      const elem = type.slice(1);
      const n = r.u32();
      if (n > MAX_MESSAGE) throw new Error("array too long");
      r.align(alignment(elem));
      const end = r.pos + n;
      r.need(n);
      const out = [];
      while (r.pos < end) out.push(unmarshal(r, elem, depth + 1));
      if (r.pos !== end) throw new Error("array length mismatch");
      return out;
    }
    case "(": case "{": {
      r.align(8);
      return splitSignature(type.slice(1, -1)).map(f => unmarshal(r, f, depth + 1));
    }
    default:
      throw new Error(`cannot unmarshal ${type}`);
  }
}

// --------------------------------------------------------------- messages ---

const TYPE = { call: 1, return: 2, error: 3, signal: 4 };
const FIELD = { path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8 };
const FIELD_SIG = { 1: "o", 2: "s", 3: "s", 4: "s", 5: "u", 6: "s", 7: "s", 8: "g" };
const FIELD_NAME = Object.fromEntries(Object.entries(FIELD).map(([k, v]) => [v, k]));
const NO_REPLY_EXPECTED = 1;

// msg: { type, serial, flags, path, interface, member, errorName, replySerial,
//        destination, signature, body: [values] }
function encodeMessage(msg) {
  const body = marshalBody(msg.signature || "", msg.body || []);
  const fields = [];
  for (const [name, code] of Object.entries(FIELD)) {
    if (msg[name] === undefined || msg[name] === "") continue;
    fields.push([code, { sig: FIELD_SIG[code], value: msg[name] }]);
  }
  const w = new Writer();
  w.u8(0x6c);                     // 'l': little-endian
  w.u8(TYPE[msg.type] || msg.type);
  w.u8(msg.flags || 0);
  w.u8(1);                        // protocol version
  w.u32(body.length);
  w.u32(msg.serial);
  marshal(w, "a(yv)", fields);
  w.align(8);
  w.bytes(body);
  return w.result();
}

// The total length of the message at the start of `buf`, or 0 if more bytes
// are needed to tell.
function messageLength(buf) {
  if (buf.length < 16) return 0;
  const le = buf[0] === 0x6c;
  if (!le && buf[0] !== 0x42) throw new Error("bad endianness");
  const bodyLen = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
  const fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12);
  const headerLen = 16 + fieldsLen + ((8 - ((16 + fieldsLen) % 8)) % 8);
  const total = headerLen + bodyLen;
  if (total > MAX_MESSAGE) throw new Error("message too large");
  return total;
}

function decodeMessage(buf) {
  const le = buf[0] === 0x6c;
  const r = new Reader(buf, le, 0);
  r.pos = 1;
  const typeCode = r.u8();
  const flags = r.u8();
  r.u8();                           // version
  const bodyLen = r.u32();
  const serial = r.u32();
  const fields = unmarshal(r, "a(yv)");
  r.align(8);
  const msg = { type: Object.keys(TYPE).find(k => TYPE[k] === typeCode) || typeCode, flags, serial, body: [] };
  for (const [code, v] of fields) if (FIELD_NAME[code]) msg[FIELD_NAME[code]] = v.value;
  const bodyStart = r.pos;
  if (bodyStart + bodyLen > buf.length) throw new Error("message too short");
  if (msg.signature) {
    const br = new Reader(buf.subarray(0, bodyStart + bodyLen), le, bodyStart);
    msg.body = splitSignature(msg.signature).map(t => unmarshal(br, t));
  }
  return msg;
}

// ------------------------------------------------------------ connection ---

function socketPath(address) {
  for (const part of String(address || "").split(";")) {
    const m = /^unix:(.*)$/.exec(part);
    if (!m) continue;
    const kv = Object.fromEntries(m[1].split(",").map(p => p.split("=").map(decodeURIComponent)));
    if (kv.path) return kv.path;
    if (kv.abstract) return "\0" + kv.abstract;
  }
  return null;
}

function sessionBusPath(env = process.env) {
  if (env.DBUS_SESSION_BUS_ADDRESS) return socketPath(env.DBUS_SESSION_BUS_ADDRESS);
  const runtime = env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : "");
  return runtime ? `${runtime}/bus` : null;
}

// Emits "call" (msg) for incoming method calls and "close" when the
// connection ends. Use connect() to create one.
class Bus extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.serial = 0;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.name = "";
    socket.on("data", d => this.onData(d));
    socket.on("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("connection closed"));
      this.pending.clear();
      this.emit("close");
    });
    socket.on("error", () => {});
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    try {
      for (;;) {
        const n = messageLength(this.buf);
        if (!n || this.buf.length < n) return;
        const msg = decodeMessage(this.buf.subarray(0, n));
        this.buf = this.buf.subarray(n);
        this.dispatch(msg);
      }
    } catch (e) {
      this.socket.destroy(e);
    }
  }

  dispatch(msg) {
    if ((msg.type === "return" || msg.type === "error") && this.pending.has(msg.replySerial)) {
      const p = this.pending.get(msg.replySerial);
      this.pending.delete(msg.replySerial);
      if (msg.type === "error") p.reject(Object.assign(new Error(String(msg.body[0] || msg.errorName)), { name: msg.errorName }));
      else p.resolve(msg.body);
    } else if (msg.type === "call") {
      this.emit("call", msg);
    }
  }

  send(msg) {
    msg.serial = ++this.serial;
    this.socket.write(encodeMessage(msg));
    return msg.serial;
  }

  call(msg) {
    return new Promise((resolve, reject) => {
      const serial = this.send(Object.assign({ type: "call" }, msg));
      this.pending.set(serial, { resolve, reject });
    });
  }

  reply(to, signature, body) {
    if (to.flags & NO_REPLY_EXPECTED) return;
    this.send({ type: "return", replySerial: to.serial, destination: to.sender, signature, body });
  }

  error(to, errorName, message) {
    if (to.flags & NO_REPLY_EXPECTED) return;
    this.send({ type: "error", replySerial: to.serial, destination: to.sender, errorName, signature: "s", body: [message || errorName] });
  }

  signal(path, iface, member, signature, body) {
    this.send({ type: "signal", path, interface: iface, member, signature, body });
  }

  // Asks for `name`; resolves to true if this connection is now its owner.
  async requestName(name) {
    const [result] = await this.call({
      destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus", member: "RequestName", signature: "su", body: [name, 4],  // DO_NOT_QUEUE
    });
    return result === 1 || result === 4;  // primary owner, or already owner
  }

  // Closes the connection right away; emits "close".
  close() { this.socket.destroy(); }
}

// Connects to the bus at `path` (default: the session bus), authenticates and
// says Hello. Resolves to a Bus.
function connect(path = sessionBusPath()) {
  return new Promise((resolve, reject) => {
    if (!path) return reject(new Error("no session bus address"));
    const socket = net.createConnection(path);
    let auth = "";
    let done = false;
    const fail = err => { if (!done) { done = true; socket.destroy(); reject(err); } };
    const closed = () => fail(new Error("bus closed the connection during authentication"));
    socket.once("error", fail);
    socket.once("close", closed);
    socket.setTimeout(5000, () => fail(new Error("bus connection timed out")));
    socket.on("connect", () => {
      const uid = String(process.getuid ? process.getuid() : 0);
      socket.write("\0AUTH EXTERNAL " + Buffer.from(uid, "ascii").toString("hex") + "\r\n");
    });
    const onAuth = d => {
      auth += d.toString("latin1");
      if (auth.length > 512) return fail(new Error("bad auth reply"));
      if (!auth.includes("\r\n")) return;
      socket.removeListener("data", onAuth);
      if (!auth.startsWith("OK ")) return fail(new Error("bus refused authentication"));
      socket.write("BEGIN\r\n");
      socket.setTimeout(0);
      const bus = new Bus(socket);
      bus.call({ destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus",
                 interface: "org.freedesktop.DBus", member: "Hello" })
        .then(([name]) => { bus.name = name; done = true; socket.removeListener("error", fail); socket.removeListener("close", closed); resolve(bus); })
        .catch(fail);
    };
    socket.on("data", onAuth);
  });
}

// Connects and owns the first name in `names` it can get. Resolves to the
// Bus; if no name is free, or the bus answers with an error, the connection
// is closed and the promise rejects.
async function connectOwning(names, path) {
  const bus = await connect(path);
  try {
    for (const name of names) if (await bus.requestName(name)) return bus;
    throw new Error("could not own any of " + names.join(", "));
  } catch (e) {
    bus.close();
    throw e;
  }
}

module.exports = {
  connect, connectOwning, sessionBusPath, socketPath, Bus,
  splitSignature, marshalBody, encodeMessage, decodeMessage, messageLength,
  NO_REPLY_EXPECTED,
};
