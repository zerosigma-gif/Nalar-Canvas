import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { InlineTextSpan, NodeTextStyle, NodeTextTarget } from '../types/canvas';
import {
  ActiveTextSelection,
  InlineStyleAttr,
  applyTextEditToSpans,
  buildInlineTextRuns,
  extractRichTextFromElement,
  getElementSelectionOffsets,
  normalizeInlineSpans,
  renderRichRunsToElement,
  setElementSelectionOffsets,
} from '../utils/richText';

interface RichTextDisplayProps {
  text: string;
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>;
  spans?: readonly InlineTextSpan[] | null;
}

export const RichTextRunsView: React.FC<RichTextDisplayProps> = ({
  text,
  baseStyle,
  spans,
}) => {
  const runs = buildInlineTextRuns(text, baseStyle, spans);
  if (runs.length === 0) return null;

  return (
    <>
      {runs.map((run, idx) => (
        <span
          key={`${run.start}-${run.end}-${idx}`}
          style={{
            fontWeight: run.bold ? 700 : 400,
            fontStyle: run.italic ? 'italic' : 'normal',
            textDecoration: run.underline ? 'underline' : 'none',
          }}
        >
          {run.text}
        </span>
      ))}
    </>
  );
};

interface RichTextEditableProps {
  nodeId: string;
  target: NodeTextTarget;
  value: string;
  spans?: readonly InlineTextSpan[] | null;
  baseStyle: NodeTextStyle;
  multiline?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  style?: React.CSSProperties;
  className?: string;
  onFocusTarget: (nodeId: string, target: NodeTextTarget) => void;
  onCommit: (text: string, spans: InlineTextSpan[]) => void;
  onToggleInlineStyle: (
    attr: InlineStyleAttr,
    start: number,
    end: number
  ) => void;
  onToggleGlobalStyle: (attr: InlineStyleAttr) => void;
  onSelectionChange?: (selection: ActiveTextSelection | null) => void;
  onRequestFinish?: () => void;
}

