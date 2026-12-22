import { useEffect, useState } from 'react';
import type { FileEntry, ServerProfile } from '@msm/shared';
import {
  ChevronRight,
  Edit3,
  File,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  formatBytes,
  openPathInExplorer,
  openPathInNotepadPlusPlus,
} from '../../lib/format';
import { useAppStore } from '../../stores/useAppStore';
import { AnimatedCheckmark, useCompletedPulse } from '../ui/AnimatedCheckmark';
import { UnsavedChangesBar } from '../ui/UnsavedChangesBar';

interface FileBrowserTabProps {
  server: ServerProfile;
}

export function FileBrowserTab({ server }: FileBrowserTabProps) {
  const settings = useAppStore((s) => s.settings);
  const pushToast = useAppStore((s) => s.pushToast);
  const guardNavigation = useAppStore((s) => s.guardNavigation);

  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);

  // Quick in-app file viewer/editor modal
  const [editingFile, setEditingFile] = useState<{
    relativePath: string;
    fullPath: string;
    content: string;
    originalContent: string;
  } | null>(null);
  const [savingFile, setSavingFile] = useState(false);
  const fileSavePulse = useCompletedPulse(1600);

  const accent = server.ui.accentColor;

  const loadDir = async (rel = currentPath) => {
    setLoading(true);
    try {
      const res = await api.listFiles(server.id, rel);
      setCurrentPath(res.currentPath);
      setEntries(res.entries);
    } catch (err) {
      pushToast({ level: 'error', title: 'Failed to list directory', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setCurrentPath('');
    void loadDir('');
  }, [server.id]);

  const openInNpp = async (fullPath: string) => {
    const err = await openPathInNotepadPlusPlus(fullPath, settings?.notepadPlusPlusPath);
    if (err) pushToast({ level: 'warning', title: 'Notepad++', message: err });
  };

  const openInExplorer = async (fullPath: string, highlight = false) => {
    const err = await openPathInExplorer(fullPath, highlight);
    if (err) pushToast({ level: 'warning', title: 'File Explorer', message: err });
  };

  const handleQuickEdit = async (entry: FileEntry) => {
    try {
      const res = await api.readFileContent(server.id, entry.relativePath);
      setEditingFile({
        relativePath: entry.relativePath,
        fullPath: res.fullPath,
        content: res.content,
        originalContent: res.content,
      });
    } catch (err) {
      pushToast({ level: 'warning', title: 'Cannot open in-app', message: (err as Error).message });
    }
  };

  const handleSaveEdit = async () => {
    if (!editingFile) return;
    setSavingFile(true);
    try {
      await api.saveFileContent(server.id, editingFile.relativePath, editingFile.content);
      setEditingFile((prev) =>
        prev ? { ...prev, originalContent: prev.content } : null,
      );
      fileSavePulse.trigger();
      pushToast({ level: 'success', title: `Saved ${editingFile.relativePath}` });
      void loadDir(currentPath);
    } catch (err) {
      pushToast({ level: 'error', title: 'Save failed', message: (err as Error).message });
    } finally {
      setSavingFile(false);
    }
  };

  const handleRevertEdit = () => {
    setEditingFile((prev) =>
      prev ? { ...prev, content: prev.originalContent } : null,
    );
  };

  const isEditingDirty = Boolean(
    editingFile && editingFile.content !== editingFile.originalContent,
  );

  const handleNewFolder = async () => {
    const name = window.prompt('New folder name:');
    if (!name?.trim()) return;
    const rel = currentPath ? `${currentPath}/${name.trim()}` : name.trim();
    try {
      await api.createFolder(server.id, rel);
      await loadDir(currentPath);
    } catch (err) {
      pushToast({ level: 'error', title: 'Create folder failed', message: (err as Error).message });
    }
  };

  const handleRename = async (entry: FileEntry) => {
    const nextName = window.prompt('Rename to:', entry.name);
    if (!nextName?.trim() || nextName.trim() === entry.name) return;
    const parent = entry.relativePath.includes('/')
      ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/'))
      : '';
    const newRel = parent ? `${parent}/${nextName.trim()}` : nextName.trim();
    try {
      await api.renameFile(server.id, entry.relativePath, newRel);
      await loadDir(currentPath);
    } catch (err) {
      pushToast({ level: 'error', title: 'Rename failed', message: (err as Error).message });
    }
  };

  const handleDelete = async (entry: FileEntry) => {
    const ok = window.confirm(
      `Permanently delete ${entry.isDirectory ? 'folder' : 'file'} "${entry.relativePath}"?`,
    );
    if (!ok) return;
    try {
      await api.deleteFile(server.id, entry.relativePath);
      await loadDir(currentPath);
      pushToast({ level: 'info', title: `Deleted ${entry.name}` });
    } catch (err) {
      pushToast({ level: 'error', title: 'Delete failed', message: (err as Error).message });
    }
  };

  const breadcrumbs = currentPath ? currentPath.split('/') : [];
  const currentAbsPath = currentPath ? `${server.path}\\${currentPath.replace(/\//g, '\\')}` : server.path;

  return (
    <div className="space-y-4">
      {/* Toolbar + Breadcrumbs */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0f1623] border border-white/[0.07] rounded-2xl px-4 py-3">
        <div className="flex items-center gap-1 text-xs font-mono flex-wrap">
          <button
            onClick={() => void loadDir('')}
            className="px-2 py-1 rounded hover:bg-white/10 text-slate-200 font-semibold"
          >
            {server.name}
          </button>
          {breadcrumbs.map((seg, i) => {
            const target = breadcrumbs.slice(0, i + 1).join('/');
            return (
              <div key={target} className="flex items-center gap-1">
                <ChevronRight className="w-3.5 h-3.5 text-slate-600" />
                <button
                  onClick={() => void loadDir(target)}
                  className="px-2 py-1 rounded hover:bg-white/10 text-slate-300"
                >
                  {seg}
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleNewFolder()}
            className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            New Folder
          </button>
          {!server.remote && (
            <button
              onClick={() => void openInExplorer(currentAbsPath)}
              className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Open in Explorer
            </button>
          )}
          <button
            onClick={() => void loadDir(currentPath)}
            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/10 border border-white/10 text-slate-300"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* File Table */}
      <div className="bg-[#0f1623] border border-white/[0.07] rounded-2xl overflow-hidden">
        <div className="grid grid-cols-12 px-4 py-2.5 bg-white/[0.02] border-b border-white/[0.06] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          <div className="col-span-5">Name</div>
          <div className="col-span-2 text-right">Size</div>
          <div className="col-span-2 text-right">Modified</div>
          <div className="col-span-3 text-right">Actions</div>
        </div>

        <div className="divide-y divide-white/[0.04]">
          {currentPath && (
            <button
              onClick={() => {
                const parent = currentPath.includes('/')
                  ? currentPath.slice(0, currentPath.lastIndexOf('/'))
                  : '';
                void loadDir(parent);
              }}
              className="w-full grid grid-cols-12 px-4 py-2.5 text-left text-xs text-slate-300 hover:bg-white/[0.03]"
            >
              <div className="col-span-12 flex items-center gap-2.5 font-mono">
                <Folder className="w-4 h-4 text-amber-400" />
                <span>..</span>
              </div>
            </button>
          )}

          {entries.map((entry) => (
            <div
              key={entry.relativePath}
              className="grid grid-cols-12 items-center px-4 py-2.5 text-xs hover:bg-white/[0.025] transition-colors gap-2"
            >
              <div
                onClick={() => {
                  if (entry.isDirectory) void loadDir(entry.relativePath);
                  else if (entry.isTextLike) void handleQuickEdit(entry);
                }}
                className="col-span-5 flex items-center gap-2.5 min-w-0 cursor-pointer"
              >
                {entry.isDirectory ? (
                  <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                ) : (
                  <File className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <span className="truncate font-mono text-slate-200 hover:text-white">
                  {entry.name}
                </span>
              </div>

              <div className="col-span-2 text-right font-mono text-[11px] text-slate-400">
                {entry.isDirectory ? '—' : formatBytes(entry.sizeBytes)}
              </div>

              <div className="col-span-2 text-right text-[11px] text-slate-500 truncate">
                {new Date(entry.modifiedAt).toLocaleDateString()}
              </div>

              <div className="col-span-3 flex items-center justify-end gap-1">
                {!entry.isDirectory && !server.remote && (
                  <button
                    onClick={() => void openInNpp(entry.fullPath)}
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-emerald-500/12 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 flex items-center gap-1"
                    title="Open file directly in Notepad++"
                  >
                    <FileText className="w-3 h-3" />
                    Notepad++
                  </button>
                )}
                {entry.isTextLike && (
                  <button
                    onClick={() => void handleQuickEdit(entry)}
                    className="p-1.5 rounded-md hover:bg-white/10 text-slate-400 hover:text-white"
                    title="Quick in-app editor"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                )}
                {!server.remote && (
                  <button
                    onClick={() => void openInExplorer(entry.fullPath, !entry.isDirectory)}
                    className="p-1.5 rounded-md hover:bg-white/10 text-slate-400 hover:text-white"
                    title="Reveal in File Explorer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => void handleRename(entry)}
                  className="px-1.5 py-1 rounded-md hover:bg-white/10 text-[11px] text-slate-400 hover:text-white"
                  title="Rename"
                >
                  Ren
                </button>
                <button
                  onClick={() => void handleDelete(entry)}
                  className="p-1.5 rounded-md hover:bg-rose-500/20 text-slate-500 hover:text-rose-300"
                  title="Delete"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Quick In-App Editor Modal */}
      {editingFile && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0f1623] border border-white/10 rounded-2xl w-full max-w-4xl h-[82vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <div className="font-mono text-xs text-white truncate">{editingFile.relativePath}</div>
                {isEditingDirty && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 shrink-0">
                    Unsaved
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!server.remote && (
                  <button
                    onClick={() => void openInNpp(editingFile.fullPath)}
                    className="px-3 py-1.5 rounded-lg text-xs bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Open in Notepad++
                  </button>
                )}
                {isEditingDirty && (
                  <button
                    disabled={savingFile}
                    onClick={handleRevertEdit}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-600/55 hover:bg-slate-500/75 border border-white/10 text-slate-100 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Revert
                  </button>
                )}
                <button
                  disabled={savingFile}
                  onClick={() => void handleSaveEdit()}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 flex items-center gap-1.5"
                  style={{ backgroundColor: accent }}
                >
                  {fileSavePulse.completed ? (
                    <>
                      <AnimatedCheckmark size={14} color="#020617" />
                      Saved!
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      {savingFile ? 'Saving...' : 'Save'}
                    </>
                  )}
                </button>
                <button
                  onClick={() => guardNavigation(() => setEditingFile(null))}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <textarea
              value={editingFile.content}
              onChange={(e) => setEditingFile({ ...editingFile, content: e.target.value })}
              spellCheck={false}
              className="flex-1 w-full bg-[#070a11] p-4 pb-20 font-mono text-xs text-slate-200 focus:outline-none resize-none"
            />
          </div>

          <UnsavedChangesBar
            dirty={isEditingDirty}
            saving={savingFile}
            saved={fileSavePulse.completed}
            accentColor={accent}
            saveLabel="Save File"
            fullViewport
            zIndexClass="z-[60]"
            onSave={handleSaveEdit}
            onRevert={handleRevertEdit}
          />
        </div>
      )}
    </div>
  );
}
