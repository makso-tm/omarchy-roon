// Tests for bridge/install.sh and uninstall.sh: the systemd unit (#22, #27, #39, #40, #41).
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

// managerRoot: the user manager's XDG_CONFIG_HOME, as `systemctl --user show-environment` gives it.
// unitDirs(root, home): the user directories in the manager's unit search path
//   (default: managerRoot's systemd/user, else ~/.config/systemd/user).
// before(root, home): prepares files before the installer runs.
// fails: the installer is expected to exit with an error.
// enableFails: `systemctl --user enable` fails.
function install({ configHome, managerRoot, unitDirs, before, fails, enableFails }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roon-install-"))
  const nodeDir = path.join(root, "bin$x%y")          // a $ and a % in Node's path
  const stubs = path.join(root, "stub")
  const bridge = path.join(root, "br $d%p")            // and a space in the bridge's
  for (const dir of [nodeDir, stubs, path.join(bridge, "node_modules")]) fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(process.execPath, path.join(nodeDir, "node"))
  for (const cmd of ["git", "curl", "openssl", "tar"]) {
    fs.writeFileSync(path.join(stubs, cmd), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  }
  const home = path.join(root, "home")
  fs.mkdirSync(home)
  // Quoted for the shell the way systemd does when the value needs it.
  const showEnv = p => /^[A-Za-z0-9_\/.+,:=@%-]*$/.test(p) ? p : `"${p.replace(/[\\"`$]/g, c => "\\" + c)}"`
  const managerEnv = managerRoot ? `LANG=C\nXDG_CONFIG_HOME=${showEnv(path.join(root, managerRoot))}\nXDG_DATA_DIRS=/usr/share\n` : "LANG=C\n"
  fs.writeFileSync(path.join(stubs, "show-environment"), managerEnv)
  // The manager's unit search path, as systemd builds it around the user directories.
  const userDirs = unitDirs ? unitDirs(root, home)
    : [path.join(managerRoot ? path.join(root, managerRoot) : path.join(home, ".config"), "systemd", "user")]
  const unitPath = ["/run/user/0/systemd/transient", ...userDirs, "/etc/systemd/user", "/usr/lib/systemd/user"]
  fs.writeFileSync(path.join(stubs, "unit-path"), unitPath.join("\n") + "\n")
  if (enableFails) fs.writeFileSync(path.join(stubs, "enable-fails"), "")
  // Like systemd, the stub finds the unit only in a directory of its search path:
  // `cat` prints "# <file>" and the unit, `enable` fails when it is not there.
  fs.writeFileSync(path.join(stubs, "systemctl"), `#!/bin/bash
d=$(dirname "$0")
find_unit() { while IFS= read -r p; do [ -f "$p/$1" ] && { echo "$p/$1"; return 0; }; done < "$d/unit-path"; return 1; }
case "$2" in
  show-environment) cat "$d/show-environment" ;;
  show)
    if [ "$4" = UnitPath ]; then
      sep=; while IFS= read -r p; do q=$p
        case $p in *[!A-Za-z0-9_/.+,:=@%-]*) q=\\"$(printf '%s' "$p" | sed 's/[\\\\"\`$]/\\\\&/g')\\" ;; esac
        printf '%s%s' "$sep" "$q"; sep=' '; done < "$d/unit-path"; echo
    elif [ "$4" = FragmentPath ]; then find_unit "$6" || echo
    fi ;;
  cat) f=$(find_unit "$3") || { echo "No files found for $3." >&2; exit 1; }; echo "# $f"; cat "$f" ;;
  enable) [ -e "$d/enable-fails" ] && { echo "Failed to enable unit." >&2; exit 1; }
          find_unit "$3" >/dev/null || { echo "Unit file $3 does not exist." >&2; exit 1; } ;;
esac
exit 0
`, { mode: 0o755 })
  for (const file of ["install.sh", "uninstall.sh", "env.example", "fetch-deps.sh"]) {
    fs.copyFileSync(path.join(BRIDGE, file), path.join(bridge, file))
  }
  // The pinned dependencies count as installed, so fetch-deps.sh does not run.
  const pinned = execFileSync("sha256sum", [path.join(bridge, "fetch-deps.sh")]).toString().split(" ")[0]
  fs.writeFileSync(path.join(bridge, "node_modules", ".pinned"), pinned)

  const env = { PATH: `${nodeDir}:${stubs}:/usr/bin:/bin`, HOME: home }
  if (before) before(root, home)
  if (configHome) env.XDG_CONFIG_HOME = path.join(root, configHome)
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  const run = () => execFileSync("bash", [path.join(bridge, "install.sh")], { env, stdio: "pipe" })
  if (fails) {
    try { assert.throws(run) } catch (e) { cleanup(); throw e }
    return { root, home, cleanup }
  }
  run()
  const configRoot = configHome ? path.join(root, configHome) : path.join(home, ".config")
  // The unit goes to the user directory in the manager's search path.
  const unitFile = path.join(userDirs[0], "roon-bridge.service")
  const unit = fs.readFileSync(unitFile, "utf8")
  const uninstall = (...args) => execFileSync("bash", [path.join(bridge, "uninstall.sh"), ...args], { env, stdio: "pipe" })
  return { root, home, nodeDir, bridge, configRoot, unitFile, unit, run, uninstall, cleanup }
}

