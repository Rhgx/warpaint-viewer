import assert from 'node:assert/strict';
import { test } from 'vitest';

import { pushTextureTransformRangeToAllWeapons, setTextureTransformRange } from '../../../src/editor/transform/transformMutations';
import { discoverBaseTextureTransformTarget } from '../../../src/editor/transform/transformTargets';
import { authoredWeaponRanges } from '../../../src/editor/transform/weaponOverrides';
import { getKitWeaponSlots } from '../../../src/protodefs/kitQueries';
import { shippedProtoDefs } from '../fixtures';

test('a reset brings back the weapon overrides that an All Weapons edit deleted', () => {
  const { full, bundleOf } = shippedProtoDefs();
  const { definition, operations } = bundleOf(441);
  const original = { definition, operation: operations[0] };
  const paths = getKitWeaponSlots(full, 441)!.map((slot) => [...slot.path, 'data', 'variable']);
  const { target, rotation } = discoverBaseTextureTransformTarget(original)!.transform;
  const authored = authoredWeaponRanges(original, target.stagePath, 'rotation', paths);
  assert.equal(authored.length, 45);

  const pushed = pushTextureTransformRangeToAllWeapons(original, target, 'rotation', { mode: 'fixed', min: 45, max: 45 }, paths);
  assert.deepEqual(authoredWeaponRanges(pushed, target.stagePath, 'rotation', paths), []);

  const reset = authored.reduce(
    (messages, { path, value }) => setTextureTransformRange(
      messages, { stagePath: target.stagePath, weaponOverridePath: path }, 'rotation', value,
    ),
    setTextureTransformRange(pushed, target, 'rotation', rotation),
  );
  assert.deepEqual(authoredWeaponRanges(reset, target.stagePath, 'rotation', paths), authored);
  assert.deepEqual(discoverBaseTextureTransformTarget(reset)!.transform.rotation, rotation);
});
