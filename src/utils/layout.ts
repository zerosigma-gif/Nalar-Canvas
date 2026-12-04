import {
  BoardDocument,
  CanvasEdge,
  CanvasFrame,
  CanvasNode,
  ConnectorStyle,
  TemplateId,
} from '../types/canvas';
import {
  alignTextNodeInFrame,
  isNodeInsideFrame,
  resolveNonOverlappingTextSlotInFrame,
} from './frameGrouping';
import { resolveBodyStyle } from './templates';
import {
  computeTimeframeGrid,
  groupTimeframeNodesChronologically,
} from './timeframe';

export function estimateNodeHeight(node: CanvasNode, hasChildren = false): number {
  if (node.kind === 'text') {
    const width = Math.max(80, node.width || 260);
    const innerW = Math.max(60, width - 20);
    const titleSize = Math.max(10, node.style.fontSize || 15);
    const charsPerLine = Math.max(10, Math.floor(innerW / (titleSize * 0.56)));
    const paragraphs = (node.title || 'Teks').split('\n');
    let lineCount = 0;
    for (const p of paragraphs) {
      lineCount += Math.max(1, Math.ceil(p.length / charsPerLine));
    }
    let h = 16 + lineCount * Math.ceil(titleSize * 1.4);
    if (node.symbols.length > 0) h += 20;
    return Math.max(36, h);
  }

  const width = Math.max(180, node.width || 248);
  const innerW = Math.max(120, width - 32);
  const titleSize = Math.max(11, node.style.fontSize || 15);
  const charsPerTitleLine = Math.max(12, Math.floor(innerW / (titleSize * 0.56)));
  const titleLines = Math.max(1, Math.ceil((node.title || 'Ide').length / charsPerTitleLine));

  // Outer border (2px) + top accent bar (4px) + vertical padding p-3.5 (28px) = 34px
  let h = 34 + titleLines * Math.ceil(titleSize * 1.375);

  if (node.symbols.length > 0) {
    h += 24;
  }

  if (node.body && node.body.trim().length > 0) {
    const bStyle = resolveBodyStyle(node);
    const bodySize = Math.max(10, bStyle.fontSize || 13);
    const charsPerBodyLine = Math.max(16, Math.floor(innerW / (bodySize * 0.54)));
    const paragraphs = node.body.split('\n');
    let bodyLines = 0;
    for (const p of paragraphs) {
      bodyLines += Math.max(1, Math.ceil(p.length / charsPerBodyLine));
    }
    h += 6 + bodyLines * Math.ceil(bodySize * 1.625);
  }

  if (node.media?.url) {
    h += 150;
  }

  if (node.table && node.table.columns.length > 0) {
    h += 74 + node.table.rows.length * 32;
  }

  if (node.tags && node.tags.length > 0) {
    const tagTextLen = node.tags.map((t) => `#${t}`).join(' · ').length;
    const charsPerTagLine = Math.max(20, Math.floor(innerW / 6.6));
    const tagLines = Math.max(1, Math.ceil(tagTextLen / charsPerTagLine));
    h += 18 + tagLines * 16;
  }

  if (node.customAttributes && node.customAttributes.length > 0) {
    h += 18 + node.customAttributes.length * 18;
  }

  if (node.timestampStamp || hasChildren) {
    h += 32;
  }

  return Math.max(54, h);
}

export function getConnectorStyleForTemplate(templateId: TemplateId): ConnectorStyle {
  switch (templateId) {
    case 'fishbone':
      return 'fishbone';
    case 'tree':
      return 'orthogonal';
    case 'star-bursting':
    case 'lotus-blossom':
    case 'timeframe':
      return 'straight';
    case 'mind-mapping':
    default:
      return 'bezier';
  }
}

interface HierarchyGraph {
  nodeMap: Map<string, CanvasNode>;
  childrenMap: Map<string, string[]>;
  roots: string[];
}

function compareVisualOrder(a: CanvasNode, b: CanvasNode): number {
  const bandA = Math.round(a.y / 80);
  const bandB = Math.round(b.y / 80);
  if (bandA !== bandB) return bandA - bandB;
  if (Math.abs(a.x - b.x) > 16) return a.x - b.x;
  return a.y - b.y;
}

function buildHierarchy(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  templateId: TemplateId,
  sortMode: 'vertical-kids' | 'horizontal-kids' = 'vertical-kids'
): HierarchyGraph {
  const nodeMap = new Map<string, CanvasNode>();
  for (const n of nodes) nodeMap.set(n.id, n);

  const parentOf = new Map<string, string>();
  for (const n of nodes) {
    if (n.parentId && n.parentId !== n.id && nodeMap.has(n.parentId)) {
      parentOf.set(n.id, n.parentId);
    }
  }

  // Infer missing parent relationships from edges (except fishbone where categories point into head)
  if (templateId !== 'fishbone') {
    for (const e of edges) {
      if (
        nodeMap.has(e.sourceId) &&
        nodeMap.has(e.targetId) &&
        e.sourceId !== e.targetId &&
        !parentOf.has(e.targetId) &&
        parentOf.get(e.sourceId) !== e.targetId
      ) {
        parentOf.set(e.targetId, e.sourceId);
      }
    }
  } else {
    const head = nodes.find((n) => n.kind === 'fishbone-head');
    for (const e of edges) {
      if (!nodeMap.has(e.sourceId) || !nodeMap.has(e.targetId) || e.sourceId === e.targetId) {
        continue;
      }
      if (head && e.targetId === head.id && !parentOf.has(e.sourceId)) {
        parentOf.set(e.sourceId, head.id);
      } else if (!parentOf.has(e.targetId) && e.targetId !== head?.id && parentOf.get(e.sourceId) !== e.targetId) {
        parentOf.set(e.targetId, e.sourceId);
      }
    }
  }

  // Break any accidental cycles
  const safeParentOf = new Map<string, string>();
  for (const [childId, pId] of parentOf.entries()) {
    const seen = new Set<string>([childId]);
    let curr: string | undefined = pId;
    let cycle = false;
    while (curr) {
      if (seen.has(curr)) {
        cycle = true;
        break;
      }
      seen.add(curr);
      curr = parentOf.get(curr);
    }
    if (!cycle) {
      safeParentOf.set(childId, pId);
    }
  }

  const childrenMap = new Map<string, string[]>();
  const roots: string[] = [];

  for (const n of nodes) {
    const pid = safeParentOf.get(n.id);
    if (!pid) {
      roots.push(n.id);
    } else {
      const list = childrenMap.get(pid) ?? [];
      list.push(n.id);
      childrenMap.set(pid, list);
    }
  }

  // Preserve visual spatial order among sibling children
  for (const [pid, kids] of childrenMap.entries()) {
    kids.sort((a, b) => {
      const na = nodeMap.get(a)!;
      const nb = nodeMap.get(b)!;
      if (sortMode === 'horizontal-kids') {
        if (Math.abs(na.x - nb.x) > 20) return na.x - nb.x;
        return na.y - nb.y;
      }
      if (Math.abs(na.y - nb.y) > 20) return na.y - nb.y;
      return na.x - nb.x;
    });
    childrenMap.set(pid, kids);
  }

  // Prioritize template core node if present; otherwise preserve user's visual reading order
  const isSpecialCore = (k: CanvasNode['kind']) =>
    (templateId === 'fishbone' && k === 'fishbone-head') ||
    (templateId === 'star-bursting' && k === 'star-center') ||
    (templateId === 'lotus-blossom' && k === 'lotus-core');

  roots.sort((a, b) => {
    const na = nodeMap.get(a)!;
    const nb = nodeMap.get(b)!;
    const ca = isSpecialCore(na.kind);
    const cb = isSpecialCore(nb.kind);
    if (ca && !cb) return -1;
    if (!ca && cb) return 1;
    return compareVisualOrder(na, nb);
  });

  return { nodeMap, childrenMap, roots };
}

