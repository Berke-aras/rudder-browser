#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cache="${DUMEN_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/dumen}"
src=$PWD

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}

vm_os=$(uname -s)
vm_arch=$(uname -m)
vm_mem="${DUMEN_VM_MEM:-4096}"
vm_cpus="${DUMEN_VM_CPUS:-2}"
if [ "$vm_os" = "Darwin" ] && [ "$vm_arch" = "arm64" ]; then
  vm_accel=hvf
  vm_cpu=host
elif [ "$vm_os" = "Linux" ] && [ "$vm_arch" = "aarch64" ] && [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
  vm_accel=kvm
  vm_cpu=host
else
  vm_accel=tcg
  vm_cpu=max
fi

sum=$(sha256 "$src/vm/SHA256SUMS" | awk '{print substr($1,1,16)}')
initrd_base="$cache/initramfs-$sum.cpio"
initrd_sha="$initrd_base.sha256"
rootfs="$cache/rootfs-$sum.tar"
rootsha="$rootfs.sha256"
mkdir -p "$cache"
tmp=$(mktemp -d "$cache/boot.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

build_rootfs() {
  (cd "$cache" && sha256 -c "$src/vm/SHA256SUMS" --quiet)
  gzip -dc "$cache/initramfs-virt" > "$tmp/initrd.cpio"
  (cd "$tmp" && sha256 initrd.cpio) | sed "s/initrd.cpio$/initramfs-$sum.cpio/" > "$tmp/initrd.cpio.sha256"
  cp "$tmp/initrd.cpio" "$tmp/build.img"
  (cd "$cache" && (echo apk; awk '$2 ~ /^apk\// {print $2}' "$src/vm/SHA256SUMS") | cpio -o -H newc 2>/dev/null) >> "$tmp/build.img"
  cp vm/init "$tmp/dumen"
  chmod 755 "$tmp/dumen"
  cp "$cache"/alpine-minirootfs-3.23.8-aarch64.tar.gz "$tmp/root.tar.gz"
  (cd "$tmp" && find dumen root.tar.gz | cpio -o -H newc 2>/dev/null) >> "$tmp/build.img"
  node --input-type=module -e 'import {closeSync,ftruncateSync,openSync} from "node:fs"; const fd=openSync(process.argv[1],"w"); ftruncateSync(fd,1024*1024*1024); closeSync(fd);' "$tmp/rootfs.raw"
  qemu-system-aarch64 -machine "virt,accel=$vm_accel" -cpu "$vm_cpu" -smp "$vm_cpus" -m "$vm_mem" -nic none \
    -display none -monitor none -serial stdio -no-reboot -kernel "$cache/vmlinuz-virt" \
    -initrd "$tmp/build.img" -drive "file=$tmp/rootfs.raw,format=raw,if=virtio" \
    -append "console=ttyAMA0 quiet rdinit=/dumen panic=1 dumen_build" > "$tmp/build.serial" 2>&1 || { cat "$tmp/build.serial"; exit 1; }
  tr -d '\r' < "$tmp/build.serial" | grep -qx 'DUMEN BUILD PASS' || { cat "$tmp/build.serial"; exit 1; }
  node --input-type=module -e '
    import {closeSync,fstatSync,ftruncateSync,openSync,readSync} from "node:fs";
    const fd = openSync(process.argv[1], "r+");
    const size = fstatSync(fd).size;
    const chunk = 1024 * 1024;
    const buf = Buffer.alloc(chunk);
    let end = 0;
    for (let pos = size; pos > 0; pos -= chunk) {
      const start = Math.max(0, pos - chunk);
      const len = pos - start;
      readSync(fd, buf, 0, len, start);
      let idx = len - 1;
      while (idx >= 0 && buf[idx] === 0) idx--;
      if (idx >= 0) { end = start + idx + 1; break; }
    }
    if (!end) throw Error("empty_rootfs");
    const aligned = Math.min(size, Math.ceil((end + 2048) / 512) * 512);
    ftruncateSync(fd, aligned);
    closeSync(fd);
  ' "$tmp/rootfs.raw"
  (cd "$tmp" && sha256 rootfs.raw) | sed "s/rootfs.raw$/rootfs-$sum.tar/" > "$tmp/rootfs.raw.sha256"
  mv "$tmp/initrd.cpio" "$initrd_base"
  mv "$tmp/initrd.cpio.sha256" "$initrd_sha"
  mv "$tmp/rootfs.raw" "$rootfs"
  mv "$tmp/rootfs.raw.sha256" "$rootsha"
}

if [ -f "$rootfs" ] && [ -f "$rootsha" ] && [ -f "$initrd_base" ] && [ -f "$initrd_sha" ] &&
   (cd "$cache" && sha256 -c "$rootsha" "$initrd_sha" --quiet 2>/dev/null); then
  :
else
  build_rootfs
fi

cp "$initrd_base" "$tmp/boot.img"
cp vm/init "$tmp/dumen"
chmod 755 "$tmp/dumen"
mkdir "$tmp/site"
cp vm/screen.js "$tmp/site/"
cp -R public package.json server.js controller.js "$tmp/site/"
mode=dumen_rootfs
case "${1:-}" in
  view) mode="$mode dumen_view"; export DUMEN_VIEW=1 ;;
  panel) mode="$mode dumen_view dumen_panel"; export DUMEN_VIEW=1 DUMEN_PANEL=1 ;;
  egress)
    sock=${2:?missing socket}
    trap_port=${3:?missing trap port}
    panel_port=${4:?missing panel port}
    cp vm/guest-proxy.js vm/egress-probe.js "$tmp/site/"
    mode="$mode dumen_egress dumen_trap=$trap_port dumen_panel_port=$panel_port"
    ;;
  profile)
    prof_disk=${2:?missing profile disk}
    prof_action=${3:?missing profile action}
    prof_val=${4:-}
    cp vm/profile-probe.js "$tmp/site/"
    mode="$mode dumen_profile dumen_prof_action=$prof_action dumen_prof_val=$prof_val"
    ;;
esac
(cd "$tmp" && find dumen site | cpio -o -H newc 2>/dev/null) >> "$tmp/boot.img"
set -- qemu-system-aarch64 -machine "virt,accel=$vm_accel" -cpu "$vm_cpu" -smp "$vm_cpus" -m "$vm_mem" -nic none \
  -display none -monitor none -serial stdio -no-reboot -kernel "$cache/vmlinuz-virt" \
  -initrd "$tmp/boot.img" -drive "file=$rootfs,format=raw,readonly=on,if=virtio" \
  -append "console=ttyAMA0 quiet rdinit=/dumen panic=1 $mode"
if [ -n "${prof_disk:-}" ]; then
  set -- "$@" -drive "file=$prof_disk,format=raw,if=virtio"
fi
if [ "${1##*/}" = qemu-system-aarch64 ] && [ -n "${sock:-}" ]; then
  set -- "$@" -device virtio-serial-pci \
    -chardev "socket,id=egress,path=$sock,server=off" \
    -device virtserialport,chardev=egress,name=dumen.egress
fi
if [ "${DUMEN_VIEW:-}" = 1 ]; then
  exec node vm/view.js "$@"
else
  exec "$@"
fi
