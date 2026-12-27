# Rudder (Dümen)

**English** | [Türkçe](README.tr.md)

**Low-token, isolated, phone-manageable shared browser for AI agents.**

Rudder gives AI clients (**Claude Code**, **Claude Desktop**, **Codex**, **Antigravity**, **Gemini CLI**, **OpenCode**, **Cursor**, or any MCP client) a single tiny browser tool (**465 B schema**, **0 images**). When a site needs login, OTP, 2FA, Turnstile, or reCAPTCHA, Rudder escalates to a visible isolated browser so **you** complete the step securely from your phone using WebAuthn passkeys (Face ID / Touch ID / Android biometrics) — without ever leaking passwords, cookies, or screenshots into the AI context.

---

## 30-Second Quick Start

Requires **Node.js 22+**.

```sh
git clone https://github.com/Berke-aras/rudder-browser.git
cd rudder-browser
npm ci
npm run setup
```

`npm run setup` detects your installed AI clients and adds a zero-secret MCP entry with `--auto-start`. **Restart your AI clients once** — from then on, any AI can launch and use Rudder on demand without asking you to open a terminal or click approve.

*(Optional isolated ARM64 VM mode: install `qemu-system-aarch64` and run `sh vm/fetch.sh`. For previewing without writing files, run `node local/setup.js --dry-run`.)*

---

## Why Rudder? (Measured Token Efficiency)

Measured on `gemma4:e4b-it-qat` (20 realistic Turkish web pages × 2 modes = 40 calls, [checks/k09-long-2026-12-27.json](checks/k09-long-2026-12-27.json)):

| Metric | Raw Page Text | Rudder Compact Output | Improvement |
| --- | ---: | ---: | ---: |
| Tool schema overhead | Typical MCP: ~3,000–6,000+ tok | **465 B (~115 tok)** | Tiny fixed floor |
| Screenshots sent to AI | Common | **0 images** | Zero vision cost |
| Median input tokens (long pages) | `1,622.5` | **`239`** | **`85.27%` fewer tokens** |
| Median payload bytes (long pages) | `4,222.5 B` | **`764 B`** | **`81.91%` smaller** |
| Task accuracy (small local model) | `13 / 20` (65%) | **`20 / 20` (100%)** | Noise removed |
| Short invoice pages ([k09-result-bytes.json](checks/k09-result-bytes.json)) | `1,004 B` (12/20) | **`764 B` (20/20)** | **`23.9%` smaller** |
| Live phone takeover traffic | — | **`72–96 B` / req, `17–23 ms`** | Measured on iOS Safari |

---

## How It Works

```text
AI Client (Claude / Codex / Gemini / OpenCode / Cursor)
  └─ single MCP tool (`dumen`, 465 B, zero secrets)
       ├─ public read-only page → compact structured result (no DOM / no images)
       └─ login / OTP / CAPTCHA → visible isolated browser (`-nic none` QEMU VM)
            └─ your phone (HTTPS + WebAuthn passkey) → you take over → share selected fields only
```

---

## Run Anywhere (No Tailscale Required)

Rudder works with **any** valid HTTPS domain — home PC, VPS, or Docker. See [DEPLOY.md](DEPLOY.md) for copy-paste setups:

- **Home PC + Cloudflare Tunnel** (no open router ports)
- **VPS + Caddy** (automatic Let's Encrypt TLS)
- **Docker Compose** (`--profile caddy` or `--profile tunnel`)
- **Tailscale / WireGuard** (optional private mesh)

For connecting AI clients on a workstation to a remote Rudder server:

```sh
node local/setup.js --remote=https://panel.example.com
```

*(Remote HTTPS MCP clients always require explicit operator approval — `--auto-approve-local` applies strictly to `127.0.0.1` loopback.)*

---

## Security Design

- **No CAPTCHA bypassing or auto-solving:** Human-only challenges are always handed off to the operator's phone.
- **NIC-less ARM64 QEMU VM (`-nic none`):** Host-enforced egress filtering (`local/vm-egress.js`, `local/https-egress.js`) blocks localhost, private LAN, link-local metadata, CGNAT ranges, and DNS rebinding.
- **Encrypted profile vault (`local/profile.js`):** Per-account AES-256-GCM blobs (`DUMNPROF` v1) with separated `0600` keys, forced password-manager/autofill/sync disabled, and secure overwrite on `forget()`.
- **Fail-closed file quarantine (`local/quarantine.js`):** Content-byte sniffing (rejects active PDF tokens, archives, executables, HTML/SVG, EICAR), SHA-256 verification, 24h TTL, optional ClamAV-compatible bridge (`local/scanner.js`).
- **Universal HTTPS + WebAuthn (`local/origin.js`, `local/passkey.js`):** Any valid HTTPS domain, HSTS headers, rate-limited `/claim`, `/proof`, `/connect`. Fixed operator/agent bearer keys are **never** accepted on public origins.
- **Emergency stop (`halt`):** Overrides auto-approve, kills active tunnels, wipes active work directories, and pauses the queue until manually resumed.
- **OS service account isolation (`scripts/service-account.sh`):** macOS (`dscl`) and Linux (`useradd`) `_dumen` non-login helper + macOS `sandbox-exec` check.

---

## Verification & Checks

| Command | What it verifies |
| --- | --- |
| `npm test` | Full unit, security, leak, egress, profile, quarantine, origin, setup & remote-MCP suite |
| `npm run check:mcp-clients` | Official MCP SDK pairing + `--auto-start` on-demand launch check |
| `npm run check:isolation` | macOS `sandbox-exec` boundary & shared-UID preflight gate |
| `npm run check:service` | `_dumen` OS service account isolation check (macOS & Linux) |
| `npm run check:env` | Read-only platform, cache, QEMU/KVM/HVF & isolation audit |
| `npm run check:view` | Real NIC-less ARM64 QEMU boot & first-frame check (<5 s target on Apple Silicon) |
| `npm run check:vm-egress` | End-to-end VM egress gateway & kill-switch lab |
| `npm run check:vm-profile` | 4-session encrypted profile persistence & wipe inside NIC-less ARM64 Chromium |
| `npm run check:release` | Clean offline archive build + full test + SDK + exact `k09-result-bytes.json` check |

---

## Documentation

- [README.tr.md](README.tr.md) — Türkçe tam rehber
- [DEPLOY.md](DEPLOY.md) — Universal HTTPS deployment (Cloudflare Tunnel, Caddy, Docker, Tailscale, Remote MCP)
- [GUVENLIK.md](GUVENLIK.md) — Security model & invariants (TR)
- [PROTOKOL.md](PROTOKOL.md) — API, pairing, and MCP protocol specification (TR)
- [KABUL.md](KABUL.md) — Acceptance criteria & measured verification logs (TR)
- [IPHONE-LAB.md](IPHONE-LAB.md) — Physical mobile device passkey & takeover test guide (TR)

## License

[MIT](LICENSE)