function getVisibleNodesAndCollapsedMap(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  templateId: TemplateId
): {
  visibleNodes: CanvasNode[];
  hiddenByVisibleAncestor: Map<string, string[]>;
} {
  const rawGraph = buildHierarchy(nodes, edges, templateId);
  const hiddenIds = new Set<string>();
  const hiddenByVisibleAncestor = new Map<string, string[]>();

  const collectHidden = (collapsedRootId: string, pid: string) => {
    for (const kid of rawGraph.childrenMap.get(pid) ?? []) {
      if (!hiddenIds.has(kid)) {
        hiddenIds.add(kid);
        const list = hiddenByVisibleAncestor.get(collapsedRootId) ?? [];
        list.push(kid);
        hiddenByVisibleAncestor.set(collapsedRootId, list);
        collectHidden(collapsedRootId, kid);
      }
    }
  };

  for (const n of nodes) {
    if (n.collapsed && !hiddenIds.has(n.id)) {
      collectHidden(n.id, n.id);
    }
  }

  return {
    visibleNodes: nodes.filter((n) => !hiddenIds.has(n.id)),
    hiddenByVisibleAncestor,
  };
}

function computeNodesBoundingBox(
  nodes: CanvasNode[],
  positions?: Map<string, { x: number; y: number }>
): { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const pos = positions?.get(n.id);
    const x = pos ? pos.x : n.x;
    const y = pos ? pos.y : n.y;
    const h = estimateNodeHeight(n);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + (n.width || 248));
    maxY = Math.max(maxY, y + h);
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function shiftPositionsToAnchorCenter(
  nodes: CanvasNode[],
  positions: Map<string, { x: number; y: number }>,
  targetCenterX: number,
  targetCenterY: number
): void {
  const newBox = computeNodesBoundingBox(nodes, positions);
  if (!newBox) return;
  const newCenterX = (newBox.minX + newBox.maxX) / 2;
  const newCenterY = (newBox.minY + newBox.maxY) / 2;
  const dx = Math.round(targetCenterX - newCenterX);
  const dy = Math.round(targetCenterY - newCenterY);
  if (dx === 0 && dy === 0) return;
  for (const [id, pos] of positions.entries()) {
    positions.set(id, { x: pos.x + dx, y: pos.y + dy });
  }
}

interface ComponentLayoutBlock {
  rootId: string;
  origMinX: number;
  origMinY: number;
  origMaxX: number;
  origMaxY: number;
  width: number;
  height: number;
  localPositions: Map<string, { x: number; y: number }>;
}

function layoutHorizontalComponentLocal(
  rootId: string,
  graph: HierarchyGraph,
  allowBilateral: boolean
): ComponentLayoutBlock {
  const { nodeMap, childrenMap } = graph;
  const V_GAP = 26;
  const H_GAP = 64;

  const spanCache = new Map<string, number>();
  const getSpan = (id: string): number => {
    if (spanCache.has(id)) return spanCache.get(id)!;
    const node = nodeMap.get(id)!;
    const selfH = estimateNodeHeight(node);
    const kids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    if (kids.length === 0) {
      spanCache.set(id, selfH);
      return selfH;
    }
    let kidsTotal = 0;
    for (let i = 0; i < kids.length; i++) {
      kidsTotal += getSpan(kids[i]);
      if (i > 0) kidsTotal += V_GAP;
    }
    const span = Math.max(selfH, kidsTotal);
    spanCache.set(id, span);
    return span;
  };

  const rawPos = new Map<string, { x: number; y: number }>();

  const placeSubtree = (id: string, x: number, centerY: number, dir: 1 | -1) => {
    const node = nodeMap.get(id)!;
    const selfH = estimateNodeHeight(node);
    rawPos.set(id, { x: Math.round(x), y: Math.round(centerY - selfH / 2) });

    const kids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    if (kids.length === 0) return;

    let totalKidsSpan = 0;
    for (let i = 0; i < kids.length; i++) {
      totalKidsSpan += getSpan(kids[i]);
      if (i > 0) totalKidsSpan += V_GAP;
    }

    let cursorY = centerY - totalKidsSpan / 2;
    for (const kidId of kids) {
      const kidNode = nodeMap.get(kidId)!;
      const kidSpan = getSpan(kidId);
      const kidCenterY = cursorY + kidSpan / 2;
      const kidX = dir === 1 ? x + node.width + H_GAP : x - kidNode.width - H_GAP;
      placeSubtree(kidId, kidX, kidCenterY, dir);
      cursorY += kidSpan + V_GAP;
    }
  };

  const root = nodeMap.get(rootId)!;
  const rootH = estimateNodeHeight(root);
  const rootKids = root.collapsed ? [] : childrenMap.get(rootId) ?? [];

  if (allowBilateral && rootKids.length > 0) {
    const rootCenterX = root.x + root.width / 2;
    const existingLeft = rootKids.filter((kidId) => {
      const k = nodeMap.get(kidId)!;
      return k.x + k.width / 2 < rootCenterX - 36;
    });
    const existingRight = rootKids.filter((kidId) => {
      const k = nodeMap.get(kidId)!;
      return k.x + k.width / 2 >= rootCenterX - 36;
    });

    let rightKids: string[] = [];
    let leftKids: string[] = [];

    if (existingLeft.length > 0 && existingRight.length > 0) {
      // Preserve user's explicit left/right hemisphere assignment
      leftKids = existingLeft;
      rightKids = existingRight;
    } else if (existingLeft.length === rootKids.length) {
      // All placed to the left -> keep flowing left cleanly
      leftKids = existingLeft;
    } else if (rootKids.length >= 4) {
      // Symmetrical split only when there are >= 4 primary branches
      const half = Math.ceil(rootKids.length / 2);
      rightKids = rootKids.slice(0, half);
      leftKids = rootKids.slice(half);
    } else {
      // Small 1..3 branch cluster: keep flowing cleanly left-to-right without splitting opposite
      rightKids = rootKids;
    }

    const rootX = -root.width / 2;
    rawPos.set(rootId, { x: Math.round(rootX), y: Math.round(-rootH / 2) });

    const placeSide = (sideIds: string[], dir: 1 | -1) => {
      if (sideIds.length === 0) return;
      let totalSpan = 0;
      for (let i = 0; i < sideIds.length; i++) {
        totalSpan += getSpan(sideIds[i]);
        if (i > 0) totalSpan += V_GAP * 1.15;
      }
      let cy = -totalSpan / 2;
      for (const kidId of sideIds) {
        const kidNode = nodeMap.get(kidId)!;
        const span = getSpan(kidId);
        const kx =
          dir === 1
            ? rootX + root.width + H_GAP + 12
            : rootX - kidNode.width - H_GAP - 12;
        placeSubtree(kidId, kx, cy + span / 2, dir);
        cy += span + V_GAP * 1.15;
      }
    };

    placeSide(rightKids, 1);
    placeSide(leftKids, -1);
  } else {
    placeSubtree(rootId, 0, 0, 1);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let origMinX = Infinity;
  let origMinY = Infinity;
  let origMaxX = -Infinity;
  let origMaxY = -Infinity;

  for (const [id, pos] of rawPos.entries()) {
    const n = nodeMap.get(id)!;
    const h = estimateNodeHeight(n);
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + n.width);
    maxY = Math.max(maxY, pos.y + h);

    origMinX = Math.min(origMinX, n.x);
    origMinY = Math.min(origMinY, n.y);
    origMaxX = Math.max(origMaxX, n.x + n.width);
    origMaxY = Math.max(origMaxY, n.y + h);
  }

  const localPositions = new Map<string, { x: number; y: number }>();
  for (const [id, pos] of rawPos.entries()) {
    localPositions.set(id, {
      x: Math.round(pos.x - minX),
      y: Math.round(pos.y - minY),
    });
  }

  return {
    rootId,
    origMinX,
    origMinY,
    origMaxX,
    origMaxY,
    width: Math.max(180, Math.round(maxX - minX)),
    height: Math.max(88, Math.round(maxY - minY)),
    localPositions,
  };
}

