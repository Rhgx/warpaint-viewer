import assert from 'node:assert/strict';
import { test } from 'vitest';
import { spliceProtoDefBundle, usedDefindexes } from '../../../src/export/protoWrite';
import { parseProtoDefGroups } from '../../../src/protodefs/container';
import { decodeProtoDefs } from '../../../src/protodefs/decoder';
import { resolveKitRecipe } from '../../../src/protodefs/kitQueries';
import { dig, shippedProtoDefs } from '../fixtures';

// Highest stock defindexes in the shipped snapshot; appended ids must sit above them.
const STOCK_MAX_OPERATION = 931;
const STOCK_MAX_ITEM_DEFINITION = 209;
const STOCK_MAX_PAINTKIT = 442;

const { fullBytes: BASE, options: OPTIONS, full, bundleOf } = shippedProtoDefs();

function defindexOf(defType: number, payload: Uint8Array): number | undefined {
  return [...usedDefindexes([{ defType, payloads: [payload] }], defType)][0];
}

for (const sourceDefindex of [85, 80]) {
  test(`appending per-wear kit ${sourceDefindex} reproduces every recipe under fresh ids`, () => {
    const bundle = bundleOf(sourceDefindex);
    const appended = spliceProtoDefBundle({ baseBytes: BASE, bundle, mode: 'append' });

    assert.ok(appended.operationDefindexes.every((defindex) => defindex > STOCK_MAX_OPERATION), `operations: ${appended.operationDefindexes}`);
    assert.ok(appended.itemDefinitionDefindexes.every((defindex) => defindex > STOCK_MAX_ITEM_DEFINITION), `item definitions: ${appended.itemDefinitionDefindexes}`);
    assert.ok(appended.paintkitDefindex > STOCK_MAX_PAINTKIT, `paint kit: ${appended.paintkitDefindex}`);

    const decoded = decodeProtoDefs(appended.bytes, OPTIONS);
    assert.equal(decoded.index.kits.length, full.index.kits.length + 1);
    for (const scope of bundle.scopes) {
      const expected = resolveKitRecipe(full, sourceDefindex, scope.weaponKey, 'red', scope.wear);
      const actual = resolveKitRecipe(decoded, appended.paintkitDefindex, scope.weaponKey, 'red', scope.wear);
      assert.deepStrictEqual(actual, expected, `${scope.weaponKey} wear ${scope.wear} differs after append`);
    }
  }, 120000);
}

test('overwriting kit 85 with its own bundle keeps every recipe and leaves other blocks byte for byte', () => {
  const bundle = bundleOf(85);
  const overwritten = spliceProtoDefBundle({ baseBytes: BASE, bundle, mode: 'overwrite', targetDefindex: 85 });
  assert.ok(overwritten.replaced && overwritten.paintkitDefindex === 85, 'overwrite reports the kit it replaced');

  const decoded = decodeProtoDefs(overwritten.bytes, OPTIONS);
  assert.equal(decoded.index.kits.length, full.index.kits.length, 'overwrite does not change the kit count');
  for (const scope of bundle.scopes) {
    const expected = resolveKitRecipe(full, 85, scope.weaponKey, 'red', scope.wear);
    const actual = resolveKitRecipe(decoded, 85, scope.weaponKey, 'red', scope.wear);
    assert.deepStrictEqual(actual, expected, `${scope.weaponKey} wear ${scope.wear} differs after overwrite`);
  }

  const before = parseProtoDefGroups(BASE);
  const after = parseProtoDefGroups(overwritten.bytes);
  assert.equal(after.length, before.length);
  const targetIds = new Map<number, Set<number>>([
    [7, new Set(overwritten.operationDefindexes)],
    [8, new Set(overwritten.itemDefinitionDefindexes)],
    [9, new Set([85])],
  ]);
  before.forEach((group, groupIndex) => {
    const counterpart = after[groupIndex];
    assert.equal(counterpart.defType, group.defType);
    assert.equal(counterpart.payloads.length, group.payloads.length, `block ${group.defType} keeps its length`);
    const ids = targetIds.get(group.defType) ?? new Set<number>();
    let replaced = 0;
    group.payloads.forEach((payload, index) => {
      const defindex = ids.size > 0 ? defindexOf(group.defType, payload) : undefined;
      if (defindex !== undefined && ids.has(defindex)) {
        replaced += 1;
        return;
      }
      assert.equal(
        Buffer.compare(Buffer.from(counterpart.payloads[index]), Buffer.from(payload)),
        0,
        `block ${group.defType} entry ${index} changed outside the target`,
      );
    });
    assert.equal(replaced, ids.size, `block ${group.defType} replaces exactly the target's ${ids.size} entries`);
  });
});

