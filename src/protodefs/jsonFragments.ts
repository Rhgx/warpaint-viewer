// Tolerant reader for the JSON fragments modders publish: one protobuf message each,
// snake_case like decoder.ts's output, but pasted from a larger dump. So they may
// carry leading indentation, a trailing comma, and placeholder defindex tokens
// (###, &&&) in place of numbers. Output is plain objects for decoder.ts, which
// owns the cast into message types.
//
// Input is untrusted: fragments are size-capped and must be JSON objects.

import { printParseErrorCode, visit, type ParseErrorCode } from 'jsonc-parser';
import type { ProtoDefJsonFragment } from './types';
import { AppError, ERROR_CODES } from '../errors';
import { isRecord } from '../isRecord';

export type ProtoDefFragmentKind = 'operation' | 'definition' | 'itemDefinition';

export interface NormalizedProtoDefFragment {
  name: string;
  kind: ProtoDefFragmentKind;
  value: Record<string, unknown>;
  /** Files that fit a placeholder reference in this one equally well, the one that was used first. */
  tiedFiles?: string[];
}

// Generous next to real packs (the largest sample is about 250 KB). This bounds
// hostile input without rejecting anything a modder would paste.
export const MAX_FRAGMENT_BYTES = 8 * 1024 * 1024;
/** How many fragments a scan of one package keeps. */
export const MAX_FRAGMENT_ENTRIES = 128;

// Placeholder tokens get ids up here, far above any real defindex, so a synthetic id
// can never collide with a real one and stays recognisable in logs.
export const SYNTHETIC_DEFINDEX_BASE = 900_000_000;

// Matches a numeric or placeholder defindex. The token stops at the next comma, brace,
// bracket or whitespace, where real files put one; placeholders are never quoted.
const DEFINDEX_FIELD = /"defindex"\s*:\s*([^,}\]\s]+)/g;

// Enum names map to numbers, as protobufjs does for decodeType(), so the JSON path
// produces the same shape. jsonExport.ts writes the names back out.
export const PROTO_DEF_TYPE_NUMBERS: Record<string, number> = {
  DEF_TYPE_QUEST_MAP_NODE: 0,
  DEF_TYPE_QUEST_THEME: 2,
  DEF_TYPE_QUEST_MAP_REGION: 3,
  DEF_TYPE_QUEST: 4,
  DEF_TYPE_QUEST_OBJECTIVE: 5,
  DEF_TYPE_PAINTKIT_VARIABLES: 6,
  DEF_TYPE_PAINTKIT_OPERATION: 7,
  DEF_TYPE_PAINTKIT_ITEM_DEFINITION: 8,
  DEF_TYPE_PAINTKIT_DEFINITION: 9,
  DEF_TYPE_HEADER_ONLY: 10,
  DEF_TYPE_QUEST_MAP_STORE_ITEM: 11,
  DEF_TYPE_QUEST_MAP_STAR_TYPE: 12,
};

// Community files are pasted into a bigger dump: strip the leading
// indentation and the trailing comma that made that valid there, nothing else.
function trimFragment(text: string): string {
  return text.trim().replace(/,\s*$/, '');
}

// Each token becomes a negative stand-in, so the text parses and no authored id matches it.
function substitutePlaceholders(text: string, standIns: Map<string, number>): string {
  return text.replace(DEFINDEX_FIELD, (whole, token: string) => {
    if (/^\d+$/.test(token)) return whole;
    const standIn = standIns.get(token) ?? -(standIns.size + 1);
    standIns.set(token, standIn);
    return `"defindex": ${standIn}`;
  });
}

const REFERENCE_KINDS = new Map<string, ProtoDefFragmentKind>([
  ['operation_template', 'operation'],
  ['item_definition_template', 'itemDefinition'],
]);

/** Rewrites every defindex in a message in place. The kind is undefined for an id that names no fragment, such as a prefab. */
export function renumberDefindexes(
  { kind, value }: Pick<NormalizedProtoDefFragment, 'kind' | 'value'>,
  renumber: (defindex: number, kind: ProtoDefFragmentKind | undefined) => number,
): void {
  const walk = (node: unknown, named: ProtoDefFragmentKind | undefined): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry, named);
    } else if (isRecord(node)) {
      if (typeof node.defindex === 'number') node.defindex = renumber(node.defindex, named);
      for (const [key, child] of Object.entries(node)) walk(child, REFERENCE_KINDS.get(key));
    }
  };
  for (const [key, child] of Object.entries(value)) walk(child, key === 'header' ? kind : REFERENCE_KINDS.get(key));
}

