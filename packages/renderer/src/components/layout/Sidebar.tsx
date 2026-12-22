import { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  GripVertical,
  LayoutGrid,
  Plus,
  Settings,
} from 'lucide-react';
import { api } from '../../api/client';
import { hexToRgba, statusColorClasses } from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { getAvatarRadiusClass, ServerAvatar } from './ServerAvatar';

export function Sidebar() {
  const servers = useAppStore((s) => s.servers);
  const states = useAppStore((s) => s.states);
  const settings = useAppStore((s) => s.settings);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const selectServer = useAppStore((s) => s.selectServer);
  const setShowImportModal = useAppStore((s) => s.setShowImportModal);
  const reorderServersOptimistic = useAppStore((s) => s.reorderServersOptimistic);
  const applyAppearanceLocal = useAppStore((s) => s.applyAppearanceLocal);

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const appearance = settings?.appearance;
  const expanded = appearance?.sidebarMode === 'expanded';
  const dragEnabled = appearance?.dragReorderEnabled ?? true;
  const dragLift =
    (appearance?.animations?.dragLift ?? true) && appearance?.animations?.intensity !== 'reduced';
  const globalAccent = appearance?.globalAccent ?? '#10b981';

  const isHub = activeView.kind === 'hub';
  const isSettings = activeView.kind === 'settings';
  const activeServerId = activeView.kind === 'server' ? activeView.serverId : null;

  const toggleSidebarMode = async () => {
    if (!settings?.appearance) return;
    const nextAppearance = {
      ...settings.appearance,
      sidebarMode: expanded ? ('compact' as const) : ('expanded' as const),
    };
    applyAppearanceLocal(nextAppearance);
    await api.updateSettings({ appearance: nextAppearance }).catch(() => {});
  };

  const handleDrop = (targetId: string) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId(null);
      setOverId(null);
      return;
    }
    const ids = servers.map((s) => s.id);
    const fromIdx = ids.indexOf(draggingId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx !== -1 && toIdx !== -1) {
      const next = [...ids];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved!);
      void reorderServersOptimistic(next);
    }
    setDraggingId(null);
    setOverId(null);
  };

  return (
    <aside
      style={{ backgroundColor: 'var(--msm-sidebar)' }}
      className={`${
        expanded ? 'w-56' : 'w-[74px]'
      } border-r border-white/[0.06] flex flex-col py-3 gap-2 shrink-0 select-none transition-[width] duration-200 z-20`}
    >
      {/* Server Cards Hub Button */}
      <div className="relative px-3">
        {isHub && (
          <span
            className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-7 rounded-r-full"
            style={{ backgroundColor: globalAccent }}
          />
        )}
        <button
          onClick={() => setActiveView({ kind: 'hub' })}
          title="All Servers Hub"
          className={`w-full h-11 rounded-xl flex items-center ${
            expanded ? 'px-3 gap-3 justify-start' : 'justify-center'
          } transition-all border ${
            isHub
              ? 'text-white'
              : 'bg-white/[0.03] border-white/[0.06] text-slate-400 hover:text-slate-100 hover:bg-white/[0.07]'
          }`}
          style={
            isHub
              ? {
                  backgroundColor: hexToRgba(globalAccent, 0.16),
                  borderColor: hexToRgba(globalAccent, 0.42),
                  color: globalAccent,
                }
              : undefined
          }
        >
          <LayoutGrid className="w-5 h-5 shrink-0" />
          {expanded && <span className="text-xs font-semibold truncate">Server Hub</span>}
        </button>
      </div>

      <div className="mx-3 h-px bg-white/[0.08] my-0.5" />

      {/* Server Switcher Rail with Drag-Lift Reordering */}
      <div className="flex-1 w-full flex flex-col gap-2 overflow-y-auto px-3 py-0.5">
        {servers.map((server) => {
          const st = states[server.id];
          const status = st?.status ?? 'stopped';
          const isSelected = activeServerId === server.id;
          const colors = statusColorClasses(status);
          const isDragging = draggingId === server.id;
          const isOver = overId === server.id && draggingId !== null && draggingId !== server.id;

          return (
            <div
              key={server.id}
              draggable={dragEnabled && servers.length > 1}
              onDragStart={(e) => {
                if (!dragEnabled) return;
                setDraggingId(server.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', server.id);
              }}
              onDragOver={(e) => {
                if (!dragEnabled || !draggingId) return;
                e.preventDefault();
                if (overId !== server.id) setOverId(server.id);
              }}
              onDragLeave={() => {
                if (overId === server.id) setOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(server.id);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setOverId(null);
              }}
              className={`relative group transition-all duration-150 rounded-xl ${
                isDragging && dragLift
                  ? 'scale-105 -translate-y-0.5 opacity-85 shadow-2xl z-30'
                  : isOver
                    ? 'ring-2 ring-white/40 bg-white/[0.06]'
                    : ''
              }`}
            >
              <span
                className="absolute -left-3 top-1/2 -translate-y-1/2 w-1 rounded-r-full transition-all"
                style={{
                  height: isSelected ? '28px' : '0px',
                  backgroundColor: server.ui.accentColor,
                }}
              />

              {expanded ? (
                <button
                  onClick={() => selectServer(server.id)}
                  className={`w-full p-2 rounded-xl flex items-center gap-2.5 text-left border transition-all ${
                    isSelected
                      ? 'bg-white/[0.08] text-white'
                      : 'bg-white/[0.02] border-transparent hover:bg-white/[0.05] text-slate-300'
                  }`}
                  style={
                    isSelected
                      ? { borderColor: hexToRgba(server.ui.accentColor, 0.5) }
                      : undefined
                  }
                >
                  <div className="relative shrink-0">
                    <ServerAvatar ui={server.ui} name={server.name} size="sm" />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#0b101b] ${colors.dot}`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate">{server.name}</div>
                    <div className="text-[10px] text-slate-500 truncate">
                      {colors.label}
                      {st ? ` • ${st.onlinePlayers.length}/${st.maxPlayers}` : ''}
                    </div>
                  </div>
                  {dragEnabled && servers.length > 1 && (
                    <GripVertical className="w-3.5 h-3.5 text-slate-600 opacity-0 group-hover:opacity-100 shrink-0 cursor-grab" />
                  )}
                </button>
              ) : (
                <div className="flex justify-center">
                  <button
                    onClick={() => selectServer(server.id)}
                    title={`${server.name} (${colors.label}${st ? ` • ${st.onlinePlayers.length}/${st.maxPlayers} players` : ''})${dragEnabled ? ' — Drag to reorder' : ''}`}
                    className={`relative ${getAvatarRadiusClass(server.ui.iconShape, 'md')} transition-transform ${
                      isSelected ? 'scale-105' : 'hover:scale-105 opacity-85 hover:opacity-100'
                    }`}
                    style={
                      isSelected
                        ? { boxShadow: `0 0 0 2px ${server.ui.accentColor}` }
                        : undefined
                    }
                  >
                    <ServerAvatar ui={server.ui} name={server.name} size="md" />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#0b101b] ${colors.dot}`}
                    />
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {/* Add / Import Server */}
        <button
          onClick={() => setShowImportModal(true)}
          title="Import / Add Minecraft Server"
          className={`w-full h-11 rounded-xl border border-dashed border-white/15 hover:border-emerald-400/60 bg-white/[0.02] hover:bg-emerald-500/10 text-slate-400 hover:text-emerald-300 flex items-center ${
            expanded ? 'px-3 gap-2.5 justify-start' : 'justify-center'
          } transition-all mt-1`}
        >
          <Plus className="w-5 h-5 shrink-0" />
          {expanded && <span className="text-xs font-medium">Add Server</span>}
        </button>
      </div>

      <div className="mx-3 h-px bg-white/[0.08] my-0.5" />

      {/* Collapse/Expand + App Settings */}
      <div className="px-3 flex flex-col gap-1.5">
        <button
          onClick={() => void toggleSidebarMode()}
          title={expanded ? 'Collapse sidebar to icon rail' : 'Expand sidebar with labels'}
          className={`w-full h-9 rounded-xl bg-white/[0.02] hover:bg-white/[0.07] border border-white/[0.05] text-slate-400 hover:text-slate-100 flex items-center ${
            expanded ? 'px-3 gap-2.5 justify-start' : 'justify-center'
          } transition-colors`}
        >
          {expanded ? (
            <>
              <ChevronLeft className="w-4 h-4 shrink-0" />
              <span className="text-[11px] font-medium">Compact Rail</span>
            </>
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </button>

        <div className="relative">
          {isSettings && (
            <span
              className="absolute -left-3 top-1/2 -translate-y-1/2 w-1 h-7 rounded-r-full"
              style={{ backgroundColor: globalAccent }}
            />
          )}
          <button
            onClick={() => setActiveView({ kind: 'settings' })}
            title="App Settings"
            className={`w-full h-11 rounded-xl flex items-center ${
              expanded ? 'px-3 gap-3 justify-start' : 'justify-center'
            } transition-all border ${
              isSettings
                ? 'text-white'
                : 'bg-white/[0.03] border-white/[0.06] text-slate-400 hover:text-slate-100 hover:bg-white/[0.07]'
            }`}
            style={
              isSettings
                ? {
                    backgroundColor: hexToRgba(globalAccent, 0.16),
                    borderColor: hexToRgba(globalAccent, 0.42),
                    color: globalAccent,
                  }
                : undefined
            }
          >
            <Settings className="w-5 h-5 shrink-0" />
            {expanded && <span className="text-xs font-semibold truncate">Settings</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
