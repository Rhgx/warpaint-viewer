import type { ProtoDefKitMessages } from '../protodefs/types';
import {
  many, type Many, type OperationNodeMsg, type OperationStageMsg, type VarDefMsg, type VarFieldMsg,
} from '../protodefs/messages';

/** A refused edit is preferable to silently changing a different authored scope. */
export class EditorMutationAmbiguityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditorMutationAmbiguityError';
  }
}

export function cloneMessages(messages: ProtoDefKitMessages): ProtoDefKitMessages {
  // Exported proto messages are intentionally plain data. structuredClone keeps
  // unknown keys and singleton-vs-array field shape unlike JSON round-tripping.
  return structuredClone(messages);
}

export function literalFieldValue(field: VarFieldMsg | undefined): string | undefined {
  if (!field) return undefined;
  for (const key of ['string', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'] as const) {
    if (field[key] !== undefined) return String(field[key]);
  }
  return undefined;
}

/** The definition and operation headers, in lookup order. A missing or malformed header is skipped. */
export function editableHeaders(messages: ProtoDefKitMessages): (Record<string, unknown> & { variables?: Many<VarDefMsg> })[] {
  return [messages.definition.header, messages.operation.header].filter((header): header is Record<string, unknown> => (
    Boolean(header) && typeof header === 'object' && !Array.isArray(header)
  ));
}

export function findEditableVariable(
  messages: ProtoDefKitMessages,
  variableName: string,
): { owner: Record<string, unknown>; all: Many<VarDefMsg>; index: number; variable: VarDefMsg } {
  for (const owner of editableHeaders(messages)) {
    const all = owner.variables;
    const matches = many(all).flatMap((variable, index) => (
      variable.name === variableName ? [{ owner, all, index, variable }] : []
    ));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new EditorMutationAmbiguityError(`Select variable “${variableName}” appears ${matches.length} times in one header.`);
    }
  }
  throw new EditorMutationAmbiguityError(`Select variable “${variableName}” is not present in an editable header.`);
}

