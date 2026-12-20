import { useEffect, useState } from 'react';
import type { OnlinePlayer, PlayerListsData, ServerProfile, ServerRuntimeState } from '@msm/shared';
import {
  Ban,
  Crown,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import { api } from '../../api/client';
import { hexToRgba } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';

interface PlayersTabProps {
  server: ServerProfile;
  state: ServerRuntimeState;
}

type PlayerSubTab = 'online' | 'whitelist' | 'ops' | 'bans';

export function PlayersTab({ server, state }: PlayersTabProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [subTab, setSubTab] = useState<PlayerSubTab>('online');
  const [data, setData] = useState<(PlayerListsData & { online: OnlinePlayer[] }) | null>(null);
  const [newName, setNewName] = useState('');
  const [banReason, setBanReason] = useState('');
  const [loading, setLoading] = useState(false);

  const isRunning = state.status === 'running';
  const accent = server.ui.accentColor;

  const loadPlayers = async () => {
    setLoading(true);
    try {
      const res = await api.getPlayers(server.id);
      setData(res);
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to load players', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPlayers();
  }, [server.id, state.onlinePlayers.length]);

  const runAction = async (
    action: string,
    target: string,
    extra?: { reason?: string; value?: string },
  ) => {
    try {
      const res = await api.playerAction(server.id, { action, target, ...extra });
      setData((prev) => (prev ? { ...prev, ...res } : null));
      setNewName('');
      setBanReason('');
      pushToast({ level: 'success', title: `Action "${action}" applied to ${target}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Player action failed', message: (err as Error).message });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-[#0f1623] border border-white/[0.07] rounded-xl p-1">
          {(
            [
              { id: 'online', label: `Online (${state.onlinePlayers.length})`, icon: Users },
              { id: 'whitelist', label: `Whitelist (${data?.whitelist.length ?? 0})`, icon: ShieldCheck },
              { id: 'ops', label: `Operators (${data?.ops.length ?? 0})`, icon: Crown },
              {
                id: 'bans',
                label: `Bans (${(data?.bannedPlayers.length ?? 0) + (data?.bannedIps.length ?? 0)})`,
                icon: Ban,
              },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                subTab === t.id ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <t.icon className="w-3.5 h-3.5" style={subTab === t.id ? { color: accent } : undefined} />
              {t.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => void loadPlayers()}
          className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Online Players */}
      {subTab === 'online' && (
        <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl p-4 space-y-3">
          {state.onlinePlayers.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              {isRunning
                ? 'No players are currently connected to this server.'
                : 'Server is offline. You can still manage Whitelist, Operators, and Bans offline.'}
            </div>
          ) : (
            state.onlinePlayers.map((p) => (
              <div
                key={p.name}
                className="flex flex-wrap items-center justify-between gap-3 bg-[#090d16] border border-white/[0.06] rounded-xl p-3"
              >
                <div className="flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-sm font-bold uppercase"
                    style={{ backgroundColor: hexToRgba(accent, 0.2), color: accent }}
                  >
                    {p.name.slice(0, 2)}
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">{p.name}</div>
                    <div className="text-[11px] text-slate-500 font-mono">{p.uuid || 'Connected'}</div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => {
                      const msg = window.prompt(`Whisper message to ${p.name}:`);
                      if (msg) void runAction('whisper', p.name, { value: msg });
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 text-slate-200 flex items-center gap-1"
                  >
                    <MessageSquare className="w-3.5 h-3.5" /> Message
                  </button>
                  <button
                    onClick={() => void runAction('op', p.name)}
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 flex items-center gap-1"
                  >
                    <Crown className="w-3.5 h-3.5" /> Op
                  </button>
                  <button
                    onClick={() => {
                      const reason = window.prompt(`Kick reason for ${p.name} (optional):`) ?? '';
                      void runAction('kick', p.name, { reason });
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 border border-orange-500/30 flex items-center gap-1"
                  >
                    <UserMinus className="w-3.5 h-3.5" /> Kick
                  </button>
                  <button
                    onClick={() => {
                      const reason = window.prompt(`Ban reason for ${p.name}:`);
                      if (reason !== null) void runAction('ban', p.name, { reason });
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1"
                  >
                    <Ban className="w-3.5 h-3.5" /> Ban
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Whitelist / Ops / Bans */}
      {subTab !== 'online' && (
        <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl p-4 space-y-4">
          {/* Add Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newName.trim()) return;
              if (subTab === 'whitelist') void runAction('whitelist-add', newName);
              else if (subTab === 'ops') void runAction('op', newName);
              else if (subTab === 'bans') void runAction('ban', newName, { reason: banReason });
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Minecraft username..."
              className="flex-1 min-w-[180px] bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none"
            />
            {subTab === 'bans' && (
              <input
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                placeholder="Reason (optional)"
                className="flex-1 min-w-[180px] bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none"
              />
            )}
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5"
              style={{ backgroundColor: accent }}
            >
              <Plus className="w-3.5 h-3.5" />
              {subTab === 'whitelist' ? 'Add to Whitelist' : subTab === 'ops' ? 'Grant Operator' : 'Ban Player'}
            </button>
          </form>

          {subTab === 'whitelist' && (
            <div className="space-y-2">
              {(data?.whitelist ?? []).length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">Whitelist is empty.</div>
              ) : (
                data!.whitelist.map((p) => (
                  <div
                    key={p.uuid || p.name}
                    className="flex items-center justify-between bg-[#090d16] border border-white/[0.06] rounded-xl px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-xs font-semibold text-white">{p.name}</div>
                      <div className="text-[11px] font-mono text-slate-500">{p.uuid}</div>
                    </div>
                    <button
                      onClick={() => void runAction('whitelist-remove', p.name)}
                      className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {subTab === 'ops' && (
            <div className="space-y-2">
              {(data?.ops ?? []).length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">No operators configured.</div>
              ) : (
                data!.ops.map((p) => (
                  <div
                    key={p.uuid || p.name}
                    className="flex items-center justify-between bg-[#090d16] border border-white/[0.06] rounded-xl px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-xs font-semibold text-white flex items-center gap-2">
                        {p.name}
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                          Level {p.level}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">{p.uuid}</div>
                    </div>
                    <button
                      onClick={() => void runAction('deop', p.name)}
                      className="px-2.5 py-1 rounded-lg text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                    >
                      Remove Op
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {subTab === 'bans' && (
            <div className="space-y-3">
              {(data?.bannedPlayers ?? []).length === 0 && (data?.bannedIps ?? []).length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">No banned players or IPs.</div>
              ) : (
                <>
                  {(data?.bannedPlayers ?? []).map((b) => (
                    <div
                      key={b.uuid || b.name}
                      className="flex items-center justify-between bg-[#090d16] border border-rose-500/20 rounded-xl px-3.5 py-2.5"
                    >
                      <div>
                        <div className="text-xs font-semibold text-rose-200">{b.name}</div>
                        <div className="text-[11px] text-slate-400">
                          Reason: {b.reason || 'No reason'} • Expires: {b.expires || 'forever'}
                        </div>
                      </div>
                      <button
                        onClick={() => void runAction('pardon', b.name)}
                        className="px-3 py-1 rounded-lg text-xs bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300"
                      >
                        Unban
                      </button>
                    </div>
                  ))}
                  {(data?.bannedIps ?? []).map((b) => (
                    <div
                      key={b.ip}
                      className="flex items-center justify-between bg-[#090d16] border border-rose-500/20 rounded-xl px-3.5 py-2.5"
                    >
                      <div>
                        <div className="text-xs font-mono font-semibold text-rose-200">{b.ip}</div>
                        <div className="text-[11px] text-slate-400">Reason: {b.reason || 'IP Ban'}</div>
                      </div>
                      <button
                        onClick={() => void runAction('pardon-ip', b.ip)}
                        className="px-3 py-1 rounded-lg text-xs bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300"
                      >
                        Unban IP
                      </button>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
