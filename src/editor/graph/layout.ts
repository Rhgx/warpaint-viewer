import type {
  OperationGraph,
  OperationGraphLayout,
  OperationGraphLayoutOptions,
  OperationGraphPosition,
} from './types';

const DEFAULT_HORIZONTAL_GAP = 32;
const DEFAULT_VERTICAL_GAP = 28;
const DEFAULT_OUTPUT_GAP = 32;
const DEFAULT_NODE_WIDTH = 240;
const DEFAULT_NODE_HEIGHT = 270;

/** Runtime dimensions used by the editor layout. They are never serialized. */
export interface OperationGraphNodeDimensions {
  readonly width: number;
  readonly height: number;
}

/** Optional sizing inputs layered on top of the stable graph layout options. */
interface OperationGraphLayoutSizingOptions {
  /** Measured React Flow node boxes, keyed by stable operation graph ID. */
  readonly nodeDimensions?: Readonly<Record<string, OperationGraphNodeDimensions>>;
  /** Conservative fallback width for nodes that have not been measured yet. */
  readonly defaultNodeWidth?: number;
  /** Conservative fallback height for nodes that have not been measured yet. */
  readonly defaultNodeHeight?: number;
}

export type OperationGraphLayoutOptionsWithSizing = OperationGraphLayoutOptions & OperationGraphLayoutSizingOptions;

function orderedIncoming(graph: OperationGraph, nodeId: string) {
  return graph.edges
    .filter((edge) => edge.target === nodeId && edge.target !== graph.outputId)
    .sort((a, b) => a.inputIndex - b.inputIndex || a.id.localeCompare(b.id));
}

