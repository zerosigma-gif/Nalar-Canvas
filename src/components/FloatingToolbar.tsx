import React, { useCallback, useEffect, useState } from 'react';
import {
  MousePointer2,
  Hand,
  Link2,
  PlusSquare,
  Type,
  Table2,
  ImagePlus,
  StickyNote,
  Frame,
  Undo2,
  Redo2,
  Wrench,
  X,
} from 'lucide-react';
import { InteractionTool } from '../types/canvas';

interface FloatingToolbarProps {
  tool: InteractionTool;
  canUndo: boolean;
  canRedo: boolean;
  onSelectTool: (t: InteractionTool) => void;
  onAddFloatingNode: () => void;
  onAddTextNode: () => void;
  onAddTableNode: () => void;
  onAddMediaNode: () => void;
  onAddStickyNote: () => void;
  onAddFrame: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

interface SidebarTooltipInfo {
  id: string;
  label: string;
  shortcut: string;
  hint?: string;
}

interface ActiveSidebarTooltip extends SidebarTooltipInfo {
  top: number;
  left: number;
}

const TOOL_ITEMS: {
  id: InteractionTool;
  label: string;
  shortcut: string;
  hint?: string;
  ariaShortcut: string;
  activeClass: string;
  Icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    id: 'select',
    label: 'Pilih & Pindahkan Node',
    shortcut: 'V',
    ariaShortcut: 'V',
    activeClass: 'bg-blue-600 text-white shadow-xs',
    Icon: MousePointer2,
  },
  {
    id: 'pan',
    label: 'Geser Kanvas / Hand',
    shortcut: 'H',
    hint: 'atau Spasi+Seret',
    ariaShortcut: 'H',
    activeClass: 'bg-blue-600 text-white shadow-xs',
    Icon: Hand,
  },
  {
    id: 'connect',
    label: 'Hubungkan Dua Node',
    shortcut: 'C',
    ariaShortcut: 'C',
    activeClass: 'bg-emerald-600 text-white shadow-xs',
    Icon: Link2,
  },
];

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  tool,
  canUndo,
  canRedo,
  onSelectTool,
  onAddFloatingNode,
  onAddTextNode,
  onAddTableNode,
  onAddMediaNode,
  onAddStickyNote,
  onAddFrame,
  onUndo,
  onRedo,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeTooltip, setActiveTooltip] = useState<ActiveSidebarTooltip | null>(null);

  const ActiveToolIcon =
    tool === 'pan' ? Hand : tool === 'connect' ? Link2 : MousePointer2;

  const showTooltip = useCallback((el: HTMLElement, info: SidebarTooltipInfo) => {
    const rect = el.getBoundingClientRect();
    const clampedTop = Math.max(
      28,
      Math.min(window.innerHeight - 28, rect.top + rect.height / 2)
    );
    setActiveTooltip({
      ...info,
      top: clampedTop,
      left: rect.right + 10,
    });
  }, []);

  const hideTooltip = useCallback((id?: string) => {
    setActiveTooltip((prev) => {
      if (!prev) return null;
      if (id && prev.id !== id) return prev;
      return null;
    });
  }, []);

  useEffect(() => {
    const handleClear = () => setActiveTooltip(null);
    window.addEventListener('resize', handleClear);
    return () => window.removeEventListener('resize', handleClear);
  }, []);

  const createItems: {
    id: string;
    label: string;
    shortcut: string;
    hint?: string;
    onClick: () => void;
    Icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: 'add-node',
      label: 'Tambah Node Ide',
      shortcut: 'N',
      onClick: onAddFloatingNode,
      Icon: PlusSquare,
    },
    {
      id: 'add-text',
      label: 'Input Teks',
      shortcut: 'T',
      hint: 'di dalam Frame',
      onClick: onAddTextNode,
      Icon: Type,
    },
    {
      id: 'add-table',
      label: 'Tambah Tabel Dinamis',
      shortcut: 'B',
      onClick: onAddTableNode,
      Icon: Table2,
    },
    {
      id: 'add-media',
      label: 'Tambah Media Visual',
      shortcut: 'M',
      onClick: onAddMediaNode,
      Icon: ImagePlus,
    },
    {
      id: 'add-note',
      label: 'Tambah Catatan Mengambang',
      shortcut: 'S',
      onClick: onAddStickyNote,
      Icon: StickyNote,
    },
    {
      id: 'add-frame',
      label: 'Tambah Frame Grup',
      shortcut: 'F',
      onClick: onAddFrame,
      Icon: Frame,
    },
  ];

  return (
    <>
      {/* Desktop & Laptop Left Tool Rail (anchored safely below TopBar & above BottomControlBar) */}
      <div
        role="toolbar"
        aria-label="Alat Kanvas"
        aria-orientation="vertical"
        className="hidden md:flex fixed left-4 top-20 z-30 flex-col items-center gap-1 p-1.5 rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 shadow-md max-h-[calc(100vh-176px)] overflow-y-auto"
        onPointerDown={(e) => e.stopPropagation()}
        onScroll={() => hideTooltip()}
      >
        {TOOL_ITEMS.map(({ id, label, shortcut, hint, ariaShortcut, activeClass, Icon }) => {
          const isActive = tool === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                hideTooltip();
                onSelectTool(id);
              }}
              onMouseEnter={(e) => showTooltip(e.currentTarget, { id, label, shortcut, hint })}
              onMouseLeave={() => hideTooltip(id)}
              onFocus={(e) => showTooltip(e.currentTarget, { id, label, shortcut, hint })}
              onBlur={() => hideTooltip(id)}
              aria-label={`${label} (${shortcut})`}
              aria-keyshortcuts={ariaShortcut}
              aria-pressed={isActive}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500 ${
                isActive
                  ? activeClass
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4" />
            </button>
          );
        })}

        <div className="w-6 h-px bg-slate-200 dark:bg-slate-700 my-0.5 shrink-0" />

        {createItems.map(({ id, label, shortcut, hint, onClick, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              hideTooltip();
              onClick();
            }}
            onMouseEnter={(e) => showTooltip(e.currentTarget, { id, label, shortcut, hint })}
            onMouseLeave={() => hideTooltip(id)}
            onFocus={(e) => showTooltip(e.currentTarget, { id, label, shortcut, hint })}
            onBlur={() => hideTooltip(id)}
            aria-label={`${label} (${shortcut})`}
            aria-keyshortcuts={shortcut}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500"
          >
            <Icon className="w-4 h-4" />
          </button>
        ))}

        <div className="w-6 h-px bg-slate-200 dark:bg-slate-700 my-0.5 shrink-0" />

        <span
          className="inline-flex shrink-0"
          onMouseEnter={(e) =>
            showTooltip(e.currentTarget, {
              id: 'undo',
              label: 'Urungkan',
              shortcut: 'Ctrl+Z',
            })
          }
          onMouseLeave={() => hideTooltip('undo')}
        >
          <button
            type="button"
            onClick={() => {
              hideTooltip();
              onUndo();
            }}
            onFocus={(e) =>
              showTooltip(e.currentTarget, {
                id: 'undo',
                label: 'Urungkan',
                shortcut: 'Ctrl+Z',
              })
            }
            onBlur={() => hideTooltip('undo')}
            disabled={!canUndo}
            aria-label="Urungkan (Ctrl+Z)"
            aria-keyshortcuts="Control+z"
            className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500 ${
              canUndo
                ? 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                : 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
            }`}
          >
            <Undo2 className="w-4 h-4" />
          </button>
        </span>

        <span
          className="inline-flex shrink-0"
          onMouseEnter={(e) =>
            showTooltip(e.currentTarget, {
              id: 'redo',
              label: 'Ulangi',
              shortcut: 'Ctrl+Y',
              hint: 'atau Ctrl+Shift+Z',
            })
          }
          onMouseLeave={() => hideTooltip('redo')}
        >
          <button
            type="button"
            onClick={() => {
              hideTooltip();
              onRedo();
            }}
            onFocus={(e) =>
              showTooltip(e.currentTarget, {
                id: 'redo',
                label: 'Ulangi',
                shortcut: 'Ctrl+Y',
                hint: 'atau Ctrl+Shift+Z',
              })
            }
            onBlur={() => hideTooltip('redo')}
            disabled={!canRedo}
            aria-label="Ulangi (Ctrl+Y)"
            aria-keyshortcuts="Control+y Control+Shift+z"
            className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500 ${
              canRedo
                ? 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                : 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
            }`}
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </span>
      </div>

      {/* Floating Desktop Sidebar Tooltip (rendered outside scrollable rail so never clipped) */}
      {activeTooltip && (
        <div
          role="tooltip"
          style={{ top: `${activeTooltip.top}px`, left: `${activeTooltip.left}px` }}
          className="hidden md:flex fixed -translate-y-1/2 z-50 pointer-events-none items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white text-slate-950 border border-slate-200/90 shadow-[0_8px_24px_-4px_rgba(15,23,42,0.12),0_2px_6px_-1px_rgba(15,23,42,0.06)] whitespace-nowrap"
        >
          <span
            aria-hidden="true"
            className="absolute -left-1 top-1/2 -translate-y-1/2 w-2 h-2 rotate-45 bg-white border-l border-b border-slate-200/90"
          />
          <span className="text-xs font-medium tracking-[-0.01em] text-slate-950">
            {activeTooltip.label}
          </span>
          {activeTooltip.hint && (
            <span className="text-[11px] font-normal text-slate-500">
              {activeTooltip.hint}
            </span>
          )}
          <kbd className="inline-flex items-center justify-center min-w-[20px] px-1.5 py-0.5 rounded-md bg-slate-50 text-slate-700 border border-slate-200/90 shadow-[0_1px_0_rgba(15,23,42,0.07)] text-[10px] font-mono font-semibold tracking-wide leading-none">
            {activeTooltip.shortcut}
          </kbd>
        </div>
      )}

      {/* Mobile Floating Tool Launcher & Popover (bottom-left thumb zone, clear of BottomControlBar & Minimap) */}
      <div
        className="md:hidden fixed bottom-[72px] left-3 z-30"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {mobileOpen && (
          <>
            <div
              className="fixed inset-0 z-20"
              onClick={() => setMobileOpen(false)}
            />
            <div className="relative z-30 mb-2 w-64 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 shadow-xl p-3 space-y-3">
              <div>
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                  Mode Interaksi
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    title="Pilih & Pindahkan Node (V)"
                    onClick={() => {
                      onSelectTool('select');
                      setMobileOpen(false);
                    }}
                    className={`min-h-[44px] rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                      tool === 'select'
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <MousePointer2 className="w-4 h-4" />
                    <span>Pilih</span>
                  </button>
                  <button
                    type="button"
                    title="Geser Kanvas / Hand (H)"
                    onClick={() => {
                      onSelectTool('pan');
                      setMobileOpen(false);
                    }}
                    className={`min-h-[44px] rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                      tool === 'pan'
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Hand className="w-4 h-4" />
                    <span>Geser</span>
                  </button>
                  <button
                    type="button"
                    title="Hubungkan Dua Node (C)"
                    onClick={() => {
                      onSelectTool('connect');
                      setMobileOpen(false);
                    }}
                    className={`min-h-[44px] rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                      tool === 'connect'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Link2 className="w-4 h-4" />
                    <span>Hubung</span>
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                  Tambah ke Kanvas
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    title="Tambah Node Ide (N)"
                    onClick={() => {
                      onAddFloatingNode();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <PlusSquare className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Ide Baru</span>
                  </button>
                  <button
                    type="button"
                    title="Input Teks di Dalam Frame (T)"
                    onClick={() => {
                      onAddTextNode();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <Type className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>Input Teks</span>
                  </button>
                  <button
                    type="button"
                    title="Tambah Tabel Dinamis (B)"
                    onClick={() => {
                      onAddTableNode();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <Table2 className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Tabel</span>
                  </button>
                  <button
                    type="button"
                    title="Tambah Media Visual (M)"
                    onClick={() => {
                      onAddMediaNode();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <ImagePlus className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Media</span>
                  </button>
                  <button
                    type="button"
                    title="Tambah Catatan Mengambang (S)"
                    onClick={() => {
                      onAddStickyNote();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <StickyNote className="w-4 h-4 text-violet-600 shrink-0" />
                    <span>Catatan</span>
                  </button>
                  <button
                    type="button"
                    title="Tambah Frame Grup (F)"
                    onClick={() => {
                      onAddFrame();
                      setMobileOpen(false);
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-2"
                  >
                    <Frame className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Frame Grup</span>
                  </button>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2">
                <button
                  type="button"
                  title="Urungkan (Ctrl+Z)"
                  onClick={onUndo}
                  disabled={!canUndo}
                  className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Urungkan</span>
                </button>
                <button
                  type="button"
                  title="Ulangi (Ctrl+Y)"
                  onClick={onRedo}
                  disabled={!canRedo}
                  className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>Ulangi</span>
                </button>
              </div>
            </div>
          </>
        )}

        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          aria-label="Buka Alat Kanvas"
          aria-expanded={mobileOpen}
          className={`h-11 px-3 rounded-xl border shadow-md backdrop-blur-md inline-flex items-center gap-2 text-xs font-semibold transition-colors ${
            mobileOpen
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'bg-white/95 dark:bg-slate-900/95 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100'
          }`}
        >
          {mobileOpen ? (
            <X className="w-4 h-4" />
          ) : (
            <ActiveToolIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          )}
          <span className="inline-flex items-center gap-1">
            <Wrench className="w-3.5 h-3.5 opacity-70" />
            <span>Alat</span>
          </span>
        </button>
      </div>
    </>
  );
};


