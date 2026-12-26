import type { DataTextureLoaderTexData } from 'three';

import type { DecodedImage } from '../export/decodeImage';
import { encodeRgbaPng } from '../source/png';
import { applyAlphaMask } from './alphaMask';

export async function encodeTgaPixels(parsed: DataTextureLoaderTexData): Promise<ArrayBuffer> {
  if (!parsed.data || !parsed.width || !parsed.height) {
    throw new Error('This TGA has no readable pixel data.');
  }
  return encodeRgbaPng(Uint8Array.from(parsed.data), parsed.width, parsed.height);
}

/** Encodes the color image with its alpha taken from a mask of the same size, writing the merge into `color`. */
export function encodeWithAlphaMask(color: DecodedImage, mask: Uint8Array): Promise<ArrayBuffer> {
  applyAlphaMask(color.pixels, mask);
  return encodeRgbaPng(color.pixels, color.width, color.height);
}
