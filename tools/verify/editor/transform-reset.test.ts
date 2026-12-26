import assert from 'node:assert/strict';
import { test } from 'vitest';

import { pushTextureTransformRangeToAllWeapons } from '../../../src/editor/transform/transformMutations';
import { transformFlipRange } from '../../../src/editor/transform/transformFields';
import { discoverBaseTextureTransformTarget } from '../../../src/editor/transform/transformTargets';
import { authoredWeaponRanges, resetTextureTransform } from '../../../src/editor/transform/weaponOverrides';
import { getKitWeaponSlots } from '../../../src/protodefs/kitQueries';
import { shippedProtoDefs } from '../fixtures';

test('a reset brings back the weapon overrides that an All Weapons edit deleted', () => {
  const { full, bundleOf } = shippedProtoDefs();
  for (const [kitId, field, pushedValue] of [[441, 'rotation', 45], [285, 'flip_u', 1]] as const) {
    const { definition, operations } = bundleOf(kitId);
    const original = { definition, operation: operations[0] };
    const paths = getKitWeaponSlots(full, kitId)!.map((slot) => [...slot.path, 'data', 'variable']);
    const loaded = discoverBaseTextureTransformTarget(original)!.transform;
    const { target: { stagePath }, target } = loaded;
    const authored = authoredWeaponRanges(original, stagePath, field, paths);
    assert.equal(authored.length, 45);

    const pushed = pushTextureTransformRangeToAllWeapons(original, target, field, { mode: 'fixed', min: pushedValue, max: pushedValue }, paths);
    assert.deepEqual(authoredWeaponRanges(pushed, stagePath, field, paths), []);

    const value = field === 'flip_u' ? transformFlipRange(loaded.flipU.allowed) : loaded.rotation;
    const reset = resetTextureTransform(pushed, target, [{ field, value, edited: true, weaponRanges: authored }], paths);
    assert.deepEqual(authoredWeaponRanges(reset, stagePath, field, paths), authored);
    assert.deepEqual(discoverBaseTextureTransformTarget(reset)!.transform, loaded);
  }
});
