import type {
  ProtoDefKitMessages,
  ProtoDefRecipeWithProvenance,
  ProtoDefValueProvenance,
  ProtoDefValueTrace,
} from '../../protodefs/types';
import {
  many,
  type Many,
  type OperationNodeMsg,
  type OperationStageMsg,
  type VarFieldMsg,
} from '../../protodefs/messages';
import { manyEntryPath } from '../../protodefs/decoderShared';
import { sourceTextureIdentity } from '../../source/paths';
import type { StickerQuad, StickerTarget } from './stickerMutations';
import { editableHeaders } from '../mutationCore';
import { setStickerDestQuad } from './stickerMutations';

/** A field as authored in the operation, alongside the value the resolver uses. */
interface StickerResolvedField {
  readonly variableName?: string;
  /** The editable kit header's original variable value, or a literal value. */
  readonly authoredValue?: string;
  /** The value currently used for the selected weapon, team, and wear. */
  readonly resolvedValue?: string;
  readonly provenance?: ProtoDefValueProvenance;
}

interface StickerVariantInfo {
  readonly base: StickerResolvedField;
  readonly weight: StickerResolvedField;
  readonly spec: StickerResolvedField;
}

export interface StickerPlacementTarget {
  /** Stable within this operation snapshot, including nested stages. */
  readonly id: string;
  /** Target accepted by setStickerDestQuad(). */
  readonly target: StickerTarget;
  /** Every authored occurrence represented by this logical sticker. */
  readonly occurrences: readonly number[];
  readonly stagePaths: readonly (readonly string[])[];
  readonly canMoveEarlier: boolean;
  readonly canMoveLater: boolean;
  readonly stickers: readonly StickerVariantInfo[];
  readonly destTl: StickerResolvedField;
  readonly destTr: StickerResolvedField;
  readonly destBl: StickerResolvedField;
  /** Present only when the full affine quad can be changed safely. */
  readonly quad?: StickerQuad;
  readonly editable: boolean;
  /** Human-readable refusal reason when editable is false. */
  readonly reason?: string;
}

function logicalStickerKey(target: StickerPlacementTarget): string | null {
  const destinationVariables = [target.destTl, target.destTr, target.destBl].map((field) => field.variableName);
  if (destinationVariables.some((name) => !name)) return null;
  const fieldKey = (field: StickerResolvedField) => (
    field.variableName ? `variable:${field.variableName}` : `literal:${field.authoredValue ?? ''}`
  );
  return JSON.stringify({
    destinationVariables,
    stickers: target.stickers.map((sticker) => [
      fieldKey(sticker.base),
      fieldKey(sticker.weight),
      fieldKey(sticker.spec),
    ]),
  });
}

function coalesceLogicalStickerTargets(targets: readonly StickerPlacementTarget[]): StickerPlacementTarget[] {
  const output: StickerPlacementTarget[] = [];
  const indexes = new Map<string, number>();
  for (const target of targets) {
    const key = logicalStickerKey(target);
    const existingIndex = key === null ? undefined : indexes.get(key);
    if (existingIndex === undefined) {
      if (key !== null) indexes.set(key, output.length);
      output.push(target);
      continue;
    }
    const existing = output[existingIndex];
    const representative = existing.editable || !target.editable ? existing : target;
    output[existingIndex] = {
      ...representative,
      id: existing.id,
      occurrences: [...existing.occurrences, ...target.occurrences],
      stagePaths: [...existing.stagePaths, ...target.stagePaths],
      canMoveEarlier: existing.canMoveEarlier && target.canMoveEarlier,
      canMoveLater: existing.canMoveLater && target.canMoveLater,
    };
  }
  return output;
}

