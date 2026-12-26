/**
 * Writes a proto_defs container with one war paint spliced in, so a paint held only
 * in memory can exist in someone's game. The layout must match src/protodefs/container.ts.
 *
 * Unchanged blocks are copied byte for byte, never decoded and re-encoded, so the rest
 * of Valve's data cannot drift and, with nothing spliced, the output equals the input.
 * The base must be complete: a container in tf/custom/ shadows the game's copy instead
 * of merging with it.
 */

import { parseProtoDefGroups, type ProtoDefGroup } from '../protodefs/container';
import { DEF_TYPE, MSG_FOR_DEFTYPE, loadRoot } from '../protodefs/decodeContainer';
import type { ProtoDefKitBundle } from '../protodefs/types';
import { paintkitNameToken } from './localization';

export function writeProtoDefGroups(groups: readonly ProtoDefGroup[]): Uint8Array {
  let total = 0;
  for (const group of groups) {
    total += 8;
    for (const payload of group.payloads) total += 4 + payload.length;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const group of groups) {
    view.setInt32(offset, group.defType, true);
    view.setInt32(offset + 4, group.payloads.length, true);
    offset += 8;
    for (const payload of group.payloads) {
      view.setInt32(offset, payload.length, true);
      offset += 4;
      out.set(payload, offset);
      offset += payload.length;
    }
  }
  return out;
}

/** Serializes one decoded message back to the bytes a container block holds. */
function encodeProtoDefMessage(defType: number, value: Record<string, unknown>): Uint8Array {
  const message = loadRoot().lookupType(MSG_FOR_DEFTYPE[defType]);
  // fromObject before verify: decoded messages hold plain numbers and strings where
  // the schema wants enums and longs.
  const prepared = message.fromObject(value);
  const invalid = message.verify(prepared);
  if (invalid) throw new Error(`This war paint's definition does not fit the game's schema: ${invalid}`);
  return message.encode(prepared).finish();
}

function headerDefindex(value: Record<string, unknown>): number | undefined {
  const header = value.header;
  if (header === null || typeof header !== 'object') return undefined;
  const defindex = (header as Record<string, unknown>).defindex;
  return typeof defindex === 'number' ? defindex : undefined;
}

/** Reads every defindex a container already uses for one defType. */
export function usedDefindexes(groups: readonly ProtoDefGroup[], defType: number): Set<number> {
  return new Set(decodeGroup(groups, defType).keys());
}

function nextFreeDefindex(used: ReadonlySet<number>): number {
  let candidate = 0;
  for (const value of used) if (value >= candidate) candidate = value + 1;
  return candidate;
}

/** Sets a message's own defindex, leaving every reference it holds alone. */
function setHeaderDefindex(value: Record<string, unknown>, defindex: number): void {
  const header = value.header;
  if (header === null || typeof header !== 'object') {
    throw new Error('This message has no header to assign a defindex to.');
  }
  (header as Record<string, unknown>).defindex = defindex;
}

/**
 * Points the name token at the final defindex, since the token embeds it
 * ("9_431_field { field_number: 2 }") and the game looks the name up by it.
 * Community JSON often keeps an authored placeholder ("9_###_field ...") after the
 * importer assigns a numeric id, so the token is rebuilt rather than substituted.
 */
function retargetLocToken(definition: Record<string, unknown>, to: number): void {
  definition.loc_desctoken = paintkitNameToken(to);
}

export type SpliceMode = 'append' | 'overwrite';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/** The entries of a decoded field as a list, since a single-entry repeated field can decode to the bare value. */
function entriesOf(value: unknown): Record<string, unknown>[] {
  const list: unknown[] = Array.isArray(value) ? value : [value];
  return list.filter(isRecord);
}

/** The `key` reference each entry of a field holds, e.g. the operation_template of every wear. */
function referencesIn(value: unknown, key: string): Record<string, unknown>[] {
  const references: Record<string, unknown>[] = [];
  for (const entry of entriesOf(value)) {
    const reference = entry[key];
    if (isRecord(reference)) references.push(reference);
  }
  return references;
}

/** Every weapon slot's item_definition_template, whether a named weapon field or an `item` entry. */
function slotTemplates(definition: Record<string, unknown>): Record<string, unknown>[] {
  return Object.values(definition).flatMap((value) => referencesIn(value, 'item_definition_template'));
}

function refDefindex(reference: Record<string, unknown>): number {
  if (typeof reference.defindex !== 'number') throw new Error('A reference in this war paint has no defindex.');
  return reference.defindex;
}

function messageDefindex(message: Record<string, unknown>): number {
  const defindex = headerDefindex(message);
  if (defindex === undefined) throw new Error('A message in this war paint has no defindex to rewrite.');
  return defindex;
}

