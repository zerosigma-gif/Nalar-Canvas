import {
  CanvasEdge,
  CanvasFrame,
  CanvasNode,
  ConnectorStyle,
} from '../types/canvas';
import { estimateNodeHeight } from './layout';

export const COLLAPSED_FRAME_HEIGHT = 42;
export const FRAME_HEADER_CLEARANCE = 44;
export const FRAME_TEXT_MARGIN_X = 16;
export const FRAME_TEXT_MARGIN_BOTTOM = 12;
export const FRAME_NODE_GAP = 10;

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BorderAnchor {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

export interface ProxyEndpoint {
  kind: 'node' | 'frame';
  id: string;
  key: string;
  rect: RectBox;
  label: string;
  color?: string;
  frame?: CanvasFrame;
}

export interface FrameProxyLink {
  key: string;
  edges: CanvasEdge[];
  source: ProxyEndpoint;
  target: ProxyEndpoint;
  color: string;
  style: ConnectorStyle;
  involvedFrameIds: string[];
  involvedFrameTitles: string[];
  count: number;
}

export function getNodeCenter(node: CanvasNode): { cx: number; cy: number; height: number } {
  const height = estimateNodeHeight(node);
  return {
    cx: node.x + (node.width || 248) / 2,
    cy: node.y + height / 2,
    height,
  };
}

export function isNodeInsideFrame(node: CanvasNode, frame: CanvasFrame): boolean {
  const { cx, cy } = getNodeCenter(node);
  return (
    cx >= frame.x &&
    cx <= frame.x + frame.width &&
    cy >= frame.y &&
    cy <= frame.y + frame.height
  );
}

export function getGroupedNodesInFrame(
  frame: CanvasFrame,
  nodes: CanvasNode[]
): CanvasNode[] {
  return nodes.filter((node) => isNodeInsideFrame(node, frame));
}

export function findEnclosingFrame(
  node: CanvasNode,
  frames: CanvasFrame[]
): CanvasFrame | null {
  for (let i = frames.length - 1; i >= 0; i--) {
    if (isNodeInsideFrame(node, frames[i])) {
      return frames[i];
    }
  }
  return null;
}

export function getVisibleFrames(frames: CanvasFrame[]): CanvasFrame[] {
  const collapsedParents = frames.filter((f) => f.collapsed);
  if (collapsedParents.length === 0) return frames;
  return frames.filter((child) => {
    const cx = child.x + child.width / 2;
    const cy = child.y + child.height / 2;
    return !collapsedParents.some(
      (p) =>
        p.id !== child.id &&
        p.width * p.height > child.width * child.height &&
        cx >= p.x &&
        cx <= p.x + p.width &&
        cy >= p.y &&
        cy <= p.y + p.height
    );
  });
}

export function findCollapsedProxyFrame(
  node: CanvasNode,
  visibleFrames: CanvasFrame[]
): CanvasFrame | null {
  const collapsedVisible = visibleFrames
    .filter((f) => f.collapsed)
    .sort((a, b) => a.width * a.height - b.width * b.height);
  for (const frame of collapsedVisible) {
    if (isNodeInsideFrame(node, frame)) {
      return frame;
    }
  }
  return null;
}

export function intersectRectBorder(
  rect: RectBox,
  targetPoint: { x: number; y: number },
  inset = 0
): BorderAnchor {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const dx = targetPoint.x - cx;
  const dy = targetPoint.y - cy;
  const halfW = Math.max(1, rect.width / 2 - inset);
  const halfH = Math.max(1, rect.height / 2 - inset);

  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) {
    return { x: cx + halfW, y: cy, nx: 1, ny: 0 };
  }

  const tx = Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : Infinity;

  if (tx <= ty) {
    const sx = dx >= 0 ? 1 : -1;
    return {
      x: cx + sx * halfW,
      y: cy + dy * tx,
      nx: sx,
      ny: 0,
    };
  }

  const sy = dy >= 0 ? 1 : -1;
  return {
    x: cx + dx * ty,
    y: cy + sy * halfH,
    nx: 0,
    ny: sy,
  };
}

export function computeProxyConnectorGeometry(
  sourceRect: RectBox,
  targetRect: RectBox,
  style: ConnectorStyle
): {
  p1: BorderAnchor;
  p2: BorderAnchor;
  c1: { x: number; y: number } | null;
  c2: { x: number; y: number } | null;
  elbowPoints: { x: number; y: number }[] | null;
  pathD: string;
  midX: number;
  midY: number;
} {
  const scx = sourceRect.x + sourceRect.width / 2;
  const scy = sourceRect.y + sourceRect.height / 2;
  const tcx = targetRect.x + targetRect.width / 2;
  const tcy = targetRect.y + targetRect.height / 2;

  const p1 = intersectRectBorder(sourceRect, { x: tcx, y: tcy });
  const p2 = intersectRectBorder(targetRect, { x: scx, y: scy });

  if (style === 'straight') {
    return {
      p1,
      p2,
      c1: null,
      c2: null,
      elbowPoints: null,
      pathD: `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`,
      midX: (p1.x + p2.x) / 2,
      midY: (p1.y + p2.y) / 2,
    };
  }

  if (style === 'orthogonal') {
    const verticalBias =
      (Math.abs(p1.ny) > 0 && Math.abs(p2.ny) > 0) ||
      Math.abs(p2.y - p1.y) >= Math.abs(p2.x - p1.x);
    if (verticalBias) {
      const elbowY = (p1.y + p2.y) / 2;
      return {
        p1,
        p2,
        c1: null,
        c2: null,
        elbowPoints: [
          { x: p1.x, y: elbowY },
          { x: p2.x, y: elbowY },
        ],
        pathD: `M ${p1.x} ${p1.y} V ${elbowY} H ${p2.x} V ${p2.y}`,
        midX: (p1.x + p2.x) / 2,
        midY: elbowY,
      };
    }
    const elbowX = (p1.x + p2.x) / 2;
    return {
      p1,
      p2,
      c1: null,
      c2: null,
      elbowPoints: [
        { x: elbowX, y: p1.y },
        { x: elbowX, y: p2.y },
      ],
      pathD: `M ${p1.x} ${p1.y} H ${elbowX} V ${p2.y} H ${p2.x}`,
      midX: elbowX,
      midY: (p1.y + p2.y) / 2,
    };
  }

  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const handle = Math.min(130, Math.max(24, dist * 0.42));
  const c1 = { x: p1.x + p1.nx * handle, y: p1.y + p1.ny * handle };
  const c2 = { x: p2.x + p2.nx * handle, y: p2.y + p2.ny * handle };
  const midX = 0.125 * p1.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p2.x;
  const midY = 0.125 * p1.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p2.y;

  return {
    p1,
    p2,
    c1,
    c2,
    elbowPoints: null,
    pathD: `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`,
    midX,
    midY,
  };
}

