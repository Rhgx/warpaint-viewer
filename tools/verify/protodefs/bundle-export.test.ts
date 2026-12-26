import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vitest';
import { exportEditedPackage } from '../../../src/editor/export/packageExport';
import { decodeProtoDefsFromJson } from '../../../src/protodefs/decoder';
import { classifyProtoDefFragment } from '../../../src/protodefs/jsonFragments';
import { shippedProtoDefs, unzip } from '../fixtures';

const { options, baseBytes, bundleOf } = shippedProtoDefs();

// Killer Bee (85) is per-wear: five operations (one per wear of its weapon slot) and one item definition.
const KILLER_BEE = 85;

test('Killer Bee package export writes all five operations and its item definition', async () => {
  const bundle = bundleOf(KILLER_BEE);
  const exported = await exportEditedPackage(bundle, { name: 'Killer Bee Copy' });
  const fragments = [...await unzip(exported.blob)]
    .map(([name, bytes]) => ({ name: path.posix.basename(name), text: new TextDecoder().decode(bytes) }));
  const counts: Record<string, number> = {};
  for (const fragment of fragments) {
    const kind = String(classifyProtoDefFragment(fragment.text));
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  assert.deepEqual(counts, { operation: 5, itemDefinition: 1, definition: 1 });

  const rebuilt = decodeProtoDefsFromJson(baseBytes, fragments, options);
  assert.ok(rebuilt.index.kits.some((kit) => kit.defindex === KILLER_BEE), 'the exported package decodes back to Killer Bee');
}, 120000);
