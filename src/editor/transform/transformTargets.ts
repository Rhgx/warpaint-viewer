import type { ProtoDefKitMessages, ProtoDefValueTrace } from '../../protodefs/types';
import {
  many,
  type Many,
  type OperationNodeMsg,
  type SelectStageMsg,
  type VarDefMsg,
  type VarFieldMsg,
} from '../../protodefs/messages';
import { manyEntryPath } from '../../protodefs/decoderShared';
import type {
  TextureTransformFieldFactMap,
  TextureTransformFieldFacts,
  TextureTransformFlipField,
  TextureTransformRangeField,
  TextureTransformTarget,
} from './transformMutations';
import { findWeaponOverride } from '../mutationCore';
import {
  collectVariables, headerInherits, singleVariableValue, textureLabel, walkStages, type PlacedNode,
} from '../layers/groupTargets';

/** Proto defaults for the four range fields, mirrored from the resolver for parsing. */
const RANGE_DEFAULTS: Record<TextureTransformRangeField, readonly [number, number]> = {
  rotation: [0, 0],
  scale_uv: [1, 1],
  translate_u: [0, 0],
  translate_v: [0, 0],
};

type TextureTransformFieldBlocker = 'unresolved-value' | 'invalid-value';

export interface TextureTransformRangeFieldState {
  readonly mode: 'fixed' | 'varies';
  readonly min: number;
  readonly max: number;
  /** The authored stage field names a variable rather than a literal. */
  readonly variable: boolean;
  /** The field's header variable is unique and does not opt out of inheritance. */
  readonly headerInherits: boolean;
  readonly blockers: readonly TextureTransformFieldBlocker[];
}

interface TextureTransformFlipFieldState
  extends Pick<TextureTransformRangeFieldState, 'variable' | 'headerInherits' | 'blockers'> {
  readonly allowed: boolean;
}

type TextureTransformTargetBlocker =
  | 'no-texture-lookup-stage'
  | 'ambiguous-source-stage'
  | TextureTransformFieldBlocker;

export interface TextureTransformTargetInfo {
  readonly target: TextureTransformTarget;
  readonly rotation: TextureTransformRangeFieldState;
  readonly scaleUv: TextureTransformRangeFieldState;
  readonly translateU: TextureTransformRangeFieldState;
  readonly translateV: TextureTransformRangeFieldState;
  readonly flipU: TextureTransformFlipFieldState;
  readonly flipV: TextureTransformFlipFieldState;
  /** Empty when every field on this layer is safely editable. */
  readonly blockers: readonly TextureTransformTargetBlocker[];
  /** Set when the layer masks a combine: the index of the combine child whose texture this edits. */
  readonly layerChildIndex?: number;
}

export interface TextureTransformDiscovery {
  /** Aligned by position with discoverGroupSelectTargets().targets (same traversal order). Never null in practice. */
  targets: (TextureTransformTargetInfo | null)[];
}

export interface BaseTextureTransformTarget {
  readonly label: string;
  readonly textureRef: string;
  readonly transform: TextureTransformTargetInfo;
  /** Weapon albedo is visible for assignment context but its placement is authored by the model. */
  readonly transformLocked: boolean;
}

