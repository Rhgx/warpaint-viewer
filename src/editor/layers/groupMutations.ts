import type { ProtoDefKitMessages } from '../../protodefs/types';
import { many, type Many, type OperationNodeMsg, type SelectStageMsg, type VarFieldMsg } from '../../protodefs/messages';
import {
  EditorMutationAmbiguityError, cloneMessages, collectStages, fieldWithLiteralLike, findEditableVariable, findWeaponOverride,
  literalFieldValue, replaceMany, selectFieldValue, setSelectFieldValue, upsertVariableFieldAtPath,
} from '../mutationCore';
import { groupByteToCompositorBucket } from './groupSampling';

export interface SelectGroupTarget {
  /** Exact raw groups field value (for example a groups texture path). */
  groupsValue: string;
  /** Zero-based position among the select stages that read this group map. */
  occurrence: number;
  /**
   * Effective selector values from the resolved weapon recipe. Paint-kit
   * operations often leave these inheritable, so supplying them lets the first
   * edit keep the visible baseline before it locks the selector.
   */
  effectiveSelectValues?: readonly number[];
  /** Exact per-slot write paths for the active weapon's selector values. */
  valueSourcePaths?: readonly (readonly string[] | undefined)[];
  /** Which authored selector slots inherit their effective per-weapon value. */
  inheritedSelectValues?: readonly boolean[];
  /** Weapon-local variable collection that can receive an unused shared slot. */
  valueOverridePath?: readonly string[];
}

/** Where a group-map reference is written: a shared header variable, or the literal `groups` value of per-wear select stages. */
export type GroupTextureTarget =
  | { readonly variableName: string; readonly overridePath: readonly string[] }
  | { readonly kind: 'literal'; readonly groupsValue: string };

/** One editable paint layer considered by an exclusive group assignment. */
export interface SelectGroupAssignmentTarget {
  readonly target: SelectGroupTarget;
  /** Human-readable only; returned to the UI when a part is moved. */
  readonly label?: string;
}

export interface SelectGroupAssignmentResult {
  readonly messages: ProtoDefKitMessages;
  readonly action: 'added' | 'moved' | 'removed';
  /** Paint layers that previously owned the part, in UI-ready form. */
  readonly displacedLabels: readonly string[];
}

function selectTarget(operation: Record<string, unknown>, target: SelectGroupTarget): SelectStageMsg {
  const matches: SelectStageMsg[] = [];
  collectStages((operation as { operation_node?: Many<OperationNodeMsg> }).operation_node, (stage) => {
    if (stage.select && literalFieldValue(stage.select.groups) === target.groupsValue) matches.push(stage.select);
  });
  const selected = matches[target.occurrence];
  if (!selected) throw new EditorMutationAmbiguityError(`Select occurrence ${target.occurrence} does not exist.`);
  return selected;
}

/** Writes one weapon's inherited group-map reference without changing the shared operation. */
export function setGroupTextureReference(
  messages: ProtoDefKitMessages,
  target: GroupTextureTarget,
  textureRef: string,
): ProtoDefKitMessages {
  const trimmed = textureRef.trim();
  if (!trimmed) throw new TypeError('A group texture reference is required.');
  const next = cloneMessages(messages);
  if ('kind' in target) {
    // Every select stage that reads this map is renamed, as one variable would rename all of them.
    let renamed = 0;
    collectStages((next.operation as { operation_node?: Many<OperationNodeMsg> }).operation_node, (stage) => {
      if (!stage.select || literalFieldValue(stage.select.groups) !== target.groupsValue) return;
      stage.select.groups = { string: trimmed };
      renamed += 1;
    });
    if (renamed === 0) throw new EditorMutationAmbiguityError('No select stage uses this group map.');
    return next;
  }
  upsertVariableFieldAtPath(next, target.variableName, target.overridePath, trimmed);
  return next;
}

/** Whether a weapon or wear scope may override the header variable a selector slot reads. */
function readsInheritableVariable(messages: ProtoDefKitMessages, field: VarFieldMsg): boolean {
  if (!field.variable) return false;
  return findEditableVariable(messages, field.variable).variable.inherit !== false;
}

