import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, GripVertical, Palette, Scan, Trash2, Workflow } from 'lucide-react';
import { CanvasFrame, InteractionTool } from '../types/canvas';
import { FRAME_COLOR_PRESETS, hexToRgba, isDarkHexColor, mixHexColor } from '../utils/templates';

interface CanvasFrameBoxProps {
  frame: CanvasFrame;
  groupedNodeCount: number;
  externalLinkCount?: number;
  isSelected: boolean;
  isDropTarget: boolean;
  isProxyHighlighted?: boolean;
  isPresenting?: boolean;
  tool: InteractionTool;
  darkMode: boolean;
  onSelect: (frameId: string) => void;
  onStartDrag: (e: React.PointerEvent, frameId: string) => void;
  onStartResize: (e: React.PointerEvent, frameId: string) => void;
  onUpdateFrame: (frameId: string, patch: Partial<CanvasFrame>, recordHistory?: boolean) => void;
  onBeginFrameTitleEdit?: (frameId: string) => void;
  onFitToNodes: (frameId: string) => void;
  onOrganizeFrame?: (frameId: string) => void;
  onDeleteFrame: (frameId: string) => void;
  layerMode?: 'full' | 'backdrop' | 'chrome';
}

export const CanvasFrameBox: React.FC<CanvasFrameBoxProps> = ({
  frame,
  groupedNodeCount,
  externalLinkCount = 0,
  isSelected,
  isDropTarget,
  isProxyHighlighted = false,
  isPresenting = false,
  tool,
  darkMode,
  onSelect,
  onStartDrag,
  onStartResize,
  onUpdateFrame,
  onBeginFrameTitleEdit,
  onFitToNodes,
  onOrganizeFrame,
  onDeleteFrame,
  layerMode = 'full',
}) => {
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const pickerWrapperRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!colorPickerOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (
        pickerWrapperRef.current &&
        !pickerWrapperRef.current.contains(e.target as Node)
      ) {
        setColorPickerOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColorPickerOpen(false);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [colorPickerOpen]);

  const activeColor = frame.color || '#2563EB';
  const surfaceBase = darkMode ? '#0F172A' : '#FFFFFF';
  const bodyTint = mixHexColor(
    activeColor,
    surfaceBase,
    isDropTarget ? (darkMode ? 0.24 : 0.14) : darkMode ? 0.15 : 0.085
  );
  const headerTint = mixHexColor(activeColor, surfaceBase, darkMode ? 0.28 : 0.17);
  const borderColor = hexToRgba(
    activeColor,
    isSelected || isDropTarget || isProxyHighlighted ? 0.94 : darkMode ? 0.65 : 0.55
  );
  const headerTextClass = darkMode ? 'text-slate-100' : 'text-slate-900';
  const canInteractWithFrame = !isPresenting && tool !== 'pan';

  const handleFrameGripPointerDown = (e: React.PointerEvent) => {
    if (!canInteractWithFrame || e.button !== 0) return;
    e.stopPropagation();
    onSelect(frame.id);
    onStartDrag(e, frame.id);
  };

  const isCollapsed = Boolean(frame.collapsed);

  if (layerMode === 'backdrop') {
    return (
      <div
        data-frame-id={frame.id}
        style={{
          transform: `translate3d(${frame.x}px, ${frame.y}px, 0)`,
          width: `${frame.width}px`,
          height: isCollapsed ? '42px' : `${frame.height}px`,
          backgroundColor: bodyTint,
          borderColor,
          boxShadow: isProxyHighlighted
            ? `0 0 0 3px ${hexToRgba(activeColor, 0.34)}`
            : isDropTarget
            ? `0 0 0 3px ${hexToRgba(activeColor, 0.26)}`
            : isSelected
            ? `0 0 0 2px ${hexToRgba(activeColor, 0.22)}`
            : undefined,
        }}
        className={`group/frame absolute top-0 left-0 rounded-2xl border-[1.75px] transition-[box-shadow,border-color,background-color] duration-150 select-none pointer-events-none z-[2] ${
          isDropTarget ? 'border-dashed' : ''
        }`}
      />
    );
  }

  const isChromeOnly = layerMode === 'chrome';

  return (
    <div
      data-frame-id={isChromeOnly ? undefined : frame.id}
      data-frame-chrome-id={isChromeOnly ? frame.id : undefined}
      style={{
        transform: `translate3d(${frame.x}px, ${frame.y}px, 0)`,
        width: `${frame.width}px`,
        height: isCollapsed ? '42px' : `${frame.height}px`,
        ...(isChromeOnly
          ? {}
          : {
              backgroundColor: bodyTint,
              borderColor,
              boxShadow: isProxyHighlighted
                ? `0 0 0 3px ${hexToRgba(activeColor, 0.34)}`
                : isDropTarget
                ? `0 0 0 3px ${hexToRgba(activeColor, 0.26)}`
                : isSelected
                ? `0 0 0 2px ${hexToRgba(activeColor, 0.22)}`
                : undefined,
            }),
      }}
      className={`group/frame absolute top-0 left-0 rounded-2xl border-[1.75px] ${
        isChromeOnly ? 'border-transparent' : 'transition-[box-shadow,border-color,background-color] duration-150'
      } select-none pointer-events-none ${
        colorPickerOpen ? 'z-[35]' : isChromeOnly ? 'z-[6]' : 'z-[3]'
      } ${!isChromeOnly && isDropTarget ? 'border-dashed' : ''}`}
    >
      {/* Top Frame Header Strip: Drag Handle + Direct Inline Name/Description Input + Dropup/Dropdown + Color Picker */}
      <div
        onPointerDown={handleFrameGripPointerDown}
        style={{
          backgroundColor: headerTint,
          borderBottomColor: hexToRgba(activeColor, darkMode ? 0.3 : 0.22),
        }}
        className={`relative flex items-center justify-between gap-2 px-2.5 h-10 ${
          isCollapsed ? 'rounded-[14px]' : 'rounded-t-[14px] border-b'
        } ${
          canInteractWithFrame
            ? 'pointer-events-auto cursor-grab active:cursor-grabbing'
            : 'pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <GripVertical
            className="w-3.5 h-3.5 shrink-0 opacity-60"
            style={{ color: activeColor }}
          />
          <input
            ref={titleInputRef}
            type="text"
            value={frame.title}
            disabled={isPresenting}
            placeholder="Nama atau uraian frame..."
            aria-label="Ubah nama atau uraian frame"
            onPointerDown={(e) => {
              if (isPresenting) return;
              e.stopPropagation();
              onSelect(frame.id);
            }}
            onFocus={() => {
              onSelect(frame.id);
              onBeginFrameTitleEdit?.(frame.id);
            }}
            onChange={(e) =>
              onUpdateFrame(frame.id, { title: e.target.value }, false)
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                titleInputRef.current?.blur();
              }
            }}
            className={`w-full min-w-[56px] bg-transparent border border-transparent hover:border-slate-400/40 focus:border-blue-500/70 focus:bg-white/85 dark:focus:bg-slate-900/85 rounded-md px-1.5 py-0.5 text-[13px] font-bold tracking-tight focus:outline-none transition-colors ${headerTextClass} placeholder:font-normal placeholder:opacity-60`}
          />
        </div>

        {/* Node Count & Instant Controls (Always accessible directly on the Frame view) */}
        <div className="flex items-center gap-1 shrink-0">
          <span
            className={`inline-flex items-center gap-1 text-[11px] font-mono tabular-nums whitespace-nowrap px-1 ${
              darkMode ? 'text-slate-300/90' : 'text-slate-600'
            }`}
          >
            <span>{groupedNodeCount} node</span>
            {isCollapsed && externalLinkCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className="font-semibold"
                  style={{ color: activeColor }}
                  title={`${externalLinkCount} tautan terhubung ke luar frame`}
                >
                  {externalLinkCount} tautan
                </span>
              </>
            )}
          </span>

          {!isPresenting && (
            <>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(frame.id);
                  onUpdateFrame(frame.id, { collapsed: !isCollapsed }, true);
                }}
                title={isCollapsed ? 'Bentangkan Frame (Dropdown)' : 'Lipat Frame (Dropup)'}
                aria-label={isCollapsed ? 'Bentangkan Frame (Dropdown)' : 'Lipat Frame (Dropup)'}
                aria-expanded={!isCollapsed}
                className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors ${
                  isCollapsed
                    ? 'bg-white/80 dark:bg-slate-900/80 text-blue-600 dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
                }`}
              >
                {isCollapsed ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronUp className="w-4 h-4" />
                )}
              </button>

              {/* Instant Color Swatch Picker directly on Frame */}
              <div ref={pickerWrapperRef} className="relative flex items-center">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(frame.id);
                    setColorPickerOpen((v) => !v);
                  }}
                  title="Pilih Warna Frame"
                  aria-label="Pilih Warna Frame"
                  aria-expanded={colorPickerOpen}
                  className={`h-7 px-1.5 rounded-lg inline-flex items-center gap-1 transition-colors border ${
                    colorPickerOpen
                      ? 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 shadow-xs'
                      : 'border-transparent hover:bg-white/70 dark:hover:bg-slate-900/60'
                  }`}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-white/90 dark:border-slate-800 shadow-xs shrink-0"
                    style={{ backgroundColor: activeColor }}
                  />
                  <Palette
                    className={`w-3 h-3 ${
                      darkMode ? 'text-slate-300' : 'text-slate-600'
                    }`}
                  />
                </button>

                {colorPickerOpen && (
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 top-9 z-40 w-56 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-2.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      <span>Warna Frame</span>
                      <span className="font-mono uppercase text-[10px] text-slate-400">
                        {activeColor}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {FRAME_COLOR_PRESETS.map((preset) => {
                        const active =
                          activeColor.toLowerCase() === preset.value.toLowerCase();
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => {
                              onUpdateFrame(frame.id, { color: preset.value }, true);
                            }}
                            title={preset.name}
                            aria-label={`Pilih warna ${preset.name}`}
                            style={{ backgroundColor: preset.value }}
                            className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform hover:scale-110 ${
                              active
                                ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-900'
                                : 'border border-black/10 dark:border-white/15'
                            }`}
                          >
                            {active && (
                              <Check
                                className={`w-3.5 h-3.5 ${
                                  isDarkHexColor(preset.value)
                                    ? 'text-white'
                                    : 'text-slate-900'
                                }`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <label className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 cursor-pointer text-[11px] font-medium text-slate-700 dark:text-slate-200">
                      <span>Warna Kustom</span>
                      <span className="inline-flex items-center gap-1.5">
                        <input
                          type="color"
                          value={activeColor}
                          onChange={(e) =>
                            onUpdateFrame(frame.id, { color: e.target.value }, false)
                          }
                          aria-label="Pilih warna kustom frame"
                          className="w-7 h-6 p-0 border border-slate-300 dark:border-slate-600 rounded cursor-pointer bg-transparent"
                        />
                      </span>
                    </label>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={groupedNodeCount === 0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOrganizeFrame?.(frame.id);
                }}
                title={
                  groupedNodeCount > 0
                    ? 'Rapikan Node di Dalam Frame'
                    : 'Masukkan node ke dalam frame terlebih dahulu'
                }
                aria-label="Rapikan Node di Dalam Frame"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60 disabled:opacity-35 disabled:pointer-events-none transition-colors"
              >
                <Workflow className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={groupedNodeCount === 0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onFitToNodes(frame.id);
                }}
                title={
                  groupedNodeCount > 0
                    ? 'Sesuaikan Ukuran Frame Pas ke Node'
                    : 'Masukkan node ke dalam frame terlebih dahulu'
                }
                aria-label="Sesuaikan Ukuran Frame Pas ke Node"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60 disabled:opacity-35 disabled:pointer-events-none transition-colors"
              >
                <Scan className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteFrame(frame.id);
                }}
                title="Hapus Frame (node di dalam tetap aman)"
                aria-label="Hapus Frame"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-white/75 dark:hover:bg-slate-900/60 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Interactive Thin Border Rails (hidden while frame is collapsed into header bar) */}
      {canInteractWithFrame && !isCollapsed && (
        <>
          <div
            onPointerDown={handleFrameGripPointerDown}
            title="Seret Frame beserta node di dalamnya"
            className="pointer-events-auto absolute top-10 bottom-3 -left-1.5 w-3 cursor-grab active:cursor-grabbing"
          />
          <div
            onPointerDown={handleFrameGripPointerDown}
            title="Seret Frame beserta node di dalamnya"
            className="pointer-events-auto absolute top-10 bottom-3 -right-1.5 w-3 cursor-grab active:cursor-grabbing"
          />
          <div
            onPointerDown={handleFrameGripPointerDown}
            title="Seret Frame beserta node di dalamnya"
            className="pointer-events-auto absolute left-3 right-5 -bottom-1.5 h-3 cursor-grab active:cursor-grabbing"
          />
        </>
      )}

      {/* Bottom-Right Resize Handle */}
      {canInteractWithFrame && !isCollapsed && (
        <button
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
            onSelect(frame.id);
            onStartResize(e, frame.id);
          }}
          title="Ubah Ukuran Frame"
          aria-label="Ubah Ukuran Frame"
          className="pointer-events-auto absolute -right-1.5 -bottom-1.5 w-6 h-6 rounded-md flex items-center justify-center cursor-nwse-resize text-slate-500 dark:text-slate-300 bg-white/90 dark:bg-slate-900/90 border border-slate-300 dark:border-slate-600 shadow-xs hover:scale-110 transition-transform"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            className="pointer-events-none"
          >
            <path
              d="M9 3L3 9M9 6.5L6.5 9"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
};
