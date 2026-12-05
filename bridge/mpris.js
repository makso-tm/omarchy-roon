// An MPRIS player (org.mpris.MediaPlayer2) for one Roon zone, so media keys
// and other MPRIS clients control it. The mapping functions are pure; the
// MprisPlayer class answers D-Bus calls on a dbus.js Bus.
"use strict";

const crypto = require("crypto");
const fs = require("fs");

const OBJECT_PATH = "/org/mpris/MediaPlayer2";
const ROOT_IFACE = "org.mpris.MediaPlayer2";
const PLAYER_IFACE = "org.mpris.MediaPlayer2.Player";
const PROPS_IFACE = "org.freedesktop.DBus.Properties";
const NO_TRACK = "/org/mpris/MediaPlayer2/TrackList/NoTrack";
const SEEK_JUMP = 2;         // seconds of drift that count as a seek

// ------------------------------------------------------------- mapping ---

function playbackStatus(zone) {
  if (!zone || !zone.nowPlaying) return "Stopped";
  if (zone.state === "playing" || zone.state === "loading") return "Playing";
  if (zone.state === "paused") return "Paused";
  return "Stopped";
}

const LOOP_TO_MPRIS = { disabled: "None", loop: "Playlist", loop_one: "Track" };
const MPRIS_TO_LOOP = { None: "disabled", Playlist: "loop", Track: "loop_one" };

function loopStatus(zone) { return LOOP_TO_MPRIS[zone && zone.loop] || "None"; }

// A stable object path for the zone's current track.
function trackId(zone) {
  const np = zone && zone.nowPlaying;
  if (!np) return NO_TRACK;
  const h = crypto.createHash("sha1").update([zone.id, np.title, np.artist, np.album, np.length].join("\n")).digest("hex");
  return `${OBJECT_PATH}/roon/track/t${h.slice(0, 16)}`;
}

// Roon's second line is the artist, or several joined with " / ".
function artists(line) {
  return line ? line.split(" / ").map(s => s.trim()).filter(Boolean) : [];
}

function metadata(zone, artUrl) {
  const np = zone && zone.nowPlaying;
  const m = [["mpris:trackid", { sig: "o", value: trackId(zone) }]];
  if (!np) return m;
  if (np.title) m.push(["xesam:title", { sig: "s", value: np.title }]);
  const a = artists(np.artist);
  if (a.length) m.push(["xesam:artist", { sig: "as", value: a }]);
  if (np.album) m.push(["xesam:album", { sig: "s", value: np.album }]);
  if (typeof np.length === "number" && np.length > 0) m.push(["mpris:length", { sig: "x", value: Math.round(np.length * 1e6) }]);
  if (np.image && artUrl) m.push(["mpris:artUrl", { sig: "s", value: artUrl(np.image) }]);
  return m;
}

function volumeOutputs(zone) {
  return zone ? (zone.outputs || []).filter(o => o.volume && typeof o.volume.value === "number"
    && typeof o.volume.min === "number" && typeof o.volume.max === "number" && o.volume.max > o.volume.min) : [];
}

// 0..1 from the zone's first output with a volume control.
function volume(zone) {
  const o = volumeOutputs(zone)[0];
  if (!o) return 0;
  const v = o.volume;
  return Math.max(0, Math.min(1, (v.value - v.min) / (v.max - v.min)));
}

// The Player properties other than Position, as { name: { sig, value } }.
function playerProperties(zone, artUrl) {
  const has = !!(zone && zone.nowPlaying);
  return {
    PlaybackStatus: { sig: "s", value: playbackStatus(zone) },
    LoopStatus: { sig: "s", value: loopStatus(zone) },
    Rate: { sig: "d", value: 1 },
    Shuffle: { sig: "b", value: !!(zone && zone.shuffle) },
    Metadata: { sig: "a{sv}", value: metadata(zone, artUrl) },
    Volume: { sig: "d", value: volume(zone) },
    MinimumRate: { sig: "d", value: 1 },
    MaximumRate: { sig: "d", value: 1 },
    CanGoNext: { sig: "b", value: !!(zone && zone.canNext) },
    CanGoPrevious: { sig: "b", value: !!(zone && zone.canPrevious) },
    CanPlay: { sig: "b", value: !!(zone && (zone.canPlay || zone.canPause)) },
    CanPause: { sig: "b", value: !!(zone && (zone.canPause || zone.state === "playing")) },
    CanSeek: { sig: "b", value: has && !!zone.canSeek },
    CanControl: { sig: "b", value: !!zone },
  };
}

const ROOT_PROPERTIES = {
  CanQuit: { sig: "b", value: false },
  CanRaise: { sig: "b", value: false },
  HasTrackList: { sig: "b", value: false },
  Identity: { sig: "s", value: "Roon" },
  SupportedUriSchemes: { sig: "as", value: [] },
  SupportedMimeTypes: { sig: "as", value: [] },
};

