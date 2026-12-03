import type { InlineTextSpan, NodeTextStyle, NodeTextTarget } from '../types/canvas';

export type InlineStyleAttr = 'bold' | 'italic' | 'underline';

export interface InlineTextRun {
  text: string;
  start: number;
  end: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface ActiveTextSelection {
  nodeId: string;
  target: NodeTextTarget;
  start: number;
  end: number;
}

type ResolvedFlags = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
};

type PartialFlags = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
};

function clampOffset(val: number, max: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(max, Math.round(val)));
}

function samePartialFlags(a: PartialFlags, b: PartialFlags): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.underline === b.underline;
}

function hasAnyFlag(f: PartialFlags): boolean {
  return f.bold !== undefined || f.italic !== undefined || f.underline !== undefined;
}

/**
 * Normalizes overlapping/adjacent inline spans into non-overlapping sorted spans,
 * removing redundant overrides that already match `baseStyle` when provided.
 */
export function normalizeInlineSpans(
  spans: readonly InlineTextSpan[] | undefined | null,
  textLength: number,
  baseStyle?: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>
): InlineTextSpan[] {
  if (!spans || spans.length === 0 || textLength <= 0) return [];

  const cleaned: InlineTextSpan[] = [];
  for (const s of spans) {
    const start = clampOffset(s.start, textLength);
    const end = clampOffset(s.end, textLength);
    if (start >= end) continue;
    const item: InlineTextSpan = { start, end };
    if (typeof s.bold === 'boolean') item.bold = s.bold;
    if (typeof s.italic === 'boolean') item.italic = s.italic;
    if (typeof s.underline === 'boolean') item.underline = s.underline;
    if (hasAnyFlag(item)) {
      cleaned.push(item);
    }
  }
  if (cleaned.length === 0) return [];

  const pointsSet = new Set<number>();
  for (const s of cleaned) {
    pointsSet.add(s.start);
    pointsSet.add(s.end);
  }
  const points = Array.from(pointsSet).sort((a, b) => a - b);

  const normalized: InlineTextSpan[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const segStart = points[i];
    const segEnd = points[i + 1];
    if (segStart >= segEnd) continue;

    const flags: PartialFlags = {};
    for (const s of cleaned) {
      if (s.start <= segStart && s.end >= segEnd) {
        if (s.bold !== undefined) flags.bold = s.bold;
        if (s.italic !== undefined) flags.italic = s.italic;
        if (s.underline !== undefined) flags.underline = s.underline;
      }
    }

    if (baseStyle) {
      if (flags.bold === baseStyle.bold) delete flags.bold;
      if (flags.italic === baseStyle.italic) delete flags.italic;
      if (flags.underline === baseStyle.underline) delete flags.underline;
    }

    if (!hasAnyFlag(flags)) continue;

    const prev = normalized[normalized.length - 1];
    if (prev && prev.end === segStart && samePartialFlags(prev, flags)) {
      prev.end = segEnd;
    } else {
      normalized.push({ start: segStart, end: segEnd, ...flags });
    }
  }

  return normalized;
}

/**
 * Resolves `text` + optional `spans` + `baseStyle` into contiguous styled runs.
 */
export function buildInlineTextRuns(
  text: string,
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>,
  spans?: readonly InlineTextSpan[] | null
): InlineTextRun[] {
  if (!text) return [];
  const norm = normalizeInlineSpans(spans, text.length);
  if (norm.length === 0) {
    return [
      {
        text,
        start: 0,
        end: text.length,
        bold: Boolean(baseStyle.bold),
        italic: Boolean(baseStyle.italic),
        underline: Boolean(baseStyle.underline),
      },
    ];
  }

  const boundaries = new Set<number>([0, text.length]);
  for (const s of norm) {
    boundaries.add(s.start);
    boundaries.add(s.end);
  }
  const sorted = Array.from(boundaries).sort((a, b) => a - b);

  const runs: InlineTextRun[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (start >= end) continue;
    let resolved: ResolvedFlags = {
      bold: Boolean(baseStyle.bold),
      italic: Boolean(baseStyle.italic),
      underline: Boolean(baseStyle.underline),
    };
    for (const s of norm) {
      if (s.start <= start && s.end >= end) {
        if (s.bold !== undefined) resolved.bold = s.bold;
        if (s.italic !== undefined) resolved.italic = s.italic;
        if (s.underline !== undefined) resolved.underline = s.underline;
      }
    }
    const piece = text.slice(start, end);
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.bold === resolved.bold &&
      prev.italic === resolved.italic &&
      prev.underline === resolved.underline
    ) {
      prev.text += piece;
      prev.end = end;
    } else {
      runs.push({
        text: piece,
        start,
        end,
        ...resolved,
      });
    }
  }

  return runs;
}

