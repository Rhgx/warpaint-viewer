import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { RecipeNode } from '../compositor/types';
import { stickerCoverageQuad } from '../editor/sticker/stickerGeometry';

const FLAGS_OFFSET = 20;
const FLAG_CLAMP = 0x4 | 0x8;
const FLAG_BORDER = 0x20000000;

const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const;

function viewOf(bytes: Uint8Array): DataView | null {
  const isVtf = bytes.length > FLAGS_OFFSET + 4 && bytes[0] === 0x56 && bytes[1] === 0x54 && bytes[2] === 0x46 && bytes[3] === 0;
  return isVtf ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
}

/** Whether TF2 repeats this texture past its edges. Other image formats have no such setting. */
export function vtfRepeats(bytes: Uint8Array): boolean {
  const flags = viewOf(bytes)?.getUint32(FLAGS_OFFSET, true);
  return flags !== undefined && !(flags & FLAG_BORDER) && (flags & FLAG_CLAMP) !== FLAG_CLAMP;
}

/** A copy of a VTF that is transparent past its edges, with the flags Valve gives its own stickers. */
export function endVtfAtEdges(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  const view = viewOf(copy);
  view?.setUint32(FLAGS_OFFSET, view.getUint32(FLAGS_OFFSET, true) | FLAG_CLAMP | FLAG_BORDER, true);
  return copy;
}

function coversWeapon(node: Extract<RecipeNode, { type: 'apply_sticker' }>): boolean {
  const { tl, tr, bl } = stickerCoverageQuad({ tl: node.destTl ?? [0, 0], tr: node.destTr ?? [1, 0], bl: node.destBl ?? [0, 1] });
  const u = [tr[0] - tl[0], tr[1] - tl[1]];
  const v = [bl[0] - tl[0], bl[1] - tl[1]];
  const det = u[0] * v[1] - u[1] * v[0];
  return CORNERS.every(([x, y]) => {
    const a = ((x - tl[0]) * v[1] - (y - tl[1]) * v[0]) / det;
    const b = ((y - tl[1]) * u[0] - (x - tl[0]) * u[1]) / det;
    return Math.min(a, b) > -0.001 && Math.max(a, b) < 1.001;
  });
}

/** The stickers that do not cover their weapon. One that a layer also tiles is left out, since both read the same file. */
export function placedStickerRefs(recipes: readonly RecipeNode[]): string[] {
  const placed = new Set<string>();
  const tiled = new Set<string>();
  const visit = (node: RecipeNode) => {
    if (node.type === 'texture_lookup') tiled.add(node.texture);
    else if (node.type === 'select') tiled.add(node.groups);
    else {
      if (node.type === 'apply_sticker' && !coversWeapon(node)) {
        for (const { base } of node.stickers) if (base) placed.add(base);
      }
      node.nodes.forEach(visit);
    }
  };
  recipes.forEach(visit);
  return [...placed].filter((ref) => !tiled.has(ref));
}

interface StickerEdgeChoice {
  packageName: string;
  choice: 'end' | 'repeat' | null;
}

export const NO_STICKER_EDGE_CHOICE: StickerEdgeChoice = { packageName: '', choice: null };

/** What the user picked for the mounted package, kept because the package itself survives a reload. */
export const useStickerEdgeChoice = create<StickerEdgeChoice>()(
  persist(() => NO_STICKER_EDGE_CHOICE, { name: 'warpaint-viewer:sticker-edges', version: 1 }),
);
