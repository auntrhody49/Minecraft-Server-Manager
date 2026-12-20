# Security Policy

## Architecture & Security Model

Minecraft Server Manager is designed as a **local-first** desktop application:

- **Zero Telemetry & Zero Bundled Credentials:** The repository and installer (`msm-installer.exe`) contain no API keys, tokens, personal paths, or server configurations. All runtime data is generated locally on each machine under `%ProgramData%\MinecraftServerManager\`.
- **Loopback Isolation:** The local daemon API and WebSocket hub bind exclusively to `127.0.0.1` and authenticate requests using a randomly generated 256-bit local bearer token (`daemon.token`).
- **Hardened Remote Server Sharing (Opt-In):**
  - Disabled by default. When enabled, remote traffic listens on a separate TLS 1.3 server (default TCP `47822`) that **never accepts the local owner token**.
  - Invite codes (`MSM1-...`) are single-use, time-limited, and embed the host's TLS certificate **SHA-256 fingerprint**, enforcing strict certificate pinning on client connections to prevent MITM attacks.
  - Issued peer tokens are 256-bit random secrets stored hashed (SHA-256) on the host, scoped to explicit per-server RBAC permissions, and individually revocable.
  - Built-in sliding-window rate limiting, brute-force IP auto-ban, optional IP allowlist, host filesystem path sanitization, and structured security audit logging.
- **Verified Auto-Updates:** Application updates check GitHub Releases over HTTPS only, refuse non-HTTPS redirects or untrusted hosts, and verify downloaded installers against `SHA256SUMS.txt` using constant-time SHA-256 comparison before launching the update.
- **Path Traversal & File Safety:** The file browser, config editors, and backup/restore engine enforce strict root confinement and refuse destructive actions (such as storing backups inside a server folder or restoring while a server is running).

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** disclose it in a public issue if it could put active hosts at risk.

- Use **GitHub Security Advisories** ("Report a vulnerability" under the **Security** tab of this repository) to report issues privately.
- Include reproduction steps, affected version, and potential impact so a fix can be prepared and released promptly.