function packComponentsIntoGrid(
  blocks: ComponentLayoutBlock[],
  maxRowWidth: number | null,
  origBox: { width: number; height: number } | null
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (blocks.length === 0) return positions;

  const H_GAP = 36;
  const V_GAP = 32;

  // Determine natural grid row budget
  let effectiveMaxRowW: number;
  if (maxRowWidth !== null) {
    effectiveMaxRowW = maxRowWidth;
  } else if (blocks.length <= 3 && origBox) {
    // Respect whether user arranged a small set of nodes vertically vs horizontally
    const sumWidths = blocks.reduce((acc, b) => acc + b.width, 0) + (blocks.length - 1) * H_GAP;
    if (origBox.height > origBox.width * 1.2) {
      effectiveMaxRowW = Math.max(...blocks.map((b) => b.width)); // 1 per row (vertical column)
    } else {
      effectiveMaxRowW = sumWidths + 10; // single clean horizontal row
    }
  } else {
    const avgW = blocks.reduce((acc, b) => acc + b.width, 0) / blocks.length;
    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(blocks.length))));
    effectiveMaxRowW = Math.round(cols * (avgW + H_GAP));
  }

  const rows: ComponentLayoutBlock[][] = [];
  let currentRow: ComponentLayoutBlock[] = [];
  let currentRowW = 0;

  for (const block of blocks) {
    const nextW =
      currentRow.length === 0 ? block.width : currentRowW + H_GAP + block.width;
    if (currentRow.length > 0 && nextW > effectiveMaxRowW) {
      rows.push(currentRow);
      currentRow = [block];
      currentRowW = block.width;
    } else {
      currentRow.push(block);
      currentRowW = nextW;
    }
  }
  if (currentRow.length > 0) rows.push(currentRow);

  let cursorY = 0;
  for (const row of rows) {
    const rowMaxH = Math.max(...row.map((b) => b.height));
    let cursorX = 0;
    for (const block of row) {
      // Vertically center shorter blocks within the row for visual harmony
      const offsetY = Math.round((rowMaxH - block.height) / 2);
      for (const [nid, lpos] of block.localPositions.entries()) {
        positions.set(nid, {
          x: Math.round(cursorX + lpos.x),
          y: Math.round(cursorY + offsetY + lpos.y),
        });
      }
      cursorX += block.width + H_GAP;
    }
    cursorY += rowMaxH + V_GAP;
  }

  return positions;
}

function layoutMindMapping(
  graph: HierarchyGraph,
  visibleNodes: CanvasNode[],
  options: { allowBilateral?: boolean; maxRowWidth?: number | null; preserveAnchorCenter?: boolean } = {}
): Map<string, { x: number; y: number }> {
  const { roots } = graph;
  if (roots.length === 0) return new Map();

  const origBox = computeNodesBoundingBox(visibleNodes);
  const allowBilateral =
    options.allowBilateral !== undefined ? options.allowBilateral : roots.length === 1;

  const blocks = roots.map((rId, idx) =>
    layoutHorizontalComponentLocal(rId, graph, allowBilateral && idx === 0)
  );

  const positions = packComponentsIntoGrid(
    blocks,
    options.maxRowWidth ?? null,
    origBox
  );

  if (options.preserveAnchorCenter !== false && origBox) {
    shiftPositionsToAnchorCenter(
      visibleNodes,
      positions,
      (origBox.minX + origBox.maxX) / 2,
      (origBox.minY + origBox.maxY) / 2
    );
  }

  return positions;
}

function layoutTreeDiagram(
  graph: HierarchyGraph,
  visibleNodes: CanvasNode[],
  options: { preserveAnchorCenter?: boolean } = {}
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const { nodeMap, childrenMap, roots } = graph;
  if (roots.length === 0) return positions;

  const origBox = computeNodesBoundingBox(visibleNodes);
  const H_GAP = 40;
  const V_GAP = 76;

  const widthCache = new Map<string, number>();
  const getSubtreeWidth = (id: string): number => {
    if (widthCache.has(id)) return widthCache.get(id)!;
    const node = nodeMap.get(id)!;
    const kids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    if (kids.length === 0) {
      widthCache.set(id, node.width);
      return node.width;
    }
    let kidsW = 0;
    for (let i = 0; i < kids.length; i++) {
      kidsW += getSubtreeWidth(kids[i]);
      if (i > 0) kidsW += H_GAP;
    }
    const total = Math.max(node.width, kidsW);
    widthCache.set(id, total);
    return total;
  };

  const levelHeights = new Map<number, number>();
  const collectLevels = (id: string, depth: number) => {
    const node = nodeMap.get(id)!;
    const h = estimateNodeHeight(node);
    levelHeights.set(depth, Math.max(levelHeights.get(depth) ?? 0, h));
    const kids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    for (const k of kids) collectLevels(k, depth + 1);
  };
  for (const r of roots) collectLevels(r, 0);

  const levelY = new Map<number, number>();
  let accY = 0;
  const maxDepth = Math.max(0, ...Array.from(levelHeights.keys()));
  for (let d = 0; d <= maxDepth; d++) {
    levelY.set(d, accY);
    accY += (levelHeights.get(d) ?? 120) + V_GAP;
  }

  const placeTree = (id: string, centerX: number, depth: number) => {
    const node = nodeMap.get(id)!;
    const y = levelY.get(depth) ?? 0;
    positions.set(id, {
      x: Math.round(centerX - node.width / 2),
      y: Math.round(y),
    });

    const kids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    if (kids.length === 0) return;

    let kidsW = 0;
    for (let i = 0; i < kids.length; i++) {
      kidsW += getSubtreeWidth(kids[i]);
      if (i > 0) kidsW += H_GAP;
    }

    let cursorX = centerX - kidsW / 2;
    for (const kidId of kids) {
      const kw = getSubtreeWidth(kidId);
      placeTree(kidId, cursorX + kw / 2, depth + 1);
      cursorX += kw + H_GAP;
    }
  };

  let totalRootsW = 0;
  for (let i = 0; i < roots.length; i++) {
    totalRootsW += getSubtreeWidth(roots[i]);
    if (i > 0) totalRootsW += H_GAP * 1.5;
  }

  let rx = -totalRootsW / 2;
  for (const rId of roots) {
    const rw = getSubtreeWidth(rId);
    placeTree(rId, rx + rw / 2, 0);
    rx += rw + H_GAP * 1.5;
  }

  if (options.preserveAnchorCenter !== false && origBox) {
    shiftPositionsToAnchorCenter(
      visibleNodes,
      positions,
      (origBox.minX + origBox.maxX) / 2,
      (origBox.minY + origBox.maxY) / 2
    );
  }

  return positions;
}

