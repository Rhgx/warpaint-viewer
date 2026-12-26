import { many, type Many, type VarDefMsg, type VarFieldMsg } from './messages';

export interface VarEntry {
  value: string;
  canOverride: boolean;
}

function toNums(str: string | undefined): number[] {
  if (str == null) return [];
  return String(str).trim().split(/\s+/).filter(Boolean).map(Number);
}

export function parseRange(str: string | undefined, dflt: [number, number]): [number, number];
export function parseRange(str: string | undefined, dflt: null): [number, number] | null;
export function parseRange(str: string | undefined, dflt: [number, number] | null): [number, number] | null {
  const n = toNums(str);
  if (n.length === 0) return dflt ? [...dflt] : null;
  if (n.length === 1) return [n[0], n[0]];
  return [n[0], n[1]];
}

export function parseRangeDiv255(str: string | undefined, dflt: [number, number]): [number, number] {
  const range = parseRange(str, null);
  return range ? [range[0] / 255, range[1] / 255] : [...dflt];
}

export function parseInverseRange(str: string | undefined, dflt: [number, number]): [number, number] {
  const range = parseRange(str, null);
  if (!range) return [...dflt];
  const inverse = (value: number) => (value === 0 ? 0 : 1 / value);
  return [inverse(range[0]), inverse(range[1])];
}

/** A texture reference without its materials/ root or extension. */
export function referenceStem(reference: string): string {
  return reference.trim().replace(/\\/g, '/').replace(/^materials\//i, '').replace(/\.(vtf|tga|psd|png|webp)$/i, '');
}

/** The viewer's path for a texture reference, or null when it names none. Lowercased, as the extracted files are. */
export function texturePublicPath(ref: string | undefined | null): string | null {
  const stem = referenceStem(String(ref ?? ''));
  return stem ? `textures/${stem}.webp`.toLowerCase() : null;
}

/** A field's own value, whatever variable it names. */
export function literalFieldValue(field: VarFieldMsg | undefined): string | undefined {
  if (!field) return undefined;
  for (const key of ['string', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'] as const) {
    // Imported JSON can hold null, which means no value.
    if (field[key] != null) return String(field[key]);
  }
  return undefined;
}

export function varFieldValue(field: VarFieldMsg | undefined, dict: Map<string, VarEntry>): string | undefined {
  const entry = field?.variable ? dict.get(field.variable) : undefined;
  return entry ? entry.value : literalFieldValue(field);
}

/** A missing, blank, or non-numeric sticker weight counts as 1, matching the compositor. */
export function stickerWeightFromString(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 1;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 1;
}

export function buildVarDict(baseHeaderVars: Many<VarDefMsg>): Map<string, VarEntry> {
  const dict = new Map<string, VarEntry>();
  for (const variable of many(baseHeaderVars)) {
    dict.set(variable.name, { value: variable.value ?? '', canOverride: variable.inherit !== false });
  }
  return dict;
}

export function applyVarFieldOverrides(dict: Map<string, VarEntry>, fields: Many<VarFieldMsg>): void {
  for (const field of many(fields)) {
    const entry = field.variable == null ? undefined : dict.get(field.variable);
    if (!entry || !entry.canOverride) continue;
    const value = literalFieldValue(field);
    if (value !== undefined) entry.value = value;
  }
}

export function applyVarDefOverrides(dict: Map<string, VarEntry>, definitions: Many<VarDefMsg>): void {
  for (const definition of many(definitions)) {
    const entry = dict.get(definition.name);
    if (entry?.canOverride) entry.value = definition.value ?? '';
  }
}
