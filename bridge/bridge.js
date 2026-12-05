"use strict";

// roon-bridge: connects to a Roon Core as an extension and exposes a small
// HTTP API on 127.0.0.1 for the Omarchy shell plugin (io.github.makso-tm.roon).
//
//   GET  /events          newline-delimited JSON: a full "state" message on
//                         connect and on every change, "seek" ticks between
//   GET  /image/<key>?s=N album art as JPEG, cached in ~/.cache/roon-bridge
//   POST /command         {"op": ..., ...}, see handleCommand()
//   POST /config          {"host": "" | "<address>", "port": 9330}
//   POST /browse          library search and browsing, see handleBrowse()
//
// Finding the Roon Core: by default the bridge searches the local network
// (Roon's own discovery). A fixed address is used instead when one is saved
// through POST /config (the widget's "Roon Core" settings) in
// $XDG_CONFIG_HOME/roon-bridge/settings.json, or, while nothing is saved,
// when ROON_HOST (and ROON_PORT) is set in ~/.config/roon-bridge/env.
// BRIDGE_PORT (47811) is also read from that file.
// The pairing token lives in $XDG_STATE_HOME/roon-bridge/config.json.

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const RoonApi = require("node-roon-api");
const RoonApiStatus = require("node-roon-api-status");
const RoonApiTransport = require("node-roon-api-transport");
const RoonApiImage = require("node-roon-api-image");
const RoonApiBrowse = require("node-roon-api-browse");
const dbus = require("./dbus");
const { MprisPlayer } = require("./mpris");

const DEFAULT_ROON_PORT = 9330;
const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || "47811", 10);
const QUEUE_ITEMS = 6;
const MAX_TEXT = 300;
const MAX_BODY = 8 * 1024;
const MAX_CLIENTS = 16;
const CACHE_DIR = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "roon-bridge", "images");
const CACHE_MAX_FILES = 400;
const STATE_DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "roon-bridge");
const CONFIG_DIR = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "roon-bridge");
const SETTINGS_FILE = path.join(CONFIG_DIR, "settings.json");
const MPRIS_ENABLED = process.env.BRIDGE_MPRIS !== "0";
const MPRIS_NAME = "org.mpris.MediaPlayer2.roon";

// ------------------------------------------------------------ settings ---

// Host names and IPv4 addresses; nothing that could change the URL's shape.
const HOST_RE = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

function validHost(h) { return h === "" || (typeof h === "string" && HOST_RE.test(h)); }
function validPort(p) { return Number.isInteger(p) && p >= 1 && p <= 65535; }

// The saved choice wins; with none saved, the env file gives a default;
// with neither, the bridge searches the network.
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    const host = typeof saved.host === "string" ? saved.host.trim() : "";
    const port = saved.port === undefined ? DEFAULT_ROON_PORT : saved.port;
    if (validHost(host) && validPort(port)) return { host, port, source: "settings" };
    console.error(`ignoring invalid ${SETTINGS_FILE}`);
  } catch (e) {
    if (e.code !== "ENOENT") console.error(`ignoring unreadable ${SETTINGS_FILE}`);
  }
  const envHost = (process.env.ROON_HOST || "").trim();
  const envPort = parseInt(process.env.ROON_PORT || String(DEFAULT_ROON_PORT), 10);
  if (envHost && validHost(envHost) && validPort(envPort)) return { host: envHost, port: envPort, source: "env" };
  return { host: "", port: DEFAULT_ROON_PORT, source: "default" };
}

function saveSettings(host, port) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const tmp = SETTINGS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ host, port }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, SETTINGS_FILE);
}

let settings = loadSettings();

// node-roon-api keeps its pairing token in ./config.json: keep it in the
// state directory, never next to the code.
fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
process.chdir(STATE_DIR);
fs.mkdirSync(CACHE_DIR, { recursive: true });

const quietLogger = { log: () => {} };