function layoutFishbone(graph: HierarchyGraph): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const { nodeMap, childrenMap, roots } = graph;
  if (roots.length === 0) return positions;

  const headId =
    roots.find((id) => nodeMap.get(id)?.kind === 'fishbone-head') ?? roots[0];
  const head = nodeMap.get(headId)!;
  const headKids = head.collapsed ? [] : childrenMap.get(headId) ?? [];
  const headH = estimateNodeHeight(head, headKids.length > 0);
  const headX = 600;
  const headY = -Math.round(headH / 2);
  positions.set(headId, { x: Math.round(headX), y: Math.round(headY) });

  interface FishboneSubtree {
    id: string;
    node: CanvasNode;
    nodeH: number;
    width: number;
    height: number;
    children: FishboneSubtree[];
  }

  const SUB_H_GAP = 42;
  const SUB_V_GAP = 20;
  const CAT_SUB_V_GAP = 24;
  const visitedInBranch = new Set<string>([headId]);

  const buildSubtree = (id: string): FishboneSubtree | null => {
    if (visitedInBranch.has(id)) return null;
    const node = nodeMap.get(id);
    if (!node) return null;
    visitedInBranch.add(id);
    const rawKids = node.collapsed ? [] : childrenMap.get(id) ?? [];
    const children = rawKids
      .map((kidId) => buildSubtree(kidId))
      .filter((x): x is FishboneSubtree => x !== null);
    const nodeH = estimateNodeHeight(node, rawKids.length > 0);
    if (children.length === 0) {
      return { id, node, nodeH, width: node.width, height: nodeH, children: [] };
    }
    const maxChildW = Math.max(...children.map((c) => c.width));
    const totalKidsH =
      children.reduce((acc, c) => acc + c.height, 0) +
      Math.max(0, children.length - 1) * SUB_V_GAP;
    return {
      id,
      node,
      nodeH,
      width: node.width + SUB_H_GAP + maxChildW,
      height: Math.max(nodeH, totalKidsH),
      children,
    };
  };

  const placeSubtree = (tree: FishboneSubtree, rightX: number, topY: number) => {
    const nodeX = Math.round(rightX - tree.node.width);
    const nodeY = Math.round(topY + (tree.height - tree.nodeH) / 2);
    positions.set(tree.id, { x: nodeX, y: nodeY });

    if (tree.children.length === 0) return;
    const kidsRightX = nodeX - SUB_H_GAP;
    const totalKidsH =
      tree.children.reduce((acc, c) => acc + c.height, 0) +
      Math.max(0, tree.children.length - 1) * SUB_V_GAP;
    let cursorY = topY + (tree.height - totalKidsH) / 2;
    for (const kid of tree.children) {
      placeSubtree(kid, kidsRightX, cursorY);
      cursorY += kid.height + SUB_V_GAP;
    }
  };

  interface CategoryBranch {
    cat: CanvasNode;
    catH: number;
    subTrees: FishboneSubtree[];
    totalSubH: number;
    maxSubTreeW: number;
  }

  const getBranchMetrics = (catId: string): CategoryBranch | null => {
    if (visitedInBranch.has(catId)) return null;
    const cat = nodeMap.get(catId);
    if (!cat) return null;
    visitedInBranch.add(catId);
    const rawSubIds = cat.collapsed ? [] : childrenMap.get(catId) ?? [];
    const catH = estimateNodeHeight(cat, rawSubIds.length > 0);
    const subTrees = rawSubIds
      .map((sid) => buildSubtree(sid))
      .filter((x): x is FishboneSubtree => x !== null);
    const totalSubH =
      subTrees.length === 0
        ? 0
        : subTrees.reduce((acc, s) => acc + s.height, 0) +
          Math.max(0, subTrees.length - 1) * CAT_SUB_V_GAP;
    const maxSubTreeW =
      subTrees.length === 0 ? 0 : Math.max(...subTrees.map((s) => s.width));
    return { cat, catH, subTrees, totalSubH, maxSubTreeW };
  };

  const topCategories: CategoryBranch[] = [];
  const bottomCategories: CategoryBranch[] = [];

  headKids.forEach((catId, idx) => {
    const metrics = getBranchMetrics(catId);
    if (!metrics) return;
    const isTop =
      metrics.cat.meta?.ribDirection === 'top'
        ? true
        : metrics.cat.meta?.ribDirection === 'bottom'
        ? false
        : idx % 2 === 0;
    if (isTop) {
      topCategories.push(metrics);
    } else {
      bottomCategories.push(metrics);
    }
  });

  const SPINE_HALF_GAP = Math.max(105, Math.round(headH / 2) + 45);
  const maxTopSubH = topCategories.reduce((m, c) => Math.max(m, c.totalSubH), 0);
  const maxBottomSubH = bottomCategories.reduce((m, c) => Math.max(m, c.totalSubH), 0);

  const topBandBottomY = -(
    SPINE_HALF_GAP + (maxTopSubH > 0 ? maxTopSubH + 64 : 88)
  );
  const bottomBandTopY =
    SPINE_HALF_GAP + (maxBottomSubH > 0 ? maxBottomSubH + 64 : 88);

  let maxDiagramBottomY = Math.max(headY + headH, bottomBandTopY + 120);

  const placeRibColumn = (list: CategoryBranch[], isTop: boolean) => {
    let rightEdgeCursor = headX - 180;
    const COL_GAP = 84;

    for (const m of list) {
      const catCenterOffset = m.cat.width / 2;
      const ribHorizontalSwing = Math.min(115, Math.round(catCenterOffset + 24));
      // Sub-causes anchor at onRibX - 44; worst-case leftmost x relative to baseCatX:
      // onRibX >= catCenterX, so min subRightX >= baseCatX + cat.width/2 - 44.
      // Reserve full left extent so neighboring category column never overlaps subtrees.
      const leftProtrusion =
        m.maxSubTreeW > 0
          ? Math.max(0, m.maxSubTreeW - Math.max(0, catCenterOffset - 44))
          : 0;
      const baseCatX = rightEdgeCursor - m.cat.width;
      const catY = isTop ? topBandBottomY - m.catH : bottomBandTopY;

      positions.set(m.cat.id, { x: Math.round(baseCatX), y: Math.round(catY) });
      maxDiagramBottomY = Math.max(maxDiagramBottomY, catY + m.catH);

      const catCenterX = baseCatX + catCenterOffset;
      const startY = isTop ? catY + m.catH : catY;
      const joinX = Math.min(headX - 36, catCenterX + ribHorizontalSwing);

      let colMinX = baseCatX;
      if (m.subTrees.length > 0) {
        const subBandTopStart = isTop
          ? startY + 28
          : startY - 28;
        let subCursorY = subBandTopStart;

        for (const subTree of m.subTrees) {
          const stTopY = isTop ? subCursorY : subCursorY - subTree.height;
          const stCenterY = stTopY + subTree.height / 2;
          const denom = 0 - startY;
          const t =
            Math.abs(denom) > 4
              ? Math.max(0.08, Math.min(0.92, (stCenterY - startY) / denom))
              : 0.5;
          const onRibX = catCenterX + t * (joinX - catCenterX);
          const subRightX = Math.round(onRibX - 42);

          placeSubtree(subTree, subRightX, stTopY);
          colMinX = Math.min(colMinX, subRightX - subTree.width);
          maxDiagramBottomY = Math.max(maxDiagramBottomY, stTopY + subTree.height);

          subCursorY = isTop
            ? stTopY + subTree.height + CAT_SUB_V_GAP
            : stTopY - CAT_SUB_V_GAP;
        }
      }

      colMinX = Math.min(colMinX, baseCatX - leftProtrusion);
      rightEdgeCursor = colMinX - COL_GAP;
    }
  };

  placeRibColumn([...topCategories].reverse(), true);
  placeRibColumn([...bottomCategories].reverse(), false);

  const extraRoots = roots.filter((id) => id !== headId);
  if (extraRoots.length > 0) {
    const extraBlocks = extraRoots.map((rId) =>
      layoutHorizontalComponentLocal(rId, graph, false)
    );
    const extraPos = packComponentsIntoGrid(extraBlocks, 960, null);
    const extraTopY = maxDiagramBottomY + 84;
    for (const [id, p] of extraPos.entries()) {
      positions.set(id, { x: Math.round(p.x - 420), y: Math.round(p.y + extraTopY) });
    }
  }

  return positions;
}

