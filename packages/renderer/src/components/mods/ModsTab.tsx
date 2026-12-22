import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ModOrPluginItem,
  ModsPluginsSummary,
  ServerProfile,
  ServerRuntimeState,
} from '@msm/shared';
import {
  AlertTriangle,
  FolderOpen,
  Package,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client';
import { formatBytes, loaderLabel, openPathInExplorer } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';

interface ModsTabProps {
  server: ServerProfile;
  state: ServerRuntimeState;
}

export function ModsTab({ server, state }: ModsTabProps) {
  const pushToast = useAppStore((s) => s.pushToast);

  const primaryEcosystem: 'mods' | 'plugins' | 'none' =
    server.loader === 'paper' || server.loader === 'purpur' || server.loader === 'spigot'
      ? 'plugins'
      : server.loader === 'fabric' || server.loader === 'forge' || server.loader === 'neoforge'
        ? 'mods'
        : 'none';

  const defaultKind: 'mods' | 'plugins' =
    primaryEcosystem === 'plugins' ? 'plugins' : 'mods';

  const [kind, setKind] = useState<'mods' | 'plugins'>(defaultKind);
  const [items, setItems] = useState<ModOrPluginItem[]>([]);
  const [summary, setSummary] = useState<ModsPluginsSummary | null>(null);
  const [fullFolderPath, setFullFolderPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isRunning = state.status === 'running' || state.status === 'starting';
  const accent = server.ui.accentColor;

  useEffect(() => {
    setKind(defaultKind);
    setSummary(null);
  }, [server.id, defaultKind]);

  const load = async (targetKind = kind) => {
    setLoading(true);
    try {
      const res = await api.listMods(server.id, targetKind);
      setItems(res.items);
      setFullFolderPath(res.fullFolderPath);
      if (res.summary) {
        setSummary(res.summary);
        // If user was viewing an inactive secondary folder that no longer exists, snap back to primary
        if (
          res.summary.primaryKind !== 'none' &&
          targetKind !== res.summary.primaryKind &&
          !res.summary.hasInactiveOppositeFolder
        ) {
          setKind(res.summary.primaryKind);
        }
      }
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to inspect JARs', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(kind);
  }, [server.id, kind]);

  const effectivePrimary = summary?.primaryKind ?? primaryEcosystem;
  const hasSecondaryFolder =
    effectivePrimary !== 'none' && Boolean(summary?.hasInactiveOppositeFolder);
  const secondaryKind: 'mods' | 'plugins' | null =
    effectivePrimary === 'mods' ? 'plugins' : effectivePrimary === 'plugins' ? 'mods' : null;
  const isInactiveTab =
    effectivePrimary === 'none' || (effectivePrimary !== kind);

  const primaryLabel = effectivePrimary === 'plugins' ? 'Plugins' : 'Mods';
  const secondaryLabel = secondaryKind === 'plugins' ? 'Plugins' : 'Mods';
  const primaryCount =
    effectivePrimary === 'plugins'
      ? (summary?.pluginsCount ?? (kind === 'plugins' ? items.length : 0))
      : (summary?.modsCount ?? (kind === 'mods' ? items.length : 0));
  const secondaryCount =
    secondaryKind === 'plugins'
      ? (summary?.pluginsCount ?? 0)
      : secondaryKind === 'mods'
        ? (summary?.modsCount ?? 0)
        : 0;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'enabled' && !item.enabled) return false;
      if (filter === 'disabled' && item.enabled) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.fileName.toLowerCase().includes(q) ||
        (item.id?.toLowerCase().includes(q) ?? false) ||
        (item.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, search, filter]);

  const handleToggle = async (item: ModOrPluginItem) => {
    try {
      await api.toggleMod(server.id, item.fileName, kind);
      await load(kind);
      pushToast({
        level: 'success',
        title: `${item.enabled ? 'Disabled' : 'Enabled'} ${item.name}`,
        message: isRunning && !isInactiveTab ? 'Restart server for changes to take effect.' : undefined,
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Toggle failed', message: (err as Error).message });
    }
  };

  const handleDelete = async (item: ModOrPluginItem) => {
    if (!window.confirm(`Delete "${item.fileName}" from ${kind}/?`)) return;
    try {
      await api.deleteMod(server.id, item.fileName, kind);
      await load(kind);
      pushToast({ level: 'info', title: `Deleted ${item.fileName}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Delete failed', message: (err as Error).message });
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || isInactiveTab) return;
    for (const file of Array.from(fileList)) {
      try {
        await api.uploadMod(server.id, file, kind);
        pushToast({ level: 'success', title: `Added ${file.name} to ${kind}/` });
      } catch (err) {
        pushToast({ level: 'error', title: `Upload failed: ${file.name}`, message: (err as Error).message });
      }
    }
    await load(kind);
  };

  const showVanillaTabs =
    effectivePrimary === 'none' &&
    Boolean(summary && (summary.modsDirExists || summary.pluginsDirExists));

  return (
    <div className="space-y-4">
      {/* Inactive / incompatible folder warning banner */}
      {isInactiveTab && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-2xl bg-amber-500/12 border border-amber-500/35 text-xs text-amber-100">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {effectivePrimary === 'none' ? (
              <>
                <div className="font-semibold text-amber-200">
                  {loaderLabel(server.loader)} servers do not load mods or plugins
                </div>
                <p className="text-amber-200/80 leading-relaxed">
                  Files inside <code>{kind}/</code> are not currently usable on this server software and will be ignored on startup.
                </p>
              </>
            ) : (
              <>
                <div className="font-semibold text-amber-200">
                  {kind === 'plugins' ? 'Plugins' : 'Mods'} in <code>{kind}/</code> are not usable on this {loaderLabel(server.loader)} server
                </div>
                <p className="text-amber-200/80 leading-relaxed">
                  This server is configured for <strong>{loaderLabel(server.loader)}</strong> ({effectivePrimary === 'mods' ? 'mod-based' : 'plugin-based'}) and only loads JARs from{' '}
                  <code>{effectivePrimary}/</code>. This <code>{kind}/</code> folder appears to be leftover from previous server software — its files are ignored and will not load. You can still inspect, disable, or clean them up safely here.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {isRunning && !isInactiveTab && (
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          Server is currently running. Windows may lock active JAR files until the server is stopped, and changes apply after restart.
        </div>
      )}

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          {effectivePrimary !== 'none' ? (
            hasSecondaryFolder && secondaryKind ? (
              <div className="flex items-center gap-1 bg-[#0f1623] border border-white/[0.07] rounded-xl p-1">
                <button
                  onClick={() => setKind(effectivePrimary)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    kind === effectivePrimary
                      ? 'bg-white/10 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>{primaryLabel}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/[0.08] text-slate-300">
                    {primaryCount}
                  </span>
                </button>
                <button
                  onClick={() => setKind(secondaryKind)}
                  title={`${secondaryLabel} in ${secondaryKind}/ are not loaded by ${loaderLabel(server.loader)}`}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    kind === secondaryKind
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/35'
                      : 'text-amber-300/75 hover:text-amber-200 hover:bg-amber-500/10'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                  <span>Unused {secondaryLabel}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-200">
                    {secondaryCount}
                  </span>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#0f1623] border border-white/[0.07]">
                <Package className="w-3.5 h-3.5" style={{ color: accent }} />
                <span className="text-xs font-semibold text-white">{primaryLabel}</span>
                <span className="text-[11px] font-mono text-slate-500">{effectivePrimary}/</span>
              </div>
            )
          ) : showVanillaTabs ? (
            <div className="flex items-center gap-1 bg-[#0f1623] border border-white/[0.07] rounded-xl p-1">
              {summary?.modsDirExists && (
                <button
                  onClick={() => setKind('mods')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                    kind === 'mods' ? 'bg-amber-500/20 text-amber-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 text-amber-400" />
                  mods/ ({summary.modsCount})
                </button>
              )}
              {summary?.pluginsDirExists && (
                <button
                  onClick={() => setKind('plugins')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                    kind === 'plugins' ? 'bg-amber-500/20 text-amber-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 text-amber-400" />
                  plugins/ ({summary.pluginsCount})
                </button>
              )}
            </div>
          ) : null}

          <span className="text-xs text-slate-400">
            {items.filter((i) => i.enabled).length} enabled / {items.length} total
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!isInactiveTab && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".jar"
                multiple
                className="hidden"
                onChange={(e) => {
                  void handleUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5"
                style={{ backgroundColor: accent }}
              >
                <Upload className="w-3.5 h-3.5" />
                Add {kind === 'plugins' ? 'Plugin' : 'Mod'} .jar
              </button>
            </>
          )}
          {fullFolderPath && !server.remote && (
            <button
              onClick={() =>
                void openPathInExplorer(fullFolderPath).then((err) => {
                  if (err) pushToast({ level: 'warning', title: err });
                })
              }
              className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Open Folder
            </button>
          )}
          <button
            onClick={() => void load(kind)}
            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300"
            title="Refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${kind} by name, ID, filename, or description...`}
            className="w-full bg-[#0f1623] border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-1 bg-[#0f1623] border border-white/[0.07] rounded-xl p-1">
          {(['all', 'enabled', 'disabled'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1 rounded-lg text-xs capitalize ${
                filter === f ? 'bg-white/10 text-white font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl divide-y divide-white/[0.05] overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            Inspecting JAR metadata inside <code>{kind}/</code>...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
            <Package className="w-7 h-7 text-slate-600" />
            <span>
              {items.length === 0
                ? isInactiveTab
                  ? `No JAR files inside leftover ${kind}/ folder.`
                  : `No ${kind} installed in ${kind}/ yet.`
                : `No ${kind} found matching your filter.`}
            </span>
          </div>
        ) : (
          filtered.map((item) => (
            <div
              key={item.fileName}
              className={`px-4 py-3 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors ${
                !item.enabled ? 'opacity-55' : ''
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-white">{item.name}</span>
                  {item.version && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-300">
                      v{item.version}
                    </span>
                  )}
                  {item.loaderDetected && (
                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-300">
                      {item.loaderDetected}
                    </span>
                  )}
                  {isInactiveTab && (
                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                      Not Loaded
                    </span>
                  )}
                  {!item.enabled && (
                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-400">
                      Disabled
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                  {item.fileName} • {formatBytes(item.sizeBytes)}
                  {item.authors && item.authors.length > 0 ? ` • by ${item.authors.join(', ')}` : ''}
                </div>
                {item.description && (
                  <div className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                    {item.description}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => void handleToggle(item)}
                  className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                    item.enabled ? (isInactiveTab ? 'bg-amber-500/70' : 'bg-emerald-500') : 'bg-slate-700'
                  }`}
                  title={item.enabled ? 'Disable (.jar.disabled)' : 'Enable (.jar)'}
                >
                  <div
                    className={`w-4 h-4 rounded-full bg-white transition-transform ${
                      item.enabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
                <button
                  onClick={() => void handleDelete(item)}
                  className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
                  title="Delete JAR"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
