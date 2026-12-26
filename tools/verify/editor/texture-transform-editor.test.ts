import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  defaultTransformScope,
  pushTextureTransformRangeToAllWeapons,
  setTextureTransformRange,
  weaponWritableTransformFields,
  type TextureTransformField,
  type TextureTransformFieldFactMap,
  type TextureTransformTarget,
} from '../../../src/editor/transform/transformMutations';
import { transformFlipRange } from '../../../src/editor/transform/transformFields';
import { serializeProtoDefKitBundle } from '../../../src/editor/export/jsonExport';
import { normalizeProtoDefFragments } from '../../../src/protodefs/jsonFragments';
import { discoverBaseTextureTransformTarget, discoverTextureTransformTargets, transformFieldFacts } from '../../../src/editor/transform/transformTargets';
import type { ProtoDefKitMessages } from '../../../src/protodefs/types';
import { extractKitMessages, getKitWeaponSlots, resolveKitRecipeWithProvenance } from '../../../src/protodefs/kitQueries';
import { dig, selectNode, shippedProtoDefs } from '../fixtures';

const stagePath = ['operation', 'operation_node', '0', 'stage', 'texture_lookup'] as const;

function fixture(): ProtoDefKitMessages {
  return {
    operation: {
      header: {
        defindex: 700,
        variables: [{ name: 'layer_rotation', value: '0 360', inherit: true }],
      },
      operation_node: [{ stage: { texture_lookup: {
        texture: { string: 'patterns/example' },
        rotation: { variable: 'layer_rotation' },
        translate_u: { string: '0' },
      } } }, { stage: { select: { groups: { string: 'patterns/groups' }, select: { uint32: 16 } } } }],
    },
    definition: {
      header: { defindex: 701 },
      operation_template: { defindex: 700, type: 7 },
      rocketlauncher: {
        item_definition_template: { defindex: 1, type: 8 },
        data: { variable: [{ variable: 'layer_rotation', string: '10 20' }] },
      },
      scattergun: {
        item_definition_template: { defindex: 2, type: 8 },
        data: { variable: [{ variable: 'layer_rotation', string: '30 40' }] },
      },
    },
  };
}

const textureStage = (messages: ProtoDefKitMessages) => dig(messages.operation, 'operation_node', 0, 'stage', 'texture_lookup');
const headerVariable = (messages: ProtoDefKitMessages) => dig(messages.operation, 'header', 'variables', 0);
const weaponVariables = (messages: ProtoDefKitMessages, weapon: string) => dig(messages.definition, weapon, 'data', 'variable');

test('discovers the unmasked base texture as its own transform layer', () => {
  const messages: ProtoDefKitMessages = {
    operation: {
      header: { variables: [
        { name: 'texture_layer_1', value: 'patterns/test/base' },
        { name: 'texture_layer_1_rotate', value: '0 360', inherit: true },
      ] },
      operation_node: [{ stage: { combine_lerp: { operation_node: [
        { stage: { texture_lookup: {
          texture: { variable: 'texture_layer_1' },
          rotation: { variable: 'texture_layer_1_rotate' },
        } } },
        { stage: { texture_lookup: { texture: { string: 'patterns/overlay' } } } },
      ] } } }],
    },
    definition: { header: {}, rocketlauncher: { data: { variable: [
      { variable: 'texture_layer_1_rotate', string: '85 95' },
    ] } } },
  };
  const fieldPath = [
    'operation', 'operation_node', '0', 'stage', 'combine_lerp', 'operation_node', '0',
    'stage', 'texture_lookup', 'texture',
  ];
  const discovered = discoverBaseTextureTransformTarget(messages, [{
    fieldPath,
    provenance: {
      variableName: 'texture_layer_1',
      effectiveValue: 'patterns/workshop/crate_pattern',
      sourcePath: ['operation', 'header', 'variables', '0'],
      editableSourcePath: ['operation', 'header', 'variables', '0'],
      scope: 'global',
      canOverride: false,
    },
  }]);
  assert.ok(discovered);
  assert.equal(discovered.label, 'Crate Pattern');
  assert.equal(discovered.textureRef, 'patterns/workshop/crate_pattern');
  assert.equal(discovered.transformLocked, false);
  assert.deepEqual(discovered.transform.target.stagePath, fieldPath.slice(0, -1));
});

function baseFor(kitId: number, weaponKey?: string) {
  const { full: decoded } = shippedProtoDefs();
  const messages = extractKitMessages(decoded, kitId);
  const weapon = weaponKey ?? getKitWeaponSlots(decoded, kitId)[0].weaponKey;
  assert.ok(messages);
  const base = discoverBaseTextureTransformTarget(messages, resolveKitRecipeWithProvenance(decoded, kitId, weapon, 'red', 0)?.provenance);
  assert.ok(base);
  return base;
}

