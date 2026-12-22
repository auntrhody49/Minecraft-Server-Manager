<div align="center">
  <img src="packages/renderer/public/app-icon.png" alt="Minecraft Server Manager Logo" width="96" height="96" />
  <h1>Minecraft Server Manager</h1>
  <p>
    <strong>A modern, local-first Windows desktop control panel for self-hosted Minecraft servers.</strong><br />
    Manage multiple modded and vanilla servers with a customizable web-host-inspired UI, safe verified backups, Wake-on-LAN pre-login boot support, and encrypted remote sharing.
  </p>

  <p>
    <a href="https://github.com/auntrhody49/Minecraft-Server-Manager/releases">
      <img src="https://img.shields.io/github/v/release/auntrhody49/Minecraft-Server-Manager?include_prereleases&style=flat-square&color=10b981&label=Latest%20Release" alt="Latest Release" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-3b82f6?style=flat-square" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0ea5e9?style=flat-square" alt="Platform: Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Built%20With-Electron%20%7C%20React%20%7C%20Node.js-6366f1?style=flat-square" alt="Stack" />
  </p>

  <p>
    <a href="#installation">Installation</a> &middot;
    <a href="#quick-start">Quick Start</a> &middot;
    <a href="#features">Features</a> &middot;
    <a href="#backups--cloud-sync">Backups</a> &middot;
    <a href="#remote-server-sharing">Remote Sharing</a> &middot;
    <a href="#wake-on-lan-pre-login-boot-service">Pre-Login Boot</a> &middot;
    <a href="#building-from-source">Build from Source</a>
  </p>
</div>

---

## Overview

Managing multiple locally hosted Minecraft servers through File Explorer, batch scripts, and Windows Task Scheduler quickly becomes tedious and error-prone. **Minecraft Server Manager** wraps your existing server folders in a clean, customizable desktop panel—without moving files, rewriting your directory layout, or requiring a third-party cloud account.

- **Zero Folder Mutation:** Imports existing Fabric, Forge, NeoForge, Paper, Spigot, Purpur, and Vanilla server directories strictly as-is.
- **Local-First Architecture:** Runs a lightweight background daemon bound exclusively to `127.0.0.1` (`47821`) with a locally generated 256-bit auth token.
- **Built for Power Users & Friends:** Run servers headless before Windows login via Wake-on-LAN, schedule verified local + Google Drive backups, and securely share individual servers with friends using single-use pinned-TLS invite codes.

---

## Supported Server Types

| Server Loader | Detection & Native Layout | Mod / Plugin Management | Config Support |
| :--- | :--- | :--- | :--- |
| **Fabric** | `.fabric/`, `fabric-server-launch.jar`, launcher properties | `mods/` (`.jar` ↔ `.jar.disabled`) | `server.properties`, JSON, TOML, YAML |
| **Forge** | `libraries/net/minecraftforge/...`, `@user_jvm_args.txt`, `@win_args.txt` | `mods/` (`.jar` ↔ `.jar.disabled`) | `server.properties`, `config/`, `serverconfig/` |
| **NeoForge** | `libraries/net/neoforged/...`, `@user_jvm_args.txt`, `@win_args.txt` | `mods/` (`.jar` ↔ `.jar.disabled`) | `server.properties`, `config/`, `serverconfig/` |
| **Paper / Purpur / Spigot** | Paper/Purpur/Spigot JARs & `config/paper-*.yml` | `plugins/` (`.jar` ↔ `.jar.disabled`) | `server.properties`, `spigot.yml`, `bukkit.yml`, Paper YAML |
| **Vanilla** | Official `server.jar` & standard properties | — | `server.properties`, `ops.json`, `whitelist.json`, ban lists |

---

## Installation

### Download the Windows Installer

