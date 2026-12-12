#!/usr/bin/env bash
# Checks the changelog fragments in a directory (default: changelog.d).
# Prints each problem and exits 1 if there is any; prints "ok" and exits 0 otherwise.
# See changelog.d/README.md for the format. Run by tests/check.sh.
set -euo pipefail

dir=${1:-changelog.d}
bad=0
problem() { printf 'FAIL: %s\n' "$1" >&2; bad=1; }

# A missing directory (or a plain file in its place) is an error, not an empty set.
[ -d "$dir" ] || { problem "$dir: not a directory"; exit 1; }

# Dot-files are checked too: a hidden fragment must not slip past the name rule.
shopt -s dotglob
for f in "$dir"/*; do
  [ -e "$f" ] || continue
  name=${f##*/}
  [ "$name" = README.md ] && continue
  [[ "$name" =~ ^([0-9]+)-[a-z0-9-]+\.md$ ]] || { problem "$f: name must be <issue>-<short-description>.md"; continue; }
  issue=$((10#${BASH_REMATCH[1]}))
  # Entries sit under a Keep a Changelog heading and end with a reference list that
  # includes the fragment's own issue: "(#12)." or "(#13, #12)".
  problems=$(awk -v issue="$issue" '
    function refs(line,   list, n, i, parts) {
      if (!match(line, /\(#[0-9]+(, #[0-9]+)*\)\.?$/)) return 0
      list = substr(line, RSTART + 1, RLENGTH - 1)
      gsub(/[()#. ]/, "", list)
      n = split(list, parts, ",")
      for (i = 1; i <= n; i++) if (parts[i] + 0 == issue) return 2
      return 1
    }
    function done_entry() {
      if (open && ref == 0) print "line " start ": the entry does not end with its issue, as (#" issue ")"
      if (open && ref == 1) print "line " start ": the entry does not cite issue #" issue ", the number in the file name"
      open = 0
    }
    # A heading with no entry under it would leave an empty section in the release notes.
    function done_section() {
      if (heading && !count) print "line " heading ": the ### heading has no entry under it"
      heading = 0
    }
    # Fragments saved with CRLF line endings are valid: drop the trailing \r.
    { sub(/\r$/, "") }
    /^### (Added|Changed|Fixed|Removed|Security|Breaking)$/ { done_entry(); done_section(); section = 1; heading = NR; count = 0; next }
    /^- ./ { done_entry(); if (!section) print "line " NR ": entry before the first ### heading"
             open = 1; start = NR; entries++; count++; ref = refs($0); next }
    /^  ./ { if (!open) print "line " NR ": indented line outside an entry"
             ref = refs($0); next }
    /^$/   { next }
    { print "line " NR ": only ### headings (Added, Changed, Fixed, Removed, Security, Breaking) and - entries" }
    END { done_entry(); done_section(); if (!section) print "no ### heading"; if (!entries) print "no entry" }
  ' "$f")
  [ -z "$problems" ] || problem "$f: ${problems//$'\n'/; }"
done

[ "$bad" -eq 0 ] || exit 1
echo "ok"
