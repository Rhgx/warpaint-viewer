import type { ProtoDefKitMessages, ProtoDefValueTrace } from '../../protodefs/types';
import { many, type Many, type OperationNodeMsg, type OperationStageMsg, type VarDefMsg, type VarFieldMsg } from '../../protodefs/messages';
import { manyEntryPath } from '../../protodefs/decoderShared';
import type { GroupTextureTarget, SelectGroupTarget } from './groupMutations';
import { normalizeGroupTextureReference } from './groupNames';

/** A literal select stage tied to a decoded groups texture. Occurrences are counted per identical `groupsValue`. */
interface GroupSelectTargetInfo {
  target: SelectGroupTarget;
  /** The unmodified literal string from CMsgPaintKit_Operation_SelectStage.groups. */
  groupsRef: string;
  /** Distinct non-zero group ids, from literals and header variable values. */
  selectedGroupIds: number[];
  /** The authored texture reference this selector masks, when it is unambiguous. */
  textureRef?: string;
  /** Human-readable name of the texture this selector masks. */
  label: string;
  /** Same key means two graph nodes are driven by the same authored slots. */
  sourceKey: string;
  /** True while at least one selector slot can still be overridden by a weapon or wear definition. */
  hasInheritedVariableValues: boolean;
  /** False when a value does not resolve to a valid raw group id, or no inherited value can be written for this weapon. */
  canToggle: boolean;
}

export interface GroupSelectDiscovery {
  /** Select stages with a literal groups-texture reference. */
  targets: GroupSelectTargetInfo[];
}

/** Find the inherited groups variable and scope its write to the active weapon. */
export function discoverGroupTextureTarget(
  provenance: readonly ProtoDefValueTrace[] | undefined,
  groupsRef: string | undefined,
  weaponOverridePath: readonly string[] | undefined,
): GroupTextureTarget | null {
  if (!provenance || !groupsRef || !weaponOverridePath) return null;
  const variables = [...new Set(provenance.flatMap((trace) => (
    trace.fieldPath.at(-1) === 'groups'
      && trace.fieldPath.at(-2) === 'select'
      && typeof trace.provenance.effectiveValue === 'string'
      && normalizeGroupTextureReference(trace.provenance.effectiveValue) === normalizeGroupTextureReference(groupsRef)
      && trace.provenance.variableName
      && trace.provenance.canOverride
      && (trace.provenance.scope === 'global'
        || trace.provenance.editableSourcePath?.[0] === 'definition')
      ? [trace.provenance.variableName]
      : []
  )))];
  return variables.length === 1 ? { variableName: variables[0], overridePath: weaponOverridePath } : null;
}

/** Per-wear operations have no shared header variable, so their group map is the literal `groups` value. Per-wear sessions only. */
export function discoverLiteralGroupTextureTarget(
  groupsRef: string | undefined,
  perWear: boolean,
): GroupTextureTarget | null {
  return perWear && groupsRef ? { kind: 'literal', groupsValue: groupsRef } : null;
}

