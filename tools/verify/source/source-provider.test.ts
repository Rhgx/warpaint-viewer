import { afterEach, expect, test, vi } from 'vitest';
import type { SourcePackage } from '../../../src/source/contracts';
import { SourceTextureProvider } from '../../../src/source/provider';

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
    id: 'loose',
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
