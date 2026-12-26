import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { SourcePackage } from '../../../src/source/contracts';
import { readPackageWeaponMaterial } from '../../../src/source/vmt';

function packageOf(files: Record<string, string>): SourcePackage {
  const entries = new Map(Object.entries(files).map(([path, text]) => [path, { path, size: text.length }]));
  return {
    name: 'patches.zip',
    format: 'zip',
    entries,
    rootIsMaterials: false,
    has: (path) => entries.has(path),
    read: async (path) => new TextEncoder().encode(files[path]),
    dispose() {},
  };
}

const WEAPON = 'materials/models/weapons/c_models/c_scattergun/c_scattergun.vmt';
const PATCH = `patch {
  include "materials/models/custom/base.vmt"
  insert { "$phong" "1" "$phongboost" "7" }
  replace { "$PhongExponent" "20" "$rimlight" "1" }
}`;

test('a patch material applies its changes to the material it includes', async () => {
  const lookup = await readPackageWeaponMaterial(packageOf({
    [WEAPON]: PATCH,
    'materials/models/custom/base.vmt': 'VertexLitGeneric { "$bumpmap" "models/custom/normal" "$phongexponent" "5" "$phongboost" "2" }',
  }), 'c_scattergun');
  assert.ok(lookup.status === 'found');
  const { normalMap, phong, phongBoost, phongExponent, rimLight } = lookup.material.material;
  assert.deepEqual(
    { normalMap, phong, phongBoost, phongExponent, rimLight },
    { normalMap: 'textures/models/custom/normal.webp', phong: true, phongBoost: 7, phongExponent: 20, rimLight: false },
  );
  assert.deepEqual(lookup.material.unsupported, []);
});

test('a patch material whose base is not in the package keeps the built-in material', async () => {
  const lookup = await readPackageWeaponMaterial(packageOf({ [WEAPON]: PATCH }), 'c_scattergun');
  assert.equal(lookup.status, 'failed');
});
