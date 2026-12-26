import { afterEach, expect, test, vi } from 'vitest';
import type { RecipeNode } from '../../../src/compositor/types';
import type { SourcePackage } from '../../../src/source/contracts';
import { SourceTextureProvider } from '../../../src/source/provider';
import { placedStickerRefs } from '../../../src/source/repeatingStickers';

vi.mock('../../../src/source/vtfDecode', () => ({
  decodeVtfToPng: async () => ({
    png: new ArrayBuffer(0),
    thumbnailPng: new ArrayBuffer(0),
    header: { sampling: { clampS: true } },
  }),
}));

afterEach(() => vi.unstubAllGlobals());

test('a VTF bound by filename keeps its sampling flags', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const path = 'materials/foo.vtf';
  const loose: SourcePackage = {
    name: 'loose.zip',
    format: 'zip',
    entries: new Map([[path, { path, size: 0 }]]),
    rootIsMaterials: true,
    has: (entry) => entry === path,
    read: async () => new Uint8Array(),
    dispose: () => undefined,
  };
  const provider = new SourceTextureProvider((ref) => ref, () => undefined, () => true);
  provider.mount(loose);

  await provider.resolve('patterns/FFV3/foo');
  expect(provider.metadataFor('patterns/FFV3/foo')).toEqual({ clampS: true });
});

test('only package stickers that repeat are ended at their edges, and the change can be undone', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const vtf = (flags: number) => {
    const bytes = new Uint8Array(64);
    bytes.set([0x56, 0x54, 0x46, 0]);
    new DataView(bytes.buffer).setUint32(20, flags, true);
    return bytes;
  };
  const files = new Map([
    ['materials/repeats.vtf', vtf(0x2000)],
    ['materials/clamped.vtf', vtf(0xc)],
    ['materials/bordered.vtf', vtf(0x20000000)],
  ]);
  const provider = new SourceTextureProvider((ref) => ref, () => undefined, () => true);
  provider.mount({
    name: 'stickers.zip',
    format: 'zip',
    entries: new Map([...files].map(([path, bytes]) => [path, { path, size: bytes.length }])),
    rootIsMaterials: false,
    has: (path) => files.has(path),
    read: async (path) => files.get(path) ?? new Uint8Array(),
    dispose: () => undefined,
  });
  const flags = async () => new DataView((await provider.package!.read('materials/repeats.vtf')).slice().buffer).getUint32(20, true);

  const paths = await provider.repeatingPaths(['repeats', 'clamped', 'bordered', 'missing']);
  expect(paths).toEqual(['materials/repeats.vtf']);

  provider.endAtEdges(paths);
  expect(await flags()).toBe(0x2000200c);
  expect(await provider.repeatingPaths(['repeats'])).toEqual(paths);

  provider.endAtEdges(null);
  expect(await flags()).toBe(0x2000);
});

test('a sticker counts as placed unless it covers the weapon or a layer tiles its file', () => {
  const lookup = (texture: string): RecipeNode => ({ type: 'texture_lookup', texture });
  const sticker = (base: string, size: number): RecipeNode => ({
    type: 'apply_sticker',
    stickers: [{ base }],
    destTl: [0, 0],
    destTr: [size, 0],
    destBl: [0, size],
    nodes: [lookup('shared')],
  });
  expect(placedStickerRefs([sticker('small', 0.25), sticker('cover', 1), sticker('shared', 0.25)])).toEqual(['small']);
});
