import assert from 'node:assert/strict';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, test, vi } from 'vitest';
import type { WebGLRenderer } from 'three';

import { decodeGameTextureParts } from '../../../src/compositor/gameTextureFormat';
import { partsSampled, scaleRepeat, stickerRepeat } from '../../../src/compositor/mipRange';
import { TextureCache } from '../../../src/compositor/textureCache';
import type { TextureMetadata } from '../../../src/data/types';

afterEach(() => vi.unstubAllGlobals());

const TEXTURE: TextureMetadata = {
  width: 2048, height: 2048, mipCount: 12,
  clampS: false, clampT: false, pointSample: false, trilinear: false, anisotropic: false, noMip: false, noLod: false,
};

function packed(dxt: number, width: number, height: number, planes: number[]): ArrayBuffer {
  const head = Buffer.alloc(8);
  head.writeUInt8(dxt, 0);
  head.writeUInt8(1, 1);
  head.writeUInt16LE(width, 4);
  head.writeUInt16LE(height, 6);
  return new Uint8Array(zstdCompressSync(Buffer.concat([head, Buffer.from(planes)]))).buffer;
}

test('only the texture sizes a composite can sample are loaded', () => {
  const parts = (scale: [number, number], size = 2048) => partsSampled(TEXTURE, scaleRepeat(scale), size, size);
  assert.equal(parts([1, 1]), '0');
  assert.equal(parts([0.3, 0.8]), '0');
  assert.equal(parts([1.5, 1.5]), '01');
  assert.equal(parts([2, 2]), '1');
  assert.equal(parts([-4, -4]), '2');
  assert.equal(parts([8, 16]), '2');
  assert.equal(parts([1, 5]), '012');
  assert.equal(parts([1, 1], 256), '2');
  assert.equal(partsSampled(TEXTURE, stickerRepeat(0.25, 0.25), 2048, 2048), '2');
  assert.equal(partsSampled({ ...TEXTURE, noMip: true }, scaleRepeat([8, 8]), 2048, 2048), '0');
});

test('packed parts unpack to interleaved DXT blocks', async () => {
  const bytes = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
  // Two DXT5 blocks: 2 x 8 alpha bytes, 2 x 4 endpoint bytes, 2 x 4 index bytes.
  const dxt5 = await decodeGameTextureParts([packed(5, 8, 4, bytes(0, 32)), packed(5, 4, 2, bytes(100, 16))]);
  assert.equal(dxt5.dxt, 5);
  assert.deepEqual(dxt5.levels.map(({ width, height }) => [width, height]), [[8, 4], [4, 2]]);
  assert.deepEqual([...dxt5.levels[0].data], [
    ...bytes(0, 8), ...bytes(16, 4), ...bytes(24, 4),
    ...bytes(8, 8), ...bytes(20, 4), ...bytes(28, 4),
  ]);
  const dxt1 = await decodeGameTextureParts([packed(1, 8, 4, bytes(0, 16))]);
  assert.deepEqual([...dxt1.levels[0].data], [...bytes(0, 4), ...bytes(8, 4), ...bytes(4, 4), ...bytes(12, 4)]);
});

test('a missing game texture falls back to the shipped image', async () => {
  const fetched: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return url.startsWith('game/') ? { ok: false, status: 404 } : { ok: true, status: 200, blob: async () => new Blob([url]) };
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4, height: 4, close: vi.fn() }));
  const renderer = { extensions: { has: () => true } } as unknown as WebGLRenderer;
  const cache = new TextureCache((ref) => `full/${ref}`, 1024, { a: TEXTURE }, undefined, 1, renderer, undefined, undefined, (url) => url.replace('full', 'game'));
  const parts = cache.partsFor('a', scaleRepeat([1, 1]), 2048, 2048);
  assert.equal(parts, '0');
  await cache.load('a', { parts });
  assert.deepEqual(fetched, ['game/a.0.dxt', 'full/a']);
  assert.equal(cache.partsFor('imported', scaleRepeat([1, 1]), 2048, 2048), undefined);
  cache.dispose();
});
