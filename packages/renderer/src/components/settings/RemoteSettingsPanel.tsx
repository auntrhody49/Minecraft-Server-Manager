import { useEffect, useState } from 'react';
import type {
  AppSettings,
  AuditLogEntry,
  RemoteAccessMode,
  RemoteHostConnection,
  RemoteSharingStatus,
} from '@msm/shared';
import {
  Ban,
  Cloud,
  Copy,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCw,
  ScrollText,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

interface RemoteSettingsPanelProps {
  draft: AppSettings;
  setDraft: (next: AppSettings) => void;
  cfTokenInput: string;
  setCfTokenInput: (val: string) => void;
  dataDir?: string;
}

export function RemoteSettingsPanel({
  draft,
  setDraft,
  cfTokenInput,
  setCfTokenInput,
  dataDir,
}: RemoteSettingsPanelProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const setShowImportModal = useAppStore((s) => s.setShowImportModal);

  const [status, setStatus] = useState<RemoteSharingStatus | null>(null);
  const [connections, setConnections] = useState<RemoteHostConnection[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [allowlistText, setAllowlistText] = useState(
    draft.remoteSharing.ipAllowlist.join('\n'),
  );
  const [loading, setLoading] = useState(false);
  const [rotatingCert, setRotatingCert] = useState(false);

  const rs = draft.remoteSharing;

  const loadAll = async () => {
    setLoading(true);
    try {
      const [st, conns, aud] = await Promise.all([
        api.getRemoteStatus(),
        api.listRemoteConnections(),
        api.getAuditLog(100),
      ]);
      setStatus(st);
      setConnections(conns.connections);
      setAuditEntries(aud.entries);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [draft.remoteSharing.enabled, draft.remoteSharing.mode]);

  const updateRs = (patch: Partial<AppSettings['remoteSharing']>) => {
    setDraft({
      ...draft,
      remoteSharing: {
        ...draft.remoteSharing,
        ...patch,
        cloudflareTunnel: patch.cloudflareTunnel
          ? { ...draft.remoteSharing.cloudflareTunnel, ...patch.cloudflareTunnel }
          : draft.remoteSharing.cloudflareTunnel,
      },
    });
  };

  const handleRotateCert = async () => {
    const ok = window.confirm(
      'Rotate TLS certificate?\n\nExisting peers connected via Direct Port Forwarding will need a new invite code to re-pin the new certificate fingerprint.',
    );
    if (!ok) return;
    setRotatingCert(true);
    try {
      await api.rotateRemoteCert();
      await loadAll();
      pushToast({ level: 'success', title: 'TLS Certificate Rotated' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Rotation failed', message: (err as Error).message });
    } finally {
      setRotatingCert(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Host Remote Server Sharing Configuration */}
      <section className="msm-card border border-white/[0.08] p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                status?.listening
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                  : 'bg-white/[0.05] border-white/10 text-slate-400'
              }`}
            >
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                Host Remote Sharing Listener
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border ${
                    status?.listening
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-500/15 text-slate-400 border-slate-500/30'
                  }`}
                >
                  {status?.listening ? `Listening on TLS :${status.port}` : 'Offline'}
                </span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Share individual servers with peers using one-time invite codes, pinned TLS 1.3 encryption, and granular per-server permissions.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => void loadAll()}
              className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300"
              title="Refresh remote status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <label className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#090d16]/75 border border-white/10 text-xs font-semibold text-slate-100 cursor-pointer">
              <input
                type="checkbox"
                checked={rs.enabled}
                onChange={(e) => updateRs({ enabled: e.target.checked })}
                className="w-4 h-4 accent-emerald-500"
              />
              Enable Sharing
            </label>
          </div>
        </div>

        {/* Networking Mode Selector */}
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-2">
            Remote Connectivity Mode
          </label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(
              [
                {
                  id: 'direct',
                  title: 'Direct Port Forwarding (TLS + Cert Pinning)',
                  desc: 'Forward 1 dedicated TCP port on your router. Clients verify your exact SHA-256 TLS certificate fingerprint.',
                  icon: ShieldCheck,
                },
                {
                  id: 'cloudflare-tunnel',
                  title: 'Cloudflare Tunnel (Zero Port Forwarding)',
                  desc: 'Routes traffic through cloudflared with zero open router ports and hides your home IP.',
                  icon: Cloud,
                },
              ] as Array<{
                id: RemoteAccessMode;
                title: string;
                desc: string;
                icon: typeof ShieldCheck;
              }>
            ).map((opt) => {
              const selected = rs.mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateRs({ mode: opt.id })}
                  className={`p-3.5 rounded-xl border text-left transition-all ${
                    selected
                      ? 'bg-emerald-500/12 border-emerald-500/40'
                      : 'bg-[#090d16]/60 border-white/[0.07] hover:border-white/20'
                  }`}
                >
                  <div className="text-xs font-bold text-white flex items-center gap-2">
                    <opt.icon className={`w-4 h-4 ${selected ? 'text-emerald-400' : 'text-slate-400'}`} />
                    {opt.title}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-snug">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Common Host Identity */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">Host Display Name</label>
            <input
              value={rs.hostLabel}
              onChange={(e) => updateRs({ hostLabel: e.target.value })}
              placeholder="Home Server PC"
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Public Hostname / DDNS {rs.mode === 'direct' ? '(Required)' : '(Optional)'}
            </label>
            <input
              value={rs.publicHost}
              onChange={(e) => updateRs({ publicHost: e.target.value })}
              placeholder="play.example.com"
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">Dedicated TLS Port (TCP)</label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={rs.port}
              onChange={(e) => updateRs({ port: parseInt(e.target.value, 10) || 47822 })}
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
        </div>

        {/* Mode-specific details */}
        {rs.mode === 'direct' ? (
          <div className="bg-[#090d16]/75 border border-white/[0.07] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                <KeyRound className="w-4 h-4" />
                Pinned TLS Certificate (SHA-256)
              </div>
              <button
                type="button"
                disabled={rotatingCert}
                onClick={() => void handleRotateCert()}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-white/[0.06] hover:bg-white/12 border border-white/10 text-slate-200 flex items-center gap-1"
              >
                <RotateCw className={`w-3 h-3 ${rotatingCert ? 'animate-spin' : ''}`} />
                Rotate Certificate
              </button>
            </div>
            {status?.certFingerprintSha256 && (
              <div className="flex items-center gap-2">
                <code className="flex-1 bg-[#111827] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-200 truncate">
                  {status.certFingerprintSha256}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(status.certFingerprintSha256);
                    pushToast({ level: 'success', title: 'Fingerprint copied' });
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/12 text-xs text-slate-200 flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" /> Copy
                </button>
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              Router setup: Forward <strong>TCP port {rs.port}</strong> to this PC&apos;s local LAN IP (and allow TCP {rs.port} in Windows Defender Firewall). Click <strong>Save Settings</strong> to start the listener, then open any server&apos;s <strong>Sharing</strong> tab to create one-time invites.
            </p>
          </div>
        ) : (
          <div className="bg-[#090d16]/75 border border-white/[0.07] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-sky-300">Cloudflare Tunnel Configuration</span>
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full border ${
                  status?.cloudflaredDetected
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {status?.cloudflaredDetected ? 'cloudflared detected' : 'cloudflared not found in PATH'}
              </span>
            </div>

            {status?.tunnelUrl && (
              <div className="text-xs text-emerald-300 font-mono bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
                Active Tunnel: {status.tunnelUrl}
              </div>
            )}
            {status?.tunnelError && (
              <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
                {status.tunnelError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">cloudflared Binary Path</label>
                <input
                  value={rs.cloudflareTunnel.binaryPath}
                  onChange={(e) =>
                    updateRs({
                      cloudflareTunnel: { ...rs.cloudflareTunnel, binaryPath: e.target.value },
                    })
                  }
                  placeholder="cloudflared"
                  className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Named Tunnel Token (Optional — leave blank for Quick Tunnel)
                </label>
                <input
                  type="password"
                  value={cfTokenInput}
                  onChange={(e) => setCfTokenInput(e.target.value)}
                  placeholder={
                    rs.cloudflareTunnel.namedTunnelTokenSet
                      ? '•••••••• (Saved & encrypted)'
                      : 'eyJhIjoi...'
                  }
                  className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">
                  Custom Tunnel Hostname (only required if using a Named Tunnel Token)
                </label>
                <input
                  value={rs.cloudflareTunnel.customHostname}
                  onChange={(e) =>
                    updateRs({
                      cloudflareTunnel: { ...rs.cloudflareTunnel, customHostname: e.target.value },
                    })
                  }
                  placeholder="panel.example.com"
                  className="w-full bg-[#111827] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 2. Brute-Force Protection, Rate Limits & IP Allowlist */}
      <section className="msm-card border border-white/[0.08] p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <ShieldAlert className="w-4 h-4 text-amber-400" />
          Open-Port Defense &amp; Brute-Force Protection
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">Max Failed Auth Attempts</label>
            <input
              type="number"
              min={3}
              max={20}
              value={rs.maxFailedAuthAttempts}
              onChange={(e) =>
                updateRs({ maxFailedAuthAttempts: parseInt(e.target.value, 10) || 5 })
              }
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">IP Lockout Duration (Minutes)</label>
            <input
              type="number"
              min={1}
              max={1440}
              value={rs.lockoutMinutes}
              onChange={(e) => updateRs({ lockoutMinutes: parseInt(e.target.value, 10) || 30 })}
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Rate Limit (Req / Min / IP)</label>
            <input
              type="number"
              min={20}
              max={1000}
              value={rs.rateLimitPerMinute}
              onChange={(e) =>
                updateRs({ rateLimitPerMinute: parseInt(e.target.value, 10) || 120 })
              }
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-300 mb-1">
            Optional IP Allowlist (one IPv4/IPv6 per line — leave blank to accept valid peer tokens from any IP)
          </label>
          <textarea
            rows={2}
            value={allowlistText}
            onChange={(e) => {
              setAllowlistText(e.target.value);
              updateRs({
                ipAllowlist: e.target.value
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              });
            }}
            placeholder="203.0.113.10"
            className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl p-2.5 text-xs font-mono text-white"
          />
        </div>

        {/* Active IP Lockouts */}
        {status && status.bannedIps.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-white/[0.06]">
            <div className="text-xs font-semibold text-rose-300 flex items-center gap-1.5">
              <Ban className="w-3.5 h-3.5" />
              Currently Locked-Out IPs ({status.bannedIps.length})
            </div>
            {status.bannedIps.map((b) => (
              <div
                key={b.ip}
                className="flex items-center justify-between bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold text-rose-200">{b.ip}</span>
                  <span className="text-slate-400 ml-2 text-[11px]">
                    {b.reason} • expires {new Date(b.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.unbanRemoteIp(b.ip);
                    await loadAll();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px]"
                >
                  Unban
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Connected Remote Hosts (Client Connections) */}
      <section className="msm-card border border-white/[0.08] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-400" />
              Connected Shared Hosts ({connections.length})
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Remote Minecraft Server Manager hosts you have joined using an invite code.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-200"
          >
            + Redeem Invite Code
          </button>
        </div>

        {connections.length === 0 ? (
          <div className="text-xs text-slate-500 py-3">
            Not connected to any remote hosts. Use <strong>Add / Scan Servers → Connect Shared Server</strong> to redeem an invite code.
          </div>
        ) : (
          <div className="space-y-2">
            {connections.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 bg-[#090d16]/70 border border-white/[0.07] rounded-xl px-4 py-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-white flex items-center gap-2">
                    <span>{c.hostLabel}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full border ${
                        c.status === 'connected'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : c.status === 'revoked'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      }`}
                    >
                      {c.status}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {c.serverCount} server(s)
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                    {c.endpointUrl}
                  </div>
                  {c.lastError && <div className="text-[11px] text-rose-300 mt-0.5">{c.lastError}</div>}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      await api.reconnectRemoteHost(c.id);
                      await loadAll();
                      await refreshServers();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/12 text-slate-200"
                  >
                    Reconnect
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`Disconnect from "${c.hostLabel}"?`)) return;
                      await api.removeRemoteConnection(c.id);
                      await loadAll();
                      await refreshServers();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 flex items-center gap-1"
                  >
                    <Unlink className="w-3.5 h-3.5" /> Disconnect
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. Security Audit Log */}
      <section className="msm-card border border-white/[0.08] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold text-white flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-violet-400" />
            Security Audit Log ({auditEntries.length})
          </div>
          {auditEntries.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                await api.clearAuditLog();
                await loadAll();
              }}
              className="px-2.5 py-1 rounded-lg text-[11px] bg-white/[0.05] hover:bg-white/10 text-slate-400 hover:text-white flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" /> Clear Log
            </button>
          )}
        </div>

        <div className="max-h-60 overflow-y-auto bg-[#070a11] border border-white/[0.07] rounded-xl divide-y divide-white/[0.04] font-mono text-[11px]">
          {auditEntries.length === 0 ? (
            <div className="p-6 text-center text-slate-500 font-sans text-xs">
              No remote security events recorded yet.
            </div>
          ) : (
            auditEntries.map((ev) => (
              <div key={ev.id} className="px-3 py-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-slate-500 mr-2">
                    {new Date(ev.timestamp).toLocaleString()}
                  </span>
                  <span
                    className={`mr-2 font-semibold ${
                      ev.outcome === 'ok' ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    [{ev.action}]
                  </span>
                  <span className="text-slate-300">
                    {ev.actorLabel ? `${ev.actorLabel} (${ev.ip})` : ev.ip}
                  </span>
                  {ev.detail && <span className="text-slate-400 ml-2">— {ev.detail}</span>}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 5. Local Security Isolation Summary */}
      <section className="msm-card border border-white/[0.08] p-5 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
          <Shield className="w-4 h-4 text-emerald-400" />
          Host Security Isolation
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="bg-[#090d16]/65 border border-white/[0.06] rounded-xl p-3 space-y-0.5">
            <div className="text-slate-500">Local Desktop Daemon</div>
            <div className="font-mono text-emerald-300">
              {draft.bindHost}:{draft.daemonPort} (Localhost Only)
            </div>
          </div>
          <div className="bg-[#090d16]/65 border border-white/[0.06] rounded-xl p-3 space-y-0.5">
            <div className="text-slate-500">Configuration Directory</div>
            <div className="font-mono text-slate-200 truncate" title={dataDir}>
              {dataDir}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-400" /> Local owner token rejected on remote port
          </span>
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-sky-400" /> SHA-256 hashed tokens &amp; AES-256-GCM secrets
          </span>
        </div>
      </section>
    </div>
  );
}