interface SelectorSlots {
  readonly values: readonly VarFieldMsg[];
  readonly ids: readonly number[];
  /** The active weapon's own field for each slot, where the draft has one. */
  readonly overrides: readonly ReturnType<typeof findWeaponOverride>[];
  /** At least one slot reads an inheritable header variable. */
  readonly inherits: boolean;
}

/**
 * A slot's weapon override as the draft holds it now. Several edits can share one target, and
 * each can add an override, so the target's traced paths and values only describe the first.
 */
function draftOverride(messages: ProtoDefKitMessages, target: SelectGroupTarget, field: VarFieldMsg, index: number) {
  if (!field.variable || !target.valueOverridePath) return null;
  const override = findWeaponOverride(messages, target.valueOverridePath, field.variable);
  // An override without a value sets nothing, so the slot keeps its resolved one.
  if (!override || literalFieldValue(override.field) === undefined) return null;
  if (target.valueSourcePaths?.[index]) return override;
  // Edits add an override only to an inheriting slot that read zero; any other untraced override is outranked.
  return target.effectiveSelectValues?.[index] === 0 && readsInheritableVariable(messages, field) ? override : null;
}

function readSelectorSlots(messages: ProtoDefKitMessages, target: SelectGroupTarget, select: Many<VarFieldMsg>): SelectorSlots {
  const values = many(select);
  const inherits = values.some((field) => readsInheritableVariable(messages, field));
  const supplied = inherits ? target.effectiveSelectValues : undefined;
  if (supplied && supplied.length !== values.length) {
    throw new EditorMutationAmbiguityError('Resolved selector values do not match this editable selector.');
  }
  const overrides = values.map((field, index) => supplied ? draftOverride(messages, target, field, index) : null);
  const ids = values.map((field, index) => {
    if (!supplied || !field.variable) return Number(selectFieldValue(messages, field));
    const override = overrides[index];
    return override ? Number(literalFieldValue(override.field)) : supplied[index];
  });
  if (ids.some((id) => !Number.isInteger(id))) {
    throw new EditorMutationAmbiguityError('Select values contain a non-integer literal and cannot be safely edited.');
  }
  return { values, ids, overrides, inherits };
}

function selectorIds(messages: ProtoDefKitMessages, target: SelectGroupTarget): readonly number[] {
  const { ids, inherits } = readSelectorSlots(messages, target, selectTarget(messages.operation, target).select);
  if (inherits && target.effectiveSelectValues === undefined) {
    throw new EditorMutationAmbiguityError(
      'A paint layer inherits its selected parts, so it cannot be reassigned until its visible values are resolved.',
    );
  }
  return ids;
}

/**
 * Toggle one raw select-group id on a cloned operation. Inheriting selector
 * slots use the caller's resolved baseline, frozen into the draft on the first edit.
 */