function literalFieldValue(field: VarFieldMsg | undefined): string | undefined {
  if (!field) return undefined;
  for (const key of ['string', 'float', 'double', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'] as const) {
    if (field[key] !== undefined) return String(field[key]);
  }
  return undefined;
}

function editableVariableValue(messages: ProtoDefKitMessages, name: string): string | undefined {
  const matches = editableHeaders(messages).flatMap((header) => many(header.variables)).filter((variable) => variable.name === name);
  return matches.length === 1 ? matches[0].value : undefined;
}

function provenanceFor(
  provenance: readonly ProtoDefValueTrace[] | undefined,
  fieldPath: readonly string[],
): ProtoDefValueProvenance | undefined {
  return provenance?.find((entry) => (
    entry.fieldPath.length === fieldPath.length
    && entry.fieldPath.every((part, index) => part === fieldPath[index])
  ))?.provenance;
}

function fieldInfo(
  messages: ProtoDefKitMessages,
  field: VarFieldMsg | undefined,
  fieldPath: readonly string[],
  provenance: readonly ProtoDefValueTrace[] | undefined,
): StickerResolvedField {
  const source = provenanceFor(provenance, fieldPath);
  const literal = literalFieldValue(field);
  return {
    ...(field?.variable === undefined ? {} : { variableName: field.variable }),
    authoredValue: field?.variable ? editableVariableValue(messages, field.variable) : literal,
    resolvedValue: source?.effectiveValue ?? literal,
    ...(source ? { provenance: source } : {}),
  };
}

function parseEditableVec2(field: StickerResolvedField): readonly [number, number] | undefined {
  if (field.resolvedValue === undefined) return undefined;
  const values = String(field.resolvedValue).trim().split(/\s+/).filter(Boolean).map(Number);
  if (values.length < 2 || !Number.isFinite(values[0]) || !Number.isFinite(values[1])) return undefined;
  return [values[0], values[1]];
}

function editableLocalSourcePath(field: StickerResolvedField): readonly string[] | undefined {
  const source = field.provenance;
  if (!field.variableName || source?.variableName !== field.variableName) return undefined;
  const path = source.editableSourcePath ?? source.sourcePath;
  const [root, second, third] = path;
  if (source.scope === 'weapon') {
    // Writing a named or repeated weapon slot keeps other weapons' authored placement untouched.
    return root === 'definition' && second !== 'header' ? path : undefined;
  }
  return (root === 'definition' || root === 'operation') && second === 'header' && third === 'variables'
    ? path : undefined;
}

function preflightEdit(
  messages: ProtoDefKitMessages,
  target: StickerTarget,
  quad: StickerQuad,
): string | undefined {
  try {
    // Clone-only dry run: proves the source scope before the UI offers a draggable target.
    setStickerDestQuad(messages, target, quad);
    return undefined;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

/**
 * Discover direct apply_sticker stages in the exported kit operation. Template-owned stages are excluded,
 * since changing one would affect unrelated kits. Read-only stages are still returned, with a reason.
 */
export function discoverStickerPlacementTargets(
  messages: ProtoDefKitMessages,
  resolved?: Pick<ProtoDefRecipeWithProvenance, 'provenance'> | null,
): StickerPlacementTarget[] {
  const output: StickerPlacementTarget[] = [];
  let occurrence = 0;
  const traces = resolved?.provenance;

  const visitNodes = (nodes: Many<OperationNodeMsg>, root: readonly string[], underSticker = false) => {
    many(nodes).forEach((node, index) => {
      if (node.stage) visitStage(node.stage, [...manyEntryPath(root, nodes, index), 'stage'], underSticker);
    });
  };

  const visitStage = (
    stage: OperationStageMsg,
    stagePath: readonly string[],
    underSticker: boolean,
  ) => {
    if (stage.apply_sticker) {
      const stickerStage = stage.apply_sticker;
      const currentOccurrence = occurrence++;
      const stickerPath = [...stagePath, 'apply_sticker'];
      const destTl = fieldInfo(messages, stickerStage.dest_tl, [...stickerPath, 'dest_tl'], traces);
      const destTr = fieldInfo(messages, stickerStage.dest_tr, [...stickerPath, 'dest_tr'], traces);
      const destBl = fieldInfo(messages, stickerStage.dest_bl, [...stickerPath, 'dest_bl'], traces);
      const destinationSourcePaths = {
        dest_tl: editableLocalSourcePath(destTl),
        dest_tr: editableLocalSourcePath(destTr),
        dest_bl: editableLocalSourcePath(destBl),
      };
      const target: StickerTarget = {
        occurrence: currentOccurrence,
        ...(Object.values(destinationSourcePaths).some(Boolean) ? { destinationSourcePaths } : {}),
      };
      const stickers = many(stickerStage.sticker).map((sticker, index): StickerVariantInfo => {
        const path = manyEntryPath([...stickerPath, 'sticker'], stickerStage.sticker, index);
        return {
          base: fieldInfo(messages, sticker.base, [...path, 'base'], traces),
          weight: fieldInfo(messages, sticker.weight, [...path, 'weight'], traces),
          spec: fieldInfo(messages, sticker.spec, [...path, 'spec'], traces),
        };
      });

      const tl = parseEditableVec2(destTl);
      const tr = parseEditableVec2(destTr);
      const bl = parseEditableVec2(destBl);
      let reason: string | undefined;
      let quad: StickerQuad | undefined;
      if (!stickerStage.dest_tl || !stickerStage.dest_tr || !stickerStage.dest_bl) {
        reason = 'This sticker is missing one or more corner positions, so it cannot be moved.';
      } else if (!tl || !tr || !bl) {
        reason = 'One or more sticker corner positions are missing or are not numbers.';
      } else {
        const names = [destTl, destTr, destBl].map((field) => field.variableName);
        const duplicate = names.find((name, index) => name && names.indexOf(name) !== index);
        if (duplicate) reason = `Two corners use the same setting, “${duplicate}”. Each corner needs its own setting before the sticker can be moved.`;
        else if ([destTl, destTr, destBl].some((field, index) => (
          field.variableName
          && field.provenance?.scope !== 'global'
          && ![destinationSourcePaths.dest_tl, destinationSourcePaths.dest_tr, destinationSourcePaths.dest_bl][index]
        ))) {
          reason = 'This sticker position is shared with other weapons. It cannot be changed for only this weapon.';
        } else {
          quad = { tl, tr, bl };
          reason = preflightEdit(messages, target, quad);
          if (reason) quad = undefined;
        }
      }
      const paint = many(stickerStage.operation_node);
      // The wrapped paint is drawn first, so its stickers are listed before this one.
      visitNodes(stickerStage.operation_node, [...stickerPath, 'operation_node'], paint.length === 1);
      output.push({
        id: `sticker:${currentOccurrence}:${stickerPath.join('/')}`,
        target,
        occurrences: [currentOccurrence],
        stagePaths: [stickerPath],
        canMoveEarlier: paint.length === 1 && Boolean(paint[0].stage?.apply_sticker),
        canMoveLater: underSticker,
        stickers,
        destTl,
        destTr,
        destBl,
        ...(quad ? { quad } : {}),
        editable: quad !== undefined,
        ...(reason ? { reason } : {}),
      });
      return;
    }
    for (const [name, combine] of [
      ['combine_multiply', stage.combine_multiply],
      ['combine_add', stage.combine_add],
      ['combine_lerp', stage.combine_lerp],
    ] as const) {
      if (combine) visitNodes(combine.operation_node, [...stagePath, name, 'operation_node']);
    }
  };

  visitNodes(
    (messages.operation as { operation_node?: Many<OperationNodeMsg> }).operation_node,
    ['operation', 'operation_node'],
  );
  return coalesceLogicalStickerTargets(output);
}

export function protoTextureReference(reference: string): string {
  // An unset texture has no identity; keep it distinct from every real one.
  if (!reference) return '';
  return sourceTextureIdentity(reference).replace(/^materials\//, '');
}

/** Source names are often misleading, so only descriptive ones become labels; the rest fall back to an ordinal. */
const UNINFORMATIVE_STICKER_TOKENS = new Set([
  'sticker', 'stickers', 'group', 'groupsticker', 'decal', 'display', 'displaynull',
  'texture', 'tex', 'img', 'image', 'square', 'squares', 'rect', 'box', 'blank',
  'null', 'none', 'empty', 'default', 'placeholder', 'black', 'white', 'grey', 'gray',
]);

const WORKSHOP_ID = /^\d{6,}$/;

export function stickerTargetLabel(baseRef: string | undefined, index: number): string {
  const ordinal = `Sticker ${index + 1}`;
  const source = baseRef?.split(/[\\/]/).pop()?.replace(/\.[a-z0-9]+$/i, '') ?? '';
  if (!source) return ordinal;
  const words: string[] = [];
  // `tf2logo` is one token but two words; keep the brand readable and intact.
  for (const raw of source.replace(/tf2/gi, ' TF2 ').split(/[_\-\s]+/)) {
    if (raw === 'TF2') {
      words.push('TF2');
      continue;
    }
    // Workshop ids say nothing about the art and would crowd out the name.
    if (WORKSHOP_ID.test(raw)) continue;
    // Trailing digits are a variant counter, not part of the name.
    const [, stem = '', digits = ''] = /^(.*?)(\d*)$/.exec(raw) ?? [];
    if (UNINFORMATIVE_STICKER_TOKENS.has(stem.toLowerCase())) continue;
    if (stem) words.push(stem[0].toUpperCase() + stem.slice(1).toLowerCase());
    if (digits) words.push(String(Number(digits)));
  }
  if (words.length === 0) return ordinal;
  const name = words.join(' ');
  return name.length > 24 ? `${name.slice(0, 23)}…` : name;
}

export function isStickerArtworkReference(reference: string): boolean {
  const lower = reference.toLowerCase();
  if (!lower.includes('sticker')) return false;
  const stem = lower.replace(/\.(?:webp|vtf|png|tga|jpg|jpeg)$/, '');
  return !stem.endsWith('_s') && !stem.endsWith('_n');
}

export function textureChoiceLabel(reference: string): string {
  const name = reference.split('/').at(-1) ?? reference;
  const words = name.replace(/\.[^.]+$/, '').split('_');
  const named = words.filter((word) => !WORKSHOP_ID.test(word));
  return (named.length > 0 ? named : words).join(' ');
}