let core = null;          // set once Roon has authorized the extension
let transport = null;
let image = null;
let browse = null;
let openSockets = 0;      // open Core connections, maybe still waiting for authorization
let coreHost = "";        // address of the paired Core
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
    // One Core at a time; a second one found on the network is left alone.
    if (core && core.core_id !== c.core_id) {
      console.log(`ignoring another core "${c.display_name}"`);
      return;
    }
    core = c;
    coreHost = c.moo && c.moo.transport ? String(c.moo.transport.host || "") : "";
    transport = c.services.RoonApiTransport;
    image = c.services.RoonApiImage;
    browse = c.services.RoonApiBrowse;
    zones = {};
    queues = {};
    queueSubs = {};
    status.set_status("Pripojené k Omarchy", false);
    console.log(`paired with core "${c.display_name}"`);
    transport.subscribe_zones(onZones);
    scheduleState();
  },

  core_lost(c) {
    if (!core || core.core_id !== c.core_id) return;
    console.log(`lost core "${c.display_name}"`);
    core = null;
    coreHost = "";
    transport = null;
    image = null;
    browse = null;
    zones = {};
    queues = {};
    queueSubs = {};
    scheduleState();
  },
});
roon.logger = quietLogger;

const status = new RoonApiStatus(roon);
roon.init_services({
  required_services: [RoonApiTransport, RoonApiImage, RoonApiBrowse],
  provided_services: [status],
});

// Every connection, found by discovery or made to a fixed address, passes
// through here, so the state can tell "connected, waiting for authorization"
// from "nothing reached yet".
const baseWsConnect = RoonApi.prototype.ws_connect;
roon.ws_connect = function(opts) {
  let opened = false;
  const userClose = opts.onclose;
  const m = baseWsConnect.call(roon, Object.assign({}, opts, {
    onclose: () => {
      if (opened) { opened = false; openSockets--; scheduleState(); }
      if (userClose) userClose();
    },
  }));
  const onopen = m.transport.onopen;
  m.transport.onopen = () => {
    opened = true;
    openSockets++;
    scheduleState();
    onopen();
  };
  return m;
};

let generation = 0;       // bumped on every switch, so stale retries stop
let manualMoo = null;
let reconnectTimer = null;
let discovering = false;

function connectTo(host, port, gen) {
  reconnectTimer = null;
  if (gen !== generation) return;
  let done = false;
  const retry = () => {
    if (done) return;
    done = true;
    manualMoo = null;
    if (gen !== generation) return;
    scheduleState();
    if (!reconnectTimer) reconnectTimer = setTimeout(() => connectTo(host, port, gen), 5000);
  };
  console.log(`connecting to ${host}:${port}`);
  manualMoo = roon.ws_connect({ host, port, onclose: retry, onerror: retry });
}

function startConnections() {
  const gen = generation;
  if (settings.host) {
    connectTo(settings.host, settings.port, gen);
  } else {
    console.log("searching the network for a Roon Core");
    discovering = true;
    roon.start_discovery();
  }
  scheduleState();
}

function stopConnections() {
  generation++;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (discovering) {
    roon.stop_discovery();
    roon.disconnect_all();
    discovering = false;
  }
  if (manualMoo && manualMoo.transport) manualMoo.transport.close();
  manualMoo = null;
}