function mappedDefindex(map: ReadonlyMap<number, number>, from: number): number {
  const to = map.get(from);
  if (to === undefined) throw new Error(`This war paint refers to defindex ${from}, which its bundle does not include.`);
  return to;
}

/** Decodes one block payload to plain objects, the same shape decodeType() produces. */
function decodeMessage(defType: number, payload: Uint8Array): Record<string, unknown> {
  const message = loadRoot().lookupType(MSG_FOR_DEFTYPE[defType]);
  return message.toObject(message.decode(payload), { longs: Number, enums: Number, defaults: false });
}

/** Every message of one defType in the container, keyed by its defindex. */
function decodeGroup(groups: readonly ProtoDefGroup[], defType: number): Map<number, Record<string, unknown>> {
  const decoded = new Map<number, Record<string, unknown>>();
  for (const group of groups) {
    if (group.defType !== defType) continue;
    for (const payload of group.payloads) {
      const message = decodeMessage(defType, payload);
      const defindex = headerDefindex(message);
      if (defindex !== undefined) decoded.set(defindex, message);
    }
  }
  return decoded;
}

/** Pairs a bundle reference with a target one; a pairing that maps two things to one id would write one payload over the other. */
function pairDefindex(map: Map<number, number>, from: number, to: number): void {
  const existing = map.get(from);
  const conflict = (existing !== undefined && existing !== to)
    || [...map].some(([other, target]) => target === to && other !== from);
  if (conflict) throw new Error("This war paint's wear layout does not line up with the one it would overwrite.");
  map.set(from, to);
}

function itemDefinitionFor(items: ReadonlyMap<number, Record<string, unknown>>, template: Record<string, unknown>): Record<string, unknown> {
  const item = items.get(refDefindex(template));
  if (!item) throw new Error('A weapon slot in this war paint points at an item definition it does not include.');
  return item;
}

export interface SpliceProtoDefBundleOptions {
  /** A complete container: the shipped snapshot, or the player's own file. */
  baseBytes: Uint8Array;
  /** The paint to add or replace, as produced by extractKitBundle(). */
  bundle: ProtoDefKitBundle;
  /**
   * 'append' adds the paint under fresh defindexes, which needs a plugin to equip in
   * game. 'overwrite' replaces an existing paint kit, so an item the player owns
   * renders as this paint.
   */
  mode: SpliceMode;
  /** Paint kit defindex to replace. Required when mode is 'overwrite'. */
  targetDefindex?: number;
}

export interface SpliceProtoDefBundleResult {
  bytes: Uint8Array;
  /** Defindex the paint kit ended up at, i.e. what names it in game. */
  paintkitDefindex: number;
  /** True when an existing kit was replaced rather than a new one added. */
  replaced: boolean;
  /** Defindex each bundle operation was written at, in bundle.operations order. */
  operationDefindexes: number[];
  /** Defindex each bundle item definition was written at, in bundle.itemDefinitions order. */
  itemDefinitionDefindexes: number[];
  /** Weapon slots left out because no item definition exists for them. The game crashes on such a slot. */
  droppedSlots: string[];
}

interface SpliceIds {
  paintkitDefindex: number;
  /** Bundle operation defindex -> defindex it is written at. */
  operationMap: Map<number, number>;
  /** Bundle item definition defindex -> defindex it is written at. */
  itemDefinitionMap: Map<number, number>;
}

/** Fresh ids for an append: a running counter per defType, starting past what the container already uses. */
function allocateIds(bundle: ProtoDefKitBundle, groups: readonly ProtoDefGroup[]): SpliceIds {
  const operationMap = new Map<number, number>();
  const itemDefinitionMap = new Map<number, number>();
  let nextOperation = nextFreeDefindex(usedDefindexes(groups, DEF_TYPE.PAINTKIT_OPERATION));
  for (const operation of bundle.operations) {
    operationMap.set(messageDefindex(operation), nextOperation);
    nextOperation += 1;
  }
  let nextItem = nextFreeDefindex(usedDefindexes(groups, DEF_TYPE.PAINTKIT_ITEM_DEFINITION));
  for (const item of bundle.itemDefinitions) {
    itemDefinitionMap.set(messageDefindex(item), nextItem);
    nextItem += 1;
  }
  return {
    paintkitDefindex: nextFreeDefindex(usedDefindexes(groups, DEF_TYPE.PAINTKIT_DEFINITION)),
    operationMap,
    itemDefinitionMap,
  };
}

/**
 * Ids for a per-wear overwrite: the target's own item definitions and operations. Weapon
 * slots pair by items_game item_definition_index, and each wear pairs by position.
 */