export function headerDefindex(value: Record<string, unknown>): number | undefined {
  return isRecord(value.header) && typeof value.header.defindex === 'number' ? value.header.defindex : undefined;
}

/** A definition's name, then the ones it had before renames. `former_names` is the viewer's own field. */
export function paintNames(value: Record<string, unknown>): unknown[] {
  if (!isRecord(value.header)) return [];
  const { name, former_names: former } = value.header;
  return [name, ...(Array.isArray(former) ? former : [])];
}

function coerceEnumStrings(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = coerceEnumStrings(value[i]);
    return value;
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      const raw = value[key];
      value[key] = (key === 'type' && typeof raw === 'string' && Object.hasOwn(PROTO_DEF_TYPE_NUMBERS, raw))
        ? PROTO_DEF_TYPE_NUMBERS[raw]
        : coerceEnumStrings(raw);
    }
  }
  return value;
}

function jsonError(text: string) {
  let firstError: { code: ParseErrorCode; offset: number; line: number; column: number } | undefined;
  visit(text, {
    onError(code, offset, _length, line, column) {
      firstError ??= { code, offset, line: line + 1, column: column + 1 };
    },
  }, { disallowComments: true, allowTrailingComma: false });
  return firstError;
}

function parseFragmentJson(name: string, jsonText: string): Record<string, unknown> {
  let value: unknown;
  try {
    // Keep native JSON semantics and speed; only diagnose rejected input with jsonc-parser.
    value = JSON.parse(jsonText);
  } catch (cause) {
    const error = jsonError(jsonText);
    const message = error ? printParseErrorCode(error.code) : String(cause);
    const context = `File: ${name}\nParser: ${message}`;
    const sourceLocation = error && { line: error.line, column: error.column };
    if (error && message === 'UnexpectedEndOfString') {
      throw new AppError(
        ERROR_CODES.definitionJsonUnterminatedString,
        'Missing closing quotation mark.',
        {
          technicalDetail: `${context}\nThe reported position may only be where parsing stopped; the actual mistake can be earlier in the file.`,
          path: name,
          location: sourceLocation,
          cause,
        },
      );
    }
    if (error && error.offset >= jsonText.length) {
      throw new AppError(
        ERROR_CODES.definitionJsonIncomplete,
        'Incomplete JSON.',
        { technicalDetail: context, path: name, location: sourceLocation, cause },
      );
    }
    throw new AppError(
      ERROR_CODES.definitionJsonSyntax,
      'This file contains invalid JSON. Check the reported area for a missing comma, quotation mark, bracket, or brace.',
      { technicalDetail: context, path: name, location: sourceLocation, cause },
    );
  }
  if (!isRecord(value)) {
    const got = value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value;
    throw new AppError(
      ERROR_CODES.definitionJsonNotObject,
      `This file must contain one JSON object, but it contains ${got}.`,
      { technicalDetail: `Expected one proto_defs JSON object in ${name}; received ${got}.`, path: name },
    );
  }
  return coerceEnumStrings(value) as Record<string, unknown>;
}

// An operation has a top-level operation_node; a definition has a weapon slot carrying
// item_definition_template; an item definition has item_definition_index and a
// definition array. Checked in that order, since the later shapes also have a header.
function classifyShape(value: Record<string, unknown>): ProtoDefFragmentKind | null {
  const opNode = value.operation_node;
  if (Array.isArray(opNode) ? opNode.length > 0 : isRecord(opNode)) return 'operation';
  const header = value.header;
  if (isRecord(header) && header.defindex !== undefined) {
    // The repeated `item` field holds its slots as an array; named weapon fields hold one.
    const isWeaponSlot = (v: unknown) => isRecord(v) && 'item_definition_template' in v;
    const hasWeaponSlot = Object.values(value).some((v) => (Array.isArray(v) ? v.some(isWeaponSlot) : isWeaponSlot(v)));
    if (hasWeaponSlot) return 'definition';
    if (value.item_definition_index !== undefined && Array.isArray(value.definition)) return 'itemDefinition';
  }
  return null;
}

function checkSize(name: string, text: string): void {
  if (text.length > MAX_FRAGMENT_BYTES) {
    throw new AppError(
      ERROR_CODES.definitionJsonTooLarge,
      'This definition file is too large to import. Definition JSON files must be 8 MB or smaller.',
      { technicalDetail: `${name} is ${text.length.toLocaleString()} bytes; the limit is ${MAX_FRAGMENT_BYTES.toLocaleString()} bytes.`, path: name },
    );
  }
}