/**
 * Checks whether all characters inside `[start, end)` currently have `attr === true`.
 */
export function isFormatActiveInRange(
  text: string,
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>,
  spans: readonly InlineTextSpan[] | undefined | null,
  start: number,
  end: number,
  attr: InlineStyleAttr
): boolean {
  const s = clampOffset(Math.min(start, end), text.length);
  const e = clampOffset(Math.max(start, end), text.length);
  if (s >= e) {
    return Boolean(baseStyle[attr]);
  }
  const runs = buildInlineTextRuns(text, baseStyle, spans);
  let covered = false;
  for (const run of runs) {
    if (run.end <= s || run.start >= e) continue;
    covered = true;
    if (!run[attr]) return false;
  }
  return covered;
}

/**
 * Toggles `attr` ONLY across `[start, end)` while keeping all other text and styles intact.
 */
export function toggleFormatInRange(
  text: string,
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>,
  spans: readonly InlineTextSpan[] | undefined | null,
  start: number,
  end: number,
  attr: InlineStyleAttr
): InlineTextSpan[] {
  const s = clampOffset(Math.min(start, end), text.length);
  const e = clampOffset(Math.max(start, end), text.length);
  if (s >= e) {
    return normalizeInlineSpans(spans, text.length, baseStyle);
  }

  const currentlyActive = isFormatActiveInRange(text, baseStyle, spans, s, e, attr);
  const targetVal = !currentlyActive;
  const existing = normalizeInlineSpans(spans, text.length, baseStyle);

  return normalizeInlineSpans(
    [
      ...existing,
      {
        start: s,
        end: e,
        [attr]: targetVal,
      },
    ],
    text.length,
    baseStyle
  );
}

/**
 * Strips one inline override key across all spans (used when toggling the whole field globally).
 */
export function clearFormatPropFromSpans(
  spans: readonly InlineTextSpan[] | undefined | null,
  attr: InlineStyleAttr,
  textLength: number,
  baseStyle?: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>
): InlineTextSpan[] {
  if (!spans || spans.length === 0) return [];
  const next = spans.map((span) => {
    const copy: InlineTextSpan = { ...span };
    delete copy[attr];
    return copy;
  });
  return normalizeInlineSpans(next, textLength, baseStyle);
}

/**
 * Adjusts span offsets when replacing `[replaceStart, replaceEnd)` with `insertedText`.
 */
export function applyTextEditToSpans(
  prevTextLength: number,
  prevSpans: readonly InlineTextSpan[] | undefined | null,
  replaceStart: number,
  replaceEnd: number,
  insertedText: string,
  baseStyle?: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>
): InlineTextSpan[] {
  const s = clampOffset(Math.min(replaceStart, replaceEnd), prevTextLength);
  const e = clampOffset(Math.max(replaceStart, replaceEnd), prevTextLength);
  const insertedLen = insertedText.length;
  const delta = insertedLen - (e - s);
  const nextLength = Math.max(0, prevTextLength + delta);

  if (!prevSpans || prevSpans.length === 0 || nextLength === 0) return [];

  const shifted: InlineTextSpan[] = [];
  for (const span of prevSpans) {
    let ns = span.start;
    let ne = span.end;

    if (ne <= s) {
      // Completely before edited range
    } else if (ns >= e) {
      // Completely after edited range
      ns += delta;
      ne += delta;
    } else {
      // Overlaps edited range
      if (ns >= s && ne <= e) {
        // Entirely replaced
        continue;
      }
      if (ns < s && ne > e) {
        // Spans across edited range: expand/contract with insertion
        ne += delta;
      } else if (ns < s) {
        // Ends inside replaced range
        ne = s + (e === s ? insertedLen : 0);
      } else {
        // Starts inside replaced range
        ns = s + insertedLen;
        ne += delta;
      }
    }

    if (ns < ne) {
      shifted.push({ ...span, start: ns, end: ne });
    }
  }

  return normalizeInlineSpans(shifted, nextLength, baseStyle);
}

