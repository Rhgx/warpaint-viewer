import type { RgbaImageDataLike } from './groupSampling';
import { decodeImageExact, decodeImageThumbnailExact } from '../../export/decodeImage';

const LAYER_COLOR_THUMBNAIL_SIDE = 32;

/** Decode an image URL into CPU-readable pixels, keeping the RGB under transparent alpha as the compositor does. */
export async function loadRgbaImageData(url: string): Promise<ImageData> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load the image (${response.status}).`);
  const { width, height, pixels } = await decodeImageExact(await response.blob());
  return new ImageData(new Uint8ClampedArray(pixels), width, height);
}

/** Decode a fixed 32x32 colour thumbnail, never a full paint texture; that is enough to pick a legible layer cue. */
export async function loadRgbaThumbnail(url: string): Promise<RgbaImageDataLike> {
  const decoded = await decodeImageThumbnailExact(
    url,
    LAYER_COLOR_THUMBNAIL_SIDE,
    LAYER_COLOR_THUMBNAIL_SIDE,
  );
  return { width: decoded.width, height: decoded.height, data: decoded.pixels };
}

/** Turn decoded thumbnail pixels into a browser-displayable image URL. */
export function rgbaThumbnailDataUrl(
  thumbnail: RgbaImageDataLike,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = thumbnail.width;
  canvas.height = thumbnail.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot display texture thumbnails.');
  const pixels = Uint8ClampedArray.from(thumbnail.data);
  for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
  context.putImageData(new ImageData(pixels, thumbnail.width, thumbnail.height), 0, 0);
  return canvas.toDataURL('image/png');
}
