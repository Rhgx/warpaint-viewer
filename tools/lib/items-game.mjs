// Shared items_game.txt access, so item lookups resolve the same way everywhere.

import fs from 'node:fs';

import { parseKV, kvGet } from './kv.mjs';
import { locLookup } from './localization.mjs';
import { TF_DIR } from './vpk.mjs';

const ITEMS_GAME = `${TF_DIR}/tf/scripts/items/items_game.txt`;

// Whole parsed tree (root key items_game).
export function readItemsGameKV() {
  return parseKV(fs.readFileSync(ITEMS_GAME, 'utf8'));
}

// Item name -> definition. Collections refer to items by name, so this joins them.
export function indexItemsByName(items) {
  const byName = new Map();
  for (const it of Object.values(items)) {
    if (it && typeof it === 'object' && typeof it.name === 'string') byName.set(it.name, it);
  }
  return byName;
}

// Read a value from an item, else from its prefabs in order, each searched the same way.
export function fromItemOrPrefabs(item, prefabs, read) {
  const own = read(item);
  if (own !== undefined) return own;
  const names = kvGet(item, 'prefab');
  if (typeof names !== 'string') return undefined;
  for (const name of names.trim().split(/\s+/)) {
    const prefab = kvGet(prefabs, name);
    const inherited = prefab && fromItemOrPrefabs(prefab, prefabs, read);
    if (inherited !== undefined) return inherited;
  }
  return undefined;
}

// Paintkit defindex from static_attrs, then attributes. Each may hold the value directly or under "value".
export function paintkitIndexOf(item) {
  for (const key of ['static_attrs', 'attributes']) {
    const attr = kvGet(kvGet(item, key), 'paintkit_proto_def_index');
    const index = typeof attr === 'object' ? kvGet(attr, 'value') : attr;
    if (index !== undefined) return Number(index);
  }
  return null;
}

// Localized name, else the definition's own name, else a numeric placeholder so every paintkit has a unique key.
export function paintkitDisplayName(locProto, def) {
  return locLookup(locProto, def.loc_desctoken) || def.header.name || `paintkit_${def.header.defindex}`;
}