// ---------------------------------------------------------------------------
// ContentEditable DOM <-> InlineTextSpan[] helpers (no innerHTML / zero XSS)
// ---------------------------------------------------------------------------

function readElementFlags(
  el: HTMLElement,
  inherited: PartialFlags
): PartialFlags {
  const next: PartialFlags = { ...inherited };
  const tag = el.tagName;
  if (tag === 'B' || tag === 'STRONG') next.bold = true;
  if (tag === 'I' || tag === 'EM') next.italic = true;
  if (tag === 'U') next.underline = true;

  if (el.dataset.b === '1') next.bold = true;
  else if (el.dataset.b === '0') next.bold = false;

  if (el.dataset.i === '1') next.italic = true;
  else if (el.dataset.i === '0') next.italic = false;

  if (el.dataset.u === '1') next.underline = true;
  else if (el.dataset.u === '0') next.underline = false;

  const styleWeight = el.style.fontWeight;
  if (styleWeight === 'bold' || styleWeight === '700') next.bold = true;
  else if (styleWeight === 'normal' || styleWeight === '400') next.bold = false;

  const styleItalic = el.style.fontStyle;
  if (styleItalic === 'italic') next.italic = true;
  else if (styleItalic === 'normal') next.italic = false;

  const styleDeco = el.style.textDecoration || el.style.textDecorationLine;
  if (styleDeco?.includes('underline')) next.underline = true;
  else if (styleDeco === 'none') next.underline = false;

  return next;
}

export function renderRichRunsToElement(
  container: HTMLElement,
  text: string,
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>,
  spans?: readonly InlineTextSpan[] | null
): void {
  if (!text) {
    container.replaceChildren();
    return;
  }

  const runs = buildInlineTextRuns(text, baseStyle, spans);
  const frag = document.createDocumentFragment();
  for (const run of runs) {
    const span = document.createElement('span');
    span.dataset.run = '1';
    span.dataset.b = run.bold ? '1' : '0';
    span.dataset.i = run.italic ? '1' : '0';
    span.dataset.u = run.underline ? '1' : '0';
    span.style.fontWeight = run.bold ? '700' : '400';
    span.style.fontStyle = run.italic ? 'italic' : 'normal';
    span.style.textDecoration = run.underline ? 'underline' : 'none';
    span.textContent = run.text;
    frag.appendChild(span);
  }

  // Trailing newline requires a sentinel <br> so the browser renders the final empty line
  if (text.endsWith('\n')) {
    const br = document.createElement('br');
    br.dataset.trailingBr = '1';
    frag.appendChild(br);
  }

  container.replaceChildren(frag);
}

