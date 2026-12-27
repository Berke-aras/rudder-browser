#!/bin/sh
set -eu
# Build only source, lockfiles, documentation and reproducible synthetic tests.
cd "$(dirname "$0")/.."
root=$PWD
cache="${DUMEN_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/dumen}"
mkdir -p "$cache"
tmp=$(mktemp -d "$cache/release.XXXXXX")
cleanup() {
  case "$tmp" in
    "$cache"/release.??????) node --input-type=module -e 'import {rmSync} from "node:fs";rmSync(process.argv[1],{recursive:true})' "$tmp" ;;
  esac
}
trap cleanup EXIT
export COPYFILE_DISABLE=1
export npm_config_cache="$cache/npm"
archive="$tmp/Dumen.zip"
zip -q "$archive" *.md LICENSE .gitignore 'Dümen.command' Dockerfile docker-compose.yml package*.json controller.js server.js \
  local/*.js public/*.css public/*.html public/*.js vm/*.js vm/*.html vm/*.sh vm/init vm/packages.txt vm/SHA256SUMS \
  test/*.js test-support/*.js checks/*.js checks/*.sh checks/k09-*.json checks/sdk/*.js checks/sdk/package*.json scripts/*.sh deploy/*
unzip -tq "$archive"
if unzip -Z1 "$archive" | grep -Eq '(^|/)(node_modules|\.runtime|\.env|\.git/)|\.(log|db|sqlite|key|pem|png|har)$'; then exit 1; fi
mkdir "$tmp/clean"
unzip -q "$archive" -d "$tmp/clean"
cd "$tmp/clean"
test -x './Dümen.command'
npm ci --ignore-scripts --offline --no-fund --no-audit
(cd checks/sdk && npm ci --ignore-scripts --offline --no-fund --no-audit)
npm test
npm run check:try
npm run check:sdk
npm run check:measure
cmp .runtime/bytes.json checks/k09-result-bytes.json
cd "$root"
if [ "${1:-}" = --save ]; then
  name="Dumen-$(date +%Y%m%d-%H%M%S).zip"
  test ! -e "../$name"
  cp "$archive" "../$name"
  shasum -a 256 "../$name" 2>/dev/null || sha256sum "../$name"
fi
echo 'K15 · temiz yerel kurulum geçti'