function pairWithTarget(
  bundle: ProtoDefKitBundle,
  target: { defindex: number; definition: Record<string, unknown> },
  groups: readonly ProtoDefGroup[],
): SpliceIds {
  const bundleItems = new Map<number, Record<string, unknown>>();
  for (const item of bundle.itemDefinitions) bundleItems.set(messageDefindex(item), item);
  const targetItems = decodeGroup(groups, DEF_TYPE.PAINTKIT_ITEM_DEFINITION);
  const bundleSlots = slotTemplates(bundle.definition).map((template) => itemDefinitionFor(bundleItems, template));
  const targetSlots = slotTemplates(target.definition).map((template) => itemDefinitionFor(targetItems, template));
  const operationMap = new Map<number, number>();
  const itemDefinitionMap = new Map<number, number>();
  if (bundleSlots.length !== targetSlots.length) {
    throw new Error("This war paint's weapon slots do not match the ones it would overwrite.");
  }
  for (const bundleItem of bundleSlots) {
    const targetItem = targetSlots.find((item) => item.item_definition_index === bundleItem.item_definition_index);
    if (!targetItem) throw new Error("This war paint's weapon slots do not match the ones it would overwrite.");
    const bundleWears = referencesIn(bundleItem.definition, 'operation_template');
    const targetWears = referencesIn(targetItem.definition, 'operation_template');
    if (bundleWears.length !== targetWears.length) {
      throw new Error("This war paint's wear count for a weapon does not match the one it would overwrite.");
    }
    itemDefinitionMap.set(messageDefindex(bundleItem), messageDefindex(targetItem));
    bundleWears.forEach((wear, index) => pairDefindex(operationMap, refDefindex(wear), refDefindex(targetWears[index])));
  }
  return { paintkitDefindex: target.defindex, operationMap, itemDefinitionMap };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Gives a top-level paint's weapon slots item definitions that exist in the container. The author's
 * own ones are added under fresh ids, and a slot whose definition is nowhere to be found is removed.
 */
function placeSlotItemDefinitions(
  definition: Record<string, unknown>,
  bundle: ProtoDefKitBundle,
  groups: readonly ProtoDefGroup[],
): { payloads: Map<number, Uint8Array>; droppedSlots: string[] } {
  const encode = (item: Record<string, unknown>) => encodeProtoDefMessage(DEF_TYPE.PAINTKIT_ITEM_DEFINITION, item);
  const supplied = new Map((bundle.slotItemDefinitions ?? []).map((item) => [messageDefindex(item), item]));
  const existing = decodeGroup(groups, DEF_TYPE.PAINTKIT_ITEM_DEFINITION);
  let nextItem = nextFreeDefindex(new Set(existing.keys()));
  const payloads = new Map<number, Uint8Array>();
  const placedAt = new Map<number, number>();
  const droppedSlots: string[] = [];

  const place = (template: Record<string, unknown>): boolean => {
    const from = refDefindex(template);
    const item = supplied.get(from);
    const stock = existing.get(from);
    if (!item) return stock !== undefined;
    if (!placedAt.has(from)) {
      const bytes = encode(item);
      if (stock && sameBytes(encode(stock), bytes)) {
        placedAt.set(from, from);
      } else {
        const copy = structuredClone(item);
        setHeaderDefindex(copy, nextItem);
        payloads.set(nextItem, encode(copy));
        placedAt.set(from, nextItem);
        nextItem += 1;
      }
    }
    template.defindex = mappedDefindex(placedAt, from);
    return true;
  };

  for (const [slot, value] of Object.entries(definition)) {
    const entries = entriesOf(value);
    const kept = entries.filter((entry) => {
      const template = entry.item_definition_template;
      return !isRecord(template) || place(template);
    });
    if (kept.length === entries.length) continue;
    droppedSlots.push(slot);
    if (kept.length > 0) definition[slot] = kept;
    else delete definition[slot];
  }
  return { payloads, droppedSlots };
}

/**
 * Splices a paint into a container. A top-level paint has one operation, which its
 * definition names; a per-wear paint's weapon slots point at item definitions, and each
 * of those points at one operation per wear. Append allocates fresh ids. Overwrite reuses
 * the target's own, except that a top-level paint adds its operation and its own item
 * definitions under fresh ids, since other paints may share the target's.
 */
export function spliceProtoDefBundle(options: SpliceProtoDefBundleOptions): SpliceProtoDefBundleResult {
  const { bundle } = options;
  const topLevel = bundle.itemDefinitions.length === 0 && bundle.operations.length === 1;
  if (!topLevel && (bundle.operations.length === 0 || bundle.itemDefinitions.length === 0)) {
    throw new Error('This war paint has no operations or item definitions to splice.');
  }

  const groups = parseProtoDefGroups(options.baseBytes);
  const target = options.mode === 'overwrite' ? findOverwriteTarget(groups, options.targetDefindex) : undefined;
  if (target && Boolean(target.definition.operation_template) !== topLevel) {
    throw new Error('This war paint is top-level or per-wear, and the one it would overwrite is not.');
  }
  const { operationMap, itemDefinitionMap, ...ids } = target && !topLevel
    ? pairWithTarget(bundle, target, groups)
    : allocateIds(bundle, groups);
  const paintkitDefindex = target?.defindex ?? ids.paintkitDefindex;

  // Every payload is built from a copy, so the caller's bundle keeps its ids.
  const operationPayloads = new Map<number, Uint8Array>();
  for (const operation of bundle.operations) {
    const copy = structuredClone(operation);
    const defindex = mappedDefindex(operationMap, messageDefindex(operation));
    setHeaderDefindex(copy, defindex);
    operationPayloads.set(defindex, encodeProtoDefMessage(DEF_TYPE.PAINTKIT_OPERATION, copy));
  }

  const itemPayloads = new Map<number, Uint8Array>();
  for (const item of bundle.itemDefinitions) {
    const copy = structuredClone(item);
    const defindex = mappedDefindex(itemDefinitionMap, messageDefindex(item));
    setHeaderDefindex(copy, defindex);
    for (const wear of referencesIn(copy.definition, 'operation_template')) {
      wear.defindex = mappedDefindex(operationMap, refDefindex(wear));
    }
    itemPayloads.set(defindex, encodeProtoDefMessage(DEF_TYPE.PAINTKIT_ITEM_DEFINITION, copy));
  }

  const definition = structuredClone(bundle.definition);
  setHeaderDefindex(definition, paintkitDefindex);
  retargetLocToken(definition, paintkitDefindex);
  let droppedSlots: string[] = [];
  const operationReference = definition.operation_template;
  if (isRecord(operationReference)) {
    operationReference.defindex = mappedDefindex(operationMap, refDefindex(operationReference));
    const slots = placeSlotItemDefinitions(definition, bundle, groups);
    for (const [defindex, payload] of slots.payloads) itemPayloads.set(defindex, payload);
    droppedSlots = slots.droppedSlots;
  } else {
    for (const template of slotTemplates(definition)) {
      template.defindex = mappedDefindex(itemDefinitionMap, refDefindex(template));
    }
  }
  const definitionPayloads = new Map<number, Uint8Array>([
    [paintkitDefindex, encodeProtoDefMessage(DEF_TYPE.PAINTKIT_DEFINITION, definition)],
  ]);

  const placed = new Map<number, Map<number, Uint8Array>>([
    [DEF_TYPE.PAINTKIT_OPERATION, operationPayloads],
    [DEF_TYPE.PAINTKIT_ITEM_DEFINITION, itemPayloads],
    [DEF_TYPE.PAINTKIT_DEFINITION, definitionPayloads],
  ]);
  const total = [...placed.values()].reduce((sum, payloads) => sum + payloads.size, 0);
  let written = 0;
  const spliced = groups.map((group) => {
    const payloadsByDefindex = placed.get(group.defType);
    if (!payloadsByDefindex) return group;
    if (!target || (topLevel && group.defType !== DEF_TYPE.PAINTKIT_DEFINITION)) {
      written += payloadsByDefindex.size;
      return { defType: group.defType, payloads: [...group.payloads, ...payloadsByDefindex.values()] };
    }
    const payloads = group.payloads.map((payload) => {
      const defindex = headerDefindex(decodeMessage(group.defType, payload));
      const replacement = defindex === undefined ? undefined : payloadsByDefindex.get(defindex);
      if (replacement === undefined) return payload;
      written += 1;
      return replacement;
    });
    return { defType: group.defType, payloads };
  });
  // Overwrite can only replace ids that exist, so a shortfall means the base is not the
  // target's container. Refuse rather than leave new entries unreferenced. A top-level paint
  // is not held to this, so a base that repeats a block or a defindex still works for it.
  if (!topLevel && written !== total) {
    throw new Error('The base definitions are missing a block or entry this war paint is written to.');
  }

  return {
    bytes: writeProtoDefGroups(spliced),
    paintkitDefindex,
    replaced: target !== undefined,
    operationDefindexes: bundle.operations.map((operation) => mappedDefindex(operationMap, messageDefindex(operation))),
    itemDefinitionDefindexes: bundle.itemDefinitions.map((item) => mappedDefindex(itemDefinitionMap, messageDefindex(item))),
    droppedSlots,
  };
}

function findOverwriteTarget(groups: readonly ProtoDefGroup[], targetDefindex: number | undefined): { defindex: number; definition: Record<string, unknown> } {
  if (targetDefindex === undefined) throw new Error('Choose which war paint to overwrite.');
  const definition = decodeGroup(groups, DEF_TYPE.PAINTKIT_DEFINITION).get(targetDefindex);
  if (!definition) {
    throw new Error(`No war paint with defindex ${targetDefindex} exists in these definitions to overwrite.`);
  }
  return { defindex: targetDefindex, definition };
}
