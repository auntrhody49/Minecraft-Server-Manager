import { useEffect, useState } from 'react';
import {
  ALL_SHAREABLE_PERMISSIONS,
  SHARE_ROLE_PERMISSIONS,
  type Permission,
  type RemotePeerAccount,
  type RemoteShareInvite,
  type RemoteSharingStatus,
  type ServerProfile,
  type ShareRolePreset,
} from '@msm/shared';
import {
  Clock,
  Copy,
  KeyRound,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';

interface SharingTabProps {
  server: ServerProfile;
}

export function SharingTab({ server }: SharingTabProps) {
  const settings = useAppStore((s) => s.settings);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const pushToast = useAppStore((s) => s.pushToast);

  const [status, setStatus] = useState<RemoteSharingStatus | null>(null);
  const [invites, setInvites] = useState<RemoteShareInvite[]>([]);
  const [peers, setPeers] = useState<RemotePeerAccount[]>([]);
  const [loading, setLoading] = useState(false);

  // New invite form
  const [friendLabel, setFriendLabel] = useState('');
  const [role, setRole] = useState<ShareRolePreset>('operator');
  const [permissions, setPermissions] = useState<Permission[]>(SHARE_ROLE_PERMISSIONS.operator);
  const [expiresHours, setExpiresHours] = useState(24);
  const [creating, setCreating] = useState(false);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const copyPulse = useCompletedPulse(1800);

  // Inline peer permission editor
  const [editingPeerId, setEditingPeerId] = useState<string | null>(null);
  const [editPerms, setEditPerms] = useState<Permission[]>([]);

  const accent = server.ui.accentColor;
  const sharingEnabled = Boolean(settings?.remoteSharing.enabled && status?.listening);

  const load = async () => {
    setLoading(true);
    try {
      const [st, inv, pr] = await Promise.all([
        api.getRemoteStatus(),
        api.listShareInvites(),
        api.listSharePeers(),
      ]);
      setStatus(st);
      setInvites(inv.invites.filter((i) => i.grants.some((g) => g.serverId === server.id)));
      setPeers(pr.peers.filter((p) => p.grants.some((g) => g.serverId === server.id)));
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to load sharing status', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [server.id]);

  const applyRolePreset = (nextRole: ShareRolePreset) => {
    setRole(nextRole);
    if (nextRole !== 'custom') {
      setPermissions([...SHARE_ROLE_PERMISSIONS[nextRole]]);
    }
  };

  const togglePerm = (perm: Permission) => {
    if (perm === 'server.view') return; // Always required to see the shared server
    setRole('custom');
    setPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await api.createShareInvite({
        label: friendLabel.trim() || 'Friend',
        expiresInHours: expiresHours,
        grants: [
          {
            serverId: server.id,
            role,
            permissions,
          },
        ],
      });
      setGeneratedCode(res.inviteCode);
      setFriendLabel('');
      await load();
      pushToast({
        level: 'success',
        title: 'One-Time Invite Code Generated',
        message: 'Copy and send this code directly to your friend. It expires after first redemption.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to create invite', message: (err as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const handleRevokePeer = async (peer: RemotePeerAccount) => {
    if (!window.confirm(`Immediately revoke access for "${peer.label}"?`)) return;
    try {
      await api.revokeSharePeer(peer.id);
      await load();
      pushToast({ level: 'info', title: `Revoked access for ${peer.label}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Revoke failed', message: (err as Error).message });
    }
  };

  const handleSavePeerPerms = async (peer: RemotePeerAccount) => {
    try {
      const nextGrants = peer.grants.map((g) =>
        g.serverId === server.id
          ? { ...g, role: 'custom' as ShareRolePreset, permissions: editPerms }
          : g,
      );
      await api.updateSharePeer(peer.id, { grants: nextGrants });
      setEditingPeerId(null);
      await load();
      pushToast({ level: 'success', title: `Updated permissions for ${peer.label}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Update failed', message: (err as Error).message });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Remote Listener Status Banner */}
      <div className="msm-card border border-white/[0.08] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
              sharingEnabled
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                : 'bg-amber-500/15 border-amber-500/35 text-amber-400'
            }`}
          >
            {sharingEnabled ? <ShieldCheck className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
          </div>
          <div>
            <div className="text-sm font-bold text-white flex items-center gap-2">
              Remote Access Sharing
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full border ${
                  sharingEnabled
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {sharingEnabled ? 'Active (TLS Encrypted)' : 'Disabled'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              {sharingEnabled
                ? status?.mode === 'cloudflare-tunnel'
                  ? `Cloudflare Tunnel active (${status.tunnelUrl || 'starting...'}).`
                  : `Listening on TLS port ${status?.port} with SHA-256 certificate pinning and brute-force IP lockout.`
                : 'Enable Remote Sharing in Settings → Remote Sharing & Security and configure your public address or Cloudflare Tunnel before sending invites.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void load()}
            className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300"
            title="Refresh sharing state"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => setActiveView({ kind: 'settings' })}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white/[0.06] hover:bg-white/12 border border-white/10 text-slate-100 flex items-center gap-1.5"
          >
            <Settings className="w-3.5 h-3.5" />
            Configure Remote Host
          </button>
        </div>
      </div>

      {/* Create One-Time Invite for This Server */}
      <form
        onSubmit={(e) => void handleCreateInvite(e)}
        className="msm-card border border-white/[0.08] p-5 space-y-4"
      >
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4" style={{ color: accent }} />
            Share &ldquo;{server.name}&rdquo; via One-Time Invite Code
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Peers can only see this server and only perform the permissions selected below. Host PC settings and other servers remain completely isolated.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">Recipient Name / Label</label>
            <input
              required
              value={friendLabel}
              onChange={(e) => setFriendLabel(e.target.value)}
              placeholder="e.g. Alex"
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">Role Preset</label>
            <select
              value={role}
              onChange={(e) => applyRolePreset(e.target.value as ShareRolePreset)}
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
            >
              <option value="viewer">Viewer (Status &amp; metrics only)</option>
              <option value="operator">Operator (Power, console &amp; players)</option>
              <option value="admin">Server Admin (All server tabs)</option>
              <option value="custom">Custom Permissions</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">Invite Expiration</label>
            <select
              value={expiresHours}
              onChange={(e) => setExpiresHours(Number(e.target.value))}
              className="w-full bg-[#090d16]/80 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
            >
              <option value={1}>1 Hour</option>
              <option value={24}>24 Hours</option>
              <option value={72}>3 Days</option>
              <option value={168}>7 Days</option>
            </select>
          </div>
        </div>

        {/* Fine-Grained Permission Matrix */}
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
            Granted Permissions ({permissions.length})
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {ALL_SHAREABLE_PERMISSIONS.map((p) => {
              const checked = permissions.includes(p.id);
              const locked = p.id === 'server.view';
              return (
                <label
                  key={p.id}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                    checked
                      ? 'bg-white/[0.06] border-white/20'
                      : 'bg-[#090d16]/55 border-white/[0.06] opacity-75 hover:opacity-100'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={() => togglePerm(p.id)}
                    className="mt-0.5 accent-emerald-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">{p.label}</div>
                    <div className="text-[10px] text-slate-400 leading-snug">{p.description}</div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
          <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            Invite secrets are stored SHA-256 hashed and invalidated immediately after first use.
          </span>
          <button
            type="submit"
            disabled={creating || !sharingEnabled}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5 disabled:opacity-40"
            style={{ backgroundColor: accent }}
          >
            <Plus className="w-3.5 h-3.5" />
            {creating ? 'Generating...' : 'Generate One-Time Invite'}
          </button>
        </div>

        {/* Newly Generated Invite Code Box */}
        {generatedCode && (
          <div className="bg-emerald-500/10 border border-emerald-500/35 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                <Link2 className="w-4 h-4" />
                One-Time Invite Code (Shown Once)
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(generatedCode);
                  copyPulse.trigger();
                  pushToast({ level: 'success', title: 'Invite Code Copied' });
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5"
              >
                {copyPulse.completed ? (
                  <>
                    <AnimatedCheckmark size={14} color="#020617" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Code
                  </>
                )}
              </button>
            </div>
            <div className="bg-[#070a11] border border-white/10 rounded-lg p-2.5 font-mono text-[11px] text-slate-200 break-all select-all">
              {generatedCode}
            </div>
            <p className="text-[11px] text-slate-300">
              Your friend installs Minecraft Server Manager, clicks <strong>Add / Scan Servers → Connect Shared Server</strong>, and pastes this code.
            </p>
          </div>
        )}
      </form>

      {/* Active Peers for This Server */}
      <div className="msm-card border border-white/[0.08] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            Connected Peers with Access ({peers.filter((p) => !p.revoked).length})
          </div>
        </div>

        <div className="divide-y divide-white/[0.05]">
          {peers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No external peers currently have access to {server.name}.
            </div>
          ) : (
            peers.map((peer) => {
              const grant = peer.grants.find((g) => g.serverId === server.id);
              const isEditing = editingPeerId === peer.id;

              return (
                <div key={peer.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">{peer.label}</span>
                        {peer.revoked ? (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                            Revoked
                          </span>
                        ) : (
                          <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                            {grant?.role || 'custom'} • {grant?.permissions.length ?? 0} perms
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Linked {new Date(peer.createdAt).toLocaleDateString()}
                        {peer.lastSeenAt
                          ? ` • Last active ${new Date(peer.lastSeenAt).toLocaleString()} (${peer.lastIp || 'unknown'})`
                          : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!peer.revoked && (
                        <>
                          <button
                            onClick={() => {
                              if (isEditing) {
                                setEditingPeerId(null);
                              } else {
                                setEditingPeerId(peer.id);
                                setEditPerms(grant?.permissions ?? ['server.view']);
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.06] hover:bg-white/12 text-slate-200"
                          >
                            {isEditing ? 'Cancel' : 'Edit Permissions'}
                          </button>
                          <button
                            onClick={() => void handleRevokePeer(peer)}
                            className="px-2.5 py-1.5 rounded-lg text-xs bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 flex items-center gap-1"
                          >
                            <UserX className="w-3.5 h-3.5" />
                            Revoke
                          </button>
                        </>
                      )}
                      <button
                        onClick={async () => {
                          if (!window.confirm(`Remove peer record "${peer.label}"?`)) return;
                          await api.deleteSharePeer(peer.id);
                          await load();
                        }}
                        className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
                        title="Delete record"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="bg-[#090d16]/75 border border-white/10 rounded-xl p-3 space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {ALL_SHAREABLE_PERMISSIONS.map((p) => {
                          const checked = editPerms.includes(p.id);
                          return (
                            <label key={p.id} className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={p.id === 'server.view'}
                                onChange={() =>
                                  setEditPerms((prev) =>
                                    prev.includes(p.id)
                                      ? prev.filter((x) => x !== p.id)
                                      : [...prev, p.id],
                                  )
                                }
                              />
                              <span className="truncate">{p.label}</span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex justify-end">
                        <button
                          onClick={() => void handleSavePeerPerms(peer)}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950"
                          style={{ backgroundColor: accent }}
                        >
                          Save Permissions
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Invite History for This Server */}
      {invites.length > 0 && (
        <div className="msm-card border border-white/[0.08] overflow-hidden">
          <div className="px-5 py-3 border-b border-white/[0.06] text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
            <Clock className="w-3.5 h-3.5" />
            Invite History ({invites.length})
          </div>
          <div className="divide-y divide-white/[0.05]">
            {invites.map((inv) => {
              const expired = new Date(inv.expiresAt).getTime() <= Date.now();
              const statusLabel = inv.revoked
                ? 'Revoked'
                : inv.redeemedAt
                  ? 'Redeemed'
                  : expired
                    ? 'Expired'
                    : 'Pending';

              return (
                <div key={inv.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-semibold text-slate-200 flex items-center gap-2">
                      <span>{inv.label}</span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded ${
                          statusLabel === 'Pending'
                            ? 'bg-sky-500/15 text-sky-300'
                            : statusLabel === 'Redeemed'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-slate-500/20 text-slate-400'
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Expires: {new Date(inv.expiresAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {statusLabel === 'Pending' && (
                      <button
                        onClick={async () => {
                          await api.revokeShareInvite(inv.id);
                          await load();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                      >
                        Revoke
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        await api.deleteShareInvite(inv.id);
                        await load();
                      }}
                      className="p-1.5 rounded-lg hover:bg-white/10 text-slate-500 hover:text-slate-200"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