// A unit as install.sh writes it: uninstall.sh and the installer know it by its description.
const OWN_UNIT = "[Unit]\nDescription=Roon bridge for the Omarchy shell\n"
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

const saved = JSON.stringify({ host: "core.example.com", port: 9330 })
function writeSettings(dir, text) {
  fs.mkdirSync(path.join(dir, "roon-bridge"), { recursive: true })
  fs.writeFileSync(path.join(dir, "roon-bridge", "settings.json"), text)
}

test("an upgrade brings the saved address from the manager's root along", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => writeSettings(path.join(root, "manager"), saved) })
  try {
    const file = path.join(r.configRoot, "roon-bridge", "settings.json")
    assert.equal(fs.readFileSync(file, "utf8"), saved)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  } finally { r.cleanup() }
})

test("a quoted manager root with a space and a $ is read correctly", () => {
  const r = install({ configHome: "custom", managerRoot: "man ager$x",
                      before: root => writeSettings(path.join(root, "man ager$x"), saved) })
  try {
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "settings.json"), "utf8"), saved)
  } finally { r.cleanup() }
})

test("the manager's default root counts when it sets no XDG_CONFIG_HOME", () => {
  const r = install({ configHome: "custom", before: (root, home) => writeSettings(path.join(home, ".config"), saved) })
  try {
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "settings.json"), "utf8"), saved)
  } finally { r.cleanup() }
})

test("settings already under the install root are kept", () => {
  const mine = JSON.stringify({ host: "", port: 9330 })
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    writeSettings(path.join(root, "manager"), saved)
    writeSettings(path.join(root, "custom"), mine)
  } })
  try {
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "settings.json"), "utf8"), mine)
    assert.ok(!fs.existsSync(path.join(r.root, "manager", "roon-bridge", "settings.json")), "the stale copy is set aside")
  } finally { r.cleanup() }
})

test("a migrated address is not brought back after uninstall --purge (#27)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => writeSettings(path.join(root, "manager"), saved) })
  try {
    const old = path.join(r.root, "manager", "roon-bridge", "settings.json")
    const mine = path.join(r.configRoot, "roon-bridge", "settings.json")
    assert.equal(fs.readFileSync(mine, "utf8"), saved)
    assert.ok(!fs.existsSync(old))
    assert.equal(fs.readFileSync(old + ".migrated", "utf8"), saved)
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(mine))
    r.run()
    assert.ok(!fs.existsSync(mine), "the purged address stays gone")
  } finally { r.cleanup() }
})

test("uninstall --purge removes the set-aside settings copy too (#34)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => writeSettings(path.join(root, "manager"), saved) })
  try {
    const oldDir = path.join(r.root, "manager", "roon-bridge")
    const copy = path.join(oldDir, "settings.json.migrated")
    assert.equal(fs.readFileSync(copy, "utf8"), saved)
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "migrated"), "utf8"), copy + "\n")
    r.run()
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "migrated"), "utf8"), copy + "\n",
                 "a second run records it once")
    r.uninstall()
    assert.ok(fs.existsSync(copy), "kept without --purge")
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(copy))
    assert.ok(!fs.existsSync(oldDir), "the emptied directory goes too")
    assert.ok(!fs.existsSync(path.join(r.configRoot, "roon-bridge")))
  } finally { r.cleanup() }
})

test("uninstall --purge removes only recorded settings copies (#34)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => writeSettings(path.join(root, "manager"), saved) })
  try {
    const other = path.join(r.root, "manager", "roon-bridge", "notes.txt")
    const unrelated = path.join(r.root, "keep.json")
    fs.writeFileSync(other, "mine")
    fs.writeFileSync(unrelated, "{}")
    fs.appendFileSync(path.join(r.configRoot, "roon-bridge", "migrated"), unrelated + "\n")
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(path.join(r.root, "manager", "roon-bridge", "settings.json.migrated")))
    assert.ok(fs.existsSync(other), "another file next to the copy stays")
    assert.ok(fs.existsSync(unrelated), "a path that is no settings copy stays")
  } finally { r.cleanup() }
})

