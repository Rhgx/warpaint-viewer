import { expect, test } from 'vitest';
import { collectPackageFiles } from '../../../src/export/bundle';
import { decodeVTF } from '../../lib/vtf-core.mjs';

test('a package TGA is exported as a VTF with the same pixels', async () => {
  // 2x1, 32-bit BGRA, top-left origin: red, then green at alpha 0.
  const tga = new Uint8Array([
    0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 32, 0x28,
    0, 0, 255, 255, 0, 255, 0, 0,
  ]);
  const { files: [file] } = await collectPackageFiles(
    [{ path: 'materials/patterns/x/base.tga', writeAs: 'materials/patterns/x/base.vtf' }],
    async () => tga,
    new Set(),
  );
  const decoded = decodeVTF(file.data);
  expect([decoded.width, decoded.height]).toEqual([2, 1]);
  expect(Array.from(decoded.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 0]);
});
