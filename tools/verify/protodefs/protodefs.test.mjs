import assert from 'node:assert/strict';
import { test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { decodeProtoDefs } from '../../../src/protodefs/decoder';
import { applyImplicitStickerSpecs } from '../../../src/protodefs/implicitStickerSpecs';
import { resolveKitRecipe } from '../../../src/protodefs/kitQueries';
import { buildBundle } from '../../lib/recipe-pack.mjs';
import { loadRoot, parseContainer as parseContainerNode, decodeType, DEF_TYPE } from '../../lib/proto.mjs';
import { buildIndex, resolveRecipe as resolveRecipeNode, WEAPON_SLOTS } from '../../lib/resolve.mjs';
import { PUBLIC_DATA } from '../fixtures';

const MISMATCHES_TO_REPORT = 3;

function parseVariantKey(key) {
  const wear = key.match(/_w(\d+)$/);
  const head = wear ? key.slice(0, -wear[0].length) : key;
  const team = head.endsWith('_blu') ? 'blu' : 'red';
  return { weaponKey: head.slice(0, -(team.length + 1)), team, wearIndex: wear ? Number(wear[1]) : 0 };
}

function firstDifference(a, b, trail = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return `${trail || '(root)'}: shipped=${JSON.stringify(a)} ported=${JSON.stringify(b)}`;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const diff = firstDifference(a[key], b[key], trail ? `${trail}.${key}` : key);
    if (diff) return diff;
  }
  return `${trail || '(root)'}: differing object shape`;
}

test('decoder agrees with independent pipeline', () => {
  const vpdPath = process.env.TF2_PROTODEFS ?? path.join(PUBLIC_DATA, 'protodefs-full.bin');

  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'manifest.json'), 'utf8'));
  const weaponsByItemDef = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'item-defs.json'), 'utf8'));
  // tools/extract/warpaints.mjs adds implicit `<base>_s` sticker specs after resolving, from the
  // game's vpk listing. The decoder leaves that to its caller, so apply the same rule here
  // against the textures the pipeline actually shipped.
  const textureKeys = new Set(Object.keys(manifest.textures ?? {}));
  const addImplicitStickerSpecs = (tree) => applyImplicitStickerSpecs(tree, (ref) => textureKeys.has(ref));

  const decoded = decodeProtoDefs(new Uint8Array(fs.readFileSync(vpdPath)), { weaponsByItemDef, builtInIds: [] });

  // The same container resolved through the original Node pipeline. A shipped
  // bundle can legitimately be older than the installed game, so a difference is
  // only a porting bug when the pipeline agrees with the bundle and not with the
  // port. Asking the pipeline directly is the only way to tell the two apart.
  const nodeRoot = loadRoot();
  const nodeContainer = parseContainerNode(vpdPath);
  const nodeDefs = decodeType(nodeRoot, nodeContainer.byType, DEF_TYPE.PAINTKIT_DEFINITION);
  const nodeCtx = buildIndex(
    decodeType(nodeRoot, nodeContainer.byType, DEF_TYPE.PAINTKIT_OPERATION),
    decodeType(nodeRoot, nodeContainer.byType, DEF_TYPE.PAINTKIT_ITEM_DEFINITION),
  );
  const nodeDefById = new Map(nodeDefs.map((def) => [def.header.defindex, def]));

  function resolveWithPipeline(kitId, weaponKey, team, wearIndex) {
    const def = nodeDefById.get(kitId);
    if (!def) return null;
    for (const name of [...WEAPON_SLOTS, 'item']) {
      for (const slot of [].concat(def[name] ?? [])) {
        if (!slot?.item_definition_template) continue;
        const itemDef = nodeCtx.itemDefByIdx.get(slot.item_definition_template.defindex);
        if (!itemDef || weaponsByItemDef[String(itemDef.item_definition_index)] !== weaponKey) continue;
        const resolved = resolveRecipeNode(def, slot, itemDef, wearIndex, team, nodeCtx);
        if (!resolved) return null;
        addImplicitStickerSpecs(resolved.tree);
        return buildBundle([{ key: 'x', tree: resolved.tree }]).trees[0];
      }
    }
    return null;
  }

  const mismatches = [];

  for (const file of fs.readdirSync(path.join(PUBLIC_DATA, 'recipes'))) {
    if (!file.endsWith('.json')) continue;
    const kitId = Number(file.slice(0, -5));
    const bundle = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'recipes', file), 'utf8'));

    for (const [key, treeIndex] of Object.entries(bundle.variants)) {
      const { weaponKey, team, wearIndex } = parseVariantKey(key);
      const resolved = resolveKitRecipe(decoded, kitId, weaponKey, team, wearIndex);
      if (!resolved) {
        if (mismatches.length < MISMATCHES_TO_REPORT) mismatches.push(`kit ${kitId} ${key}: the decoder resolved no recipe`);
        continue;
      }
      addImplicitStickerSpecs(resolved.tree);
      // buildBundle applies the same default-field compaction the shipped bundles
      // were written with, so both sides are compared in one canonical form.
      const packed = buildBundle([{ key, tree: resolved.tree }]).trees[0];
      const expected = bundle.trees[treeIndex];
      if (JSON.stringify(packed) === JSON.stringify(expected)) continue;
      // Stale bundles (the pipeline agrees with the port) are a data-freshness observation, not a failure.
      const pipeline = resolveWithPipeline(kitId, weaponKey, team, wearIndex);
      if (JSON.stringify(pipeline) === JSON.stringify(packed)) continue;
      if (mismatches.length < MISMATCHES_TO_REPORT) mismatches.push(`kit ${kitId} ${key}: ${firstDifference(expected, packed)}`);
    }
  }

  assert.equal(mismatches.length, 0, `The browser decoder disagrees with the independent pipeline:\n${mismatches.join('\n')}`);
}, 120000);