test("uninstall --purge removes a copy an earlier installer already set aside (#34)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    fs.mkdirSync(path.join(root, "manager", "roon-bridge"), { recursive: true })
    fs.writeFileSync(path.join(root, "manager", "roon-bridge", "settings.json.migrated"), saved)
  } })
  try {
    const copy = path.join(r.root, "manager", "roon-bridge", "settings.json.migrated")
    assert.equal(fs.readFileSync(path.join(r.configRoot, "roon-bridge", "migrated"), "utf8"), copy + "\n")
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(copy))
  } finally { r.cleanup() }
})

test("a copy that cannot be removed does not stop the rest of --purge (#34)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => writeSettings(path.join(root, "manager"), saved) })
  const oldDir = path.join(r.root, "manager", "roon-bridge")
  try {
    const copy = path.join(oldDir, "settings.json.migrated")
    const config = path.join(r.configRoot, "roon-bridge")
    const state = path.join(r.home, ".local", "state", "roon-bridge")
    fs.mkdirSync(state, { recursive: true })
    fs.chmodSync(oldDir, 0o555)
    assert.throws(() => r.uninstall("--purge"))
    assert.ok(fs.existsSync(copy))
    assert.ok(!fs.existsSync(state), "the state goes anyway")
    assert.deepEqual(fs.readdirSync(config), ["migrated"], "only the record stays")
    assert.equal(fs.readFileSync(path.join(config, "migrated"), "utf8"), copy + "\n")
    fs.chmodSync(oldDir, 0o755)
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(copy), "a second run removes it")
    assert.ok(!fs.existsSync(config))
  } finally { if (fs.existsSync(oldDir)) fs.chmodSync(oldDir, 0o755); r.cleanup() }
})

test("uninstall --purge removes a set-aside link but not its target (#34)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    fs.writeFileSync(path.join(root, "target.json"), saved)
    fs.mkdirSync(path.join(root, "manager", "roon-bridge"), { recursive: true })
    fs.symlinkSync(path.join(root, "target.json"), path.join(root, "manager", "roon-bridge", "settings.json"))
  } })
  try {
    const copy = path.join(r.root, "manager", "roon-bridge", "settings.json.migrated")
    assert.ok(fs.lstatSync(copy).isSymbolicLink())
    r.uninstall("--purge")
    assert.ok(!fs.existsSync(copy) && !fs.lstatSync(path.dirname(copy), { throwIfNoEntry: false }))
    assert.equal(fs.readFileSync(path.join(r.root, "target.json"), "utf8"), saved, "the target stays")
  } finally { r.cleanup() }
})

test("the unit goes under the user manager's root, not the installer's (#27)", () => {
  const oldUnit = root => path.join(root, "custom", "systemd", "user", "roon-bridge.service")
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    fs.mkdirSync(path.dirname(oldUnit(root)), { recursive: true })
    fs.writeFileSync(oldUnit(root), OWN_UNIT)
  } })
  try {
    assert.equal(r.unitFile, path.join(r.root, "manager", "systemd", "user", "roon-bridge.service"))
    assert.equal(line(r.unit, "Environment"), `Environment="XDG_CONFIG_HOME=${r.configRoot}"`)
    assert.ok(!fs.existsSync(oldUnit(r.root)), "the old unit under the installer's root is removed")
  } finally { r.cleanup() }
})

test("with no XDG_CONFIG_HOME in the manager the unit goes to ~/.config", () => {
  const r = install({ configHome: "custom" })
  try {
    assert.equal(r.unitFile, path.join(r.home, ".config", "systemd", "user", "roon-bridge.service"))
  } finally { r.cleanup() }
})

test("uninstall.sh removes the unit from the manager's root", () => {
  const r = install({ configHome: "custom", managerRoot: "man ager" })
  try {
    assert.ok(fs.existsSync(r.unitFile))
    r.uninstall()
    assert.ok(!fs.existsSync(r.unitFile))
  } finally { r.cleanup() }
})