test('overwriting kit 85 with the Warhawk bundle is refused', () => {
  assert.throws(
    () => spliceProtoDefBundle({ baseBytes: BASE, bundle: bundleOf(80), mode: 'overwrite', targetDefindex: 85 }),
    /weapon slots do not match/,
  );
});

test('overwriting a top-level paint adds its operation and leaves every other paint alone', () => {
  const SOURCE = 109;
  const TARGET = 300;
  const overwritten = spliceProtoDefBundle({ baseBytes: BASE, bundle: bundleOf(SOURCE), mode: 'overwrite', targetDefindex: TARGET });
  assert.ok(overwritten.replaced && overwritten.paintkitDefindex === TARGET, 'overwrite reports the kit it replaced');
  assert.ok(overwritten.operationDefindexes[0] > STOCK_MAX_OPERATION, 'the operation gets a fresh id');

  const decoded = decodeProtoDefs(overwritten.bytes, OPTIONS);
  assert.equal(decoded.index.kits.length, full.index.kits.length, 'overwrite does not change the kit count');
  for (const kit of full.index.kits) {
    const expected = resolveKitRecipe(full, kit.defindex === TARGET ? SOURCE : kit.defindex, kit.weapons[0], 'red', 0);
    assert.deepStrictEqual(resolveKitRecipe(decoded, kit.defindex, kit.weapons[0], 'red', 0), expected, `kit ${kit.defindex}`);
  }
}, 120000);

for (const mode of ['append', 'overwrite'] as const) {
  test(`${mode} brings the weapon definitions a top-level paint has of its own`, () => {
    const bundle = structuredClone(bundleOf(109));
    const own = bundle.slotItemDefinitions?.[0];
    assert.ok(own && dig(own, 'header') instanceof Object, 'a top-level bundle carries its weapon definitions');
    Object.assign(own, { header: { ...(own.header as object), name: 'authors_own_weapon' } });
    const spliced = spliceProtoDefBundle({ baseBytes: BASE, bundle, mode, targetDefindex: 300 });

    assert.deepEqual(spliced.droppedSlots, []);
    const decoded = decodeProtoDefs(spliced.bytes, OPTIONS);
    const slots = decoded.kitsByDefindex.get(spliced.paintkitDefindex)?.slots ?? [];
    assert.equal(slots.length, full.kitsByDefindex.get(109)?.slots.length);
    const names = slots.map((slot) => [dig(slot.itemDef, 'header', 'name'), Number(dig(slot.itemDef, 'header', 'defindex'))]);
    const [added, ...others] = names.sort((a, b) => Number(b[1]) - Number(a[1]));
    assert.deepEqual(added, ['authors_own_weapon', STOCK_MAX_ITEM_DEFINITION + 1]);
    assert.ok(others.every(([, defindex]) => Number(defindex) <= STOCK_MAX_ITEM_DEFINITION), 'stock definitions are reused');
  }, 120000);
}

test('a weapon slot whose definition exists nowhere is left out', () => {
  const bundle = structuredClone(bundleOf(109));
  const [slot, value] = Object.entries(bundle.definition).find(([, entry]) => dig(entry, 'item_definition_template') !== undefined) ?? [];
  assert.ok(slot);
  Object.assign(dig(value, 'item_definition_template') as object, { defindex: 8000 });
  const spliced = spliceProtoDefBundle({ baseBytes: BASE, bundle, mode: 'append' });
  assert.deepEqual(spliced.droppedSlots, [slot]);
  const decoded = decodeProtoDefs(spliced.bytes, OPTIONS);
  assert.equal(decoded.kitsByDefindex.get(spliced.paintkitDefindex)?.slots.length, full.kitsByDefindex.get(109)!.slots.length - 1);
}, 120000);
