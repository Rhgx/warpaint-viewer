import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ComposeResult, Compositor } from '../../compositor/compositor';
import { resolveRecipe as resolveSeededRecipe, type ResolvedNode, type ResolvedTexture } from '../../compositor/resolve';
import type { DataSource } from '../../data/loader';
import type { useCustomDefinitions } from '../../hooks/useCustomDefinitions';
import type { useStockDefinitions } from '../../hooks/useStockDefinitions';
import { isCustomKitId } from '../../protodefs/types';
import type { SeedRangeDivergence, SeedRangeValue } from '../../ui/editor/SeedRangeField';
import type { TextureTransformFields, TextureTransformPanelProps } from '../../ui/editor/TextureTransformPanel';
import type { ControlsState } from '../../viewer/controls';
import type { Viewer } from '../../viewer/Viewer';
import { groupByteToCompositorBucket } from '../layers/groupSampling';
import {
  defaultTransformScope,
  readTextureLayerTeamColors,
  weaponWritableTransformFields,
  type TextureTransformField,
} from './transformMutations';
import { collectResolvedLayerTextureNodes } from '../layers/recipeLayers';
import { mapResolvedTextureReferences } from '../sticker/stickerSurface';
import { protoTextureReference } from '../sticker/stickerTargets';
import { collectResolvedLayerIsolationNodes, preferredLayerOccurrenceIndex } from './transformIsolation';
import {
  TRANSFORM_FIELD_TO_PROTO,
  TRANSFORM_LIVE_PREVIEW_MAX_SIZE,
  previewTextureTransformRange,
  sharedTransformPanelFields,
  transformFieldsFromInfo,
  transformInfoHasEdits,
  transformRangeStatesEqual,
  transformTargetForScope,
} from './transformFields';
import {
  discoverBaseTextureTransformTarget,
  discoverLayerTransforms,
  discoverTextureTransformTargets,
  transformFieldFacts,
  type BaseTextureTransformTarget,
  type TextureTransformDiscovery,
} from './transformTargets';
import { authoredWeaponRanges } from './weaponOverrides';
import type { EditorCore } from '../useEditorCore';
import type { EditorLayers } from '../layers/useEditorLayers';
import type { PartsEditor } from '../layers/usePartsEditor';

/** The last lookup of a texture, which the finished paint shows. Same choice as findRecipeTextureNode(). */
function findResolvedTextureNode(node: ResolvedNode, textureRef: string): ResolvedTexture | null {
  if (node.type === 'texture_lookup') {
    return protoTextureReference(node.texture) === protoTextureReference(textureRef) ? node : null;
  }
  if (!('nodes' in node)) return null;
  return node.nodes.reduce<ResolvedTexture | null>(
    (found, child) => findResolvedTextureNode(child, textureRef) ?? found,
    null,
  );
}

const NO_TRANSFORM_DIVERGENCE: Partial<Record<keyof TextureTransformFields, SeedRangeDivergence>> = {};

interface UseTransformEditorOptions extends
  Pick<EditorCore,
    | 'editableKitId'
    | 'editorStatus'
    | 'editorCurrent'
    | 'editorOriginal'
    | 'editorDefinitionGeneration'
    | 'provenanceRecipe'
    | 'provenanceStatus'
    | 'weaponSlots'
    | 'paintSubView'
    | 'beginSessionTransformGesture'
    | 'endSessionTransformGesture'
    | 'setSessionTransformRange'
    | 'pushSessionTransformRangeToAll'
    | 'setSessionTransformFlip'
    | 'setSessionLayerTeamColors'
    | 'setSessionLayerTeamTexture'
  >,
  Pick<EditorLayers,
    | 'activeEditorLayerIndex'
    | 'activeGroupVisualIndex'
    | 'activeGroupTarget'
    | 'weaponBaseLayerActive'
    | 'baseTextureTransform'
    | 'transformDiscovery'
    | 'editableGroupTargets'
    | 'groupDiscovery'
    | 'recipeLayerNodes'
    | 'baseRecipeLayerNode'
    | 'editorSelectors'
  >,
  Pick<PartsEditor, 'groupImage' | 'activeSelectedGroupBuckets'> {
  state: ControlsState;
  weaponName: string;
  data: DataSource | null;
  engineReady: boolean;
  /** Bumped after a WebGL context restore, which leaves the isolation preview blank. */
  contextRestores: number;
  editorTabActive: boolean;
  viewerRef: React.RefObject<Viewer | null>;
  compositorRef: React.RefObject<Compositor | null>;
  activeTextureOverrides: Record<string, string>;
  definitions: ReturnType<typeof useCustomDefinitions>;
  stockEditGeneration: ReturnType<typeof useStockDefinitions>['editGeneration'];
  getStockRecipeWithProvenance: ReturnType<typeof useStockDefinitions>['getRecipeWithProvenance'];
  resetComposeKey: () => void;
}

