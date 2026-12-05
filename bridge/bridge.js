"use strict";

// roon-bridge: connects to a Roon Core as an extension and exposes a small
// HTTP API on 127.0.0.1 for the Omarchy shell plugin (io.github.makso-tm.roon).
//
//   GET  /events          newline-delimited JSON: a full "state" message on
//                         connect and on every change, "seek" ticks between
//   GET  /image/<key>?s=N album art as JPEG, cached in ~/.cache/roon-bridge
//   POST /command         {"op": ..., ...}, see handleCommand()
//
// Configuration (environment, see ~/.config/roon-bridge/env):
//   ROON_HOST (required), ROON_PORT (9330), BRIDGE_PORT (47811).
// The pairing token lives in $XDG_STATE_HOME/roon-bridge/config.json.

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const RoonApi = require("node-roon-api");
const RoonApiStatus = require("node-roon-api-status");
const RoonApiTransport = require("node-roon-api-transport");
const RoonApiImage = require("node-roon-api-image");

const ROON_HOST = process.env.ROON_HOST || "";
if (!ROON_HOST) {
  console.error("ROON_HOST is not set (see ~/.config/roon-bridge/env)");
  process.exit(2);
}
const ROON_PORT = parseInt(process.env.ROON_PORT || "9330", 10);
const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || "47811", 10);
const QUEUE_ITEMS = 6;
const MAX_TEXT = 300;
const MAX_BODY = 8 * 1024;
const MAX_CLIENTS = 16;
const CACHE_DIR = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "roon-bridge", "images");
const CACHE_MAX_FILES = 400;
const STATE_DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "roon-bridge");

// node-roon-api keeps its pairing token in ./config.json: keep it in the
// state directory, never next to the code.
fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
process.chdir(STATE_DIR);
fs.mkdirSync(CACHE_DIR, { recursive: true });

const quietLogger = { log: () => {} };

let core = null;          // set once Roon has authorized the extension
let transport = null;
let image = null;
let socketOpen = false;   // connected, maybe still waiting for authorization
let zones = {};           // zone_id -> zone, as Roon sends it
let queues = {};          // zone_id -> [queue items]
let queueSubs = {};       // zone_id -> true while subscribed

// ---------------------------------------------------------------- Roon ---

const roon = new RoonApi({
  extension_id: "com.makso.omarchy-roon",
  display_name: "Omarchy",
  display_version: "1.0.0",
  publisher: "Omarchy shell",
  email: "omarchy@localhost",
  website: "https://omarchy.org",
  log_level: "none",

  core_found(c) {
    core = c;
    transport = c.services.RoonApiTransport;
    image = c.services.RoonApiImage;
    zones = {};
    queues = {};
    queueSubs = {};
    status.set_status("Pripojené k Omarchy", false);
    console.log(`paired with core "${c.display_name}"`);
    transport.subscribe_zones(onZones);
    scheduleState();
  },

  core_lost(c) {
    console.log(`lost core "${c.display_name}"`);
    core = null;
    transport = null;
    image = null;
    zones = {};
    queues = {};
    queueSubs = {};
    scheduleState();
  },
});
roon.logger = quietLogger;

const status = new RoonApiStatus(roon);
roon.init_services({
  required_services: [RoonApiTransport, RoonApiImage],
  provided_services: [status],
});

let moo = null;
let reconnectTimer = null;

function connect() {
  reconnectTimer = null;
  let done = false;
  const retry = () => {
    if (done) return;
    done = true;
    moo = null;
    socketOpen = false;
    scheduleState();
    if (!reconnectTimer) reconnectTimer = setTimeout(connect, 5000);
  };
  console.log(`connecting to ${ROON_HOST}:${ROON_PORT}`);
  moo = roon.ws_connect({ host: ROON_HOST, port: ROON_PORT, onclose: retry, onerror: retry });
  const openHandler = moo.transport.onopen;
  moo.transport.onopen = () => {
    socketOpen = true;
    scheduleState();
    openHandler();
  };
}

function onZones(response, msg) {
  if (response === "Subscribed") {
    zones = {};
    (msg.zones || []).forEach(z => { zones[z.zone_id] = z; });
  } else if (response === "Changed") {
    // transport.subscribe_zones has already updated its own copy; mirror it.
    if (msg.zones_removed) msg.zones_removed.forEach(id => { delete zones[id]; delete queues[id]; delete queueSubs[id]; });
    if (msg.zones_added) msg.zones_added.forEach(z => { zones[z.zone_id] = z; });
    if (msg.zones_changed) msg.zones_changed.forEach(z => { zones[z.zone_id] = z; });
    if (msg.zones_seek_changed && !msg.zones_added && !msg.zones_changed && !msg.zones_removed) {
      msg.zones_seek_changed.forEach(s => {
        const z = zones[s.zone_id];
        if (z && z.now_playing) z.now_playing.seek_position = s.seek_position;
        broadcast({ type: "seek", zone: s.zone_id, seek: num(s.seek_position) });
      });
      return;
    }
    if (msg.zones_seek_changed) msg.zones_seek_changed.forEach(s => {
      const z = zones[s.zone_id];
      if (z && z.now_playing) z.now_playing.seek_position = s.seek_position;
    });
  } else {
    zones = {};
  }
  Object.keys(zones).forEach(subscribeQueue);
  scheduleState();
}

