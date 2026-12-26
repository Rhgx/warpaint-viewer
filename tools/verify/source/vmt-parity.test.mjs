import { expect, test } from 'vitest';
import { parseWeaponMaterialVmt } from '../../../src/source/vmt';
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DATA, ROOT } from '../fixtures';

const STAGING = path.join(ROOT, 'staging');
const VMT_DIR = path.join(STAGING, 'vmt');

// The pipeline writes only the fields it models; the browser parser adds the
// package-only ones (alpha test, emissive blend) that no stock VMT sets. Diff
// on the pipeline's own field list so an absent-vs-undefined difference in a
// field neither side uses cannot read as a regression.
function pick(material, keys) {
  return Object.fromEntries(keys.map((key) => [key, material[key] ?? null]));
}

test('staged VMTs match extracted materials', (context) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'manifest.json'), 'utf8'));
  const weaponModels = fs.existsSync(path.join(STAGING, 'weapon_models.json'))
    ? JSON.parse(fs.readFileSync(path.join(STAGING, 'weapon_models.json'), 'utf8'))
    : {};

  // staged VMT path -> the material the pipeline derived from it.
  const expected = new Map();
  for (const weapon of manifest.weapons) {
    const model = weaponModels[weapon.key]?.[0];
    if (!model) continue;
    expected.set(`materials/${model.replace(/\\/g, '/').replace(/\.mdl$/i, '.vmt')}`.toLowerCase(), weapon.material);
  }
  for (const [id, material] of Object.entries(manifest.materials ?? {})) {
    expected.set(`materials/${id}.vmt`.toLowerCase(), material);
  }

  let checked = 0;
  const stagedVmts = fs.existsSync(VMT_DIR) ? fs.readdirSync(VMT_DIR, { recursive: true }) : [];
  for (const file of stagedVmts) {
    const staged = file.replace(/\\/g, '/').toLowerCase();
    const material = expected.get(staged);
    if (!material) continue;
    checked += 1;
    const keys = Object.keys(material);
    const actual = pick(parseWeaponMaterialVmt(fs.readFileSync(path.join(VMT_DIR, file), 'utf8')).material, keys);
    expect.soft(actual, staged).toEqual(pick(material, keys));
  }
  if (!checked) context.skip('No matching staged VMTs');
}, 30000);
