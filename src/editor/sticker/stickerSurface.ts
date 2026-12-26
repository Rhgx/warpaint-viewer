import { IDENTITY_TRANSFORM, type ResolvedNode, type ResolvedSticker, type ResolvedTexture } from '../../compositor/resolve';
import type { RecipeNode } from '../../compositor/types';

export const BLACK_PIXEL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22%3E%3Cpath d=%22M0 0h1v1H0z%22/%3E%3C/svg%3E';
const WHITE_PIXEL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22%3E%3Cpath fill=%22white%22 d=%22M0 0h1v1H0z%22/%3E%3C/svg%3E';

export interface ResolvedGroupStickerContext {
  /** Full paint with only the selected group sticker removed. */
  readonly base: ResolvedNode;
  /** Selector branch with only the selected group sticker removed. */
  readonly selectorBase: ResolvedNode;
  /** Full paint if this selector contributes zero at every UV. */
  readonly endpointZero: ResolvedNode;
  /** Full paint if this selector contributes one at every UV. */
  readonly endpointOne: ResolvedNode;
  readonly sticker: ResolvedSticker;
}

/** Clone only the resolved nodes whose source reference changes. */
export function mapResolvedTextureReferences(
  node: ResolvedNode,
  mapReference: (reference: string) => string,
): ResolvedNode {
  switch (node.type) {
    case 'texture_lookup': {
      const texture = mapReference(node.texture);
      return texture === node.texture ? node : { ...node, texture };
    }
    case 'select': {
      const groups = mapReference(node.groups);
      return groups === node.groups ? node : { ...node, groups };
    }
    case 'apply_sticker': {
      const base = mapReference(node.base);
      const spec = node.spec ? mapReference(node.spec) : undefined;
      const nodes = node.nodes.map((child) => mapResolvedTextureReferences(child, mapReference));
      return base === node.base && spec === node.spec && nodes.every((child, index) => child === node.nodes[index])
        ? node
        : { ...node, base, spec, nodes };
    }
    default: {
      const nodes = node.nodes.map((child) => mapResolvedTextureReferences(child, mapReference));
      return nodes.every((child, index) => child === node.nodes[index]) ? node : { ...node, nodes };
    }
  }
}

export function constantResolvedTexture(texture: string): ResolvedTexture {
  return { type: 'texture_lookup', texture, ...IDENTITY_TRANSFORM };
}

function replaceResolvedNode(root: ResolvedNode, path: readonly number[], replacement: ResolvedNode): ResolvedNode {
  if (path.length === 0) return replacement;
  if (!('nodes' in root)) return root;
  const [childIndex, ...remaining] = path;
  const child = root.nodes[childIndex];
  if (!child) return root;
  const nextChild = replaceResolvedNode(child, remaining, replacement);
  if (nextChild === child) return root;
  const nodes = root.nodes.slice();
  nodes[childIndex] = nextChild;
  return { ...root, nodes };
}

/** The innermost selector branch around a node, with its path from the root. */
interface SelectorBranch {
  readonly node: ResolvedNode;
  readonly path: number[];
}

/**
 * Describe one group sticker without sampling its destination. The Viewer rebuilds the selector change
 * from the original mask at any destination, so nearby stickers and clipped source pixels are not baked in.
 */
export function resolvedGroupStickerContext(
  root: ResolvedNode,
  target: ResolvedSticker | readonly ResolvedSticker[],
): ResolvedGroupStickerContext | null {
  const targets = new Set<ResolvedNode>(Array.isArray(target) ? target : [target]);
  const matches: { target: ResolvedSticker; targetPath: number[]; selector: SelectorBranch }[] = [];

  const visit = (node: ResolvedNode, path: number[], selector: SelectorBranch | null): void => {
    if (selector && node.type === 'apply_sticker' && targets.has(node)) {
      matches.push({ target: node, targetPath: path, selector });
      return;
    }
    if (!('nodes' in node)) return;
    node.nodes.forEach((child, childIndex) => {
      const childPath = [...path, childIndex];
      visit(child, childPath, node.type === 'combine_lerp' && childIndex === 2 ? { node: child, path: childPath } : selector);
    });
  };

  visit(root, [], null);
  const first = matches[0];
  if (!first?.target.nodes[0]) return null;
  const relativeTargetPath = first.targetPath.slice(first.selector.path.length);
  let base = root;
  for (const match of matches) {
    const replacement = match.target.nodes[0];
    if (replacement) base = replaceResolvedNode(base, match.targetPath, replacement);
  }
  const selectorBase = replaceResolvedNode(first.selector.node, relativeTargetPath, first.target.nodes[0]);
  const selectorPaths = [...new Map(matches.map(({ selector: { path } }) => [path.join('/'), path])).values()];
  let endpointZero = root;
  let endpointOne = root;
  for (const path of selectorPaths) {
    endpointZero = replaceResolvedNode(endpointZero, path, constantResolvedTexture(BLACK_PIXEL));
    endpointOne = replaceResolvedNode(endpointOne, path, constantResolvedTexture(WHITE_PIXEL));
  }
  return {
    base,
    selectorBase,
    endpointZero,
    endpointOne,
    sticker: first.target,
  };
}

/**
 * Convert a compositor readback to 2D canvas rows. Rows stay in compositor order, where the first row is
 * UV v=0 and the visual top, so the 2D editor, compositor and mesh share one UV convention.
 */
export function compositorReadbackToEditorPixels(
  readback: Uint8ClampedArray,
  width: number,
  height: number,
  forceOpaque = true,
): Uint8ClampedArray {
  const expectedLength = width * height * 4;
  if (readback.length !== expectedLength) throw new Error('The composed surface readback has an invalid size.');
  const pixels = new Uint8ClampedArray(readback);
  // Compositor alpha is a material mask, not transparency; isolated group-sticker artwork uses alpha to mark its block.
  if (forceOpaque) {
    for (let alpha = 3; alpha < pixels.length; alpha += 4) pixels[alpha] = 255;
  }
  return pixels;
}

/** Remove every authored wear-branch occurrence owned by one logical sticker. */
export function recipeWithoutStickerOccurrences(
  root: RecipeNode | null | undefined,
  occurrences: readonly number[],
): RecipeNode | null {
  if (!root) return null;
  const selected = new Set(occurrences);
  let index = 0;
  let removed = false;

  const visit = (node: RecipeNode): RecipeNode => {
    if (node.type === 'apply_sticker' && selected.has(index++)) {
      const base = node.nodes[0];
      if (!base) return node;
      removed = true;
      return visit(base);
    }
    if (!('nodes' in node)) return node;
    const nodes = node.nodes.map(visit);
    return nodes.some((child, childIndex) => child !== node.nodes[childIndex]) ? { ...node, nodes } : node;
  };

  const result = visit(root);
  return removed ? result : null;
}