function literalFieldValue(field: VarFieldMsg): string | undefined {
  for (const key of ['string', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'] as const) {
    if (field[key] !== undefined) return String(field[key]);
  }
  return undefined;
}

/**
 * Weapon-local variable collection where a new override can be written for the active weapon.
 * Every weapon-scoped trace shares one source root, so this is undefined when traces disagree.
 */
function findWeaponOverrideCollectionPath(
  provenance: readonly ProtoDefValueTrace[] | undefined,
): readonly string[] | undefined {
  if (!provenance) return undefined;
  const seen = new Set<string>();
  let candidate: readonly string[] | undefined;
  for (const entry of provenance) {
    if (entry.provenance.scope !== 'weapon') continue;
    const path = entry.provenance.editableSourcePath;
    if (!path || path[0] !== 'definition' || path[1] === 'header') continue;
    let collection: readonly string[] | undefined;
    if (path.at(-1) === 'variable') collection = path;
    else if (path.at(-2) === 'variable' && /^\d+$/.test(path.at(-1) ?? '')) collection = path.slice(0, -1);
    if (!collection) continue;
    const marker = collection.join('\0');
    if (!seen.has(marker)) {
      seen.add(marker);
      candidate = collection;
    }
  }
  return seen.size === 1 ? candidate : undefined;
}

function parseAuthoredRange(
  raw: string | undefined,
  fallback: readonly [number, number],
): { mode: 'fixed' | 'varies'; min: number; max: number } | null {
  if (raw === undefined) return { mode: 'fixed', min: fallback[0], max: fallback[1] };
  const numbers = raw.trim().split(/\s+/).filter(Boolean).map(Number);
  if (numbers.length === 0 || numbers.some((value) => !Number.isFinite(value))) return null;
  if (numbers.length === 1) return { mode: 'fixed', min: numbers[0], max: numbers[0] };
  return { mode: 'varies', min: numbers[0], max: numbers[1] };
}

function parseAuthoredBool(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  return value === '1' || value === 'true';
}

interface ResolvedFieldValue {
  value?: string;
  /** Exact weapon-local source, when this field's variable already has one. */
  sourcePath?: readonly string[];
}

function weaponOverrideValue(
  messages: ProtoDefKitMessages,
  collectionPath: readonly string[] | undefined,
  variableName: string | undefined,
): { value: string; sourcePath: readonly string[] } | null {
  const override = collectionPath && variableName ? findWeaponOverride(messages, collectionPath, variableName) : null;
  const value = override ? literalFieldValue(override.field) : undefined;
  return override && value !== undefined ? { value, sourcePath: override.path } : null;
}

/** Reads a field's effective value: the active weapon's traced value when available, else the shared header default. */
function resolveFieldValue(
  field: VarFieldMsg | undefined,
  fieldPath: readonly string[],
  variables: ReadonlyMap<string, VarDefMsg[]>,
  provenance: readonly ProtoDefValueTrace[] | undefined,
): ResolvedFieldValue {
  if (!field) return {};
  if (!field.variable) return { value: literalFieldValue(field) };

  const marker = fieldPath.join('\0');
  const trace = provenance?.find((entry) => entry.fieldPath.join('\0') === marker);
  if (trace) {
    const editable = trace.provenance.editableSourcePath;
    const sourcePath = editable && editable[0] === 'definition' && editable[1] !== 'header' ? editable : undefined;
    return { value: trace.provenance.effectiveValue, sourcePath };
  }
  return { value: singleVariableValue(field.variable, variables) };
}

function buildRangeField(
  messages: ProtoDefKitMessages,
  field: VarFieldMsg | undefined,
  stagePath: readonly string[],
  fieldName: TextureTransformRangeField,
  variables: ReadonlyMap<string, VarDefMsg[]>,
  provenance: readonly ProtoDefValueTrace[] | undefined,
  weaponOverridePath: readonly string[] | undefined,
): { state: TextureTransformRangeFieldState; sourcePath?: readonly string[] } {
  const fallback = RANGE_DEFAULTS[fieldName];
  const traced = resolveFieldValue(field, [...stagePath, fieldName], variables, provenance);
  const resolved = weaponOverrideValue(messages, weaponOverridePath, field?.variable) ?? traced;
  const parsed = parseAuthoredRange(resolved.value, fallback);
  const blockers: TextureTransformFieldBlocker[] = [];
  if (parsed === null) blockers.push('invalid-value');
  if (field?.variable !== undefined && resolved.value === undefined) blockers.push('unresolved-value');
  return {
    state: {
      mode: parsed?.mode ?? 'fixed',
      min: parsed?.min ?? fallback[0],
      max: parsed?.max ?? fallback[1],
      variable: Boolean(field?.variable),
      headerInherits: headerInherits(field, variables),
      blockers,
    },
    sourcePath: resolved.sourcePath,
  };
}

function buildFlipField(
  messages: ProtoDefKitMessages,
  field: VarFieldMsg | undefined,
  stagePath: readonly string[],
  fieldName: TextureTransformFlipField,
  variables: ReadonlyMap<string, VarDefMsg[]>,
  provenance: readonly ProtoDefValueTrace[] | undefined,
  weaponOverridePath: readonly string[] | undefined,
): { state: TextureTransformFlipFieldState; sourcePath?: readonly string[] } {
  const traced = resolveFieldValue(field, [...stagePath, fieldName], variables, provenance);
  const resolved = weaponOverrideValue(messages, weaponOverridePath, field?.variable) ?? traced;
  const blockers: TextureTransformFieldBlocker[] = [];
  if (field?.variable !== undefined && resolved.value === undefined) blockers.push('unresolved-value');
  return {
    state: {
      allowed: parseAuthoredBool(resolved.value),
      variable: Boolean(field?.variable),
      headerInherits: headerInherits(field, variables),
      blockers,
    },
    sourcePath: resolved.sourcePath,
  };
}

function textureFieldRef(field: VarFieldMsg, variables: ReadonlyMap<string, VarDefMsg[]>): string | undefined {
  if (!field.variable) return field.string;
  return variables.get(field.variable)?.length === 1 ? singleVariableValue(field.variable, variables) : field.string;
}

function blockedTarget(reason: TextureTransformTargetBlocker): TextureTransformTargetInfo {
  const emptyRange: TextureTransformRangeFieldState = {
    mode: 'fixed', min: 0, max: 0, variable: false, headerInherits: false, blockers: [],
  };
  const emptyFlip: TextureTransformFlipFieldState = { allowed: false, variable: false, headerInherits: false, blockers: [] };
  return {
    target: { stagePath: [] },
    rotation: emptyRange,
    scaleUv: { ...emptyRange, min: 1, max: 1 },
    translateU: emptyRange,
    translateV: emptyRange,
    flipU: emptyFlip,
    flipV: emptyFlip,
    blockers: [reason],
  };
}

function buildTarget(
  messages: ProtoDefKitMessages,
  source: PlacedNode | undefined,
  variables: ReadonlyMap<string, VarDefMsg[]>,
  provenance: readonly ProtoDefValueTrace[] | undefined,
  weaponOverridePath: readonly string[] | undefined,
): TextureTransformTargetInfo {
  if (!source) return blockedTarget('no-texture-lookup-stage');
  const transformStage = source.node.stage?.texture_lookup;
  if (!transformStage) return blockedTarget('ambiguous-source-stage');

  const stagePath = [...source.path, 'stage', 'texture_lookup'];
  const rotation = buildRangeField(messages, transformStage.rotation, stagePath, 'rotation', variables, provenance, weaponOverridePath);
  const scaleUv = buildRangeField(messages, transformStage.scale_uv, stagePath, 'scale_uv', variables, provenance, weaponOverridePath);
  const translateU = buildRangeField(messages, transformStage.translate_u, stagePath, 'translate_u', variables, provenance, weaponOverridePath);
  const translateV = buildRangeField(messages, transformStage.translate_v, stagePath, 'translate_v', variables, provenance, weaponOverridePath);
  const flipU = buildFlipField(messages, transformStage.flip_u, stagePath, 'flip_u', variables, provenance, weaponOverridePath);
  const flipV = buildFlipField(messages, transformStage.flip_v, stagePath, 'flip_v', variables, provenance, weaponOverridePath);

  const fieldSourcePaths: TextureTransformTarget['fieldSourcePaths'] = {};
  const fields: [TextureTransformRangeField | TextureTransformFlipField, { sourcePath?: readonly string[] }][] = [
    ['rotation', rotation], ['scale_uv', scaleUv], ['translate_u', translateU], ['translate_v', translateV],
    ['flip_u', flipU], ['flip_v', flipV],
  ];
  for (const [key, built] of fields) {
    if (built.sourcePath) fieldSourcePaths[key] = built.sourcePath;
  }

  const blockers = [...new Set([
    ...rotation.state.blockers, ...scaleUv.state.blockers, ...translateU.state.blockers, ...translateV.state.blockers,
    ...flipU.state.blockers, ...flipV.state.blockers,
  ])];

  return {
    target: {
      stagePath,
      ...(Object.keys(fieldSourcePaths).length > 0 ? { fieldSourcePaths } : {}),
      ...(weaponOverridePath ? { weaponOverridePath } : {}),
    },
    rotation: rotation.state,
    scaleUv: scaleUv.state,
    translateU: translateU.state,
    translateV: translateV.state,
    flipU: flipU.state,
    flipV: flipV.state,
    blockers,
  };
}

/**
 * TF2 ignores a combine's UV fields, so a multiply layer's transform lives on the child its
 * selector names (`texture_layer_4_select_1` names `texture_layer_4`). Null unless exactly one child matches.
 */
function combineLayerChild(
  combine: PlacedNode,
  select: SelectStageMsg,
): (PlacedNode & { index: number }) | null {
  const stage = combine.node.stage;
  const key = stage?.combine_multiply ? 'combine_multiply' : stage?.combine_add ? 'combine_add' : stage?.combine_lerp ? 'combine_lerp' : null;
  const stem = many(select.select).find((field) => field.variable)?.variable?.replace(/_select_\d+$/i, '');
  if (!stage || !key || !stem) return null;
  const children = stage[key]?.operation_node;
  const matches = many(children).flatMap((child, index) => {
    const lookup = child.stage?.texture_lookup;
    const names = [lookup?.texture, lookup?.texture_red, lookup?.texture_blue].map((field) => field?.variable);
    return names.some((name) => name === stem || name?.startsWith(`${stem}_`)) ? [{ child, index }] : [];
  });
  if (matches.length !== 1) return null;
  const { child, index } = matches[0];
  return { node: child, path: manyEntryPath([...combine.path, 'stage', key, 'operation_node'], children, index), index };
}

/** Discover the unmasked texture stage that forms the recipe's base coat. */
export function discoverBaseTextureTransformTarget(
  messages: ProtoDefKitMessages,
  provenance?: readonly ProtoDefValueTrace[],
): BaseTextureTransformTarget | null {
  const variables = collectVariables(messages);
  const weaponOverridePath = findWeaponOverrideCollectionPath(provenance);
  const layerOneMatches: BaseTextureTransformTarget[] = [];
  const fallbackMatches: BaseTextureTransformTarget[] = [];
  const operation = messages.operation as { operation_node?: Many<OperationNodeMsg> };
  walkStages(operation.operation_node, ['operation', 'operation_node'], ({ texture_lookup: textureLookup }, { node, path }) => {
    if (!textureLookup) return;
    const fields = [
      ['texture', textureLookup.texture],
      ['texture_red', textureLookup.texture_red],
      ['texture_blue', textureLookup.texture_blue],
    ] as const;
    const traced = fields.flatMap(([fieldName, field]) => {
      if (!field) return [];
      const fieldPath = [...path, 'stage', 'texture_lookup', fieldName];
      const trace = provenance?.find((entry) => entry.fieldPath.join('\0') === fieldPath.join('\0'));
      return [{ field, trace }];
    });
    const layerOne = traced.find(({ field, trace }) => (
      trace !== undefined && (field.variable === 'texture_layer_1' || field.variable === 'texture_layer_1_blue')
    )) ?? traced.find(({ field }) => field.variable === 'texture_layer_1')
      ?? traced.find(({ field }) => field.variable === 'texture_layer_1_blue');
    const fallback = traced.find(({ field, trace }) => (
      trace !== undefined && (field.variable === 'weapon_albedo' || field.variable === 'custom_painted')
    )) ?? traced.find(({ field }) => field.variable === 'custom_painted')
      ?? traced.find(({ field }) => field.variable === 'weapon_albedo');
    const candidate = layerOne ?? fallback;
    const effectiveRef = candidate?.trace?.provenance.effectiveValue
      ?? (candidate ? textureFieldRef(candidate.field, variables) : undefined);
    if (candidate && effectiveRef) (layerOne ? layerOneMatches : fallbackMatches).push({
      label: textureLabel(effectiveRef) ?? 'Base Texture',
      textureRef: effectiveRef,
      transform: buildTarget(messages, { node, path }, variables, provenance, weaponOverridePath),
      transformLocked: candidate.field.variable === 'weapon_albedo',
    });
  });
  const matches = layerOneMatches.length > 0 ? layerOneMatches : fallbackMatches;
  return matches.findLast((match) => match.transform.blockers.length === 0) ?? matches.at(-1) ?? null;
}

/** Per paint layer, the texture stage its selector masks: the preceding texture sibling, or the combine child the selector names. */
export function discoverTextureTransformTargets(
  messages: ProtoDefKitMessages,
  provenance?: readonly ProtoDefValueTrace[],
): TextureTransformDiscovery {
  const operation = messages.operation as { operation_node?: Many<OperationNodeMsg> };
  const variables = collectVariables(messages);
  const weaponOverridePath = findWeaponOverrideCollectionPath(provenance);
  const targets: (TextureTransformTargetInfo | null)[] = [];
  walkStages(operation.operation_node, ['operation', 'operation_node'], ({ select }, _current, preceding) => {
    if (!select) return;
    const child = preceding ? combineLayerChild(preceding, select) : null;
    targets.push(child
      ? { ...buildTarget(messages, child, variables, provenance, weaponOverridePath), layerChildIndex: child.index }
      : buildTarget(messages, preceding, variables, provenance, weaponOverridePath));
  });
  return { targets };
}

function fieldFacts(
  state: Pick<TextureTransformRangeFieldState, 'variable' | 'headerInherits' | 'blockers'>,
): TextureTransformFieldFacts {
  return {
    variable: state.variable,
    editable: state.blockers.length === 0,
    headerInherits: state.headerInherits,
  };
}

/** Per-field facts that decide whether a weapon-scoped edit is weapon-local and whether it is editable. */
export function transformFieldFacts(info: TextureTransformTargetInfo): TextureTransformFieldFactMap {
  return {
    rotation: fieldFacts(info.rotation),
    scale_uv: fieldFacts(info.scaleUv),
    translate_u: fieldFacts(info.translateU),
    translate_v: fieldFacts(info.translateV),
    flip_u: fieldFacts(info.flipU),
    flip_v: fieldFacts(info.flipV),
  };
}

/** Both discoveries for one definition, so callers memoize them together. */
export function discoverLayerTransforms(
  messages: ProtoDefKitMessages,
  provenance?: readonly ProtoDefValueTrace[],
) {
  return {
    layers: discoverTextureTransformTargets(messages, provenance),
    base: discoverBaseTextureTransformTarget(messages, provenance),
  };
}