function subscribeQueue(zoneId) {
  if (queueSubs[zoneId] || !transport) return;
  queueSubs[zoneId] = true;
  transport.subscribe_queue(zoneId, QUEUE_ITEMS, (response, msg) => {
    if (!zones[zoneId]) return;
    if (response === "Subscribed") {
      queues[zoneId] = (msg.items || []).slice(0, QUEUE_ITEMS);
    } else if (response === "Changed") {
      let items = queues[zoneId] || [];
      (msg.changes || []).forEach(ch => {
        if (ch.operation === "remove") items.splice(ch.index, ch.count);
        else if (ch.operation === "insert") items.splice(ch.index, 0, ...(ch.items || []));
      });
      queues[zoneId] = items.slice(0, QUEUE_ITEMS);
    } else {
      delete queues[zoneId];
      delete queueSubs[zoneId];
    }
    scheduleState();
  });
}

// --------------------------------------------------------------- state ---

function text(v) {
  return typeof v === "string" ? v.slice(0, MAX_TEXT) : "";
}

function num(v) {
  return typeof v === "number" && isFinite(v) ? v : null;
}

function imageKey(v) {
  return typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : "";
}

function outputState(o) {
  const v = o.volume;
  return {
    id: text(o.output_id),
    name: text(o.display_name),
    volume: v ? {
      type: text(v.type),
      min: num(v.min),
      max: num(v.max),
      value: num(v.value),
      step: num(v.step) || 1,
      muted: !!v.is_muted,
    } : null,
    canGroupWith: Array.isArray(o.can_group_with_output_ids) ? o.can_group_with_output_ids.map(text) : [],
  };
}

function zoneState(z) {
  const np = z.now_playing;
  const s = z.settings || {};
  return {
    id: text(z.zone_id),
    name: text(z.display_name),
    state: text(z.state),
    canPlay: !!z.is_play_allowed,
    canPause: !!z.is_pause_allowed,
    canPrevious: !!z.is_previous_allowed,
    canNext: !!z.is_next_allowed,
    canSeek: !!z.is_seek_allowed,
    shuffle: !!s.shuffle,
    loop: text(s.loop) || "disabled",
    radio: !!s.auto_radio,
    nowPlaying: np ? {
      title: text(np.three_line && np.three_line.line1),
      artist: text(np.three_line && np.three_line.line2),
      album: text(np.three_line && np.three_line.line3),
      length: num(np.length),
      seek: num(np.seek_position),
      image: imageKey(np.image_key),
    } : null,
    outputs: (z.outputs || []).map(outputState),
    queue: (queues[z.zone_id] || []).map(q => ({
      title: text(q.three_line && q.three_line.line1),
      artist: text(q.three_line && q.three_line.line2),
      length: num(q.length),
    })),
  };
}

function snapshot() {
  return {
    type: "state",
    host: ROON_HOST,
    connected: socketOpen,
    paired: !!core,
    core: core ? text(core.display_name) : "",
    zones: Object.values(zones)
      .map(zoneState)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// --------------------------------------------------------------- events ---

const clients = new Set();
let stateTimer = null;

function scheduleState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    broadcast(snapshot());
  }, 60);
}

function broadcast(message) {
  const line = JSON.stringify(message) + "\n";
  for (const res of clients) res.write(line);
}

// ------------------------------------------------------------- commands ---

function zoneById(id) {
  return typeof id === "string" && zones[id] ? zones[id] : null;
}

function outputById(id) {
  if (typeof id !== "string") return null;
  for (const z of Object.values(zones))
    for (const o of z.outputs || []) if (o.output_id === id) return o;
  return null;
}

