// Tests for tests/changelog-fragments.sh, run with `node --test tests/*.test.js`
"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

const script = path.join(__dirname, "changelog-fragments.sh")

// Writes the given fragments into a fresh directory and runs the checker on it.
function check(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "changelog-"))
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    const r = spawnSync("bash", [script, dir], { encoding: "utf8" })
    return { code: r.status, out: r.stdout, err: r.stderr }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function passes(files) {
  const r = check(files)
  assert.equal(r.code, 0, r.err)
  assert.equal(r.out, "ok\n")
}

function fails(files, message) {
  const r = check(files)
  assert.equal(r.code, 1)
  assert.doesNotMatch(r.out, /ok/)
  assert.match(r.err, message)
}

test("valid fragments pass", () => {
  passes({})
  passes({ "README.md": "anything" })
  passes({ "12-fix.md": "### Fixed\n- A thing works (#12).\n" })
  passes({ "12-fix.md": "### Fixed\n- A thing works (#13, #12).\n" })
  passes({ "12-fix.md": "### Fixed\n- A thing that is long\n  works again (#12)\n\n### Added\n- Another (#12, #13).\n" })
  passes({ "012-fix.md": "### Fixed\n- Leading zeros in the name (#12).\n" })
})

test("CRLF line endings are accepted like LF", () => {
  const lf = "### Fixed\n- A thing that is long\n  works again (#13, #12).\n\n### Added\n- Another (#12).\n"
  passes({ "12-fix.md": lf })
  passes({ "12-fix.md": lf.replace(/\n/g, "\r\n") })
  fails({ "12-fix.md": "### Fixed\r\n- A thing works (#13).\r\n" }, /does not cite issue #12/)
})

test("a missing directory or a plain file fails", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "changelog-"))
  try {
    const file = path.join(base, "file")
    fs.writeFileSync(file, "")
    for (const target of [path.join(base, "missing"), file]) {
      const r = spawnSync("bash", [script, target], { encoding: "utf8" })
      assert.equal(r.status, 1)
      assert.doesNotMatch(r.stdout, /ok/)
      assert.match(r.stderr, /not a directory/)
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test("an entry must cite the issue in its file name", () => {
  fails({ "12-fix.md": "### Fixed\n- A thing works (#13).\n" }, /does not cite issue #12/)
  fails({ "12-fix.md": "### Fixed\n- A thing works (#120).\n" }, /does not cite issue #12/)
  fails({ "12-fix.md": "### Fixed\n- A thing that is long\n  works again (#13).\n" }, /line 2: .*does not cite issue #12/)
  fails({ "12-fix.md": "### Fixed\n- First (#12).\n- Second (#13).\n" }, /line 3: .*does not cite issue #12/)
})

test("malformed fragments fail without printing ok", () => {
  fails({ "fix.md": "### Fixed\n- A thing (#1).\n" }, /name must be/)
  fails({ "12-fix.md": "- Before a heading (#12).\n### Fixed\n- A thing (#12).\n" }, /before the first ### heading/)
  fails({ "12-fix.md": "### Fixed\n- No reference.\n" }, /does not end with its issue/)
  fails({ "12-fix.md": "### Fixed\n- Reference (#12) then\n  more text.\n" }, /does not end with its issue/)
  fails({ "12-fix.md": "### Misc\n- A thing (#12).\n" }, /only ### headings/)
  fails({ "12-fix.md": "### Fixed\n" }, /no entry/)
  fails({ "12-fix.md": "### Fixed\n" }, /line 1: the ### heading has no entry/)
  // One bad fragment fails the run even when another is fine.
  fails({ "12-fix.md": "### Fixed\n- Fine (#12).\n", "13-bad.md": "### Fixed\n- Bad (#12).\n" }, /13-bad.md/)
})

test("every section heading needs an entry", () => {
  fails({ "12-fix.md": "### Fixed\n- A thing (#12).\n\n### Breaking\n" }, /line 4: the ### heading has no entry/)
  fails({ "12-fix.md": "### Fixed\n- A thing (#12).\n### Breaking" }, /line 3: the ### heading has no entry/)
  fails({ "12-fix.md": "### Breaking\n\n### Fixed\n- A thing (#12).\n" }, /line 1: the ### heading has no entry/)
  passes({ "12-fix.md": "### Fixed\n- A thing (#12).\n\n### Breaking\n- Another (#12).\n" })
})

test("dot-files are checked against the name rule", () => {
  fails({ ".12-fix.md": "### Fixed\n- A thing (#12).\n" }, /\.12-fix\.md: name must be/)
  fails({ ".hidden": "" }, /name must be/)
})
