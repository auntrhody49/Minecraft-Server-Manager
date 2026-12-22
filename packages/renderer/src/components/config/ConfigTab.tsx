import { useEffect, useMemo, useState } from 'react';
import {
  SERVER_PROPERTIES_MAP,
  SERVER_PROPERTIES_META,
  type ConfigFileEntry,
  type PropertyCategory,
  type ServerProfile,
} from '@msm/shared';
import {
  Code2,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Pin,
  PinOff,
  RotateCcw,
  Save,
  Search,
  Sliders,
  Terminal,
} from 'lucide-react';
import { api } from '../../api/client';
import { formatBytes, openPathInNotepadPlusPlus } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';

interface ConfigTabProps {
  server: ServerProfile;
}

type SubTab = 'properties' | 'configs' | 'launch';

const CATEGORY_ORDER: PropertyCategory[] = [
  'gameplay',
  'network',
  'performance',
  'world',
  'security',
  'rcon',
  'advanced',
];

const CATEGORY_SHORT_LABELS: Record<PropertyCategory, string> = {
  gameplay: 'Gameplay',
  network: 'Network',
  performance: 'Performance',
  world: 'World',
  security: 'Security',
  rcon: 'RCON',
  advanced: 'Advanced',
};

function recordsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

export function ConfigTab({ server }: ConfigTabProps) {
  const settings = useAppStore((s) => s.settings);
  const systemInfo = useAppStore((s) => s.systemInfo);
  const refreshServers = useAppStore((s) => s.refreshServers);
  const pushToast = useAppStore((s) => s.pushToast);
  const guardNavigation = useAppStore((s) => s.guardNavigation);

  const [subTab, setSubTab] = useState<SubTab>('properties');
  const accent = server.ui.accentColor;
  const isRemote = Boolean(server.remote?.isRemote);
  const canPinProps = !isRemote || (server.remote?.permissions.includes('server.customize') ?? false);

  // --- server.properties state ---
  const [propEntries, setPropEntries] = useState<Record<string, string>>({});
  const [savedPropEntries, setSavedPropEntries] = useState<Record<string, string>>({});
  const [propRaw, setPropRaw] = useState('');
  const [savedPropRaw, setSavedPropRaw] = useState('');
  const [propFullPath, setPropFullPath] = useState('');
  const [propRawMode, setPropRawMode] = useState(false);
  const [propSearch, setPropSearch] = useState('');
  const [propCategory, setPropCategory] = useState<PropertyCategory | 'all'>('all');
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [savingProps, setSavingProps] = useState(false);
  const propsPulse = useCompletedPulse(1800);
  const configPulse = useCompletedPulse(1800);
  const launchPulse = useCompletedPulse(1800);

  // --- other configs state ---
  const [configFiles, setConfigFiles] = useState<ConfigFileEntry[]>([]);
  const [configSearch, setConfigSearch] = useState('');
  const [selectedConfig, setSelectedConfig] = useState<ConfigFileEntry | null>(null);
  const [configRaw, setConfigRaw] = useState('');
  const [savedConfigRaw, setSavedConfigRaw] = useState('');
  const [configParsed, setConfigParsed] = useState<unknown | null>(null);
  const [savedConfigParsedJson, setSavedConfigParsedJson] = useState('null');
  const [configParseErr, setConfigParseErr] = useState<string | undefined>();
  const [configViewMode, setConfigViewMode] = useState<'visual' | 'raw'>('raw');
  const [savingConfig, setSavingConfig] = useState(false);

  // --- launch config state ---
  const [launchDraft, setLaunchDraft] = useState(server.launch);
  const [displayAddress, setDisplayAddress] = useState(server.displayAddress || '');
  const [autoStartOnBoot, setAutoStartOnBoot] = useState(server.autoStartOnBoot);
  const [autoRestartOnCrash, setAutoRestartOnCrash] = useState(server.autoRestartOnCrash);
  const [jvmArgsText, setJvmArgsText] = useState(server.launch.jvmArgs.join(' '));
  const [savingLaunch, setSavingLaunch] = useState(false);

  useEffect(() => {
    setLaunchDraft(server.launch);
    setJvmArgsText(server.launch.jvmArgs.join(' '));
    setDisplayAddress(server.displayAddress || '');
    setAutoStartOnBoot(server.autoStartOnBoot);
    setAutoRestartOnCrash(server.autoRestartOnCrash);
  }, [server]);

  useEffect(() => {
    setSelectedConfig(null);
    setConfigRaw('');
    setSavedConfigRaw('');
    setConfigParsed(null);
    setSavedConfigParsedJson('null');

    void api.getProperties(server.id).then((res) => {
      setPropEntries(res.entries);
      setSavedPropEntries(res.entries);
      setPropRaw(res.raw);
      setSavedPropRaw(res.raw);
      setPropFullPath(res.fullPath);
    }).catch(() => {});

    void api.listConfigFiles(server.id).then((res) => {
      setConfigFiles(res.files);
    }).catch(() => {});
  }, [server.id]);

  const openConfigFile = async (entry: ConfigFileEntry) => {
    if (selectedConfig?.relativePath === entry.relativePath) return;
    const proceed = async () => {
      setSelectedConfig(entry);
      try {
        const data = await api.readConfigFile(server.id, entry.relativePath);
        setConfigRaw(data.raw);
        setSavedConfigRaw(data.raw);
        setConfigParsed(data.parsed);
        setSavedConfigParsedJson(JSON.stringify(data.parsed));
        setConfigParseErr(data.parseError);
        const hasComments =
          (entry.format === 'yaml' || entry.format === 'toml') &&
          /^\s*#/m.test(data.raw);
        setConfigViewMode(
          !hasComments &&
            data.parsed &&
            typeof data.parsed === 'object' &&
            !Array.isArray(data.parsed)
            ? 'visual'
            : 'raw',
        );
      } catch (err) {
        pushToast({ level: 'error', title: 'Read failed', message: (err as Error).message });
      }
    };
    guardNavigation(() => {
      void proceed();
    });
  };

  const handleSaveProperties = async () => {
    setSavingProps(true);
    try {
      const res = propRawMode
        ? await api.saveProperties(server.id, { raw: propRaw })
        : await api.saveProperties(server.id, { entries: propEntries });
      setPropEntries(res.entries);
      setSavedPropEntries(res.entries);
      setPropRaw(res.raw);
      setSavedPropRaw(res.raw);
      propsPulse.trigger();
      pushToast({
        level: 'success',
        title: 'server.properties Saved',
        message: 'All comments, escaping, and version-specific keys were preserved.',
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSavingProps(false);
    }
  };

  const handleRevertProperties = () => {
    setPropEntries({ ...savedPropEntries });
    setPropRaw(savedPropRaw);
  };

  const togglePinProperty = async (key: string) => {
    const pinned = server.ui.pinnedProperties;
    const next = pinned.includes(key) ? pinned.filter((k) => k !== key) : [...pinned, key];
    try {
      await api.updateServerUi(server.id, { pinnedProperties: next });
      await refreshServers();
      pushToast({
        level: 'info',
        title: pinned.includes(key) ? `Unpinned ${key}` : `Pinned ${key} to Dashboard`,
      });
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to pin', message: (err as Error).message });
    }
  };

  const handleSaveConfigFile = async () => {
    if (!selectedConfig) return;
    setSavingConfig(true);
    try {
      const res = await api.saveConfigFile(
        server.id,
        configViewMode === 'visual' && configParsed !== null
          ? { path: selectedConfig.relativePath, parsed: configParsed }
          : { path: selectedConfig.relativePath, raw: configRaw },
      );
      setConfigRaw(res.raw);
      setSavedConfigRaw(res.raw);
      setConfigParsed(res.parsed);
      setSavedConfigParsedJson(JSON.stringify(res.parsed));
      configPulse.trigger();
      pushToast({ level: 'success', title: `Saved ${selectedConfig.relativePath}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRevertConfigFile = () => {
    setConfigRaw(savedConfigRaw);
    try {
      setConfigParsed(JSON.parse(savedConfigParsedJson));
    } catch {
      setConfigParsed(null);
    }
  };

  const handleSaveLaunch = async () => {
    setSavingLaunch(true);
    try {
      const jvmArgs = jvmArgsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateServer(server.id, {
        displayAddress: displayAddress.trim() || undefined,
        autoStartOnBoot,
        autoRestartOnCrash,
        launch: { ...launchDraft, jvmArgs },
      });
      await refreshServers();
      launchPulse.trigger();
      pushToast({ level: 'success', title: 'Launch & Runtime Settings Saved' });
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSavingLaunch(false);
    }
  };

  const handleRevertLaunch = () => {
    setLaunchDraft(server.launch);
    setJvmArgsText(server.launch.jvmArgs.join(' '));
    setDisplayAddress(server.displayAddress || '');
    setAutoStartOnBoot(server.autoStartOnBoot);
    setAutoRestartOnCrash(server.autoRestartOnCrash);
  };

  const isPropsDirty = useMemo(() => {
    return propRawMode
      ? propRaw !== savedPropRaw
      : !recordsEqual(propEntries, savedPropEntries);
  }, [propRawMode, propRaw, savedPropRaw, propEntries, savedPropEntries]);

  const isConfigFileDirty = useMemo(() => {
    if (!selectedConfig) return false;
    if (configViewMode === 'visual' && configParsed !== null) {
      return JSON.stringify(configParsed) !== savedConfigParsedJson;
    }
    return configRaw !== savedConfigRaw;
  }, [selectedConfig, configViewMode, configParsed, savedConfigParsedJson, configRaw, savedConfigRaw]);

  const isLaunchDirty = useMemo(() => {
    const draftJvm = jvmArgsText
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ');
    const savedJvm = server.launch.jvmArgs.join(' ');
    return (
      displayAddress.trim() !== (server.displayAddress || '').trim() ||
      autoStartOnBoot !== server.autoStartOnBoot ||
      autoRestartOnCrash !== server.autoRestartOnCrash ||
      draftJvm !== savedJvm ||
      launchDraft.mode !== server.launch.mode ||
      launchDraft.javaPath !== server.launch.javaPath ||
      (launchDraft.minRamMb ?? undefined) !== (server.launch.minRamMb ?? undefined) ||
      (launchDraft.maxRamMb ?? undefined) !== (server.launch.maxRamMb ?? undefined) ||
      (launchDraft.serverJar || '') !== (server.launch.serverJar || '') ||
      Boolean(launchDraft.useJvmArgsFile) !== Boolean(server.launch.useJvmArgsFile) ||
      (launchDraft.forgeArgsFile || '') !== (server.launch.forgeArgsFile || '') ||
      (launchDraft.scriptPath || '') !== (server.launch.scriptPath || '') ||
      launchDraft.gracefulStopTimeoutSec !== server.launch.gracefulStopTimeoutSec
    );
  }, [launchDraft, jvmArgsText, displayAddress, autoStartOnBoot, autoRestartOnCrash, server]);

  const activeDirty =
    subTab === 'properties'
      ? isPropsDirty
      : subTab === 'configs'
        ? isConfigFileDirty
        : isLaunchDirty;
  const activeSaving =
    subTab === 'properties'
      ? savingProps
      : subTab === 'configs'
        ? savingConfig
        : savingLaunch;
  const activeSaved =
    subTab === 'properties'
      ? propsPulse.completed
      : subTab === 'configs'
        ? configPulse.completed
        : launchPulse.completed;
  const activeSaveLabel =
    subTab === 'properties'
      ? 'Save Properties'
      : subTab === 'configs'
        ? 'Save File'
        : 'Save Launch Settings';
  const activeOnSave =
    subTab === 'properties'
      ? handleSaveProperties
      : subTab === 'configs'
        ? handleSaveConfigFile
        : handleSaveLaunch;
  const activeOnRevert =
    subTab === 'properties'
      ? handleRevertProperties
      : subTab === 'configs'
        ? handleRevertConfigFile
        : handleRevertLaunch;

  const handleOpenInNotepad = async (fullPath: string) => {
    const err = await openPathInNotepadPlusPlus(fullPath, settings?.notepadPlusPlusPath);
    if (err) pushToast({ level: 'warning', title: 'Notepad++', message: err });
  };

  // Combine known metadata + any unknown/newer MC 26.2+ keys in server.properties!
  const visiblePropertyItems = useMemo(() => {
    const q = propSearch.trim().toLowerCase();
    const knownKeys = new Set(SERVER_PROPERTIES_META.map((m) => m.key));
    const unknownKeys = Object.keys(propEntries)
      .filter((k) => !knownKeys.has(k))
      .sort()
      .map((key) => ({
        key,
        label: key,
        category: 'advanced' as PropertyCategory,
        type: /secret|password|token/i.test(key)
          ? ('password' as const)
          : propEntries[key] === 'true' || propEntries[key] === 'false'
            ? ('boolean' as const)
            : ('text' as const),
        description: 'Version-specific or mod-added server.properties key (preserved automatically).',
      }));

    const all = [
      ...SERVER_PROPERTIES_META.filter((m) => Object.prototype.hasOwnProperty.call(propEntries, m.key)),
      ...unknownKeys,
    ];

    return all.filter((item) => {
      if (propCategory !== 'all' && item.category !== propCategory) return false;
      if (!q) return true;
      return (
        item.key.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [propEntries, propSearch, propCategory]);

  const filteredConfigFiles = useMemo(() => {
    const q = configSearch.trim().toLowerCase();
    if (!q) return configFiles;
    return configFiles.filter((f) => f.relativePath.toLowerCase().includes(q));
  }, [configFiles, configSearch]);

  const groupLabels: Record<ConfigFileEntry['group'], string> = {
    root: 'Root Server Configs',
    config: 'config/ (Mod & Loader Configs)',
    serverconfig: 'world/serverconfig/ (Forge/NeoForge World Configs)',
    defaultconfigs: 'defaultconfigs/',
    plugins: 'plugins/ (Plugin Configs)',
  };

  return (
    <div className="space-y-4 pb-20">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-[#0f1623] border border-white/[0.07] rounded-xl p-1">
          {(
            [
              { id: 'properties', label: 'server.properties', icon: Sliders },
              { id: 'configs', label: `Config Files (${configFiles.length})`, icon: FileCode2 },
              { id: 'launch', label: 'Java, RAM & Launch', icon: Terminal },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              onClick={() => {
                if (item.id === subTab) return;
                guardNavigation(() => setSubTab(item.id));
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                subTab === item.id
                  ? 'bg-white/10 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <item.icon className="w-3.5 h-3.5" style={subTab === item.id ? { color: accent } : undefined} />
              {item.label}
            </button>
          ))}
        </div>

        {subTab === 'properties' && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => guardNavigation(() => setPropRawMode((v) => !v))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
            >
              <Code2 className="w-3.5 h-3.5" />
              {propRawMode ? 'Visual Mode' : 'Raw Text'}
            </button>
            {propFullPath && !server.remote && (
              <button
                onClick={() => void handleOpenInNotepad(propFullPath)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 flex items-center gap-1.5"
              >
                <FileText className="w-3.5 h-3.5" />
                Open in Notepad++
              </button>
            )}
            {isPropsDirty && (
              <button
                disabled={savingProps}
                onClick={handleRevertProperties}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-600/55 hover:bg-slate-500/75 border border-white/10 text-slate-100 flex items-center gap-1.5 disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Revert
              </button>
            )}
            <button
              disabled={savingProps}
              onClick={() => void handleSaveProperties()}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: accent }}
            >
              {propsPulse.completed ? (
                <>
                  <AnimatedCheckmark size={14} color="#020617" />
                  Saved!
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  {savingProps ? 'Saving...' : 'Save Properties'}
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Sub-tab 1: server.properties */}
      {subTab === 'properties' && (
        propRawMode ? (
          <textarea
            value={propRaw}
            onChange={(e) => setPropRaw(e.target.value)}
            spellCheck={false}
            className="w-full h-[540px] bg-[#070a11] border border-white/10 rounded-2xl p-4 font-mono text-xs text-slate-200 focus:outline-none focus:border-white/25"
          />
        ) : (
          <div className="space-y-4">
            {/* Filter bar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={propSearch}
                  onChange={(e) => setPropSearch(e.target.value)}
                  placeholder="Search properties (e.g. view-distance, port, pvp, motd)..."
                  className="w-full bg-[#0f1623] border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-white/25"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                <button
                  onClick={() => setPropCategory('all')}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border ${
                    propCategory === 'all'
                      ? 'bg-white/10 border-white/25 text-white'
                      : 'bg-[#0f1623] border-white/[0.06] text-slate-400 hover:text-white'
                  }`}
                >
                  All
                </button>
                {CATEGORY_ORDER.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setPropCategory(cat)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border ${
                      propCategory === cat
                        ? 'bg-white/10 border-white/25 text-white'
                        : 'bg-[#0f1623] border-white/[0.06] text-slate-400 hover:text-white'
                    }`}
                  >
                    {CATEGORY_SHORT_LABELS[cat]}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visiblePropertyItems.map((meta) => {
                const value = propEntries[meta.key] ?? '';
                const isPinned = server.ui.pinnedProperties.includes(meta.key);
                const revealed = Boolean(revealedSecrets[meta.key]);
                const knownMeta = SERVER_PROPERTIES_MAP.get(meta.key);

                return (
                  <div
                    key={meta.key}
                    className="bg-[#0f1623] border border-white/[0.07] rounded-xl p-3.5 flex flex-col gap-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                          <span className="truncate">{meta.label}</span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">{meta.key}</div>
                      </div>
                      {canPinProps && (
                        <button
                          onClick={() => void togglePinProperty(meta.key)}
                          title={isPinned ? 'Unpin from Dashboard' : 'Pin to Dashboard'}
                          className={`p-1.5 rounded-lg border transition-colors shrink-0 ${
                            isPinned
                              ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                              : 'bg-white/[0.03] border-white/[0.07] text-slate-500 hover:text-slate-200'
                          }`}
                        >
                          {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                        </button>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-400 leading-snug">{meta.description}</p>

                    <div className="pt-1 mt-auto">
                      {meta.type === 'boolean' ? (
                        <button
                          onClick={() =>
                            setPropEntries((p) => ({
                              ...p,
                              [meta.key]: value === 'true' ? 'false' : 'true',
                            }))
                          }
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                            value === 'true'
                              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                              : 'bg-white/[0.04] border-white/10 text-slate-400'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full ${
                              value === 'true' ? 'bg-emerald-400' : 'bg-slate-600'
                            }`}
                          />
                          {value === 'true' ? 'Enabled (true)' : 'Disabled (false)'}
                        </button>
                      ) : meta.type === 'select' && knownMeta?.options ? (
                        <select
                          value={value}
                          onChange={(e) =>
                            setPropEntries((p) => ({ ...p, [meta.key]: e.target.value }))
                          }
                          className="w-full bg-[#090d16] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-white/25"
                        >
                          {knownMeta.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : meta.type === 'password' ? (
                        <div className="flex gap-1.5">
                          <input
                            type={revealed ? 'text' : 'password'}
                            value={value}
                            onChange={(e) =>
                              setPropEntries((p) => ({ ...p, [meta.key]: e.target.value }))
                            }
                            className="flex-1 bg-[#090d16] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-white/25"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedSecrets((prev) => ({ ...prev, [meta.key]: !prev[meta.key] }))
                            }
                            className="px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-400 hover:text-white"
                            title={revealed ? 'Hide secret' : 'Reveal secret'}
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      ) : (
                        <input
                          type={meta.type === 'number' ? 'number' : 'text'}
                          value={value}
                          onChange={(e) =>
                            setPropEntries((p) => ({ ...p, [meta.key]: e.target.value }))
                          }
                          className="w-full bg-[#090d16] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-white/25"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}

      {/* Sub-tab 2: YAML / TOML / JSON / Serverconfig Explorer */}
      {subTab === 'configs' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[540px]">
          <div className="lg:col-span-4 bg-[#0f1623] border border-white/[0.07] rounded-2xl p-3 flex flex-col gap-2.5 max-h-[620px]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={configSearch}
                onChange={(e) => setConfigSearch(e.target.value)}
                placeholder="Filter configs (TOML, YAML, JSON)..."
                className="w-full bg-[#090d16] border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 focus:outline-none"
              />
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {(['root', 'config', 'serverconfig', 'defaultconfigs', 'plugins'] as const).map((group) => {
                const items = filteredConfigFiles.filter((f) => f.group === group);
                if (items.length === 0) return null;
                return (
                  <div key={group}>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 px-2 mb-1">
                      {groupLabels[group]} ({items.length})
                    </div>
                    <div className="space-y-0.5">
                      {items.map((f) => (
                        <button
                          key={f.relativePath}
                          onClick={() => void openConfigFile(f)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors ${
                            selectedConfig?.relativePath === f.relativePath
                              ? 'bg-white/10 text-white'
                              : 'text-slate-300 hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="truncate font-mono text-[11px]">{f.relativePath}</span>
                          <span className="text-[10px] text-slate-500 shrink-0 uppercase">{f.format}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-8 bg-[#0f1623] border border-white/[0.07] rounded-2xl p-4 flex flex-col gap-3 max-h-[620px]">
            {!selectedConfig ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-500 text-xs gap-2">
                <FileCode2 className="w-8 h-8 text-slate-600" />
                <p>Select any YAML, TOML, JSON, or properties file on the left to inspect or edit.</p>
                <p className="text-[11px] text-slate-600">
                  Native folders (<code>config/</code>, <code>world/serverconfig/</code>, <code>plugins/</code>) are read directly untouched.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.07]">
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold text-white truncate">
                      {selectedConfig.relativePath}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {selectedConfig.format.toUpperCase()} • {formatBytes(selectedConfig.sizeBytes)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {Boolean(
                      configParsed && typeof configParsed === 'object' && !Array.isArray(configParsed),
                    ) && (
                      <button
                        onClick={() =>
                          guardNavigation(() =>
                            setConfigViewMode((m) => (m === 'visual' ? 'raw' : 'visual')),
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200"
                      >
                        {configViewMode === 'visual' ? 'Raw Text' : 'Visual Fields'}
                      </button>
                    )}
                    {!server.remote && (
                      <button
                        onClick={() => void handleOpenInNotepad(selectedConfig.fullPath)}
                        className="px-2.5 py-1.5 rounded-lg text-xs bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 flex items-center gap-1"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Notepad++
                      </button>
                    )}
                    <button
                      disabled={savingConfig}
                      onClick={() => void handleSaveConfigFile()}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
                      style={{ backgroundColor: accent }}
                    >
                      {configPulse.completed ? (
                        <>
                          <AnimatedCheckmark size={14} color="#020617" />
                          Saved!
                        </>
                      ) : (
                        <>
                          <Save className="w-3.5 h-3.5" />
                          {savingConfig ? 'Saving...' : 'Save'}
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {configParseErr && (
                  <div className="text-[11px] px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200">
                    Showing raw editor (structured parser note: {configParseErr})
                  </div>
                )}

                {configViewMode === 'visual' &&
                  (selectedConfig.format === 'yaml' || selectedConfig.format === 'toml') && (
                    <div className="text-[11px] px-3 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/25 text-sky-200">
                      Visual mode reformats {selectedConfig.format.toUpperCase()} structure cleanly on save. Switch to <strong>Raw Text</strong> if you want to preserve inline <code>#</code> comments.
                    </div>
                  )}

                {configViewMode === 'visual' &&
                configParsed &&
                typeof configParsed === 'object' &&
                !Array.isArray(configParsed) ? (
                  <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                    <StructuredObjectEditor
                      data={configParsed as Record<string, unknown>}
                      onChange={(next) => setConfigParsed(next)}
                    />
                  </div>
                ) : (
                  <textarea
                    value={configRaw}
                    onChange={(e) => setConfigRaw(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full bg-[#070a11] border border-white/10 rounded-xl p-3 font-mono text-xs text-slate-200 focus:outline-none resize-none"
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Sub-tab 3: Java, RAM & Launch Settings */}
      {subTab === 'launch' && (
        <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl p-6 max-w-3xl space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-white">Launch, Java Runtime &amp; Boot Behavior</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Supports direct Java execution (recommended for WoL pre-login headless startup) or custom .bat / .ps1 scripts.
              </p>
            </div>
            <button
              disabled={savingLaunch}
              onClick={() => void handleSaveLaunch()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 flex items-center gap-1.5"
              style={{ backgroundColor: accent }}
            >
              {launchPulse.completed ? (
                <>
                  <AnimatedCheckmark size={14} color="#020617" />
                  Saved!
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  {savingLaunch ? 'Saving...' : 'Save Launch Settings'}
                </>
              )}
            </button>
          </div>

          {isRemote && (
            <div className="px-3.5 py-2.5 rounded-xl bg-sky-500/10 border border-sky-500/25 text-xs text-sky-200">
              Host execution paths (Java binary, JAR/script target, JVM flags, and PC boot auto-start) are locked by the host for security. You can adjust RAM limits, timeout, crash auto-restart, and display address.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Launch Mode</label>
              <select
                disabled={isRemote}
                value={launchDraft.mode}
                onChange={(e) =>
                  setLaunchDraft((l) => ({ ...l, mode: e.target.value as 'java-direct' | 'script' }))
                }
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-100 disabled:opacity-50"
              >
                <option value="java-direct">Direct Java Mode (Recommended — headless &amp; no pause hang)</option>
                <option value="script">Run Existing .bat / .ps1 Script</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Display Connection Address (for Copy IP button)
              </label>
              <input
                value={displayAddress}
                onChange={(e) => setDisplayAddress(e.target.value)}
                placeholder="play.example.com:25565"
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
              />
            </div>
          </div>

          {launchDraft.mode === 'java-direct' ? (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Java Executable</label>
                <div className="flex gap-2">
                  <input
                    disabled={isRemote}
                    value={launchDraft.javaPath}
                    onChange={(e) => setLaunchDraft((l) => ({ ...l, javaPath: e.target.value }))}
                    className="flex-1 bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 disabled:opacity-50"
                  />
                  {!isRemote && systemInfo && systemInfo.javaInstallations.length > 0 && (
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) setLaunchDraft((l) => ({ ...l, javaPath: e.target.value }));
                      }}
                      className="bg-[#090d16] border border-white/10 rounded-xl px-2.5 py-2 text-xs text-slate-200"
                    >
                      <option value="">Detected JDKs...</option>
                      {systemInfo.javaInstallations.map((j) => (
                        <option key={j.path} value={j.path}>
                          Java {j.majorVersion ?? j.version} ({j.vendor || 'JDK'})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Min RAM (MB)</label>
                  <input
                    type="number"
                    value={launchDraft.minRamMb ?? ''}
                    onChange={(e) =>
                      setLaunchDraft((l) => ({
                        ...l,
                        minRamMb: e.target.value ? parseInt(e.target.value, 10) : undefined,
                      }))
                    }
                    placeholder="e.g. 4096"
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Max RAM (MB)</label>
                  <input
                    type="number"
                    value={launchDraft.maxRamMb ?? ''}
                    onChange={(e) =>
                      setLaunchDraft((l) => ({
                        ...l,
                        maxRamMb: e.target.value ? parseInt(e.target.value, 10) : undefined,
                      }))
                    }
                    placeholder="e.g. 8192"
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Graceful Stop Timeout (s)</label>
                  <input
                    type="number"
                    value={launchDraft.gracefulStopTimeoutSec}
                    onChange={(e) =>
                      setLaunchDraft((l) => ({
                        ...l,
                        gracefulStopTimeoutSec: parseInt(e.target.value, 10) || 45,
                      }))
                    }
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
              </div>

              {launchDraft.forgeArgsFile ? (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Forge / NeoForge Args File
                  </label>
                  <input
                    disabled={isRemote}
                    value={launchDraft.forgeArgsFile}
                    onChange={(e) => setLaunchDraft((l) => ({ ...l, forgeArgsFile: e.target.value }))}
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 disabled:opacity-50"
                  />
                  <label className="flex items-center gap-2 mt-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      disabled={isRemote}
                      type="checkbox"
                      checked={Boolean(launchDraft.useJvmArgsFile)}
                      onChange={(e) =>
                        setLaunchDraft((l) => ({ ...l, useJvmArgsFile: e.target.checked }))
                      }
                    />
                    Read RAM &amp; JVM flags from <code className="text-slate-200">@user_jvm_args.txt</code>
                  </label>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Server JAR</label>
                  <input
                    disabled={isRemote}
                    value={launchDraft.serverJar || ''}
                    onChange={(e) => setLaunchDraft((l) => ({ ...l, serverJar: e.target.value }))}
                    placeholder="fabric-server-launch.jar"
                    className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 disabled:opacity-50"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Extra JVM Flags</label>
                <input
                  disabled={isRemote}
                  value={jvmArgsText}
                  onChange={(e) => setJvmArgsText(e.target.value)}
                  placeholder="e.g. -XX:+UseG1GC -XX:+UnlockExperimentalVMOptions"
                  className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 disabled:opacity-50"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Launch Script (.bat / .ps1 relative to server folder)
              </label>
              <input
                disabled={isRemote}
                value={launchDraft.scriptPath || ''}
                onChange={(e) => setLaunchDraft((l) => ({ ...l, scriptPath: e.target.value }))}
                placeholder="start.bat"
                className="w-full bg-[#090d16] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 disabled:opacity-50"
              />
            </div>
          )}

          <div className="pt-3 border-t border-white/[0.07] space-y-2.5">
            {!isRemote && (
              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-slate-100">Auto-start on PC Boot (Wake-on-LAN / Pre-Login)</div>
                  <div className="text-[11px] text-slate-400">
                    Starts this server automatically before Windows login when the Boot Daemon service is installed.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoStartOnBoot}
                  onChange={(e) => setAutoStartOnBoot(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>
            )}

            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-slate-100">Auto-restart on Unexpected Crash</div>
                <div className="text-[11px] text-slate-400">
                  Restarts automatically if the JVM crashes with a non-zero exit code (paused after 3 crashes in 5 minutes).
                </div>
              </div>
              <input
                type="checkbox"
                checked={autoRestartOnCrash}
                onChange={(e) => setAutoRestartOnCrash(e.target.checked)}
                className="w-4 h-4 accent-emerald-500"
              />
            </label>
          </div>
        </div>
      )}

      <UnsavedChangesBar
        dirty={activeDirty}
        saving={activeSaving}
        saved={activeSaved}
        accentColor={accent}
        saveLabel={activeSaveLabel}
        onSave={activeOnSave}
        onRevert={activeOnRevert}
      />
    </div>
  );
}

function StructuredObjectEditor({
  data,
  onChange,
  depth = 0,
}: {
  data: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  depth?: number;
}) {
  const entries = Object.entries(data);

  return (
    <div className={`space-y-2 ${depth > 0 ? 'pl-3 border-l border-white/10' : ''}`}>
      {entries.map(([key, val]) => {
        if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
          return (
            <div key={key} className="bg-[#090d16]/70 border border-white/[0.06] rounded-xl p-3 space-y-2">
              <div className="text-xs font-mono font-semibold text-slate-200">{key}</div>
              <StructuredObjectEditor
                data={val as Record<string, unknown>}
                onChange={(childNext) => onChange({ ...data, [key]: childNext })}
                depth={depth + 1}
              />
            </div>
          );
        }

        if (typeof val === 'boolean') {
          return (
            <div
              key={key}
              className="flex items-center justify-between bg-[#090d16]/60 border border-white/[0.05] rounded-lg px-3 py-2"
            >
              <span className="text-xs font-mono text-slate-300">{key}</span>
              <button
                onClick={() => onChange({ ...data, [key]: !val })}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold ${
                  val ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/[0.06] text-slate-400'
                }`}
              >
                {val ? 'true' : 'false'}
              </button>
            </div>
          );
        }

        if (typeof val === 'number') {
          return (
            <div
              key={key}
              className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.05] rounded-lg px-3 py-2"
            >
              <span className="text-xs font-mono text-slate-300 truncate">{key}</span>
              <input
                type="number"
                value={val}
                onChange={(e) => onChange({ ...data, [key]: Number(e.target.value) })}
                className="w-36 bg-[#111827] border border-white/10 rounded px-2 py-1 text-xs font-mono text-slate-100 text-right"
              />
            </div>
          );
        }

        if (Array.isArray(val)) {
          return (
            <ArrayFieldInput
              key={key}
              label={key}
              value={val}
              onChange={(nextArr) => onChange({ ...data, [key]: nextArr })}
            />
          );
        }

        return (
          <div
            key={key}
            className="flex items-center justify-between gap-3 bg-[#090d16]/60 border border-white/[0.05] rounded-lg px-3 py-2"
          >
            <span className="text-xs font-mono text-slate-300 truncate">{key}</span>
            <input
              value={String(val ?? '')}
              onChange={(e) => onChange({ ...data, [key]: e.target.value })}
              className="w-56 bg-[#111827] border border-white/10 rounded px-2 py-1 text-xs font-mono text-slate-100"
            />
          </div>
        );
      })}
    </div>
  );
}

function ArrayFieldInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: unknown[];
  onChange: (next: unknown[]) => void;
}) {
  const [draftText, setDraftText] = useState(() => JSON.stringify(value));
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraftText(JSON.stringify(value));
    setInvalid(false);
  }, [value]);

  return (
    <div className="bg-[#090d16]/60 border border-white/[0.05] rounded-lg px-3 py-2 space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-mono text-slate-300">{label} (JSON array)</span>
        {invalid && <span className="text-[10px] text-amber-400">Invalid JSON array</span>}
      </div>
      <input
        value={draftText}
        onChange={(e) => {
          const text = e.target.value;
          setDraftText(text);
          try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) {
              setInvalid(false);
              onChange(parsed);
            } else {
              setInvalid(true);
            }
          } catch {
            setInvalid(true);
          }
        }}
        className={`w-full bg-[#111827] border rounded px-2 py-1 text-xs font-mono text-slate-200 ${
          invalid ? 'border-amber-500/50' : 'border-white/10'
        }`}
      />
    </div>
  );
}
