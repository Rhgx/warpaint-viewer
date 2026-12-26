// Recipe resolution: turns decoded stage messages into RecipeNode trees.
import type { RecipeNode } from '../compositor/types';
import { selectHasActiveGroup } from '../compositor/resolve';
import {
  applyVarDefOverrides, applyVarFieldOverrides, buildVarDict,
  parseInverseRange, parseRange, parseRangeDiv255, texturePublicPath,
  stickerWeightFromString, varFieldValue, type VarEntry,
} from './values';
import {
  many, type CombineStageMsg, type ItemDefinitionMsg, type ItemMsg, type Many,
  type OperationNodeMsg, type OperationStageMsg, type PaintkitDefinitionMsg, type TransformFieldsMsg, type VarFieldMsg,
} from './messages';
import type { ResolveCtx } from './resolve';

const DEFAULTS = {
  adjustBlack: [0, 0] as [number, number],
  adjustOffset: [1, 1] as [number, number],
  adjustGamma: [1, 1] as [number, number],
  rotation: [0, 0] as [number, number],
  translateU: [0, 0] as [number, number],
  translateV: [0, 0] as [number, number],
  scaleUV: [1, 1] as [number, number],
};

function resolveTextureRef(
  stage: { texture?: VarFieldMsg; texture_red?: VarFieldMsg; texture_blue?: VarFieldMsg },
  dict: Map<string, VarEntry>,
  team: 'red' | 'blu',
): string | null {
  const chosen = team === 'blu' ? (stage.texture_blue ?? stage.texture) : (stage.texture_red ?? stage.texture);
  return texturePublicPath(varFieldValue(chosen, dict));
}

function commonTransforms(stage: TransformFieldsMsg, dict: Map<string, VarEntry>) {
  const flipRange = (field: VarFieldMsg | undefined): [number, number] => {
    const range = parseRange(varFieldValue(field, dict), [0, 0]);
    return range.every(Number.isFinite) ? range : [0, 0];
  };
  return {
    adjustBlack: parseRangeDiv255(varFieldValue(stage.adjust_black, dict), DEFAULTS.adjustBlack),
    adjustOffset: parseRangeDiv255(varFieldValue(stage.adjust_offset, dict), DEFAULTS.adjustOffset),
    adjustGamma: parseInverseRange(varFieldValue(stage.adjust_gamma, dict), DEFAULTS.adjustGamma),
    rotation: parseRange(varFieldValue(stage.rotation, dict), DEFAULTS.rotation),
    translateU: parseRange(varFieldValue(stage.translate_u, dict), DEFAULTS.translateU),
    translateV: parseRange(varFieldValue(stage.translate_v, dict), DEFAULTS.translateV),
    scaleUV: parseRange(varFieldValue(stage.scale_uv, dict), DEFAULTS.scaleUV),
    flipU: flipRange(stage.flip_u),
    flipV: flipRange(stage.flip_v),
  };
}

function resolveNodes(
  nodeList: Many<OperationNodeMsg>,
  ctx: ResolveCtx,
  dict: Map<string, VarEntry>,
  team: 'red' | 'blu',
  textureRefs: Set<string>,
): RecipeNode[] {
  const out: RecipeNode[] = [];
  for (const node of many(nodeList)) {
    if (node.operation_template) {
      const ref = ctx.opByIdx.get(node.operation_template.defindex);
      if (ref) {
        const inlined = resolveNodes(ref.operation_node, ctx, dict, team, textureRefs);
        if (inlined.length === 1) out.push(inlined[0]);
        else out.push({ type: 'combine_multiply', rootCopy: true, nodes: inlined });
      }
      continue;
    }
    if (node.stage) {
      const resolved = resolveStage(node.stage, ctx, dict, team, textureRefs);
      if (resolved) out.push(resolved);
    }
  }
  return out;
}