/** Per-layer texture transforms: discovery, the live slider draft, UV and on-model isolation previews, and panel props. */
export function useTransformEditor({
  editableKitId,
  editorStatus,
  editorCurrent,
  editorOriginal,
  editorDefinitionGeneration,
  provenanceRecipe,
  provenanceStatus,
  weaponSlots,
  paintSubView,
  beginSessionTransformGesture,
  endSessionTransformGesture,
  setSessionTransformRange,
  pushSessionTransformRangeToAll,
  setSessionTransformFlip,
  setSessionLayerTeamColors,
  setSessionLayerTeamTexture,
  activeEditorLayerIndex,
  activeGroupVisualIndex,
  activeGroupTarget,
  weaponBaseLayerActive,
  baseTextureTransform,
  transformDiscovery,
  editableGroupTargets,
  groupDiscovery,
  recipeLayerNodes,
  baseRecipeLayerNode,
  editorSelectors,
  groupImage,
  activeSelectedGroupBuckets,
  state,
  weaponName,
  data,
  engineReady,
  contextRestores,
  editorTabActive,
  viewerRef,
  compositorRef,
  activeTextureOverrides,
  definitions,
  stockEditGeneration,
  getStockRecipeWithProvenance,
  resetComposeKey,
}: UseTransformEditorOptions) {
  const [transformScope, setTransformScope] = useState<'all' | 'weapon'>('all');
  const [transformIsolateLayer, setTransformIsolateLayer] = useState(false);
  const [transformUvSurfaceUrl, setTransformUvSurfaceUrl] = useState<string | null>(null);
  const [transformUvSurfaceLoading, setTransformUvSurfaceLoading] = useState(false);
  const transformUvSurfaceUrlRef = useRef<string | null>(null);
  const transformUvSurfaceGenerationRef = useRef(0);
  const [transformUvIsolationOverlayUrl, setTransformUvIsolationOverlayUrl] = useState<string | null>(null);
  const transformUvIsolationOverlayUrlRef = useRef<string | null>(null);
  const transformUvIsolationOverlayGenerationRef = useRef(0);
  const transformGestureActiveRef = useRef(false);
  const transformDraftRef = useRef<{ key: keyof TextureTransformFields; value: SeedRangeValue } | null>(null);
  const transformDraftCommitGenerationRef = useRef<number | null>(null);
  const [transformDraft, setTransformDraft] = useState<{ key: keyof TextureTransformFields; value: SeedRangeValue } | null>(null);
  const [transformDivergence, setTransformDivergence] = useState(NO_TRANSFORM_DIVERGENCE);

  const sharedLayerTransforms = useMemo(
    () => editorCurrent ? discoverLayerTransforms(editorCurrent) : null,
    [editorCurrent],
  );
  const originalLayerTransforms = useMemo(
    () => editorOriginal ? discoverLayerTransforms(editorOriginal, provenanceRecipe?.provenance) : null,
    [editorOriginal, provenanceRecipe],
  );
  const originalSharedLayerTransforms = useMemo(
    () => editorOriginal ? discoverLayerTransforms(editorOriginal) : null,
    [editorOriginal],
  );
  const infoFor = (layers?: TextureTransformDiscovery | null, base?: BaseTextureTransformTarget | null) => (
    weaponBaseLayerActive ? base?.transform : layers?.targets[activeGroupVisualIndex]
  ) ?? null;
  const originalTransforms = transformScope === 'all' ? originalSharedLayerTransforms : originalLayerTransforms;
  const activeTransformTargetInfo = transformScope === 'all'
    ? infoFor(sharedLayerTransforms?.layers, sharedLayerTransforms?.base)
    : infoFor(transformDiscovery, baseTextureTransform);
  const originalTransformTargetInfo = infoFor(originalTransforms?.layers, originalTransforms?.base);
  // A multiply layer's transform edits one child of the combine it masks.
  const layerChildIndex = activeTransformTargetInfo?.layerChildIndex;
  const activeRecipeLayerNode = activeGroupVisualIndex >= 0 ? recipeLayerNodes[activeGroupVisualIndex] : undefined;
  const activeTransformLayerNode = weaponBaseLayerActive
    ? baseRecipeLayerNode
    : layerChildIndex === undefined
      ? activeRecipeLayerNode ?? null
      : activeRecipeLayerNode && 'nodes' in activeRecipeLayerNode
        ? activeRecipeLayerNode.nodes[layerChildIndex] ?? null
        : null;
  const transformPreviewRecipe = useMemo(() => {
    if (!provenanceRecipe || !transformDraft
      || (!activeTransformLayerNode && !(weaponBaseLayerActive && baseTextureTransform))) {
      return provenanceRecipe?.tree ?? null;
    }
    return previewTextureTransformRange(
      provenanceRecipe.tree,
      activeTransformLayerNode,
      weaponBaseLayerActive ? baseTextureTransform?.textureRef ?? null : null,
      transformDraft.key,
      transformDraft.value,
    );
  }, [activeTransformLayerNode, baseTextureTransform, provenanceRecipe, transformDraft, weaponBaseLayerActive]);
  useEffect(() => {
    const generation = ++transformUvIsolationOverlayGenerationRef.current;
    const clearOverlay = () => {
      const priorUrl = transformUvIsolationOverlayUrlRef.current;
      transformUvIsolationOverlayUrlRef.current = null;
      setTransformUvIsolationOverlayUrl(null);
      if (priorUrl) URL.revokeObjectURL(priorUrl);
    };
    if (!transformIsolateLayer || paintSubView !== 'transform' || !groupImage
      || activeSelectedGroupBuckets.length === 0) {
      clearOverlay();
      return;
    }

    // 512px keeps group edges crisp at the 460px UV pane without a 1024px intermediate's cost.
    const maxDimension = 512;
    const scale = Math.min(1, maxDimension / Math.max(groupImage.width, groupImage.height));
    const width = Math.max(1, Math.round(groupImage.width * scale));
    const height = Math.max(1, Math.round(groupImage.height * scale));
    const selectedBuckets = new Set(activeSelectedGroupBuckets);
    const overlayPixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      const sourceY = Math.min(groupImage.height - 1, Math.floor(y / scale));
      for (let x = 0; x < width; x += 1) {
        const sourceX = Math.min(groupImage.width - 1, Math.floor(x / scale));
        const sourceOffset = (sourceY * groupImage.width + sourceX) * 4;
        const bucket = groupByteToCompositorBucket(groupImage.data[sourceOffset]);
        if (bucket !== null && selectedBuckets.has(bucket)) continue;
        const offset = (y * width + x) * 4;
        overlayPixels[offset] = 255;
        overlayPixels[offset + 1] = 255;
        overlayPixels[offset + 2] = 255;
        overlayPixels[offset + 3] = 255;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      clearOverlay();
      return;
    }
    context.putImageData(new ImageData(overlayPixels, width, height), 0, 0);
    canvas.toBlob((blob) => {
      if (generation !== transformUvIsolationOverlayGenerationRef.current) return;
      if (!blob) {
        clearOverlay();
        return;
      }
      const nextUrl = URL.createObjectURL(blob);
      const priorUrl = transformUvIsolationOverlayUrlRef.current;
      transformUvIsolationOverlayUrlRef.current = nextUrl;
      setTransformUvIsolationOverlayUrl(nextUrl);
      if (priorUrl) URL.revokeObjectURL(priorUrl);
    }, 'image/png');
  }, [activeSelectedGroupBuckets, groupImage, paintSubView, transformIsolateLayer]);

  useEffect(() => () => {
    transformUvIsolationOverlayGenerationRef.current += 1;
    const priorUrl = transformUvIsolationOverlayUrlRef.current;
    transformUvIsolationOverlayUrlRef.current = null;
    if (priorUrl) URL.revokeObjectURL(priorUrl);
  }, []);
  // Aligned with editorSelectors (one entry per visible layer), not the raw groupDiscovery.targets order.
  const layerTransformInfos = useMemo(() => editableGroupTargets.map((target) => {
    const operationIndex = groupDiscovery
      ? preferredLayerOccurrenceIndex(groupDiscovery.targets, target)
      : -1;
    return operationIndex >= 0 ? transformDiscovery?.targets[operationIndex] ?? null : null;
  }), [editableGroupTargets, groupDiscovery, transformDiscovery]);
  const layerHasTransformEdits = useMemo(() => {
    const layers = layerTransformInfos.map((info) => (info ? transformInfoHasEdits(info) : false));
    const base = baseTextureTransform?.transform;
    if (base) layers.push(transformInfoHasEdits(base));
    return layers;
  }, [baseTextureTransform, layerTransformInfos]);

  const layerTransformLocked = useMemo(() => {
    const layers = editableGroupTargets.map((target, index) => (
      target.label.trim().toLowerCase() === 'albedo'
        || !layerTransformInfos[index]
        || layerTransformInfos[index].blockers.length > 0
    ));
    if (baseTextureTransform) layers.push(
      baseTextureTransform.transformLocked || baseTextureTransform.transform.blockers.length > 0,
    );
    return layers;
  }, [baseTextureTransform, editableGroupTargets, layerTransformInfos]);

  // The scope is chosen once per layer session, when its target info and this weapon's provenance first
  // exist. Edits rebuild discovery for the same layer, so a manual scope pick must survive them.
  const transformScopeLayerRef = useRef<string | null>(null);
  useEffect(() => {
    const weaponInfo = weaponBaseLayerActive
      ? baseTextureTransform?.transform
      : activeGroupVisualIndex >= 0 ? transformDiscovery?.targets[activeGroupVisualIndex] : null;
    // Wait while this selection's provenance is in flight; it is the only source of weapon-local paths.
    if (!weaponInfo || provenanceStatus === 'pending') return;
    // Imported kits are replaced by a source load (generation); edits only bump editGeneration.
    const sourceIdentity = editableKitId !== null && isCustomKitId(editableKitId) ? definitions.generation : 'stock';
    const layerKey = [
      editableKitId ?? '',
      sourceIdentity,
      state.weaponKey,
      activeEditorLayerIndex,
      weaponBaseLayerActive ? 'base' : activeGroupVisualIndex,
    ].join('\0');
    if (transformScopeLayerRef.current === layerKey) return;
    transformScopeLayerRef.current = layerKey;
    // Unresolved provenance has no weapon-local write to offer, so the layer opens on All weapons and stays there.
    setTransformScope(provenanceStatus === 'ready'
      ? defaultTransformScope(weaponInfo.target, transformFieldFacts(weaponInfo))
      : 'all');
  }, [
    activeEditorLayerIndex,
    activeGroupVisualIndex,
    definitions.generation,
    editableKitId,
    provenanceStatus,
    state.weaponKey,
    transformDiscovery,
    baseTextureTransform,
    weaponBaseLayerActive,
  ]);

  useEffect(() => {
    const committedAt = transformDraftCommitGenerationRef.current;
    if (committedAt === null || editorDefinitionGeneration <= committedAt) return;
    transformDraftCommitGenerationRef.current = null;
    transformDraftRef.current = null;
    setTransformDraft(null);
  }, [editorDefinitionGeneration]);
  const resolvedPreviewRecipe = useMemo(
    () => transformPreviewRecipe ? resolveSeededRecipe(transformPreviewRecipe, state.seed) : null,
    [state.seed, transformPreviewRecipe],
  );
  // Resolved inside the whole recipe: a stage's random values depend on every stage before it.
  const resolvedBaseNode = useMemo(
    () => resolvedPreviewRecipe && baseTextureTransform
      ? findResolvedTextureNode(resolvedPreviewRecipe, baseTextureTransform.textureRef)
      : null,
    [baseTextureTransform, resolvedPreviewRecipe],
  );
  const activeTransformIsolationNode = useMemo(() => {
    const mapReference = (reference: string) => activeTextureOverrides[reference] ?? reference;
    if (weaponBaseLayerActive) return resolvedBaseNode && mapResolvedTextureReferences(resolvedBaseNode, mapReference);
    if (!resolvedPreviewRecipe || activeGroupVisualIndex < 0) return null;
    const resolved = mapResolvedTextureReferences(resolvedPreviewRecipe, mapReference);
    return collectResolvedLayerIsolationNodes(resolved)[activeGroupVisualIndex] ?? null;
  }, [activeGroupVisualIndex, activeTextureOverrides, resolvedBaseNode, resolvedPreviewRecipe, weaponBaseLayerActive]);
  const activeSeedTransform = useMemo(() => {
    if (weaponBaseLayerActive) return resolvedBaseNode;
    if (!resolvedPreviewRecipe) return null;
    if (activeGroupVisualIndex < 0) return null;
    const layerNode = collectResolvedLayerTextureNodes(resolvedPreviewRecipe)[activeGroupVisualIndex];
    if (layerChildIndex === undefined) return layerNode ?? null;
    const child = layerNode?.type === 'texture_lookup' ? undefined : layerNode?.nodes[layerChildIndex];
    return child?.type === 'texture_lookup' ? child : null;
  }, [activeGroupVisualIndex, layerChildIndex, resolvedBaseNode, resolvedPreviewRecipe, weaponBaseLayerActive]);

  const divergenceTracked = paintSubView === 'transform' && editableKitId !== null
    && (weaponBaseLayerActive || activeGroupVisualIndex >= 0) && activeTransformTargetInfo !== null;
  if (!divergenceTracked && transformDivergence !== NO_TRANSFORM_DIVERGENCE) {
    setTransformDivergence(NO_TRANSFORM_DIVERGENCE);
  }

  useEffect(() => {
    if (!divergenceTracked) return;
    const resolver = isCustomKitId(editableKitId)
      ? definitions.getRecipeWithProvenance
      : getStockRecipeWithProvenance;
    const currentValues = transformFieldsFromInfo(activeTransformTargetInfo);
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      void Promise.all([...new Set(weaponSlots.map((slot) => slot.weaponKey))].map(async (weaponKey) => {
        const recipe = await resolver(editableKitId, weaponKey, state.team, state.wearIndex);
        if (!recipe || !editorCurrent) return null;
        const info = weaponBaseLayerActive
          ? discoverBaseTextureTransformTarget(editorCurrent, recipe.provenance)?.transform
          : discoverTextureTransformTargets(editorCurrent, recipe.provenance).targets[activeGroupVisualIndex];
        if (!info) return null;
        return { weaponKey, values: transformFieldsFromInfo(info) };
      })).then((rows) => {
        if (cancelled) return;
        const next: Partial<Record<keyof TextureTransformFields, SeedRangeDivergence>> = {};
        for (const key of Object.keys(currentValues) as (keyof TextureTransformFields)[]) {
          const weapons = rows.flatMap((row) => row && !transformRangeStatesEqual(row.values[key], currentValues[key])
            ? [data?.manifest.weapons.find((weapon) => weapon.key === row.weaponKey)?.name ?? row.weaponKey]
            : []);
          if (weapons.length > 0) next[key] = { count: weapons.length, weapons };
        }
        setTransformDivergence(next);
      }).catch((cause) => {
        if (cancelled) return;
        console.warn('[warpaint-viewer] weapon transforms could not be compared:', cause);
        setTransformDivergence({});
      });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [
    activeGroupVisualIndex,
    activeTransformTargetInfo,
    data,
    divergenceTracked,
    editableKitId,
    editorCurrent,
    definitions.getRecipeWithProvenance,
    getStockRecipeWithProvenance,
    state.team,
    state.wearIndex,
    weaponSlots,
    weaponBaseLayerActive,
    definitions.editGeneration,
    stockEditGeneration,
  ]);

  const handleVisiblePaintResult = useCallback((
    result: ComposeResult,
    context: { interactive: boolean },
  ) => {
    if (!editorTabActive || paintSubView !== 'transform') return;
    const compositor = compositorRef.current;
    if (!compositor) return;
    const generation = ++transformUvSurfaceGenerationRef.current;
    setTransformUvSurfaceLoading(true);
    let previewBlob: Promise<Blob>;
    try {
      previewBlob = compositor.toPreviewBlob(
        result.target,
        context.interactive ? TRANSFORM_LIVE_PREVIEW_MAX_SIZE : 1024,
      );
    } catch {
      setTransformUvSurfaceLoading(false);
      return;
    }
    void previewBlob.then((blob) => {
      if (generation !== transformUvSurfaceGenerationRef.current) return;
      const nextUrl = URL.createObjectURL(blob);
      const priorUrl = transformUvSurfaceUrlRef.current;
      transformUvSurfaceUrlRef.current = nextUrl;
      setTransformUvSurfaceUrl(nextUrl);
      setTransformUvSurfaceLoading(false);
      if (priorUrl) URL.revokeObjectURL(priorUrl);
    }).catch(() => {
      if (generation === transformUvSurfaceGenerationRef.current) setTransformUvSurfaceLoading(false);
    });
  }, [compositorRef, editorTabActive, paintSubView]);

  const uvSurfaceTracked = editorTabActive && paintSubView === 'transform';
  if (!uvSurfaceTracked && (transformUvSurfaceUrl !== null || transformUvSurfaceLoading)) {
    setTransformUvSurfaceUrl(null);
    setTransformUvSurfaceLoading(false);
  }

  useEffect(() => {
    if (!uvSurfaceTracked) return;
    return () => {
      transformUvSurfaceGenerationRef.current += 1;
      const priorUrl = transformUvSurfaceUrlRef.current;
      transformUvSurfaceUrlRef.current = null;
      if (priorUrl) URL.revokeObjectURL(priorUrl);
    };
  }, [uvSurfaceTracked]);

  const isolatedTransformResultRef = useRef<ComposeResult | null>(null);
  useEffect(() => {
    const compositor = compositorRef.current;
    const viewer = viewerRef.current;
    const clearIsolation = () => {
      const prior = isolatedTransformResultRef.current;
      isolatedTransformResultRef.current = null;
      viewer?.clearTransformIsolation();
      if (prior && compositor) compositor.releaseResult(prior);
    };
    if (!engineReady || paintSubView !== 'transform' || !transformIsolateLayer
      || !activeTransformIsolationNode || !compositor || !viewer || !data
      || !groupImage
      || activeSelectedGroupBuckets.length === 0) {
      clearIsolation();
      return;
    }
    const weapon = data.manifest.weapons.find((entry) => entry.key === state.weaponKey);
    if (!weapon) return;
    let cancelled = false;
    const fullWidth = weapon.compositeWidth ?? 1024;
    const fullHeight = weapon.compositeHeight ?? 1024;
    const scale = transformDraft
      ? Math.min(1, TRANSFORM_LIVE_PREVIEW_MAX_SIZE / Math.max(fullWidth, fullHeight))
      : 1;
    const dimensions = {
      width: Math.max(1, Math.round(fullWidth * scale)),
      height: Math.max(1, Math.round(fullHeight * scale)),
    };
    const compose = transformDraft
      ? compositor.composeResolvedLatest('transform-isolation', activeTransformIsolationNode, dimensions)
      : compositor.composeResolved(activeTransformIsolationNode, dimensions);
    void compose.then((result) => {
      if (!result) return;
      if (cancelled) {
        compositor.releaseResult(result);
        return;
      }
      const prior = isolatedTransformResultRef.current;
      isolatedTransformResultRef.current = result;
      viewer.setTransformIsolation(
        result.texture,
        groupImage.data,
        groupImage.width,
        groupImage.height,
        activeSelectedGroupBuckets,
      );
      if (prior && prior !== result) compositor.releaseResult(prior);
    }).catch((cause) => {
      if (!cancelled) console.warn('[warpaint-viewer] the isolated layer could not be drawn:', cause);
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeTransformIsolationNode,
    activeSelectedGroupBuckets,
    data,
    engineReady,
    contextRestores,
    groupImage,
    paintSubView,
    state.weaponKey,
    transformDraft,
    transformIsolateLayer,
    compositorRef,
    viewerRef,
  ]);

  useEffect(() => () => {
    viewerRef.current?.clearTransformIsolation();
    const prior = isolatedTransformResultRef.current;
    isolatedTransformResultRef.current = null;
    if (prior) compositorRef.current?.releaseResult(prior);
  }, [compositorRef, viewerRef]);

  const albedoTransformLocked = weaponBaseLayerActive
    ? baseTextureTransform?.transformLocked ?? false
    : activeGroupTarget?.label.trim().toLowerCase() === 'albedo';
  const transformDisabled = editorStatus !== 'ready' || albedoTransformLocked
    || !activeTransformTargetInfo || activeTransformTargetInfo.blockers.length > 0;
  const activeTransformTarget = activeTransformTargetInfo?.target ?? null;
  // Weapon scope edits only the fields that have a weapon-local place to write; the rest are shared by every weapon.
  const weaponWritableFields = transformScope === 'weapon' && activeTransformTarget && activeTransformTargetInfo
    ? weaponWritableTransformFields(activeTransformTarget, transformFieldFacts(activeTransformTargetInfo))
    : null;
  const canEditTransformField = (field: TextureTransformField) => (
    weaponWritableFields === null || weaponWritableFields.includes(field)
  );
  const sharedTransformFields = weaponWritableFields ? sharedTransformPanelFields(weaponWritableFields) : undefined;
  const weaponOverridePaths = weaponSlots.map((slot) => [...slot.path, 'data', 'variable']);
  const pushFieldToAll = (key: keyof TextureTransformFields, value: SeedRangeValue): boolean => (
    activeTransformTarget !== null && !transformDisabled
      && pushSessionTransformRangeToAll(activeTransformTarget, TRANSFORM_FIELD_TO_PROTO[key], value, weaponOverridePaths)
  );
  const commitTransformField = (key: keyof TextureTransformFields, value: SeedRangeValue): boolean => {
    if (transformScope === 'all') return pushFieldToAll(key, value);
    if (!activeTransformTarget || transformDisabled) return false;
    if (!canEditTransformField(TRANSFORM_FIELD_TO_PROTO[key])) return false;
    return setSessionTransformRange(transformTargetForScope(activeTransformTarget, transformScope), TRANSFORM_FIELD_TO_PROTO[key], value);
  };
  const handleTransformFieldChange = (key: keyof TextureTransformFields, value: SeedRangeValue) => {
    if (!transformGestureActiveRef.current) {
      commitTransformField(key, value);
      return;
    }
    const draft = { key, value };
    // Only a new draft outlives the last commit's preview; a gesture that changes nothing lets it clear the old one.
    transformDraftCommitGenerationRef.current = null;
    transformDraftRef.current = draft;
    setTransformDraft(draft);
  };
  const handleTransformFlipChange = (axis: 'u' | 'v', allowed: boolean) => {
    if (!activeTransformTarget || transformDisabled) return;
    if (!canEditTransformField(axis === 'u' ? 'flip_u' : 'flip_v')) return;
    setSessionTransformFlip(transformTargetForScope(activeTransformTarget, transformScope), axis, allowed);
  };
  const handleTransformResetAll = () => {
    if (!activeTransformTarget || transformDisabled) return;
    if (weaponWritableFields?.length === 0) return;
    const target = transformTargetForScope(activeTransformTarget, transformScope);
    const original = originalTransformTargetInfo;
    const originalFields = transformFieldsFromInfo(original);
    const resetRange = (key: keyof TextureTransformFields) => {
      const field = TRANSFORM_FIELD_TO_PROTO[key];
      if (!canEditTransformField(field)) return;
      if (transformScope === 'all' && editorCurrent && editorOriginal && original
        && transformFieldFacts(original)[field].headerInherits) {
        // An All Weapons edit deletes every weapon's own override, so bring back the ones the paint had.
        // Sticker and graph edits can move the stage, so the loaded paint is read at its own path.
        const authored = authoredWeaponRanges(editorOriginal, original.target.stagePath, field, weaponOverridePaths);
        const current = authoredWeaponRanges(editorCurrent, target.stagePath, field, weaponOverridePaths);
        if (JSON.stringify(authored) !== JSON.stringify(current)) {
          pushSessionTransformRangeToAll(target, field, originalFields[key], weaponOverridePaths);
          for (const { path, value } of authored) {
            setSessionTransformRange({ stagePath: target.stagePath, weaponOverridePath: path }, field, value);
          }
          return;
        }
      }
      setSessionTransformRange(target, field, originalFields[key]);
    };
    beginSessionTransformGesture();
    resetRange('rotation');
    resetRange('scale');
    resetRange('offsetU');
    resetRange('offsetV');
    // The boxes cannot show a seeded flip ('0 1'), so an untouched one must not be written back as off.
    const flipU = original?.flipU.allowed ?? false;
    const flipV = original?.flipV.allowed ?? false;
    if (canEditTransformField('flip_u') && flipU !== activeTransformTargetInfo?.flipU.allowed) setSessionTransformFlip(target, 'u', flipU);
    if (canEditTransformField('flip_v') && flipV !== activeTransformTargetInfo?.flipV.allowed) setSessionTransformFlip(target, 'v', flipV);
    endSessionTransformGesture();
  };
  const authoredTransformFields = transformFieldsFromInfo(activeTransformTargetInfo);
  const transformFields: TextureTransformFields = transformDraft
    ? { ...authoredTransformFields, [transformDraft.key]: transformDraft.value }
    : authoredTransformFields;
  const originalTransformFields = transformFieldsFromInfo(originalTransformTargetInfo);
  const transformEditorProps: TextureTransformPanelProps | undefined = editorSelectors.length > 0 ? {
    layerLabel: weaponBaseLayerActive
      ? baseTextureTransform?.label ?? 'Base Texture'
      : editorSelectors[activeEditorLayerIndex]?.label ?? 'Paint Layer',
    fields: transformFields,
    currentSeedValues: activeSeedTransform ? {
      rotation: activeSeedTransform.rotationDeg,
      scale: activeSeedTransform.scale,
      offsetU: activeSeedTransform.translateU,
      offsetV: activeSeedTransform.translateV,
    } : undefined,
    originalValues: originalTransformFields,
    divergence: transformDivergence,
    flipU: activeTransformTargetInfo?.flipU.allowed ?? false,
    flipV: activeTransformTargetInfo?.flipV.allowed ?? false,
    scope: transformScope,
    scopeWeaponLabel: weaponName,
    isolateLayer: transformIsolateLayer,
    uvTextureSrc: transformUvSurfaceUrl,
    uvIsolationOverlaySrc: transformUvIsolationOverlayUrl,
    previewAspect: (() => {
      const weapon = data?.manifest.weapons.find((entry) => entry.key === state.weaponKey);
      return (weapon?.compositeWidth ?? 1024) / (weapon?.compositeHeight ?? 1024);
    })(),
    uvSurfaceLoading: transformUvSurfaceLoading,
    disabled: transformDisabled,
    sharedFields: sharedTransformFields,
    onFieldChange: handleTransformFieldChange,
    onFlipChange: handleTransformFlipChange,
    onScopeChange: setTransformScope,
    onIsolateLayerChange: (active) => {
      if (!active) resetComposeKey();
      setTransformIsolateLayer(active);
    },
    onPushFieldToAll: (key) => { pushFieldToAll(key, transformFields[key]); },
    onResetAll: handleTransformResetAll,
    onInteractionStart: () => {
      transformGestureActiveRef.current = true;
      transformDraftRef.current = null;
    },
    onInteractionEnd: () => {
      const draft = transformDraftRef.current;
      transformGestureActiveRef.current = false;
      transformDraftRef.current = null;
      if (draft) {
        transformDraftCommitGenerationRef.current = editorDefinitionGeneration;
        if (!commitTransformField(draft.key, draft.value)) {
          // Nothing was published, so no new generation will arrive to clear the draft.
          transformDraftCommitGenerationRef.current = null;
          setTransformDraft(null);
        }
      }
    },
  } : undefined;

  const teamColors = (() => {
    // The base slot is the paint's main texture, unless it is the weapon's own albedo (owned by the model).
    const info = weaponBaseLayerActive && baseTextureTransform?.transformLocked !== false
      ? null
      : activeTransformTargetInfo;
    if (!editorCurrent || !info) return undefined;
    const team = readTextureLayerTeamColors(editorCurrent, info.target);
    if (!team?.red) return undefined;
    return {
      enabled: team.enabled,
      team: state.team,
      red: team.red,
      blu: team.blu,
      onToggle: (enabled: boolean) => { setSessionLayerTeamColors(info.target, enabled); },
      onSetTexture: (side: 'red' | 'blu', reference: string) => {
        setSessionLayerTeamTexture(info.target, side, reference);
      },
    };
  })();

  return {
    transformDraft,
    transformPreviewRecipe,
    handleVisiblePaintResult,
    resolvedPreviewRecipe,
    props: transformEditorProps,
    teamColors,
    layerHasTransformEdits,
    layerTransformLocked,
  };
}
export type TransformEditor = ReturnType<typeof useTransformEditor>;
