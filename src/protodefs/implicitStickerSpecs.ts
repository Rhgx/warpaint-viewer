import type { RecipeNode } from '../compositor/types';
import { stickerSpecularRef } from '../workbench/assetSlots';

/** Source derives an omitted sticker specular map from the sticker base name. */
export function applyImplicitStickerSpecs(
  node: RecipeNode,
  hasTexture: (reference: string) => boolean,
): void {
  if (node.type === 'apply_sticker') {
    for (const sticker of node.stickers) {
      if (!sticker.base || sticker.spec) continue;
      const implicit = stickerSpecularRef(sticker.base);
      if (hasTexture(implicit)) sticker.spec = implicit;
    }
  }
  if ('nodes' in node) {
    for (const child of node.nodes) applyImplicitStickerSpecs(child, hasTexture);
  }
}
