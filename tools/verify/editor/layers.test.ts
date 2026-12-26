// Group-map sampling, curated group names, and texture-aware layer colours.

import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  formatGroupNameForDisplay,
  loadGroupNameReference,
  lookupGroupNameForBucket,
  normalizeGroupTextureReference,
  unassignedAlbedoGroupIds,
} from '../../../src/editor/layers/groupNames';
import {
  groupBucketsInImage,
  groupByteToCompositorBucket,
  rawGroupIdForBucket,
  sampleGroupBucketAtUv,
  type RgbaImageDataLike,
} from '../../../src/editor/layers/groupSampling';
import { texturePublicPath } from '../../../src/protodefs/values';
import { EDITOR_LAYER_MAP_COLORS, chooseEditorLayerColors } from '../../../src/editor/layers/layerMap';

test('a part another layer owns under a different raw id is not given to Albedo', () => {
  const groups = 'models/items/paintkit_tool/p_paintkit_tool_groups_four';
  assert.deepEqual(unassignedAlbedoGroupIds(groups, [16]), [192, 255]);
  assert.deepEqual(unassignedAlbedoGroupIds(groups, [16, 193]), [255]);
});

test('CPU group-map sampling parity', () => {
  // Deliberately asymmetric rows prove V is source-image-down, not flipped.
  const image = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      16, 0, 0, 255, 48, 0, 0, 255,
      32, 0, 0, 255, 255, 0, 0, 255,
    ]),
  };

  assert.equal(sampleGroupBucketAtUv(image, 0, 0), 1, 'top-left UV samples first source row');
  assert.equal(sampleGroupBucketAtUv(image, 0.75, 0), 3, 'U selects the column');
  assert.equal(sampleGroupBucketAtUv(image, 0, 0.75), 2, 'bottom-left UV samples second source row (V-down)');
  assert.equal(sampleGroupBucketAtUv(image, 1, 1), 16, 'right/bottom edges clamp to the last texel');
  assert.equal(sampleGroupBucketAtUv(image, -0.001, 0), null, 'an outside UV rejects');
  assert.equal(sampleGroupBucketAtUv(image, 0, Number.NaN), null, 'a non-finite UV rejects');
  assert.ok(groupByteToCompositorBucket(23) === 1 && groupByteToCompositorBucket(24) === 2, 'bucketing rounds at the fxc 1/16 boundary');
  assert.ok(rawGroupIdForBucket(1) === 16
      && rawGroupIdForBucket(15) === 240
      && rawGroupIdForBucket(16) === 255
      && rawGroupIdForBucket(0) === null, 'visible buckets convert back to authored selector IDs');
  assert.deepEqual(groupBucketsInImage(image), [1, 2, 3, 16], 'present selector buckets are discovered without the background');
});

const amputator = 'models/workshop/weapons/c_models/c_amputator/p_amputator_groups';

test('group names resolve from any spelling of the texture path', async () => {
  assert.equal(lookupGroupNameForBucket(amputator, 1), null, 'nothing resolves before the reference loads');
  await loadGroupNameReference();
  assert.equal(normalizeGroupTextureReference(`materials\\${amputator}.webp`), amputator);
  assert.equal(lookupGroupNameForBucket(`materials\\${amputator}.vtf`, 16), 'Blade');
  assert.equal(lookupGroupNameForBucket(`textures/${amputator}.webp`, 1), 'Knuckle Guard');
  assert.equal(lookupGroupNameForBucket(amputator, 0), null);
  assert.equal(lookupGroupNameForBucket('models/not-in-reference/p_groups', 1), null);
});

test('long group names are shortened for display', () => {
  const full = 'Pump Knuckle Guards + Wire Grommets + Hose Knobs near Tank + Pump Hose Gland + Hose Structure near Pump (sans Bolt Neck)';
  assert.equal(formatGroupNameForDisplay(full), 'Pump Knuckle Guards + 4 more');
  assert.equal(formatGroupNameForDisplay('Pump Wires (though the wear texture always zeroes this out)'), 'Pump Wires');
  assert.equal(formatGroupNameForDisplay('Barrel Between Rearmost and Foremost Barrel Bracket'), 'Barrel Between Rearmost and Foremost\u2026');
});

test('a group texture picked from the layout list loads by its public texture path', () => {
  assert.equal(
    texturePublicPath('models/weapons/c_models/c_rocketlauncher/p_rocketlauncher_groups_02'),
    'textures/models/weapons/c_models/c_rocketlauncher/p_rocketlauncher_groups_02.webp',
  );
});

function thumbnail(red: number, green: number, blue: number, alpha = 255): RgbaImageDataLike {
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let pixel = 0; pixel < 16 * 16; pixel += 1) {
    data.set([red, green, blue, alpha], pixel * 4);
  }
  return { width: 16, height: 16, data };
}

test('texture-aware editor layer colors', () => {
  const vibrant = thumbnail(226, 38, 96);
  const transparent = thumbnail(255, 255, 255, 0);

  assert.deepEqual(
    chooseEditorLayerColors([null, null, null, null, transparent, null]),
    EDITOR_LAYER_MAP_COLORS,
    'missing and fully transparent artwork retain the exact indexed fallback',
  );

  const sameTexture = Array.from({ length: 6 }, () => vibrant);
  const first = chooseEditorLayerColors(sameTexture);
  const second = chooseEditorLayerColors(sameTexture);
  assert.deepEqual(first, second, 'identical input always chooses the same colour order');
  assert.equal(new Set(first.map((color) => color.join(','))).size, first.length, 'same-texture layers stay distinct');
  const pairDistances = first.flatMap((color, index) => first.slice(index + 1).map((other) => (
    Math.hypot(color[0] - other[0], color[1] - other[1], color[2] - other[2])
  )));
  assert.ok(Math.min(...pairDistances) > 0.2, 'generated layer colours remain clearly separated');
});
