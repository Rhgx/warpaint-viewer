import type { RecipeNode } from '../../compositor/types';
import { groupId, type ResolvedNode, type ResolvedSticker } from '../../compositor/resolve';
import { protoTextureReference } from '../sticker/stickerTargets';

interface ResolvedGroupSelect {
  groups: string;
  select: number[];
  textureRef?: string;
}

function resolvedTextureReferences(node: RecipeNode): string[] {
  if (node.type === 'texture_lookup') return [node.texture];
  return 'nodes' in node ? node.nodes.flatMap(resolvedTextureReferences) : [];
}

export function collectResolvedGroupSelects(node: RecipeNode, output: ResolvedGroupSelect[] = []): ResolvedGroupSelect[] {
  if (node.type === 'select') output.push({ groups: node.groups, select: node.select.map(groupId) });
  if ('nodes' in node) node.nodes.forEach((child, index) => {
    if (child.type !== 'select') {
      collectResolvedGroupSelects(child, output);
      return;
    }
    const refs = index > 0 ? resolvedTextureReferences(node.nodes[index - 1]) : [];
    output.push({
      groups: child.groups,
      select: child.select.map(groupId),
      ...(refs.length > 0 ? { textureRef: refs.at(-1) } : {}),
    });
  });
  return output;
}

type LayerSource<T> = Extract<T, { type: 'texture_lookup' | 'combine_multiply' | 'combine_add' | 'combine_lerp' }>;

/** A texture or combine that can supply the texture a following select masks. Generic, so callers keep their node type. */
export function isLayerSourceNode<T extends { readonly type: string }>(node: T): node is LayerSource<T> {
  return node.type === 'texture_lookup'
    || node.type === 'combine_multiply'
    || node.type === 'combine_add'
    || node.type === 'combine_lerp';
}

/** Same traversal as collectResolvedGroupSelects(), returning each select's preceding texture or combine node. Position-aligned with it. */
export function collectLayerTextureNodes<T extends { readonly type: string; readonly nodes?: readonly T[] }>(
  node: T,
  output: (LayerSource<T> | undefined)[] = [],
): (LayerSource<T> | undefined)[] {
  if (node.type === 'select') output.push(undefined);
  node.nodes?.forEach((child, index, siblings) => {
    if (child.type !== 'select') {
      collectLayerTextureNodes(child, output);
      return;
    }
    const preceding = index > 0 ? siblings[index - 1] : undefined;
    output.push(preceding && isLayerSourceNode(preceding) ? preceding : undefined);
  });
  return output;
}

export function findRecipeTextureNode(node: RecipeNode, textureRef: string): Extract<RecipeNode, { type: 'texture_lookup' }> | null {
  let result = node.type === 'texture_lookup'
    && protoTextureReference(node.texture) === protoTextureReference(textureRef)
    ? node
    : null;
  if ('nodes' in node) {
    for (const child of node.nodes) result = findRecipeTextureNode(child, textureRef) ?? result;
  }
  return result;
}

/** A wrapped sticker comes before its wrapper, as in discoverStickerPlacementTargets(). */
export function collectAppliedStickers(node: ResolvedNode, output: ResolvedSticker[] = []): ResolvedSticker[] {
  if ('nodes' in node) for (const child of node.nodes) collectAppliedStickers(child, output);
  if (node.type === 'apply_sticker') output.push(node);
  return output;
}
