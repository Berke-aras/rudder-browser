#!/bin/sh
set -eu

# K15 non-login OS service account (_dumen) helper for macOS and Linux.
USER_NAME=_dumen
SERVICE_ROOT=/var/dumen
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
OS_NAME=$(uname -s)

status_json() {
  node --input-type=module -e '
    import {execFileSync} from "node:child_process";
    import {existsSync} from "node:fs";
    import {pathToFileURL} from "node:url";
    const {preflightIsolation} = await import(pathToFileURL(process.argv[1]).href);
    const user = process.argv[2];
    const root = process.argv[3];
    const osName = process.argv[4];
    let serviceUid = null;
    try {
      if (osName === "Darwin") {
        const out = execFileSync("dscl", [".", "-read", `/Users/${user}`, "UniqueID"], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
        const m = out.match(/UniqueID:\s*(\d+)/);
        if (m) serviceUid = Number(m[1]);
      } else {
        const out = execFileSync("id", ["-u", user], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
        if (/^\d+$/.test(out.trim())) serviceUid = Number(out.trim());
      }
    } catch {}
    const agentUid = process.getuid();
    if (serviceUid === null) {
      console.log(JSON.stringify({os: osName, user, serviceRoot: root, exists: false, pilotAllowed: false, agentUid, serviceUid: null, reason: "service_user_missing"}));
    } else if (!existsSync(root)) {
      console.log(JSON.stringify({os: osName, user, serviceRoot: root, exists: true, pilotAllowed: false, agentUid, serviceUid, reason: "service_root_missing"}));
    } else {
      const check = preflightIsolation({serviceRoot: root, agentUid, serviceUid});
      console.log(JSON.stringify({os: osName, user, serviceRoot: root, exists: true, ...check}));
    }
  ' "$REPO_DIR/local/isolation.js" "$USER_NAME" "$SERVICE_ROOT" "$OS_NAME"
}

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "Hata: Bu komut yönetici yetkisi gerektirir (sudo sh scripts/service-account.sh $1)." >&2
    exit 1
  fi
}

lookup_uid() {
  if [ "$OS_NAME" = "Darwin" ]; then
    dscl . -read "/Users/$USER_NAME" UniqueID 2>/dev/null | awk '{print $2}'
  else
    id -u "$USER_NAME" 2>/dev/null || true
  fi
}

case "${1:---status}" in
  --status)
    status_json
    ;;
  --install)
    require_root --install
    if [ "$OS_NAME" = "Darwin" ]; then
      if ! dscl . -read "/Users/$USER_NAME" UniqueID >/dev/null 2>&1; then
        free_uid=
        for cand in $(seq 400 499); do
          if ! dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$cand"; then
            free_uid=$cand
            break
          fi
        done
        if [ -z "$free_uid" ]; then echo "Boş servis UID bulunamadı (400-499)." >&2; exit 1; fi
        dscl . -create "/Users/$USER_NAME"
        dscl . -create "/Users/$USER_NAME" UserShell /usr/bin/false
        dscl . -create "/Users/$USER_NAME" RealName "Dumen Service"
        dscl . -create "/Users/$USER_NAME" UniqueID "$free_uid"
        dscl . -create "/Users/$USER_NAME" PrimaryGroupID 0
        dscl . -create "/Users/$USER_NAME" NFSHomeDirectory /var/empty
        dscl . -create "/Users/$USER_NAME" IsHidden 1
      fi
      group_name=wheel
    elif [ "$OS_NAME" = "Linux" ]; then
      if ! id -u "$USER_NAME" >/dev/null 2>&1; then
        useradd --system --shell /usr/sbin/nologin --home-dir /nonexistent --no-create-home "$USER_NAME"
      fi
      group_name=$(id -gn "$USER_NAME")
    else
      echo "Desteklenmeyen işletim sistemi: $OS_NAME" >&2
      exit 1
    fi
    mkdir -p "$SERVICE_ROOT" "$SERVICE_ROOT/profiles" "$SERVICE_ROOT/keys" "$SERVICE_ROOT/quarantine"
    chown -R "$USER_NAME:$group_name" "$SERVICE_ROOT"
    chmod 700 "$SERVICE_ROOT" "$SERVICE_ROOT/profiles" "$SERVICE_ROOT/keys" "$SERVICE_ROOT/quarantine"
    echo "Kuruldu: $USER_NAME ve $SERVICE_ROOT (0700)."
    status_json
    ;;
  --verify)
    svc_uid=$(lookup_uid)
    if [ -z "$svc_uid" ]; then
      echo "FAIL: $USER_NAME yok." >&2
      exit 1
    fi
    cur_uid=$(id -u)
    if [ "$svc_uid" = "$cur_uid" ]; then
      echo "FAIL: aynı UID ($cur_uid)." >&2
      exit 1
    fi
    if [ -r "$SERVICE_ROOT" ] && [ "$cur_uid" -ne 0 ]; then
      echo "FAIL: mevcut kullanıcı $SERVICE_ROOT dizinini okuyabiliyor." >&2
      exit 1
    fi
    echo "PASS: $USER_NAME (uid=$svc_uid != $cur_uid) ve $SERVICE_ROOT yalıtımlı."
    ;;
  --uninstall)
    require_root --uninstall
    rm -rf "$SERVICE_ROOT"
    if [ "$OS_NAME" = "Darwin" ]; then
      if dscl . -read "/Users/$USER_NAME" UniqueID >/dev/null 2>&1; then
        dscl . -delete "/Users/$USER_NAME"
      fi
    elif [ "$OS_NAME" = "Linux" ]; then
      if id -u "$USER_NAME" >/dev/null 2>&1; then
        userdel "$USER_NAME"
      fi
    fi
    echo "Kaldırıldı: $USER_NAME ve $SERVICE_ROOT."
    ;;
  *)
    echo "Kullanım: $0 --status | --install | --verify | --uninstall" >&2
    exit 1
    ;;
esac
