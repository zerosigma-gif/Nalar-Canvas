import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { jsPDF } from 'jspdf';
import PptxGenJS from 'pptxgenjs';
import { BoardDocument, CanvasEdge, CanvasNode } from '../types/canvas';
import { isValidMediaUrl } from './boardSanitize';
import {
  buildFrameProxyLinks,
  COLLAPSED_FRAME_HEIGHT,
  computeProxyConnectorGeometry,
  getEdgeCrossingFrames,
  getVisibleFrames,
  isNodeInsideFrame,
  pickEdgeActionAnchor,
} from './frameGrouping';
import { estimateNodeHeight } from './layout';
import { formatCellValue } from './tableFormat';
import { hexToRgba, isDarkHexColor, mixHexColor, resolveBodyStyle } from './templates';
import {
  computeTimeframeGrid,
  groupTimeframeNodesChronologically,
  TimeframeGrid,
} from './timeframe';
import { buildInlineTextRuns, InlineTextRun } from './richText';

function sanitizeFileName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9\s-_]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'nalarcanvas-board'
  );
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  if (!isValidMediaUrl(src)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function appendRoundedRectSubpath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  appendRoundedRectSubpath(ctx, x, y, w, h, r);
}

interface StyledCanvasSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  width: number;
}

type StyledCanvasLine = StyledCanvasSegment[];

function setCanvasRunFont(
  ctx: CanvasRenderingContext2D,
  bold: boolean,
  italic: boolean,
  fontSize: number,
  fontFamily: string
): void {
  ctx.font = `${italic ? 'italic ' : ''}${bold ? '700' : '400'} ${fontSize}px "${fontFamily}", sans-serif`;
}

function splitRunsIntoParagraphLines(
  runs: InlineTextRun[]
): InlineTextRun[][] {
  const paragraphs: InlineTextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        paragraphs.push([]);
      }
      if (parts[i].length > 0) {
        paragraphs[paragraphs.length - 1].push({
          ...run,
          text: parts[i],
        });
      }
    }
  }
  return paragraphs;
}

function wrapStyledCanvasLines(
  ctx: CanvasRenderingContext2D,
  runs: InlineTextRun[],
  maxWidth: number,
  fontSize: number,
  fontFamily: string
): StyledCanvasLine[] {
  if (runs.length === 0) return [];
  const paragraphs = splitRunsIntoParagraphLines(runs);
  const lines: StyledCanvasLine[] = [];

  const pushSegmentToLine = (
    line: StyledCanvasLine,
    seg: StyledCanvasSegment
  ) => {
    const prev = line[line.length - 1];
    if (
      prev &&
      prev.bold === seg.bold &&
      prev.italic === seg.italic &&
      prev.underline === seg.underline
    ) {
      prev.text += seg.text;
      prev.width += seg.width;
    } else {
      line.push({ ...seg });
    }
  };

  for (const paraRuns of paragraphs) {
    if (paraRuns.length === 0) {
      lines.push([]);
      continue;
    }

    // Tokenize into whitespace and non-whitespace tokens preserving styling
    const tokens: Array<{
      text: string;
      isSpace: boolean;
      bold: boolean;
      italic: boolean;
      underline: boolean;
      width: number;
    }> = [];

    for (const run of paraRuns) {
      setCanvasRunFont(ctx, run.bold, run.italic, fontSize, fontFamily);
      const rawTokens = run.text.match(/\S+|\s+/g) ?? [];
      for (const tok of rawTokens) {
        tokens.push({
          text: tok,
          isSpace: /^\s+$/.test(tok),
          bold: run.bold,
          italic: run.italic,
          underline: run.underline,
          width: ctx.measureText(tok).width,
        });
      }
    }

    let currentLine: StyledCanvasLine = [];
    let currentWidth = 0;

    for (const tok of tokens) {
      if (tok.isSpace) {
        if (currentLine.length === 0) continue;
        if (currentWidth + tok.width <= maxWidth) {
          pushSegmentToLine(currentLine, tok);
          currentWidth += tok.width;
        }
        continue;
      }

      if (currentWidth + tok.width <= maxWidth || currentLine.length === 0) {
        pushSegmentToLine(currentLine, tok);
        currentWidth += tok.width;
      } else {
        // Trim trailing whitespace segment before breaking
        while (
          currentLine.length > 0 &&
          /^\s+$/.test(currentLine[currentLine.length - 1].text)
        ) {
          currentLine.pop();
        }
        lines.push(currentLine);
        currentLine = [
          {
            text: tok.text,
            bold: tok.bold,
            italic: tok.italic,
            underline: tok.underline,
            width: tok.width,
          },
        ];
        currentWidth = tok.width;
      }
    }

    while (
      currentLine.length > 0 &&
      /^\s+$/.test(currentLine[currentLine.length - 1].text)
    ) {
      currentLine.pop();
    }
    if (currentLine.length > 0 || lines.length === 0) {
      lines.push(currentLine);
    }
  }

  return lines;
}

function buildPrefixedTitleRuns(
  prefix: string,
  node: CanvasNode
): InlineTextRun[] {
  const titleRuns = buildInlineTextRuns(
    node.title,
    node.style,
    node.titleSpans
  );
  if (!prefix) return titleRuns;
  return [
    {
      text: prefix,
      start: 0,
      end: 0,
      bold: Boolean(node.style.bold),
      italic: Boolean(node.style.italic),
      underline: Boolean(node.style.underline),
    },
    ...titleRuns,
  ];
}

interface NodeLayoutBox {
  node: CanvasNode;
  w: number;
  h: number;
  titleLines: StyledCanvasLine[];
  bodyLines: StyledCanvasLine[];
  tagLines: string[];
  imgEl: HTMLImageElement | null;
}

