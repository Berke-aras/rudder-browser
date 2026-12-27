#!/bin/sh
# Explicit preparation only. Boot never uses the network.
set -eu
cd "$(dirname "$0")"
src=$PWD
cache="${DUMEN_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/dumen}"
sha256_check() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "$1" --quiet
  else
    shasum -a 256 -c "$1" --quiet
  fi
}
mkdir -p "$cache/apk"
cd "$cache"
base=https://dl-cdn.alpinelinux.org/alpine/v3.23
get() {
  if [ ! -f "$2" ]; then
    curl -fsSL --proto '=https' --retry 2 "$base/$1" -o "$2.part"
    mv "$2.part" "$2"
  fi
}
for file in vmlinuz-virt initramfs-virt; do get "releases/aarch64/netboot/$file" "$file"; done
fs=alpine-minirootfs-3.23.8-aarch64.tar.gz
get "releases/aarch64/$fs" "$fs"
while read -r path; do get "$path" "apk/${path##*/}"; done < "$src/packages.txt"
sha256_check "$src/SHA256SUMS"
