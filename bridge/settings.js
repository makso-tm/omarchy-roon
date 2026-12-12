"use strict";

// Where roon-bridge finds the Roon Core: the address saved from the widget
// (settings.json), else ROON_HOST/ROON_PORT from the env file, else discovery.
// Kept free of Roon modules so tests can load it.

const fs = require("fs");
const path = require("path");

const DEFAULT_ROON_PORT = 9330;

// Host names and IPv4 addresses; nothing that could change the URL's shape.
// A fully qualified name may end in one dot ("core.example.com.").
const HOST_RE = /^(?=.{1,253}\.?$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;

function validHost(h) { return h === "" || (typeof h === "string" && HOST_RE.test(h)); }
function validPort(p) { return Number.isInteger(p) && p >= 1 && p <= 65535; }

// The saved choice wins; with none saved, the env file gives a default;
// with neither, the bridge searches the network.
function loadSettings(file, env = process.env, log = console.error) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    // Only a saved string counts: "" is a saved choice to search the network,
    // a missing or mistyped host is a broken file, which falls through to env.
    const host = saved && typeof saved.host === "string" ? saved.host.trim() : null;
    const port = saved.port === undefined ? DEFAULT_ROON_PORT : saved.port;
    if (host !== null && validHost(host) && validPort(port)) return { host, port, source: "settings" };
    log(`ignoring invalid ${file}`);
  } catch (e) {
    if (e.code !== "ENOENT") log(`ignoring unreadable ${file}`);
  }
  const envHost = (env.ROON_HOST || "").trim();
  // The whole value must be digits: parseInt alone would read "9330.5" as 9330.
  const envPortText = (env.ROON_PORT || "").trim() || String(DEFAULT_ROON_PORT);
  const envPort = /^\d+$/.test(envPortText) ? parseInt(envPortText, 10) : NaN;
  if (envHost && validHost(envHost) && validPort(envPort)) return { host: envHost, port: envPort, source: "env" };
  return { host: "", port: DEFAULT_ROON_PORT, source: "default" };
}

function saveSettings(file, host, port) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ host, port }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { DEFAULT_ROON_PORT, validHost, validPort, loadSettings, saveSettings };