export async function renderBoardToCanvas(
  doc: BoardDocument,
  darkMode: boolean
): Promise<HTMLCanvasElement> {
  // Preload any attached media images
  const imageMap = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    doc.nodes.map(async (node) => {
      if (node.media?.url) {
        const loaded = await loadImageElement(node.media.url);
        imageMap.set(node.id, loaded);
      }
    })
  );

  // Measure each node box accurately
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;

  const collapsedExportFrames = (doc.frames ?? []).filter((f) => f.collapsed);
  const exportNodes =
    collapsedExportFrames.length > 0
      ? doc.nodes.filter(
          (node) => !collapsedExportFrames.some((f) => isNodeInsideFrame(node, f))
        )
      : doc.nodes;

  const boxes = new Map<string, NodeLayoutBox>();
  for (const node of exportNodes) {
    const isTextNode = node.kind === 'text';
    const w = node.width || (isTextNode ? 260 : 248);
    const padX = isTextNode ? 10 : 16;
    const innerW = Math.max(40, w - padX * 2);
    const fontFamily = node.style.fontFamily || 'Plus Jakarta Sans';
    const titleSize = Math.max(10, node.style.fontSize || 15);
    const bStyle = resolveBodyStyle(node);
    const bodyFontFamily = bStyle.fontFamily || 'Plus Jakarta Sans';
    const bodySize = Math.max(10, bStyle.fontSize || 13);

    const prefix = node.symbols.length > 0 ? `${node.symbols.join(' ')} ` : '';
    const titleRuns = buildPrefixedTitleRuns(prefix, node);
    const titleLines = wrapStyledCanvasLines(
      mctx,
      titleRuns,
      innerW,
      titleSize,
      fontFamily
    );

    const bodyRuns =
      !isTextNode && node.body
        ? buildInlineTextRuns(node.body, bStyle, node.bodySpans)
        : [];
    const bodyLines =
      bodyRuns.length > 0
        ? wrapStyledCanvasLines(mctx, bodyRuns, innerW, bodySize, bodyFontFamily)
        : [];

    mctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
    const tagSummary =
      !isTextNode && node.tags && node.tags.length > 0
        ? node.tags.map((t) => `#${t}`).join(' · ')
        : '';
    const tagLines = tagSummary ? wrapTextLines(mctx, tagSummary, innerW) : [];
    const attrs = isTextNode ? [] : node.customAttributes ?? [];

    let h = isTextNode ? 8 : 16; // top padding
    h += Math.max(1, titleLines.length) * (titleSize * 1.35);
    if (bodyLines.length > 0) {
      h += 6 + bodyLines.length * (bodySize * 1.45);
    }
    const imgEl = imageMap.get(node.id) ?? null;
    if (!isTextNode && node.media?.url) {
      h += 10 + 116; // media preview box
    }
    if (!isTextNode && node.table && node.table.columns.length > 0) {
      h += 12 + 28 + node.table.rows.length * 26;
    }
    if (tagLines.length > 0) {
      h += 14 + tagLines.length * 15;
    }
    if (attrs.length > 0) {
      h += 14 + attrs.length * 17;
    }
    if (!isTextNode && node.timestampStamp) {
      h += 10 + 16;
    }
    h += isTextNode ? 8 : 14; // bottom padding

    boxes.set(node.id, { node, w, h, titleLines, bodyLines, tagLines, imgEl });
  }

  // Compute bounding box
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const box of boxes.values()) {
    minX = Math.min(minX, box.node.x);
    minY = Math.min(minY, box.node.y);
    maxX = Math.max(maxX, box.node.x + box.w);
    maxY = Math.max(maxY, box.node.y + box.h);
  }

  const visibleExportFrames = getVisibleFrames(doc.frames ?? []);

  for (const frame of visibleExportFrames) {
    const fh = frame.collapsed ? COLLAPSED_FRAME_HEIGHT : frame.height;
    minX = Math.min(minX, frame.x);
    minY = Math.min(minY, frame.y);
    maxX = Math.max(maxX, frame.x + frame.width);
    maxY = Math.max(maxY, frame.y + fh);
  }

  const timeframeGrid: TimeframeGrid | null =
    doc.templateId === 'timeframe' ? computeTimeframeGrid(doc.nodes) : null;

  if (timeframeGrid) {
    minX = Math.min(minX, timeframeGrid.originX);
    minY = Math.min(minY, timeframeGrid.originY);
    maxX = Math.max(maxX, timeframeGrid.originX + timeframeGrid.totalWidth);
    maxY = Math.max(maxY, timeframeGrid.originY + timeframeGrid.totalHeight);
  }

  if (!Number.isFinite(minX)) {
    minX = -300;
    minY = -200;
    maxX = 300;
    maxY = 200;
  }

  const margin = 90;
  const headerH = 64;
  const worldW = maxX - minX + margin * 2;
  const worldH = maxY - minY + margin * 2 + headerH;

  const scale = 2; // 2x crisp export
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(4800, Math.max(800, Math.ceil(worldW * scale)));
  canvas.height = Math.min(3600, Math.max(600, Math.ceil(worldH * scale)));

  const ctx = canvas.getContext('2d')!;
  const effectiveScaleX = canvas.width / worldW;
  const effectiveScaleY = canvas.height / worldH;
  const s = Math.min(effectiveScaleX, effectiveScaleY);

  ctx.save();
  ctx.scale(s, s);

  // Background
  ctx.fillStyle = darkMode ? '#0B1120' : '#F8FAFC';
  ctx.fillRect(0, 0, worldW, worldH);

  // Subtle dot grid
  ctx.fillStyle = darkMode ? 'rgba(148, 163, 184, 0.16)' : 'rgba(148, 163, 184, 0.35)';
  for (let gx = 20; gx < worldW; gx += 28) {
    for (let gy = headerH + 12; gy < worldH; gy += 28) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Export header strip
  ctx.fillStyle = darkMode ? '#0F172A' : '#FFFFFF';
  ctx.fillRect(0, 0, worldW, headerH);
  ctx.strokeStyle = darkMode ? '#1E293B' : '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, headerH);
  ctx.lineTo(worldW, headerH);
  ctx.stroke();

  ctx.fillStyle = darkMode ? '#F8FAFC' : '#0F172A';
  ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(doc.title || 'NalarCanvas', 28, 38);

  ctx.fillStyle = darkMode ? '#94A3B8' : '#64748B';
  ctx.font = '500 12px "JetBrains Mono", monospace';
  const metaText = `${doc.nodes.length} Node · ${doc.edges.length} Koneksi · Diekspor ${new Date().toLocaleDateString('id-ID')}`;
  const metaW = ctx.measureText(metaText).width;
  ctx.fillText(metaText, Math.max(320, worldW - metaW - 28), 37);

  // Translate to world coordinates
  ctx.translate(-minX + margin, -minY + margin + headerH);

  // Draw Timeframe Imaginary Grid behind Frames, edges & nodes
  if (timeframeGrid) {
    ctx.save();
    drawRoundedRect(
      ctx,
      timeframeGrid.originX,
      timeframeGrid.originY,
      timeframeGrid.totalWidth,
      timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight + timeframeGrid.gridHeight,
      14
    );
    ctx.fillStyle = darkMode ? 'rgba(15, 23, 42, 0.55)' : 'rgba(255, 255, 255, 0.72)';
    ctx.fill();
    ctx.strokeStyle = darkMode ? '#1E293B' : '#CBD5E1';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Corner WAKTU cell
    ctx.fillStyle = darkMode ? 'rgba(30, 41, 59, 0.75)' : 'rgba(241, 245, 249, 0.92)';
    ctx.fillRect(
      timeframeGrid.originX,
      timeframeGrid.originY,
      timeframeGrid.axisWidth,
      timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight
    );
    ctx.fillStyle = darkMode ? '#94A3B8' : '#475569';
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      'WAKTU',
      timeframeGrid.originX + timeframeGrid.axisWidth / 2,
      timeframeGrid.originY + (timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight) / 2 + 4
    );

    // Month header bands
    timeframeGrid.months.forEach((m, mIdx) => {
      const isAlt = mIdx % 2 === 1;
      ctx.fillStyle = isAlt
        ? darkMode
          ? 'rgba(16, 185, 129, 0.04)'
          : 'rgba(236, 253, 245, 0.3)'
        : darkMode
        ? 'rgba(37, 99, 235, 0.04)'
        : 'rgba(239, 246, 255, 0.3)';
      ctx.fillRect(m.startX, timeframeGrid.gridStartY, m.width, timeframeGrid.gridHeight);

      ctx.fillStyle = isAlt
        ? darkMode
          ? 'rgba(16, 185, 129, 0.16)'
          : 'rgba(236, 253, 245, 0.92)'
        : darkMode
        ? 'rgba(37, 99, 235, 0.18)'
        : 'rgba(239, 246, 255, 0.95)';
      ctx.fillRect(m.startX, timeframeGrid.monthHeaderY, m.width, timeframeGrid.monthHeaderHeight);

      ctx.fillStyle = isAlt
        ? darkMode
          ? '#6EE7B7'
          : '#065F46'
        : darkMode
        ? '#93C5FD'
        : '#1E3A8A';
      ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(m.label.toUpperCase(), m.startX + m.width / 2, timeframeGrid.monthHeaderY + 25);
    });

    // Day columns
    timeframeGrid.days.forEach((col, idx) => {
      ctx.fillStyle = darkMode ? 'rgba(15, 23, 42, 0.48)' : 'rgba(248, 250, 252, 0.88)';
      ctx.fillRect(col.x, timeframeGrid.dayHeaderY, col.width, timeframeGrid.dayHeaderHeight);

      ctx.fillStyle = darkMode ? '#E2E8F0' : '#0F172A';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(col.shortLabel, col.x + col.width / 2, timeframeGrid.dayHeaderY + 26);

      if (idx > 0 && !col.isMonthStart) {
        ctx.save();
        ctx.setLineDash(col.hasGapBefore ? [2, 6] : [5, 5]);
        ctx.strokeStyle = darkMode ? 'rgba(148, 163, 184, 0.25)' : 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(col.x, timeframeGrid.dayHeaderY);
        ctx.lineTo(col.x, timeframeGrid.gridStartY + timeframeGrid.gridHeight);
        ctx.stroke();
        ctx.restore();
      }
    });

    // Header horizontal dividers
    ctx.strokeStyle = darkMode ? '#334155' : '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(timeframeGrid.gridStartX, timeframeGrid.dayHeaderY);
    ctx.lineTo(timeframeGrid.originX + timeframeGrid.totalWidth, timeframeGrid.dayHeaderY);
    ctx.stroke();

    ctx.strokeStyle = darkMode ? '#334155' : '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(timeframeGrid.originX, timeframeGrid.gridStartY);
    ctx.lineTo(timeframeGrid.originX + timeframeGrid.totalWidth, timeframeGrid.gridStartY);
    ctx.stroke();

    // Hour rows & horizontal time lines
    timeframeGrid.hours.forEach((row, rIdx) => {
      if (rIdx > 0) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = darkMode ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.42)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(timeframeGrid.originX, row.y);
        ctx.lineTo(timeframeGrid.originX + timeframeGrid.totalWidth, row.y);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = darkMode ? '#94A3B8' : '#475569';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(row.label, timeframeGrid.originX + timeframeGrid.axisWidth / 2, row.y + 26);
    });

    // Axis vertical separator
    ctx.strokeStyle = darkMode ? '#334155' : '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(timeframeGrid.gridStartX, timeframeGrid.originY);
    ctx.lineTo(timeframeGrid.gridStartX, timeframeGrid.gridStartY + timeframeGrid.gridHeight);
    ctx.stroke();

    // Bold Vertical Month-Separator Frame Lines
    timeframeGrid.months.forEach((m, mIdx) => {
      if (mIdx > 0) {
        ctx.strokeStyle = darkMode ? '#60A5FA' : '#2563EB';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(m.startX, timeframeGrid.originY);
        ctx.lineTo(m.startX, timeframeGrid.gridStartY + timeframeGrid.gridHeight);
        ctx.stroke();
      }
    });

    // Unscheduled lane if needed
    if (timeframeGrid.unscheduledLane) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      drawRoundedRect(
        ctx,
        timeframeGrid.gridStartX,
        timeframeGrid.unscheduledLane.y,
        timeframeGrid.totalWidth - timeframeGrid.axisWidth,
        timeframeGrid.unscheduledLane.height,
        12
      );
      ctx.fillStyle = darkMode ? 'rgba(30, 41, 59, 0.35)' : 'rgba(241, 245, 249, 0.72)';
      ctx.fill();
      ctx.strokeStyle = darkMode ? '#475569' : '#94A3B8';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = darkMode ? '#CBD5E1' : '#475569';
      ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(
        timeframeGrid.unscheduledLane.label,
        timeframeGrid.gridStartX + 18,
        timeframeGrid.unscheduledLane.y + 24
      );
    }

    ctx.textAlign = 'left';
    ctx.restore();
  }

  // Draw Fishbone horizontal spine if fishbone template
  let fishboneHeadBox: { node: CanvasNode; w: number; h: number } | null = null;
  let fishboneSpineY = 0;
  if (doc.templateId === 'fishbone' && doc.nodes.length > 0) {
    const allBoxes = Array.from(boxes.values());
    const roots = allBoxes.filter((b) => !b.node.parentId);
    fishboneHeadBox =
      allBoxes.find((b) => b.node.kind === 'fishbone-head') ??
      roots[0] ??
      [...allBoxes].sort((a, b) => b.node.x - a.node.x)[0] ??
      null;
    if (fishboneHeadBox) {
      fishboneSpineY = Math.round(fishboneHeadBox.node.y + fishboneHeadBox.h / 2);
      const spineStroke = darkMode ? '#94A3B8' : '#334155';
      ctx.strokeStyle = spineStroke;
      ctx.fillStyle = spineStroke;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(minX + 12, fishboneSpineY);
      ctx.lineTo(fishboneHeadBox.node.x - 3, fishboneSpineY);
      ctx.stroke();

      // Arrowhead into head node
      ctx.beginPath();
      ctx.moveTo(fishboneHeadBox.node.x - 14, fishboneSpineY - 7);
      ctx.lineTo(fishboneHeadBox.node.x - 1, fishboneSpineY);
      ctx.lineTo(fishboneHeadBox.node.x - 14, fishboneSpineY + 7);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Draw Grouping Frame Backdrops & Outer Borders (behind Edges & Nodes)
  const exportFrames = [...visibleExportFrames].sort(
    (a, b) => b.width * b.height - a.width * a.height
  );
  const expandedExportFrames = exportFrames.filter((f) => !f.collapsed);
  const frameBaseSurface = darkMode ? '#0F172A' : '#FFFFFF';
  for (const frame of exportFrames) {
    ctx.save();
    const activeColor = frame.color || '#2563EB';
    const fh = frame.collapsed ? COLLAPSED_FRAME_HEIGHT : frame.height;
    drawRoundedRect(ctx, frame.x, frame.y, frame.width, fh, 14);
    ctx.fillStyle = mixHexColor(activeColor, frameBaseSurface, darkMode ? 0.15 : 0.085);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(activeColor, darkMode ? 0.65 : 0.55);
    ctx.lineWidth = 1.75;
    ctx.stroke();
    ctx.restore();
  }

  const clipOutsideCrossingFrames = (crossing: typeof expandedExportFrames) => {
    ctx.beginPath();
    ctx.rect(minX - margin, minY - margin, worldW, worldH);
    for (const cf of crossing) {
      appendRoundedRectSubpath(ctx, cf.x, cf.y, cf.width, cf.height, 14);
    }
    ctx.clip('evenodd');
  };

  const fishboneRibMap = new Map<
    string,
    { catCenterX: number; startY: number; joinX: number; spineY: number }
  >();
  if (fishboneHeadBox) {
    for (const edge of doc.edges) {
      if (edge.style !== 'fishbone') continue;
      const src = boxes.get(edge.sourceId);
      const tgt = boxes.get(edge.targetId);
      if (!src || !tgt) continue;
      const tgtIsHead =
        tgt.node.id === fishboneHeadBox.node.id || tgt.node.kind === 'fishbone-head';
      const srcIsHead =
        src.node.id === fishboneHeadBox.node.id || src.node.kind === 'fishbone-head';
      if (!tgtIsHead && !srcIsHead) continue;
      const catBox = tgtIsHead ? src : tgt;
      const catCenterX = catBox.node.x + catBox.w / 2;
      const catCenterY = catBox.node.y + catBox.h / 2;
      const isAboveSpine = catCenterY <= fishboneSpineY;
      const startY = isAboveSpine ? catBox.node.y + catBox.h - 1 : catBox.node.y + 1;
      const joinX = Math.max(
        minX + 60,
        Math.min(fishboneHeadBox.node.x - 36, catCenterX + 115)
      );
      fishboneRibMap.set(catBox.node.id, {
        catCenterX,
        startY,
        joinX,
        spineY: fishboneSpineY,
      });
    }
  }

  // Draw edges
  for (const edge of doc.edges) {
    const src = boxes.get(edge.sourceId);
    const tgt = boxes.get(edge.targetId);
    if (!src || !tgt) continue;

    const sx = src.node.x + src.w / 2;
    const sy = src.node.y + src.h / 2;
    const tx = tgt.node.x + tgt.w / 2;
    const ty = tgt.node.y + tgt.h / 2;

    const edgeStroke = edge.color || '#64748B';
    ctx.strokeStyle = edgeStroke;
    ctx.fillStyle = edgeStroke;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    const buildEdgeSubpath = (): { x: number; y: number } | null => {
      let jp: { x: number; y: number } | null = null;
      ctx.beginPath();
      if (edge.style === 'orthogonal') {
        const midY = (sy + ty) / 2;
        ctx.moveTo(sx, src.node.y + src.h - 1);
        ctx.lineTo(sx, midY);
        ctx.lineTo(tx, midY);
        ctx.lineTo(tx, tgt.node.y + 1);
      } else if (edge.style === 'fishbone') {
        const tgtIsHead =
          fishboneHeadBox &&
          (tgt.node.id === fishboneHeadBox.node.id || tgt.node.kind === 'fishbone-head');
        const srcIsHead =
          fishboneHeadBox &&
          (src.node.id === fishboneHeadBox.node.id || src.node.kind === 'fishbone-head');

        if (fishboneHeadBox && (tgtIsHead || srcIsHead)) {
          const catBox = tgtIsHead ? src : tgt;
          const rib = fishboneRibMap.get(catBox.node.id);
          if (rib) {
            ctx.moveTo(rib.catCenterX, rib.startY);
            ctx.lineTo(rib.joinX, rib.spineY);
            jp = { x: rib.joinX, y: rib.spineY };
          }
        } else {
          const srcRib = fishboneRibMap.get(src.node.id);
          const tgtRib = fishboneRibMap.get(tgt.node.id);
          const activeRib = srcRib ?? tgtRib;
          let drewOnRib = false;

          if (activeRib) {
            const childBox = srcRib ? tgt : src;
            const childCenterY = srcRib ? ty : sy;
            const minRibY = Math.min(activeRib.startY, activeRib.spineY);
            const maxRibY = Math.max(activeRib.startY, activeRib.spineY);
            const denom = activeRib.spineY - activeRib.startY;
            if (Math.abs(denom) > 4 && childCenterY >= minRibY + 6 && childCenterY <= maxRibY - 6) {
              const t = (childCenterY - activeRib.startY) / denom;
              const onRibX = activeRib.catCenterX + t * (activeRib.joinX - activeRib.catCenterX);
              if (childBox.node.x + childBox.w <= onRibX + 8) {
                const anchorX = Math.min(childBox.node.x + childBox.w - 1, onRibX);
                ctx.moveTo(anchorX, childCenterY);
                ctx.lineTo(onRibX, childCenterY);
                drewOnRib = true;
              } else if (childBox.node.x >= onRibX - 8) {
                const anchorX = Math.max(childBox.node.x + 1, onRibX);
                ctx.moveTo(anchorX, childCenterY);
                ctx.lineTo(onRibX, childCenterY);
                drewOnRib = true;
              }
            }
          }

          if (!drewOnRib) {
            if (tgt.node.x + tgt.w <= src.node.x) {
              const childRightX = tgt.node.x + tgt.w - 1;
              const ribX = Math.min(sx, childRightX + 54);
              ctx.moveTo(childRightX, ty);
              ctx.lineTo(ribX, ty);
              ctx.lineTo(sx, sy);
            } else if (src.node.x + src.w <= tgt.node.x) {
              const srcRightX = src.node.x + src.w - 1;
              const ribX = Math.min(tx, srcRightX + 54);
              ctx.moveTo(srcRightX, sy);
              ctx.lineTo(ribX, sy);
              ctx.lineTo(tx, ty);
            } else {
              ctx.moveTo(sx, sy);
              ctx.lineTo(tx, ty);
            }
          }
        }
      } else if (edge.style === 'straight') {
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
      } else {
        // Bezier
        const dx = (tx - sx) * 0.5;
        ctx.moveTo(sx, sy);
        ctx.bezierCurveTo(sx + dx, sy, tx - dx, ty, tx, ty);
      }
      return jp;
    };

    const crossingFrames = getEdgeCrossingFrames({
      sourceRect: { x: src.node.x, y: src.node.y, width: src.w, height: src.h },
      targetRect: { x: tgt.node.x, y: tgt.node.y, width: tgt.w, height: tgt.h },
      expandedFrames: expandedExportFrames,
    });

    if (crossingFrames.length > 0) {
      // Subtle dashed under-pass inside unrelated frames
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.lineWidth = 1.75;
      ctx.setLineDash([5, 5]);
      buildEdgeSubpath();
      ctx.stroke();
      ctx.restore();

      // Solid line masked strictly outside unrelated crossing frames
      ctx.save();
      clipOutsideCrossingFrames(crossingFrames);
      const junctionPoint = buildEdgeSubpath();
      ctx.stroke();
      if (junctionPoint) {
        ctx.beginPath();
        ctx.arc(junctionPoint.x, junctionPoint.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else {
      const junctionPoint = buildEdgeSubpath();
      ctx.stroke();
      if (junctionPoint) {
        ctx.beginPath();
        ctx.arc(junctionPoint.x, junctionPoint.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Draw Representative Proxy Links between external nodes and collapsed Frames
  const exportVisibleNodeIds = new Set(boxes.keys());
  const { proxyLinks } = buildFrameProxyLinks({
    nonCollapsedNodes: doc.nodes,
    visibleNodeIds: exportVisibleNodeIds,
    visibleFrames: visibleExportFrames,
    edges: doc.edges,
    getNodeHeight: (node) => boxes.get(node.id)?.h ?? estimateNodeHeight(node),
  });

  for (const link of proxyLinks) {
    const geom = computeProxyConnectorGeometry(
      link.source.rect,
      link.target.rect,
      link.style
    );
    const crossingFrames = getEdgeCrossingFrames({
      sourceRect: link.source.rect,
      targetRect: link.target.rect,
      expandedFrames: expandedExportFrames,
      excludeFrameIds: link.involvedFrameIds,
    });
    const badgePos = pickEdgeActionAnchor(
      [
        { x: geom.midX, y: geom.midY },
        {
          x: (geom.p1.x + geom.midX) / 2,
          y: (geom.p1.y + geom.midY) / 2,
        },
        {
          x: (geom.midX + geom.p2.x) / 2,
          y: (geom.midY + geom.p2.y) / 2,
        },
      ],
      crossingFrames
    );

    const buildProxySubpath = () => {
      ctx.beginPath();
      ctx.moveTo(geom.p1.x, geom.p1.y);
      if (geom.elbowPoints) {
        for (const pt of geom.elbowPoints) {
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.lineTo(geom.p2.x, geom.p2.y);
      } else if (geom.c1 && geom.c2) {
        ctx.bezierCurveTo(
          geom.c1.x,
          geom.c1.y,
          geom.c2.x,
          geom.c2.y,
          geom.p2.x,
          geom.p2.y
        );
      } else {
        ctx.lineTo(geom.p2.x, geom.p2.y);
      }
    };

    const drawEndpointAnchor = (kind: 'node' | 'frame', pt: { x: number; y: number }) => {
      if (kind === 'frame') {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = darkMode ? '#0F172A' : '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = link.color;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = link.color;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = link.color;
        ctx.fill();
      }
    };

    ctx.save();
    ctx.strokeStyle = link.color;
    ctx.fillStyle = link.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (crossingFrames.length > 0) {
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 5]);
      buildProxySubpath();
      ctx.stroke();
      ctx.restore();

      ctx.save();
      clipOutsideCrossingFrames(crossingFrames);
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      buildProxySubpath();
      ctx.stroke();
      ctx.setLineDash([]);
      drawEndpointAnchor(link.source.kind, geom.p1);
      drawEndpointAnchor(link.target.kind, geom.p2);
      ctx.restore();
    } else {
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      buildProxySubpath();
      ctx.stroke();
      ctx.setLineDash([]);
      drawEndpointAnchor(link.source.kind, geom.p1);
      drawEndpointAnchor(link.target.kind, geom.p2);
    }

    const badgeLabel = `${link.count} tautan`;
    ctx.font = '700 10.5px "Plus Jakarta Sans", sans-serif';
    const textW = ctx.measureText(badgeLabel).width;
    const badgeW = Math.max(58, textW + 18);
    const badgeH = 22;
    drawRoundedRect(
      ctx,
      badgePos.x - badgeW / 2,
      badgePos.y - badgeH / 2,
      badgeW,
      badgeH,
      badgeH / 2
    );
    ctx.fillStyle = darkMode ? '#0F172A' : '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = link.color;
    ctx.stroke();

    ctx.fillStyle = darkMode ? '#F1F5F9' : '#0F172A';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeLabel, badgePos.x, badgePos.y + 0.5);
    ctx.restore();
  }

  // Draw Grouping Frame Header Bands & Titles ABOVE Edges, strictly BELOW Nodes
  for (const frame of exportFrames) {
    ctx.save();
    const activeColor = frame.color || '#2563EB';
    const fh = frame.collapsed ? COLLAPSED_FRAME_HEIGHT : frame.height;
    drawRoundedRect(ctx, frame.x, frame.y, frame.width, fh, 14);
    ctx.clip();
    ctx.fillStyle = mixHexColor(activeColor, frameBaseSurface, darkMode ? 0.28 : 0.17);
    ctx.fillRect(frame.x, frame.y, frame.width, frame.collapsed ? fh : 36);
    if (!frame.collapsed) {
      ctx.strokeStyle = hexToRgba(activeColor, darkMode ? 0.3 : 0.22);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(frame.x, frame.y + 36);
      ctx.lineTo(frame.x + frame.width, frame.y + 36);
      ctx.stroke();
    }

    ctx.fillStyle = darkMode ? '#F1F5F9' : '#0F172A';
    ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText((frame.title || 'Grup Frame').slice(0, 64), frame.x + 14, frame.y + 23);
    ctx.restore();
  }

  // Draw nodes in unified order (Input Teks sits on equal level with nodes)
  const drawExportNodeBox = (box: NodeLayoutBox) => {
    const { node, w, h, titleLines, bodyLines, tagLines, imgEl } = box;
    const isTextNode = node.kind === 'text';
    const padX = isTextNode ? 10 : 16;
    const x = node.x;
    const y = node.y;

    const hasExplicitOpaqueBg =
      Boolean(node.surfaceColor) && node.surfaceColor !== 'transparent';
    const cardBg = hasExplicitOpaqueBg
      ? node.surfaceColor
      : isTextNode
      ? 'transparent'
      : '#FFFFFF';

    if (!isTextNode) {
      // Shadow
      ctx.save();
      ctx.shadowColor = darkMode ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.08)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 4;

      drawRoundedRect(ctx, x, y, w, h, 10);
      ctx.fillStyle = cardBg;
      ctx.fill();
      ctx.restore();

      // Border
      drawRoundedRect(ctx, x, y, w, h, 10);
      ctx.strokeStyle = node.accentColor || '#2563EB';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (hasExplicitOpaqueBg) {
      drawRoundedRect(ctx, x, y, w, h, 8);
      ctx.fillStyle = cardBg;
      ctx.fill();
    }

    const fontFamily = node.style.fontFamily || 'Plus Jakarta Sans';
    const titleSize = Math.max(10, node.style.fontSize || 15);
    const bStyle = resolveBodyStyle(node);
    const bodyFontFamily = bStyle.fontFamily || 'Plus Jakarta Sans';
    const bodySize = Math.max(10, bStyle.fontSize || 13);
    const isDarkCard = cardBg === 'transparent' ? darkMode : isDarkHexColor(cardBg);
    const rawTitleColor = node.style.color || '#0F172A';
    const textColor =
      cardBg === 'transparent'
        ? darkMode && rawTitleColor.toUpperCase() === '#0F172A'
          ? '#F8FAFC'
          : !darkMode &&
            (rawTitleColor.toUpperCase() === '#FFFFFF' ||
              rawTitleColor.toUpperCase() === '#F8FAFC')
          ? '#0F172A'
          : rawTitleColor
        : rawTitleColor;
    const bodyTextColor = bStyle.color || '#475569';

    let cursorY = y + (isTextNode ? 8 : 16);

    // Title
    const titleAlign = node.style.align || 'left';
    ctx.fillStyle = textColor;
    for (const lineSegments of titleLines) {
      cursorY += titleSize * 1.1;
      const lw = lineSegments.reduce((acc, seg) => acc + seg.width, 0);
      let segX =
        titleAlign === 'center'
          ? x + w / 2 - lw / 2
          : titleAlign === 'right'
          ? x + w - padX - lw
          : x + padX;
      for (const seg of lineSegments) {
        setCanvasRunFont(ctx, seg.bold, seg.italic, titleSize, fontFamily);
        ctx.fillText(seg.text, segX, cursorY);
        if (seg.underline && seg.width > 0) {
          ctx.fillRect(segX, cursorY + 2, seg.width, 1.2);
        }
        segX += seg.width;
      }
      cursorY += titleSize * 0.25;
    }

    if (isTextNode) return;

    // Body
    if (bodyLines.length > 0) {
      const bodyAlign = bStyle.align || 'left';
      cursorY += 6;
      ctx.fillStyle = bodyTextColor;
      for (const lineSegments of bodyLines) {
        cursorY += bodySize * 1.15;
        const lw = lineSegments.reduce((acc, seg) => acc + seg.width, 0);
        let segX =
          bodyAlign === 'center'
            ? x + w / 2 - lw / 2
            : bodyAlign === 'right'
            ? x + w - padX - lw
            : x + padX;
        for (const seg of lineSegments) {
          setCanvasRunFont(ctx, seg.bold, seg.italic, bodySize, bodyFontFamily);
          ctx.fillText(seg.text, segX, cursorY);
          if (seg.underline && seg.width > 0) {
            ctx.fillRect(segX, cursorY + 2, seg.width, 1.1);
          }
          segX += seg.width;
        }
        cursorY += bodySize * 0.3;
      }
    }

    // Media
    if (node.media?.url) {
      cursorY += 10;
      const mw = w - 32;
      const mh = 110;
      drawRoundedRect(ctx, x + 16, cursorY, mw, mh, 6);
      ctx.save();
      ctx.clip();
      if (imgEl) {
        ctx.drawImage(imgEl, x + 16, cursorY, mw, mh);
      } else {
        ctx.fillStyle = isDarkCard ? '#1E293B' : '#E2E8F0';
        ctx.fillRect(x + 16, cursorY, mw, mh);
        ctx.fillStyle = isDarkCard ? '#94A3B8' : '#64748B';
        ctx.font = '500 11px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(node.media.caption || 'Media Visual Tersemat', x + 26, cursorY + 58);
      }
      ctx.restore();
      cursorY += mh + 6;
    }

    // Dynamic Table
    if (node.table && node.table.columns.length > 0) {
      cursorY += 10;
      const tw = w - 32;
      const cols = node.table.columns;
      const colW = tw / cols.length;

      // Table Header
      ctx.fillStyle = isDarkCard ? '#1E293B' : '#F1F5F9';
      ctx.fillRect(x + 16, cursorY, tw, 26);
      ctx.strokeStyle = isDarkCard ? '#334155' : '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 16, cursorY, tw, 26);

      ctx.fillStyle = isDarkCard ? '#F1F5F9' : '#1E293B';
      ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
      cols.forEach((col, ci) => {
        ctx.fillText(col.name.slice(0, 14), x + 22 + ci * colW, cursorY + 17);
      });
      cursorY += 26;

      node.table.rows.forEach((row) => {
        ctx.strokeStyle = isDarkCard ? '#334155' : '#E2E8F0';
        ctx.strokeRect(x + 16, cursorY, tw, 24);
        ctx.fillStyle = isDarkCard ? '#CBD5E1' : '#334155';
        ctx.font = '400 10px "JetBrains Mono", monospace';
        cols.forEach((col, ci) => {
          const val = formatCellValue(col, row.cells[col.id]);
          ctx.fillText(val.slice(0, 14), x + 22 + ci * colW, cursorY + 16);
        });
        cursorY += 24;
      });
    }

    // Custom Tags
    if (tagLines.length > 0) {
      cursorY += 8;
      ctx.strokeStyle = isDarkCard ? '#334155' : '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 16, cursorY);
      ctx.lineTo(x + w - 16, cursorY);
      ctx.stroke();
      cursorY += 6;

      ctx.fillStyle = isDarkCard ? '#7DD3FC' : '#1D4ED8';
      ctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
      for (const line of tagLines) {
        cursorY += 12;
        ctx.fillText(line, x + 16, cursorY);
        cursorY += 3;
      }
    }

    // Custom Key-Value Attributes
    const attrs = node.customAttributes ?? [];
    if (attrs.length > 0) {
      cursorY += 8;
      ctx.strokeStyle = isDarkCard ? '#334155' : '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 16, cursorY);
      ctx.lineTo(x + w - 16, cursorY);
      ctx.stroke();
      cursorY += 6;

      for (const attr of attrs) {
        cursorY += 13;
        ctx.fillStyle = isDarkCard ? '#94A3B8' : '#64748B';
        ctx.font = '500 10.5px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(attr.key.slice(0, 18), x + 16, cursorY);

        const valStr = (attr.value || '—').slice(0, 26);
        ctx.fillStyle = isDarkCard ? '#F1F5F9' : '#0F172A';
        ctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
        const valW = ctx.measureText(valStr).width;
        ctx.fillText(valStr, Math.max(x + w * 0.45, x + w - 16 - valW), cursorY);
        cursorY += 4;
      }
    }

    // Timestamp
    if (node.timestampStamp) {
      cursorY += 10;
      ctx.fillStyle = isDarkCard ? '#94A3B8' : '#64748B';
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillText(`◷ ${node.timestampStamp}`, x + 16, cursorY + 10);
    }
  };

  const allExportBoxes = Array.from(boxes.values());
  for (const box of allExportBoxes) drawExportNodeBox(box);

  ctx.restore();
  return canvas;
}

export async function exportAsPng(doc: BoardDocument, darkMode: boolean): Promise<void> {
  const canvas = await renderBoardToCanvas(doc, darkMode);
  await new Promise<void>((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) {
        triggerDownload(blob, `${sanitizeFileName(doc.title)}.png`);
      }
      resolve();
    }, 'image/png');
  });
}

export async function exportAsPdf(doc: BoardDocument, darkMode: boolean): Promise<void> {
  const canvas = await renderBoardToCanvas(doc, darkMode);
  const imgData = canvas.toDataURL('image/png');

  const pdf = new jsPDF({
    orientation: canvas.width >= canvas.height ? 'landscape' : 'portrait',
    unit: 'pt',
    format: [canvas.width * 0.5, canvas.height * 0.5],
  });

  pdf.addImage(imgData, 'PNG', 0, 0, canvas.width * 0.5, canvas.height * 0.5);

  // Page 2+: Structured Outline & Tables (chronological layout when templateId === 'timeframe')
  pdf.addPage('a4', 'portrait');
  let py = 48;
  const ensurePdfSpace = (needed: number) => {
    if (py + needed > 780) {
      pdf.addPage('a4', 'portrait');
      py = 48;
    }
  };

  const renderPdfStyledRuns = (
    runs: InlineTextRun[],
    startX: number,
    maxWidth: number,
    fontSize: number,
    lineHeight: number,
    colorRgb: [number, number, number]
  ) => {
    pdf.setFontSize(fontSize);
    pdf.setTextColor(colorRgb[0], colorRgb[1], colorRgb[2]);
    pdf.setDrawColor(colorRgb[0], colorRgb[1], colorRgb[2]);
    const getFontStyle = (bold: boolean, italic: boolean) =>
      bold && italic ? 'bolditalic' : bold ? 'bold' : italic ? 'italic' : 'normal';

    const paragraphs = splitRunsIntoParagraphLines(runs);
    const wrappedLines: Array<
      Array<{ text: string; bold: boolean; italic: boolean; underline: boolean; width: number }>
    > = [];

    for (const paraRuns of paragraphs) {
      if (paraRuns.length === 0) {
        wrappedLines.push([]);
        continue;
      }
      const tokens: Array<{
        text: string;
        isSpace: boolean;
        bold: boolean;
        italic: boolean;
        underline: boolean;
        width: number;
      }> = [];
      for (const r of paraRuns) {
        pdf.setFont('helvetica', getFontStyle(r.bold, r.italic));
        const rawTokens = r.text.match(/\S+|\s+/g) ?? [];
        for (const tok of rawTokens) {
          tokens.push({
            text: tok,
            isSpace: /^\s+$/.test(tok),
            bold: r.bold,
            italic: r.italic,
            underline: r.underline,
            width: pdf.getTextWidth(tok),
          });
        }
      }

      let curLine: Array<{
        text: string;
        bold: boolean;
        italic: boolean;
        underline: boolean;
        width: number;
      }> = [];
      let curW = 0;

      for (const tok of tokens) {
        if (tok.isSpace) {
          if (curLine.length === 0) continue;
          if (curW + tok.width <= maxWidth) {
            curLine.push(tok);
            curW += tok.width;
          }
          continue;
        }
        if (curW + tok.width <= maxWidth || curLine.length === 0) {
          curLine.push(tok);
          curW += tok.width;
        } else {
          while (curLine.length > 0 && /^\s+$/.test(curLine[curLine.length - 1].text)) {
            curLine.pop();
          }
          wrappedLines.push(curLine);
          curLine = [tok];
          curW = tok.width;
        }
      }
      while (curLine.length > 0 && /^\s+$/.test(curLine[curLine.length - 1].text)) {
        curLine.pop();
      }
      wrappedLines.push(curLine);
    }

    for (const line of wrappedLines) {
      ensurePdfSpace(lineHeight + 4);
      let cx = startX;
      for (const seg of line) {
        pdf.setFont('helvetica', getFontStyle(seg.bold, seg.italic));
        pdf.text(seg.text, cx, py);
        if (seg.underline && seg.width > 0) {
          pdf.setLineWidth(0.6);
          pdf.line(cx, py + 1.5, cx + seg.width, py + 1.5);
        }
        cx += seg.width;
      }
      py += lineHeight;
    }
  };

  const isEmptyTextNode = (node: CanvasNode) =>
    node.kind === 'text' &&
    !node.title.trim() &&
    !node.body.trim() &&
    node.symbols.length === 0 &&
    !node.table &&
    !node.media;

  const renderPdfNodeBlock = (node: CanvasNode, timePrefix?: string, indentX = 40) => {
    if (isEmptyTextNode(node)) return;
    ensurePdfSpace(42);
    const sym = node.symbols.length ? `${node.symbols.join(' ')} ` : '';
    const prefix = timePrefix ? `[${timePrefix}] ${sym}` : sym;
    const hasTitleSpans = Boolean(node.titleSpans && node.titleSpans.length > 0);
    const titleBaseStyle = hasTitleSpans
      ? node.style
      : { ...node.style, bold: node.style.bold ?? true };
    const titleRuns = buildInlineTextRuns(node.title, titleBaseStyle, node.titleSpans);
    if (prefix) {
      titleRuns.unshift({
        text: prefix,
        start: 0,
        end: 0,
        bold: true,
        italic: Boolean(titleBaseStyle.italic),
        underline: Boolean(titleBaseStyle.underline),
      });
    }
    renderPdfStyledRuns(titleRuns, indentX, 555 - indentX, 11, 14, [15, 23, 42]);
    py += 2;

    if (node.body) {
      const bStyle = resolveBodyStyle(node);
      const bodyRuns = buildInlineTextRuns(node.body, bStyle, node.bodySpans);
      renderPdfStyledRuns(bodyRuns, indentX + 8, 545 - indentX, 10, 13, [51, 65, 85]);
      py += 4;
    }
    if ((node.tags?.length ?? 0) > 0) {
      ensurePdfSpace(16);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      pdf.setTextColor(37, 99, 235);
      const tagLine = `Label: ${(node.tags ?? []).map((t) => `#${t}`).join(' · ')}`;
      const wrappedTags = pdf.splitTextToSize(tagLine, 545 - indentX);
      pdf.text(wrappedTags, indentX + 8, py);
      py += wrappedTags.length * 11 + 3;
    }
    if ((node.customAttributes?.length ?? 0) > 0) {
      for (const attr of node.customAttributes ?? []) {
        ensurePdfSpace(14);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8.5);
        pdf.setTextColor(71, 85, 105);
        pdf.text(`${attr.key}: ${attr.value || '-'}`, indentX + 8, py);
        py += 11.5;
      }
      py += 2;
    }
    if (node.timestampStamp) {
      ensurePdfSpace(14);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(100, 116, 139);
      pdf.text(`Stamp: ${node.timestampStamp}`, indentX + 8, py);
      py += 13;
    }
    if (node.table && node.table.columns.length > 0) {
      ensurePdfSpace(26);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      pdf.setTextColor(15, 23, 42);
      pdf.text(node.table.columns.map((c) => c.name).join(' | '), indentX + 8, py);
      py += 12;
      pdf.setFont('helvetica', 'normal');
      pdf.setTextColor(51, 65, 85);
      for (const row of node.table.rows) {
        ensurePdfSpace(14);
        const line = node.table.columns
          .map((c) => formatCellValue(c, row.cells[c.id]))
          .join(' | ');
        pdf.text(line, indentX + 8, py);
        py += 12;
      }
    }
    pdf.setTextColor(15, 23, 42);
    py += 8;
  };

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(16);
  pdf.setTextColor(15, 23, 42);
  pdf.text(doc.title, 40, py);
  py += 18;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.setTextColor(100, 116, 139);
  pdf.text(`Template: ${doc.templateId} · Total Node: ${doc.nodes.length}`, 40, py);
  py += 24;

  if (doc.templateId === 'timeframe') {
    const report = groupTimeframeNodesChronologically(doc.nodes);
    for (const month of report.months) {
      ensurePdfSpace(52);
      pdf.setFillColor(239, 246, 255);
      pdf.setDrawColor(37, 99, 235);
      pdf.rect(40, py - 13, 515, 22, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(12);
      pdf.setTextColor(30, 58, 138);
      pdf.text(month.monthLabel.toUpperCase(), 48, py + 2);
      py += 20;

      for (const day of month.days) {
        ensurePdfSpace(34);
        pdf.setDrawColor(203, 213, 225);
        pdf.line(40, py + 4, 555, py + 4);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10.5);
        pdf.setTextColor(15, 23, 42);
        pdf.text(day.dayLabel, 40, py);
        py += 16;

        for (const item of day.items) {
          renderPdfNodeBlock(item.node, item.timeLabel, 50);
        }
      }
      py += 6;
    }

    if (report.unscheduled.length > 0) {
      ensurePdfSpace(40);
      pdf.setFillColor(241, 245, 249);
      pdf.setDrawColor(148, 163, 184);
      pdf.rect(40, py - 13, 515, 22, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(11);
      pdf.setTextColor(71, 85, 105);
      pdf.text('BELUM TERJADWAL (TANPA STAMP WAKTU)', 48, py + 2);
      py += 20;
      for (const unNode of report.unscheduled) {
        renderPdfNodeBlock(unNode, undefined, 48);
      }
    }
  } else {
    for (const node of doc.nodes) {
      renderPdfNodeBlock(node);
    }
  }

  pdf.save(`${sanitizeFileName(doc.title)}.pdf`);
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length < 2) return null;
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function exportAsDocx(doc: BoardDocument): Promise<void> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({
      text: doc.title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Template: ${doc.templateId} · Diekspor pada ${new Date().toLocaleString('id-ID')}`,
          color: '64748B',
          size: 20,
        }),
      ],
      spacing: { after: 300 },
    }),
  ];

  const buildDocxTextRuns = (
    runs: InlineTextRun[],
    font: string,
    size: number,
    color: string
  ): TextRun[] => {
    const out: TextRun[] = [];
    for (const run of runs) {
      const parts = run.text.split('\n');
      for (let i = 0; i < parts.length; i++) {
        out.push(
          new TextRun({
            text: parts[i],
            font,
            size,
            bold: run.bold,
            italics: run.italic,
            underline: run.underline ? {} : undefined,
            color,
            break: i > 0 ? 1 : undefined,
          })
        );
      }
    }
    return out;
  };

  for (const node of doc.nodes) {
    if (
      node.kind === 'text' &&
      !node.title.trim() &&
      !node.body.trim() &&
      node.symbols.length === 0 &&
      !node.table &&
      !node.media
    ) {
      continue;
    }
    const symbolPrefix = node.symbols.length ? `${node.symbols.join(' ')} ` : '';
    const hexColor = (node.style.color || '#0F172A').replace('#', '');
    const titleAlignment =
      node.style.align === 'center'
        ? AlignmentType.CENTER
        : node.style.align === 'right'
        ? AlignmentType.RIGHT
        : AlignmentType.LEFT;
    const titleRuns = buildPrefixedTitleRuns(symbolPrefix, node);
    children.push(
      new Paragraph({
        heading:
          node.kind === 'text'
            ? undefined
            : node.parentId
            ? HeadingLevel.HEADING_2
            : HeadingLevel.HEADING_1,
        alignment: titleAlignment,
        spacing: { before: 200, after: 80 },
        children: buildDocxTextRuns(
          titleRuns,
          node.style.fontFamily || 'Plus Jakarta Sans',
          Math.max(20, (node.style.fontSize || 15) * 2),
          hexColor === 'FFFFFF' ? '0F172A' : hexColor
        ),
      })
    );

    if (node.body) {
      const bStyle = resolveBodyStyle(node);
      const bodyHexColor = (bStyle.color || '#475569').replace('#', '');
      const bodyAlignment =
        bStyle.align === 'center'
          ? AlignmentType.CENTER
          : bStyle.align === 'right'
          ? AlignmentType.RIGHT
          : AlignmentType.LEFT;
      const bodyRuns = buildInlineTextRuns(node.body, bStyle, node.bodySpans);
      children.push(
        new Paragraph({
          alignment: bodyAlignment,
          spacing: { after: 100 },
          children: buildDocxTextRuns(
            bodyRuns,
            bStyle.fontFamily || 'Plus Jakarta Sans',
            Math.max(18, (bStyle.fontSize || 13) * 2),
            bodyHexColor === 'FFFFFF' ? '334155' : bodyHexColor
          ),
        })
      );
    }

    if ((node.tags?.length ?? 0) > 0) {
      children.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [
            new TextRun({
              text: `Label: ${(node.tags ?? []).map((t) => `#${t}`).join(' · ')}`,
              font: 'Plus Jakarta Sans',
              size: 18,
              bold: true,
              color: '2563EB',
            }),
          ],
        })
      );
    }

    if ((node.customAttributes?.length ?? 0) > 0) {
      for (const attr of node.customAttributes ?? []) {
        children.push(
          new Paragraph({
            spacing: { after: 40 },
            children: [
              new TextRun({
                text: `${attr.key}: `,
                font: 'Plus Jakarta Sans',
                size: 18,
                color: '64748B',
              }),
              new TextRun({
                text: attr.value || '-',
                font: 'Plus Jakarta Sans',
                size: 18,
                bold: true,
                color: '0F172A',
              }),
            ],
          })
        );
      }
    }

    if (node.timestampStamp) {
      children.push(
        new Paragraph({
          spacing: { after: 100 },
          children: [
            new TextRun({
              text: `Stamp Waktu: ${node.timestampStamp}`,
              font: 'JetBrains Mono',
              size: 18,
              color: '64748B',
            }),
          ],
        })
      );
    }

    if (node.media?.url && node.media.url.startsWith('data:image/') && isValidMediaUrl(node.media.url)) {
      const imgBytes = dataUrlToUint8Array(node.media.url);
      if (imgBytes) {
        const mimeMatch = node.media.url.match(/^data:image\/(png|jpeg|jpg|gif);/i);
        const imgType = mimeMatch?.[1]?.toLowerCase() === 'png' ? 'png' : 'jpg';
        children.push(
          new Paragraph({
            spacing: { after: 120 },
            children: [
              new ImageRun({
                data: imgBytes,
                transformation: { width: 380, height: 220 },
                type: imgType,
              }),
            ],
          })
        );
      }
    }

    if (node.table && node.table.columns.length > 0) {
      const headerRow = new TableRow({
        children: node.table.columns.map(
          (col) =>
            new TableCell({
              shading: { fill: 'F1F5F9' },
              children: [
                new Paragraph({
                  children: [new TextRun({ text: col.name, bold: true, size: 20 })],
                }),
              ],
            })
        ),
      });

      const bodyRows = node.table.rows.map(
        (r) =>
          new TableRow({
            children: node.table!.columns.map(
              (col) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: formatCellValue(col, r.cells[col.id]),
                          size: 20,
                        }),
                      ],
                    }),
                  ],
                })
            ),
          })
      );

      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
            insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
          },
          rows: [headerRow, ...bodyRows],
        })
      );
    }
  }

  const wordDoc = new Document({
    sections: [{ children }],
  });

  const blob = await Packer.toBlob(wordDoc);
  triggerDownload(blob, `${sanitizeFileName(doc.title)}.docx`);
}

export async function exportAsPptx(doc: BoardDocument, darkMode: boolean): Promise<void> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = doc.title;

  // Slide 1: Cover + Full Board Snapshot
  const cover = pptx.addSlide();
  cover.background = { color: darkMode ? '0B1120' : 'F8FAFC' };
  cover.addText(doc.title, {
    x: 0.6,
    y: 0.4,
    w: 12.1,
    h: 0.6,
    fontSize: 24,
    bold: true,
    color: darkMode ? 'F8FAFC' : '0F172A',
    fontFace: 'Plus Jakarta Sans',
  });
  cover.addText(`Template: ${doc.templateId} · ${doc.nodes.length} Ide & Cabang`, {
    x: 0.6,
    y: 0.95,
    w: 12.1,
    h: 0.35,
    fontSize: 12,
    color: darkMode ? '94A3B8' : '64748B',
  });

  const canvas = await renderBoardToCanvas(doc, darkMode);
  const boardPng = canvas.toDataURL('image/png');
  cover.addImage({
    data: boardPng,
    x: 0.6,
    y: 1.4,
    w: 12.1,
    h: 5.7,
    sizing: { type: 'contain', w: 12.1, h: 5.7 },
  });

  const buildPptxTextProps = (
    runs: InlineTextRun[],
    fontSize: number,
    fontFace: string,
    color: string
  ): PptxGenJS.TextProps[] => {
    const items: PptxGenJS.TextProps[] = [];
    for (const run of runs) {
      const parts = run.text.split('\n');
      for (let i = 0; i < parts.length; i++) {
        const hasLineBreakAfter = i < parts.length - 1;
        items.push({
          text: parts[i],
          options: {
            fontSize,
            fontFace,
            color,
            bold: run.bold,
            italic: run.italic,
            underline: run.underline ? { style: 'sng' } : undefined,
            breakLine: hasLineBreakAfter,
          },
        });
      }
    }
    return items;
  };

  // Subsequent slides per node (grouped cleanly)
  for (const node of doc.nodes) {
    if (
      node.kind === 'text' &&
      !node.title.trim() &&
      !node.body.trim() &&
      node.symbols.length === 0 &&
      !node.table &&
      !node.media
    ) {
      continue;
    }
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    const sym = node.symbols.length ? `${node.symbols.join(' ')} ` : '';
    const textColor = (node.style.color || '#0F172A').replace('#', '');
    const titleRuns = buildPrefixedTitleRuns(sym, node);

    slide.addText(
      buildPptxTextProps(
        titleRuns,
        Math.max(18, (node.style.fontSize || 15) + 6),
        node.style.fontFamily || 'Plus Jakarta Sans',
        textColor === 'FFFFFF' ? '0F172A' : textColor
      ),
      {
        x: 0.7,
        y: 0.5,
        w: 11.9,
        h: 0.7,
        align: node.style.align || 'left',
      }
    );

    if (node.body) {
      const bStyle = resolveBodyStyle(node);
      const bodyColor = (bStyle.color || '#334155').replace('#', '');
      const bodyRuns = buildInlineTextRuns(node.body, bStyle, node.bodySpans);
      slide.addText(
        buildPptxTextProps(
          bodyRuns,
          Math.max(12, bStyle.fontSize || 13),
          bStyle.fontFamily || 'Plus Jakarta Sans',
          bodyColor === 'FFFFFF' ? '334155' : bodyColor
        ),
        {
          x: 0.7,
          y: 1.35,
          w: node.media?.url ? 6.5 : 11.9,
          h: 1.6,
          align: bStyle.align || 'left',
          valign: 'top',
        }
      );
    }

    if ((node.tags?.length ?? 0) > 0 || (node.customAttributes?.length ?? 0) > 0) {
      const metaParts: string[] = [];
      if ((node.tags?.length ?? 0) > 0) {
        metaParts.push((node.tags ?? []).map((t) => `#${t}`).join(' · '));
      }
      if ((node.customAttributes?.length ?? 0) > 0) {
        metaParts.push(
          (node.customAttributes ?? [])
            .map((a) => `${a.key}: ${a.value || '-'}`)
            .join('  |  ')
        );
      }
      slide.addText(metaParts.join('\n'), {
        x: 0.7,
        y: node.table ? 6.0 : 5.6,
        w: 11.9,
        h: 0.9,
        fontSize: 11,
        color: '475569',
      });
    }

    if (node.timestampStamp) {
      slide.addText(`Stamp: ${node.timestampStamp}`, {
        x: 0.7,
        y: 6.7,
        w: 8,
        h: 0.3,
        fontSize: 10,
        color: '64748B',
      });
    }

    if (node.media?.url && node.media.url.startsWith('data:image/') && isValidMediaUrl(node.media.url)) {
      slide.addImage({
        data: node.media.url,
        x: 7.5,
        y: 1.35,
        w: 5.1,
        h: 3.4,
        sizing: { type: 'contain', w: 5.1, h: 3.4 },
      });
    }

    if (node.table && node.table.columns.length > 0) {
      const tableRows: PptxGenJS.TableRow[] = [
        node.table.columns.map((c) => ({
          text: c.name,
          options: { bold: true, fill: { color: 'F1F5F9' }, color: '0F172A' },
        })),
        ...node.table.rows.map((r) =>
          node.table!.columns.map((c) => ({
            text: formatCellValue(c, r.cells[c.id]),
            options: { color: '334155' },
          }))
        ),
      ];
      slide.addTable(tableRows, {
        x: 0.7,
        y: node.body ? 3.2 : 1.4,
        w: 11.9,
        fontSize: 11,
        border: { pt: 1, color: 'CBD5E1' },
      });
    }
  }

  await pptx.writeFile({ fileName: `${sanitizeFileName(doc.title)}.pptx` });
}

function escapeMarkdownTableCell(val: string): string {
  return val.replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim();
}

function formatInlineRunsAsMarkdown(runs: InlineTextRun[]): string {
  const lineRuns = splitRunsIntoParagraphLines(runs);
  return lineRuns
    .map((segs) => {
      if (segs.length === 0) return '';
      return segs
        .map((seg) => {
          if (!seg.text) return '';
          if (!seg.bold && !seg.italic && !seg.underline) return seg.text;
          const match = seg.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
          const lead = match?.[1] ?? '';
          const core = match?.[2] ?? seg.text;
          const trail = match?.[3] ?? '';
          if (!core) return seg.text;
          let out = core;
          if (seg.bold) out = `**${out}**`;
          if (seg.italic) out = `*${out}*`;
          if (seg.underline) out = `<u>${out}</u>`;
          return `${lead}${out}${trail}`;
        })
        .join('');
    })
    .join('\n');
}

function formatMarkdownNodeDetails(node: CanvasNode, lines: string[]): void {
  if (node.body) {
    const bStyle = resolveBodyStyle(node);
    const bodyRuns = buildInlineTextRuns(node.body, bStyle, node.bodySpans);
    const formattedBody = formatInlineRunsAsMarkdown(bodyRuns);
    lines.push('');
    lines.push(formattedBody);
  }
  if ((node.tags?.length ?? 0) > 0) {
    lines.push('');
    lines.push(`- **Label:** ${(node.tags ?? []).map((t) => `\`#${t}\``).join(' · ')}`);
  }
  if ((node.customAttributes?.length ?? 0) > 0) {
    if ((node.tags?.length ?? 0) === 0) lines.push('');
    for (const attr of node.customAttributes ?? []) {
      lines.push(`- **${attr.key}:** ${attr.value || '-'}`);
    }
  }
  if (node.timestampStamp) {
    lines.push('');
    lines.push(`> Stamp Waktu: \`${node.timestampStamp}\``);
  }
  if (node.media?.url && isValidMediaUrl(node.media.url)) {
    const safeCaption = (node.media.caption || node.title)
      .replace(/[\[\]\r\n]/g, ' ')
      .trim();
    lines.push('');
    lines.push(`![${safeCaption}](${node.media.url})`);
  }
  if (node.table && node.table.columns.length > 0) {
    lines.push('');
    lines.push(
      `| ${node.table.columns.map((c) => escapeMarkdownTableCell(c.name)).join(' | ')} |`
    );
    lines.push(`| ${node.table.columns.map(() => '---').join(' | ')} |`);
    for (const row of node.table.rows) {
      const vals = node.table.columns.map((c) =>
        escapeMarkdownTableCell(formatCellValue(c, row.cells[c.id]))
      );
      lines.push(`| ${vals.join(' | ')} |`);
    }
  }
  lines.push('');
}

