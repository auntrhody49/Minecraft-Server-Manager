import { Minus, Square, X, ShieldCheck, Wifi, WifiOff } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';

export function TitleBar() {
  const connected = useAppStore((s) => s.connected);
  const daemonMode = useAppStore((s) => s.daemonMode);
  const bootInstalled = useAppStore((s) => s.systemInfo?.bootService.installed);
  const servers = useAppStore((s) => s.servers);
  const states = useAppStore((s) => s.states);
  const minimizeToTray = useAppStore((s) => s.settings?.minimizeToTray ?? true);

  const onlineCount = servers.filter((s) => states[s.id]?.status === 'running').length;

  return (
    <header className="h-10 bg-[#070a12]/90 backdrop-blur-md border-b border-white/[0.06] flex items-center justify-between px-3 select-none app-drag shrink-0 z-30">
      <div className="flex items-center gap-2.5 app-no-drag">
        <img
          src="./app-icon.png"
          alt="Minecraft Server Manager"
          className="w-6 h-6 rounded-md object-cover border border-white/10 shadow-sm"
        />
        <span className="text-xs font-semibold tracking-wide text-slate-200">
          Minecraft Server Manager
        </span>

        <div className="h-3.5 w-px bg-white/10 mx-1" />

        <div
          className={`flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full border ${
            connected
              ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
              : 'bg-rose-500/10 text-rose-300 border-rose-500/25'
          }`}
          title={connected ? 'Connected to local background daemon' : 'Reconnecting to daemon...'}
        >
          {connected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
          <span>
            {connected
              ? daemonMode === 'service'
                ? 'WoL Boot Service'
                : bootInstalled
                  ? 'Daemon Ready (WoL Armed)'
                  : 'Local Daemon'
              : 'Reconnecting...'}
          </span>
        </div>

        {onlineCount > 0 && (
          <div className="flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-slate-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>{onlineCount} online</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 app-no-drag">
        {minimizeToTray && window.msmDesktop && (
          <span className="hidden md:flex items-center gap-1 text-[11px] text-slate-500 mr-2">
            <ShieldCheck className="w-3 h-3 text-slate-400" />
            Close hides to tray
          </span>
        )}
        {window.msmDesktop && (
          <>
            <button
              onClick={() => void window.msmDesktop?.windowControl('minimize')}
              className="w-8 h-7 rounded hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors"
              title="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void window.msmDesktop?.windowControl('maximize')}
              className="w-8 h-7 rounded hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors"
              title="Maximize / Restore"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              onClick={() => void window.msmDesktop?.windowControl('close')}
              className="w-8 h-7 rounded hover:bg-rose-500/80 flex items-center justify-center text-slate-400 hover:text-white transition-colors"
              title={minimizeToTray ? 'Minimize to System Tray' : 'Close'}
            >
              <X className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
