// Writes public/data/grades.json (paintkit name -> grade) from the local TF2 install.
// update:warpaints runs it on every refresh.
//
//   node tools/extract/grades.mjs
//
// items_game's item_collections nest each collection's war paint items under a rarity tier key
// (common ... ancient). Those keys map to the war paint grades (Civilian ... Elite). Names come
// from manifest.json, so run warpaints.mjs first.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { kvGet } from '../lib/kv.mjs';
import { readItemsGameKV, indexItemsByName, paintkitIndexOf } from '../lib/items-game.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const PUBLIC_DATA = path.join(ROOT, 'public', 'data');

// items_game rarity tier name -> war paint grade (see Rarity_*_Weapon loc tokens).
const TIER_TO_GRADE = {
  common: 'civilian',
  uncommon: 'freelance',
  rare: 'mercenary',
  mythical: 'commando',
  legendary: 'assassin',
  ancient: 'elite',
};

function main() {
  const { paintkits } = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'manifest.json'), 'utf8'));
  const nameById = new Map(paintkits.map((p) => [p.id, p.name]));

  console.log('[grades] parsing items_game.txt ...');
  const kv = readItemsGameKV();
  const gameRoot = kvGet(kv, 'items_game');
  const itemsGame = {
    items: kvGet(gameRoot, 'items') || {},
    collections: kvGet(gameRoot, 'item_collections') || {},
  };
  const byName = indexItemsByName(itemsGame.items);

  // paintkit id -> grade, from the rarity-tier nesting of each non-reference collection.
  const gradeById = new Map();
  let conflicts = 0;
  for (const entry of Object.values(itemsGame.collections)) {
    if (!entry || typeof entry !== 'object') continue;
    if (kvGet(entry, 'is_reference_collection')) continue;
    const itemsBlock = kvGet(entry, 'items');
    if (!itemsBlock || typeof itemsBlock !== 'object') continue;
    for (const [tierKey, tierItems] of Object.entries(itemsBlock)) {
      const grade = TIER_TO_GRADE[tierKey.toLowerCase()];
      if (!grade || !tierItems || typeof tierItems !== 'object') continue;
      for (const itemName of Object.keys(tierItems)) {
        const item = byName.get(itemName);
        if (!item) continue;
        const pk = paintkitIndexOf(item);
        if (pk == null || !Number.isFinite(pk)) continue;
        if (gradeById.has(pk) && gradeById.get(pk) !== grade) {
          console.log(`[grades] paintkit ${pk} has conflicting grades: keeping "${gradeById.get(pk)}", ignoring "${grade}"`);
          conflicts++;
          continue;
        }
        gradeById.set(pk, grade);
      }
    }
  }
  console.log(`[grades] mapped ${gradeById.size} paintkits to a grade (${conflicts} conflicts skipped)`);

  // Build the name -> grade output, checking for name collisions across ids.
  const gradeByName = {};
  let nameConflicts = 0;
  for (const [id, grade] of gradeById) {
    const name = nameById.get(id);
    if (!name) continue;
    if (gradeByName[name] !== undefined && gradeByName[name] !== grade) {
      console.log(`[grades] name "${name}" (paintkit ${id}) already mapped to "${gradeByName[name]}", now sees "${grade}"`);
      nameConflicts++;
      continue;
    }
    gradeByName[name] = grade;
  }
  console.log(`[grades] ${Object.keys(gradeByName).length} unique names mapped (${nameConflicts} name conflicts skipped)`);

  const sorted = Object.fromEntries(Object.keys(gradeByName).sort().map((k) => [k, gradeByName[k]]));
  const outPath = path.join(PUBLIC_DATA, 'grades.json');
  fs.writeFileSync(outPath, JSON.stringify(sorted, null, 1));
  console.log(`[grades] wrote ${outPath}`);

  const unmatched = paintkits.filter((p) => sorted[p.name] === undefined);
  console.log(`[grades] manifest coverage: ${paintkits.length - unmatched.length}/${paintkits.length} paintkits matched`);
  if (unmatched.length) {
    console.log(`[grades] unmatched paintkit names: ${unmatched.map((p) => p.name).join(', ')}`);
  }
}

main();
