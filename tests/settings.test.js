// Tests for bridge/settings.js: where the bridge finds the Roon Core (#26).
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const S = require("../bridge/settings")

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roon-settings-"))
  return { file: path.join(dir, "roon-bridge", "settings.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}
const quiet = () => {}

test("with no settings.json a trailing-dot ROON_HOST is used as it is", () => {
  const s = scratch()
  try {
    assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com.", ROON_PORT: "9100" }, quiet),
      { host: "core.example.com.", port: 9100, source: "env" })
  } finally { s.cleanup() }
})

test("the widget can save a trailing-dot name, and it is read back", () => {
  const s = scratch()
  try {
    assert.ok(S.validHost("core.example.com."))
    S.saveSettings(s.file, "core.example.com.", 9330)
    assert.deepEqual(S.loadSettings(s.file, {}, quiet), { host: "core.example.com.", port: 9330, source: "settings" })
  } finally { s.cleanup() }
})

test("a saved automatic choice still wins over ROON_HOST", () => {
  const s = scratch()
  try {
    S.saveSettings(s.file, "", 9330)
    assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com." }, quiet), { host: "", port: 9330, source: "settings" })
  } finally { s.cleanup() }
})

test("malformed names are still refused", () => {
  for (const bad of ["core.example.com..", ".", "core..lan", "-core.lan", "core lan", "core/x"])
    assert.equal(S.validHost(bad), false, bad)
  const s = scratch()
  try {
    assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com.." }, quiet), { host: "", port: 9330, source: "default" })
  } finally { s.cleanup() }
})

test("a settings.json without a usable host falls back to ROON_HOST", () => {
  const env = { ROON_HOST: "core.example.com", ROON_PORT: "9100" }
  for (const text of ['{"port": 9330}', '{"host": 5, "port": 9330}', '{"host": null}', "null", "[]"]) {
    const s = scratch()
    try {
      fs.mkdirSync(path.dirname(s.file), { recursive: true })
      fs.writeFileSync(s.file, text)
      assert.deepEqual(S.loadSettings(s.file, env, quiet), { host: "core.example.com", port: 9100, source: "env" }, text)
    } finally { s.cleanup() }
  }
})

test("a ROON_PORT that is not a whole number falls back to discovery", () => {
  const s = scratch()
  try {
    for (const bad of ["9330.5", "9330abc", "0x2462", "-9330", "1e4", "70000", "0"])
      assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com", ROON_PORT: bad }, quiet),
        { host: "", port: 9330, source: "default" }, bad)
    assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com", ROON_PORT: " 9100 " }, quiet),
      { host: "core.example.com", port: 9100, source: "env" })
    assert.deepEqual(S.loadSettings(s.file, { ROON_HOST: "core.example.com" }, quiet),
      { host: "core.example.com", port: 9330, source: "env" })
  } finally { s.cleanup() }
})
