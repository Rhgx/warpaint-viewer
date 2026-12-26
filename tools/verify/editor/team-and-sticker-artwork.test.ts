// Per-layer team colors and per-sticker artwork: both edits must touch only
// the chosen layer or sticker and leave the input snapshot untouched.

import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  readTextureLayerTeamColors,
  setTextureLayerTeamColors,
  setTextureLayerTeamTexture,
} from '../../../src/editor/transform/transformMutations';
import {
  addStickerStages, moveStickerStages, removeStickerStages, setStickerBaseReference,
} from '../../../src/editor/sticker/stickerMutations';
import type { ProtoDefKitMessages } from '../../../src/protodefs/types';
import { dig, lerpNode, selectNode, textureNode } from '../fixtures';

const layer = { stagePath: ['operation', 'operation_node', '0', 'stage', 'apply_sticker', 'operation_node', 'stage', 'texture_lookup'] };
const secondSticker = ['operation', 'operation_node', '1', 'stage', 'apply_sticker'];

function kit(): ProtoDefKitMessages {
  return {
    definition: { header: { defindex: 1, variables: [{ name: '$art', value: 'stickers/shared' }] } },
    operation: {
      header: { defindex: 2 },
      operation_node: [
        { stage: { apply_sticker: {
          sticker: { base: { variable: '$art' } },
          operation_node: { stage: { texture_lookup: { texture: { string: 'patterns/a' } } } },
        } } },
        { stage: { apply_sticker: { sticker: [{ base: { variable: '$art' }, weight: { float: 1 } }] } } },
      ],
    },
  };
}

test('a sticker can take new artwork without moving the stickers that shared it', () => {
  const before = kit();
  const snapshot = structuredClone(before);
  const next = setStickerBaseReference(before, { stagePaths: [secondSticker] }, 'stickers/shared_2');
  const stickerAt = (index: number) => dig(next.operation, 'operation_node', index, 'stage', 'apply_sticker', 'sticker');
  assert.deepEqual(stickerAt(1), [{ base: { string: 'stickers/shared_2' }, weight: { float: 1 } }]);
  assert.deepEqual(stickerAt(0), { base: { variable: '$art' } });
  assert.deepEqual(before, snapshot);
});

test('an added sticker is painted over the selected one and leaves the paint and its mask alone', () => {
  const quad = { tl: [0, 0], tr: [1, 0], bl: [0, 1] } as const;
  const selected = { stage: { apply_sticker: { sticker: { base: { string: 'stickers/a' } }, operation_node: textureNode('patterns/top') } } };
  const before: ProtoDefKitMessages = {
    definition: { header: { defindex: 1, variables: [] } },
    operation: { header: { defindex: 2 }, operation_node: lerpNode([textureNode('patterns/base'), selected, selectNode()]) },
  };
  const target = { stagePaths: [['operation', 'operation_node', 'stage', 'combine_lerp', 'operation_node', '1', 'stage', 'apply_sticker']] };
  const added = addStickerStages(before, target, quad, 'stickers/new');
  const inputs = dig(added.operation, 'operation_node', 'stage', 'combine_lerp', 'operation_node');
  assert.deepEqual([dig(inputs, 0), dig(inputs, 2), dig(inputs, 3)], [textureNode('patterns/base'), selectNode(), undefined]);
  assert.deepEqual(dig(inputs, 1, 'stage', 'apply_sticker', 'sticker'), { base: { string: 'stickers/new' } });
  assert.deepEqual(dig(inputs, 1, 'stage', 'apply_sticker', 'operation_node'), selected);

  const moved = moveStickerStages(added, target, -1);
  const stack = dig(moved.operation, 'operation_node', 'stage', 'combine_lerp', 'operation_node', 1, 'stage', 'apply_sticker');
  assert.deepEqual(dig(stack, 'sticker'), { base: { string: 'stickers/a' } });
  assert.deepEqual(dig(stack, 'operation_node', 'stage', 'apply_sticker', 'operation_node'), textureNode('patterns/top'));
  const removed = removeStickerStages(added, target);
  assert.deepEqual(removed.operation.operation_node, before.operation.operation_node, 'removing the added sticker restores the paint');
});

test('team colors start identical, split per team, and fold back to RED', () => {
  const before = kit();
  const snapshot = structuredClone(before);
  assert.deepEqual(readTextureLayerTeamColors(before, layer), { enabled: false, red: 'patterns/a', blu: 'patterns/a' });

  const on = setTextureLayerTeamColors(before, layer, true);
  assert.equal(on.definition.has_team_textures, true);
  assert.deepEqual(readTextureLayerTeamColors(on, layer), { enabled: true, red: 'patterns/a', blu: 'patterns/a' });
  assert.equal(setTextureLayerTeamColors(on, layer, true), on, 'enabling twice is a no-op');

  const split = setTextureLayerTeamTexture(on, layer, 'blu', 'patterns/a_blu');
  assert.deepEqual(readTextureLayerTeamColors(split, layer), { enabled: true, red: 'patterns/a', blu: 'patterns/a_blu' });

  const off = setTextureLayerTeamColors(split, layer, false);
  assert.deepEqual(readTextureLayerTeamColors(off, layer), { enabled: false, red: 'patterns/a', blu: 'patterns/a' });
  assert.equal(off.definition.has_team_textures, undefined);
  assert.throws(() => setTextureLayerTeamTexture(off, layer, 'red', 'x'), /team colors/);
  assert.deepEqual(before, snapshot);
});

test('a layer with template team sides reads as on even while team textures are off, and can be turned on', () => {
  const before = kit();
  const nodes = before.operation.operation_node as { stage: { apply_sticker: { operation_node: { stage: { texture_lookup: Record<string, unknown> } } } } }[];
  nodes[0].stage.apply_sticker.operation_node.stage.texture_lookup = {
    texture_red: { variable: 'texture_layer_1' },
    texture_blue: { variable: 'texture_layer_1_blue' },
  };
  assert.equal(readTextureLayerTeamColors(before, layer)?.enabled, true);

  const on = setTextureLayerTeamColors(before, layer, true);
  assert.notEqual(on, before);
  assert.equal(on.definition.has_team_textures, true);
  assert.equal(readTextureLayerTeamColors(on, layer)?.enabled, true);
  assert.deepEqual(
    dig(on.operation, ...layer.stagePath.slice(1), 'texture_blue'),
    { variable: 'texture_layer_1_blue' },
    'authored team sides are kept',
  );
});