// Variant values compare by their JSON form.
function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

const INTROSPECTION = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node>
  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect"><arg name="xml" type="s" direction="out"/></method>
  </interface>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="Ping"/>
    <method name="GetMachineId"><arg name="id" type="s" direction="out"/></method>
  </interface>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
    <method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
    <method name="Set"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/></method>
    <signal name="PropertiesChanged"><arg type="s"/><arg type="a{sv}"/><arg type="as"/></signal>
  </interface>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <method name="Quit"/>
    <property name="CanQuit" type="b" access="read"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="HasTrackList" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="SupportedUriSchemes" type="as" access="read"/>
    <property name="SupportedMimeTypes" type="as" access="read"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="Pause"/>
    <method name="PlayPause"/>
    <method name="Stop"/>
    <method name="Play"/>
    <method name="Seek"><arg name="Offset" type="x" direction="in"/></method>
    <method name="SetPosition"><arg name="TrackId" type="o" direction="in"/><arg name="Position" type="x" direction="in"/></method>
    <method name="OpenUri"><arg name="Uri" type="s" direction="in"/></method>
    <signal name="Seeked"><arg name="Position" type="x"/></signal>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="LoopStatus" type="s" access="readwrite"/>
    <property name="Rate" type="d" access="readwrite"/>
    <property name="Shuffle" type="b" access="readwrite"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Volume" type="d" access="readwrite"/>
    <property name="Position" type="x" access="read"/>
    <property name="MinimumRate" type="d" access="read"/>
    <property name="MaximumRate" type="d" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <property name="CanControl" type="b" access="read"/>
  </interface>
</node>
`;

function introspectParent(path) {
  // "/" → org, "/org" → mpris, … so tools can walk down to the player.
  const rest = OBJECT_PATH.slice(path === "/" ? 1 : path.length + 1);
  const child = rest.split("/")[0];
  return `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node><node name="${child}"/></node>