export function toggleSelectGroupId(
  messages: ProtoDefKitMessages,
  target: SelectGroupTarget,
  groupId: number,
): ProtoDefKitMessages {
  if (!Number.isInteger(groupId) || groupId < 1 || groupId > 255) throw new RangeError('A selectable group ID must be an integer from 1 through 255.');
  const next = cloneMessages(messages);
  const stage = selectTarget(next.operation, target);
  const prior = stage.select;
  const { values, ids, overrides, inherits } = readSelectorSlots(next, target, prior);
  const useEffectiveBaseline = inherits && target.effectiveSelectValues !== undefined;
  const inheritedMask = target.inheritedSelectValues;
  const hasWeaponScopedSlots = inheritedMask?.some(Boolean) ?? false;
  // Zero slots past a weapon's override prefix can be activated for this weapon only, through its override path.
  const editableIndex = (index: number) => (
    !hasWeaponScopedSlots
    || values[index]?.variable === undefined
    || inheritedMask?.[index] === true
    || overrides[index] !== null
    || (ids[index] === 0 && target.valueOverridePath !== undefined)
  );
  const found = ids.some((id, index) => id === groupId && editableIndex(index));
  let nextIds: number[];
  if (found) {
    // Selectors are fixed-size and 0-padded; clear every duplicate so a second toggle is a deterministic add.
    nextIds = ids.map((id, index) => id === groupId && editableIndex(index) ? 0 : id);
  } else {
    const emptyIndex = ids.findIndex((id, index) => id === 0 && editableIndex(index));
    if (emptyIndex >= 0) {
      nextIds = ids.map((id, index) => index === emptyIndex ? groupId : id);
    } else {
      if (values.length >= 16) throw new RangeError('A select stage cannot contain more than 16 group IDs.');
      if (values.some((field) => field.variable !== undefined)) {
        throw new EditorMutationAmbiguityError('No unused selector variable slot remains for another group ID.');
      }
      nextIds = [...ids, groupId];
    }
  }
  const replacement = nextIds.map((id, index) => {
    const field = values[index];
    if (!field) return fieldWithLiteralLike(values[0], String(id));
    // Lock every slot to its visible baseline; locking only the changed one lets the weapon or wear definition overwrite the rest.
    const sourcePath = overrides[index]?.path ?? target.valueSourcePaths?.[index];
    const inherited = overrides[index] !== null
      || (inheritedMask?.[index] ?? (useEffectiveBaseline && Boolean(field.variable)));
    const shouldWrite = ids[index] !== id || (useEffectiveBaseline && inherited);
    if (useEffectiveBaseline && inherited && field.variable && !sourcePath) {
      throw new EditorMutationAmbiguityError(
        `Paint layer variable “${field.variable}” has no editable override for this weapon.`,
      );
    }
    return shouldWrite
      ? setSelectFieldValue(
        next,
        field,
        String(id),
        useEffectiveBaseline && inherited,
        sourcePath,
        !sourcePath && field.variable && ids[index] === 0 ? target.valueOverridePath : undefined,
      )
      : field;
  });
  replaceMany(stage as Record<string, unknown>, 'select', prior, replacement);
  return next;
}

/** Identifies the select stage a target names, so one stage is never counted as two displaced layers. */
function targetKey(target: SelectGroupTarget): string {
  return `${target.groupsValue}:${target.occurrence}`;
}

/**
 * Assign one raw group id to one paint layer by clearing its part from every other
 * layer that uses the same group texture. Removing a part stays a plain toggle.
 */
export function assignSelectGroupExclusively(
  messages: ProtoDefKitMessages,
  active: SelectGroupAssignmentTarget,
  candidates: readonly SelectGroupAssignmentTarget[],
  groupId: number,
): SelectGroupAssignmentResult {
  if (selectorIds(messages, active.target).includes(groupId)) {
    return {
      messages: toggleSelectGroupId(messages, active.target, groupId),
      action: 'removed',
      displacedLabels: [],
    };
  }

  const activeKey = targetKey(active.target);
  const seen = new Set<string>([activeKey]);
  // The compositor compares buckets, so another layer can hold this part under a different raw id.
  const bucket = groupByteToCompositorBucket(groupId);
  const displaced = candidates.flatMap((candidate) => {
    if (candidate.target.groupsValue !== active.target.groupsValue) return [];
    const key = targetKey(candidate.target);
    if (seen.has(key)) return [];
    seen.add(key);
    const ids = selectorIds(messages, candidate.target).filter((id) => groupByteToCompositorBucket(id) === bucket);
    return ids.length > 0 ? [{ ...candidate, ids }] : [];
  });

  let next = messages;
  for (const { target, ids } of displaced) next = clearSelectGroupIds(next, target, ids);
  next = toggleSelectGroupId(next, active.target, groupId);
  return {
    messages: next,
    action: displaced.length > 0 ? 'moved' : 'added',
    displacedLabels: displaced.map((candidate) => candidate.label).filter((label): label is string => Boolean(label)),
  };
}

/** Clears several ids from one paint layer in one mutation, so Clear is a single undoable action. */
export function clearSelectGroupIds(
  messages: ProtoDefKitMessages,
  target: SelectGroupTarget,
  groupIds: readonly number[],
): ProtoDefKitMessages {
  let next = messages;
  const seen = new Set<number>();
  for (const groupId of groupIds) {
    if (seen.has(groupId)) continue;
    seen.add(groupId);
    if (selectorIds(next, target).includes(groupId)) {
      next = toggleSelectGroupId(next, target, groupId);
    }
  }
  return next;
}