1. Go to the [**Releases**](https://github.com/auntrhody49/Minecraft-Server-Manager/releases) page and download **`msm-installer.exe`** (and optionally `SHA256SUMS.txt`).
2. *(Optional)* Verify the installer checksum in PowerShell:
   ```powershell
   Get-FileHash .\msm-installer.exe -Algorithm SHA256
   ```
   Compare the output against `SHA256SUMS.txt` from the same release.
3. Run `msm-installer.exe`, choose your installation directory, and finish the setup wizard.

> **Note on Windows SmartScreen:** Because this is a free, open-source project without a paid commercial Authenticode certificate, Windows Defender SmartScreen may show *"Windows protected your PC"* on first launch. Click **More info → Run anyway** after verifying the SHA-256 hash against the GitHub Release, or [build from source](#building-from-source) directly.

### Automatic Updates

Minecraft Server Manager checks GitHub Releases automatically every 6 hours (or manually under **Settings → Updates**). When a new version is released, an **Update Available** banner appears at the top of the app. Clicking **Update Now** downloads the new installer over HTTPS, verifies its SHA-256 digest against `SHA256SUMS.txt` in constant time, upgrades in-place, and restarts automatically—preserving all servers, settings, backups, and shared connections.

---

## Quick Start

1. **Add an Existing Server:** Click **Add Server** in the Server Hub or Sidebar and select your existing server folder (e.g., `C:\MyMinecraftServer`).
   - The detector automatically reads your loader type, Minecraft version, `server.properties` port, existing `.bat` / `.ps1` RAM flags, Java runtime path, and Forge `@win_args.txt` / `@user_jvm_args.txt` arguments without altering any files.
2. **Start & Monitor:** Click **Start** to launch the server directly in headless mode (`nogui`, stripping blocking `pause` prompts). Watch live ANSI console output, CPU/RAM sparklines, uptime, and online player counts via Minecraft Server List Ping.
3. **Customize Each Server:** Open the **Customize** tab inside any server to upload a full-bleed hero banner image (softly blurred and blended into the workspace background), tune glass card opacity, pick an accent color and icon, reorder dashboard widgets, pin favorite `server.properties`, or add one-click quick-command buttons.
4. **Organize Your Hub:** Drag and drop server cards or sidebar entries to reorder them, assign optional group tags, and customize global themes, animations, and toast notifications under **Settings**.

---

## Features

- **Server Hub & Sidebar Switcher:** Visual server cards with drag-and-lift reordering, group tags, live metrics, port-conflict detection, and quick start/stop/restart actions.
- **Customizable Per-Server UI & Settings Studio:** Full-bleed blended hero banners with adjustable blur and intensity, frosted glass surfaces, custom icons, accent themes, toggleable tabs, drag-reorderable dashboard widgets, and a 9-category global Settings panel.
- **Live Console & Telemetry:** Batched ANSI-colored console viewer, command history, quick commands, real-time CPU/RAM sparklines, and live player list.
- **Safe Config Editors:** Comment- and escape-preserving `server.properties` editor (supports unknown/newer keys safely) alongside YAML, TOML, and JSON config editors.
- **Mods & Plugins Manager:** Automatically detects whether your server runs mods or plugins, flags leftover inactive opposite folders with a warning tab, inspects JAR metadata, and toggles items in place (`.jar` ↔ `.jar.disabled`) without moving directories.
- **File Browser & External Editor Integration:** Path-traversal-protected file browser with in-app quick editing, **Open in Explorer**, and one-click **Open in Notepad++**.
- **Player Management & Flexible Scheduler:** Manage operators, whitelist, and bans; schedule recurring cron tasks (restarts, broadcasts, commands, backups) or event-triggered **On Server Stop** backups with uptime thresholds, restart/crash filters, player checks, and cooldowns.

---

## Backups & Cloud Sync

Backups are engineered for maximum safety and data integrity:

- **Isolated Backup Directory:** Backups are always stored in a separate root directory configured in **Settings → Backups & Storage**. The app explicitly refuses any backup destination located inside a Minecraft server folder.
- **Two Backup Profiles:**
  - **Worlds + Configs:** Archives world directories, `server.properties`, `config/`, `serverconfig/`, and player JSON files while skipping `session.lock` and large replaceable JARs.
  - **Full Server:** Archives the entire server directory (excluding `session.lock` and nested backup folders).
- **Live-Server Safe Flushing & Deep Verification:** When backing up a running server, the daemon executes `save-off` → `save-all flush` → retries & validates readability of critical world files (`level.dat`, `*.mca`, `playerdata`) → writes to a `.tmp` ZIP → runs `save-on`, performs full ZIP stream CRC-32 decompression verification plus SHA-256 & MD5 hashing, and atomically commits the archive.
- **Rollback-Atomic Restores & Cloud Recovery:** Restoring requires the server to be stopped, asks for exact server-name confirmation, automatically pulls Cloud-Only backups from Google Drive if pruned locally, creates a verified `pre-restore` safety snapshot first, and swaps world directories atomically with automatic rollback on copy failure. Also supports scanning/importing existing backup `.zip` folders.
- **Google Drive Cloud Backup (3 Modes):**
  1. **Google Drive API v3 (Recommended):** Direct 8 MB resumable chunked uploads for multi-GB worlds with MD5 verification and minimal `drive.file` OAuth scope (only accesses folders created by the app). Works unattended even during pre-login boot.
  2. **Google Drive for Desktop Mirror:** Zero-OAuth local mirror into your synced Google Drive mount with MD5 verification.
  3. **`rclone` Remote:** Delegates off-site upload and retention to any configured `rclone` remote.

---

## Remote Server Sharing

Share control of specific servers with trusted friends without giving them remote desktop access or sharing your local admin token.

### Security Model
- **Disabled by Default:** The external sharing server only starts when explicitly enabled in **Settings → Remote Sharing & Security**.
- **Isolated TLS 1.3 Listener:** Runs on its own port (default TCP `47822`) and strictly rejects your local loopback owner token.
- **SHA-256 Certificate Pinning:** Every single-use, expiring invite code (`MSM1-...`) embeds the host's X.509 certificate SHA-256 fingerprint. Peer clients verify this fingerprint in constant time on every TLS handshake, blocking MITM attacks without requiring a paid CA certificate.
- **Granular Per-Server RBAC:** Grant peers preset roles (**Viewer**, **Operator**, **Admin**) or fine-grained permissions per server, with host filesystem paths sanitized from remote responses.
- **Active Defense:** Built-in sliding-window rate limiting, automatic brute-force IP lockout (`429`), optional IP allowlist, one-click peer revocation, and a structured security audit log.

### Two Connection Modes
- **Direct Port Forwarding:** Forward a single TCP port (default `47822`) on your router to the host PC and set your public IP or DDNS hostname.
- **Cloudflare Tunnel (Zero Port Forwarding):** Connect via `cloudflared` using either a Quick Tunnel or a Named Tunnel token.

### How a Friend Connects
1. Install Minecraft Server Manager (`msm-installer.exe`).
2. Open **Add Server → Connect Shared Server**.
3. Paste the `MSM1-...` invite code from the host and click **Connect**.
4. The shared server appears right alongside their local servers, scoped to the permissions granted by the host.

---

## Wake-on-LAN Pre-Login Boot Service

If you wake your host PC remotely (e.g., via Wake-on-LAN) without logging into Windows, enable the optional **Pre-Login Boot Daemon** in **Settings → System & WoL Boot** (requires Administrator approval via UAC):

- Registers a Windows Scheduled Task (`MinecraftServerManager-BootDaemon`) running as `NT AUTHORITY\SYSTEM` at system startup (`AtStartup`).
- Automatically launches any server marked **Auto-Start on Boot**, keeps scheduled backups and remote sharing online before sign-in, and seamlessly attaches when you later open the desktop window.
- Can be uninstalled at any time from **Settings → System & WoL Boot** or via `scripts/uninstall-boot-service.ps1`.

---

## Data Storage & Privacy

All configuration and runtime state is stored locally on your machine—never inside your Minecraft server folders and never sent to any analytics or telemetry endpoint.

| Location | Contents |
| :--- | :--- |
| `%ProgramData%\MinecraftServerManager\` | `servers.json`, `settings.json`, `schedules.json`, `backups.json`, local `daemon.token`, encrypted OAuth/tunnel secrets, TLS keypair, peer hashes, and `audit.log` |
| Configured Backup Root (e.g., `C:\MinecraftBackups`) | Per-server verified `.zip` archives |
| Your Minecraft Server Folders | Untouched structure; only modified when you explicitly edit configs, toggle mods/plugins, manage files, or run a server/restore |

See [SECURITY.md](SECURITY.md) for the full security architecture and vulnerability reporting policy.

---

## Building from Source

### Prerequisites
- **OS:** Windows 10 or Windows 11 (x64)
- **Node.js:** v22 or newer
- **Package Manager:** `pnpm` (v10+)

### Commands

```powershell
# Install workspace dependencies
pnpm install

# Run in development mode (daemon + Vite renderer + Electron)
pnpm dev

# Build all packages (@msm/shared, @msm/daemon, @msm/renderer, @msm/electron)
pnpm build

# Run TypeScript type checks and automated tests (core, API, UI, updater, remote security)
pnpm typecheck
pnpm test

# Package the standalone Windows installer (release\v<version>\msm-installer.exe + SHA256SUMS.txt)
pnpm dist:win
```

### Project Structure

```text
packages/
  shared/     Shared TypeScript types, defaults, theme presets, and server.properties metadata
  daemon/     Local Express + WebSocket daemon, process manager, backup/cloud engines, and remote TLS server
  renderer/   React 19 + Tailwind CSS + Zustand desktop UI
  electron/   Electron main shell, system tray, secure preload bridge, and verified GitHub auto-updater
scripts/      Release bundling, ICO generation, SHA-256 checksums, version bumping, and WoL boot service scripts
tests/        Automated Vitest suites (core engine, API, updater security, remote TLS pinning & RBAC)
```

---

## License & Disclaimer

Released under the [MIT License](LICENSE).

> **Disclaimer:** NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.
