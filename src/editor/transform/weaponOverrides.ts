import type { ProtoDefKitMessages } from '../../protodefs/types';
import { many, type Many, type TextureStageMsg, type VarFieldMsg } from '../../protodefs/messages';
import { literalFieldValue, parseRange } from '../../protodefs/values';
import {
  pushTextureTransformRangeToAllWeapons, setTextureTransformRange,
  type TextureTransformField, type TextureTransformRangeValue, type TextureTransformTarget,
} from './transformMutations';

function valueAtPath(root: unknown, path: readonly string[]): unknown {
  return path.reduce((value, key) => (
    value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
  ), root);
}

/** Each weapon's own override of one texture stage field, with the variable collection that holds it. */
export function authoredWeaponRanges(
  messages: ProtoDefKitMessages,
  stagePath: readonly string[],
  field: TextureTransformField,
  overridePaths: readonly (readonly string[])[],
): { path: readonly string[]; value: TextureTransformRangeValue }[] {
  const stage = valueAtPath(messages, stagePath) as TextureStageMsg | undefined;
  const variable = stage?.[field]?.variable;
  if (!variable) return [];
  return overridePaths.flatMap((path) => {
    const overrides = many(valueAtPath(messages, path) as Many<VarFieldMsg>);
    const range = parseRange(literalFieldValue(overrides.find((entry) => entry.variable === variable)), null);
    if (!range?.every(Number.isFinite)) return [];
    const [min, max] = range;
    return [{ path, value: { mode: min === max ? 'fixed' as const : 'varies' as const, min, max } }];
  });
}

export interface TextureTransformReset {
  readonly field: TextureTransformField;
  readonly value: TextureTransformRangeValue;
  /** The shown value differs from `value`. */
  readonly edited: boolean;
  /** Every weapon's own override in the loaded paint, for a reset that covers all weapons. */
  readonly weaponRanges?: ReturnType<typeof authoredWeaponRanges>;
}

/** Puts fields back to their loaded values. An All Weapons edit deletes each weapon's own override, so those come back too. */
export function resetTextureTransform(
  messages: ProtoDefKitMessages,
  target: TextureTransformTarget,
  resets: readonly TextureTransformReset[],
  overridePaths: readonly (readonly string[])[],
): ProtoDefKitMessages {
  const { stagePath } = target;
  return resets.reduce((current, { field, value, edited, weaponRanges }) => {
    if (weaponRanges && JSON.stringify(weaponRanges) !== JSON.stringify(authoredWeaponRanges(current, stagePath, field, overridePaths))) {
      return weaponRanges.reduce(
        (next, weapon) => setTextureTransformRange(next, { stagePath, weaponOverridePath: weapon.path }, field, weapon.value),
        pushTextureTransformRangeToAllWeapons(current, target, field, value, overridePaths),
      );
    }
    return edited ? setTextureTransformRange(current, target, field, value) : current;
  }, messages);
}