const unitIn = dir => path.join(dir, "systemd", "user", "roon-bridge.service")
function writeUnit(dir) {
  fs.mkdirSync(path.dirname(unitIn(dir)), { recursive: true })
  fs.writeFileSync(unitIn(dir), OWN_UNIT)
}
// The enable link systemctl makes in the unit's directory.
const wantsIn = dir => path.join(dir, "systemd", "user", "default.target.wants", "roon-bridge.service")
function enableUnit(dir, target = unitIn(dir)) {
  fs.mkdirSync(path.dirname(wantsIn(dir)), { recursive: true })
  fs.symlinkSync(target, wantsIn(dir))
}

test("the unit follows the manager's search path, not show-environment (#27)", () => {
  // show-environment names a root the manager never loads units from.
  const r = install({ configHome: "custom", managerRoot: "manager",
                      unitDirs: (root, home) => [path.join(home, ".config", "systemd", "user")],
                      before: root => writeUnit(path.join(root, "custom")) })
  try {
    assert.equal(r.unitFile, unitIn(path.join(r.home, ".config")))
    assert.equal(line(r.unit, "Environment"), `Environment="XDG_CONFIG_HOME=${r.configRoot}"`)
    assert.ok(!fs.existsSync(unitIn(path.join(r.root, "manager"))))
    assert.ok(!fs.existsSync(unitIn(path.join(r.root, "custom"))), "the old copy goes once the new one is found")
  } finally { r.cleanup() }
})

test("the installer's own root counts when it is in the search path (#27)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      unitDirs: root => [path.join(root, "custom", "systemd", "user")] })
  try {
    assert.equal(r.unitFile, unitIn(path.join(r.root, "custom")))
  } finally { r.cleanup() }
})

test("with no user directory in the search path the old unit is kept (#27)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", unitDirs: () => [], fails: true,
                      before: root => writeUnit(path.join(root, "custom")) })
  try {
    assert.ok(fs.existsSync(unitIn(path.join(r.root, "custom"))), "the working copy stays")
    assert.ok(!fs.existsSync(unitIn(path.join(r.root, "manager"))))
    assert.ok(!fs.existsSync(unitIn(path.join(r.home, ".config"))))
  } finally { r.cleanup() }
})

test("uninstall.sh removes the unit the manager loaded", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      unitDirs: root => [path.join(root, "elsewhere", "systemd", "user")] })
  try {
    assert.equal(r.unitFile, unitIn(path.join(r.root, "elsewhere")))
    r.uninstall()
    assert.ok(!fs.existsSync(r.unitFile))
  } finally { r.cleanup() }
})

// #31: the same root written two ways, a unit the manager prefers, a foreign unit.
test("the same root spelled with a trailing slash keeps the unit and the address (#31)", () => {
  const r = install({ configHome: "custom/", managerRoot: "custom",
                      before: root => writeSettings(path.join(root, "custom"), saved) })
  try {
    assert.equal(r.unitFile, unitIn(path.join(r.root, "custom")))
    assert.ok(fs.existsSync(r.unitFile), "the unit just written stays")
    const settings = path.join(r.root, "custom", "roon-bridge", "settings.json")
    assert.equal(fs.readFileSync(settings, "utf8"), saved)
    assert.ok(!fs.existsSync(settings + ".migrated"), "the active address is not set aside")
    assert.equal(line(r.unit, "Environment"), `Environment="XDG_CONFIG_HOME=${path.join(r.root, "custom")}"`)
  } finally { r.cleanup() }
})

test("a unit the manager prefers elsewhere stops the installer (#31)", () => {
  const foreign = "[Unit]\nDescription=someone else's bridge\n"
  const r = install({ managerRoot: "manager", fails: true,
                      unitDirs: root => [path.join(root, "override", "systemd", "user"),
                                         path.join(root, "manager", "systemd", "user")],
                      before: root => {
                        fs.mkdirSync(path.dirname(unitIn(path.join(root, "override"))), { recursive: true })
                        fs.writeFileSync(unitIn(path.join(root, "override")), foreign)
                      } })
  try {
    assert.equal(fs.readFileSync(unitIn(path.join(r.root, "override")), "utf8"), foreign)
  } finally { r.cleanup() }
})

test("uninstall.sh keeps a unit of the same name it did not write (#31)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager" })
  try {
    const foreign = unitIn(path.join(r.home, ".config"))
    fs.mkdirSync(path.dirname(foreign), { recursive: true })
    fs.writeFileSync(foreign, "[Unit]\nDescription=my own roon-bridge\n")
    r.uninstall()
    assert.ok(!fs.existsSync(r.unitFile), "the installer's unit goes")
    assert.ok(fs.existsSync(foreign), "the user's own unit stays")
  } finally { r.cleanup() }
})