function positiveDimension(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Deterministic left-to-right layout for an operation forest. Each root owns a disjoint vertical slot,
 * children stack in authored order and parents centre over them, so nodes at one depth never overlap.
 */
export function layoutOperationGraph(
  graph: OperationGraph,
  options: OperationGraphLayoutOptionsWithSizing = {},
): OperationGraphLayout {
  const horizontalGap = positiveDimension(options.horizontalGap, DEFAULT_HORIZONTAL_GAP);
  const verticalGap = positiveDimension(options.verticalGap, DEFAULT_VERTICAL_GAP);
  const outputGap = positiveDimension(options.outputGap, DEFAULT_OUTPUT_GAP);
  const fallbackWidth = positiveDimension(options.defaultNodeWidth, DEFAULT_NODE_WIDTH);
  const fallbackHeight = positiveDimension(options.defaultNodeHeight, DEFAULT_NODE_HEIGHT);
  const measured = options.nodeDimensions;
  const depths = new Map<string, number>();

  const dimensionsOf = (nodeId: string): OperationGraphNodeDimensions => {
    const value = measured?.[nodeId];
    return {
      width: positiveDimension(value?.width, fallbackWidth),
      height: positiveDimension(value?.height, fallbackHeight),
    };
  };

  const childrenOf = (nodeId: string): string[] => orderedIncoming(graph, nodeId)
    .map((edge) => edge.source);

  const depthOf = (nodeId: string): number => {
    const cached = depths.get(nodeId);
    if (cached !== undefined) return cached;
    const children = childrenOf(nodeId);
    const depth = children.length === 0 ? 0 : Math.max(...children.map((child) => depthOf(child) + 1));
    depths.set(nodeId, depth);
    return depth;
  };

  const roots = graph.edges
    .filter((edge) => edge.target === graph.outputId)
    .sort((a, b) => a.inputIndex - b.inputIndex || a.id.localeCompare(b.id))
    .map((edge) => edge.source);
  for (const node of graph.nodes) {
    if (node.id !== graph.outputId) depthOf(node.id);
  }

  // A subtree is as tall as its card or its stacked children, whichever is larger. Memoized to stay linear.
  const subtreeHeights = new Map<string, number>();
  const subtreeHeightOf = (nodeId: string): number => {
    const cached = subtreeHeights.get(nodeId);
    if (cached !== undefined) return cached;
    const ownHeight = dimensionsOf(nodeId).height;
    const children = childrenOf(nodeId);
    const childHeight = children.length === 0
      ? 0
      : children.reduce((sum, child) => sum + subtreeHeightOf(child), 0) + verticalGap * (children.length - 1);
    const result = Math.max(ownHeight, childHeight);
    subtreeHeights.set(nodeId, result);
    return result;
  };

  const columnWidths = new Map<number, number>();
  let deepestDepth = 0;
  for (const node of graph.nodes) {
    if (node.id === graph.outputId) continue;
    const depth = depths.get(node.id) ?? 0;
    deepestDepth = Math.max(deepestDepth, depth);
    columnWidths.set(depth, Math.max(columnWidths.get(depth) ?? 0, dimensionsOf(node.id).width));
  }

  const columnX = new Map<number, number>();
  let nextX = 0;
  for (let depth = 0; depth <= deepestDepth; depth += 1) {
    const width = columnWidths.get(depth) ?? fallbackWidth;
    columnX.set(depth, nextX);
    nextX += width + horizontalGap;
  }

  const positions = new Map<string, OperationGraphPosition>();
  const placed = new Set<string>();
  const placeSubtree = (nodeId: string, top: number): number => {
    if (placed.has(nodeId)) return subtreeHeightOf(nodeId);
    placed.add(nodeId);
    const children = childrenOf(nodeId).filter((child) => !placed.has(child));
    const subtreeHeight = subtreeHeightOf(nodeId);
    const childContentHeight = children.length === 0
      ? 0
      : children.reduce((sum, child) => sum + subtreeHeightOf(child), 0) + verticalGap * (children.length - 1);
    let childTop = top + Math.max(0, (subtreeHeight - childContentHeight) / 2);
    const childBounds: { top: number; bottom: number }[] = [];
    for (const child of children) {
      const childHeight = placeSubtree(child, childTop);
      childBounds.push({ top: childTop, bottom: childTop + childHeight });
      childTop += childHeight + verticalGap;
    }
    const ownHeight = dimensionsOf(nodeId).height;
    const ownTop = childBounds.length === 0
      ? top + (subtreeHeight - ownHeight) / 2
      : (childBounds[0].top + childBounds.at(-1)!.bottom) / 2 - ownHeight / 2;
    positions.set(nodeId, { x: columnX.get(depths.get(nodeId) ?? 0) ?? 0, y: ownTop });
    return subtreeHeight;
  };

  let nextRootTop = 0;
  for (const root of roots) {
    nextRootTop += placeSubtree(root, nextRootTop) + verticalGap;
  }
  // Disconnected nodes still get non-overlapping slots instead of disappearing.
  for (const node of graph.nodes) {
    if (node.id === graph.outputId || placed.has(node.id)) continue;
    nextRootTop += placeSubtree(node.id, nextRootTop) + verticalGap;
  }

  const rootBounds = roots.map((root) => {
    const top = positions.get(root)!.y;
    return { top, bottom: top + dimensionsOf(root).height };
  });
  const outputDimensions = dimensionsOf(graph.outputId);
  const outputX = (columnX.get(deepestDepth) ?? 0) + (columnWidths.get(deepestDepth) ?? fallbackWidth) + outputGap;
  const rootCenter = rootBounds.length === 0
    ? outputDimensions.height / 2
    : (Math.min(...rootBounds.map((bound) => bound.top)) + Math.max(...rootBounds.map((bound) => bound.bottom))) / 2;
  positions.set(graph.outputId, {
    x: outputX,
    y: Math.max(0, rootCenter - outputDimensions.height / 2),
  });

  const layout: Record<string, OperationGraphPosition> = {};
  for (const node of graph.nodes) {
    const position = positions.get(node.id);
    if (position) layout[node.id] = position;
  }
  return layout;
}
