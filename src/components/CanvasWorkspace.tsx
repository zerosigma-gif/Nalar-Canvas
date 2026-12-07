import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  CanvasEdge,
  CanvasFrame,
  CanvasNode,
  CollaboratorPresence,
  InteractionTool,
  NodeTextTarget,
  TemplateId,
} from '../types/canvas';
import { CanvasFrameBox } from './CanvasFrameBox';
import { CanvasNodeCard } from './CanvasNodeCard';
import {
  buildFrameProxyLinks,
  clampTextNodeWidthWithSiblings,
  computeProxyConnectorGeometry,
  findEnclosingFrame,
  getEdgeCrossingFrames,
  getGroupedNodesInFrame,
  getVisibleFrames,
  isNodeInsideFrame,
  pickEdgeActionAnchor,
  resolveNonOverlappingNodeAgainstTexts,
  resolveNonOverlappingTextSlotInFrame,
  snapNodeDragToSiblings,
  snapTextDragToFrameNodes,
} from '../utils/frameGrouping';
import { estimateNodeHeight } from '../utils/layout';
import { ActiveTextSelection } from '../utils/richText';
import { computeTimeframeGrid } from '../utils/timeframe';

interface CanvasWorkspaceProps {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  frames: CanvasFrame[];
  templateId: TemplateId;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  selectedFrameId: string | null;
  connectSourceId: string | null;
  autoEditNodeId?: string | null;
  isPresenting?: boolean;
  tool: InteractionTool;
  darkMode: boolean;
  pan: { x: number; y: number };
  zoom: number;
  peers: CollaboratorPresence[];
  clientId: string;
  onChangePanZoom: (pan: { x: number; y: number }, zoom: number) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onSelectFrame: (frameId: string | null) => void;
  onFocusTextTarget?: (nodeId: string, target: NodeTextTarget) => void;
  onTextSelectionChange?: (selection: ActiveTextSelection | null) => void;
  onClearAutoEdit?: () => void;
  onMoveNode: (nodeId: string, x: number, y: number, commit?: boolean) => void;
  onResizeNode?: (nodeId: string, width: number, commit?: boolean) => void;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>) => void;
  onMoveFrame: (
    frameId: string,
    x: number,
    y: number,
    nodeMoves: { id: string; x: number; y: number }[],
    commit?: boolean
  ) => void;
  onResizeFrame: (frameId: string, width: number, height: number, commit?: boolean) => void;
  onUpdateFrame: (frameId: string, patch: Partial<CanvasFrame>, recordHistory?: boolean) => void;
  onFitFrameToNodes: (frameId: string) => void;
  onOrganizeFrame?: (frameId: string) => void;
  onDeleteFrame: (frameId: string) => void;
  onSpawnChild: (parentId: string) => void;
  onConnectClick: (nodeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onOpenMediaModal: (nodeId: string) => void;
  onTextOutsideFrameAttempt?: (reason?: 'outside' | 'overlap' | 'realigned') => void;
  onCursorMove: (worldPos: { x: number; y: number } | null) => void;
}

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  nodes,
  edges,
  frames,
  templateId,
  selectedNodeId,
  selectedEdgeId,
  selectedFrameId,
  connectSourceId,
  autoEditNodeId = null,
  isPresenting = false,
  tool,
  darkMode,
  pan,
  zoom,
  peers,
  clientId,
  onChangePanZoom,
  onSelectNode,
  onSelectEdge,
  onSelectFrame,
  onFocusTextTarget,
  onTextSelectionChange,
  onClearAutoEdit,
  onMoveNode,
  onResizeNode,
  onUpdateNode,
  onMoveFrame,
  onResizeFrame,
  onUpdateFrame,
  onFitFrameToNodes,
  onOrganizeFrame,
  onDeleteFrame,
  onSpawnChild,
  onConnectClick,
  onDeleteEdge,
  onOpenMediaModal,
  onTextOutsideFrameAttempt,
  onCursorMove,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [hoveredDeleteEdgeId, setHoveredDeleteEdgeId] = useState<string | null>(null);
  const [hoveredProxyKey, setHoveredProxyKey] = useState<string | null>(null);
  const [dropTargetFrameId, setDropTargetFrameId] = useState<string | null>(null);
  const [textDragWarning, setTextDragWarning] = useState<{
    nodeId: string;
    message: string;
  } | null>(null);
  const [textAlignGuides, setTextAlignGuides] = useState<{
    frame: CanvasFrame | null;
    guideX: number | null;
    guideY: number | null;
    spanX?: number;
    spanY?: number;
  } | null>(null);
  const [isDraggingCanvas, setIsDraggingCanvas] = useState(false);

  const dragRef = useRef<
    | {
        mode: 'pan';
        startX: number;
        startY: number;
        origPanX: number;
        origPanY: number;
      }
    | {
        mode: 'node';
        nodeId: string;
        startX: number;
        startY: number;
        origNodeX: number;
        origNodeY: number;
      }
    | {
        mode: 'frame';
        frameId: string;
        startX: number;
        startY: number;
        origFrameX: number;
        origFrameY: number;
        groupedNodes: { id: string; origX: number; origY: number }[];
      }
    | {
        mode: 'node-resize';
        nodeId: string;
        startX: number;
        origW: number;
      }
    | {
        mode: 'frame-resize';
        frameId: string;
        startX: number;
        startY: number;
        origW: number;
        origH: number;
      }
    | null
  >(null);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    initialDist: number;
    initialZoom: number;
    worldCenter: { x: number; y: number };
  } | null>(null);

  // Track keyboard Space for temporary pan
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const canInteractWithEdges =
    !isPresenting && !isDraggingCanvas && tool !== 'pan' && !spacePressed;

  React.useEffect(() => {
    if (!canInteractWithEdges) {
      setHoveredEdgeId(null);
      setHoveredDeleteEdgeId(null);
    }
  }, [canInteractWithEdges]);

  // Compute collapsed subtrees and collapsed frames so hidden contents do not render
  const { nonCollapsedNodes, visibleNodes, childCounts } = useMemo(() => {
    const childrenByParent = new Map<string, string[]>();
    for (const n of nodes) {
      if (n.parentId) {
        const arr = childrenByParent.get(n.parentId) ?? [];
        arr.push(n.id);
        childrenByParent.set(n.parentId, arr);
      }
    }

    const hiddenIds = new Set<string>();
    const markHidden = (parentId: string) => {
      const kids = childrenByParent.get(parentId) ?? [];
      for (const k of kids) {
        if (!hiddenIds.has(k)) {
          hiddenIds.add(k);
          markHidden(k);
        }
      }
    };

    for (const n of nodes) {
      if (n.collapsed) {
        markHidden(n.id);
      }
    }

    const counts = new Map<string, number>();
    for (const [pid, kids] of childrenByParent.entries()) {
      counts.set(pid, kids.length);
    }

    const nonCollapsedNodes = nodes.filter((n) => !hiddenIds.has(n.id));
    const collapsedFramesList = frames.filter((f) => f.collapsed);
    const visibleNodes =
      collapsedFramesList.length > 0
        ? nonCollapsedNodes.filter(
            (n) => !collapsedFramesList.some((f) => isNodeInsideFrame(n, f))
          )
        : nonCollapsedNodes;

    return {
      nonCollapsedNodes,
      visibleNodes,
      childCounts: counts,
    };
  }, [frames, nodes]);

  const visibleNodeMap = useMemo(() => {
    const m = new Map<string, CanvasNode>();
    for (const n of visibleNodes) m.set(n.id, n);
    return m;
  }, [visibleNodes]);

  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});
  const handleMeasureNodeHeight = useCallback((nodeId: string, height: number) => {
    setMeasuredHeights((prev) => (prev[nodeId] === height ? prev : { ...prev, [nodeId]: height }));
  }, []);

  const getNodeHeight = useCallback(
    (node: CanvasNode) =>
      measuredHeights[node.id] ??
      estimateNodeHeight(node, (childCounts.get(node.id) ?? 0) > 0),
    [childCounts, measuredHeights]
  );

  const toWorldCoords = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const offsetX = rect ? clientX - rect.left : clientX;
      const offsetY = rect ? clientY - rect.top : clientY;
      return {
        x: (offsetX - pan.x) / zoom,
        y: (offsetY - pan.y) / zoom,
      };
    },
    [pan.x, pan.y, zoom]
  );

  const handleWheel = (e: React.WheelEvent) => {
    // Ctrl/Meta + Wheel OR standard wheel zooms smoothly centered on cursor
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = containerRef.current?.getBoundingClientRect();
        const cx = rect ? e.clientX - rect.left : e.clientX;
        const cy = rect ? e.clientY - rect.top : e.clientY;
        const factor = e.deltaY < 0 ? 1.09 : 0.92;
        const nextZoom = Math.min(2.5, Math.max(0.25, zoom * factor));
        const scaleChange = nextZoom / zoom;
        onChangePanZoom(
          {
            x: cx - (cx - pan.x) * scaleChange,
            y: cy - (cy - pan.y) * scaleChange,
          },
          nextZoom
        );
      } else {
        // Trackpad / mouse pan
        onChangePanZoom(
          {
            x: pan.x - e.deltaX,
            y: pan.y - e.deltaY,
          },
          zoom
        );
      }
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePointersRef.current.size === 2) {
        const pts = Array.from(activePointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        pinchRef.current = {
          initialDist: Math.max(10, dist),
          initialZoom: zoom,
          worldCenter: toWorldCoords(midX, midY),
        };
        dragRef.current = null;
        return;
      }
    }

    const isMiddle = e.button === 1;
    if (tool === 'pan' || spacePressed || isMiddle) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
      return;
    }

    if (e.button === 0) {
      if (!isPresenting) {
        onSelectNode(null);
        onSelectEdge(null);
        onSelectFrame(null);
      }
      // Allow dragging empty canvas to pan smoothly
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
    }
  };

  const handleStartNodeDrag = useCallback(
    (e: React.PointerEvent, nodeId: string) => {
      if (isPresenting) return;
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) return;
      containerRef.current?.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'node',
        nodeId,
        startX: e.clientX,
        startY: e.clientY,
        origNodeX: node.x,
        origNodeY: node.y,
      };
    },
    [isPresenting, nodes]
  );

  const handleStartNodeResizeWidth = useCallback(
    (e: React.PointerEvent, nodeId: string) => {
      if (isPresenting || !onResizeNode) return;
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) return;
      containerRef.current?.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'node-resize',
        nodeId,
        startX: e.clientX,
        origW: node.width || 260,
      };
    },
    [isPresenting, nodes, onResizeNode]
  );

  const handleStartFrameDrag = useCallback(
    (e: React.PointerEvent, frameId: string) => {
      if (isPresenting) return;
      const frame = frames.find((f) => f.id === frameId);
      if (!frame) return;
      const grouped = getGroupedNodesInFrame(frame, nodes).map((n) => ({
        id: n.id,
        origX: n.x,
        origY: n.y,
      }));
      containerRef.current?.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'frame',
        frameId,
        startX: e.clientX,
        startY: e.clientY,
        origFrameX: frame.x,
        origFrameY: frame.y,
        groupedNodes: grouped,
      };
    },
    [frames, isPresenting, nodes]
  );

  const handleStartFrameResize = useCallback(
    (e: React.PointerEvent, frameId: string) => {
      if (isPresenting) return;
      const frame = frames.find((f) => f.id === frameId);
      if (!frame) return;
      containerRef.current?.setPointerCapture(e.pointerId);
      setIsDraggingCanvas(true);
      dragRef.current = {
        mode: 'frame-resize',
        frameId,
        startX: e.clientX,
        startY: e.clientY,
        origW: frame.width,
        origH: frame.height,
      };
    },
    [frames, isPresenting]
  );

  const handlePointerMove = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' && activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePointersRef.current.size === 2 && pinchRef.current) {
        const pts = Array.from(activePointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = containerRef.current?.getBoundingClientRect();
        const offsetX = rect ? midX - rect.left : midX;
        const offsetY = rect ? midY - rect.top : midY;
        const nextZoom = Math.min(
          2.5,
          Math.max(0.25, pinchRef.current.initialZoom * (dist / pinchRef.current.initialDist))
        );
        onChangePanZoom(
          {
            x: offsetX - pinchRef.current.worldCenter.x * nextZoom,
            y: offsetY - pinchRef.current.worldCenter.y * nextZoom,
          },
          nextZoom
        );
        return;
      }
    }

    const worldPos = toWorldCoords(e.clientX, e.clientY);
    onCursorMove(worldPos);

    const active = dragRef.current;
    if (!active) return;

    if (active.mode === 'pan') {
      const dx = e.clientX - active.startX;
      const dy = e.clientY - active.startY;
      onChangePanZoom({ x: active.origPanX + dx, y: active.origPanY + dy }, zoom);
    } else if (active.mode === 'node') {
      const dx = (e.clientX - active.startX) / zoom;
      const dy = (e.clientY - active.startY) / zoom;
      const nextX = Math.round(active.origNodeX + dx);
      const nextY = Math.round(active.origNodeY + dy);
      const dragged = nodes.find((n) => n.id === active.nodeId);
      if (dragged?.kind === 'text') {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const hit =
          activeExpanded.length > 0
            ? findEnclosingFrame({ ...dragged, x: nextX, y: nextY }, activeExpanded)
            : null;
        if (!hit) {
          onMoveNode(active.nodeId, nextX, nextY, false);
          setDropTargetFrameId(null);
          setTextAlignGuides(null);
          setTextDragWarning({ nodeId: dragged.id, message: 'Harus di dalam Frame' });
        } else {
          const siblings = getGroupedNodesInFrame(hit, visibleNodes).filter(
            (n) => n.id !== dragged.id
          );
          const snapped = snapTextDragToFrameNodes({
            dragged,
            candidateX: nextX,
            candidateY: nextY,
            frame: hit,
            siblingNodes: siblings,
            getHeight: getNodeHeight,
          });
          onMoveNode(active.nodeId, snapped.x, snapped.y, false);
          setDropTargetFrameId(hit.id);
          setTextDragWarning(
            snapped.overlaps
              ? { nodeId: dragged.id, message: 'Tidak boleh tumpang tindih' }
              : null
          );
          setTextAlignGuides(
            !snapped.overlaps && (snapped.guideX !== null || snapped.guideY !== null)
              ? { frame: hit, guideX: snapped.guideX, guideY: snapped.guideY }
              : null
          );
        }
      } else if (dragged) {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const hit =
          activeExpanded.length > 0
            ? findEnclosingFrame({ ...dragged, x: nextX, y: nextY }, activeExpanded)
            : null;
        setDropTargetFrameId(hit ? hit.id : null);

        const allTextNodes = visibleNodes.filter((n) => n.kind === 'text');
        const frameSiblings = hit
          ? getGroupedNodesInFrame(hit, visibleNodes).filter((n) => n.id !== dragged.id)
          : [];
        const snapped = snapNodeDragToSiblings({
          dragged,
          candidateX: nextX,
          candidateY: nextY,
          frame: hit,
          frameSiblings,
          allTextNodes,
          getHeight: getNodeHeight,
        });
        onMoveNode(active.nodeId, snapped.x, snapped.y, false);
        setTextDragWarning(
          snapped.overlapsText
            ? { nodeId: dragged.id, message: 'Tidak boleh tumpang tindih' }
            : null
        );
        setTextAlignGuides(
          !snapped.overlapsText && (snapped.guideX !== null || snapped.guideY !== null)
            ? {
                frame: hit,
                guideX: snapped.guideX,
                guideY: snapped.guideY,
                spanX: snapped.x,
                spanY: snapped.y,
              }
            : null
        );
      } else {
        onMoveNode(active.nodeId, nextX, nextY, false);
        setTextDragWarning(null);
        setTextAlignGuides(null);
      }
    } else if (active.mode === 'frame') {
      const dx = Math.round((e.clientX - active.startX) / zoom);
      const dy = Math.round((e.clientY - active.startY) / zoom);
      const nodeMoves = active.groupedNodes.map((g) => ({
        id: g.id,
        x: g.origX + dx,
        y: g.origY + dy,
      }));
      onMoveFrame(active.frameId, active.origFrameX + dx, active.origFrameY + dy, nodeMoves, false);
    } else if (active.mode === 'node-resize') {
      const dx = (e.clientX - active.startX) / zoom;
      let nextW = Math.max(100, Math.min(1400, Math.round(active.origW + dx)));
      const resizedNode = nodes.find((n) => n.id === active.nodeId);
      if (resizedNode?.kind === 'text') {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const enclosing = findEnclosingFrame(resizedNode, activeExpanded);
        if (enclosing) {
          const siblings = getGroupedNodesInFrame(enclosing, visibleNodes).filter(
            (n) => n.id !== resizedNode.id
          );
          nextW = clampTextNodeWidthWithSiblings(
            resizedNode,
            nextW,
            enclosing,
            siblings,
            getNodeHeight
          );
        }
      }
      onResizeNode?.(active.nodeId, nextW, false);
    } else if (active.mode === 'frame-resize') {
      const dx = (e.clientX - active.startX) / zoom;
      const dy = (e.clientY - active.startY) / zoom;
      const nextW = Math.max(240, Math.round(active.origW + dx));
      const nextH = Math.max(160, Math.round(active.origH + dy));
      onResizeFrame(active.frameId, nextW, nextH, false);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) {
        pinchRef.current = null;
      }
    }

    setIsDraggingCanvas(false);
    setDropTargetFrameId(null);
    setTextDragWarning(null);
    setTextAlignGuides(null);
    const active = dragRef.current;
    if (!active) return;
    if (active.mode === 'node') {
      const dx = (e.clientX - active.startX) / zoom;
      const dy = (e.clientY - active.startY) / zoom;
      const nextX = Math.round(active.origNodeX + dx);
      const nextY = Math.round(active.origNodeY + dy);
      const dragged = nodes.find((n) => n.id === active.nodeId);
      if (dragged?.kind === 'text') {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const hit =
          activeExpanded.length > 0
            ? findEnclosingFrame({ ...dragged, x: nextX, y: nextY }, activeExpanded)
            : null;
        if (!hit) {
          onMoveNode(active.nodeId, active.origNodeX, active.origNodeY, false);
          onTextOutsideFrameAttempt?.('outside');
          dragRef.current = null;
          return;
        }
        const siblings = getGroupedNodesInFrame(hit, visibleNodes).filter(
          (n) => n.id !== dragged.id
        );
        const snapped = snapTextDragToFrameNodes({
          dragged,
          candidateX: nextX,
          candidateY: nextY,
          frame: hit,
          siblingNodes: siblings,
          getHeight: getNodeHeight,
        });
        const slot = resolveNonOverlappingTextSlotInFrame({
          node: dragged,
          desiredX: snapped.x,
          desiredY: snapped.y,
          frame: hit,
          siblingNodes: siblings,
          allowFrameExpand: false,
          getHeight: getNodeHeight,
        });
        if (!slot.resolved) {
          onMoveNode(active.nodeId, active.origNodeX, active.origNodeY, false);
          onTextOutsideFrameAttempt?.('overlap');
          dragRef.current = null;
          return;
        }
        onMoveNode(active.nodeId, slot.x, slot.y, true);
        if (snapped.overlaps) {
          onTextOutsideFrameAttempt?.('realigned');
        }
      } else if (dragged) {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const hit =
          activeExpanded.length > 0
            ? findEnclosingFrame({ ...dragged, x: nextX, y: nextY }, activeExpanded)
            : null;
        const allTextNodes = visibleNodes.filter((n) => n.kind === 'text');
        const frameSiblings = hit
          ? getGroupedNodesInFrame(hit, visibleNodes).filter((n) => n.id !== dragged.id)
          : [];
        const snapped = snapNodeDragToSiblings({
          dragged,
          candidateX: nextX,
          candidateY: nextY,
          frame: hit,
          frameSiblings,
          allTextNodes,
          getHeight: getNodeHeight,
        });
        const slot = resolveNonOverlappingNodeAgainstTexts({
          node: dragged,
          desiredX: snapped.x,
          desiredY: snapped.y,
          frame: hit,
          allTextNodes,
          frameSiblings,
          getHeight: getNodeHeight,
        });
        if (!slot.resolved) {
          onMoveNode(active.nodeId, active.origNodeX, active.origNodeY, false);
          onTextOutsideFrameAttempt?.('overlap');
          dragRef.current = null;
          return;
        }
        onMoveNode(active.nodeId, slot.x, slot.y, true);
        if (slot.realigned) {
          onTextOutsideFrameAttempt?.('realigned');
        }
      } else {
        onMoveNode(active.nodeId, nextX, nextY, true);
      }
    } else if (active.mode === 'node-resize') {
      const dx = (e.clientX - active.startX) / zoom;
      let nextW = Math.max(100, Math.min(1400, Math.round(active.origW + dx)));
      const resizedNode = nodes.find((n) => n.id === active.nodeId);
      if (resizedNode?.kind === 'text') {
        const activeExpanded = getVisibleFrames(frames).filter((f) => !f.collapsed);
        const enclosing = findEnclosingFrame(resizedNode, activeExpanded);
        if (enclosing) {
          const siblings = getGroupedNodesInFrame(enclosing, visibleNodes).filter(
            (n) => n.id !== resizedNode.id
          );
          nextW = clampTextNodeWidthWithSiblings(
            resizedNode,
            nextW,
            enclosing,
            siblings,
            getNodeHeight
          );
        }
      }
      onResizeNode?.(active.nodeId, nextW, true);
    } else if (active.mode === 'frame') {
      const dx = Math.round((e.clientX - active.startX) / zoom);
      const dy = Math.round((e.clientY - active.startY) / zoom);
      const nodeMoves = active.groupedNodes.map((g) => ({
        id: g.id,
        x: g.origX + dx,
        y: g.origY + dy,
      }));
      onMoveFrame(active.frameId, active.origFrameX + dx, active.origFrameY + dy, nodeMoves, true);
    } else if (active.mode === 'frame-resize') {
      const dx = (e.clientX - active.startX) / zoom;
      const dy = (e.clientY - active.startY) / zoom;
      const nextW = Math.max(240, Math.round(active.origW + dx));
      const nextH = Math.max(160, Math.round(active.origH + dy));
      onResizeFrame(active.frameId, nextW, nextH, true);
    }
    dragRef.current = null;
  };

  // Compute Fishbone horizontal spine and primary category ribs if active template is fishbone
  const fishboneSpine = useMemo(() => {
    if (templateId !== 'fishbone' || visibleNodes.length === 0) return null;
    const head =
      visibleNodes.find((n) => n.kind === 'fishbone-head') ??
      visibleNodes.find((n) => !n.parentId) ??
      [...visibleNodes].sort((a, b) => b.x - a.x)[0];
    if (!head) return null;
    let minX = head.x - 780;
    for (const n of visibleNodes) {
      minX = Math.min(minX, n.x - 90);
    }
    const y = Math.round(head.y + getNodeHeight(head) / 2);
    return { x1: minX, x2: head.x, y, headId: head.id };
  }, [getNodeHeight, templateId, visibleNodes]);

  const fishboneRibMap = useMemo(() => {
    const map = new Map<
      string,
      { catCenterX: number; startY: number; joinX: number; spineY: number }
    >();
    if (!fishboneSpine) return map;
    const headNode = visibleNodeMap.get(fishboneSpine.headId);
    if (!headNode) return map;
    for (const edge of edges) {
      if (edge.style !== 'fishbone') continue;
      const src = visibleNodeMap.get(edge.sourceId);
      const tgt = visibleNodeMap.get(edge.targetId);
      if (!src || !tgt) continue;
      const tgtIsHead = tgt.id === fishboneSpine.headId || tgt.kind === 'fishbone-head';
      const srcIsHead = src.id === fishboneSpine.headId || src.kind === 'fishbone-head';
      if (!tgtIsHead && !srcIsHead) continue;
      const catNode = tgtIsHead ? src : tgt;
      const catH = getNodeHeight(catNode);
      const catCenterX = catNode.x + catNode.width / 2;
      const catCenterY = catNode.y + catH / 2;
      const spineY = fishboneSpine.y;
      const isAboveSpine = catCenterY <= spineY;
      const startY = isAboveSpine ? catNode.y + catH - 1 : catNode.y + 1;
      const joinX = Math.max(
        fishboneSpine.x1 + 48,
        Math.min(headNode.x - 36, catCenterX + 115)
      );
      map.set(catNode.id, { catCenterX, startY, joinX, spineY });
    }
    return map;
  }, [edges, fishboneSpine, getNodeHeight, visibleNodeMap]);

  const timeframeGrid = useMemo(() => {
    if (templateId !== 'timeframe') return null;
    return computeTimeframeGrid(visibleNodes);
  }, [templateId, visibleNodes]);

  const visibleFrames = useMemo(() => getVisibleFrames(frames), [frames]);

  const { proxyLinks, externalLinkCounts } = useMemo(() => {
    const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
    return buildFrameProxyLinks({
      nonCollapsedNodes,
      visibleNodeIds,
      visibleFrames,
      edges,
      getNodeHeight,
    });
  }, [edges, getNodeHeight, nonCollapsedNodes, visibleFrames, visibleNodes]);

  const hoveredProxyFrameIds = useMemo(() => {
    if (!hoveredProxyKey) return new Set<string>();
    const match = proxyLinks.find((l) => l.key === hoveredProxyKey);
    return new Set(match ? match.involvedFrameIds : []);
  }, [hoveredProxyKey, proxyLinks]);

  const frameNodeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of frames) {
      counts.set(f.id, getGroupedNodesInFrame(f, nonCollapsedNodes).length);
    }
    return counts;
  }, [frames, nonCollapsedNodes]);

  // Paint larger outer Frames first so smaller nested Frames render crisply on top
  const orderedFrames = useMemo(
    () =>
      [...visibleFrames].sort((a, b) => b.width * b.height - a.width * a.height),
    [visibleFrames]
  );

  const expandedVisibleFrames = useMemo(
    () => orderedFrames.filter((f) => !f.collapsed),
    [orderedFrames]
  );

  const svgBounds = useMemo(() => {
    let minX = -1200;
    let minY = -900;
    let maxX = 1200;
    let maxY = 900;
    for (const n of visibleNodes) {
      minX = Math.min(minX, n.x - 400);
      minY = Math.min(minY, n.y - 400);
      maxX = Math.max(maxX, n.x + n.width + 400);
      maxY = Math.max(maxY, n.y + 600);
    }
    for (const f of visibleFrames) {
      const fh = f.collapsed ? 42 : f.height;
      minX = Math.min(minX, f.x - 300);
      minY = Math.min(minY, f.y - 300);
      maxX = Math.max(maxX, f.x + f.width + 300);
      maxY = Math.max(maxY, f.y + fh + 300);
    }
    if (timeframeGrid) {
      minX = Math.min(minX, timeframeGrid.originX - 200);
      minY = Math.min(minY, timeframeGrid.originY - 200);
      maxX = Math.max(maxX, timeframeGrid.originX + timeframeGrid.totalWidth + 240);
      maxY = Math.max(maxY, timeframeGrid.originY + timeframeGrid.totalHeight + 240);
    }
    return {
      minX,
      minY,
      width: Math.max(100, maxX - minX),
      height: Math.max(100, maxY - minY),
    };
  }, [frames, timeframeGrid, visibleNodes]);

  const gridSize = 28 * zoom;
  const dotColor = darkMode ? 'rgba(148, 163, 184, 0.2)' : 'rgba(100, 116, 139, 0.26)';

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => {
        onCursorMove(null);
        setHoveredEdgeId(null);
        setHoveredDeleteEdgeId(null);
      }}
      style={{
        backgroundImage: `radial-gradient(circle, ${dotColor} 1.15px, transparent 1.15px)`,
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }}
      className={`relative w-full h-full overflow-hidden touch-none bg-slate-50 dark:bg-[#0B1120] ${
        tool === 'pan' || spacePressed
          ? 'cursor-grab active:cursor-grabbing'
          : tool === 'connect'
          ? 'cursor-crosshair'
          : 'cursor-default'
      }`}
    >
      {/* Transformed Infinite World Layer */}
      <div
        style={{
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        className={`absolute top-0 left-0 w-0 h-0 will-change-transform ${
          isPresenting && !isDraggingCanvas ? 'transition-transform duration-500 ease-out' : ''
        }`}
      >
        {/* Background Template Layer (Timeframe Linimasa grid & Fishbone spine strictly BEHIND Frames) */}
        {(timeframeGrid || fishboneSpine) && (
          <div
            className="absolute top-0 left-0 pointer-events-none z-[1]"
            style={{
              transform: `translate3d(${svgBounds.minX}px, ${svgBounds.minY}px, 0)`,
              width: `${svgBounds.width}px`,
              height: `${svgBounds.height}px`,
            }}
          >
            <svg
              width={svgBounds.width}
              height={svgBounds.height}
              className="block overflow-visible pointer-events-none"
              viewBox={`${svgBounds.minX} ${svgBounds.minY} ${svgBounds.width} ${svgBounds.height}`}
            >
              {/* Timeframe Imaginary Grid: Month Frame Dividers, Day Columns & Hour Rows */}
              {timeframeGrid && (
                <g className="pointer-events-none select-none">
              {/* Outer matrix frame backdrop */}
              <rect
                x={timeframeGrid.originX}
                y={timeframeGrid.originY}
                width={timeframeGrid.totalWidth}
                height={timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight + timeframeGrid.gridHeight}
                rx={14}
                fill={darkMode ? 'rgba(15, 23, 42, 0.55)' : 'rgba(255, 255, 255, 0.65)'}
                stroke={darkMode ? '#1E293B' : '#CBD5E1'}
                strokeWidth={1.5}
              />

              {/* Top-left corner Time Axis header */}
              <rect
                x={timeframeGrid.originX}
                y={timeframeGrid.originY}
                width={timeframeGrid.axisWidth}
                height={timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight}
                fill={darkMode ? 'rgba(30, 41, 59, 0.7)' : 'rgba(241, 245, 249, 0.9)'}
              />
              <text
                x={timeframeGrid.originX + timeframeGrid.axisWidth / 2}
                y={timeframeGrid.originY + (timeframeGrid.monthHeaderHeight + timeframeGrid.dayHeaderHeight) / 2 + 4}
                textAnchor="middle"
                fill={darkMode ? '#94A3B8' : '#475569'}
                fontSize={11}
                fontWeight={700}
                fontFamily='"JetBrains Mono", monospace'
              >
                WAKTU
              </text>

              {/* Month Header Spans & Alternating Subtle Columns */}
              {timeframeGrid.months.map((m, mIdx) => {
                const isAlt = mIdx % 2 === 1;
                const bannerFill = isAlt
                  ? darkMode
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'rgba(236, 253, 245, 0.9)'
                  : darkMode
                  ? 'rgba(37, 99, 235, 0.16)'
                  : 'rgba(239, 246, 255, 0.95)';
                const bodyTint = isAlt
                  ? darkMode
                    ? 'rgba(16, 185, 129, 0.03)'
                    : 'rgba(236, 253, 245, 0.28)'
                  : darkMode
                  ? 'rgba(37, 99, 235, 0.03)'
                  : 'rgba(239, 246, 255, 0.25)';

                return (
                  <g key={m.key}>
                    <rect
                      x={m.startX}
                      y={timeframeGrid.gridStartY}
                      width={m.width}
                      height={timeframeGrid.gridHeight}
                      fill={bodyTint}
                    />
                    <rect
                      x={m.startX}
                      y={timeframeGrid.monthHeaderY}
                      width={m.width}
                      height={timeframeGrid.monthHeaderHeight}
                      fill={bannerFill}
                    />
                    <text
                      x={m.startX + m.width / 2}
                      y={timeframeGrid.monthHeaderY + 24}
                      textAnchor="middle"
                      fill={isAlt ? (darkMode ? '#6EE7B7' : '#065F46') : darkMode ? '#93C5FD' : '#1E3A8A'}
                      fontSize={13}
                      fontWeight={700}
                      fontFamily='"Plus Jakarta Sans", sans-serif'
                    >
                      {m.label.toUpperCase()}
                    </text>
                  </g>
                );
              })}

              {/* Horizontal separator between Month header, Day header, and Grid body */}
              <line
                x1={timeframeGrid.gridStartX}
                y1={timeframeGrid.dayHeaderY}
                x2={timeframeGrid.originX + timeframeGrid.totalWidth}
                y2={timeframeGrid.dayHeaderY}
                stroke={darkMode ? '#334155' : '#CBD5E1'}
                strokeWidth={1.2}
              />
              <line
                x1={timeframeGrid.originX}
                y1={timeframeGrid.gridStartY}
                x2={timeframeGrid.originX + timeframeGrid.totalWidth}
                y2={timeframeGrid.gridStartY}
                stroke={darkMode ? '#334155' : '#94A3B8'}
                strokeWidth={1.5}
              />

              {/* Day Columns: Header Labels & Imaginary Vertical Day Divider Lines */}
              {timeframeGrid.days.map((col, idx) => (
                <g key={col.key}>
                  <rect
                    x={col.x}
                    y={timeframeGrid.dayHeaderY}
                    width={col.width}
                    height={timeframeGrid.dayHeaderHeight}
                    fill={darkMode ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.85)'}
                  />
                  <text
                    x={col.x + col.width / 2}
                    y={timeframeGrid.dayHeaderY + 26}
                    textAnchor="middle"
                    fill={darkMode ? '#E2E8F0' : '#0F172A'}
                    fontSize={12}
                    fontWeight={600}
                    fontFamily='"Plus Jakarta Sans", sans-serif'
                  >
                    {col.shortLabel}
                  </text>
                  {idx > 0 && !col.isMonthStart && (
                    <line
                      x1={col.x}
                      y1={timeframeGrid.dayHeaderY}
                      x2={col.x}
                      y2={timeframeGrid.gridStartY + timeframeGrid.gridHeight}
                      stroke={darkMode ? 'rgba(148, 163, 184, 0.24)' : 'rgba(148, 163, 184, 0.45)'}
                      strokeWidth={1}
                      strokeDasharray={col.hasGapBefore ? '2 6' : '5 5'}
                    />
                  )}
                </g>
              ))}

              {/* Hour Rows: Left Axis Time Labels & Imaginary Horizontal Time Grid Lines */}
              {timeframeGrid.hours.map((row, rIdx) => (
                <g key={row.hour}>
                  {rIdx > 0 && (
                    <line
                      x1={timeframeGrid.originX}
                      y1={row.y}
                      x2={timeframeGrid.originX + timeframeGrid.totalWidth}
                      y2={row.y}
                      stroke={darkMode ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.42)'}
                      strokeWidth={1}
                      strokeDasharray="6 5"
                    />
                  )}
                  <text
                    x={timeframeGrid.originX + timeframeGrid.axisWidth / 2}
                    y={row.y + 26}
                    textAnchor="middle"
                    fill={darkMode ? '#94A3B8' : '#475569'}
                    fontSize={11.5}
                    fontWeight={600}
                    fontFamily='"JetBrains Mono", monospace'
                  >
                    {row.label}
                  </text>
                </g>
              ))}

              {/* Left Axis Right Border */}
              <line
                x1={timeframeGrid.gridStartX}
                y1={timeframeGrid.originY}
                x2={timeframeGrid.gridStartX}
                y2={timeframeGrid.gridStartY + timeframeGrid.gridHeight}
                stroke={darkMode ? '#334155' : '#94A3B8'}
                strokeWidth={1.5}
              />

              {/* Bold Vertical Month-Separator Frame Lines */}
              {timeframeGrid.months.map((m, mIdx) => (
                <g key={`sep-${m.key}`}>
                  {mIdx > 0 && (
                    <>
                      <line
                        x1={m.startX}
                        y1={timeframeGrid.originY}
                        x2={m.startX}
                        y2={timeframeGrid.gridStartY + timeframeGrid.gridHeight}
                        stroke={darkMode ? 'rgba(59, 130, 246, 0.25)' : 'rgba(37, 99, 235, 0.16)'}
                        strokeWidth={8}
                      />
                      <line
                        x1={m.startX}
                        y1={timeframeGrid.originY}
                        x2={m.startX}
                        y2={timeframeGrid.gridStartY + timeframeGrid.gridHeight}
                        stroke={darkMode ? '#60A5FA' : '#2563EB'}
                        strokeWidth={2.5}
                      />
                    </>
                  )}
                </g>
              ))}

              {/* Optional Unscheduled Lane */}
              {timeframeGrid.unscheduledLane && (
                <g>
                  <rect
                    x={timeframeGrid.gridStartX}
                    y={timeframeGrid.unscheduledLane.y}
                    width={timeframeGrid.totalWidth - timeframeGrid.axisWidth}
                    height={timeframeGrid.unscheduledLane.height}
                    rx={12}
                    fill={darkMode ? 'rgba(30, 41, 59, 0.35)' : 'rgba(241, 245, 249, 0.7)'}
                    stroke={darkMode ? '#475569' : '#94A3B8'}
                    strokeWidth={1.2}
                    strokeDasharray="6 4"
                  />
                  <text
                    x={timeframeGrid.gridStartX + 18}
                    y={timeframeGrid.unscheduledLane.y + 24}
                    fill={darkMode ? '#CBD5E1' : '#475569'}
                    fontSize={11.5}
                    fontWeight={600}
                    fontFamily='"Plus Jakarta Sans", sans-serif'
                  >
                    {timeframeGrid.unscheduledLane.label}
                  </text>
                </g>
              )}
            </g>
          )}

            {/* Fishbone central spine + arrowhead into head */}
            {fishboneSpine && (
              <g>
                <line
                  x1={fishboneSpine.x1}
                  y1={fishboneSpine.y}
                  x2={fishboneSpine.x2 - 3}
                  y2={fishboneSpine.y}
                  stroke={darkMode ? '#94A3B8' : '#334155'}
                  strokeWidth={3.2}
                  strokeLinecap="round"
                />
                <polygon
                  points={`${fishboneSpine.x2 - 14},${fishboneSpine.y - 7} ${fishboneSpine.x2 - 1},${fishboneSpine.y} ${fishboneSpine.x2 - 14},${fishboneSpine.y + 7}`}
                  fill={darkMode ? '#94A3B8' : '#334155'}
                />
              </g>
            )}
            </svg>
          </div>
        )}

        {/* Grouping Frame Backdrops Layer (above Timeframe background, strictly behind edges & nodes) */}
        {orderedFrames.map((frame) => (
          <CanvasFrameBox
            key={`backdrop-${frame.id}`}
            layerMode="backdrop"
            frame={frame}
            groupedNodeCount={frameNodeCounts.get(frame.id) ?? 0}
            externalLinkCount={externalLinkCounts.get(frame.id) ?? 0}
            isSelected={selectedFrameId === frame.id}
            isDropTarget={dropTargetFrameId === frame.id}
            isProxyHighlighted={hoveredProxyFrameIds.has(frame.id)}
            isPresenting={isPresenting}
            tool={tool}
            darkMode={darkMode}
            onSelect={onSelectFrame}
            onStartDrag={handleStartFrameDrag}
            onStartResize={handleStartFrameResize}
            onUpdateFrame={onUpdateFrame}
            onFitToNodes={onFitFrameToNodes}
            onOrganizeFrame={onOrganizeFrame}
            onDeleteFrame={onDeleteFrame}
          />
        ))}

        {/* SVG Edges Layer (above Frame backdrops, strictly below Frame headers/controls & Nodes) */}
        <div
          className="absolute top-0 left-0 pointer-events-none z-[4]"
          style={{
            transform: `translate3d(${svgBounds.minX}px, ${svgBounds.minY}px, 0)`,
            width: `${svgBounds.width}px`,
            height: `${svgBounds.height}px`,
          }}
        >
          <svg
            width={svgBounds.width}
            height={svgBounds.height}
            className="block overflow-visible pointer-events-none"
            viewBox={`${svgBounds.minX} ${svgBounds.minY} ${svgBounds.width} ${svgBounds.height}`}
          >

          {edges.map((edge) => {
            const src = visibleNodeMap.get(edge.sourceId);
            const tgt = visibleNodeMap.get(edge.targetId);
            if (!src || !tgt) return null;

            const srcH = getNodeHeight(src);
            const tgtH = getNodeHeight(tgt);
            const sx = src.x + src.width / 2;
            const sy = src.y + srcH / 2;
            const tx = tgt.x + tgt.width / 2;
            const ty = tgt.y + tgtH / 2;

            let pathD = '';
            let midX = (sx + tx) / 2;
            let midY = (sy + ty) / 2;
            let spineJunction: { x: number; y: number } | null = null;
            let anchorCandidates: { x: number; y: number }[] = [];

            if (edge.style === 'orthogonal') {
              const srcBottom = src.y + srcH - 1;
              const tgtTop = tgt.y + 1;
              const elbowY = (srcBottom + tgtTop) / 2;
              pathD = `M ${sx} ${srcBottom} V ${elbowY} H ${tx} V ${tgtTop}`;
              midX = (sx + tx) / 2;
              midY = elbowY;
              anchorCandidates = [
                { x: midX, y: midY },
                { x: sx + (tx - sx) * 0.25, y: elbowY },
                { x: sx + (tx - sx) * 0.75, y: elbowY },
                { x: sx, y: (srcBottom + elbowY) / 2 },
                { x: tx, y: (elbowY + tgtTop) / 2 },
              ];
            } else if (edge.style === 'fishbone') {
              const tgtIsHead =
                fishboneSpine &&
                (tgt.id === fishboneSpine.headId || tgt.kind === 'fishbone-head');
              const srcIsHead =
                fishboneSpine &&
                (src.id === fishboneSpine.headId || src.kind === 'fishbone-head');

              if (fishboneSpine && (tgtIsHead || srcIsHead)) {
                const catNode = tgtIsHead ? src : tgt;
                const rib = fishboneRibMap.get(catNode.id);
                if (rib) {
                  pathD = `M ${rib.catCenterX} ${rib.startY} L ${rib.joinX} ${rib.spineY}`;
                  midX = (rib.catCenterX + rib.joinX) / 2;
                  midY = (rib.startY + rib.spineY) / 2;
                  spineJunction = { x: rib.joinX, y: rib.spineY };
                }
              } else {
                const srcRib = fishboneRibMap.get(src.id);
                const tgtRib = fishboneRibMap.get(tgt.id);
                const activeRib = srcRib ?? tgtRib;
                if (activeRib) {
                  const childNode = srcRib ? tgt : src;
                  const childCenterY = srcRib ? ty : sy;
                  const minRibY = Math.min(activeRib.startY, activeRib.spineY);
                  const maxRibY = Math.max(activeRib.startY, activeRib.spineY);
                  const denom = activeRib.spineY - activeRib.startY;
                  if (Math.abs(denom) > 4 && childCenterY >= minRibY + 6 && childCenterY <= maxRibY - 6) {
                    const t = (childCenterY - activeRib.startY) / denom;
                    const onRibX = activeRib.catCenterX + t * (activeRib.joinX - activeRib.catCenterX);
                    if (childNode.x + childNode.width <= onRibX + 8) {
                      const anchorX = Math.min(childNode.x + childNode.width - 1, onRibX);
                      pathD = `M ${anchorX} ${childCenterY} H ${onRibX}`;
                      midX = (anchorX + onRibX) / 2;
                      midY = childCenterY;
                    } else if (childNode.x >= onRibX - 8) {
                      const anchorX = Math.max(childNode.x + 1, onRibX);
                      pathD = `M ${anchorX} ${childCenterY} H ${onRibX}`;
                      midX = (anchorX + onRibX) / 2;
                      midY = childCenterY;
                    }
                  }
                }

                if (!pathD) {
                  if (tgt.x + tgt.width <= src.x) {
                    const childRightX = tgt.x + tgt.width - 1;
                    const ribX = Math.min(sx, childRightX + 54);
                    pathD = `M ${childRightX} ${ty} H ${ribX} L ${sx} ${sy}`;
                    midX = (childRightX + ribX) / 2;
                    midY = ty;
                  } else if (src.x + src.width <= tgt.x) {
                    const srcRightX = src.x + src.width - 1;
                    const ribX = Math.min(tx, srcRightX + 54);
                    pathD = `M ${srcRightX} ${sy} H ${ribX} L ${tx} ${ty}`;
                    midX = (srcRightX + ribX) / 2;
                    midY = sy;
                  } else {
                    pathD = `M ${sx} ${sy} L ${tx} ${ty}`;
                    midX = (sx + tx) / 2;
                    midY = (sy + ty) / 2;
                  }
                }
              }
              anchorCandidates = [{ x: midX, y: midY }];
            } else if (edge.style === 'straight') {
              pathD = `M ${sx} ${sy} L ${tx} ${ty}`;
              anchorCandidates = [
                { x: midX, y: midY },
                { x: sx + (tx - sx) * 0.25, y: sy + (ty - sy) * 0.25 },
                { x: sx + (tx - sx) * 0.75, y: sy + (ty - sy) * 0.75 },
                { x: sx + (tx - sx) * 0.15, y: sy + (ty - sy) * 0.15 },
                { x: sx + (tx - sx) * 0.85, y: sy + (ty - sy) * 0.85 },
              ];
            } else {
              // Organic mind-map Bezier curve
              const dx = (tx - sx) * 0.5;
              const c1x = sx + dx;
              const c2x = tx - dx;
              pathD = `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ty}, ${tx} ${ty}`;
              const evalBezier = (t: number) => {
                const mt = 1 - t;
                return {
                  x: mt ** 3 * sx + 3 * mt ** 2 * t * c1x + 3 * mt * t ** 2 * c2x + t ** 3 * tx,
                  y: mt ** 3 * sy + 3 * mt ** 2 * t * sy + 3 * mt * t ** 2 * ty + t ** 3 * ty,
                };
              };
              anchorCandidates = [0.5, 0.28, 0.72, 0.16, 0.84].map(evalBezier);
            }

            const crossingFrames = getEdgeCrossingFrames({
              sourceRect: { x: src.x, y: src.y, width: src.width || 248, height: srcH },
              targetRect: { x: tgt.x, y: tgt.y, width: tgt.width || 248, height: tgtH },
              expandedFrames: expandedVisibleFrames,
            });
            const actionAnchor = pickEdgeActionAnchor(anchorCandidates, crossingFrames);
            const hasCrossing = crossingFrames.length > 0;
            const edgeMaskId = `edge-frame-mask-${edge.id}`;

            const isHovered = canInteractWithEdges && hoveredEdgeId === edge.id;
            const isDeleteHovered =
              canInteractWithEdges && hoveredDeleteEdgeId === edge.id;
            const showDeleteButton =
              canInteractWithEdges && Boolean(pathD) && (isHovered || isDeleteHovered);
            const isSelectedEdge = selectedEdgeId === edge.id;
            const edgeStrokeColor = edge.color || '#64748B';

            return (
              <g
                key={edge.id}
                className="pointer-events-none"
                onMouseLeave={() => {
                  setHoveredEdgeId((prev) => (prev === edge.id ? null : prev));
                  setHoveredDeleteEdgeId((prev) => (prev === edge.id ? null : prev));
                }}
              >
                {hasCrossing && (
                  <>
                    <defs>
                      <mask
                        id={edgeMaskId}
                        maskUnits="userSpaceOnUse"
                        x={svgBounds.minX}
                        y={svgBounds.minY}
                        width={svgBounds.width}
                        height={svgBounds.height}
                      >
                        <rect
                          x={svgBounds.minX}
                          y={svgBounds.minY}
                          width={svgBounds.width}
                          height={svgBounds.height}
                          fill="white"
                        />
                        {crossingFrames.map((cf) => (
                          <rect
                            key={`mask-rect-${cf.id}`}
                            x={cf.x}
                            y={cf.y}
                            width={cf.width}
                            height={cf.height}
                            rx={16}
                            ry={16}
                            fill="black"
                          />
                        ))}
                      </mask>
                    </defs>
                    {/* Subtle dashed under-pass guide inside unrelated crossing frames */}
                    <path
                      d={pathD}
                      fill="none"
                      stroke={edgeStrokeColor}
                      strokeOpacity={isSelectedEdge || isHovered ? 0.36 : 0.18}
                      strokeWidth={isSelectedEdge || isHovered ? 2.2 : 1.75}
                      strokeDasharray="5 5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="pointer-events-none"
                    />
                  </>
                )}

                <g mask={hasCrossing ? `url(#${edgeMaskId})` : undefined}>
                  {/* Wide hit target for easy edge hover & selection (masked out inside unrelated frames) */}
                  <path
                    d={pathD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    style={{ pointerEvents: canInteractWithEdges ? 'stroke' : 'none' }}
                    className={canInteractWithEdges ? 'cursor-pointer' : 'pointer-events-none'}
                    onMouseEnter={() => {
                      if (canInteractWithEdges) setHoveredEdgeId(edge.id);
                    }}
                    onMouseMove={() => {
                      if (canInteractWithEdges && hoveredEdgeId !== edge.id) {
                        setHoveredEdgeId(edge.id);
                      }
                    }}
                    onPointerDown={(e) => {
                      if (canInteractWithEdges && e.button === 0) {
                        e.stopPropagation();
                      }
                    }}
                    onClick={(e) => {
                      if (canInteractWithEdges) {
                        e.stopPropagation();
                        onSelectEdge(edge.id);
                      }
                    }}
                  />
                  {/* Soft color halo when connector line is selected */}
                  {isSelectedEdge && !isDeleteHovered && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke={edgeStrokeColor}
                      strokeOpacity={0.28}
                      strokeWidth={8}
                      strokeLinecap="round"
                      className="pointer-events-none"
                    />
                  )}
                  <path
                    d={pathD}
                    fill="none"
                    stroke={isDeleteHovered ? '#EF4444' : edgeStrokeColor}
                    strokeWidth={isDeleteHovered || isSelectedEdge ? 3.2 : isHovered ? 2.8 : 2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="transition-colors pointer-events-none"
                  />
                  {spineJunction && (
                    <circle
                      cx={spineJunction.x}
                      cy={spineJunction.y}
                      r={4}
                      fill={isDeleteHovered ? '#EF4444' : edgeStrokeColor}
                      className="pointer-events-none"
                    />
                  )}
                </g>

                {/* Line trash can icon button appears only when specifically hovering this connecting line */}
                {showDeleteButton && (
                  <g
                    role="button"
                    tabIndex={0}
                    aria-label="Hapus garis penghubung"
                    transform={`translate(${actionAnchor.x}, ${actionAnchor.y}) scale(${isDeleteHovered ? 1.12 : 1})`}
                    style={{ pointerEvents: 'all' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHoveredEdgeId(null);
                      setHoveredDeleteEdgeId(null);
                      onDeleteEdge(edge.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        setHoveredEdgeId(null);
                        setHoveredDeleteEdgeId(null);
                        onDeleteEdge(edge.id);
                      }
                    }}
                    onMouseEnter={() => {
                      if (canInteractWithEdges) {
                        setHoveredEdgeId(edge.id);
                        setHoveredDeleteEdgeId(edge.id);
                      }
                    }}
                    onMouseLeave={() =>
                      setHoveredDeleteEdgeId((prev) => (prev === edge.id ? null : prev))
                    }
                    className="cursor-pointer"
                  >
                    <title>Hapus garis penghubung</title>
                    <circle r={16} fill="transparent" />
                    <circle
                      r={11}
                      fill={isDeleteHovered ? '#EF4444' : darkMode ? '#0F172A' : '#FFFFFF'}
                      stroke={isDeleteHovered ? '#DC2626' : darkMode ? '#991B1B' : '#FCA5A5'}
                      strokeWidth={1.4}
                    />
                    <g
                      fill="none"
                      stroke={isDeleteHovered ? '#FFFFFF' : '#EF4444'}
                      strokeWidth={1.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M-4.5 -2.8 H4.5" />
                      <path d="M-1.8 -2.8 V-4.2 C-1.8 -4.55 -1.55 -4.8 -1.2 -4.8 H1.2 C1.55 -4.8 1.8 -4.55 1.8 -4.2 V-2.8" />
                      <path d="M-3.4 -2.8 L-2.85 3.9 C-2.8 4.4 -2.38 4.8 -1.85 4.8 H1.85 C2.38 4.8 2.8 4.4 2.85 3.9 L3.4 -2.8" />
                      <line x1="-1.1" y1="-0.6" x2="-1.1" y2="2.6" />
                      <line x1="1.1" y1="-0.6" x2="1.1" y2="2.6" />
                    </g>
                  </g>
                )}
              </g>
            );
          })}
          {/* Representative Links ("Perwakilan Penautan") between external nodes and collapsed Frames */}
          {proxyLinks.map((link) => {
            const geom = computeProxyConnectorGeometry(
              link.source.rect,
              link.target.rect,
              link.style
            );
            const crossingFrames = getEdgeCrossingFrames({
              sourceRect: link.source.rect,
              targetRect: link.target.rect,
              expandedFrames: expandedVisibleFrames,
              excludeFrameIds: link.involvedFrameIds,
            });
            const proxyHasCrossing = crossingFrames.length > 0;
            const proxyMaskId = `proxy-frame-mask-${link.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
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

            const isHoveredProxy = hoveredProxyKey === link.key;
            const badgeLabel = `${link.count} tautan`;
            const badgeW = 24 + badgeLabel.length * 6.2;
            const badgeH = 22;
            const handleExpandProxyFrames = (e: React.SyntheticEvent) => {
              if (isPresenting || tool === 'pan' || spacePressed) return;
              e.stopPropagation();
              setHoveredProxyKey(null);
              for (const fid of link.involvedFrameIds) {
                onUpdateFrame(fid, { collapsed: false }, true);
              }
              if (link.involvedFrameIds[0]) {
                onSelectFrame(link.involvedFrameIds[0]);
              }
            };
            const proxyTooltip = `Perwakilan penautan ke ${link.involvedFrameTitles.join(' & ')} (${badgeLabel}) — klik untuk bentangkan frame`;

            return (
              <g key={`proxy-${link.key}`} className="pointer-events-auto">
                {proxyHasCrossing && (
                  <>
                    <defs>
                      <mask
                        id={proxyMaskId}
                        maskUnits="userSpaceOnUse"
                        x={svgBounds.minX}
                        y={svgBounds.minY}
                        width={svgBounds.width}
                        height={svgBounds.height}
                      >
                        <rect
                          x={svgBounds.minX}
                          y={svgBounds.minY}
                          width={svgBounds.width}
                          height={svgBounds.height}
                          fill="white"
                        />
                        {crossingFrames.map((cf) => (
                          <rect
                            key={`proxy-mask-rect-${cf.id}`}
                            x={cf.x}
                            y={cf.y}
                            width={cf.width}
                            height={cf.height}
                            rx={16}
                            ry={16}
                            fill="black"
                          />
                        ))}
                      </mask>
                    </defs>
                    <path
                      d={geom.pathD}
                      fill="none"
                      stroke={link.color}
                      strokeOpacity={isHoveredProxy ? 0.35 : 0.18}
                      strokeWidth={1.8}
                      strokeDasharray="4 5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="pointer-events-none"
                    />
                  </>
                )}

                <g mask={proxyHasCrossing ? `url(#${proxyMaskId})` : undefined}>
                  <path
                    d={geom.pathD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={18}
                    className={isPresenting ? 'pointer-events-none' : 'cursor-pointer'}
                    onMouseEnter={() => setHoveredProxyKey(link.key)}
                    onMouseLeave={() => setHoveredProxyKey(null)}
                    onPointerDown={(e) => {
                      if (!isPresenting && tool !== 'pan' && !spacePressed && e.button === 0) {
                        e.stopPropagation();
                      }
                    }}
                    onClick={handleExpandProxyFrames}
                  >
                    <title>{proxyTooltip}</title>
                  </path>

                  {isHoveredProxy && (
                    <path
                      d={geom.pathD}
                      fill="none"
                      stroke={link.color}
                      strokeOpacity={0.22}
                      strokeWidth={8}
                      strokeLinecap="round"
                      className="pointer-events-none"
                    />
                  )}

                  <path
                    d={geom.pathD}
                    fill="none"
                    stroke={link.color}
                    strokeWidth={isHoveredProxy ? 2.8 : 2.2}
                    strokeDasharray="6 4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="pointer-events-none transition-colors"
                  />

                  {/* Source border anchor (double-ring socket for collapsed frame, dot for node) */}
                  {link.source.kind === 'frame' ? (
                    <g className="pointer-events-none">
                      <circle
                        cx={geom.p1.x}
                        cy={geom.p1.y}
                        r={5.5}
                        fill={darkMode ? '#0F172A' : '#FFFFFF'}
                        stroke={link.color}
                        strokeWidth={2}
                      />
                      <circle cx={geom.p1.x} cy={geom.p1.y} r={2.2} fill={link.color} />
                    </g>
                  ) : (
                    <circle
                      cx={geom.p1.x}
                      cy={geom.p1.y}
                      r={3}
                      fill={link.color}
                      className="pointer-events-none"
                    />
                  )}

                  {/* Target border anchor (double-ring socket for collapsed frame, dot for node) */}
                  {link.target.kind === 'frame' ? (
                    <g className="pointer-events-none">
                      <circle
                        cx={geom.p2.x}
                        cy={geom.p2.y}
                        r={5.5}
                        fill={darkMode ? '#0F172A' : '#FFFFFF'}
                        stroke={link.color}
                        strokeWidth={2}
                      />
                      <circle cx={geom.p2.x} cy={geom.p2.y} r={2.2} fill={link.color} />
                    </g>
                  ) : (
                    <circle
                      cx={geom.p2.x}
                      cy={geom.p2.y}
                      r={3}
                      fill={link.color}
                      className="pointer-events-none"
                    />
                  )}
                </g>

                {/* Interactive representative link pill badge (clicks expand collapsed frame) */}
                <g
                  role={isPresenting ? undefined : 'button'}
                  tabIndex={isPresenting ? undefined : 0}
                  aria-label={proxyTooltip}
                  transform={`translate(${badgePos.x}, ${badgePos.y}) scale(${isHoveredProxy ? 1.06 : 1})`}
                  style={{ pointerEvents: isPresenting ? 'none' : 'all' }}
                  onMouseEnter={() => setHoveredProxyKey(link.key)}
                  onMouseLeave={() => setHoveredProxyKey(null)}
                  onPointerDown={(e) => {
                    if (!isPresenting) e.stopPropagation();
                  }}
                  onClick={handleExpandProxyFrames}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleExpandProxyFrames(e);
                    }
                  }}
                  className={isPresenting ? 'pointer-events-none' : 'cursor-pointer'}
                >
                  <title>{proxyTooltip}</title>
                  <rect
                    x={-badgeW / 2}
                    y={-badgeH / 2}
                    width={badgeW}
                    height={badgeH}
                    rx={badgeH / 2}
                    fill={isHoveredProxy ? link.color : darkMode ? '#0F172A' : '#FFFFFF'}
                    stroke={link.color}
                    strokeWidth={1.5}
                  />
                  {/* Mini link icon on left side of badge */}
                  <g
                    transform={`translate(${-badgeW / 2 + 12}, 0)`}
                    fill="none"
                    stroke={isHoveredProxy ? '#FFFFFF' : link.color}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M-2.2 1.2 L-3.2 2.2 A2.1 2.1 0 0 0 -0.2 5.2 L1.4 3.6 A2.1 2.1 0 0 0 1.4 0.6" transform="translate(0 -2.4)" />
                    <path d="M2.2 -1.2 L3.2 -2.2 A2.1 2.1 0 0 0 0.2 -5.2 L-1.4 -3.6 A2.1 2.1 0 0 0 -1.4 -0.6" transform="translate(0 2.4)" />
                  </g>
                  <text
                    x={7}
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={isHoveredProxy ? '#FFFFFF' : darkMode ? '#F1F5F9' : '#0F172A'}
                    fontSize={10.5}
                    fontWeight={700}
                    fontFamily='"Plus Jakarta Sans", sans-serif'
                  >
                    {badgeLabel}
                  </text>
                </g>
              </g>
            );
          })}
          </svg>
        </div>

        {/* Grouping Frame Interactive Chrome Layer (headers, drag borders & resize handles strictly ABOVE edges, below Nodes) */}
        {orderedFrames.map((frame) => (
          <CanvasFrameBox
            key={`chrome-${frame.id}`}
            layerMode="chrome"
            frame={frame}
            groupedNodeCount={frameNodeCounts.get(frame.id) ?? 0}
            externalLinkCount={externalLinkCounts.get(frame.id) ?? 0}
            isSelected={selectedFrameId === frame.id}
            isDropTarget={dropTargetFrameId === frame.id}
            isProxyHighlighted={hoveredProxyFrameIds.has(frame.id)}
            isPresenting={isPresenting}
            tool={tool}
            darkMode={darkMode}
            onSelect={onSelectFrame}
            onStartDrag={handleStartFrameDrag}
            onStartResize={handleStartFrameResize}
            onUpdateFrame={onUpdateFrame}
            onFitToNodes={onFitFrameToNodes}
            onOrganizeFrame={onOrganizeFrame}
            onDeleteFrame={onDeleteFrame}
          />
        ))}

        {/* Alignment Snap Guide Lines while dragging inside/near Frame */}
        {textAlignGuides && (
          <div className="absolute top-0 left-0 pointer-events-none z-[18]">
            {textAlignGuides.guideX !== null && (
              <div
                style={{
                  transform: `translate3d(${textAlignGuides.guideX}px, ${
                    textAlignGuides.frame
                      ? textAlignGuides.frame.y + 40
                      : (textAlignGuides.spanY ?? 0) - 180
                  }px, 0)`,
                  height: `${
                    textAlignGuides.frame
                      ? Math.max(40, textAlignGuides.frame.height - 48)
                      : 440
                  }px`,
                }}
                className="absolute top-0 left-0 w-px border-l border-dashed border-blue-500/80"
              />
            )}
            {textAlignGuides.guideY !== null && (
              <div
                style={{
                  transform: `translate3d(${
                    textAlignGuides.frame
                      ? textAlignGuides.frame.x + 12
                      : (textAlignGuides.spanX ?? 0) - 200
                  }px, ${textAlignGuides.guideY}px, 0)`,
                  width: `${
                    textAlignGuides.frame
                      ? Math.max(40, textAlignGuides.frame.width - 24)
                      : 480
                  }px`,
                }}
                className="absolute top-0 left-0 h-px border-t border-dashed border-blue-500/80"
              />
            )}
          </div>
        )}

        {/* Nodes */}
        {visibleNodes.map((node) => {
          const remoteSelectors = peers.filter(
            (p) => p.clientId !== clientId && p.selectedNodeId === node.id
          );
          const activeWarn =
            textDragWarning && textDragWarning.nodeId === node.id
              ? textDragWarning.message
              : null;
          return (
            <CanvasNodeCard
              key={node.id}
              node={node}
              isSelected={selectedNodeId === node.id}
              isConnectSource={connectSourceId === node.id}
              isPresenting={isPresenting}
              darkMode={darkMode}
              autoEdit={autoEditNodeId === node.id}
              outsideFrameWarning={Boolean(activeWarn)}
              dragWarningLabel={activeWarn}
              tool={tool}
              zoom={zoom}
              childCount={childCounts.get(node.id) ?? 0}
              remoteSelectors={remoteSelectors}
              onSelect={(id) => onSelectNode(id)}
              onFocusTextTarget={onFocusTextTarget}
              onTextSelectionChange={onTextSelectionChange}
              onAutoEditConsumed={onClearAutoEdit}
              onStartDrag={handleStartNodeDrag}
              onStartResizeWidth={handleStartNodeResizeWidth}
              onUpdateNode={onUpdateNode}
              onSpawnChild={onSpawnChild}
              onConnectClick={onConnectClick}
              onOpenMediaModal={onOpenMediaModal}
              onMeasureHeight={handleMeasureNodeHeight}
            />
          );
        })}

        {/* Live Collaborator Cursors */}
        {peers
          .filter((p) => p.clientId !== clientId && p.cursor)
          .map((peer) => (
            <div
              key={peer.clientId}
              style={{
                transform: `translate3d(${peer.cursor!.x}px, ${peer.cursor!.y}px, 0)`,
              }}
              className="absolute top-0 left-0 pointer-events-none z-50 transition-transform duration-75"
            >
              <svg width="18" height="18" viewBox="0 0 18 18" className="drop-shadow-xs">
                <path
                  d="M2 2 L15 7.5 L9.5 9.5 L7.5 15 Z"
                  fill={peer.color}
                  stroke="#FFFFFF"
                  strokeWidth="1.2"
                />
              </svg>
              <div
                style={{ backgroundColor: peer.color }}
                className="ml-3 -mt-1 px-2 py-0.5 rounded text-[11px] font-medium text-white whitespace-nowrap shadow-xs"
              >
                {peer.name}
              </div>
            </div>
          ))}
      </div>
    </div>
  );
};
