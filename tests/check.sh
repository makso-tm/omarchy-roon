#!/usr/bin/env bash
# Every check that needs no Omarchy desktop: run locally before a PR, and by CI.
# QML is checked separately with `omarchy plugin validate` and
# `omarchy agent look plugin`, which need the shell.
set -euo pipefail
cd "$(dirname "$0")/.."

failed=0
step() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; failed=1; }

step "unit tests"
node --test --test-timeout=10000 tests/*.test.js || fail "unit tests"

step "bridge syntax"
for f in bridge/*.js; do node --check "$f" || fail "node --check $f"; done

scripts=(bridge/*.sh tests/*.sh)

step "shell syntax"
for f in "${scripts[@]}"; do bash -n "$f" || fail "bash -n $f"; done

step "shellcheck"
if command -v shellcheck >/dev/null; then
  shellcheck "${scripts[@]}" || fail "shellcheck"
else
  echo "shellcheck not installed, skipped (CI runs it)"
fi

step "JSON"
for f in manifest.json i18n/*.json; do
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$f" || fail "invalid JSON: $f"
done

step "translations have the same keys"
node - <<'JS' || fail "translation keys differ"
const fs = require("fs")
const keys = f => {
  const out = []
  const walk = (o, p) => Object.entries(o).forEach(([k, v]) =>
    v && typeof v === "object" ? walk(v, p + k + ".") : out.push(p + k))
  walk(JSON.parse(fs.readFileSync(f, "utf8")), "")
  return new Set(out)
}
const files = fs.readdirSync("i18n").filter(f => f.endsWith(".json")).map(f => "i18n/" + f)
const base = keys("i18n/en.json")
let ok = true
for (const f of files) {
  const k = keys(f)
  const missing = [...base].filter(x => !k.has(x)), extra = [...k].filter(x => !base.has(x))
  if (missing.length || extra.length) {
    ok = false
    console.error(`${f}: missing ${missing.join(", ") || "-"}; extra ${extra.join(", ") || "-"}`)
  } else console.log(`${f}: ${k.size} keys`)
}
process.exit(ok ? 0 : 1)
JS

step "changelog fragments"
for f in changelog.d/*; do
  name=${f#changelog.d/}
  [ "$name" = README.md ] && continue
  [[ "$name" =~ ^[0-9]+-[a-z0-9-]+\.md$ ]] || { fail "$f: name must be <issue>-<short-description>.md"; continue; }
  bad=$(grep -nvE '^(### (Added|Changed|Fixed|Removed|Security|Breaking)|- .+|  .+|)$' "$f" || true)
  [ -z "$bad" ] || fail "$f: only Keep a Changelog headings and bullets: $bad"
  grep -qE '^### ' "$f" || fail "$f: no section heading"
  grep -qE '^- ' "$f" || fail "$f: no entry"
done
echo "ok"

step "manifest version is in the CHANGELOG"
version=$(node -p 'require("./manifest.json").version')
if grep -q "^## \[$version\] - [0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}$" CHANGELOG.md; then
  echo "$version"
else
  fail "CHANGELOG.md has no '## [$version] - YYYY-MM-DD' entry"
fi

echo
if [ "$failed" -ne 0 ]; then echo "Some checks failed."; exit 1; fi
echo "All checks passed."