test('Storage War exposes its crate pattern base in Transform', () => {
  const base = baseFor(441, 'c_rocketlauncher');
  assert.equal(base.label, 'Crate Pattern');
  assert.match(base.textureRef, /crate_pattern$/);
  assert.deepEqual([base.transform.rotation.min, base.transform.rotation.max], [85, 95]);
  assert.deepEqual([base.transform.scaleUv.min, base.transform.scaleUv.max], [2, 2.5]);
});

test('team-texture and weapon-albedo bases use the intended transform policy', () => {
  assert.equal(baseFor(442).transformLocked, false, 'Die\'n Dasher layer 1 is editable');
  assert.equal(baseFor(423).transformLocked, true, 'Gobi Glazed weapon albedo stays locked');
  assert.equal(baseFor(390).transformLocked, false, 'Dragon Slayer custom paint base is editable');
});

const weaponOverridePath = ['definition', 'rocketlauncher', 'data', 'variable'] as const;

// Fields that are variable-backed (with a resolvable value) and every other field literal or absent.
function factsWithVariables(variable: readonly TextureTransformField[]): TextureTransformFieldFactMap {
  const fact = (field: TextureTransformField) => ({
    variable: variable.includes(field),
    editable: true,
    headerInherits: true,
  });
  return {
    rotation: fact('rotation'),
    scale_uv: fact('scale_uv'),
    translate_u: fact('translate_u'),
    translate_v: fact('translate_v'),
    flip_u: fact('flip_u'),
    flip_v: fact('flip_v'),
  };
}

test('weapon scope covers only the fields a weapon-local write can reach', () => {
  const overrideTarget: TextureTransformTarget = { stagePath, weaponOverridePath };
  assert.deepEqual(
    weaponWritableTransformFields(overrideTarget, factsWithVariables(['rotation'])),
    ['rotation'],
    'a variable field can receive a new weapon override; absent flips write the shared header',
  );
  assert.deepEqual(
    weaponWritableTransformFields(overrideTarget, factsWithVariables([])),
    [],
    'literal or absent fields never reach a weapon-local value',
  );
  const sourceTarget: TextureTransformTarget = {
    stagePath,
    fieldSourcePaths: { translate_u: [...weaponOverridePath, '0'] },
  };
  assert.deepEqual(
    weaponWritableTransformFields(sourceTarget, factsWithVariables(['translate_u', 'rotation'])),
    ['translate_u'],
    'without an override collection, only the field with its own weapon source is weapon-local',
  );
});

test('transform edits default to the current weapon only when an editable field can be written there', () => {
  const overrideTarget: TextureTransformTarget = { stagePath, weaponOverridePath };
  assert.equal(defaultTransformScope({ stagePath }, factsWithVariables(['rotation'])), 'all');
  assert.equal(defaultTransformScope(overrideTarget, factsWithVariables([])), 'all');
  assert.equal(defaultTransformScope(overrideTarget, factsWithVariables(['rotation'])), 'weapon');
  assert.equal(defaultTransformScope({
    stagePath,
    fieldSourcePaths: { rotation: [...weaponOverridePath, '0'] },
  }, factsWithVariables(['rotation'])), 'weapon');
  const blockedRotation = {
    ...factsWithVariables(['rotation']),
    rotation: { variable: true, editable: false, headerInherits: true },
  };
  assert.equal(defaultTransformScope(overrideTarget, blockedRotation), 'all');
});