`;
}

function isParentPath(path) {
  return path === "/" || (OBJECT_PATH.startsWith(path + "/"));
}

// ------------------------------------------------------------- player ---

// actions: { control(zoneId, what), seek(zoneId, seconds), volume(zoneId, 0..1),
//            settings(zoneId, { shuffle?, loop? }) }; each may throw nothing.
class MprisPlayer {
  constructor(bus, actions, artUrl) {
    this.bus = bus;
    this.actions = actions;
    this.artUrl = artUrl;
    this.zone = null;
    this.props = playerProperties(null, artUrl);
    this.seek = 0;
    this.seekAt = Date.now();
    bus.on("call", msg => {
      try { this.onCall(msg); } catch (e) { bus.error(msg, "org.freedesktop.DBus.Error.Failed", String(e.message || e)); }
    });
  }

  position() {
    const playing = this.props.PlaybackStatus.value === "Playing";
    const s = this.seek + (playing ? (Date.now() - this.seekAt) / 1000 : 0);
    const len = this.zone && this.zone.nowPlaying && this.zone.nowPlaying.length;
    return Math.round(Math.max(0, len ? Math.min(s, len) : s) * 1e6);
  }

  // Called with the followed zone's state (as the bridge's zoneState) or null.
  update(zone) {
    const before = this.props;
    const oldTrack = before.Metadata.value[0][1].value;
    const expected = this.position() / 1e6;
    this.zone = zone;
    this.props = playerProperties(zone, this.artUrl);
    const changed = [];
    for (const k of Object.keys(this.props))
      if (!sameValue(this.props[k], before[k])) changed.push([k, this.props[k]]);
    if (changed.length)
      this.bus.signal(OBJECT_PATH, PROPS_IFACE, "PropertiesChanged", "sa{sv}as", [PLAYER_IFACE, changed, []]);
    const np = zone && zone.nowPlaying;
    const newTrack = this.props.Metadata.value[0][1].value;
    this.setSeek(np && typeof np.seek === "number" ? np.seek : 0, newTrack === oldTrack ? expected : null);
  }

  // A seek tick from Roon for the followed zone.
  updateSeek(seconds) {
    this.setSeek(seconds, this.position() / 1e6);
  }

  setSeek(seconds, expected) {
    this.seek = seconds;
    this.seekAt = Date.now();
    if (expected !== null && Math.abs(seconds - expected) > SEEK_JUMP)
      this.bus.signal(OBJECT_PATH, PLAYER_IFACE, "Seeked", "x", [Math.round(seconds * 1e6)]);
  }

  onCall(msg) {
    const bus = this.bus;
    const iface = msg.interface || "";
    if (msg.path !== OBJECT_PATH) {
      if (isParentPath(msg.path) && msg.member === "Introspect") return bus.reply(msg, "s", [introspectParent(msg.path)]);
      return bus.error(msg, "org.freedesktop.DBus.Error.UnknownObject", `no object ${msg.path}`);
    }
    if (msg.member === "Introspect" && (!iface || iface === "org.freedesktop.DBus.Introspectable"))
      return bus.reply(msg, "s", [INTROSPECTION]);
    if (iface === "org.freedesktop.DBus.Peer" || (!iface && (msg.member === "Ping" || msg.member === "GetMachineId"))) {
      if (msg.member === "Ping") return bus.reply(msg, "", []);
      if (msg.member === "GetMachineId") {
        let id = "";
        try { id = fs.readFileSync("/etc/machine-id", "utf8").trim(); } catch (e) { /* none */ }
        return bus.reply(msg, "s", [id]);
      }
    }
    if (iface === PROPS_IFACE) return this.onProperties(msg);
    if (iface === ROOT_IFACE || (!iface && (msg.member === "Raise" || msg.member === "Quit"))) {
      if (msg.member === "Raise" || msg.member === "Quit") return bus.reply(msg, "", []);
    }
    if (iface === PLAYER_IFACE || !iface) return this.onPlayer(msg);
    bus.error(msg, "org.freedesktop.DBus.Error.UnknownInterface", `no interface ${iface}`);
  }

  onProperties(msg) {
    const bus = this.bus;
    const all = iface => iface === PLAYER_IFACE
      ? Object.assign({}, this.props, { Position: { sig: "x", value: this.position() } })
      : iface === ROOT_IFACE ? ROOT_PROPERTIES : null;
    if (msg.member === "GetAll" && msg.signature === "s") {
      const p = all(msg.body[0]);
      return bus.reply(msg, "a{sv}", [p ? Object.entries(p) : []]);
    }
    if (msg.member === "Get" && msg.signature === "ss") {
      const p = all(msg.body[0]);
      if (!p || !p[msg.body[1]]) return bus.error(msg, "org.freedesktop.DBus.Error.UnknownProperty", `no property ${msg.body[1]}`);
      return bus.reply(msg, "v", [p[msg.body[1]]]);
    }
    if (msg.member === "Set" && msg.signature === "ssv") {
      const [iface, name, v] = msg.body;
      const zone = this.zone;
      if (iface !== PLAYER_IFACE || !zone) return bus.error(msg, "org.freedesktop.DBus.Error.PropertyReadOnly", `${name} is read-only`);
      if (name === "Volume" && v.sig === "d") this.actions.volume(zone.id, Math.max(0, Math.min(1, v.value)));
      else if (name === "Shuffle" && v.sig === "b") this.actions.settings(zone.id, { shuffle: v.value });
      else if (name === "LoopStatus" && v.sig === "s" && MPRIS_TO_LOOP[v.value]) this.actions.settings(zone.id, { loop: MPRIS_TO_LOOP[v.value] });
      else if (name === "Rate" && v.sig === "d") { /* fixed at 1 */ }
      else return bus.error(msg, "org.freedesktop.DBus.Error.InvalidArgs", `cannot set ${name}`);
      return bus.reply(msg, "", []);
    }
    bus.error(msg, "org.freedesktop.DBus.Error.UnknownMethod", `no method ${msg.member}`);
  }

  onPlayer(msg) {
    const bus = this.bus;
    const zone = this.zone;
    const controls = { Next: "next", Previous: "previous", Pause: "pause", PlayPause: "playpause", Stop: "stop", Play: "play" };
    if (controls[msg.member] && !msg.signature) {
      if (zone) this.actions.control(zone.id, controls[msg.member]);
      return bus.reply(msg, "", []);
    }
    if (msg.member === "Seek" && msg.signature === "x") {
      if (zone && this.props.CanSeek.value) this.actions.seek(zone.id, Math.max(0, this.position() / 1e6 + msg.body[0] / 1e6));
      return bus.reply(msg, "", []);
    }
    if (msg.member === "SetPosition" && msg.signature === "ox") {
      const [track, pos] = msg.body;
      const len = zone && zone.nowPlaying && zone.nowPlaying.length;
      if (zone && this.props.CanSeek.value && track === trackId(zone) && pos >= 0 && (!len || pos <= len * 1e6))
        this.actions.seek(zone.id, pos / 1e6);
      return bus.reply(msg, "", []);
    }
    if (msg.member === "OpenUri") return bus.error(msg, "org.freedesktop.DBus.Error.NotSupported", "opening URIs is not supported");
    bus.error(msg, "org.freedesktop.DBus.Error.UnknownMethod", `no method ${msg.member}`);
  }
}

module.exports = {
  OBJECT_PATH, NO_TRACK, MprisPlayer,
  playbackStatus, loopStatus, trackId, artists, metadata, volume, playerProperties, MPRIS_TO_LOOP,
};