export function buildFrameProxyLinks(params: {
  nonCollapsedNodes: CanvasNode[];
  visibleNodeIds: Set<string>;
  visibleFrames: CanvasFrame[];
  edges: CanvasEdge[];
  getNodeHeight: (node: CanvasNode) => number;
}): {
  proxyLinks: FrameProxyLink[];
  externalLinkCounts: Map<string, number>;
} {
  const {
    nonCollapsedNodes,
    visibleNodeIds,
    visibleFrames,
    edges,
    getNodeHeight,
  } = params;

  const nonCollapsedMap = new Map<string, CanvasNode>();
  for (const n of nonCollapsedNodes) {
    nonCollapsedMap.set(n.id, n);
  }

  const collapsedVisible = visibleFrames
    .filter((f) => f.collapsed)
    .sort((a, b) => a.width * a.height - b.width * b.height);

  const externalLinkCounts = new Map<string, number>();
  if (collapsedVisible.length === 0) {
    return { proxyLinks: [], externalLinkCounts };
  }

  const resolveEndpoint = (nodeId: string): ProxyEndpoint | null => {
    const node = nonCollapsedMap.get(nodeId);
    if (!node) return null;

    if (visibleNodeIds.has(nodeId)) {
      const h = getNodeHeight(node);
      return {
        kind: 'node',
        id: node.id,
        key: `n:${node.id}`,
        rect: {
          x: node.x,
          y: node.y,
          width: node.width || 248,
          height: h,
        },
        label: node.title || 'Node',
        color: node.accentColor,
      };
    }

    for (const frame of collapsedVisible) {
      if (isNodeInsideFrame(node, frame)) {
        return {
          kind: 'frame',
          id: frame.id,
          key: `f:${frame.id}`,
          rect: {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: COLLAPSED_FRAME_HEIGHT,
          },
          label: frame.title || 'Grup Frame',
          color: frame.color,
          frame,
        };
      }
    }

    return null;
  };

  const grouped = new Map<
    string,
    {
      source: ProxyEndpoint;
      target: ProxyEndpoint;
      edges: CanvasEdge[];
    }
  >();

  for (const edge of edges) {
    // Skip edges whose both endpoints are already rendered as normal visible nodes
    if (visibleNodeIds.has(edge.sourceId) && visibleNodeIds.has(edge.targetId)) {
      continue;
    }

    const srcEp = resolveEndpoint(edge.sourceId);
    const tgtEp = resolveEndpoint(edge.targetId);
    if (!srcEp || !tgtEp) continue;

    // Skip edges completely internal to the same collapsed frame
    if (srcEp.kind === 'frame' && tgtEp.kind === 'frame' && srcEp.id === tgtEp.id) {
      continue;
    }

    // Must involve at least one collapsed frame endpoint
    if (srcEp.kind !== 'frame' && tgtEp.kind !== 'frame') {
      continue;
    }

    const pairKey =
      srcEp.key < tgtEp.key
        ? `${srcEp.key}::${tgtEp.key}`
        : `${tgtEp.key}::${srcEp.key}`;

    const existing = grouped.get(pairKey);
    if (existing) {
      existing.edges.push(edge);
    } else {
      grouped.set(pairKey, {
        source: srcEp,
        target: tgtEp,
        edges: [edge],
      });
    }
  }

  const proxyLinks: FrameProxyLink[] = [];
  for (const [key, item] of grouped.entries()) {
    const involvedFrameIds: string[] = [];
    const involvedFrameTitles: string[] = [];
    if (item.source.kind === 'frame') {
      involvedFrameIds.push(item.source.id);
      involvedFrameTitles.push(item.source.label);
      externalLinkCounts.set(
        item.source.id,
        (externalLinkCounts.get(item.source.id) ?? 0) + item.edges.length
      );
    }
    if (item.target.kind === 'frame' && item.target.id !== item.source.id) {
      involvedFrameIds.push(item.target.id);
      involvedFrameTitles.push(item.target.label);
      externalLinkCounts.set(
        item.target.id,
        (externalLinkCounts.get(item.target.id) ?? 0) + item.edges.length
      );
    }

    const uniqueColors = Array.from(
      new Set(item.edges.map((e) => e.color).filter(Boolean))
    );
    const fallbackFrameColor =
      item.source.frame?.color ?? item.target.frame?.color ?? '#2563EB';
    const color =
      uniqueColors.length === 1
        ? uniqueColors[0] ?? fallbackFrameColor
        : fallbackFrameColor;

    proxyLinks.push({
      key,
      edges: item.edges,
      source: item.source,
      target: item.target,
      color,
      style: item.edges[0]?.style ?? 'bezier',
      involvedFrameIds,
      involvedFrameTitles,
      count: item.edges.length,
    });
  }

  return { proxyLinks, externalLinkCounts };
}

