import { decodeVTFCubemap, parseVTFHeader, type VTFHeader } from '../../tools/lib/vtf-core.mjs';
import { MAX_DECODED_PIXELS } from './limits';
import { encodeRgbaPng } from './png';
import { decodeVtfToPngPair, VtfDecodeError, type DecodedVtfPng } from './vtfDecodeCore';
import { createWorkerClient } from './workerClient';

export { VtfDecodeError };

interface DecodeFailure {
  id: number;
  ok: false;
  message: string;
  header?: VTFHeader;
}

const requestDecode = createWorkerClient<DecodedVtfPng, DecodeFailure>(
  () => new Worker(new URL('./vtfDecode.worker.ts', import.meta.url), { type: 'module' }),
  ({ message, header }) => new VtfDecodeError(message, header),
);

/** Decode and losslessly PNG-encode an imported VTF away from the UI thread. */
export function decodeVtfToPng(bytes: Uint8Array): Promise<DecodedVtfPng> {
  // Copy so the bytes survive a worker failure for the fallback to use.
  const transferable = bytes.slice().buffer;
  return requestDecode({ bytes: transferable }, [transferable], () => decodeVtfToPngPair(bytes));
}

/** Decode the six largest-mip VTF cubemap faces in Three.js CubeTexture order. */
export async function decodeVtfCubemapToPng(bytes: Uint8Array): Promise<ArrayBuffer[]> {
  const header = parseVTFHeader(bytes);
  if (header.width * header.height * 6 > MAX_DECODED_PIXELS) {
    throw new VtfDecodeError('VTF cubemap exceeds the 16 megapixel limit.', header);
  }
  return Promise.all(decodeVTFCubemap(bytes).map((face) => encodeRgbaPng(face.rgba, face.width, face.height)));
}