export const RichTextEditable: React.FC<RichTextEditableProps> = ({
  nodeId,
  target,
  value,
  spans,
  baseStyle,
  multiline = false,
  placeholder,
  autoFocus = false,
  style,
  className = '',
  onFocusTarget,
  onCommit,
  onToggleInlineStyle,
  onToggleGlobalStyle,
  onSelectionChange,
  onRequestFinish,
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const lastSyncedSigRef = useRef<string>('');
  const pendingCaretRef = useRef<{ start: number; end: number } | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const spansRef = useRef(spans);
  spansRef.current = spans;

  const makeSig = (
    txt: string,
    sp: readonly InlineTextSpan[] | undefined | null
  ) =>
    JSON.stringify({
      txt,
      sp: sp ?? [],
      b: baseStyle.bold,
      i: baseStyle.italic,
      u: baseStyle.underline,
    });

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const normalized = normalizeInlineSpans(spans, value.length, baseStyle);
    const sig = makeSig(value, normalized);
    if (sig === lastSyncedSigRef.current) return;

    const isFocused = document.activeElement === el;
    const prevSel = isFocused ? getElementSelectionOffsets(el) : null;

    renderRichRunsToElement(el, value, baseStyle, normalized);
    lastSyncedSigRef.current = sig;

    if (isFocused) {
      const targetRange = pendingCaretRef.current ?? prevSel;
      if (targetRange) {
        setElementSelectionOffsets(el, targetRange.start, targetRange.end);
      }
      pendingCaretRef.current = null;
    }
  });

  useEffect(() => {
    if (!autoFocus || !editorRef.current) return;
    const el = editorRef.current;
    el.focus();
    const len = valueRef.current.length;
    setElementSelectionOffsets(el, len, len);
    onSelectionChange?.({ nodeId, target, start: len, end: len });
    // Only focus on initial mount when editing turns active
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus]);

  const reportSelection = () => {
    const el = editorRef.current;
    if (!el || document.activeElement !== el) return;
    const offsets = getElementSelectionOffsets(el);
    if (offsets) {
      onSelectionChange?.({
        nodeId,
        target,
        start: offsets.start,
        end: offsets.end,
      });
    }
  };

  useEffect(() => {
    const onDocSelectionChange = () => {
      const el = editorRef.current;
      if (!el || document.activeElement !== el) return;
      const offsets = getElementSelectionOffsets(el);
      if (offsets) {
        onSelectionChange?.({
          nodeId,
          target,
          start: offsets.start,
          end: offsets.end,
        });
      }
    };
    document.addEventListener('selectionchange', onDocSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onDocSelectionChange);
    };
  }, [nodeId, onSelectionChange, target]);

  const handleInput = () => {
    const el = editorRef.current;
    if (!el) return;
    const { text, spans: extractedSpans } = extractRichTextFromElement(
      el,
      baseStyle
    );
    lastSyncedSigRef.current = makeSig(text, extractedSpans);
    onCommit(text, extractedSpans);
    const offsets = getElementSelectionOffsets(el);
    if (offsets) {
      onSelectionChange?.({
        nodeId,
        target,
        start: offsets.start,
        end: offsets.end,
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = editorRef.current;
    if (!el) return;

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const lower = e.key.toLowerCase();
      if (lower === 'b' || lower === 'i' || lower === 'u') {
        e.preventDefault();
        e.stopPropagation();
        const attr: InlineStyleAttr =
          lower === 'b' ? 'bold' : lower === 'i' ? 'italic' : 'underline';
        const offsets = getElementSelectionOffsets(el);
        if (offsets && offsets.start < offsets.end) {
          pendingCaretRef.current = offsets;
          onToggleInlineStyle(attr, offsets.start, offsets.end);
          onSelectionChange?.({
            nodeId,
            target,
            start: offsets.start,
            end: offsets.end,
          });
        } else {
          if (offsets) pendingCaretRef.current = offsets;
          onToggleGlobalStyle(attr);
        }
        return;
      }
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onRequestFinish?.();
      return;
    }

    if (e.key === 'Enter') {
      if (!multiline && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        onRequestFinish?.();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const offsets = getElementSelectionOffsets(el) ?? {
        start: valueRef.current.length,
        end: valueRef.current.length,
      };
      const cur = valueRef.current;
      const nextText =
        cur.slice(0, offsets.start) + '\n' + cur.slice(offsets.end);
      const nextSpans = applyTextEditToSpans(
        cur.length,
        spansRef.current,
        offsets.start,
        offsets.end,
        '\n',
        baseStyle
      );
      const caret = offsets.start + 1;
      pendingCaretRef.current = { start: caret, end: caret };
      onCommit(nextText, nextSpans);
      onSelectionChange?.({
        nodeId,
        target,
        start: caret,
        end: caret,
      });
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = editorRef.current;
    if (!el) return;
    const raw = (e.clipboardData?.getData('text/plain') ?? '').replace(
      /\r\n?/g,
      '\n'
    );
    const pasted = multiline ? raw : raw.replace(/\n+/g, ' ');
    const offsets = getElementSelectionOffsets(el) ?? {
      start: valueRef.current.length,
      end: valueRef.current.length,
    };
    const cur = valueRef.current;
    const nextText =
      cur.slice(0, offsets.start) + pasted + cur.slice(offsets.end);
    const nextSpans = applyTextEditToSpans(
      cur.length,
      spansRef.current,
      offsets.start,
      offsets.end,
      pasted,
      baseStyle
    );
    const caret = offsets.start + pasted.length;
    pendingCaretRef.current = { start: caret, end: caret };
    onCommit(nextText, nextSpans);
    onSelectionChange?.({
      nodeId,
      target,
      start: caret,
      end: caret,
    });
  };

  return (
    <div
      ref={editorRef}
      role="textbox"
      aria-multiline={multiline}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      data-text-target={target}
      data-placeholder={placeholder}
      onFocus={() => {
        onFocusTarget(nodeId, target);
        reportSelection();
      }}
      onInput={handleInput}
      onKeyDown={handleKeyDown}
      onKeyUp={reportSelection}
      onMouseUp={reportSelection}
      onPaste={handlePaste}
      onPointerDown={(e) => {
        e.stopPropagation();
        onFocusTarget(nodeId, target);
      }}
      style={{
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        ...style,
      }}
      className={`outline-none cursor-text empty:before:content-[attr(data-placeholder)] empty:before:opacity-50 empty:before:pointer-events-none ${className}`}
    />
  );
};
