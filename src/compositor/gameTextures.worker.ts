/// <reference lib="webworker" />

import { decodeGameTextureParts } from './gameTextureFormat';

self.onmessage = async (event: MessageEvent<{ id: number; parts: ArrayBuffer[] }>) => {
  const { id, parts } = event.data;
  try {
    const texture = await decodeGameTextureParts(parts);
    self.postMessage({ id, texture }, texture.levels.map((level) => level.data.buffer));
  } catch (cause) {
    self.postMessage({ id, error: cause instanceof Error ? cause.message : String(cause) });
  }
};
