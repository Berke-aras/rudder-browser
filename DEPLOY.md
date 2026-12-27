# Deployment Guide (Universal HTTPS & Remote MCP)

Dümen does **not** depend on Tailscale or any single vendor. Any valid HTTPS domain works for WebAuthn passkeys (Face ID / Touch ID / Android biometrics), phone takeover, and optional remote MCP connections.

> **Security invariant:** Fixed operator and agent bearer keys (`http://127.0.0.1:<port>/#...`) are **never** accepted on `--public-origin`. Always access the operator console on loopback (`127.0.0.1`) or over an SSH tunnel (`ssh -L 4450:127.0.0.1:4450 user@server`).

---

## 1. Home PC + Cloudflare Tunnel (no open router ports)

1. Create a Tunnel in Cloudflare Zero Trust pointing `panel.example.com` to `http://127.0.0.1:4450`.
2. Start Dümen locally:
   ```sh
   node local/panel.js --init --vm --passkey --pair --profiles --quarantine \
     --port=4450 --public-origin=https://panel.example.com
   ```
   (Add `--remote-mcp` if AI clients on another machine will connect via MCP.)
3. Open the printed `http://127.0.0.1:4450/#<operator>` link on your PC, click **Yerel cihaz eşle → Bağlantıyı kopyala**, and open the HTTPS link on your phone.

---

## 2. VPS + Caddy (your own domain, automatic TLS)

1. Point an `A`/`AAAA` record for `panel.example.com` to your VPS.
2. Start Dümen bound to loopback only (use `--chrome` on x86_64/KVM-less VPS or `--vm` on ARM64 Linux/macOS):
   ```sh
   node local/panel.js --init --chrome --passkey --pair --remote-mcp --profiles --quarantine \
     --port=4450 --public-origin=https://panel.example.com
   ```
3. Configure Caddy using [deploy/Caddyfile](deploy/Caddyfile) (replace `{$DUMEN_DOMAIN}` or export `DUMEN_DOMAIN=panel.example.com`).
4. Manage operator approvals safely from your laptop over SSH:
   ```sh
   ssh -N -L 4450:127.0.0.1:4450 user@your-vps
   ```
   Then open the operator link printed in the VPS terminal on `http://127.0.0.1:4450/#...`.

---

## 3. Docker Compose (single command)

Set `DUMEN_PUBLIC_ORIGIN=https://panel.example.com` and run with your preferred TLS layer:

- **With Caddy (automatic Let's Encrypt TLS):**
  ```sh
  DUMEN_DOMAIN=panel.example.com DUMEN_PUBLIC_ORIGIN=https://panel.example.com \
    DUMEN_REMOTE_MCP=1 docker compose --profile caddy up -d --build
  ```
- **With Cloudflare Tunnel (zero open ports):**
  ```sh
  DUMEN_PUBLIC_ORIGIN=https://panel.example.com CLOUDFLARE_TUNNEL_TOKEN=... \
    DUMEN_REMOTE_MCP=1 docker compose --profile tunnel up -d --build
  ```
- **Panel only (bring your own Nginx / Traefik / Tailscale):**
  ```sh
  DUMEN_PUBLIC_ORIGIN=https://panel.example.com docker compose up -d --build
  ```

---

## 4. Tailscale / WireGuard (optional private mesh)

If you already use Tailscale, it continues to work out of the box:

```sh
tailscale serve --bg --https=4450 http://127.0.0.1:4450
node local/panel.js --init --vm --passkey --pair --profiles --quarantine \
  --port=4450 --public-origin=https://your-host.your-tailnet.ts.net:4450
```

Stop the rule anytime with `tailscale serve --https=4450 off`.

---

## 5. Connecting Remote AI Clients (Claude / Codex / Gemini / OpenCode / any MCP client)

When the server is started with `--pair --remote-mcp --public-origin=https://panel.example.com`, generate zero-secret MCP client snippets on your workstation:

```sh
node local/mcp-clients.js --remote=https://panel.example.com
```

Each AI client runs `node local/mcp-launch.js --remote=https://panel.example.com`, requests a one-time pairing code, and waits until you click **İzin ver** in the operator panel.
No bearer token or cookie is ever written into MCP config files. Remote MCP clients are **never** auto-approved even if `--auto-approve-local` is enabled.

For single-user local machines where you want AI clients to launch and use Dümen automatically without starting the panel manually:

```sh
node local/mcp-clients.js --auto-start
```

This adds `--auto-start` to `local/mcp-launch.js`, which starts the loopback panel on demand with `--ensure-init --auto-approve-local`. Halt/emergency stop, login/OTP/CAPTCHA handoff, and data-sharing approval remain strictly enforced.

---

## 6. Cache & OS Service Account

- **Cache directory:** Override with `DUMEN_CACHE_DIR=/path/to/cache/dumen` (defaults to `$XDG_CACHE_HOME/dumen` or `~/.cache/dumen`).
- **VM resources:** `DUMEN_VM_MEM` (default `4096`), `DUMEN_VM_CPUS` (default `2`). Accelerator auto-selects `hvf` (Apple Silicon), `kvm` (ARM64 Linux with `/dev/kvm`), or `tcg`.
- **Dedicated non-login service account (macOS & Linux):**
  ```sh
  sudo sh scripts/service-account.sh --install
  sh scripts/service-account.sh --verify
  npm run check:service
  ```