const LITERAL_KEYS = ['string', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'] as const;

function directLiteralValue(field: VarFieldMsg | undefined): string | undefined {
  if (!field || field.variable !== undefined) return undefined;
  const present = LITERAL_KEYS.filter((key) => field[key] !== undefined);
  if (present.length !== 1) return undefined;
  return String(field[present[0]]);
}

function directLiteralGroupRef(field: VarFieldMsg | undefined): string | undefined {
  // Group texture refs are strings; number or bool fields are unresolved, not filenames.
  if (!field || typeof field.string !== 'string') return undefined;
  const present = LITERAL_KEYS.filter((key) => field[key] !== undefined);
  return present.length === 1 ? field.string : undefined;
}

function literalGroupId(field: VarFieldMsg): number | undefined {
  const literal = directLiteralValue(field);
  if (literal === undefined) return undefined;
  // Stricter than the compositor's atoi path: only complete integer literals are targetable.
  if (!/^(?:0|[1-9]\d*)$/.test(literal)) return undefined;
  const value = Number(literal);
  return Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : undefined;
}

export function singleVariableValue(variableName: string, variables: ReadonlyMap<string, VarDefMsg[]>): string | undefined {
  const matches = variables.get(variableName);
  return matches?.length === 1 ? matches[0].value : undefined;
}

/** Whether the field's header variable is unique and inherits. Only then can a weapon override leave other weapons unchanged. */
export function headerInherits(field: VarFieldMsg | undefined, variables: ReadonlyMap<string, VarDefMsg[]>): boolean {
  if (!field?.variable) return false;
  const matches = variables.get(field.variable);
  return matches?.length === 1 && matches[0].inherit !== false;
}

/** Resolve a texture field only when its authored value has one clear source. */
function textureReference(
  field: VarFieldMsg | undefined,
  variables: ReadonlyMap<string, VarDefMsg[]>,
): string | undefined {
  const literal = directLiteralGroupRef(field);
  if (literal !== undefined) return literal;
  if (!field?.variable) return undefined;
  return singleVariableValue(field.variable, variables);
}

/** Readable name from a texture reference's basename. The folder is omitted from the compact UI. */
export function textureLabel(textureRef: string): string | undefined {
  const clean = textureRef.replace(/[?#].*$/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  const base = clean.split('/').pop()
    ?.replace(/\.(?:vtf|tga|png|webp)$/i, '')
    // The p_ filename prefix is technical, not part of the display name.
    .replace(/^p_/i, '');
  if (!base) return undefined;
  const words = base.split(/[_\-\s]+/).filter(Boolean);
  if (words.length === 0) return undefined;
  // A leading workshop id says nothing about the art.
  if (words.length > 1 && /^\d{6,}$/.test(words[0])) words.shift();
  return words.map((word) => {
    if (/^\d+$/.test(word) || /^[A-Z0-9]+$/.test(word)) return word;
    return word[0].toUpperCase() + word.slice(1);
  }).join(' ');
}

function textureReferencesInNode(
  node: OperationNodeMsg | undefined,
  variables: ReadonlyMap<string, VarDefMsg[]>,
): string[] {
  if (!node?.stage) return [];
  const stage = node.stage;
  if (stage.texture_lookup) {
    const ref = textureReference(stage.texture_lookup.texture, variables);
    return ref === undefined ? [] : [ref];
  }
  const nested = stage.combine_multiply ?? stage.combine_add ?? stage.combine_lerp;
  if (nested) return many(nested.operation_node).flatMap((child) => textureReferencesInNode(child, variables));
  if (stage.apply_sticker) return many(stage.apply_sticker.operation_node)
    .flatMap((child) => textureReferencesInNode(child, variables));
  return [];
}

export interface PlacedNode {
  readonly node: OperationNodeMsg;
  readonly path: readonly string[];
}

/** Visits every authored stage depth-first with its sibling just before it. Layer and transform discovery share it, so their targets line up. */
export function walkStages(
  nodes: Many<OperationNodeMsg>,
  path: readonly string[],
  visit: (stage: OperationStageMsg, current: PlacedNode, preceding: PlacedNode | undefined) => void,
): void {
  let preceding: PlacedNode | undefined;
  many(nodes).forEach((node, index) => {
    const current = { node, path: manyEntryPath(path, nodes, index) };
    const stage = node.stage;
    if (stage) {
      visit(stage, current, preceding);
      for (const key of ['combine_multiply', 'combine_add', 'combine_lerp', 'apply_sticker'] as const) {
        walkStages(stage[key]?.operation_node, [...current.path, 'stage', key, 'operation_node'], visit);
      }
    }
    preceding = current;
  });
}

/** Header variables by name, from the first header that declares each name. */
export function collectVariables(messages: ProtoDefKitMessages): Map<string, VarDefMsg[]> {
  const variables = new Map<string, VarDefMsg[]>();
  for (const message of [messages.definition, messages.operation]) {
    const header = message.header as { variables?: Many<VarDefMsg> } | undefined;
    for (const variable of many(header?.variables)) {
      if (variables.has(variable.name)) continue;
      const sameHeader = many(header?.variables).filter((entry) => entry.name === variable.name);
      variables.set(variable.name, sameHeader);
    }
  }
  return variables;
}

/** Find literal group-map select stages in the editable operation. */
export function discoverGroupSelectTargets(
  messages: ProtoDefKitMessages,
  provenance?: readonly ProtoDefValueTrace[],
): GroupSelectDiscovery {
  const targets: GroupSelectTargetInfo[] = [];
  const occurrences = new Map<string, number>();
  const operation = messages.operation as { operation_node?: Many<OperationNodeMsg> };
  const variables = collectVariables(messages);

  walkStages(operation.operation_node, ['operation', 'operation_node'], ({ select }, _current, preceding) => {
    const groupsRef = directLiteralGroupRef(select?.groups);
    if (!select || groupsRef === undefined) return;

    // A select stage masks the sibling just before it. A multi-texture sibling has no single
    // display name, so the label falls back to the selector variable name.
    const maskedRefs = new Set(textureReferencesInNode(preceding?.node, variables));
    const textureRef = maskedRefs.size === 1 ? [...maskedRefs][0] : undefined;
    const occurrence = occurrences.get(groupsRef) ?? 0;
    occurrences.set(groupsRef, occurrence + 1);
    const ids = new Set<number>();
    const selectFields = many(select.select);
    const headerInheritedSelectFields = selectFields.map((field) => headerInherits(field, variables));
    const variableNames = selectFields.map((field) => field.variable).filter((name): name is string => Boolean(name));
    const variableStem = selectFields.find((field) => field.variable)?.variable
      ?.replace(/_select_\d+$/i, '')
      .replace(/_/g, ' ');
    let canToggle = true;
    for (const field of selectFields) {
      const id = literalGroupId(field.variable === undefined
        ? field
        : { string: singleVariableValue(field.variable, variables) });
      if (id === undefined) canToggle = false;
      else if (id !== 0) ids.add(id);
    }
    const valueSourcePaths = selectFields.map((field) => {
      if (!field.variable) return undefined;
      const candidates = provenance?.filter((trace) => (
        trace.provenance.variableName === field.variable
        && trace.provenance.editableSourcePath?.[0] === 'definition'
        && trace.provenance.editableSourcePath?.[1] !== 'header'
      )).map((trace) => trace.provenance.editableSourcePath!);
      const unique = [...new Map(candidates?.map((path) => [path.join('\0'), path]) ?? []).values()];
      return unique.length === 1 ? unique[0] : undefined;
    });
    const overrideParents = [...new Map(valueSourcePaths.filter((path): path is string[] => Boolean(path)).map((path) => {
      const parent = path.at(-1) === 'variable' ? path : path.slice(0, -1);
      return [parent.join('\0'), parent];
    })).values()];
    const valueOverridePath = overrideParents.length === 1 ? overrideParents[0] : undefined;
    // Inherited slots resolve from a weapon override or the header default. Shared zero padding is not
    // layer capacity, so it must not make the layer read-only.
    const inheritedSelectFields = headerInheritedSelectFields.map((inherits, index) => (
      inherits && (provenance === undefined || valueSourcePaths[index] !== undefined)
    ));
    const hasInheritedVariableValues = inheritedSelectFields.some(Boolean);
    if (headerInheritedSelectFields.some(Boolean) && !hasInheritedVariableValues) canToggle = false;
    targets.push({
      target: {
        groupsValue: groupsRef,
        occurrence,
        ...(valueSourcePaths.some(Boolean) ? { valueSourcePaths } : {}),
        ...(hasInheritedVariableValues ? { inheritedSelectValues: inheritedSelectFields } : {}),
        ...(valueOverridePath ? { valueOverridePath } : {}),
      },
      groupsRef,
      selectedGroupIds: [...ids].sort((a, b) => a - b),
      textureRef,
      label: (textureRef && textureLabel(textureRef))
        || variableStem?.replace(/\b\w/g, (letter) => letter.toUpperCase())
        || `Paint Layer ${targets.length + 1}`,
      sourceKey: variableNames.length === selectFields.length
        ? `variables:${variableNames.join('|')}`
        : `literal:${groupsRef}:${occurrence}`,
      hasInheritedVariableValues,
      canToggle,
    });
  });

  return { targets };
}