function handleCommand(cmd, done) {
  if (!transport) return done(503, "not connected to Roon");
  const finish = err => done(err ? 502 : 200, err || "ok");

  switch (cmd.op) {
    case "control": {
      const z = zoneById(cmd.zone);
      if (!z || !["play", "pause", "playpause", "stop", "previous", "next"].includes(cmd.control)) return done(400, "bad control");
      return transport.control(z, cmd.control, finish);
    }
    case "seek": {
      const z = zoneById(cmd.zone);
      if (!z || typeof cmd.seconds !== "number" || !isFinite(cmd.seconds) || cmd.seconds < 0) return done(400, "bad seek");
      return transport.seek(z, "absolute", Math.round(cmd.seconds), finish);
    }
    case "volume": {
      const o = outputById(cmd.output);
      if (!o || !o.volume || !["absolute", "relative", "relative_step"].includes(cmd.how)
          || typeof cmd.value !== "number" || !isFinite(cmd.value)) return done(400, "bad volume");
      let value = cmd.value;
      if (cmd.how === "absolute") value = Math.max(o.volume.min, Math.min(o.volume.max, value));
      return transport.change_volume(o, cmd.how, value, finish);
    }
    case "mute": {
      const o = outputById(cmd.output);
      if (!o || typeof cmd.mute !== "boolean") return done(400, "bad mute");
      return transport.mute(o, cmd.mute ? "mute" : "unmute", finish);
    }
    case "settings": {
      const z = zoneById(cmd.zone);
      if (!z) return done(400, "bad zone");
      const s = {};
      if (typeof cmd.shuffle === "boolean") s.shuffle = cmd.shuffle;
      if (typeof cmd.radio === "boolean") s.auto_radio = cmd.radio;
      if (["disabled", "loop", "loop_one", "next"].includes(cmd.loop)) s.loop = cmd.loop;
      if (!Object.keys(s).length) return done(400, "no settings");
      return transport.change_settings(z, s, finish);
    }
    case "transfer": {
      const from = zoneById(cmd.from), to = zoneById(cmd.to);
      if (!from || !to || from === to) return done(400, "bad transfer");
      return transport.transfer_zone(from, to, finish);
    }
    case "group":
    case "ungroup": {
      if (!Array.isArray(cmd.outputs) || cmd.outputs.length < 1 || cmd.outputs.length > 32) return done(400, "bad outputs");
      const outs = cmd.outputs.map(outputById);
      if (outs.some(o => !o)) return done(400, "unknown output");
      if (cmd.op === "group" && outs.length < 2) return done(400, "need two outputs");
      return cmd.op === "group" ? transport.group_outputs(outs, finish) : transport.ungroup_outputs(outs, finish);
    }
    default:
      return done(400, "unknown op");
  }
}

// --------------------------------------------------------------- images ---

function pruneCache() {
  fs.readdir(CACHE_DIR, (err, names) => {
    if (err || names.length <= CACHE_MAX_FILES) return;
    const files = names.map(n => {
      const p = path.join(CACHE_DIR, n);
      try { return { p, t: fs.statSync(p).mtimeMs }; } catch (e) { return null; }
    }).filter(Boolean).sort((a, b) => a.t - b.t);
    files.slice(0, files.length - CACHE_MAX_FILES).forEach(f => fs.unlink(f.p, () => {}));
  });
}

function serveImage(key, size, res) {
  const file = path.join(CACHE_DIR, `${key}_${size}.jpg`);
  fs.readFile(file, (err, data) => {
    if (!err) return sendImage(res, data);
    if (!image) return send(res, 503, "not connected to Roon");
    image.get_image(key, { scale: "fill", width: size, height: size, format: "image/jpeg" }, (e, type, body) => {
      if (e || !body) return send(res, 404, "no image");
      fs.writeFile(file, body, () => pruneCache());
      sendImage(res, body);
    });
  });
}

function sendImage(res, data) {
  res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=86400", "Content-Length": data.length });
  res.end(data);
}

// ----------------------------------------------------------------- http ---

function send(res, code, message) {
  res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(message + "\n");
}

const allowedHosts = new Set([`127.0.0.1:${BRIDGE_PORT}`, `localhost:${BRIDGE_PORT}`]);

const server = http.createServer((req, res) => {
  // Only local, non-browser clients: a web page could otherwise reach this
  // through DNS rebinding or a cross-site POST.
  if (!allowedHosts.has(req.headers.host || "") || req.headers.origin) return send(res, 403, "forbidden");

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/events") {
    if (clients.size >= MAX_CLIENTS) return send(res, 503, "too many clients");
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" });
    res.write(JSON.stringify(snapshot()) + "\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  if (req.method === "GET" && url.pathname === "/state") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(snapshot(), null, 2) + "\n");
  }

  const img = url.pathname.match(/^\/image\/([A-Za-z0-9_-]{1,128})$/);
  if (req.method === "GET" && img) {
    const size = Math.max(32, Math.min(512, parseInt(url.searchParams.get("s") || "256", 10) || 256));
    return serveImage(img[1], size, res);
  }

  if (req.method === "POST" && url.pathname === "/command") {
    let body = "";
    let tooBig = false;
    req.on("data", chunk => {
      body += chunk;
      if (body.length > MAX_BODY) { tooBig = true; req.destroy(); }
    });
    req.on("end", () => {
      if (tooBig) return;
      let cmd;
      try { cmd = JSON.parse(body); } catch (e) { return send(res, 400, "bad json"); }
      if (!cmd || typeof cmd !== "object") return send(res, 400, "bad command");
      handleCommand(cmd, (code, message) => send(res, code, message));
    });
    return;
  }

  send(res, 404, "not found");
});

server.listen(BRIDGE_PORT, "127.0.0.1", () => {
  console.log(`listening on 127.0.0.1:${BRIDGE_PORT}`);
  connect();
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
