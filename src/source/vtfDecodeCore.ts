import { decodeVTF, parseVTFHeader, type VTFHeader } from '../../tools/lib/vtf-core.mjs';
import { MAX_DECODED_PIXELS } from './limits';
import { encodeRgbaPng } from './png';
import { opaqueRgbaThumbnail, SOURCE_THUMBNAIL_SIDE } from './thumbnail';

export interface DecodedVtfPng {
  png: ArrayBuffer;
  thumbnailPng: ArrayBuffer;
  header: VTFHeader;
}

export class VtfDecodeError extends Error {
  readonly header: VTFHeader | undefined;

  constructor(message: string, header?: VTFHeader) {
    super(message);
    this.name = 'VtfDecodeError';
    this.header = header;
  }
}

/**
 * Parses, bounds-checks, decodes and PNG-encodes one VTF with its thumbnail. Shared by the
 * main-thread fallback and the worker so both apply the same limits and errors. Failures
 * throw VtfDecodeError, carrying the header if it was already parsed.
 */
export async function decodeVtfToPngPair(bytes: Uint8Array): Promise<DecodedVtfPng> {
  let header: VTFHeader | undefined;
  try {
    header = parseVTFHeader(bytes);
    if (header.width * header.height > MAX_DECODED_PIXELS) {
      throw new Error(`VTF dimensions ${header.width} x ${header.height} exceed the 16 megapixel limit.`);
    }
    const decoded = decodeVTF(bytes);
    const [png, thumbnailPng] = await Promise.all([
      encodeRgbaPng(decoded.rgba, decoded.width, decoded.height),
      encodeRgbaPng(
        opaqueRgbaThumbnail(decoded.rgba, decoded.width, decoded.height),
        SOURCE_THUMBNAIL_SIDE,
        SOURCE_THUMBNAIL_SIDE,
      ),
    ]);
    return { png, thumbnailPng, header };
  } catch (cause) {
    throw new VtfDecodeError(
      cause instanceof Error ? cause.message : 'The image data could not be decoded.',
      header,
    );
  }
}