function resolveStage(
  stage: OperationStageMsg,
  ctx: ResolveCtx,
  dict: Map<string, VarEntry>,
  team: 'red' | 'blu',
  textureRefs: Set<string>,
): RecipeNode | null {
  if (stage.texture_lookup) {
    const s = stage.texture_lookup;
    const tex = resolveTextureRef(s, dict, team);
    if (tex) textureRefs.add(tex);
    return { type: 'texture_lookup', texture: tex ?? '', ...commonTransforms(s, dict) };
  }

  if (stage.combine_multiply || stage.combine_add || stage.combine_lerp) {
    const key = stage.combine_multiply ? 'combine_multiply' : stage.combine_add ? 'combine_add' : 'combine_lerp';
    const s = (stage.combine_multiply ?? stage.combine_add ?? stage.combine_lerp) as CombineStageMsg;
    return {
      type: key,
      ...commonTransforms(s, dict),
      nodes: resolveNodes(s.operation_node, ctx, dict, team, textureRefs),
    };
  }

  if (stage.select) {
    const s = stage.select;
    const groups = texturePublicPath(varFieldValue(s.groups, dict));
    const select: Array<number | string> = [];
    for (const sel of many(s.select)) {
      const v = varFieldValue(sel, dict);
      const num = Number(v);
      select.push(Number.isFinite(num) ? num : (v as string));
    }
    // Zero is padding, not a group: an all-zero selector is a constant black mask and never
    // samples its groups texture. Loading a template path it does not use would fail the recipe.
    if (groups && selectHasActiveGroup(select)) textureRefs.add(groups);
    return { type: 'select', groups: groups ?? '', select };
  }

  if (stage.apply_sticker) {
    const s = stage.apply_sticker;
    const stickers = [];
    for (const st of many(s.sticker)) {
      const base = texturePublicPath(varFieldValue(st.base, dict));
      if (base) textureRefs.add(base);
      const entry: { base: string; weight: number; spec?: string } = {
        base: base ?? '',
        weight: stickerWeightFromString(varFieldValue(st.weight, dict)),
      };
      const spec = texturePublicPath(varFieldValue(st.spec, dict));
      if (spec) { entry.spec = spec; textureRefs.add(spec); }
      stickers.push(entry);
    }
    return {
      type: 'apply_sticker',
      stickers,
      destTl: parseRange(varFieldValue(s.dest_tl, dict), [0, 0]),
      destTr: parseRange(varFieldValue(s.dest_tr, dict), [0, 0]),
      destBl: parseRange(varFieldValue(s.dest_bl, dict), [0, 0]),
      adjustBlack: parseRangeDiv255(varFieldValue(s.adjust_black, dict), DEFAULTS.adjustBlack),
      adjustOffset: parseRangeDiv255(varFieldValue(s.adjust_offset, dict), DEFAULTS.adjustOffset),
      adjustGamma: parseInverseRange(varFieldValue(s.adjust_gamma, dict), DEFAULTS.adjustGamma),
      nodes: resolveNodes(s.operation_node, ctx, dict, team, textureRefs),
    };
  }

  return null;
}

/** Whether expanding these nodes would reach an operation template that is already being expanded. */
function hasTemplateCycle(nodes: Many<OperationNodeMsg>, ctx: ResolveCtx, open: readonly number[]): boolean {
  return many(nodes).some((node) => {
    const template = node.operation_template?.defindex;
    if (template !== undefined) {
      return open.includes(template) || hasTemplateCycle(ctx.opByIdx.get(template)?.operation_node, ctx, [...open, template]);
    }
    const stage = node.stage;
    // resolveStage reads one kind per stage, in this order, so nodes under the others are never expanded.
    if (!stage || stage.texture_lookup) return false;
    const parent = stage.combine_multiply ?? stage.combine_add ?? stage.combine_lerp ?? (stage.select ? undefined : stage.apply_sticker);
    return hasTemplateCycle(parent?.operation_node, ctx, open);
  });
}

/** The operation one wear reads: its own override when it names one, else the paint's. Null when neither resolves. */
export function selectOperation(paintkitDef: PaintkitDefinitionMsg, itemDef: ItemDefinitionMsg, wearIdx: number, ctx: ResolveCtx) {
  const wears = many(itemDef.definition);
  const wearIndex = Math.max(0, Math.min(wearIdx, wears.length - 1));
  const perWearDef = wears.at(wearIndex);
  const override = perWearDef?.operation_template && ctx.opByIdx.get(perWearDef.operation_template.defindex);
  const operation = override ?? (paintkitDef.operation_template && ctx.opByIdx.get(paintkitDef.operation_template.defindex));
  if (!operation) return null;
  return {
    operation,
    perWearDef,
    wearIndex,
    overridden: Boolean(override),
    headerVariables: (override ?? paintkitDef).header.variables,
  };
}

// Mirrors tools/lib/resolve.mjs resolveRecipe, including its override order.
export function resolveOne(
  paintkitDef: PaintkitDefinitionMsg,
  slotItem: ItemMsg,
  itemDef: ItemDefinitionMsg,
  wearIdx: number,
  team: 'red' | 'blu',
  ctx: ResolveCtx,
): { tree: RecipeNode; textureRefs: Set<string> } | null {
  const selected = selectOperation(paintkitDef, itemDef, wearIdx, ctx);
  if (!selected) return null;
  const { operation, perWearDef } = selected;
  // No recipe, so an import sets this paint aside and still loads the others.
  if (hasTemplateCycle(operation.operation_node, ctx, [operation.header.defindex])) return null;

  const dict = buildVarDict(selected.headerVariables);
  // Override order matches the SDK: item slot data vars, then item def header vars, then per-wear def vars.
  applyVarFieldOverrides(dict, slotItem.data?.variable);
  applyVarDefOverrides(dict, itemDef.header?.variables);
  if (perWearDef) applyVarFieldOverrides(dict, perWearDef.variable);

  const textureRefs = new Set<string>();
  const nodes = resolveNodes(operation.operation_node, ctx, dict, team, textureRefs);
  // A single root node is the tree; several are wrapped in a passthrough combine.
  let tree: RecipeNode;
  if (nodes.length === 1) tree = nodes[0];
  else tree = { type: 'combine_multiply', rootCopy: true, nodes };
  return { tree, textureRefs };
}
