# Minecraft Server Manager

A local Windows desktop control panel for managing multiple Minecraft servers (Fabric, Forge, NeoForge, Paper, Spigot, Purpur, Vanilla) with customizable per-server UI themes & blended banners, Wake-on-LAN pre-login boot support, maximum-caution local & Google Drive backups, hardened remote server sharing, verified GitHub Releases auto-updates, and a standalone Windows installer (`msm-installer.exe`).

Licensed under the [MIT License](LICENSE).

> **Disclaimer:** NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

## Features

- **Server Hub & Sidebar Switcher:** Visual server cards with drag-and-lift reordering, optional group tags, live telemetry, and quick power controls.
- **Per-Server Customizable UI:** Full-bleed hero banners blended softly across the entire workspace background with adjustable blur, intensity, and frosted glass card opacity; custom icons, accent colors, visible tabs, drag-reorderable dashboard widgets, pinned `server.properties`, and custom quick-command buttons.
- **Smart Zero-Mutation Detection:** Inspects existing `.bat` / `.ps1` scripts, multi-Java installations, Forge/NeoForge `@user_jvm_args.txt` + `@win_args.txt`, Fabric launchers, and Paper/Spigot configs without altering server folder layouts.
- **Hardened Remote Server Sharing:**
  - Share individual servers with peers using **one-time expiring Invite Codes (`MSM1-...`)**.
  - **Direct Port Forwarding (TLS 1.3 + SHA-256 Certificate Pinning):** Dedicated TLS port (default TCP `47822`), cryptographic certificate pinning embedded in every invite, brute-force IP auto-ban, sliding-window rate limiting, optional IP allowlist, per-server granular RBAC (`Viewer`, `Operator`, `Admin`, or custom permissions), sanitized host paths, and full security audit log.
  - **Optional Cloudflare Tunnel Mode:** Zero port forwarding via `cloudflared` (Quick Tunnel or Named Tunnel Token).
  - **Client Seamless Integration:** Peers install `msm-installer.exe`, paste the invite code under **Add Server → Connect Shared Server**, and manage shared servers alongside their own local servers.
- **Verified Auto-Updates (GitHub Releases):** Automatically checks GitHub Releases every 6 hours, displays a top update banner when a newer release is published, verifies downloads against `SHA256SUMS.txt` over HTTPS using constant-time SHA-256 comparison, and performs an in-place upgrade without touching `%ProgramData%\MinecraftServerManager\`.
- **Wake-on-LAN Pre-Login Boot Service:** Optional Windows `AtStartup` `SYSTEM` daemon launches auto-start servers before Windows login.
- **Maximum-Caution Local & Google Drive Backups:** Separate backup directory, two profiles (`Worlds + Configs` & `Full Server`), live `save-off → save-all flush → archive → save-on`, SHA-256 & ZIP integrity verification, automatic `pre-restore` safety snapshots, plus Google Drive API v3 (8 MB resumable chunks + MD5 check), Drive Desktop Folder mirror, or `rclone`.
- **File Browser & Notepad++ Integration:** Path-traversal-protected file browser with quick in-app editing, File Explorer reveal, and one-click **Open in Notepad++**.

## Building & Packaging

```powershell
# Install dependencies
pnpm install

# Build all workspace packages
pnpm build

# Run typechecks and automated unit, UI, updater, and remote security tests
pnpm typecheck
pnpm test

# Build standalone Windows customizable installer (release\msm-installer.exe + release\SHA256SUMS.txt)
pnpm dist:win
```

## Publishing a Release Update

1. Bump the version across all workspace packages:
   ```powershell
   pnpm version:bump 1.1.1
   ```
2. Verify tests and build the installer + checksums:
   ```powershell
   pnpm test
   pnpm dist:win
   ```
3. Create a GitHub Release tagged `v1.1.1` and attach both:
   - `release/msm-installer.exe`
   - `release/SHA256SUMS.txt`

Installed clients automatically detect the new release and show an **Update Available** banner at the top of the window.

## Privacy & Security

The generated installer (`release/msm-installer.exe`) bundles only the desktop app, self-contained daemon, UI assets, boot service scripts, and MIT license — with zero personal user data included. All user configuration, server profiles, encrypted secrets, and TLS keys are created locally in `%ProgramData%\MinecraftServerManager\` at runtime.

See [SECURITY.md](SECURITY.md) for the security architecture and vulnerability reporting policy.