function formatMarkdownStyledTitle(node: CanvasNode): string {
  const sym = node.symbols.length ? `${node.symbols.join(' ')} ` : '';
  const titleRuns = buildInlineTextRuns(node.title, node.style, node.titleSpans);
  return `${sym}${formatInlineRunsAsMarkdown(titleRuns)}`;
}

export function buildMarkdownContent(doc: BoardDocument): string {
  const lines: string[] = [];
  lines.push(`# ${doc.title}`);
  lines.push('');
  lines.push(`- **Template:** ${doc.templateId}`);
  lines.push(`- **Total Node:** ${doc.nodes.length}`);
  lines.push(`- **Diekspor:** ${new Date().toLocaleString('id-ID')}`);
  lines.push('');

  if (doc.templateId === 'timeframe') {
    const report = groupTimeframeNodesChronologically(doc.nodes);

    if (report.months.length > 0) {
      lines.push('## Ringkasan Jadwal Linimasa');
      lines.push('');
      lines.push('| Bulan | Tanggal | Jam | Agenda | Ringkasan |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const month of report.months) {
        for (const day of month.days) {
          for (const item of day.items) {
            const safeTitle = item.node.title.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
            const safeBody = (item.node.body || '-').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
            lines.push(
              `| ${month.monthLabel} | ${day.dayLabel} | ${item.timeLabel} | ${safeTitle} | ${safeBody} |`
            );
          }
        }
      }
      lines.push('');
    }

    for (const month of report.months) {
      lines.push('---');
      lines.push('');
      lines.push(`## ${month.monthLabel}`);
      lines.push('');

      for (const day of month.days) {
        lines.push(`### ${day.dayLabel}`);
        lines.push('');

        for (const item of day.items) {
          lines.push(`#### \`${item.timeLabel}\` — ${formatMarkdownStyledTitle(item.node)}`);
          formatMarkdownNodeDetails(item.node, lines);
        }
      }
    }

    if (report.unscheduled.length > 0) {
      lines.push('---');
      lines.push('');
      lines.push('## Belum Terjadwal (Tanpa Stamp Waktu)');
      lines.push('');
      for (const unNode of report.unscheduled) {
        lines.push(`### ${formatMarkdownStyledTitle(unNode)}`);
        formatMarkdownNodeDetails(unNode, lines);
      }
    }

    return lines.join('\n');
  }

  const childrenMap = new Map<string | null, CanvasNode[]>();
  const nodeIds = new Set(doc.nodes.map((n) => n.id));
  for (const n of doc.nodes) {
    const pid = n.parentId && nodeIds.has(n.parentId) ? n.parentId : null;
    const arr = childrenMap.get(pid) ?? [];
    arr.push(n);
    childrenMap.set(pid, arr);
  }

  const visited = new Set<string>();
  function renderBranch(node: CanvasNode, depth: number) {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    if (
      node.kind === 'text' &&
      !node.title.trim() &&
      !node.body.trim() &&
      node.symbols.length === 0 &&
      !node.table &&
      !node.media
    ) {
      const kids = childrenMap.get(node.id) ?? [];
      for (const kid of kids) renderBranch(kid, depth);
      return;
    }

    const headingPrefix = depth === 0 ? '##' : depth === 1 ? '###' : '####';
    const formattedTitle = formatMarkdownStyledTitle(node);

    if (node.kind === 'text') {
      lines.push(formattedTitle);
    } else if (depth <= 2) {
      lines.push(`${headingPrefix} ${formattedTitle}`);
    } else {
      const indent = '  '.repeat(depth - 3);
      lines.push(`${indent}- ${formattedTitle}`);
    }

    formatMarkdownNodeDetails(node, lines);

    const kids = childrenMap.get(node.id) ?? [];
    for (const kid of kids) {
      renderBranch(kid, depth + 1);
    }
  }

  const roots = childrenMap.get(null) ?? [];
  for (const r of roots) {
    renderBranch(r, 0);
  }
  // Any disconnected nodes
  for (const n of doc.nodes) {
    if (!visited.has(n.id)) {
      renderBranch(n, 0);
    }
  }

  return lines.join('\n');
}

export function exportAsMarkdown(doc: BoardDocument): void {
  const markdown = buildMarkdownContent(doc);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  triggerDownload(blob, `${sanitizeFileName(doc.title)}.md`);
}
