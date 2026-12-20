import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConsoleLine } from '@msm/shared';
import {
  ArrowDownToLine,
  Eraser,
  Search,
  Send,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

interface ConsoleViewProps {
  serverId: string;
  accentColor: string;
  compact?: boolean;
  isRunning: boolean;
}

const ANSI_COLOR_MAP: Record<number, string> = {
  30: '#64748b',
  31: '#f87171',
  32: '#4ade80',
  33: '#facc15',
  34: '#60a5fa',
  35: '#c084fc',
  36: '#22d3ee',
  37: '#e2e8f0',
  90: '#94a3b8',
  91: '#fca5a5',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#d8b4fe',
  96: '#67e8f9',
  97: '#ffffff',
};

function renderAnsiLine(line: ConsoleLine) {
  if (line.stream === 'system') {
    return <span className="text-sky-400 font-medium">{line.text}</span>;
  }
  if (line.stream === 'input') {
    return <span className="text-emerald-300 font-semibold">{line.text}</span>;
  }

  // eslint-disable-next-line no-control-regex
  const parts = line.text.split(/(\x1B\[[0-9;]*m)/g);
  let currentColor: string | undefined;
  let bold = false;

  const hasAnsi = parts.length > 1;
  if (!hasAnsi) {
    if (/\b(ERROR|FATAL|SEVERE|Exception)\b/i.test(line.text) || line.stream === 'stderr') {
      return <span className="text-rose-400">{line.text}</span>;
    }
    if (/\bWARN(ING)?\b/i.test(line.text)) {
      return <span className="text-amber-300">{line.text}</span>;
    }
    return <span className="text-slate-200">{line.text}</span>;
  }

  return (
    <>
      {parts.map((part, idx) => {
        // eslint-disable-next-line no-control-regex
        const match = /^\x1B\[([0-9;]*)m$/.exec(part);
        if (match) {
          const codes = (match[1] || '0').split(';').map((n) => parseInt(n, 10) || 0);
          for (const code of codes) {
            if (code === 0) {
              currentColor = undefined;
              bold = false;
            } else if (code === 1) {
              bold = true;
            } else if (ANSI_COLOR_MAP[code]) {
              currentColor = ANSI_COLOR_MAP[code];
            }
          }
          return null;
        }
        if (!part) return null;
        return (
          <span
            key={idx}
            style={{ color: currentColor, fontWeight: bold ? 600 : undefined }}
          >
            {part}
          </span>
        );
      })}
    </>
  );
}

const EMPTY_LINES: ConsoleLine[] = [];

export function ConsoleView({ serverId, accentColor, compact = false, isRunning }: ConsoleViewProps) {
  const rawLines = useAppStore((s) => s.consoles[serverId]);
  const lines = rawLines ?? EMPTY_LINES;
  const loadConsole = useAppStore((s) => s.loadConsole);
  const clearConsoleLocal = useAppStore((s) => s.clearConsoleLocal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [search, setSearch] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadConsole(serverId);
  }, [serverId, loadConsole]);

  const filteredLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? lines.filter((l) => l.text.toLowerCase().includes(q)) : lines;
    return compact ? list.slice(-150) : list;
  }, [lines, search, compact]);

  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [filteredLines.length, autoScroll]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = command.trim();
    if (!cmd) return;
    try {
      await api.sendCommand(serverId, cmd);
      setHistory((prev) => [cmd, ...prev.filter((h) => h !== cmd)].slice(0, 50));
      setHistoryIdx(-1);
      setCommand('');
    } catch (err) {
      pushToast({
        level: 'error',
        title: 'Command Failed',
        message: (err as Error).message,
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setCommand(history[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setCommand('');
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setCommand(history[next] ?? '');
      }
    }
  };

  const handleClear = async () => {
    clearConsoleLocal(serverId);
    await api.clearConsole(serverId).catch(() => {});
  };

  return (
    <div
      className={`flex flex-col bg-[#070a11] border border-white/[0.08] rounded-2xl overflow-hidden ${
        compact ? 'h-80' : 'h-[calc(100vh-250px)] min-h-[420px]'
      }`}
    >
      {/* Toolbar */}
      <div className="px-3.5 py-2 bg-[#0c1220] border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          <TerminalIcon className="w-3.5 h-3.5" style={{ color: accentColor }} />
          <span>Live Console</span>
          <span className="text-[11px] font-normal text-slate-500">({filteredLines.length} lines)</span>
        </div>

        <div className="flex items-center gap-2">
          {!compact && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter logs..."
                className="bg-[#090d16] border border-white/10 rounded-lg pl-8 pr-2.5 py-1 text-xs text-slate-200 w-44 focus:outline-none focus:border-white/25"
              />
            </div>
          )}
          <button
            onClick={() => setAutoScroll((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 border transition-colors ${
              autoScroll
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                : 'bg-white/[0.04] border-white/10 text-slate-400 hover:text-white'
            }`}
            title="Toggle auto-scroll"
          >
            <ArrowDownToLine className="w-3 h-3" />
            Auto
          </button>
          <button
            onClick={() => void handleClear()}
            className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-white/10 text-slate-400 hover:text-white border border-white/10"
            title="Clear console buffer"
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Log Viewport */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (!nearBottom && autoScroll) setAutoScroll(false);
        }}
        style={{ fontSize: 'var(--msm-console-font)' }}
        className="flex-1 overflow-y-auto p-3.5 font-mono leading-relaxed select-text space-y-0.5"
      >
        {filteredLines.length === 0 ? (
          <div className="h-full flex items-center justify-center text-slate-600 text-xs">
            {isRunning ? 'Waiting for server output...' : 'Server is offline. Start the server to see live console output.'}
          </div>
        ) : (
          filteredLines.map((line) => (
            <div key={line.id} className="whitespace-pre-wrap break-all hover:bg-white/[0.025] px-1 rounded">
              <span className="text-slate-600 mr-2 select-none text-[11px]">
                {new Date(line.timestamp).toLocaleTimeString([], { hour12: false })}
              </span>
              {renderAnsiLine(line)}
            </div>
          ))
        )}
      </div>

      {/* Command Input */}
      <form
        onSubmit={(e) => void handleSend(e)}
        className="px-3 py-2 bg-[#0c1220] border-t border-white/[0.06] flex items-center gap-2 shrink-0"
      >
        <span className="font-mono text-xs font-bold" style={{ color: accentColor }}>
          &gt;
        </span>
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={!isRunning}
          placeholder={
            isRunning
              ? 'Type a server command (e.g. say Hello, list, save-all)... Use ↑/↓ for history'
              : 'Start server to send commands'
          }
          className="flex-1 bg-transparent text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!isRunning || !command.trim()}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5 transition-opacity disabled:opacity-35"
          style={{ backgroundColor: accentColor }}
        >
          <Send className="w-3 h-3" />
          Send
        </button>
      </form>
    </div>
  );
}
