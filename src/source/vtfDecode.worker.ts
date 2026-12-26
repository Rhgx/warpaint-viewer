/// <reference lib="webworker" />

import { decodeVtfToPngPair, VtfDecodeError } from './vtfDecodeCore';

interface DecodeRequest {
  id: number;
  bytes: ArrayBuffer;
}

function failure(id: number, cause: unknown): void {
  const message = cause instanceof Error ? cause.message : 'The image data could not be decoded.';
  const header = cause instanceof VtfDecodeError ? cause.header : undefined;
  self.postMessage({ id, ok: false, message, header });
}

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { id, bytes } = event.data;
  try {
    const result = await decodeVtfToPngPair(new Uint8Array(bytes));
    self.postMessage({ id, ok: true, result }, [result.png, result.thumbnailPng]);
  } catch (cause) {
    failure(id, cause);
  }
};
