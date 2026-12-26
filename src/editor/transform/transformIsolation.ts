import { IDENTITY_TRANSFORM, type ResolvedNode } from '../../compositor/resolve';
import { isLayerSourceNode } from '../layers/recipeLayers';
import { BLACK_PIXEL, constantResolvedTexture } from '../sticker/stickerSurface';

/** A layer can appear in an early wear branch and again in the final colour branch. Pick the last, which the finished paint shows. */
export function preferredLayerOccurrenceIndex(
  targets: readonly { readonly sourceKey: string }[],
  active: { readonly sourceKey: string } | null,
): number {
  return active ? targets.findLastIndex((target) => target.sourceKey === active.sourceKey) : -1;
}

/** Active texture and its adjacent select mask, aligned with the editor's layer traversal. */
export function collectResolvedLayerIsolationNodes(
  node: ResolvedNode,
  output: (ResolvedNode | undefined)[] = [],
): (ResolvedNode | undefined)[] {
  if (node.type === 'select') output.push(undefined);
  if ('nodes' in node) node.nodes.forEach((child, index) => {
    if (child.type !== 'select') {
      collectResolvedLayerIsolationNodes(child, output);
      return;
    }
    const preceding = index > 0 ? node.nodes[index - 1] : undefined;
    output.push(preceding && isLayerSourceNode(preceding) ? {
      type: 'combine_lerp',
      ...IDENTITY_TRANSFORM,
      nodes: [constantResolvedTexture(BLACK_PIXEL), preceding, child],
    } : undefined);
  });
  return output;
}
