#!/usr/bin/env bash
# Fetches the bridge's dependencies into bridge/node_modules at pinned
# versions. There is no npm on this machine, so the Roon Labs libraries come
# straight from GitHub at fixed commits and `ws` from the npm registry with
# its published sha512 checked. node_modules is never committed.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
rm -rf node_modules.new
mkdir -p node_modules.new
cd node_modules.new

roon_lib() { # name commit
  mkdir "$1"
  git -C "$1" init -q
  git -C "$1" fetch -q --depth 1 "https://github.com/RoonLabs/$1" "$2"
  git -C "$1" checkout -q --detach "$2"
  [ "$(git -C "$1" rev-parse HEAD)" = "$2" ] || { echo "$1: unexpected commit" >&2; exit 1; }
  rm -rf "$1/.git"
}

roon_lib node-roon-api           055dae6c2ac45b6c738aa3b9e5ac1fd722ed60e8
roon_lib node-roon-api-status    504c918d6da267e03fbb4337befa71ca3d3c7526
roon_lib node-roon-api-transport 2ee60008a4cdb90c34ff3de58bb4b949067f1d20
roon_lib node-roon-api-image     a5f0efaf2dfb5457e91abe326c3a40d865131d32
roon_lib node-roon-api-browse    98adcbaba3a30fd6ce109c1f04cd361536143222

WS_VERSION=8.23.1
WS_SHA512=1rzWDSN0NOi3tpwgHsQExjWRoKUGtjCkJ2gZRaaRtzhYLboMytOI9pj9PU7yCgY37auqdd4OyLofZDbkeuZmPA==
curl -fsSL "https://registry.npmjs.org/ws/-/ws-${WS_VERSION}.tgz" -o ws.tgz
[ "$(openssl dgst -sha512 -binary ws.tgz | base64 -w0)" = "$WS_SHA512" ] || { echo "ws: checksum mismatch" >&2; exit 1; }
mkdir ws && tar -xzf ws.tgz -C ws --strip-components=1 && rm ws.tgz

# node-roon-api only needs uuid.v4() (for discovery); Node has it built in.
mkdir node-uuid
echo 'module.exports = { v4: () => require("crypto").randomUUID() };' > node-uuid/index.js
echo '{"name":"node-uuid","version":"1.4.8-shim","main":"index.js"}' > node-uuid/package.json

# Lets install.sh tell when the pinned set has changed.
sha256sum ../fetch-deps.sh | cut -d' ' -f1 > .pinned

cd ..
rm -rf node_modules
mv node_modules.new node_modules
echo "dependencies ready in $(pwd)/node_modules"