/** Walks named fields and list indexes from `root`. Undefined when any step is missing. */
export function readAtPath(root: unknown, path: readonly string[]): unknown {
  let cursor = root;
  for (const part of path) {
    if (Array.isArray(cursor)) {
      const index = Number(part);
      cursor = Number.isInteger(index) ? cursor[index] : undefined;
    } else if (cursor && typeof cursor === 'object') {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cursor;
}

/** One weapon's override of a variable and its exact path, or null unless the collection holds exactly one. */
export function findWeaponOverride(
  messages: ProtoDefKitMessages,
  collectionPath: readonly string[],
  variableName: string,
): { field: VarFieldMsg; path: readonly string[] } | null {
  const collection = readAtPath(messages, collectionPath) as Many<VarFieldMsg>;
  const matches = many(collection).flatMap((field, index) => (
    field.variable === variableName
      ? [{ field, path: Array.isArray(collection) ? [...collectionPath, String(index)] : collectionPath }]
      : []
  ));
  return matches.length === 1 ? matches[0] : null;
}

export function selectFieldValue(messages: ProtoDefKitMessages, field: VarFieldMsg): string | undefined {
  if (!field.variable) return literalFieldValue(field);
  return findEditableVariable(messages, field.variable).variable.value;
}

export function setSelectFieldValue(
  messages: ProtoDefKitMessages,
  field: VarFieldMsg,
  value: string,
  lockInheritance = false,
  sourcePath?: readonly string[],
  overridePath?: readonly string[],
): VarFieldMsg {
  if (!field.variable) return fieldWithLiteralLike(field, value);
  if (sourcePath && sourcePath[0] === 'definition' && sourcePath[1] !== 'header') {
    setVariableFieldAtSourcePath(messages, field.variable, sourcePath, value);
    return field;
  }
  if (overridePath) upsertVariableFieldAtPath(messages, field.variable, overridePath, value);
  const patch = overridePath ? { inherit: true } : { value, ...(lockInheritance ? { inherit: false } : {}) };
  const match = findEditableVariable(messages, field.variable);
  const replaced = many(match.all).map((variable, index) => (
    index === match.index ? { ...variable, ...patch } : variable
  ));
  replaceMany(match.owner, 'variables', match.all, replaced);
  return field;
}

/** The object that holds a weapon's `variable` list. Weapons in the repeated `item` array have an index in their path. */
export function weaponOverrideCollection(
  messages: ProtoDefKitMessages,
  collectionPath: readonly string[],
): { owner: Record<string, unknown>; key: string; fields: Many<VarFieldMsg> } | null {
  const owner = readAtPath(messages, collectionPath.slice(0, -1));
  const key = collectionPath.at(-1);
  if (!owner || typeof owner !== 'object' || Array.isArray(owner) || key === undefined) return null;
  const record = owner as Record<string, unknown>;
  return { owner: record, key, fields: record[key] as Many<VarFieldMsg> };
}

export function upsertVariableFieldAtPath(
  messages: ProtoDefKitMessages,
  variableName: string,
  collectionPath: readonly string[],
  value: string,
): void {
  const collection = weaponOverrideCollection(messages, collectionPath);
  if (!collection) {
    throw new EditorMutationAmbiguityError(`Variable "${variableName}" has no editable weapon override collection.`);
  }
  const { owner, key, fields: prior } = collection;
  const fields = many(prior);
  const matches = fields.flatMap((field, index) => field.variable === variableName ? [index] : []);
  if (matches.length > 1) {
    throw new EditorMutationAmbiguityError(`Variable "${variableName}" has multiple weapon overrides.`);
  }
  const next = matches.length === 1
    ? fields.map((field, index) => index === matches[0] ? { ...field, string: value } : field)
    : [...fields, { variable: variableName, string: value }];
  replaceMany(owner, key, prior, next);
}

export function fieldWithLiteralLike(existing: VarFieldMsg | undefined, value: string): VarFieldMsg {
  if (existing?.variable) throw new EditorMutationAmbiguityError(`Field is controlled by variable “${existing.variable}”, not a literal.`);
  if (existing?.float !== undefined) return { float: Number(value) };
  if (existing?.double !== undefined) return { double: Number(value) };
  if (existing?.uint32 !== undefined) return { uint32: Number(value) };
  if (existing?.uint64 !== undefined) return { uint64: Number(value) };
  if (existing?.sint32 !== undefined) return { sint32: Number(value) };
  if (existing?.sint64 !== undefined) return { sint64: Number(value) };
  if (existing?.bool !== undefined) return { bool: value === 'true' || value === '1' };
  return { string: value };
}

export function collectStages(nodes: Many<OperationNodeMsg>, callback: (stage: OperationStageMsg) => void): void {
  for (const node of many(nodes)) {
    if (!node.stage) continue;
    callback(node.stage);
    for (const combine of [node.stage.combine_multiply, node.stage.combine_add, node.stage.combine_lerp]) {
      if (combine) collectStages(combine.operation_node, callback);
    }
    if (node.stage.apply_sticker) collectStages(node.stage.apply_sticker.operation_node, callback);
  }
}

export function replaceMany<T>(owner: Record<string, unknown>, key: string, prior: Many<T>, next: T[]): void {
  owner[key] = Array.isArray(prior) ? next : (next.length === 1 ? next[0] : next);
}

export function setVariableFieldAtSourcePath(
  messages: ProtoDefKitMessages,
  variableName: string,
  sourcePath: readonly string[],
  value: string,
): void {
  const owner = readAtPath(messages, sourcePath.slice(0, -1)) as Record<string, VarFieldMsg | undefined> | undefined;
  const key = sourcePath.at(-1)!;
  const field = owner?.[key];
  if (!owner || field?.variable !== variableName) {
    throw new EditorMutationAmbiguityError(`Weapon provenance no longer identifies variable “${variableName}” in this draft.`);
  }
  owner[key] = { ...fieldWithLiteralLike({ ...field, variable: undefined }, value), variable: variableName };
}
