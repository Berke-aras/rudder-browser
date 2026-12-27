#!/bin/sh
cd "$(dirname "$0")" || exit 1
PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
export PATH
if ! command -v node >/dev/null || ! command -v qemu-system-aarch64 >/dev/null || [ ! -d node_modules/playwright ]; then
  echo 'Dümen kurulumu eksik. README.md içindeki yerel kurulum adımlarını kontrol et.'
  exit 1
fi
exec node local/demo.js
