import type * as THREE from 'three';
import type { Compositor, ComposeDimensions } from '../../compositor/compositor';
import type { PaintSeed, RecipeNode } from '../../compositor/types';
import { encodeVtf } from '../../export/vtfEncode';
import { findOperationGraphNode, operationGraphChildren } from './operationGraph';
import type { OperationGraph } from './types';

/** Why a graph node cannot be associated with a resolved recipe subtree. */
type OperationGraphRecipeUnavailableReason =
  | 'missing-node'
  | 'output-node'
  | 'opaque-operation-template'
  | 'invalid-authored-node'
  | 'recipe-root-mismatch'
  | 'node-kind-mismatch'
  | 'child-count-mismatch'
  | 'ambiguous-template-expansion'
  | 'target-not-reached';

export interface OperationGraphRecipeUnavailable {
  readonly ok: false;
  readonly reason: OperationGraphRecipeUnavailableReason;
}

interface OperationGraphRecipeMapping {
  readonly ok: true;
  /** The resolved recipe subtree corresponding to the requested authored node. */
  readonly recipe: RecipeNode;
}

export interface OperationGraphRenderResult extends OperationGraphRecipeMapping {
  readonly render: OperationGraphRenderLease;
}

export type OperationGraphRecipeResult = OperationGraphRecipeMapping | OperationGraphRecipeUnavailable;

export interface MapOperationGraphRecipeOptions {
  /** Resolved roots in graph.roots order: one RecipeNode, or an array for multi-root operations. */
  readonly recipeRoots: RecipeNode | readonly RecipeNode[];
}

function isRecipeNode(value: RecipeNode | readonly RecipeNode[]): value is RecipeNode {
  return !Array.isArray(value);
}

function recipeRootList(recipeRoots: RecipeNode | readonly RecipeNode[]): readonly RecipeNode[] {
  if (isRecipeNode(recipeRoots)) return [recipeRoots];
  return recipeRoots;
}

function unavailable(reason: OperationGraphRecipeUnavailableReason): OperationGraphRecipeUnavailable {
  return { ok: false, reason };
}

interface RecipeMappingState {
  targetRecipe?: RecipeNode;
}

function mapAuthoredChildren(
  graph: OperationGraph,
  graphChildren: readonly string[],
  resolvedChildren: readonly RecipeNode[],
  childIndex: number,
  resolvedIndex: number,
  targetNodeId: string,
  state: RecipeMappingState,
): OperationGraphRecipeUnavailable | null {
  if (childIndex === graphChildren.length) {
    return resolvedIndex === resolvedChildren.length ? null : unavailable('child-count-mismatch');
  }

  const childId = graphChildren[childIndex]!;
  const childNode = findOperationGraphNode(graph, childId);
  if (!childNode) return unavailable('missing-node');

  if (childNode.kind === 'operation_template') {
    const before = state.targetRecipe;
    const successes: (RecipeNode | undefined)[] = [];
    let lastFailure = unavailable('child-count-mismatch');
    for (let next = resolvedIndex; next <= resolvedChildren.length; next += 1) {
      const failure = mapAuthoredChildren(graph, graphChildren, resolvedChildren, childIndex + 1, next, targetNodeId, state);
      if (failure) lastFailure = failure;
      else successes.push(state.targetRecipe);
      state.targetRecipe = before;
    }
    if (successes.length === 0) return lastFailure;
    if (successes.length > 1) return unavailable('ambiguous-template-expansion');
    state.targetRecipe = successes[0];
    return null;
  }

  if (resolvedIndex >= resolvedChildren.length) return unavailable('child-count-mismatch');
  const childFailure = mapBranch(graph, childId, resolvedChildren[resolvedIndex]!, targetNodeId, state);
  if (childFailure) return childFailure;
  return mapAuthoredChildren(graph, graphChildren, resolvedChildren, childIndex + 1, resolvedIndex + 1, targetNodeId, state);
}

function mapBranch(
  graph: OperationGraph,
  graphNodeId: string,
  recipe: RecipeNode,
  targetNodeId: string,
  state: RecipeMappingState,
): OperationGraphRecipeUnavailable | null {
  const graphNode = findOperationGraphNode(graph, graphNodeId);
  if (!graphNode) return unavailable('missing-node');
  if (graphNode.kind === 'output') return unavailable('output-node');
  // The resolved recipe already holds the template's expansion, so treat it as a wildcard and keep mapping siblings.
  if (graphNode.kind === 'operation_template') return null;
  if (graphNode.kind === 'invalid') return unavailable('invalid-authored-node');
  if (recipe.type !== graphNode.kind) return unavailable('node-kind-mismatch');

  const graphChildren = operationGraphChildren(graph, graphNodeId);
  const resolvedChildren = 'nodes' in recipe ? recipe.nodes : [];
  const hasOpaqueChild = graphChildren.some((childId) => findOperationGraphNode(graph, childId)?.kind === 'operation_template');
  if (!hasOpaqueChild && graphChildren.length !== resolvedChildren.length) return unavailable('child-count-mismatch');

  if (graphNodeId === targetNodeId) state.targetRecipe = recipe;
  return mapAuthoredChildren(graph, graphChildren, resolvedChildren, 0, 0, targetNodeId, state);
}

