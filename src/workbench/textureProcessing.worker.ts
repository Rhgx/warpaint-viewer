/// <reference lib="webworker" />

import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import type { DecodedImage } from '../export/decodeImage';
import { decodePsd } from './psd';
import { encodeTgaPixels, encodeWithAlphaMask } from './texturePixels';

interface DecodeTgaRequest {
  id: number;
  kind: 'decode-tga';
  bytes: ArrayBuffer;
}

interface DecodePsdRequest {
  id: number;
  kind: 'decode-psd';
  file: Blob;
}

interface MergeAlphaRequest {
  id: number;
  kind: 'merge-alpha';
  color: DecodedImage;
  mask: Uint8Array;
}

type ProcessingRequest = DecodeTgaRequest | DecodePsdRequest | MergeAlphaRequest;

function fail(id: number, cause: unknown): void {
  const message = cause instanceof Error
    ? cause.message
    : 'The texture could not be processed.';
  self.postMessage({ id, ok: false, message });
}

function toPng(request: ProcessingRequest): Promise<ArrayBuffer> {
  switch (request.kind) {
    case 'decode-tga': return encodeTgaPixels(new TGALoader().parse(request.bytes));
    case 'decode-psd': return decodePsd(request.file);
    case 'merge-alpha': return encodeWithAlphaMask(request.color, request.mask);
  }
}

self.onmessage = async (event: MessageEvent<ProcessingRequest>) => {
  const { id } = event.data;
  try {
    const result = await toPng(event.data);
    self.postMessage({ id, ok: true, result }, [result]);
  } catch (cause) {
    fail(id, cause);
  }
};
