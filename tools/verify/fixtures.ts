import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';

import type { Manifest } from '../../src/data/types';
import { decodeProtoDefs } from '../../src/protodefs/decoder';
import { extractKitBundle } from '../../src/protodefs/kitQueries';
import type { DecodedContainer } from '../../src/protodefs/decoderShared';
import { asItem, type HeaderMsg, type ItemDefinitionMsg, type OperationNodeMsg } from '../../src/protodefs/messages';
import { buildResolveCtx } from '../../src/protodefs/resolve';
import type { ProtoDefKitBundle, ProtoDefKitMessages } from '../../src/protodefs/types';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PUBLIC_DATA = path.join(ROOT, 'public', 'data');

let shipped: ReturnType<typeof loadShippedProtoDefs> | undefined;

function loadShippedProtoDefs() {
  const weaponsByItemDef: Record<string, string> = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'item-defs.json'), 'utf8'));
  const manifest: Manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DATA, 'manifest.json'), 'utf8'));
  const options = { weaponsByItemDef, builtInIds: manifest.paintkits.map((kit) => kit.id) };
  const baseBytes = new Uint8Array(fs.readFileSync(path.join(PUBLIC_DATA, 'protodefs-base.bin')));
  const fullBytes = new Uint8Array(fs.readFileSync(path.join(PUBLIC_DATA, 'protodefs-full.bin')));
  const full = decodeProtoDefs(fullBytes, options);
  const bundleOf = (defindex: number): ProtoDefKitBundle => {
    const bundle = extractKitBundle(full, defindex);
    assert.ok(bundle, `kit ${defindex} should produce a bundle`);
    return bundle;
  };
  return { manifest, weaponsByItemDef, options, baseBytes, fullBytes, full, bundleOf };
}

/** The shipped proto_defs data, decoded once per test worker. Treat it as read-only. */
export function shippedProtoDefs(): ReturnType<typeof loadShippedProtoDefs> {
  shipped ??= loadShippedProtoDefs();
  return shipped;
}

/** The files of a ZIP, by path. */
export async function unzip(blob: Blob): Promise<Map<string, Uint8Array>> {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const files = new Map<string, Uint8Array>();
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) files.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
    return files;
  } finally {
    await reader.close();
  }
}

export async function fixtureFragments(filePath: string): Promise<Array<{ name: string; text: string }>> {
  const files = await unzip(new Blob([fs.readFileSync(filePath)]));
  return [...files]
    .filter(([name]) => name.toLowerCase().endsWith('.json'))
    .map(([name, bytes]) => ({ name, text: new TextDecoder().decode(bytes) }));
}

/** Reads a nested field of an untyped message (mutation results are plain records), or undefined. */
export function dig(value: unknown, ...path: Array<string | number>): unknown {
  return path.reduce<unknown>((node, key) => (node !== null && typeof node === 'object' ? Reflect.get(node, key) : undefined), value);
}

type CloseExpected = number | readonly CloseExpected[] | { readonly [key: string]: CloseExpected };

/** Asserts a number, or every listed element or field of `expected` (recursively), matches `actual` within 1e-9. */
export function close(actual: unknown, expected: CloseExpected, message: string): void {
  if (typeof expected === 'number') {
    assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${String(actual)}`);
    return;
  }
  for (const [key, value] of Object.entries(expected)) close(dig(actual, key), value, `${message} ${key}`);
}

// Minimal authored operation nodes for operation-graph tests.
export const textureNode = (name: string): OperationNodeMsg => ({ stage: { texture_lookup: { texture: { string: name } } } });
export const selectNode = (group = 32): OperationNodeMsg => ({ stage: { select: { groups: { string: 'groups' }, select: [{ uint32: group }] } } });
export const addNode = (children: OperationNodeMsg[]): OperationNodeMsg => ({ stage: { combine_add: { operation_node: children } } });
export const lerpNode = (children: OperationNodeMsg[]): OperationNodeMsg => ({ stage: { combine_lerp: { operation_node: children } } });

function hasHeader(value: Record<string, unknown>): value is Record<string, unknown> & { header: HeaderMsg } {
  return typeof dig(value, 'header', 'defindex') === 'number';
}

/** A one-kit container over synthetic messages; each named weapon slot the definition holds reads `itemDefinition`. */
export function syntheticContainer(messages: ProtoDefKitMessages, itemDefinition: ItemDefinitionMsg, weaponKeys: readonly string[]): DecodedContainer {
  const { definition, operation } = messages;
  assert.ok(hasHeader(definition) && hasHeader(operation), 'synthetic messages need numeric header defindexes');
  const slots = weaponKeys.flatMap((weaponKey) => {
    const item = asItem(definition[weaponKey]);
    return item ? [{ item, itemDef: itemDefinition, weaponKey }] : [];
  });
  return {
    ctx: buildResolveCtx([operation], [itemDefinition]),
    kitsByDefindex: new Map([[definition.header.defindex, { def: definition, slots }]]),
    index: { kits: [] },
  };
}
