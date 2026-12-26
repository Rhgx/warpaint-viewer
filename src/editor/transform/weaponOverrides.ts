import type { ProtoDefKitMessages } from '../../protodefs/types';
import { many, type Many, type TextureStageMsg, type VarFieldMsg } from '../../protodefs/messages';
import { parseRange, varFieldValue } from '../../protodefs/values';
import type { TextureTransformRangeField, TextureTransformRangeValue } from './transformMutations';

function valueAtPath(root: unknown, path: readonly string[]): unknown {
  return path.reduce((value, key) => (
    value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
  ), root);
}

/** Each weapon's own override of one texture stage field, with the variable collection that holds it. */
export function authoredWeaponRanges(
  messages: ProtoDefKitMessages,
  stagePath: readonly string[],
  field: TextureTransformRangeField,
  overridePaths: readonly (readonly string[])[],
): { path: readonly string[]; value: TextureTransformRangeValue }[] {
  const stage = valueAtPath(messages, stagePath) as TextureStageMsg | undefined;
  const variable = stage?.[field]?.variable;
  if (!variable) return [];
  return overridePaths.flatMap((path) => {
    const overrides = many(valueAtPath(messages, path) as Many<VarFieldMsg>);
    const range = parseRange(varFieldValue(overrides.find((entry) => entry.variable === variable), new Map()), null);
    if (!range?.every(Number.isFinite)) return [];
    const [min, max] = range;
    return [{ path, value: { mode: min === max ? 'fixed' as const : 'varies' as const, min, max } }];
  });
}
