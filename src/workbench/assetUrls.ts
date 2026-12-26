import type { WarpaintAssetOverrides, WarpaintAssetState } from './types';

function assetUrls(asset: WarpaintAssetState): string[] {
  return [asset.color?.dataUrl, asset.alpha?.dataUrl, asset.output].filter((url) => url !== undefined);
}

export function revokeTextureUrl(source: string | undefined): void {
  if (source?.startsWith('blob:')) URL.revokeObjectURL(source);
}

export function revokeReleasedAssetUrls(
  previous: Record<string, WarpaintAssetState>,
  next: Record<string, WarpaintAssetState>,
): void {
  const retained = new Set(Object.values(next).flatMap(assetUrls));
  const released = new Set(Object.values(previous).flatMap(assetUrls));
  for (const source of released) {
    if (!retained.has(source)) revokeTextureUrl(source);
  }
}

export function revokeAssetOverrideCache(cache: Record<string, WarpaintAssetOverrides>): void {
  const released = new Set(Object.values(cache).flatMap((entry) => Object.values(entry.assets).flatMap(assetUrls)));
  for (const source of released) revokeTextureUrl(source);
}