export function extractRichTextFromElement(
  container: HTMLElement,
  baseStyle: Pick<NodeTextStyle, 'bold' | 'italic' | 'underline'>
): { text: string; spans: InlineTextSpan[] } {
  let text = '';
  const rawSpans: InlineTextSpan[] = [];

  const walk = (node: Node, flags: PartialFlags) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = (node.nodeValue ?? '').replace(/\r\n?/g, '\n');
      if (val.length > 0) {
        const start = text.length;
        text += val;
        const end = text.length;
        rawSpans.push({ start, end, ...flags });
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;

    if (el.tagName === 'BR') {
      if (el.dataset.trailingBr === '1') return;
      const start = text.length;
      text += '\n';
      rawSpans.push({ start, end: text.length, ...flags });
      return;
    }

    const nextFlags = readElementFlags(el, flags);
    const isBlock = el !== container && (el.tagName === 'DIV' || el.tagName === 'P');
    if (isBlock && text.length > 0 && !text.endsWith('\n')) {
      const start = text.length;
      text += '\n';
      rawSpans.push({ start, end: text.length, ...nextFlags });
    }

    const kids = el.childNodes;
    // Empty block containing only a single <br> represents one blank line
    if (
      isBlock &&
      kids.length === 1 &&
      kids[0].nodeType === Node.ELEMENT_NODE &&
      (kids[0] as HTMLElement).tagName === 'BR'
    ) {
      return;
    }

    for (let i = 0; i < kids.length; i++) {
      walk(kids[i], nextFlags);
    }
  };

  for (let i = 0; i < container.childNodes.length; i++) {
    walk(container.childNodes[i], {});
  }

  return {
    text,
    spans: normalizeInlineSpans(rawSpans, text.length, baseStyle),
  };
}

interface TextSegmentPos {
  node: Text;
  start: number;
  end: number;
}

function collectTextSegments(container: HTMLElement): {
  segments: TextSegmentPos[];
  totalLength: number;
} {
  const segments: TextSegmentPos[] = [];
  let offset = 0;

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.nodeValue ?? '').length;
      segments.push({ node: node as Text, start: offset, end: offset + len });
      offset += len;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === 'BR') {
      if (el.dataset.trailingBr !== '1') {
        offset += 1;
      }
      return;
    }
    const isBlock = el !== container && (el.tagName === 'DIV' || el.tagName === 'P');
    if (isBlock && offset > 0) {
      offset += 1;
    }
    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]);
    }
  };

  for (let i = 0; i < container.childNodes.length; i++) {
    walk(container.childNodes[i]);
  }
  return { segments, totalLength: offset };
}

function resolveDomPointToOffset(
  container: HTMLElement,
  targetNode: Node,
  targetOffset: number
): number {
  if (!container.contains(targetNode)) return 0;
  try {
    const range = document.createRange();
    range.setStart(container, 0);
    range.setEnd(targetNode, targetOffset);
    const fragment = range.cloneContents();
    const wrapper = document.createElement('div');
    wrapper.appendChild(fragment);
    // Use extractRichTextFromElement logic for exact parity
    return extractRichTextFromElement(wrapper, {
      bold: false,
      italic: false,
      underline: false,
    }).text.length;
  } catch {
    return 0;
  }
}

export function getElementSelectionOffsets(
  container: HTMLElement
): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (
    !container.contains(range.startContainer) ||
    !container.contains(range.endContainer)
  ) {
    return null;
  }
  const a = resolveDomPointToOffset(container, range.startContainer, range.startOffset);
  const b = resolveDomPointToOffset(container, range.endContainer, range.endOffset);
  return {
    start: Math.min(a, b),
    end: Math.max(a, b),
  };
}

export function setElementSelectionOffsets(
  container: HTMLElement,
  start: number,
  end: number
): void {
  const sel = window.getSelection();
  if (!sel) return;
  const { segments, totalLength } = collectTextSegments(container);
  const clampedStart = clampOffset(Math.min(start, end), totalLength);
  const clampedEnd = clampOffset(Math.max(start, end), totalLength);

  const range = document.createRange();
  if (segments.length === 0) {
    range.selectNodeContents(container);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }

  const findPoint = (offset: number): { node: Node; innerOffset: number } => {
    for (const seg of segments) {
      if (offset <= seg.end) {
        return {
          node: seg.node,
          innerOffset: Math.max(0, Math.min(seg.node.length, offset - seg.start)),
        };
      }
    }
    const last = segments[segments.length - 1];
    return { node: last.node, innerOffset: last.node.length };
  };

  const p1 = findPoint(clampedStart);
  const p2 = findPoint(clampedEnd);
  range.setStart(p1.node, p1.innerOffset);
  range.setEnd(p2.node, p2.innerOffset);
  sel.removeAllRanges();
  sel.addRange(range);
}
