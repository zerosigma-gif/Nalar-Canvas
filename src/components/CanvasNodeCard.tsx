import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  GitBranchPlus,
  ImageOff,
  Link2,
  Pencil,
  Check,
} from 'lucide-react';
import {
  CanvasNode,
  CollaboratorPresence,
  DynamicTableData,
  InteractionTool,
  NodeTextTarget,
} from '../types/canvas';
import { isDarkHexColor, resolveBodyStyle } from '../utils/templates';
import {
  ActiveTextSelection,
  InlineStyleAttr,
  clearFormatPropFromSpans,
  toggleFormatInRange,
} from '../utils/richText';
import { DynamicTableEditor } from './DynamicTableEditor';
import { RichTextEditable, RichTextRunsView } from './RichNodeText';

interface CanvasNodeCardProps {
  node: CanvasNode;
  isSelected: boolean;
  isConnectSource: boolean;
  isPresenting?: boolean;
  darkMode?: boolean;
  autoEdit?: boolean;
  outsideFrameWarning?: boolean;
  dragWarningLabel?: string | null;
  tool: InteractionTool;
  zoom: number;
  childCount: number;
  remoteSelectors: CollaboratorPresence[];
  onSelect: (nodeId: string, multi?: boolean) => void;
  onFocusTextTarget?: (nodeId: string, target: NodeTextTarget) => void;
  onTextSelectionChange?: (selection: ActiveTextSelection | null) => void;
  onAutoEditConsumed?: () => void;
  onStartDrag: (e: React.PointerEvent, nodeId: string) => void;
  onStartResizeWidth?: (e: React.PointerEvent, nodeId: string) => void;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>) => void;
  onSpawnChild: (parentId: string) => void;
  onConnectClick: (nodeId: string) => void;
  onOpenMediaModal: (nodeId: string) => void;
  onMeasureHeight?: (nodeId: string, height: number) => void;
}

