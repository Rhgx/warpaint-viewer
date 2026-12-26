/** A CPU-readable decoded group texture, compatible with browser ImageData. */
export interface RgbaImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** Converts a raw 0..255 group byte to the compositor's 1/16 comparison bucket. */
export function groupByteToCompositorBucket(red: number): number | null {
  if (!Number.isFinite(red) || red < 0 || red > 255) return null;
  return Math.floor(red / 16 + 0.5);
}

/** The distinct compositor buckets of raw group ids, without the unused bucket 0. */
export function visibleBuckets(groupIds: readonly number[]): number[] {
  return [...new Set(groupIds
    .map(groupByteToCompositorBucket)
    .filter((bucket): bucket is number => bucket !== null && bucket > 0))];
}

/** Convert a visible 1..16 bucket to a canonical raw selector ID. */
export function rawGroupIdForBucket(bucket: number): number | null {
  if (!Number.isInteger(bucket) || bucket < 1 || bucket > 16) return null;
  return bucket === 16 ? 255 : bucket * 16;
}

/** Return the visible compositor buckets that are actually present in a group texture. */
export function groupBucketsInImage(image: RgbaImageDataLike): number[] {
  const counts = new Uint32Array(17);
  for (let offset = 0; offset < image.width * image.height * 4; offset += 4) {
    const bucket = groupByteToCompositorBucket(image.data[offset]);
    if (bucket !== null && bucket >= 1 && bucket <= 16) counts[bucket] += 1;
  }
  const minimumPixels = Math.max(1, Math.floor(image.width * image.height * 0.0005));
  return Array.from({ length: 16 }, (_, index) => index + 1)
    .filter((bucket) => counts[bucket] >= minimumPixels);
}

/**
 * Compositor bucket at a normalized UV, or null outside the texture. Group textures are unflipped,
 * so v = 0 is the top row, and edge coordinates clamp to the last texel.
 */
export function sampleGroupBucketAtUv(image: RgbaImageDataLike, u: number, v: number): number | null {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  const x = Math.min(image.width - 1, Math.floor(u * image.width));
  const y = Math.min(image.height - 1, Math.floor(v * image.height));
  return groupByteToCompositorBucket(image.data[(y * image.width + x) * 4]);
}