test('a header variable that opts out of inheritance keeps its field shared', () => {
  // Writing an override sets inherit to true, which would wake overrides on other weapons when it was false.
  const shape = (inherit: boolean | undefined): ProtoDefKitMessages => ({
    operation: {
      header: { variables: [
        { name: 'texture_layer_1', value: 'patterns/test/base' },
        { name: 'texture_layer_1_rotate', value: '0 360', inherit },
      ] },
      operation_node: [{ stage: { texture_lookup: {
        texture: { variable: 'texture_layer_1' },
        rotation: { variable: 'texture_layer_1_rotate' },
      } } }],
    },
    definition: { header: {}, rocketlauncher: { data: { variable: [] } } },
  });
  const provenance = [{
    fieldPath: ['operation', 'operation_node', '0', 'stage', 'texture_lookup', 'texture'],
    provenance: {
      variableName: 'texture_layer_1',
      effectiveValue: 'patterns/test/base',
      sourcePath: ['operation', 'header', 'variables', '0'],
      editableSourcePath: [...weaponOverridePath, '0'],
      scope: 'weapon' as const,
      canOverride: true,
    },
  }];

  const optedOut = discoverBaseTextureTransformTarget(shape(false), provenance);
  assert.ok(optedOut);
  assert.equal(optedOut.transform.rotation.headerInherits, false);
  assert.deepEqual(weaponWritableTransformFields(optedOut.transform.target, transformFieldFacts(optedOut.transform)), []);
  assert.equal(defaultTransformScope(optedOut.transform.target, transformFieldFacts(optedOut.transform)), 'all');

  const inherits = discoverBaseTextureTransformTarget(shape(undefined), provenance);
  assert.ok(inherits);
  assert.deepEqual(weaponWritableTransformFields(inherits.transform.target, transformFieldFacts(inherits.transform)), ['rotation']);
  assert.equal(defaultTransformScope(inherits.transform.target, transformFieldFacts(inherits.transform)), 'weapon');
});

test('texture transform scope, normalization and JSON round trip', () => {
  const original = fixture();

  const literal = setTextureTransformRange(original, { stagePath }, 'translate_u', {
    mode: 'fixed', min: 0.25, max: 0.25,
  });
  assert.deepEqual(dig(textureStage(literal), 'translate_u'), { string: '0.25' });

  const reversed = setTextureTransformRange(original, { stagePath }, 'rotation', {
    mode: 'varies', min: 90, max: -90,
  });
  assert.equal(dig(headerVariable(reversed), 'value'), '90 -90');

  const shared = setTextureTransformRange(original, { stagePath }, 'rotation', {
    mode: 'fixed', min: 15, max: 15,
  });
  assert.equal(dig(headerVariable(shared), 'value'), '15');
  assert.equal(dig(headerVariable(shared), 'inherit'), true);
  assert.equal(dig(weaponVariables(shared, 'rocketlauncher'), 0, 'string'), '10 20');

  const weaponTarget: TextureTransformTarget = {
    stagePath,
    fieldSourcePaths: { rotation: [...weaponOverridePath, '0'] },
    weaponOverridePath,
  };
  const weaponOnly = setTextureTransformRange(original, weaponTarget, 'rotation', {
    mode: 'fixed', min: 45, max: 45,
  });
  assert.equal(dig(headerVariable(weaponOnly), 'value'), '0 360');
  assert.equal(dig(headerVariable(weaponOnly), 'inherit'), true);
  assert.equal(dig(weaponVariables(weaponOnly, 'rocketlauncher'), 0, 'string'), '45');
  assert.equal(dig(weaponVariables(weaponOnly, 'scattergun'), 0, 'string'), '30 40');

  const staleProvenance = [{
    fieldPath: [...stagePath, 'rotation'],
    provenance: {
      variableName: 'layer_rotation',
      effectiveValue: '10 20',
      sourcePath: [...weaponOverridePath, '0'],
      editableSourcePath: [...weaponOverridePath, '0'],
      scope: 'weapon' as const,
      canOverride: true,
    },
  }];
  const discoveredAfterEdit = discoverTextureTransformTargets(weaponOnly, staleProvenance).targets[0];
  assert.ok(discoveredAfterEdit);
  assert.deepEqual(
    [discoveredAfterEdit.rotation.min, discoveredAfterEdit.rotation.max],
    [45, 45],
    'the current draft override must win while asynchronous provenance still reports the prior value',
  );

  const promoted = pushTextureTransformRangeToAllWeapons(
    weaponOnly,
    weaponTarget,
    'rotation',
    { mode: 'fixed', min: 45, max: 45 },
    [
      ['definition', 'rocketlauncher', 'data', 'variable'],
      ['definition', 'scattergun', 'data', 'variable'],
    ],
  );
  assert.equal(dig(headerVariable(promoted), 'value'), '45');
  assert.deepEqual(weaponVariables(promoted, 'rocketlauncher'), []);
  assert.deepEqual(weaponVariables(promoted, 'scattergun'), []);

  const { fragments } = serializeProtoDefKitBundle({ definition: literal.definition, operations: [literal.operation], itemDefinitions: [], scopes: [] });
  const imported = normalizeProtoDefFragments(fragments);
  const importedOperation = imported.find((entry) => entry.kind === 'operation');
  assert.ok(importedOperation);
  const roundTrip = { definition: literal.definition, operation: importedOperation.value };
  assert.deepEqual(dig(textureStage(roundTrip), 'translate_u'), { string: '0.25' });
  assert.equal(dig(headerVariable(roundTrip), 'value'), '0 360');
});

