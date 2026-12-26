import { expect, test } from 'vitest';
import { collectMaterialFiles, collectPackageFiles } from '../../../src/export/bundle';
import { defaultFlagsFor } from '../../../src/export/plan';
import { decodeVTF, parseVTFHeader } from '../../lib/vtf-core.mjs';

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

test('a patch material is exported with the package materials it builds on and their textures', async () => {
  const pkg: Record<string, string> = {
    'materials/models/a.vmt': 'patch { include "materials/custom/base.vmt" insert { "$detail" "custom/detail" } }',
    'materials/custom/base.vmt': 'patch { include "materials/custom/root.vmt" }',
    'materials/custom/root.vmt': 'VertexLitGeneric { "$bumpmap" "custom/normal" }',
    'materials/custom/detail.vtf': 'detail',
    'materials/custom/normal.vtf': 'normal',
    'materials/models/b.vmt': 'patch { include "materials/stock/b.vmt" }',
  };
  const { files, missing, failed } = await collectMaterialFiles(
    ['models/a', 'models/b'],
    // Falls back to the filename, as for a loose pack.
    (path) => (path in pkg ? path : Object.keys(pkg).find((held) => held.endsWith(path.slice(path.lastIndexOf('/'))))),
    async (path) => new TextEncoder().encode(pkg[path]),
  );
  expect(files.map((file) => file.path).sort()).toEqual(Object.keys(pkg).sort());
  expect([missing, failed]).toEqual([[], []]);
});

test('a sticker with no known sampling flags is exported clamped', async () => {
  const { files } = await collectPackageFiles(
    (['sticker', 'texture'] as const).map((kind) => ({
      path: `materials/${kind}.tga`, writeAs: `materials/${kind}.vtf`, flags: defaultFlagsFor(kind),
    })),
    async () => new Uint8Array([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 32, 0x28, 0, 0, 255, 255]),
    new Set(),
  );
  // CLAMPS | CLAMPT
  expect(files.map((file) => parseVTFHeader(file.data).flags & 0xc)).toEqual([0xc, 0]);
});