/**
 * Classifies one fragment by shape alone, since packs name these files inconsistently.
 * Returns null for anything that fails to parse or matches neither shape, rather than
 * throwing, because callers scan whole archives mostly full of unrelated files.
 */
export function classifyProtoDefFragment(text: string): ProtoDefFragmentKind | null {
  try {
    return normalizeProtoDefFragments([{ name: 'fragment', text }])[0].kind;
  } catch {
    return null;
  }
}

interface PlaceholderMessage {
  id: number;
  name: string;
  words: Set<string>;
  users: number;
}

const nameWords = (name: string): Set<string> => new Set(name.toLowerCase().match(/[a-z]+|\d+/g));

const folderOf = (name: string): string => name.slice(0, name.lastIndexOf('/') + 1);

const differingWords = (left: ReadonlySet<string>, right: ReadonlySet<string>): number => (
  [...left, ...right].filter((word) => !left.has(word) || !right.has(word)).length
);

/**
 * Gives stand-ins their final ids. A token names one message of each kind in a pack, so a second message
 * with the same token is from another pack and gets its own id. A reference to such a token goes to a message
 * in the same folder, then to the most similar file name. A tie goes to the one with the fewest users.
 */
function assignPlaceholderIds(fragments: readonly NormalizedProtoDefFragment[], tokenCount: number): void {
  const taken = new Set(fragments.map(({ kind, value }) => `${kind}:${headerDefindex(value)}`));
  const messages = new Map<string, PlaceholderMessage[]>();
  let lastId = SYNTHETIC_DEFINDEX_BASE + tokenCount;
  const ownIds = fragments.map(({ name, kind, value }) => {
    const standIn = headerDefindex(value);
    if (standIn === undefined || standIn >= 0) return undefined;
    let id = SYNTHETIC_DEFINDEX_BASE - standIn;
    while (taken.has(`${kind}:${id}`)) id = lastId += 1;
    taken.add(`${kind}:${id}`);
    const key = `${kind}:${standIn}`;
    messages.set(key, [...(messages.get(key) ?? []), { id, name, words: nameWords(name), users: 0 }]);
    return id;
  });

  fragments.forEach((fragment, index) => {
    const words = nameWords(fragment.name);
    const folder = folderOf(fragment.name);
    const ids = new Map<string, number>();
    const ownId = ownIds[index];
    if (ownId !== undefined) ids.set(`${fragment.kind}:${headerDefindex(fragment.value)}`, ownId);
    renumberDefindexes(fragment, (standIn, kind) => {
      if (standIn >= 0) return standIn;
      const key = `${kind}:${standIn}`;
      let id = ids.get(key);
      if (id === undefined) {
        const candidates = messages.get(key) ?? [];
        const neighbors = candidates.filter(({ name }) => folderOf(name) === folder);
        const ranked = (neighbors.length > 0 ? neighbors : candidates)
          .map((message) => ({ message, distance: differingWords(message.words, words) }))
          .toSorted((left, right) => left.distance - right.distance || left.message.users - right.message.users);
        const target = ranked[0]?.message;
        const tied = ranked.filter(({ distance }) => distance === ranked[0].distance);
        if (tied.length > 1) fragment.tiedFiles = tied.map(({ message }) => message.name);
        if (target) target.users += 1;
        id = target?.id ?? SYNTHETIC_DEFINDEX_BASE - standIn;
        ids.set(key, id);
      }
      return id;
    });
  });
}

/**
 * Normalizes and classifies the fragments of one import together. A placeholder token gets
 * the same synthetic id in every file of a pack (an operation's header and the definition
 * that points at it), and different ids in packs that happen to use the same token.
 *
 * Throws on a fragment that is too large, fails to parse, or matches neither shape:
 * the caller has chosen these files for import, so a bad one should surface as an error.
 */
export function normalizeProtoDefFragments(fragments: ProtoDefJsonFragment[]): NormalizedProtoDefFragment[] {
  for (const fragment of fragments) checkSize(fragment.name, fragment.text);
  const standIns = new Map<string, number>();
  const normalized = fragments.map(({ name, text }) => {
    const value = parseFragmentJson(name, substitutePlaceholders(trimFragment(text), standIns));
    const kind = classifyShape(value);
    if (!kind) {
      throw new AppError(
        ERROR_CODES.definitionUnknownFragment,
        'This file does not look like a war paint operation or definition file. Make sure both exported definition JSON files were selected.',
        { technicalDetail: `${name} has neither a top-level operation_node nor a weapon slot carrying item_definition_template.`, path: name },
      );
    }
    return { name, kind, value };
  });
  if (standIns.size > 0) assignPlaceholderIds(normalized, standIns.size);
  return normalized;
}
