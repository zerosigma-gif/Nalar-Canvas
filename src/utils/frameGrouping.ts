import {
  CanvasEdge,
  CanvasFrame,
  CanvasNode,
  ConnectorStyle,
} from '../types/canvas';
import { estimateNodeHeight } from './layout';

export const COLLAPSED_FRAME_HEIGHT = 42;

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