function layoutStarBursting(graph: HierarchyGraph): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const { nodeMap, childrenMap, roots } = graph;
  if (roots.length === 0) return positions;

  const centerId = roots[0];
  const center = nodeMap.get(centerId)!;
  const centerH = estimateNodeHeight(center);
  positions.set(centerId, {
    x: Math.round(-center.width / 2),
    y: Math.round(-centerH / 2),
  });

  const spokes = center.collapsed ? [] : childrenMap.get(centerId) ?? [];
  const count = spokes.length;
  const radiusX = Math.max(410, count * 68);
  const radiusY = Math.max(290, count * 48);

  spokes.forEach((spokeId, i) => {
    const spoke = nodeMap.get(spokeId)!;
    const spokeH = estimateNodeHeight(spoke);
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, count);
    const sx = Math.cos(angle) * radiusX - spoke.width / 2;
    const sy = Math.sin(angle) * radiusY - spokeH / 2;
    positions.set(spokeId, { x: Math.round(sx), y: Math.round(sy) });

    const subQuestions = spoke.collapsed ? [] : childrenMap.get(spokeId) ?? [];
    const subCount = subQuestions.length;
    subQuestions.forEach((subId, j) => {
      const sub = nodeMap.get(subId)!;
      const subH = estimateNodeHeight(sub);
      const spread = subCount > 1 ? (j - (subCount - 1) / 2) * 0.36 : 0;
      const subAngle = angle + spread;
      const subRadiusX = radiusX + 320;
      const subRadiusY = radiusY + 220;
      positions.set(subId, {
        x: Math.round(Math.cos(subAngle) * subRadiusX - sub.width / 2),
        y: Math.round(Math.sin(subAngle) * subRadiusY - subH / 2),
      });
    });
  });

  if (roots.length > 1) {
    let extraX = -400;
    for (let i = 1; i < roots.length; i++) {
      const r = nodeMap.get(roots[i])!;
      positions.set(r.id, { x: Math.round(extraX), y: Math.round(radiusY + 260) });
      extraX += r.width + 40;
    }
  }

  return positions;
}

function layoutLotusBlossom(graph: HierarchyGraph): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const { nodeMap, childrenMap, roots } = graph;
  if (roots.length === 0) return positions;

  const coreId = roots[0];
  const core = nodeMap.get(coreId)!;
  const coreH = estimateNodeHeight(core);
  positions.set(coreId, {
    x: Math.round(-core.width / 2),
    y: Math.round(-coreH / 2),
  });

  const slots: { dx: number; dy: number; dirX: number; dirY: number }[] = [
    { dx: -370, dy: -260, dirX: -1, dirY: -1 },
    { dx: 0, dy: -280, dirX: 0, dirY: -1 },
    { dx: 370, dy: -260, dirX: 1, dirY: -1 },
    { dx: -400, dy: 0, dirX: -1, dirY: 0 },
    { dx: 400, dy: 0, dirX: 1, dirY: 0 },
    { dx: -370, dy: 260, dirX: -1, dirY: 1 },
    { dx: 0, dy: 280, dirX: 0, dirY: 1 },
    { dx: 370, dy: 260, dirX: 1, dirY: 1 },
  ];

  const themes = core.collapsed ? [] : childrenMap.get(coreId) ?? [];

  themes.forEach((themeId, idx) => {
    const theme = nodeMap.get(themeId)!;
    const themeH = estimateNodeHeight(theme);

    let centerX = 0;
    let centerY = 0;
    let outX = 0;
    let outY = 0;

    if (idx < slots.length) {
      centerX = slots[idx].dx;
      centerY = slots[idx].dy;
      outX = slots[idx].dirX;
      outY = slots[idx].dirY;
    } else {
      const extraAngle = ((idx - slots.length) * Math.PI) / 4;
      centerX = Math.cos(extraAngle) * 620;
      centerY = Math.sin(extraAngle) * 440;
      outX = Math.cos(extraAngle);
      outY = Math.sin(extraAngle);
    }

    positions.set(themeId, {
      x: Math.round(centerX - theme.width / 2),
      y: Math.round(centerY - themeH / 2),
    });

    const petals = theme.collapsed ? [] : childrenMap.get(themeId) ?? [];
    petals.forEach((petalId, pIdx) => {
      const petal = nodeMap.get(petalId)!;
      const petalH = estimateNodeHeight(petal);
      const stepX = outX !== 0 ? outX * (theme.width + 65) : (pIdx - (petals.length - 1) / 2) * (petal.width + 32);
      const stepY =
        outY !== 0
          ? outY * (150 + pIdx * (petalH + 24))
          : (pIdx - (petals.length - 1) / 2) * (petalH + 28);

      positions.set(petalId, {
        x: Math.round(centerX + stepX - petal.width / 2),
        y: Math.round(centerY + stepY - petalH / 2),
      });
    });
  });

  if (roots.length > 1) {
    let extraX = -420;
    for (let i = 1; i < roots.length; i++) {
      const r = nodeMap.get(roots[i])!;
      positions.set(r.id, { x: Math.round(extraX), y: 560 });
      extraX += r.width + 40;
    }
  }

  return positions;
}