test('a flip left to the seed reads as varies and can be put back after an edit', () => {
  const messages = fixture();
  messages.operation.operation_node = [
    { stage: { texture_lookup: { texture: { string: 'patterns/example' }, flip_u: { string: '0 1' } } } },
    selectNode(),
  ];
  const layer = discoverTextureTransformTargets(messages).targets[0];
  assert.ok(layer);
  assert.equal(layer.flipU.allowed, 'varies');
  const flipped = setTextureTransformRange(messages, layer.target, 'flip_u', transformFlipRange(true));
  assert.equal(discoverTextureTransformTargets(flipped).targets[0]?.flipU.allowed, true);
  assert.deepEqual(setTextureTransformRange(flipped, layer.target, 'flip_u', transformFlipRange('varies')), messages);
});

test('a weapon in the repeated item array takes and loses its own override', () => {
  const messages = fixture();
  messages.definition.item = [{ item_definition_template: { defindex: 3, type: 8 }, data: { variable: [] } }];
  const itemPath = ['definition', 'item', '0', 'data', 'variable'];
  const value = { mode: 'fixed', min: 45, max: 45 } as const;
  const edited = setTextureTransformRange(messages, { stagePath, weaponOverridePath: itemPath }, 'rotation', value);
  const itemVariables = (from: ProtoDefKitMessages) => dig(from.definition, 'item', 0, 'data', 'variable');
  assert.deepEqual(itemVariables(edited), [{ variable: 'layer_rotation', string: '45' }]);
  const promoted = pushTextureTransformRangeToAllWeapons(edited, { stagePath }, 'rotation', value, [itemPath]);
  assert.deepEqual(itemVariables(promoted), []);
});

test('combine UV fields are not editable', () => {
  const messages: ProtoDefKitMessages = {
    operation: {
      header: { defindex: 710 },
      operation_node: [
        { stage: { combine_multiply: { operation_node: [
          { stage: { texture_lookup: { texture: { string: 'patterns/first' } } } },
          { stage: { texture_lookup: { texture: { string: 'patterns/second' } } } },
        ] } } },
        { stage: { select: { groups: { string: 'patterns/groups' }, select: { uint32: 16 } } } },
      ],
    },
    definition: { header: { defindex: 711 }, operation_template: { defindex: 710, type: 7 } },
  };
  const discovered = discoverTextureTransformTargets(messages).targets[0];
  assert.ok(discovered);
  assert.deepEqual(discovered.target.stagePath, []);
  assert.deepEqual(discovered.blockers, ['ambiguous-source-stage']);
});

test('a multiply layer edits the combine child its selector names', () => {
  const messages: ProtoDefKitMessages = {
    operation: {
      header: { defindex: 712, variables: [
        { name: 'texture_layer_2', value: 'patterns/layer' },
        { name: 'texture_layer_2_scale_uv', value: '2', inherit: true },
        { name: 'texture_layer_2_select_1', value: '16' },
      ] },
      operation_node: [
        { stage: { combine_multiply: { operation_node: [
          { stage: { texture_lookup: { texture: { string: 'patterns/wear' }, scale_uv: { string: '3' } } } },
          { stage: { texture_lookup: {
            texture: { variable: 'texture_layer_2' },
            scale_uv: { variable: 'texture_layer_2_scale_uv' },
          } } },
        ] } } },
        { stage: { select: { groups: { string: 'patterns/groups' }, select: [{ variable: 'texture_layer_2_select_1' }] } } },
      ],
    },
    definition: { header: { defindex: 713 }, operation_template: { defindex: 712, type: 7 } },
  };
  const discovered = discoverTextureTransformTargets(messages).targets[0];
  assert.ok(discovered);
  const childStage = ['operation', 'operation_node', '0', 'stage', 'combine_multiply', 'operation_node', '1', 'stage', 'texture_lookup'];
  assert.deepEqual(discovered.target.stagePath, childStage);
  assert.deepEqual(discovered.blockers, []);
  assert.equal(discovered.layerChildIndex, 1);
  assert.deepEqual([discovered.scaleUv.min, discovered.scaleUv.max], [2, 2]);

  const edited = setTextureTransformRange(messages, discovered.target, 'scale_uv', { mode: 'fixed', min: 4, max: 4 });
  assert.equal(dig(edited.operation, 'header', 'variables', 1, 'value'), '4');
  assert.deepEqual(dig(edited.operation, 'operation_node', 0, 'stage', 'combine_multiply', 'operation_node', 0, 'stage', 'texture_lookup', 'scale_uv'), { string: '3' });
});