export function computeFitBoundsForNodes(
  nodes: CanvasNode[],
  padding = { top: 68, right: 32, bottom: 32, left: 32 }
): { x: number; y: number; width: number; height: number } | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const h = estimateNodeHeight(n);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + (n.width || 248));
    maxY = Math.max(maxY, n.y + h);
  }
  return {
    x: Math.round(minX - padding.left),
    y: Math.round(minY - padding.top),
    width: Math.max(260, Math.round(maxX - minX + padding.left + padding.right)),
    height: Math.max(200, Math.round(maxY - minY + padding.top + padding.bottom)),
  };
}

function isPointInsideRect(
  px: number,
  py: number,
  rect: RectBox,
  pad = 0
): boolean {
  return (
    px >= rect.x - pad &&
    px <= rect.x + rect.width + pad &&
    py >= rect.y - pad &&
    py <= rect.y + rect.height + pad
  );
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

/**
 * Returns expanded frames that an edge passes across without owning either endpoint.
 * Used so unrelated frames never get sliced or click-blocked by transiting lines.
 */
export function getEdgeCrossingFrames(params: {
  sourceRect: RectBox;
  targetRect: RectBox;
  expandedFrames: CanvasFrame[];
  excludeFrameIds?: readonly string[];
  routeMargin?: number;
}): CanvasFrame[] {
  const {
    sourceRect,
    targetRect,
    expandedFrames,
    excludeFrameIds,
    routeMargin = 64,
  } = params;
  if (expandedFrames.length === 0) return [];

  const scx = sourceRect.x + sourceRect.width / 2;
  const scy = sourceRect.y + sourceRect.height / 2;
  const tcx = targetRect.x + targetRect.width / 2;
  const tcy = targetRect.y + targetRect.height / 2;

  const minX = Math.min(sourceRect.x, targetRect.x) - routeMargin;
  const minY = Math.min(sourceRect.y, targetRect.y) - routeMargin;
  const maxX =
    Math.max(sourceRect.x + sourceRect.width, targetRect.x + targetRect.width) +
    routeMargin;
  const maxY =
    Math.max(sourceRect.y + sourceRect.height, targetRect.y + targetRect.height) +
    routeMargin;
  const edgeBounds: RectBox = {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };

  const excluded = excludeFrameIds ? new Set(excludeFrameIds) : null;
  const crossing: CanvasFrame[] = [];

  for (const frame of expandedFrames) {
    if (frame.collapsed) continue;
    if (excluded?.has(frame.id)) continue;
    // Skip frames that own either endpoint
    if (isPointInsideRect(scx, scy, frame) || isPointInsideRect(tcx, tcy, frame)) {
      continue;
    }
    if (rectsOverlap(edgeBounds, frame)) {
      crossing.push(frame);
    }
  }

  return crossing;
}

/**
 * Picks a point along candidate polyline/bezier samples that lies outside `crossingFrames`,
 * falling back to the primary midpoint when all samples are inside crossing frames.
 */
export function pickEdgeActionAnchor(
  candidates: readonly { x: number; y: number }[],
  crossingFrames: readonly CanvasFrame[],
  pad = 12
): { x: number; y: number } {
  if (candidates.length === 0) return { x: 0, y: 0 };
  if (crossingFrames.length === 0) return candidates[0];
  for (const pt of candidates) {
    const blocked = crossingFrames.some((f) => isPointInsideRect(pt.x, pt.y, f, pad));
    if (!blocked) return pt;
  }
  return candidates[0];
}

export function clampTextNodeWidthInFrame(
  nodeX: number,
  desiredWidth: number,
  frame: CanvasFrame,
  marginX = FRAME_TEXT_MARGIN_X
): number {
  const maxRightWidth = Math.floor(frame.x + frame.width - marginX - nodeX);
  const maxFrameWidth = Math.max(100, Math.floor(frame.width - marginX * 2));
  return Math.max(100, Math.min(1400, desiredWidth, maxFrameWidth, Math.max(100, maxRightWidth)));
}

export interface AlignTextNodeInFrameOptions {
  prevFrame?: CanvasFrame;
  alignmentChanged?: boolean;
  marginX?: number;
  topInset?: number;
  marginBottom?: number;
}

export function alignTextNodeInFrame(
  node: Pick<
    CanvasNode,
    | 'x'
    | 'y'
    | 'width'
    | 'title'
    | 'body'
    | 'kind'
    | 'style'
    | 'symbols'
    | 'tags'
    | 'customAttributes'
    | 'media'
    | 'table'
    | 'timestampStamp'
  >,
  frame: CanvasFrame,
  options?: AlignTextNodeInFrameOptions
): { x: number; y: number; width: number } {
  const marginX = options?.marginX ?? FRAME_TEXT_MARGIN_X;
  const topInset = options?.topInset ?? FRAME_HEADER_CLEARANCE;
  const marginBottom = options?.marginBottom ?? FRAME_TEXT_MARGIN_BOTTOM;

  const maxBoxWidth = Math.max(100, Math.round(frame.width - marginX * 2));
  const rawWidth = node.width || 240;
  const width = Math.max(100, Math.min(rawWidth, maxBoxWidth));
  const estH = estimateNodeHeight(
    {
      ...node,
      width,
    } as CanvasNode,
    false
  );

  const align = node.style?.align || 'left';
  const minX = frame.x + marginX;
  const maxX = Math.max(minX, frame.x + frame.width - width - marginX);
  let targetX = node.x;

  if (options?.alignmentChanged) {
    if (align === 'center') {
      targetX = Math.round(frame.x + (frame.width - width) / 2);
    } else if (align === 'right') {
      targetX = maxX;
    } else {
      targetX = minX;
    }
  } else if (options?.prevFrame) {
    const prevFrame = options.prevFrame;
    const prevCenter = node.x + rawWidth / 2;
    const prevFrameCenter = prevFrame.x + prevFrame.width / 2;
    const prevRightGap = prevFrame.x + prevFrame.width - (node.x + rawWidth);
    const prevLeftGap = node.x - prevFrame.x;

    if (align === 'center' && Math.abs(prevCenter - prevFrameCenter) <= 28) {
      targetX = Math.round(frame.x + (frame.width - width) / 2);
    } else if (align === 'right' && prevRightGap <= marginX + 16) {
      targetX = maxX;
    } else if (frame.x !== prevFrame.x && prevLeftGap <= marginX + 16) {
      targetX = minX;
    } else {
      targetX = frame.x + (node.x - prevFrame.x);
    }
  }

  let x: number;
  if (width + marginX * 2 <= frame.width) {
    x = Math.round(Math.max(minX, Math.min(maxX, targetX)));
  } else {
    const minCenter = frame.x + marginX;
    const maxCenter = frame.x + frame.width - marginX;
    const clampedCenter = Math.max(minCenter, Math.min(maxCenter, targetX + width / 2));
    x = Math.round(clampedCenter - width / 2);
  }

  const effectiveTop = frame.height >= 90 ? frame.y + topInset : frame.y + 8;
  const effectiveBottomMargin = frame.height >= 90 ? marginBottom : 8;
  const availH = Math.max(28, frame.y + frame.height - effectiveBottomMargin - effectiveTop);
  const clampedBoxH = Math.min(estH, availH);
  const maxY = Math.max(effectiveTop, frame.y + frame.height - effectiveBottomMargin - clampedBoxH);

  let targetY = node.y;
  if (options?.prevFrame) {
    const prevFrame = options.prevFrame;
    const prevTop = prevFrame.height >= 90 ? prevFrame.y + topInset : prevFrame.y + 8;
    const prevBottomGap = prevFrame.y + prevFrame.height - (node.y + estH);
    if (frame.y !== prevFrame.y && Math.abs(node.y - prevTop) <= 14) {
      targetY = effectiveTop;
    } else if (frame.height !== prevFrame.height && prevBottomGap <= effectiveBottomMargin + 14) {
      targetY = maxY;
    } else {
      targetY = frame.y + (node.y - prevFrame.y);
    }
  }

  let y = Math.round(Math.max(effectiveTop, Math.min(maxY, targetY)));

  // Guarantee vertical center remains inside frame bounds for isNodeInsideFrame parity
  const cy = y + estH / 2;
  if (cy > frame.y + frame.height - 4) {
    y = Math.round(
      Math.max(
        frame.y + 4,
        Math.min(frame.y + frame.height - 4 - estH / 2, frame.y + frame.height / 2 - estH / 2)
      )
    );
  } else if (cy < frame.y + 4) {
    y = Math.round(frame.y + 4);
  }

  return { x, y, width };
}

export function clampTextNodeToFrame(
  node: Pick<
    CanvasNode,
    | 'x'
    | 'y'
    | 'width'
    | 'title'
    | 'body'
    | 'kind'
    | 'style'
    | 'symbols'
    | 'tags'
    | 'customAttributes'
    | 'media'
    | 'table'
    | 'timestampStamp'
  >,
  frame: CanvasFrame,
  minTopInset = FRAME_HEADER_CLEARANCE
): { x: number; y: number; width: number } {
  return alignTextNodeInFrame(node, frame, { topInset: minTopInset });
}

export function doRectsOverlap(
  a: RectBox,
  b: RectBox,
  gap = FRAME_NODE_GAP
): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

export function clampTextNodeWidthWithSiblings(
  node: CanvasNode,
  desiredWidth: number,
  frame: CanvasFrame,
  siblingNodes: readonly CanvasNode[],
  getHeight: (n: CanvasNode) => number = (n) => estimateNodeHeight(n),
  marginX = FRAME_TEXT_MARGIN_X,
  gap = FRAME_NODE_GAP
): number {
  let maxW = clampTextNodeWidthInFrame(node.x, desiredWidth, frame, marginX);
  const myH = getHeight({ ...node, width: maxW });
  for (const s of siblingNodes) {
    if (s.id === node.id) continue;
    const sH = getHeight(s);
    const verticalOverlap =
      node.y < s.y + sH + gap && node.y + myH + gap > s.y;
    if (verticalOverlap && s.x >= node.x + 40) {
      const limit = Math.max(100, Math.floor(s.x - gap - node.x));
      maxW = Math.min(maxW, limit);
    }
  }
  return Math.max(100, maxW);
}

export function snapTextDragToFrameNodes(params: {
  dragged: CanvasNode;
  candidateX: number;
  candidateY: number;
  frame: CanvasFrame;
  siblingNodes: readonly CanvasNode[];
  getHeight?: (n: CanvasNode) => number;
  snapThreshold?: number;
}): {
  x: number;
  y: number;
  width: number;
  guideX: number | null;
  guideY: number | null;
  overlaps: boolean;
} {
  const {
    dragged,
    candidateX,
    candidateY,
    frame,
    siblingNodes,
    getHeight = (n) => estimateNodeHeight(n),
    snapThreshold = 10,
  } = params;

  const baseClamped = alignTextNodeInFrame(
    { ...dragged, x: candidateX, y: candidateY },
    frame
  );
  const width = baseClamped.width;
  const myH = getHeight({ ...dragged, width });

  const minX = frame.x + FRAME_TEXT_MARGIN_X;
  const maxX = Math.max(minX, frame.x + frame.width - width - FRAME_TEXT_MARGIN_X);
  const effectiveTop = frame.height >= 90 ? frame.y + FRAME_HEADER_CLEARANCE : frame.y + 8;
  const effectiveBottom = frame.height >= 90 ? FRAME_TEXT_MARGIN_BOTTOM : 8;
  const availH = Math.max(28, frame.y + frame.height - effectiveBottom - effectiveTop);
  const maxY = Math.max(effectiveTop, frame.y + frame.height - effectiveBottom - Math.min(myH, availH));

  let snappedX = baseClamped.x;
  let guideX: number | null = null;
  let bestDx = snapThreshold + 1;

  for (const s of siblingNodes) {
    if (s.id === dragged.id) continue;
    const sw = s.width || 248;
    const xTargets: { x: number; guide: number }[] = [
      { x: s.x, guide: s.x },
      { x: Math.round(s.x + sw / 2 - width / 2), guide: Math.round(s.x + sw / 2) },
      { x: Math.round(s.x + sw - width), guide: Math.round(s.x + sw) },
    ];
    for (const t of xTargets) {
      if (t.x < minX || t.x > maxX) continue;
      const dist = Math.abs(baseClamped.x - t.x);
      if (dist < bestDx) {
        bestDx = dist;
        snappedX = t.x;
        guideX = t.guide;
      }
    }
  }

  let snappedY = baseClamped.y;
  let guideY: number | null = null;
  let bestDy = snapThreshold + 1;

  for (const s of siblingNodes) {
    if (s.id === dragged.id) continue;
    const sh = getHeight(s);
    const yTargets: { y: number; guide: number }[] = [
      { y: s.y, guide: s.y },
      { y: Math.round(s.y + sh / 2 - myH / 2), guide: Math.round(s.y + sh / 2) },
    ];
    for (const t of yTargets) {
      if (t.y < effectiveTop || t.y > maxY) continue;
      const dist = Math.abs(baseClamped.y - t.y);
      if (dist < bestDy) {
        bestDy = dist;
        snappedY = t.y;
        guideY = t.guide;
      }
    }
  }

  const candidateRect: RectBox = {
    x: snappedX,
    y: snappedY,
    width,
    height: myH,
  };
  const overlaps = siblingNodes.some((s) => {
    if (s.id === dragged.id) return false;
    return doRectsOverlap(candidateRect, {
      x: s.x,
      y: s.y,
      width: s.width || 248,
      height: getHeight(s),
    });
  });

  return {
    x: snappedX,
    y: snappedY,
    width,
    guideX,
    guideY,
    overlaps,
  };
}

export function resolveNonOverlappingTextSlotInFrame(params: {
  node: Pick<
    CanvasNode,
    | 'id'
    | 'x'
    | 'y'
    | 'width'
    | 'title'
    | 'body'
    | 'kind'
    | 'style'
    | 'symbols'
    | 'tags'
    | 'customAttributes'
    | 'media'
    | 'table'
    | 'timestampStamp'
  >;
  desiredX: number;
  desiredY: number;
  frame: CanvasFrame;
  siblingNodes: readonly CanvasNode[];
  anchorNode?: CanvasNode | null;
  preferAlignToAnchor?: boolean;
  allowFrameExpand?: boolean;
  getHeight?: (n: CanvasNode) => number;
  gap?: number;
}): {
  x: number;
  y: number;
  width: number;
  expandedFrameHeight?: number;
  resolved: boolean;
} {
  const {
    node,
    desiredX,
    desiredY,
    frame,
    siblingNodes,
    anchorNode = null,
    preferAlignToAnchor = false,
    allowFrameExpand = false,
    getHeight = (n) => estimateNodeHeight(n),
    gap = FRAME_NODE_GAP,
  } = params;

  const others = siblingNodes.filter((s) => s.id !== node.id);
  const maxBoxWidth = Math.max(100, Math.round(frame.width - FRAME_TEXT_MARGIN_X * 2));

  let targetWidth = Math.max(100, Math.min(node.width || 240, maxBoxWidth));
  if (preferAlignToAnchor && anchorNode) {
    targetWidth = Math.max(
      120,
      Math.min(340, anchorNode.width || 248, maxBoxWidth)
    );
  }

  const baseH = getHeight({ ...node, width: targetWidth } as CanvasNode);
  const minX = frame.x + FRAME_TEXT_MARGIN_X;
  const maxX = Math.max(minX, frame.x + frame.width - targetWidth - FRAME_TEXT_MARGIN_X);
  const effectiveTop = frame.height >= 90 ? frame.y + FRAME_HEADER_CLEARANCE : frame.y + 8;
  const effectiveBottom = frame.height >= 90 ? FRAME_TEXT_MARGIN_BOTTOM : 8;
  const maxY = frame.y + frame.height - effectiveBottom - baseH;

  const siblingRects = others.map((s) => ({
    node: s,
    rect: {
      x: s.x,
      y: s.y,
      width: s.width || 248,
      height: getHeight(s),
    } as RectBox,
  }));

  const isValidInFrame = (
    cx: number,
    cy: number,
    cw: number,
    ch: number,
    ignoreBottomBound = false
  ): boolean => {
    const localMaxX = Math.max(minX, frame.x + frame.width - cw - FRAME_TEXT_MARGIN_X);
    if (cx < minX || cx > localMaxX) return false;
    if (cy < effectiveTop) return false;
    if (!ignoreBottomBound && cy + ch > frame.y + frame.height - effectiveBottom) {
      return false;
    }
    const candidateRect: RectBox = { x: cx, y: cy, width: cw, height: ch };
    return !siblingRects.some((sr) => doRectsOverlap(candidateRect, sr.rect, gap));
  };

  const clampX = (rawX: number, cw: number) => {
    const localMaxX = Math.max(minX, frame.x + frame.width - cw - FRAME_TEXT_MARGIN_X);
    return Math.round(Math.max(minX, Math.min(localMaxX, rawX)));
  };

  const clampY = (rawY: number, ch: number) => {
    const localMaxY = Math.max(effectiveTop, frame.y + frame.height - effectiveBottom - ch);
    return Math.round(Math.max(effectiveTop, Math.min(localMaxY, rawY)));
  };

  const anchorX = anchorNode ? clampX(anchorNode.x, targetWidth) : clampX(desiredX, targetWidth);
  const candidates: { x: number; y: number; w: number; alignedBonus: number }[] = [];
  const seen = new Set<string>();
  const pushCandidate = (rx: number, ry: number, rw = targetWidth, alignedBonus = 0) => {
    const x = clampX(rx, rw);
    const y = Math.round(ry);
    const key = `${x}:${y}:${rw}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ x, y, w: rw, alignedBonus });
  };

  if (preferAlignToAnchor && anchorNode) {
    const aH = getHeight(anchorNode);
    const aW = anchorNode.width || 248;
    // 1. Aligned vertically below & above the anchor node (exact x alignment)
    pushCandidate(anchorX, anchorNode.y + aH + gap, targetWidth, 50);
    pushCandidate(anchorX, anchorNode.y - baseH - gap, targetWidth, 45);

    // 2. Aligned vertically below the lowest sibling in the frame with same x
    if (siblingRects.length > 0) {
      const maxBottom = Math.max(...siblingRects.map((s) => s.rect.y + s.rect.height));
      pushCandidate(anchorX, maxBottom + gap, targetWidth, 40);
    }

    // 3. Aligned side-by-side horizontally (same y as anchor)
    const rightSpaceW = frame.x + frame.width - FRAME_TEXT_MARGIN_X - (anchorNode.x + aW + gap);
    if (rightSpaceW >= 120) {
      const sideW = Math.min(targetWidth, Math.floor(rightSpaceW));
      pushCandidate(anchorNode.x + aW + gap, anchorNode.y, sideW, 30);
    }
    const leftSpaceW = anchorNode.x - gap - minX;
    if (leftSpaceW >= 120) {
      const sideW = Math.min(targetWidth, Math.floor(leftSpaceW));
      pushCandidate(anchorNode.x - gap - sideW, anchorNode.y, sideW, 25);
    }
  } else {
    // Preserve desired position first if valid & non-overlapping
    const clX = clampX(desiredX, targetWidth);
    const clY = clampY(desiredY, baseH);
    pushCandidate(clX, clY, targetWidth, 100);
  }

  // Generate sejajar candidates around all siblings (above, below, left, right)
  for (const sr of siblingRects) {
    const s = sr.rect;
    pushCandidate(s.x, s.y + s.height + gap, targetWidth, 25);
    pushCandidate(s.x, s.y - baseH - gap, targetWidth, 20);
    pushCandidate(desiredX, s.y + s.height + gap, targetWidth, 10);
    pushCandidate(desiredX, s.y - baseH - gap, targetWidth, 10);

    const sideRightW = frame.x + frame.width - FRAME_TEXT_MARGIN_X - (s.x + s.width + gap);
    if (sideRightW >= 110) {
      const w = Math.min(targetWidth, Math.floor(sideRightW));
      pushCandidate(s.x + s.width + gap, s.y, w, 15);
      pushCandidate(s.x + s.width + gap, desiredY, w, 5);
    }
    const sideLeftW = s.x - gap - minX;
    if (sideLeftW >= 110) {
      const w = Math.min(targetWidth, Math.floor(sideLeftW));
      pushCandidate(s.x - gap - w, s.y, w, 15);
      pushCandidate(s.x - gap - w, desiredY, w, 5);
    }
  }

  // Scan clean vertical steps along anchorX and left frame margin
  const xLanes = Array.from(
    new Set([
      anchorX,
      minX,
      maxX,
      clampX(desiredX, targetWidth),
      ...siblingRects.map((s) => clampX(s.rect.x, targetWidth)),
    ])
  );
  const yStops = Array.from(
    new Set([
      effectiveTop,
      ...siblingRects.map((s) => Math.round(s.rect.y)),
      ...siblingRects.map((s) => Math.round(s.rect.y + s.rect.height + gap)),
      ...siblingRects.map((s) => Math.round(s.rect.y - baseH - gap)),
    ])
  ).sort((a, b) => a - b);

  for (const lx of xLanes) {
    for (const ly of yStops) {
      pushCandidate(lx, ly, targetWidth, lx === anchorX ? 12 : 0);
    }
  }

  const valid = candidates.filter((c) => {
    const ch = c.w === targetWidth ? baseH : getHeight({ ...node, width: c.w } as CanvasNode);
    return isValidInFrame(c.x, c.y, c.w, ch, false);
  });

  if (valid.length > 0) {
    if (preferAlignToAnchor) {
      // Pick first valid candidate respecting anchor priority order
      const best = valid[0];
      return { x: best.x, y: best.y, width: best.w, resolved: true };
    }
    // For drag/edit resolution, pick closest valid slot to desired (x, y), breaking ties by alignment bonus
    valid.sort((a, b) => {
      const da = Math.hypot(a.x - desiredX, a.y - desiredY) - a.alignedBonus * 0.35;
      const db = Math.hypot(b.x - desiredX, b.y - desiredY) - b.alignedBonus * 0.35;
      return da - db;
    });
    const best = valid[0];
    return { x: best.x, y: best.y, width: best.w, resolved: true };
  }

  // If frame lacks vertical room and expansion is allowed, expand frame height cleanly below all nodes
  if (allowFrameExpand) {
    const maxBottom =
      siblingRects.length > 0
        ? Math.max(...siblingRects.map((s) => s.rect.y + s.rect.height))
        : effectiveTop - gap;
    const placeX = anchorNode ? anchorX : clampX(desiredX, targetWidth);
    const placeY = Math.round(Math.max(effectiveTop, maxBottom + gap));
    const neededFrameHeight = Math.max(
      frame.height,
      Math.ceil(placeY + baseH + effectiveBottom - frame.y)
    );
    return {
      x: placeX,
      y: placeY,
      width: targetWidth,
      expandedFrameHeight: neededFrameHeight,
      resolved: true,
    };
  }

  // Fallback: stay clamped at desired if no siblings, else signal unresolved so caller can revert or keep min frame bounds
  if (siblingRects.length === 0) {
    const aligned = alignTextNodeInFrame(
      { ...node, x: desiredX, y: desiredY, width: targetWidth },
      frame
    );
    return { x: aligned.x, y: aligned.y, width: aligned.width, resolved: true };
  }

  return {
    x: clampX(desiredX, targetWidth),
    y: Math.round(Math.max(effectiveTop, Math.min(Math.max(effectiveTop, maxY), desiredY))),
    width: targetWidth,
    resolved: false,
  };
}

export function snapNodeDragToSiblings(params: {
  dragged: CanvasNode;
  candidateX: number;
  candidateY: number;
  frame: CanvasFrame | null;
  frameSiblings: readonly CanvasNode[];
  allTextNodes: readonly CanvasNode[];
  getHeight?: (n: CanvasNode) => number;
  snapThreshold?: number;
  gap?: number;
}): {
  x: number;
  y: number;
  guideX: number | null;
  guideY: number | null;
  overlapsText: boolean;
} {
  const {
    dragged,
    candidateX,
    candidateY,
    frame,
    frameSiblings,
    allTextNodes,
    getHeight = (n) => estimateNodeHeight(n),
    snapThreshold = 10,
    gap = FRAME_NODE_GAP,
  } = params;

  const myW = dragged.width || 248;
  const myH = getHeight(dragged);

  // Snap candidates: frame siblings + nearby text nodes (prioritize alignment inside frame or close text nodes)
  const snapSources =
    frameSiblings.length > 0
      ? frameSiblings
      : allTextNodes.filter((t) => {
          if (t.id === dragged.id) return false;
          const th = getHeight(t);
          return (
            Math.abs(t.x - candidateX) <= 420 &&
            Math.abs(t.y - candidateY) <= 320 + th
          );
        });

  let snappedX = candidateX;
  let guideX: number | null = null;
  let bestDx = snapThreshold + 1;

  for (const s of snapSources) {
    if (s.id === dragged.id) continue;
    const sw = s.width || 248;
    const xTargets: { x: number; guide: number }[] = [
      { x: s.x, guide: s.x },
      { x: Math.round(s.x + sw / 2 - myW / 2), guide: Math.round(s.x + sw / 2) },
      { x: Math.round(s.x + sw - myW), guide: Math.round(s.x + sw) },
    ];
    for (const t of xTargets) {
      if (frame) {
        const minX = frame.x + 8;
        const maxX = Math.max(minX, frame.x + frame.width - myW - 8);
        if (t.x < minX || t.x > maxX) continue;
      }
      const dist = Math.abs(candidateX - t.x);
      if (dist < bestDx) {
        bestDx = dist;
        snappedX = t.x;
        guideX = t.guide;
      }
    }
  }

  let snappedY = candidateY;
  let guideY: number | null = null;
  let bestDy = snapThreshold + 1;

  for (const s of snapSources) {
    if (s.id === dragged.id) continue;
    const sh = getHeight(s);
    const yTargets: { y: number; guide: number }[] = [
      { y: s.y, guide: s.y },
      { y: Math.round(s.y + sh / 2 - myH / 2), guide: Math.round(s.y + sh / 2) },
    ];
    for (const t of yTargets) {
      if (frame) {
        const minY = frame.y + (frame.height >= 90 ? FRAME_HEADER_CLEARANCE : 8);
        const maxY = Math.max(minY, frame.y + frame.height - myH - 8);
        if (t.y < minY || t.y > maxY) continue;
      }
      const dist = Math.abs(candidateY - t.y);
      if (dist < bestDy) {
        bestDy = dist;
        snappedY = t.y;
        guideY = t.guide;
      }
    }
  }

  const candidateRect: RectBox = {
    x: snappedX,
    y: snappedY,
    width: myW,
    height: myH,
  };
  const overlapsText = allTextNodes.some((t) => {
    if (t.id === dragged.id) return false;
    return doRectsOverlap(
      candidateRect,
      {
        x: t.x,
        y: t.y,
        width: t.width || 240,
        height: getHeight(t),
      },
      gap
    );
  });

  return {
    x: snappedX,
    y: snappedY,
    guideX,
    guideY,
    overlapsText,
  };
}

export function resolveNonOverlappingNodeAgainstTexts(params: {
  node: CanvasNode;
  desiredX: number;
  desiredY: number;
  frame: CanvasFrame | null;
  allTextNodes: readonly CanvasNode[];
  frameSiblings?: readonly CanvasNode[];
  getHeight?: (n: CanvasNode) => number;
  gap?: number;
}): {
  x: number;
  y: number;
  resolved: boolean;
  realigned: boolean;
} {
  const {
    node,
    desiredX,
    desiredY,
    frame,
    allTextNodes,
    frameSiblings = [],
    getHeight = (n) => estimateNodeHeight(n),
    gap = FRAME_NODE_GAP,
  } = params;

  const myW = node.width || 248;
  const myH = getHeight(node);
  const textRects = allTextNodes
    .filter((t) => t.id !== node.id)
    .map((t) => ({
      node: t,
      rect: {
        x: t.x,
        y: t.y,
        width: t.width || 240,
        height: getHeight(t),
      } as RectBox,
    }));

  if (textRects.length === 0) {
    return { x: desiredX, y: desiredY, resolved: true, realigned: false };
  }

  const desiredRect: RectBox = { x: desiredX, y: desiredY, width: myW, height: myH };
  const collidesText = (rx: number, ry: number): boolean => {
    const r: RectBox = { x: rx, y: ry, width: myW, height: myH };
    return textRects.some((tr) => doRectsOverlap(r, tr.rect, gap));
  };

  if (!collidesText(desiredX, desiredY)) {
    return { x: desiredX, y: desiredY, resolved: true, realigned: false };
  }

  const otherFrameSiblings = frameSiblings
    .filter((s) => s.id !== node.id && s.kind !== 'text')
    .map((s) => ({
      x: s.x,
      y: s.y,
      width: s.width || 248,
      height: getHeight(s),
    }));

  const isInsideFrame = (rx: number, ry: number): boolean => {
    if (!frame) return true;
    const minX = frame.x + FRAME_TEXT_MARGIN_X;
    const maxX = frame.x + frame.width - myW - FRAME_TEXT_MARGIN_X;
    const minY = frame.y + (frame.height >= 90 ? FRAME_HEADER_CLEARANCE : 8);
    const maxY = frame.y + frame.height - myH - FRAME_TEXT_MARGIN_BOTTOM;
    if (maxX < minX || maxY < minY) {
      const cx = rx + myW / 2;
      const cy = ry + myH / 2;
      return (
        cx >= frame.x &&
        cx <= frame.x + frame.width &&
        cy >= frame.y &&
        cy <= frame.y + frame.height
      );
    }
    return rx >= minX && rx <= maxX && ry >= minY && ry <= maxY;
  };

  const isCleanCandidate = (rx: number, ry: number): boolean => {
    if (!isInsideFrame(rx, ry)) return false;
    if (collidesText(rx, ry)) return false;
    const r: RectBox = { x: rx, y: ry, width: myW, height: myH };
    return !otherFrameSiblings.some((sr) => doRectsOverlap(r, sr, gap));
  };

  const touchingTexts = textRects.filter((tr) => doRectsOverlap(desiredRect, tr.rect, gap));
  const candidates: { x: number; y: number }[] = [];
  const seen = new Set<string>();
  const push = (rx: number, ry: number) => {
    const x = Math.round(rx);
    const y = Math.round(ry);
    const key = `${x}:${y}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ x, y });
  };

  for (const tr of touchingTexts) {
    const t = tr.rect;
    // Sejajar above & below the overlapped Input Teks
    push(t.x, t.y - myH - gap);
    push(t.x, t.y + t.height + gap);
    push(desiredX, t.y - myH - gap);
    push(desiredX, t.y + t.height + gap);
    // Side-by-side left & right of the overlapped Input Teks
    push(t.x - myW - gap, t.y);
    push(t.x + t.width + gap, t.y);
    push(t.x - myW - gap, desiredY);
    push(t.x + t.width + gap, desiredY);
  }

  // Also scan clean stops inside frame if frame exists
  if (frame) {
    const minX = frame.x + FRAME_TEXT_MARGIN_X;
    const minY = frame.y + (frame.height >= 90 ? FRAME_HEADER_CLEARANCE : 8);
    const xLanes = [desiredX, minX, ...textRects.map((t) => t.rect.x)];
    const yStops = [
      minY,
      ...textRects.map((t) => t.rect.y - myH - gap),
      ...textRects.map((t) => t.rect.y + t.rect.height + gap),
    ];
    for (const lx of xLanes) {
      for (const ly of yStops) {
        push(lx, ly);
      }
    }
  }

  const valid = candidates.filter((c) => isCleanCandidate(c.x, c.y));
  if (valid.length > 0) {
    valid.sort(
      (a, b) =>
        Math.hypot(a.x - desiredX, a.y - desiredY) -
        Math.hypot(b.x - desiredX, b.y - desiredY)
    );
    return { x: valid[0].x, y: valid[0].y, resolved: true, realigned: true };
  }

  return { x: desiredX, y: desiredY, resolved: false, realigned: false };
}