function getSemanticTagClass(tag: string, isDarkCard: boolean): string {
  const lower = tag.toLowerCase();
  if (
    lower.includes('kontra') ||
    lower.includes('bertolak') ||
    lower.includes('risiko') ||
    lower.includes('konflik')
  ) {
    return isDarkCard ? 'text-rose-300' : 'text-rose-700';
  }
  if (
    lower.includes('pro') ||
    lower.includes('dukung') ||
    lower.includes('valid') ||
    lower.includes('komplementer')
  ) {
    return isDarkCard ? 'text-emerald-300' : 'text-emerald-700';
  }
  if (lower.includes('prioritas') || lower.includes('kritis')) {
    return isDarkCard ? 'text-amber-300' : 'text-amber-700';
  }
  return isDarkCard ? 'text-sky-300' : 'text-blue-700';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return `rgba(37, 99, 235, ${alpha})`;
  }
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const CanvasNodeCard: React.FC<CanvasNodeCardProps> = ({
  node,
  isSelected,
  isConnectSource,
  isPresenting = false,
  darkMode = false,
  autoEdit = false,
  outsideFrameWarning = false,
  dragWarningLabel = null,
  tool,
  childCount,
  remoteSelectors,
  onSelect,
  onFocusTextTarget,
  onTextSelectionChange,
  onAutoEditConsumed,
  onStartDrag,
  onStartResizeWidth,
  onUpdateNode,
  onSpawnChild,
  onConnectClick,
  onOpenMediaModal,
  onMeasureHeight,
}) => {
  const [editing, setEditing] = useState(false);
  const [editFocusTarget, setEditFocusTarget] = useState<NodeTextTarget>('title');
  const [imgFailed, setImgFailed] = useState(false);
  const [branchBtnHovered, setBranchBtnHovered] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const pendingEditTargetRef = useRef<NodeTextTarget>('title');

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !onMeasureHeight) return;
    const report = () => {
      const h = Math.round(el.offsetHeight);
      if (h > 0) onMeasureHeight(node.id, h);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [node.id, onMeasureHeight]);

  useEffect(() => {
    setImgFailed(false);
  }, [node.media?.url]);

  useEffect(() => {
    if (autoEdit && !isPresenting) {
      pendingEditTargetRef.current = 'title';
      setEditing(true);
      onAutoEditConsumed?.();
    }
  }, [autoEdit, isPresenting, onAutoEditConsumed]);

  useEffect(() => {
    if (!isSelected && editing) {
      setEditing(false);
      onTextSelectionChange?.(null);
    }
  }, [isSelected, editing, onTextSelectionChange]);

  useEffect(() => {
    if (!editing) {
      onTextSelectionChange?.(null);
    } else {
      setEditFocusTarget(pendingEditTargetRef.current);
    }
  }, [editing, onTextSelectionChange]);

  const isTextNode = node.kind === 'text';
  const isTransparentSurface =
    !node.surfaceColor || node.surfaceColor.toLowerCase() === 'transparent';
  const resolvedBg = isTextNode && isTransparentSurface ? 'transparent' : node.surfaceColor || '#FFFFFF';
  const isDarkCard = isTextNode && isTransparentSurface ? darkMode : isDarkHexColor(resolvedBg);
  const rawTextColor = node.style.color || '#0F172A';
  const resolvedTextColor =
    isTextNode && isTransparentSurface
      ? darkMode && rawTextColor.toUpperCase() === '#0F172A'
        ? '#F1F5F9'
        : !darkMode &&
          (rawTextColor.toUpperCase() === '#FFFFFF' ||
            rawTextColor.toUpperCase() === '#F8FAFC')
        ? '#0F172A'
        : rawTextColor
      : rawTextColor;
  const bodyStyle = resolveBodyStyle(node);
  const resolvedBodyColor = bodyStyle.color || '#475569';

  const handleToggleTargetInline = (
    target: NodeTextTarget,
    attr: InlineStyleAttr,
    start: number,
    end: number
  ) => {
    if (target === 'title') {
      const nextSpans = toggleFormatInRange(
        node.title,
        node.style,
        node.titleSpans,
        start,
        end,
        attr
      );
      onUpdateNode(node.id, { titleSpans: nextSpans });
    } else {
      const nextSpans = toggleFormatInRange(
        node.body,
        bodyStyle,
        node.bodySpans,
        start,
        end,
        attr
      );
      onUpdateNode(node.id, { bodySpans: nextSpans });
    }
  };

  const handleToggleTargetGlobal = (
    target: NodeTextTarget,
    attr: InlineStyleAttr
  ) => {
    if (target === 'title') {
      const nextVal = !node.style[attr];
      const nextStyle = { ...node.style, [attr]: nextVal };
      const nextSpans = clearFormatPropFromSpans(
        node.titleSpans,
        attr,
        node.title.length,
        nextStyle
      );
      const patch: Partial<CanvasNode> = {
        style: nextStyle,
        titleSpans: nextSpans,
      };
      if (!node.bodyStyle) patch.bodyStyle = bodyStyle;
      onUpdateNode(node.id, patch);
    } else {
      const nextVal = !bodyStyle[attr];
      const nextBodyStyle = { ...bodyStyle, [attr]: nextVal };
      const nextSpans = clearFormatPropFromSpans(
        node.bodySpans,
        attr,
        node.body.length,
        nextBodyStyle
      );
      onUpdateNode(node.id, {
        bodyStyle: nextBodyStyle,
        bodySpans: nextSpans,
      });
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (isPresenting) {
      e.stopPropagation();
      onSelect(node.id, false);
      return;
    }
    if (tool === 'pan') return;
    e.stopPropagation();
    if (tool === 'connect') {
      onConnectClick(node.id);
      return;
    }
    onSelect(node.id, e.shiftKey);
    if (!editing) {
      onStartDrag(e, node.id);
    }
  };

  const handleTableChange = (updated: DynamicTableData) => {
    onUpdateNode(node.id, { table: updated });
  };

  const peerBorderColor = remoteSelectors[0]?.color;
  const accentHex = node.accentColor || '#2563EB';
  const cardBorderColor = isConnectSource ? '#059669' : accentHex;
  const ringColor = isConnectSource
    ? '#059669'
    : !isSelected && peerBorderColor
    ? peerBorderColor
    : accentHex;
  const cardShadow = isPresenting
    ? isSelected
      ? `0 0 0 4px ${hexToRgba(accentHex, 0.42)}, 0 20px 25px -5px rgba(15, 23, 42, 0.2)`
      : undefined
    : isConnectSource
    ? `0 0 0 3px ${hexToRgba('#059669', 0.32)}, 0 4px 12px -2px rgba(15, 23, 42, 0.1)`
    : isSelected
    ? `0 0 0 3px ${hexToRgba(accentHex, 0.28)}, 0 6px 16px -4px rgba(15, 23, 42, 0.14)`
    : peerBorderColor
    ? `0 0 0 2px ${hexToRgba(ringColor, 0.35)}`
    : undefined;

  if (isTextNode) {
    const textZClass = isPresenting
      ? isSelected
        ? 'z-30 opacity-100'
        : 'z-10 opacity-65'
      : isSelected || editing
      ? 'z-20'
      : 'z-10';

    const hasContent = Boolean(node.title.trim()) || node.symbols.length > 0;

    const hasDragWarning = outsideFrameWarning || Boolean(dragWarningLabel);
    const activeWarningText = dragWarningLabel || 'Harus di dalam Frame';

    return (
      <div
        ref={cardRef}
        data-node-id={node.id}
        style={{
          transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
          width: `${node.width}px`,
          backgroundColor: resolvedBg,
          boxShadow: hasDragWarning
            ? `0 0 0 2px ${hexToRgba('#E11D48', 0.45)}`
            : isConnectSource
            ? `0 0 0 2px ${hexToRgba('#059669', 0.45)}`
            : peerBorderColor && !isSelected
            ? `0 0 0 2px ${hexToRgba(peerBorderColor, 0.4)}`
            : undefined,
        }}
        onPointerDown={handlePointerDown}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (!isPresenting) {
            pendingEditTargetRef.current = 'title';
            onSelect(node.id, false);
            setEditing(true);
          }
        }}
        className={`group absolute top-0 left-0 rounded-lg border-[1.5px] transition-[box-shadow,border-color,background-color,opacity] duration-150 select-none ${
          isPresenting
            ? 'cursor-pointer'
            : tool === 'connect'
            ? 'cursor-crosshair'
            : editing
            ? 'cursor-text'
            : hasDragWarning
            ? 'cursor-not-allowed'
            : 'cursor-grab active:cursor-grabbing'
        } ${
          hasDragWarning
            ? 'border-rose-500 border-dashed bg-rose-50/90 dark:bg-rose-950/75'
            : isConnectSource
            ? 'border-emerald-500 border-dashed'
            : isSelected || editing
            ? 'border-blue-500 border-dashed'
            : !hasContent
            ? 'border-slate-300/80 dark:border-slate-700/80 border-dashed'
            : 'border-transparent hover:border-slate-400/55 dark:hover:border-slate-500/55 hover:border-dashed'
        } ${textZClass}`}
      >
        {hasDragWarning && (
          <div className="absolute -top-6 left-0 px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-medium shadow-sm pointer-events-none whitespace-nowrap">
            {activeWarningText}
          </div>
        )}

        {remoteSelectors.length > 0 && (
          <div
            className="absolute -top-6 left-1 flex items-center gap-1.5 text-[11px] font-medium px-1.5 py-0.5 rounded text-white pointer-events-none whitespace-nowrap"
            style={{ backgroundColor: remoteSelectors[0].color }}
          >
            <span>{remoteSelectors.map((p) => p.name).join(', ')}</span>
          </div>
        )}

        <div className="px-2.5 py-2 flex items-start gap-1.5">
          <div className="flex-1 min-w-0">
            {node.symbols.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 mb-1 text-sm leading-none">
                {node.symbols.map((sym, idx) => (
                  <span
                    key={`${sym}-${idx}`}
                    className={`inline-flex items-center justify-center px-1 py-0.5 rounded ${
                      isDarkCard
                        ? 'bg-slate-800/80 text-slate-100'
                        : 'bg-slate-100/80 text-slate-800'
                    }`}
                  >
                    {sym}
                  </span>
                ))}
              </div>
            )}

            {editing ? (
              <RichTextEditable
                nodeId={node.id}
                target="title"
                value={node.title}
                spans={node.titleSpans}
                baseStyle={node.style}
                multiline
                placeholder="Ketik teks di sini..."
                autoFocus={editFocusTarget === 'title'}
                onFocusTarget={(nid, tgt) => onFocusTextTarget?.(nid, tgt)}
                onCommit={(nextTitle, nextSpans) =>
                  onUpdateNode(node.id, { title: nextTitle, titleSpans: nextSpans })
                }
                onToggleInlineStyle={(attr, s, e) =>
                  handleToggleTargetInline('title', attr, s, e)
                }
                onToggleGlobalStyle={(attr) => handleToggleTargetGlobal('title', attr)}
                onSelectionChange={onTextSelectionChange}
                onRequestFinish={() => setEditing(false)}
                style={{
                  fontFamily: `"${node.style.fontFamily}", sans-serif`,
                  fontSize: `${node.style.fontSize}px`,
                  color: resolvedTextColor,
                  textAlign: node.style.align || 'left',
                }}
                className="w-full leading-snug break-words min-h-[1.5em]"
              />
            ) : (
              <div
                style={{
                  fontFamily: `"${node.style.fontFamily}", sans-serif`,
                  fontSize: `${node.style.fontSize}px`,
                  color: resolvedTextColor,
                  textAlign: node.style.align || 'left',
                }}
                className="leading-snug break-words whitespace-pre-wrap"
              >
                {node.title ? (
                  <RichTextRunsView
                    text={node.title}
                    baseStyle={node.style}
                    spans={node.titleSpans}
                  />
                ) : (
                  <span className="italic opacity-45 text-xs">
                    Teks kosong (klik ganda untuk menulis)
                  </span>
                )}
              </div>
            )}
          </div>

          {!isPresenting && (isSelected || editing) && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (!editing) {
                  pendingEditTargetRef.current = 'title';
                  onSelect(node.id, false);
                }
                setEditing((v) => !v);
              }}
              className={`p-1 rounded-md text-slate-400 transition-opacity shrink-0 ${
                isDarkCard
                  ? 'hover:text-slate-200 hover:bg-slate-800/70'
                  : 'hover:text-slate-700 hover:bg-slate-100/80'
              }`}
              title={editing ? 'Selesai Edit (Esc)' : 'Edit Teks'}
              aria-label={editing ? 'Selesai Edit' : 'Edit Teks'}
            >
              {editing ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Pencil className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {/* Horizontal width resize handle on right border when selected */}
        {!isPresenting && (isSelected || editing) && onStartResizeWidth && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Ubah Lebar Kotak Teks"
            title="Seret untuk mengatur lebar teks"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect(node.id, false);
              onStartResizeWidth(e, node.id);
            }}
            className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-6 rounded-full bg-white dark:bg-slate-900 border border-blue-500 shadow-xs cursor-ew-resize flex items-center justify-center"
          >
            <span className="w-0.5 h-3 rounded-full bg-blue-500/80" />
          </div>
        )}

        {!isPresenting && tool === 'connect' && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onConnectClick(node.id);
            }}
            title="Hubungkan ke Node Lain"
            className={`absolute left-1/2 -bottom-3.5 -translate-x-1/2 w-7 h-7 rounded-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 shadow-sm flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-emerald-600 hover:text-white hover:border-emerald-600 transition-all ${
              isConnectSource
                ? 'opacity-100 bg-emerald-600 text-white border-emerald-600'
                : 'opacity-100'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  const hasDragWarning = outsideFrameWarning || Boolean(dragWarningLabel);
  const activeWarningText = dragWarningLabel || 'Tidak boleh tumpang tindih';

  return (
    <div
      ref={cardRef}
      data-node-id={node.id}
      style={{
        transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
        width: `${node.width}px`,
        backgroundColor: resolvedBg,
        borderColor: hasDragWarning ? '#E11D48' : cardBorderColor,
        boxShadow: hasDragWarning
          ? `0 0 0 2px ${hexToRgba('#E11D48', 0.45)}`
          : cardShadow,
      }}
      onPointerDown={handlePointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!isPresenting) {
          pendingEditTargetRef.current = 'title';
          onSelect(node.id, false);
          setEditing(true);
        }
      }}
      className={`group absolute top-0 left-0 rounded-xl border-2 transition-[box-shadow,border-color,background-color,opacity] duration-200 select-none ${
        hasDragWarning ? 'border-dashed' : ''
      } ${
        isPresenting
          ? 'cursor-pointer'
          : tool === 'connect'
          ? 'cursor-crosshair'
          : editing
          ? 'cursor-text'
          : hasDragWarning
          ? 'cursor-not-allowed'
          : 'cursor-grab active:cursor-grabbing'
      } ${
        isPresenting
          ? isSelected
            ? 'z-30 opacity-100'
            : 'shadow-sm z-10 opacity-50 hover:opacity-85'
          : isSelected
          ? 'z-20'
          : 'shadow-sm hover:shadow-md z-10'
      }`}
    >
      {hasDragWarning && (
        <div className="absolute -top-6 left-0 px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-medium shadow-sm pointer-events-none whitespace-nowrap z-30">
          {activeWarningText}
        </div>
      )}

      {/* Remote collaborator selection label */}
      {remoteSelectors.length > 0 && (
        <div
          className="absolute -top-6 left-2 flex items-center gap-1.5 text-[11px] font-medium px-1.5 py-0.5 rounded text-white pointer-events-none whitespace-nowrap"
          style={{ backgroundColor: remoteSelectors[0].color }}
        >
          <span>{remoteSelectors.map((p) => p.name).join(', ')}</span>
        </div>
      )}

      <div className="p-3.5">
        {/* Header row: Symbols + Title + Quick Edit */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            {node.symbols.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 mb-1 text-sm leading-none">
                {node.symbols.map((sym, idx) => (
                  <span
                    key={`${sym}-${idx}`}
                    className={`inline-flex items-center justify-center px-1 py-0.5 rounded ${
                      isDarkCard
                        ? 'bg-slate-800/80 text-slate-100'
                        : 'bg-slate-100/80 text-slate-800'
                    }`}
                  >
                    {sym}
                  </span>
                ))}
              </div>
            )}

            {editing ? (
              <RichTextEditable
                nodeId={node.id}
                target="title"
                value={node.title}
                spans={node.titleSpans}
                baseStyle={node.style}
                multiline={false}
                placeholder="Judul gagasan..."
                autoFocus={editFocusTarget === 'title'}
                onFocusTarget={(nid, tgt) => onFocusTextTarget?.(nid, tgt)}
                onCommit={(nextTitle, nextSpans) =>
                  onUpdateNode(node.id, { title: nextTitle, titleSpans: nextSpans })
                }
                onToggleInlineStyle={(attr, s, e) =>
                  handleToggleTargetInline('title', attr, s, e)
                }
                onToggleGlobalStyle={(attr) => handleToggleTargetGlobal('title', attr)}
                onSelectionChange={onTextSelectionChange}
                onRequestFinish={() => setEditing(false)}
                style={{
                  fontFamily: `"${node.style.fontFamily}", sans-serif`,
                  fontSize: `${node.style.fontSize}px`,
                  color: resolvedTextColor,
                  textAlign: node.style.align || 'left',
                }}
                className={`w-full leading-snug break-words border border-blue-400 rounded px-1.5 py-0.5 min-h-[1.5em] ${
                  isDarkCard ? 'bg-slate-950/60' : 'bg-white/85'
                }`}
              />
            ) : (
              <div
                style={{
                  fontFamily: `"${node.style.fontFamily}", sans-serif`,
                  fontSize: `${node.style.fontSize}px`,
                  color: resolvedTextColor,
                  textAlign: node.style.align || 'left',
                }}
                className="leading-snug break-words whitespace-pre-wrap"
              >
                {node.title ? (
                  <RichTextRunsView
                    text={node.title}
                    baseStyle={node.style}
                    spans={node.titleSpans}
                  />
                ) : (
                  <RichTextRunsView text="Tanpa Judul" baseStyle={node.style} />
                )}
              </div>
            )}
          </div>

          {!isPresenting && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (!editing) {
                  pendingEditTargetRef.current = 'title';
                  onSelect(node.id, false);
                }
                setEditing((v) => !v);
              }}
              className={`p-1 rounded-md text-slate-400 transition-opacity shrink-0 ${
                isDarkCard
                  ? 'hover:text-slate-200 hover:bg-slate-800'
                  : 'hover:text-slate-700 hover:bg-slate-100'
              } ${
                isSelected || editing
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
              }`}
              title={editing ? 'Selesai Edit' : 'Edit Teks'}
              aria-label={editing ? 'Selesai Edit' : 'Edit Teks'}
            >
              {editing ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Pencil className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>

        {/* Body text */}
        {editing ? (
          <RichTextEditable
            nodeId={node.id}
            target="body"
            value={node.body}
            spans={node.bodySpans}
            baseStyle={bodyStyle}
            multiline
            placeholder="Tambahkan catatan ide, deskripsi, atau detail..."
            autoFocus={editFocusTarget === 'body'}
            onFocusTarget={(nid, tgt) => onFocusTextTarget?.(nid, tgt)}
            onCommit={(nextBody, nextSpans) =>
              onUpdateNode(node.id, { body: nextBody, bodySpans: nextSpans })
            }
            onToggleInlineStyle={(attr, s, e) =>
              handleToggleTargetInline('body', attr, s, e)
            }
            onToggleGlobalStyle={(attr) => handleToggleTargetGlobal('body', attr)}
            onSelectionChange={onTextSelectionChange}
            onRequestFinish={() => setEditing(false)}
            style={{
              fontFamily: `"${bodyStyle.fontFamily}", sans-serif`,
              fontSize: `${bodyStyle.fontSize}px`,
              color: resolvedBodyColor,
              textAlign: bodyStyle.align || 'left',
            }}
            className={`mt-2 w-full border rounded-md px-2 py-1.5 min-h-[4.6em] focus:ring-1 focus:ring-blue-500 ${
              isDarkCard
                ? 'bg-slate-950/60 border-slate-700'
                : 'bg-white/85 border-slate-300'
            }`}
          />
        ) : (
          node.body && (
            <p
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!isPresenting) {
                  pendingEditTargetRef.current = 'body';
                  onFocusTextTarget?.(node.id, 'body');
                  setEditing(true);
                }
              }}
              style={{
                fontFamily: `"${bodyStyle.fontFamily}", sans-serif`,
                fontSize: `${bodyStyle.fontSize}px`,
                color: resolvedBodyColor,
                textAlign: bodyStyle.align || 'left',
              }}
              className="mt-1.5 leading-relaxed whitespace-pre-wrap break-words"
            >
              <RichTextRunsView
                text={node.body}
                baseStyle={bodyStyle}
                spans={node.bodySpans}
              />
            </p>
          )
        )}

        {/* Attached Visual Media */}
        {node.media?.url && (
          <div
            className={`mt-2.5 rounded-lg overflow-hidden border cursor-pointer ${
              isDarkCard ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-slate-100'
            }`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenMediaModal(node.id);
            }}
          >
            {imgFailed ? (
              <div className="h-28 flex flex-col items-center justify-center gap-1.5 text-slate-400 px-3 text-center">
                <ImageOff className="w-5 h-5" />
                <span className="text-[11px] font-medium truncate max-w-full">
                  {node.media.caption || 'Gambar tidak dapat dimuat'}
                </span>
              </div>
            ) : (
              <img
                src={node.media.url}
                alt={node.media.caption || node.title}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full max-h-44 object-cover"
              />
            )}
            {node.media.caption && (
              <div
                className={`px-2.5 py-1 text-[11px] border-t truncate ${
                  isDarkCard
                    ? 'text-slate-300 bg-slate-900/85 border-slate-800'
                    : 'text-slate-600 bg-white/85 border-slate-200'
                }`}
              >
                {node.media.caption}
              </div>
            )}
          </div>
        )}

        {/* Dynamic Table */}
        {node.table && (
          <DynamicTableEditor
            table={node.table}
            isDarkCard={isDarkCard}
            onChange={handleTableChange}
            onRemoveTable={() => onUpdateNode(node.id, { table: null })}
          />
        )}

        {/* Custom Tags / Labels (unboxed zero-pill metadata typography) */}
        {(node.tags?.length ?? 0) > 0 && (
          <div
            className={`mt-2.5 pt-2 border-t flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium leading-snug ${
              isDarkCard ? 'border-slate-700/70' : 'border-slate-200/80'
            }`}
          >
            {(node.tags ?? []).map((tag, idx) => (
              <span
                key={`${tag}-${idx}`}
                className={`inline-flex items-center gap-1.5 ${getSemanticTagClass(
                  tag,
                  isDarkCard
                )}`}
              >
                {idx > 0 && (
                  <span
                    aria-hidden="true"
                    className={isDarkCard ? 'text-slate-600' : 'text-slate-300'}
                  >
                    ·
                  </span>
                )}
                <span>#{tag}</span>
              </span>
            ))}
          </div>
        )}

        {/* Custom Key-Value Attributes (hairline-divided metadata list) */}
        {(node.customAttributes?.length ?? 0) > 0 && (
          <div
            className={`${
              (node.tags?.length ?? 0) > 0 ? 'mt-2' : 'mt-2.5'
            } pt-2 border-t space-y-1 text-[11px] leading-snug ${
              isDarkCard ? 'border-slate-700/70' : 'border-slate-200/80'
            }`}
          >
            {(node.customAttributes ?? []).map((attr) => (
              <div
                key={attr.id}
                className="flex items-baseline justify-between gap-2"
              >
                <span
                  className={`truncate shrink-0 max-w-[46%] ${
                    isDarkCard ? 'text-slate-400' : 'text-slate-500'
                  }`}
                >
                  {attr.key}
                </span>
                <span
                  className={`font-medium text-right break-words tabular-nums ${
                    isDarkCard ? 'text-slate-100' : 'text-slate-800'
                  }`}
                >
                  {attr.value || '—'}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Footer metadata: Timestamp stamp + child collapse */}
        {(node.timestampStamp || childCount > 0) && (
          <div
            className={`mt-2.5 pt-2 border-t flex items-center justify-between gap-2 text-[11px] ${
              isDarkCard ? 'border-slate-700/80 text-slate-300' : 'border-slate-200/80 text-slate-500'
            }`}
          >
            <span className="font-mono tabular-nums truncate">
              {node.timestampStamp ? `◷ ${node.timestampStamp}` : ''}
            </span>

            {childCount > 0 && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateNode(node.id, { collapsed: !node.collapsed });
                }}
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-medium tabular-nums shrink-0 ${
                  isDarkCard ? 'hover:bg-slate-700/60' : 'hover:bg-slate-200/60'
                }`}
                title={node.collapsed ? 'Bentangkan Cabang' : 'Lipat Cabang'}
              >
                {node.collapsed ? (
                  <>
                    <ChevronRight className="w-3 h-3" />
                    <span>+{childCount}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3 h-3" />
                    <span>{childCount}</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Floating Quick-Branch & Connect Handles on Hover/Selection */}
      {!isPresenting && (
        <>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={() => setBranchBtnHovered(true)}
            onMouseLeave={() => setBranchBtnHovered(false)}
            onClick={(e) => {
              e.stopPropagation();
              onSpawnChild(node.id);
            }}
            title="Tambah Cabang Ide Anak"
            style={{
              backgroundColor: branchBtnHovered ? accentHex : undefined,
              borderColor: branchBtnHovered ? accentHex : hexToRgba(accentHex, 0.55),
              color: branchBtnHovered ? '#FFFFFF' : accentHex,
            }}
            className={`absolute -right-3.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white dark:bg-slate-800 border shadow-sm flex items-center justify-center transition-all ${
              isSelected ? 'opacity-100 scale-100' : 'opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100'
            }`}
          >
            <GitBranchPlus className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onConnectClick(node.id);
            }}
            title="Hubungkan ke Node Lain"
            className={`absolute left-1/2 -bottom-3.5 -translate-x-1/2 w-7 h-7 rounded-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 shadow-sm flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-emerald-600 hover:text-white hover:border-emerald-600 transition-all ${
              isConnectSource
                ? 'opacity-100 bg-emerald-600 text-white border-emerald-600'
                : isSelected || tool === 'connect'
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
        </>
      )}
    </div>
  );
};
