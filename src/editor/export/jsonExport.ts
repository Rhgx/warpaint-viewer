/**
 * JSON export for the editor's proto_defs messages. Output is strict JSON, unlike the importer,
 * which accepts malformed snippets, so it imports without placeholder ids.
 */

import { normalizeProtoDefFragments, PROTO_DEF_TYPE_NUMBERS, type NormalizedProtoDefFragment, type ProtoDefFragmentKind } from '../../protodefs/jsonFragments';
import type { ProtoDefJsonFragment, ProtoDefKitBundle } from '../../protodefs/types';
import { sanitizePackName } from '../../export/plan';
import { isRecord } from '../../isRecord';

interface ProtoDefKitFragment extends ProtoDefJsonFragment {
  kind: ProtoDefFragmentKind;
  defindex: number;
}

type JsonObject = Record<string, unknown>;

function defindexAt(value: JsonObject, path: string): number {
  const header = value.header;
  if (!isRecord(header) || typeof header.defindex !== 'number'
    || !Number.isSafeInteger(header.defindex) || header.defindex < 0) {
    throw new Error(`${path}.header.defindex must be a non-negative safe integer.`);
  }
  return header.defindex;
}

function operationReference(definition: JsonObject): number {
  const reference = definition.operation_template;
  if (!isRecord(reference) || typeof reference.defindex !== 'number'
    || !Number.isSafeInteger(reference.defindex) || reference.defindex < 0) {
    throw new Error('definition.operation_template.defindex must be a non-negative safe integer.');
  }
  return reference.defindex;
}

const PROTO_DEF_TYPE_NAMES = new Map(Object.entries(PROTO_DEF_TYPE_NUMBERS).map(([name, number]) => [number, name]));

// Matches the community proto_defs dump. The importer maps the enum names back, so the round-trip guard still holds.
function dumpStyleValue(key: string, value: unknown): unknown {
  return key === 'type' && typeof value === 'number' ? PROTO_DEF_TYPE_NAMES.get(value) ?? value : value;
}

function equivalent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((entry, index) => equivalent(entry, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
      && equivalent(left[key], right[key]));
}

function stemFor(definitionDefindex: number, requestedName?: string): string {
  // These names become browser downloads, so reuse the pack-name contract to block path separators.
  return requestedName?.trim()
    ? sanitizePackName(requestedName)
    : `paintkit-${definitionDefindex}`;
}

export type KitMessage = Pick<NormalizedProtoDefFragment, 'kind' | 'value'>;

/** A bundle's messages in import order: operations, item definitions, then the definition. */
export function kitMessages(bundle: ProtoDefKitBundle): KitMessage[] {
  return [
    ...bundle.operations.map((value) => ({ kind: 'operation' as const, value })),
    ...bundle.itemDefinitions.map((value) => ({ kind: 'itemDefinition' as const, value })),
    { kind: 'definition', value: bundle.definition },
  ];
}

const isTopLevel = (bundle: ProtoDefKitBundle): boolean => bundle.itemDefinitions.length === 0 && bundle.operations.length === 1;

function kitFragments(bundle: ProtoDefKitBundle, stringify: (value: JsonObject) => string, name?: string): ProtoDefKitFragment[] {
  const stem = stemFor(defindexAt(bundle.definition, 'definition'), name);
  return kitMessages(bundle).map(({ kind, value }) => {
    const defindex = defindexAt(value, kind);
    const part = kind === 'itemDefinition' ? 'item' : kind;
    const suffix = kind === 'definition' || isTopLevel(bundle) ? part : `${part}_${defindex}`;
    return { kind, defindex, name: `${stem}__${suffix}.json`, text: stringify(value) };
  });
}

/** `former_names` is only for the viewer, so it never leaves in an export. */
function withoutFormerNames(bundle: ProtoDefKitBundle): ProtoDefKitBundle {
  if (!isRecord(bundle.definition.header)) return bundle;
  const header = { ...bundle.definition.header };
  delete header.former_names;
  return { ...bundle, definition: { ...bundle.definition, header } };
}

/**
 * Serializes a kit bundle into one strict JSON fragment per operation, item definition and the definition.
 * Absent, string, fractional or mismatched ids are rejected, so no importer placeholders such as `###` are emitted.
 * `name` only sets the file-name stem.
 */
export function serializeProtoDefKitBundle(source: ProtoDefKitBundle, name?: string): ProtoDefKitFragment[] {
  const bundle = withoutFormerNames(source);
  const fragments = kitFragments(bundle, (value) => `${JSON.stringify(value, dumpStyleValue, '\t')}\n`, name);
  if (isTopLevel(bundle)) {
    const [{ defindex }] = fragments;
    const referenced = operationReference(bundle.definition);
    if (referenced !== defindex) {
      throw new Error(`definition.operation_template.defindex (${referenced}) must match operation.header.defindex (${defindex}).`);
    }
  }
  if (new Set(fragments.map((fragment) => fragment.name)).size !== fragments.length) {
    throw new Error('The supplied kit bundle contains two messages with the same defindex.');
  }

  // Round-trip our own output through the importer so the contract cannot drift from it.
  const messages = kitMessages(bundle);
  const roundTrips = normalizeProtoDefFragments(fragments).every(({ kind, value }, index) => (
    kind === messages[index].kind && equivalent(value, messages[index].value)
  ));
  if (!roundTrips) {
    throw new Error('The supplied kit bundle cannot round-trip through the proto_defs JSON fragment importer.');
  }

  return fragments;
}

/** Compact fragments for the live preview. Skips pretty-printing and the round-trip guard, since the preview decoder rejects bad fragments itself. */
export function serializeProtoDefKitBundlePreview(bundle: ProtoDefKitBundle): ProtoDefKitFragment[] {
  return kitFragments(bundle, (value) => JSON.stringify(value));
}
