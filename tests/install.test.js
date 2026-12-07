// Tests for bridge/install.sh: the systemd unit it writes (#22, #27).
// The installer runs in a scratch directory with stubs for git, curl, openssl,
// tar and systemctl, so nothing is fetched and no service is touched.
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const BRIDGE = path.join(__dirname, "..", "bridge")

function install({ configHome }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roon-install-"))
  const nodeDir = path.join(root, "bin$x%y")          // a $ and a % in Node's path
  const stubs = path.join(root, "stub")
  const bridge = path.join(root, "br $d%p")            // and a space in the bridge's
  for (const dir of [nodeDir, stubs, path.join(bridge, "node_modules")]) fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(process.execPath, path.join(nodeDir, "node"))
  for (const cmd of ["git", "curl", "openssl", "tar", "systemctl"]) {
    fs.writeFileSync(path.join(stubs, cmd), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  }
  for (const file of ["install.sh", "env.example", "fetch-deps.sh"]) {
    fs.copyFileSync(path.join(BRIDGE, file), path.join(bridge, file))
  }
  // The pinned dependencies count as installed, so fetch-deps.sh does not run.
  const pinned = execFileSync("sha256sum", [path.join(bridge, "fetch-deps.sh")]).toString().split(" ")[0]
  fs.writeFileSync(path.join(bridge, "node_modules", ".pinned"), pinned)

  const home = path.join(root, "home")
  fs.mkdirSync(home)
  const env = { PATH: `${nodeDir}:${stubs}:/usr/bin:/bin`, HOME: home }
  if (configHome) env.XDG_CONFIG_HOME = path.join(root, configHome)
  execFileSync("bash", [path.join(bridge, "install.sh")], { env, stdio: "pipe" })
  const configRoot = configHome ? path.join(root, configHome) : path.join(home, ".config")
  const unit = fs.readFileSync(path.join(configRoot, "systemd", "user", "roon-bridge.service"), "utf8")
  return { root, nodeDir, bridge, configRoot, unit, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

const line = (unit, key) => unit.split("\n").find(l => l.startsWith(key + "="))

test("ExecStart keeps a literal $ in Node's path and the bridge's (#22)", () => {
  const r = install({ configHome: "custom config" })
  try {
    const exec = line(r.unit, "ExecStart")
    // ":" turns off $ expansion; % is still a specifier and must be doubled.
    const quote = p => `"${p.replace(/%/g, "%%")}"`
    assert.equal(exec, `ExecStart=:${quote(path.join(r.nodeDir, "node"))} ${quote(path.join(r.bridge, "bridge.js"))}`)
    assert.ok(!exec.includes("$$"))
  } finally { r.cleanup() }
})

test("the service uses the installer's configuration root (#27)", () => {
  const r = install({ configHome: "custom config" })
  try {
    assert.equal(line(r.unit, "Environment"), `Environment="XDG_CONFIG_HOME=${r.configRoot}"`)
    assert.equal(line(r.unit, "EnvironmentFile"), `EnvironmentFile=${path.join(r.configRoot, "roon-bridge", "env")}`)
    assert.ok(fs.existsSync(path.join(r.configRoot, "roon-bridge", "env")))
  } finally { r.cleanup() }
})

test("without XDG_CONFIG_HOME the default root is used (#27)", () => {
  const r = install({})
  try {
    assert.equal(line(r.unit, "Environment"), `Environment="XDG_CONFIG_HOME=${r.configRoot}"`)
    assert.ok(r.configRoot.endsWith(path.join("home", ".config")))
  } finally { r.cleanup() }
})
