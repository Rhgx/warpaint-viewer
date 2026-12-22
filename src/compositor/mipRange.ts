import type { TextureMetadata } from '../data/types';

/** How many times a texture spans the composite along each of its axes, over every seed. */
export interface TextureRepeat {
  u: [min: number, max: number];
  v: [min: number, max: number];
}

export const ONE_REPEAT: TextureRepeat = { u: [1, 1], v: [1, 1] };

/** Repeat of a seeded UV scale; resolve.ts reads a scale of 0 as 1. */
export function scaleRepeat(scaleUV: readonly [number, number] | undefined): TextureRepeat {
  const [a, b] = (scaleUV ?? [1, 1]).map((scale) => Math.abs(scale) || 1);
  const range: [number, number] = [Math.min(a, b), Math.max(a, b)];
  return { u: range, v: range };
}

/** Repeat of a sticker whose edges span `width` and `height` of the composite. */
export function stickerRepeat(width: number, height: number): TextureRepeat {
  return { u: [1 / width, 1 / width], v: [1 / height, 1 / height] };
}

/**
 * The parts of a game texture that sampling can reach, as part digits: 0 is the full size, 1 is half
 * and 2 is a quarter and below (see tools/build/game-textures.mjs).
 */
export function partsSampled(texture: TextureMetadata, repeat: TextureRepeat, width: number, height: number): string {
  // Textures without mips are always sampled at full size.
  if (texture.noMip || texture.noLod) return '0';
  const u = texture.width / width;
  const v = texture.height / height;
  // Anisotropic sampling picks its level by the less shrunken axis.
  const smallest = (texture.anisotropic ? Math.min : Math.max)(u * repeat.u[0], v * repeat.v[0]);
  const largest = Math.max(u * repeat.u[1], v * repeat.v[1]);
  const from = Math.max(0, Math.floor(Math.log2(smallest)));
  const to = Math.max(from, Math.ceil(Math.log2(largest)));
  return '012'.slice(Math.min(from, 2), Math.min(to, 2) + 1);
}