// #39: only units the installer wrote, and only their own enable links, are removed.
test("the installer keeps a unit of the same name it did not write (#39)", () => {
  const foreign = "[Unit]\nDescription=my own roon-bridge\n"
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    const dir = path.join(root, "custom")
    fs.mkdirSync(path.dirname(unitIn(dir)), { recursive: true })
    fs.writeFileSync(unitIn(dir), foreign)
    enableUnit(dir)
  } })
  try {
    const dir = path.join(r.root, "custom")
    assert.equal(r.unitFile, unitIn(path.join(r.root, "manager")))
    assert.equal(fs.readFileSync(unitIn(dir), "utf8"), foreign, "the user's unit stays")
    assert.equal(fs.readlinkSync(wantsIn(dir)), unitIn(dir), "and its enable link")
  } finally { r.cleanup() }
})

test("an old unit goes, but an enable link that is not its own stays (#39)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", before: root => {
    writeUnit(path.join(root, "custom"))
    fs.writeFileSync(path.join(root, "other.service"), "[Unit]\n")
    enableUnit(path.join(root, "custom"), path.join(root, "other.service"))
  } })
  try {
    const dir = path.join(r.root, "custom")
    assert.ok(!fs.existsSync(unitIn(dir)), "the installer's old unit goes")
    assert.equal(fs.readlinkSync(wantsIn(dir)), path.join(r.root, "other.service"))
  } finally { r.cleanup() }
})

// #40: the old unit and its enable link stay until the new unit is enabled.
test("a failed enable keeps the old unit and its enable link (#40)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", enableFails: true, fails: true,
                      before: root => { writeUnit(path.join(root, "custom")); enableUnit(path.join(root, "custom")) } })
  try {
    const dir = path.join(r.root, "custom")
    assert.equal(fs.readFileSync(unitIn(dir), "utf8"), OWN_UNIT, "the old unit is back")
    assert.equal(fs.readlinkSync(wantsIn(dir)), unitIn(dir), "and its enable link")
    assert.ok(!fs.existsSync(unitIn(dir) + ".install-backup"))
  } finally { r.cleanup() }
})

test("a replacement the manager does not load keeps the old unit (#40)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager", fails: true,
                      unitDirs: root => [path.join(root, "override", "systemd", "user"),
                                         path.join(root, "manager", "systemd", "user")],
                      before: root => {
                        fs.mkdirSync(path.dirname(unitIn(path.join(root, "override"))), { recursive: true })
                        fs.writeFileSync(unitIn(path.join(root, "override")), "[Unit]\nDescription=someone else's\n")
                        writeUnit(path.join(root, "custom"))
                        enableUnit(path.join(root, "custom"))
                      } })
  try {
    const dir = path.join(r.root, "custom")
    assert.equal(fs.readFileSync(unitIn(dir), "utf8"), OWN_UNIT)
    assert.equal(fs.readlinkSync(wantsIn(dir)), unitIn(dir))
  } finally { r.cleanup() }
})

test("a successful migration removes the old unit and its enable link (#40)", () => {
  const r = install({ configHome: "custom", managerRoot: "manager",
                      before: root => { writeUnit(path.join(root, "custom")); enableUnit(path.join(root, "custom")) } })
  try {
    const dir = path.join(r.root, "custom")
    assert.ok(!fs.existsSync(unitIn(dir)))
    assert.ok(!fs.lstatSync(wantsIn(dir), { throwIfNoEntry: false }))
    assert.ok(!fs.existsSync(unitIn(dir) + ".install-backup"))
  } finally { r.cleanup() }
})

// #41: a systemd/user that links to a directory of another name.
test("a symlinked user unit directory is matched by its resolved path (#41)", () => {
  const r = install({ unitDirs: (root, home) => [path.join(home, ".config", "systemd", "user"),
                                                 path.join(root, "data", "systemd", "user")],
                      before: (root, home) => {
                        fs.mkdirSync(path.join(root, "units"))
                        fs.mkdirSync(path.join(root, "data", "systemd", "user"), { recursive: true })
                        fs.mkdirSync(path.join(home, ".config", "systemd"), { recursive: true })
                        fs.symlinkSync(path.join(root, "units"), path.join(home, ".config", "systemd", "user"))
                      } })
  try {
    assert.ok(fs.existsSync(path.join(r.root, "units", "roon-bridge.service")), "the unit goes to the linked directory")
    assert.ok(!fs.existsSync(path.join(r.root, "data", "systemd", "user", "roon-bridge.service")))
  } finally { r.cleanup() }
})
