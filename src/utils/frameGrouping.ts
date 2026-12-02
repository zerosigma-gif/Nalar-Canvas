import { CanvasFrame, CanvasNode } from '../types/canvas';
import { estimateNodeHeight } from './layout';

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