function applySettings(host, port) {
  saveSettings(host, port);
  settings = loadSettings();
  console.log(settings.host ? `core address set to ${settings.host}:${settings.port}` : "core address cleared; searching");
  stopConnections();
  startConnections();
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
      const followed = followedZone();
      msg.zones_seek_changed.forEach(s => {
        const z = zones[s.zone_id];
        if (z && z.now_playing) z.now_playing.seek_position = s.seek_position;
        broadcast({ type: "seek", zone: s.zone_id, seek: num(s.seek_position) });
        if (mpris && followed === z && num(s.seek_position) !== null) mpris.updateSeek(s.seek_position);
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
    mode: settings.host ? "manual" : "auto",
    configuredHost: settings.host,
    configuredPort: settings.port,
    host: coreHost || settings.host,
    connected: openSockets > 0,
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
    updateMpris();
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
  if (cmd.op === "follow") {
    // The widget says which zone it shows; the MPRIS player follows it.
    if (typeof cmd.zone !== "string" || cmd.zone.length > 128) return done(400, "bad zone");
    followZoneId = cmd.zone;
    updateMpris();
    return done(200, "ok");
  }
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

// ---------------------------------------------------------------- mpris ---

// An MPRIS player on the session bus, so media keys control the zone the
// widget shows (BRIDGE_MPRIS=0 turns it off).
let mpris = null;
let followZoneId = "";      // set by the widget through {"op": "follow"}
let mprisRetry = null;

// The widget's zone, else a playing one, else the first (by name).
function followedZone() {
  if (zones[followZoneId]) return zones[followZoneId];
  const all = Object.values(zones).sort((a, b) => text(a.display_name).localeCompare(text(b.display_name)));
  return all.find(z => z.state === "playing") || all[0] || null;
}

function updateMpris() {
  if (!mpris) return;
  const z = followedZone();
  mpris.update(z ? zoneState(z) : null);
}

const mprisActions = {
  control(id, what) { const z = zoneById(id); if (transport && z) transport.control(z, what, () => {}); },
  seek(id, seconds) { const z = zoneById(id); if (transport && z) transport.seek(z, "absolute", Math.round(seconds), () => {}); },
  settings(id, s) { const z = zoneById(id); if (transport && z) transport.change_settings(z, s, () => {}); },
  volume(id, level) {
    const z = zoneById(id);
    if (!transport || !z) return;
    for (const o of z.outputs || []) {
      const v = o.volume;
      if (!v || typeof v.min !== "number" || typeof v.max !== "number" || v.max <= v.min) continue;
      const step = v.step || 1;
      const value = Math.max(v.min, Math.min(v.max, v.min + Math.round(level * (v.max - v.min) / step) * step));
      transport.change_volume(o, "absolute", value, () => {});
    }
  },
};

function startMpris() {
  clearTimeout(mprisRetry);
  dbus.connect().then(async bus => {
    const owned = await bus.requestName(MPRIS_NAME)
      || await bus.requestName(`${MPRIS_NAME}.instance${process.pid}`);
    if (!owned) throw new Error("could not own an MPRIS name");
    mpris = new MprisPlayer(bus, mprisActions, key => `http://127.0.0.1:${BRIDGE_PORT}/image/${key}?s=512`);
    console.log("MPRIS player on the session bus");
    updateMpris();
    bus.on("close", () => {
      mpris = null;
      console.log("session bus closed; MPRIS retry in 10 s");
      mprisRetry = setTimeout(startMpris, 10000);
    });
  }).catch(e => {
    console.log(`MPRIS unavailable (${e.message}); retry in 30 s`);
    mprisRetry = setTimeout(startMpris, 30000);
  });
}

// --------------------------------------------------------------- browse ---

// Roon keeps the browse position on the Core, one stack per hierarchy. The
// widget searches ("search" hierarchy) and drills into results from there.
const HIERARCHY = "search";
const PAGE = 100;
const ITEM_HINTS = ["action", "action_list", "list", "header"];

// Roon marks links in browse text as [[id|label]]; keep the label.
function browseText(v) {
  return text(v).replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1");
}

function browseItem(i) {
  return {
    title: browseText(i.title),
    subtitle: browseText(i.subtitle),
    image: imageKey(i.image_key),
    itemKey: typeof i.item_key === "string" && i.item_key.length <= 512 ? i.item_key : "",
    hint: ITEM_HINTS.includes(i.hint) ? i.hint : "",
  };
}

function browseList(l) {
  l = l || {};
  return {
    title: browseText(l.title),
    subtitle: browseText(l.subtitle),
    level: num(l.level) || 0,
    count: num(l.count) || 0,
    hint: l.hint === "action_list" ? "action_list" : "",
  };
}

// The browse session is shared state on the Core: run one request at a time.
let browseQueue = Promise.resolve();
function serialized(fn) {
  const run = browseQueue.then(() => new Promise(resolve => fn(resolve)));
  browseQueue = run.catch(() => {});
  return run;
}

function loadPage(offset, done) {
  browse.load({ hierarchy: HIERARCHY, offset, count: PAGE }, (err, body) => {
    if (err || !body) return done(502, { error: String(err || "load failed") });
    done(200, {
      type: "list",
      list: browseList(body.list),
      offset: num(body.offset) || 0,
      items: (body.items || []).slice(0, PAGE).map(browseItem),
    });
  });
}

function afterBrowse(err, body, done) {
  if (err || !body) return done(502, { error: String(err || "browse failed") });
  switch (body.action) {
    case "list":
      return loadPage(0, done);
    case "message":
      return done(200, { type: "message", message: text(body.message), isError: !!body.is_error });
    case "replace_item":
    case "remove_item":
      // Reload the level the item was on.
      return browse.browse({ hierarchy: HIERARCHY }, (e, b) => e ? done(502, { error: String(e) }) : loadPage(0, done));
    default:
      return done(200, { type: "none" });
  }
}

function handleBrowse(req, done) {
  if (!browse) return done(503, { error: "not connected to Roon" });
  const opts = { hierarchy: HIERARCHY };
  if (req.zone !== undefined) {
    if (!zoneById(req.zone)) return done(400, { error: "unknown zone" });
    opts.zone_or_output_id = req.zone;
  }
  switch (req.op) {
    case "search": {
      const query = typeof req.query === "string" ? req.query.trim() : "";
      if (!query || query.length > 200) return done(400, { error: "bad query" });
      return serialized(resolve => browse.browse(Object.assign(opts, { pop_all: true, input: query }),
        (err, body) => afterBrowse(err, body, (c, r) => { done(c, r); resolve(); })));
    }
    case "open": {
      if (typeof req.itemKey !== "string" || !req.itemKey || req.itemKey.length > 512) return done(400, { error: "bad item" });
      return serialized(resolve => browse.browse(Object.assign(opts, { item_key: req.itemKey }),
        (err, body) => afterBrowse(err, body, (c, r) => { done(c, r); resolve(); })));
    }
    case "back": {
      return serialized(resolve => browse.browse(Object.assign(opts, { pop_levels: 1 }),
        (err, body) => afterBrowse(err, body, (c, r) => { done(c, r); resolve(); })));
    }
    case "more": {
      const offset = req.offset;
      if (!Number.isInteger(offset) || offset < 0 || offset > 100000) return done(400, { error: "bad offset" });
      return serialized(resolve => loadPage(offset, (c, r) => { done(c, r); resolve(); }));
    }
    default:
      return done(400, { error: "unknown op" });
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

// Reads a small JSON object body and hands it to `then`.
function readJson(req, res, then) {
  let body = "";
  let tooBig = false;
  req.on("data", chunk => {
    body += chunk;
    if (body.length > MAX_BODY) { tooBig = true; req.destroy(); }
  });
  req.on("end", () => {
    if (tooBig) return;
    let value;
    try { value = JSON.parse(body); } catch (e) { return send(res, 400, "bad json"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return send(res, 400, "bad request");
    then(value);
  });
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

  if (req.method === "POST" && url.pathname === "/config") {
    return readJson(req, res, cfg => {
      const host = typeof cfg.host === "string" ? cfg.host.trim() : null;
      const port = cfg.port === undefined ? DEFAULT_ROON_PORT : cfg.port;
      if (host === null || !validHost(host) || !validPort(port)) return send(res, 400, "bad address");
      try { applySettings(host, port); } catch (e) { return send(res, 500, "could not save settings"); }
      send(res, 200, "ok");
    });
  }

  if (req.method === "POST" && url.pathname === "/browse") {
    return readJson(req, res, body => handleBrowse(body, (code, result) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result) + "\n");
    }));
  }

  if (req.method === "POST" && url.pathname === "/command") {
    return readJson(req, res, cmd => handleCommand(cmd, (code, message) => send(res, code, message)));
  }

  send(res, 404, "not found");
});

server.listen(BRIDGE_PORT, "127.0.0.1", () => {
  console.log(`listening on 127.0.0.1:${BRIDGE_PORT}`);
  startConnections();
  if (MPRIS_ENABLED) startMpris();
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