/**
 * Pairs a flattened authored graph with the resolved recipe tree. Variables and templates are not
 * resolved here, and a mismatch returns an explicit unavailable state rather than the wrong node.
 */
export function mapOperationGraphNodeToRecipe(
  graph: OperationGraph,
  nodeId: string,
  options: MapOperationGraphRecipeOptions,
): OperationGraphRecipeResult {
  const targetNode = findOperationGraphNode(graph, nodeId);
  if (!targetNode) return unavailable('missing-node');
  if (nodeId === graph.outputId) return unavailable('output-node');
  if (targetNode.kind === 'operation_template') return unavailable('opaque-operation-template');

  const roots = recipeRootList(options.recipeRoots);
  if (roots.length !== graph.roots.length) return unavailable('recipe-root-mismatch');

  const state: RecipeMappingState = {};
  for (let index = 0; index < graph.roots.length; index += 1) {
    const failure = mapBranch(graph, graph.roots[index]!, roots[index]!, nodeId, state);
    if (failure) return failure;
  }
  if (!state.targetRecipe) return unavailable('target-not-reached');
  return { ok: true, recipe: state.targetRecipe };
}

export interface OperationGraphRenderRequest extends MapOperationGraphRecipeOptions {
  readonly graph: OperationGraph;
  readonly nodeId: string;
  readonly seed: PaintSeed;
  readonly dimensions?: ComposeDimensions;
}

/** A composed target whose lifetime is owned explicitly by the caller. */
export interface OperationGraphRenderLease {
  readonly width: number;
  readonly height: number;
  readonly previewBlob: (maxDimension?: number, forceOpaque?: boolean) => Promise<Blob>;
  /** Read compositor bytes in top-to-bottom RGBA order for texture export. */
  readonly readbackRgba: () => Uint8Array;
  /** Return the target to the compositor pool. Call once: the pool does not check for repeats. */
  readonly dispose: () => void;
}

function makeRenderLease(
  compositor: Compositor,
  result: { target: THREE.WebGLRenderTarget; texture: THREE.Texture },
): OperationGraphRenderLease {
  return {
    width: result.target.width,
    height: result.target.height,
    previewBlob: (maxDimension = 1024, forceOpaque = true) => (
      compositor.toPreviewBlob(result.target, maxDimension, forceOpaque)
    ),
    readbackRgba: () => {
      const transfer = compositor.toTransferTexture(result.target);
      try {
        const data = transfer.image.data;
        if (!(data instanceof Uint8Array)) throw new Error('The compositor returned a non-RGBA8 transfer texture.');
        return new Uint8Array(data);
      } finally {
        transfer.dispose();
      }
    },
    dispose: () => compositor.releaseResult(result),
  };
}

/** Compose one mapped graph subtree at the requested paint seed. */
export async function composeOperationGraphNode(
  compositor: Compositor,
  request: OperationGraphRenderRequest,
): Promise<OperationGraphRecipeUnavailable | OperationGraphRenderResult> {
  const mapping = mapOperationGraphNodeToRecipe(request.graph, request.nodeId, request);
  if (!mapping.ok) return mapping;
  const result = await compositor.compose(mapping.recipe, request.seed, request.dimensions);
  return { ...mapping, render: makeRenderLease(compositor, result) };
}

export interface OperationGraphPreviewOptions {
  readonly maxDimension?: number;
  readonly forceOpaque?: boolean;
}

export interface OperationGraphObjectUrlLease {
  readonly url: string;
  /** Revoke the URL. Safe to call more than once. */
  readonly dispose: () => void;
  readonly isDisposed: () => boolean;
}

/** Create an explicitly owned object URL for a preview or exported file. */
function createOperationGraphObjectUrl(blob: Blob): OperationGraphObjectUrlLease {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Object URLs are not available in this environment.');
  }
  const url = URL.createObjectURL(blob);
  let disposed = false;
  return {
    url,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      URL.revokeObjectURL(url);
    },
    isDisposed: () => disposed,
  };
}

/** Encode a composed graph node as a browser-owned PNG object URL. */
export async function operationGraphPreviewObjectUrl(
  render: OperationGraphRenderLease,
  options: OperationGraphPreviewOptions = {},
): Promise<OperationGraphObjectUrlLease> {
  const blob = await render.previewBlob(options.maxDimension ?? 1024, options.forceOpaque ?? true);
  return createOperationGraphObjectUrl(blob);
}

/** Encode a composed graph node as a PNG byte array. */
export async function exportOperationGraphPng(
  render: OperationGraphRenderLease,
  options: OperationGraphPreviewOptions = {},
): Promise<Uint8Array> {
  const blob = await render.previewBlob(options.maxDimension ?? 1024, options.forceOpaque ?? false);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Encode compositor readback bytes as a single-frame VTF. */
export function exportOperationGraphVtf(render: OperationGraphRenderLease): Uint8Array {
  return encodeVtf({ width: render.width, height: render.height, pixels: render.readbackRgba() });
}