function layoutSubsetByTemplate(
  subsetNodes: CanvasNode[],
  subsetEdges: CanvasEdge[],
  activeTemplate: TemplateId,
  options: { insideFrame?: boolean; frameInnerWidth?: number } = {}
): Map<string, { x: number; y: number }> {
  if (subsetNodes.length === 0) return new Map();

  const { visibleNodes, hiddenByVisibleAncestor } = getVisibleNodesAndCollapsedMap(
    subsetNodes,
    subsetEdges,
    activeTemplate
  );
  const sortMode = activeTemplate === 'tree' ? 'horizontal-kids' : 'vertical-kids';
  const graph = buildHierarchy(visibleNodes, subsetEdges, activeTemplate, sortMode);

  let visiblePositions: Map<string, { x: number; y: number }>;
  if (options.insideFrame) {
    if (activeTemplate === 'tree') {
      visiblePositions = layoutTreeDiagram(graph, visibleNodes, {
        preserveAnchorCenter: false,
      });
    } else {
      visiblePositions = layoutMindMapping(graph, visibleNodes, {
        allowBilateral: false,
        maxRowWidth: Math.max(540, options.frameInnerWidth ?? 640),
        preserveAnchorCenter: false,
      });
    }
  } else {
    switch (activeTemplate) {
      case 'fishbone':
        visiblePositions = layoutFishbone(graph);
        break;
      case 'tree':
        visiblePositions = layoutTreeDiagram(graph, visibleNodes, {
          preserveAnchorCenter: true,
        });
        break;
      case 'star-bursting':
        visiblePositions = layoutStarBursting(graph);
        break;
      case 'lotus-blossom':
        visiblePositions = layoutLotusBlossom(graph);
        break;
      case 'timeframe':
        visiblePositions = computeTimeframeGrid(visibleNodes).nodePositions;
        break;
      case 'mind-mapping':
      default:
        visiblePositions = layoutMindMapping(graph, visibleNodes, {
          preserveAnchorCenter: true,
        });
        break;
    }
  }

  // Keep collapsed descendants aligned relative to their collapsed parent
  const finalPositions = new Map(visiblePositions);
  const visibleMap = new Map(visibleNodes.map((n) => [n.id, n]));
  const fullMap = new Map(subsetNodes.map((n) => [n.id, n]));
  for (const [parentId, hiddenIds] of hiddenByVisibleAncestor.entries()) {
    const parentOrig = visibleMap.get(parentId);
    const parentNext = visiblePositions.get(parentId);
    if (!parentOrig || !parentNext) continue;
    const dx = parentNext.x - parentOrig.x;
    const dy = parentNext.y - parentOrig.y;
    for (const hid of hiddenIds) {
      const hNode = fullMap.get(hid);
      if (hNode) {
        finalPositions.set(hid, {
          x: Math.round(hNode.x + dx),
          y: Math.round(hNode.y + dy),
        });
      }
    }
  }

  return finalPositions;
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  gap = 28
): boolean {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

export function organizeBoardByTemplate(
  doc: BoardDocument,
  targetTemplateId?: TemplateId,
  onlyFrameId?: string
): BoardDocument {
  const activeTemplate = targetTemplateId ?? doc.templateId;
  const connectorStyle = getConnectorStyleForTemplate(activeTemplate);
  const frames = (doc.frames ?? []).map((f) => ({ ...f }));

  // Ensure Fishbone semantic roles exist when switching/organizing a board into Fishbone
  let workingNodes = doc.nodes;
  if (activeTemplate === 'fishbone' && doc.nodes.length > 0 && !onlyFrameId) {
    const hasHead = doc.nodes.some((n) => n.kind === 'fishbone-head');
    if (!hasHead) {
      const rawGraph = buildHierarchy(doc.nodes, doc.edges, 'fishbone');
      const headId = rawGraph.roots[0];
      const catIds = new Set(rawGraph.childrenMap.get(headId) ?? []);
      let catIdx = 0;
      workingNodes = doc.nodes.map((n) => {
        if (n.id === headId) {
          return { ...n, kind: 'fishbone-head' as const };
        }
        if (catIds.has(n.id)) {
          const dir =
            n.meta?.ribDirection ?? (catIdx++ % 2 === 0 ? 'top' : 'bottom');
          return {
            ...n,
            kind: 'fishbone-cat' as const,
            meta: { ...n.meta, ribDirection: dir },
          };
        }
        return n;
      });
    }
  } else if (activeTemplate !== 'fishbone' && targetTemplateId) {
    workingNodes = doc.nodes.map((n) =>
      n.kind === 'fishbone-head' || n.kind === 'fishbone-cat'
        ? { ...n, kind: 'topic' as const }
        : n
    );
  }

  const connectedEdgeNodeIds = new Set<string>();
  for (const e of doc.edges) {
    connectedEdgeNodeIds.add(e.sourceId);
    connectedEdgeNodeIds.add(e.targetId);
  }
  const isFreeformTextNode = (n: CanvasNode) =>
    n.kind === 'text' && !n.parentId && !connectedEdgeNodeIds.has(n.id);

  // No frames on board -> clean, non-scrambling template layout with anchor preservation
  if (frames.length === 0) {
    const structuralNodes = workingNodes.filter((n) => !isFreeformTextNode(n));
    const positions = layoutSubsetByTemplate(structuralNodes, doc.edges, activeTemplate);
    const nextNodes = workingNodes.map((n) => {
      const pos = positions.get(n.id);
      return pos ? { ...n, x: pos.x, y: pos.y } : n;
    });
    const nextEdges = doc.edges.map((e) => ({
      ...e,
      style: connectorStyle,
    }));
    return {
      ...doc,
      templateId: activeTemplate,
      nodes: nextNodes,
      edges: nextEdges,
      frames: [],
      updatedAt: Date.now(),
    };
  }

  // Assign each node to at most ONE smallest-area enclosing Frame (handles nested Frames cleanly)
  const frameById = new Map<string, CanvasFrame>(frames.map((f) => [f.id, f]));
  const directNodesByFrame = new Map<string, CanvasNode[]>();
  for (const f of frames) directNodesByFrame.set(f.id, []);
  const ungroupedNodes: CanvasNode[] = [];

  for (const n of workingNodes) {
    const enclosing = frames.filter((f) => isNodeInsideFrame(n, f));
    if (enclosing.length === 0) {
      ungroupedNodes.push(n);
    } else {
      enclosing.sort((a, b) => a.width * a.height - b.width * b.height);
      directNodesByFrame.get(enclosing[0].id)!.push(n);
    }
  }

  // Determine Frame parent-child nesting (smallest enclosing frame of a frame's center)
  const parentFrameOf = new Map<string, string>();
  const childFramesByParent = new Map<string, string[]>();
  for (const f of frames) childFramesByParent.set(f.id, []);

  for (const child of frames) {
    const cx = child.x + child.width / 2;
    const cy = child.y + child.height / 2;
    const candidates = frames.filter(
      (p) =>
        p.id !== child.id &&
        cx >= p.x &&
        cx <= p.x + p.width &&
        cy >= p.y &&
        cy <= p.y + p.height &&
        p.width * p.height > child.width * child.height
    );
    if (candidates.length > 0) {
      candidates.sort((a, b) => a.width * a.height - b.width * b.height);
      const pid = candidates[0].id;
      parentFrameOf.set(child.id, pid);
      childFramesByParent.get(pid)!.push(child.id);
    }
  }

  const nodePositions = new Map<string, { x: number; y: number }>();
  const nodeWidths = new Map<string, number>();
  for (const n of workingNodes) {
    nodePositions.set(n.id, { x: n.x, y: n.y });
  }

  // Recursive helper to shift a frame AND all its nested frames/nodes rigidly
  const shiftFrameSubtree = (fid: string, dx: number, dy: number) => {
    if (dx === 0 && dy === 0) return;
    const f = frameById.get(fid)!;
    f.x += dx;
    f.y += dy;
    for (const n of directNodesByFrame.get(fid) ?? []) {
      const p = nodePositions.get(n.id)!;
      nodePositions.set(n.id, { x: p.x + dx, y: p.y + dy });
    }
    for (const childId of childFramesByParent.get(fid) ?? []) {
      shiftFrameSubtree(childId, dx, dy);
    }
  };

  // Bottom-up post-order traversal so child frames finish before parent frames
  const postOrder: string[] = [];
  const visitedFrames = new Set<string>();
  const visitFrame = (fid: string) => {
    if (visitedFrames.has(fid)) return;
    visitedFrames.add(fid);
    for (const childId of childFramesByParent.get(fid) ?? []) {
      visitFrame(childId);
    }
    postOrder.push(fid);
  };
  for (const f of frames) visitFrame(f.id);

  const FRAME_HEADER_H = 44;
  const PAD_X = 28;
  const PAD_TOP = 24;
  const PAD_BOTTOM = 28;

  const targetFrameIds = onlyFrameId ? new Set([onlyFrameId]) : null;

  for (const fid of postOrder) {
    if (targetFrameIds && !targetFrameIds.has(fid)) continue;

    const frame = frameById.get(fid)!;
    const directNodes = directNodesByFrame.get(fid) ?? [];
    const childIds = childFramesByParent.get(fid) ?? [];

    if (directNodes.length === 0 && childIds.length === 0) {
      continue;
    }

    let contentMaxX = frame.x + PAD_X;
    let contentMaxY = frame.y + FRAME_HEADER_H + PAD_TOP;

    if (directNodes.length > 0) {
      const structuralDirectNodes = directNodes.filter((n) => !isFreeformTextNode(n));
      const freeformDirectTexts = directNodes.filter((n) => isFreeformTextNode(n));

      if (structuralDirectNodes.length > 0) {
        const directIdSet = new Set(structuralDirectNodes.map((n) => n.id));
        const directEdges = doc.edges.filter(
          (e) => directIdSet.has(e.sourceId) && directIdSet.has(e.targetId)
        );
        const localPos = layoutSubsetByTemplate(
          structuralDirectNodes,
          directEdges,
          activeTemplate,
          {
            insideFrame: true,
            frameInnerWidth: Math.max(540, frame.width - PAD_X * 2),
          }
        );

        const localBox = computeNodesBoundingBox(structuralDirectNodes, localPos);
        if (localBox) {
          const originX = frame.x + PAD_X - localBox.minX;
          const originY = frame.y + FRAME_HEADER_H + PAD_TOP - localBox.minY;
          for (const n of structuralDirectNodes) {
            const lp = localPos.get(n.id);
            if (lp) {
              const nx = Math.round(originX + lp.x);
              const ny = Math.round(originY + lp.y);
              nodePositions.set(n.id, { x: nx, y: ny });
              contentMaxX = Math.max(contentMaxX, nx + (n.width || 248));
              contentMaxY = Math.max(contentMaxY, ny + estimateNodeHeight(n));
            }
          }
        }
      }

      // Preserve user's chosen position for freeform text inside frame while ensuring frame encloses it
      for (const ft of freeformDirectTexts) {
        const p = nodePositions.get(ft.id) ?? { x: ft.x, y: ft.y };
        contentMaxX = Math.max(contentMaxX, p.x + (ft.width || 260));
        contentMaxY = Math.max(contentMaxY, p.y + estimateNodeHeight(ft));
      }
    }

    // Ensure child frames inside this parent frame sit cleanly without overlapping directNodes
    if (childIds.length > 0) {
      const directRect =
        directNodes.length > 0
          ? {
              x: frame.x + PAD_X,
              y: frame.y + FRAME_HEADER_H + PAD_TOP,
              width: Math.max(0, contentMaxX - (frame.x + PAD_X)),
              height: Math.max(0, contentMaxY - (frame.y + FRAME_HEADER_H + PAD_TOP)),
            }
          : null;

      let childCursorX = directRect ? directRect.x + directRect.width + 32 : frame.x + PAD_X;
      const childTopY = frame.y + FRAME_HEADER_H + PAD_TOP;

      for (const cid of childIds) {
        const cf = frameById.get(cid)!;
        const overlapsDirect =
          directRect !== null &&
          rectsOverlap(directRect, cf, 24);
        const outOfParentLeftOrTop =
          cf.x < frame.x + PAD_X || cf.y < childTopY;

        if (overlapsDirect || outOfParentLeftOrTop) {
          const targetX = overlapsDirect ? childCursorX : Math.max(cf.x, frame.x + PAD_X);
          const targetY = overlapsDirect ? childTopY : Math.max(cf.y, childTopY);
          shiftFrameSubtree(cid, Math.round(targetX - cf.x), Math.round(targetY - cf.y));
          childCursorX = cf.x + cf.width + 28;
        }
        contentMaxX = Math.max(contentMaxX, cf.x + cf.width);
        contentMaxY = Math.max(contentMaxY, cf.y + cf.height);
      }
    }

    // Fit frame neatly around its tidied contents
    frame.width = Math.max(300, Math.round(contentMaxX - frame.x + PAD_X));
    frame.height = Math.max(220, Math.round(contentMaxY - frame.y + PAD_BOTTOM));

    // Align freeform text nodes inside the finalized frame without overlapping structural cards or sibling texts
    const placedSiblings: CanvasNode[] = directNodes
      .filter((n) => !isFreeformTextNode(n))
      .map((n) => {
        const p = nodePositions.get(n.id) ?? { x: n.x, y: n.y };
        return { ...n, x: p.x, y: p.y };
      });
    const orderedFreeformTexts = directNodes
      .filter((n) => isFreeformTextNode(n))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    for (const ft of orderedFreeformTexts) {
      const p = nodePositions.get(ft.id) ?? { x: ft.x, y: ft.y };
      const aligned = alignTextNodeInFrame({ ...ft, x: p.x, y: p.y }, frame);
      const slot = resolveNonOverlappingTextSlotInFrame({
        node: { ...ft, x: aligned.x, y: aligned.y, width: aligned.width },
        desiredX: aligned.x,
        desiredY: aligned.y,
        frame,
        siblingNodes: placedSiblings,
        anchorNode: placedSiblings[0] ?? null,
        preferAlignToAnchor: false,
        allowFrameExpand: true,
      });
      if (slot.expandedFrameHeight) {
        frame.height = Math.max(frame.height, slot.expandedFrameHeight);
      }
      nodePositions.set(ft.id, { x: slot.x, y: slot.y });
      nodeWidths.set(ft.id, slot.width);
      placedSiblings.push({ ...ft, x: slot.x, y: slot.y, width: slot.width });
    }
  }

  // If tidying the whole board, tidy ungrouped structural nodes cleanly without overlapping any Frame
  const structuralUngrouped = ungroupedNodes.filter((n) => !isFreeformTextNode(n));
  if (!onlyFrameId && structuralUngrouped.length > 0) {
    const ungroupedIdSet = new Set(structuralUngrouped.map((n) => n.id));
    const ungroupedEdges = doc.edges.filter(
      (e) => ungroupedIdSet.has(e.sourceId) && ungroupedIdSet.has(e.targetId)
    );

    const uPos = layoutSubsetByTemplate(structuralUngrouped, ungroupedEdges, activeTemplate);
    for (const [nid, p] of uPos.entries()) {
      nodePositions.set(nid, p);
    }

    // Avoid colliding with any top-level Frame (choose shortest clean non-overlapping shift)
    const topLevelFrames = frames
      .filter((f) => !parentFrameOf.has(f.id))
      .map((f) => (f.collapsed ? { ...f, height: 42 } : f));
    const uBox = computeNodesBoundingBox(structuralUngrouped, nodePositions);
    if (uBox && topLevelFrames.length > 0) {
      const uRect = {
        x: uBox.minX,
        y: uBox.minY,
        width: uBox.width,
        height: uBox.height,
      };
      const colliding = topLevelFrames.filter((f) => rectsOverlap(uRect, f, 48));
      if (colliding.length > 0) {
        const unionMinX = Math.min(...topLevelFrames.map((f) => f.x));
        const unionMaxX = Math.max(...topLevelFrames.map((f) => f.x + f.width));
        const unionMinY = Math.min(...topLevelFrames.map((f) => f.y));
        const unionMaxY = Math.max(...topLevelFrames.map((f) => f.y + f.height));

        const candidates: { dx: number; dy: number }[] = [
          { dx: Math.round(unionMaxX + 64 - uBox.minX), dy: 0 },
          { dx: Math.round(unionMinX - 64 - uBox.maxX), dy: 0 },
          { dx: 0, dy: Math.round(unionMaxY + 64 - uBox.minY) },
          { dx: 0, dy: Math.round(unionMinY - 64 - uBox.maxY) },
        ];

        const valid = candidates.filter((c) => {
          const testRect = { ...uRect, x: uRect.x + c.dx, y: uRect.y + c.dy };
          return !topLevelFrames.some((f) => rectsOverlap(testRect, f, 40));
        });

        let best = candidates[0];
        if (valid.length > 0) {
          valid.sort((a, b) => Math.abs(a.dx) + Math.abs(a.dy) - (Math.abs(b.dx) + Math.abs(b.dy)));
          best = valid[0];
        } else {
          best = candidates[2];
        }

        for (const n of structuralUngrouped) {
          const p = nodePositions.get(n.id)!;
          nodePositions.set(n.id, { x: p.x + best.dx, y: p.y + best.dy });
        }
      }
    }
  }

  const nextNodes = workingNodes.map((n) => {
    const pos = nodePositions.get(n.id);
    const width = nodeWidths.get(n.id);
    if (!pos && width === undefined) return n;
    return {
      ...n,
      ...(pos ? { x: pos.x, y: pos.y } : {}),
      ...(width !== undefined ? { width } : {}),
    };
  });

  const nextEdges = doc.edges.map((e) => ({
    ...e,
    style: connectorStyle,
  }));

  return {
    ...doc,
    templateId: activeTemplate,
    nodes: nextNodes,
    edges: nextEdges,
    frames,
    updatedAt: Date.now(),
  };
}

export function buildPresentationOrder(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  templateId: TemplateId
): CanvasNode[] {
  if (nodes.length === 0) return [];

  // Filter out collapsed descendants so presentation follows visible nodes
  const rawChildren = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.parentId) {
      const list = rawChildren.get(n.parentId) ?? [];
      list.push(n.id);
      rawChildren.set(n.parentId, list);
    }
  }
  const hiddenIds = new Set<string>();
  const hideSubtree = (pid: string) => {
    for (const k of rawChildren.get(pid) ?? []) {
      if (!hiddenIds.has(k)) {
        hiddenIds.add(k);
        hideSubtree(k);
      }
    }
  };
  for (const n of nodes) {
    if (n.collapsed) hideSubtree(n.id);
  }

  const rawVisibleNodes = nodes.filter((n) => !hiddenIds.has(n.id));
  const nonTextNodes = rawVisibleNodes.filter((n) => n.kind !== 'text');
  const visibleNodes = nonTextNodes.length > 0 ? nonTextNodes : rawVisibleNodes;
  if (templateId === 'timeframe') {
    const report = groupTimeframeNodesChronologically(visibleNodes);
    const chronological: CanvasNode[] = [];
    for (const month of report.months) {
      for (const day of month.days) {
        for (const item of day.items) {
          chronological.push(item.node);
        }
      }
    }
    return [...chronological, ...report.unscheduled];
  }

  const graph = buildHierarchy(visibleNodes, edges, templateId);
  const visited = new Set<string>();
  const ordered: CanvasNode[] = [];

  const sortIds = (ids: string[]) =>
    [...ids].sort((a, b) => {
      const na = graph.nodeMap.get(a);
      const nb = graph.nodeMap.get(b);
      if (!na || !nb) return 0;
      if (Math.abs(na.y - nb.y) > 24) return na.y - nb.y;
      return na.x - nb.x;
    });

  const walk = (id: string) => {
    if (visited.has(id)) return;
    const node = graph.nodeMap.get(id);
    if (!node) return;
    visited.add(id);
    ordered.push(node);
    const kids = sortIds(graph.childrenMap.get(id) ?? []);
    for (const kid of kids) {
      walk(kid);
    }
  };

  for (const rootId of sortIds(graph.roots)) {
    walk(rootId);
  }

  for (const n of visibleNodes) {
    if (!visited.has(n.id)) {
      walk(n.id);
    }
  }

  return ordered;
}
