import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps } from 'react';

import type { DataSource } from '../../data/loader';
import type { useCustomDefinitions } from '../../hooks/useCustomDefinitions';
import { texturePublicPath } from '../../protodefs/values';
import type { SourceTextureProvider } from '../../source/provider';
import type { CustomWarpaintWorkbench } from '../../ui/workbench/CustomWarpaintWorkbench';
import type { ControlsState } from '../../viewer/controls';
import type { Viewer } from '../../viewer/Viewer';
import type { WarpaintAssetOverrides, WorkbenchTab } from '../../workbench/types';
import { discoverGroupTextureTarget, discoverLiteralGroupTextureTarget } from './groupTargets';
import {
  compatibleGroupTextures,
  formatGroupNameForDisplay,
  loadGroupNameReference,
  lookupGroupNameForBucket,
  normalizeGroupTextureReference,
  preferredAlbedoGroupIds,
} from './groupNames';
import {
  groupBucketsInImage,
  groupByteToCompositorBucket,
  rawGroupIdForBucket,
  sampleGroupBucketAtUv,
  visibleBuckets,
  type RgbaImageDataLike,
} from './groupSampling';
import { loadRgbaImageData, loadRgbaThumbnail, rgbaThumbnailDataUrl } from './imageData';
import { chooseEditorLayerColors, fallbackColor, linearLayerColorToCss } from './layerMap';
import type { EditorCore } from '../useEditorCore';
import type { EditorLayers } from './useEditorLayers';

/** The `editor` prop the workbench takes, whose slices the editor hooks build. */
export type WorkbenchEditorProps = NonNullable<ComponentProps<typeof CustomWarpaintWorkbench>['editor']>;

interface UsePartsEditorOptions extends
  Pick<EditorCore,
    | 'editableKitId'
    | 'editorStatus'
    | 'editorCurrent'
    | 'editorTool'
    | 'paintSubView'
    | 'provenanceRecipe'
    | 'weaponSlots'
    | 'assignSessionGroups'
    | 'clearSessionGroups'
    | 'setSessionGroupTexture'
    | 'editorActiveScope'
  >,
  Pick<EditorLayers,
    | 'activeEditorSelector'
    | 'setActiveEditorSelector'
    | 'weaponBaseLayerActive'
    | 'setWeaponBaseLayerActive'
    | 'groupDiscovery'
    | 'baseTextureTransform'
    | 'baseLayerTextureRef'
    | 'editableGroupTargets'
    | 'editorSelectors'
    | 'activeGroupTarget'
    | 'activeResolvedGroupSelect'
    | 'activeGroupRef'
    | 'groupAssignmentTargets'
    | 'activeGroupAssignmentTarget'
    | 'activeGroupEditTarget'
    | 'activeEditorLayerIndex'
  > {
  workbenchOpen: boolean;
  workbenchTab: WorkbenchTab;
  editorTabActive: boolean;
  state: ControlsState;
  definitions: ReturnType<typeof useCustomDefinitions>;
  data: DataSource | null;
  engineReady: boolean;
  viewerRef: React.RefObject<Viewer | null>;
  sourceProvider: SourceTextureProvider;
  packageGeneration: number;
  assetOverrides: WarpaintAssetOverrides;
  activeTextureOverrides: Record<string, string>;
}

const NO_LAYER_MAP_IMAGES: Record<string, RgbaImageDataLike> = {};

/** Loads a group map through `cache`, keyed by package generation and override. Failed loads are evicted so they can retry. */
function loadGroupImage(
  cache: Map<string, Promise<RgbaImageDataLike>>,
  ref: string,
  packageGeneration: number,
  activeTextureOverrides: Record<string, string>,
  sourceProvider: SourceTextureProvider,
): Promise<RgbaImageDataLike> {
  const cacheKey = `${packageGeneration}:${activeTextureOverrides[ref] ?? ref}`;
  let pending = cache.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      const url = activeTextureOverrides[ref] ?? await sourceProvider.resolvePreview(ref);
      return loadRgbaImageData(url);
    })();
    cache.set(cacheKey, pending);
    void pending.catch(() => cache.delete(cacheKey));
  }
  return pending;
}

/** The conventional Albedo parts of a group map that no layer owns yet, and the layer to give them to. */
function unassignedAlbedoParts(groupsRef: string, targets: EditorLayers['groupAssignmentTargets']) {
  return {
    groupIds: preferredAlbedoGroupIds(groupsRef).filter((groupId) => (
      !targets.some((target) => target.selectedGroupIds.includes(groupId))
    )),
    albedoTarget: targets.find((target) => target.canAssign && target.label.trim().toLowerCase() === 'albedo'),
  };
}

/** Part selection on the weapon surface: editable areas, the active layer's parts, Shift+click sampling and layer map overlays. */
export function usePartsEditor({
  workbenchOpen,
  workbenchTab,
  editorTabActive,
  state,
  definitions,
  data,
  engineReady,
  viewerRef,
  sourceProvider,
  packageGeneration,
  assetOverrides,
  activeTextureOverrides,
  editableKitId,
  editorStatus,
  editorCurrent,
  editorTool,
  paintSubView,
  provenanceRecipe,
  weaponSlots,
  assignSessionGroups,
  clearSessionGroups,
  setSessionGroupTexture,
  editorActiveScope,
  activeEditorSelector,
  setActiveEditorSelector,
  weaponBaseLayerActive,
  setWeaponBaseLayerActive,
  groupDiscovery,
  baseTextureTransform,
  baseLayerTextureRef,
  editableGroupTargets,
  editorSelectors,
  activeGroupTarget,
  activeResolvedGroupSelect,
  activeGroupRef,
  groupAssignmentTargets,
  activeGroupAssignmentTarget,
  activeGroupEditTarget,
  activeEditorLayerIndex,
}: UsePartsEditorOptions) {
  const [groupNameReferenceGeneration, setGroupNameReferenceGeneration] = useState(0);
  useEffect(() => {
    if (!workbenchOpen || workbenchTab !== 'editor' || groupNameReferenceGeneration > 0) return;
    let cancelled = false;
    void loadGroupNameReference().then(() => {
      if (!cancelled) setGroupNameReferenceGeneration((generation) => generation + 1);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [groupNameReferenceGeneration, workbenchOpen, workbenchTab]);

  const [groupImage, setGroupImage] = useState<RgbaImageDataLike | null>(null);
  const [groupImageError, setGroupImageError] = useState<string | null>(null);
  const [requestedGroupTextureRef, setRequestedGroupTextureRef] = useState<string | null>(null);
  const groupImageCacheRef = useRef(new Map<string, Promise<RgbaImageDataLike>>());
  const autoAlbedoAssignmentKeysRef = useRef(new Set<string>());
  const [editorAssignmentNotice, setEditorAssignmentNotice] = useState<string | null>(null);
  const [showLayerMap, setShowLayerMap] = useState(false);
  const [layerMapImages, setLayerMapImages] = useState(NO_LAYER_MAP_IMAGES);
  const [layerTextureThumbnails, setLayerTextureThumbnails] = useState<Record<string, RgbaImageDataLike | null>>({});
  const [layerTexturePreviewUrls, setLayerTexturePreviewUrls] = useState<Record<string, string | null>>({});
  const layerThumbnailCacheRef = useRef(new Map<string, Promise<RgbaImageDataLike | null>>());
  const layerThumbnailGenerationRef = useRef('');
  const [panelPreviewGroup, setPanelPreviewGroup] = useState<number | null>(null);
  const groupPointerRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // Keep only the hovered bucket; a per-texel sample would re-render the app on every pointer move.
  const [hoverBucket, setHoverBucket] = useState<number | null>(null);

  useEffect(() => {
    if (!editorAssignmentNotice) return;
    const timeout = window.setTimeout(() => setEditorAssignmentNotice(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [editorAssignmentNotice]);

  // A different paint or weapon starts with its own layer map, requested texture and group image.
  const [partsScope, setPartsScope] = useState({ kitId: editableKitId, weaponKey: state.weaponKey });
  if (partsScope.kitId !== editableKitId || partsScope.weaponKey !== state.weaponKey) {
    setPartsScope({ kitId: editableKitId, weaponKey: state.weaponKey });
    setShowLayerMap(false);
    setRequestedGroupTextureRef(null);
    setGroupImage(null);
  }

  const resolvedGroupTextureValue = activeGroupRef ? normalizeGroupTextureReference(activeGroupRef) : undefined;
  const activeGroupTextureValue = requestedGroupTextureRef ?? resolvedGroupTextureValue;
  // The requested value is the list's normalized path; load it in the spelling the resolver knows.
  const displayedGroupRef = texturePublicPath(requestedGroupTextureRef) ?? activeGroupRef;
  // The War Paint item's names are built in; every other weapon waits for the reference.
  const groupNamesReady = displayedGroupRef !== undefined && (groupNameReferenceGeneration > 0
    || normalizeGroupTextureReference(displayedGroupRef).startsWith('models/items/paintkit_tool/'));
  const groupTextureChoices = useMemo(
    () => displayedGroupRef && groupNamesReady ? compatibleGroupTextures(displayedGroupRef) : [],
    [displayedGroupRef, groupNamesReady],
  );
  const activeWeaponVariablePath = weaponSlots.find((slot) => slot.weaponKey === state.weaponKey)?.path;
  const groupTextureTarget = discoverGroupTextureTarget(
    provenanceRecipe?.provenance,
    activeGroupRef,
    activeWeaponVariablePath ? [...activeWeaponVariablePath, 'data', 'variable'] : undefined,
  ) ?? discoverLiteralGroupTextureTarget(activeGroupTarget?.groupsRef, editorActiveScope !== null);

  // The request ends when the preview resolves it, or when an undo or reset takes it out of the draft first.
  // Quoted, because one layout's path can be the start of another's (p_x_groups, p_x_groups_02).
  if (requestedGroupTextureRef && (requestedGroupTextureRef === resolvedGroupTextureValue
    || !JSON.stringify(editorCurrent).includes(`"${requestedGroupTextureRef}"`))) {
    setRequestedGroupTextureRef(null);
  }

  useEffect(() => {
    groupImageCacheRef.current.clear();
    autoAlbedoAssignmentKeysRef.current.clear();
  }, [editableKitId, state.weaponKey]);
  const activeGroupBuckets = useMemo(
    () => groupImage ? groupBucketsInImage(groupImage) : [],
    [groupImage],
  );
  // Inherited selector values show what the model uses until an edit locks them into the draft.
  const explicitActiveSelectedRawGroupIds = useMemo(() => (
    activeGroupTarget?.hasInheritedVariableValues
      ? activeResolvedGroupSelect?.select
      : activeGroupTarget?.selectedGroupIds
  )?.filter((id, index, values) => id > 0 && values.indexOf(id) === index).sort((a, b) => a - b) ?? [], [
    activeGroupTarget,
    activeResolvedGroupSelect,
  ]);
  const activeSelectedRawGroupIds = useMemo(() => {
    if (!weaponBaseLayerActive) return explicitActiveSelectedRawGroupIds;
    const assigned = new Set(groupAssignmentTargets.flatMap((target) => target.selectedGroupIds));
    return activeGroupBuckets
      .map(rawGroupIdForBucket)
      .filter((groupId): groupId is number => groupId !== null && !assigned.has(groupId));
  }, [activeGroupBuckets, explicitActiveSelectedRawGroupIds, groupAssignmentTargets, weaponBaseLayerActive]);
  const activeSelectedGroupBuckets = useMemo(
    () => visibleBuckets(activeSelectedRawGroupIds).sort((a, b) => a - b),
    [activeSelectedRawGroupIds],
  );

  const activeGroupLabels = useMemo(() => {
    if (!displayedGroupRef) return {};
    const labels: Record<number, string> = {};
    for (let bucket = 1; bucket <= 16; bucket += 1) {
      const name = groupNamesReady ? lookupGroupNameForBucket(displayedGroupRef, bucket) : null;
      if (name) labels[bucket] = name;
    }
    for (const bucket of activeGroupBuckets) {
      if (!labels[bucket]) labels[bucket] = 'Part';
    }
    return labels;
  }, [activeGroupBuckets, displayedGroupRef, groupNamesReady]);
  useEffect(() => {
    if (!displayedGroupRef || !groupImage || editableKitId === null) return;
    const assignmentKey = `${editableKitId}:${state.weaponKey}:${normalizeGroupTextureReference(displayedGroupRef)}`;
    if (autoAlbedoAssignmentKeysRef.current.has(assignmentKey)) return;
    const presentRawIds = new Set(activeGroupBuckets
      .map(rawGroupIdForBucket)
      .filter((groupId): groupId is number => groupId !== null));
    const { groupIds, albedoTarget } = unassignedAlbedoParts(displayedGroupRef, groupAssignmentTargets);
    const unassignedDefaults = groupIds.filter((groupId) => presentRawIds.has(groupId));
    if (unassignedDefaults.length === 0 || !albedoTarget) return;
    if (assignSessionGroups(albedoTarget, groupAssignmentTargets, unassignedDefaults)) {
      autoAlbedoAssignmentKeysRef.current.add(assignmentKey);
    }
  }, [activeGroupBuckets, assignSessionGroups, displayedGroupRef, editableKitId, groupAssignmentTargets, groupImage, state.weaponKey]);
  // The parts board needs every part's owning layer, not only the active one, to show each chip's true state.
  const groupBucketLayerIndex = useMemo(() => {
    const map: Record<number, number> = {};
    groupAssignmentTargets.forEach((target, layerIndex) => {
      for (const bucket of visibleBuckets(target.selectedGroupIds)) map[bucket] = layerIndex;
    });
    if (baseTextureTransform) {
      const baseLayerIndex = groupAssignmentTargets.length;
      for (const bucket of activeGroupBuckets) {
        if (map[bucket] === undefined) map[bucket] = baseLayerIndex;
      }
    }
    return map;
  }, [activeGroupBuckets, baseTextureTransform, groupAssignmentTargets]);
  // Target objects are recreated on each edit, but layer order and texture refs stay stable, so colours do not reshuffle.
  const editableLayerTextureRefs = useMemo(
    () => groupAssignmentTargets.map((target) => target.textureRef),
    [groupAssignmentTargets],
  );
  const layerColorTextureRefs = useMemo(
    () => baseLayerTextureRef
      ? [...editableLayerTextureRefs, baseLayerTextureRef]
      : editableLayerTextureRefs,
    [baseLayerTextureRef, editableLayerTextureRefs],
  );

  useEffect(() => {
    const generation = `${packageGeneration}:${definitions.generation}:${assetOverrides.revision}`;
    if (layerThumbnailGenerationRef.current !== generation) {
      layerThumbnailGenerationRef.current = generation;
      layerThumbnailCacheRef.current.clear();
    }
    const refs = [...new Set(layerColorTextureRefs
      .filter((ref): ref is string => Boolean(ref)))];
    if (refs.length === 0) return;
    let cancelled = false;
    void Promise.all(refs.map(async (ref) => {
      try {
        const overrideUrl = activeTextureOverrides[ref];
        const stockThumbnailUrl = !overrideUrl && data?.manifest.textures?.[ref]
          ? `${import.meta.env.BASE_URL}data/thumbnails/${ref}`
          : null;
        const load = (url: string) => {
          const cacheKey = `${generation}\u0000${url}`;
          let thumbnail = layerThumbnailCacheRef.current.get(cacheKey);
          if (!thumbnail) {
            thumbnail = loadRgbaThumbnail(url).catch(() => null);
            layerThumbnailCacheRef.current.set(cacheKey, thumbnail);
          }
          return thumbnail;
        };
        let url = stockThumbnailUrl ?? overrideUrl ?? await sourceProvider.resolveThumbnail(ref);
        let pixels = await load(url);
        // Community definitions may use shipped textures with no generated thumbnail; fall back to the exact image, not grey.
        if (!pixels && stockThumbnailUrl) {
          url = await sourceProvider.resolveThumbnail(ref);
          pixels = await load(url);
        }
        // Layer rows are identification aids: show authored RGB at full opacity so translucent masks stay distinct.
        return [
          ref,
          pixels,
          pixels ? url === stockThumbnailUrl ? url : rgbaThumbnailDataUrl(pixels) : null,
        ] as const;
      } catch {
        return [ref, null, null] as const;
      }
    })).then((entries) => {
      if (cancelled) return;
      const next = Object.fromEntries(entries.map(([ref, thumbnail]) => [ref, thumbnail] as const));
      const nextUrls = Object.fromEntries(entries.map(([ref, , url]) => [ref, url] as const));
      setLayerTextureThumbnails((current) => {
        const keys = Object.keys(next);
        return keys.length === Object.keys(current).length
          && keys.every((key) => current[key] === next[key])
          ? current
          : next;
      });
      setLayerTexturePreviewUrls(nextUrls);
    });
    return () => { cancelled = true; };
  }, [
    activeTextureOverrides,
    assetOverrides.revision,
    definitions.generation,
    data?.manifest.textures,
    layerColorTextureRefs,
    packageGeneration,
    sourceProvider,
  ]);

  const editorLayerColors = useMemo(() => chooseEditorLayerColors(
    layerColorTextureRefs.map((textureRef) => textureRef ? layerTextureThumbnails[textureRef] : null),
  ), [layerColorTextureRefs, layerTextureThumbnails]);
  const activeEditorLayerColor = editorLayerColors[activeEditorLayerIndex]
    ?? fallbackColor(activeEditorLayerIndex);
  // Layer colours are linear 0..1 for the shader; CSS needs sRGB copies or swatches read lighter than the on-model map.
  const editorLayerCssColors = editorLayerColors.map((color) => linearLayerColorToCss(color, 1.35));
  const editorLayerSwatchCssColors = editorLayerColors.map((color) => linearLayerColorToCss(color, 1.85));

  // Key on the override paths, not object identity, so each edit does not flush decoded group images.
  const activeTextureOverridesKey = useMemo(() => JSON.stringify(activeTextureOverrides), [activeTextureOverrides]);
  useEffect(() => {
    groupImageCacheRef.current.clear();
  }, [activeTextureOverridesKey, packageGeneration]);

  const [groupImageInputs, setGroupImageInputs] = useState({
    activeTextureOverrides,
    displayedGroupRef,
    sourceProvider,
    packageGeneration,
  });
  if (groupImageInputs.activeTextureOverrides !== activeTextureOverrides
    || groupImageInputs.displayedGroupRef !== displayedGroupRef
    || groupImageInputs.sourceProvider !== sourceProvider
    || groupImageInputs.packageGeneration !== packageGeneration) {
    setGroupImageInputs({ activeTextureOverrides, displayedGroupRef, sourceProvider, packageGeneration });
    setHoverBucket(null);
    setGroupImageError(null);
    if (!displayedGroupRef) setGroupImage(null);
  }

  useEffect(() => {
    if (!displayedGroupRef) return;
    let cancelled = false;
    void loadGroupImage(
      groupImageCacheRef.current,
      displayedGroupRef,
      packageGeneration,
      activeTextureOverrides,
      sourceProvider,
    ).then((image) => {
      if (!cancelled) setGroupImage(image);
    }).catch((cause) => {
      // Clearing a workspace can briefly ask for a path that does not exist; that load is already cancelled by then.
      if (cancelled) return;
      console.warn('[warpaint-viewer] editable areas could not be loaded:', cause);
      // The previous map belongs to another layout, so it must not take part clicks for this one.
      setGroupImage(null);
      setGroupImageError('The editable areas could not be loaded.');
    });
    return () => { cancelled = true; };
  }, [activeTextureOverrides, displayedGroupRef, sourceProvider, packageGeneration]);

  const editorEnabled = editorStatus === 'ready' && Boolean(activeGroupEditTarget && groupImage);
  const groupAssignActive = editorEnabled && editorTabActive && editorTool === 'paint' && paintSubView === 'parts';

  const layerMapActive = groupAssignActive && showLayerMap;
  if (!layerMapActive && layerMapImages !== NO_LAYER_MAP_IMAGES) setLayerMapImages(NO_LAYER_MAP_IMAGES);

  useEffect(() => {
    if (!layerMapActive) return;
    const refs = [...new Set(groupAssignmentTargets.map((target) => target.groupsRef))];
    let cancelled = false;
    void Promise.all(refs.map(async (ref) => {
      try {
        return [
          ref,
          await loadGroupImage(groupImageCacheRef.current, ref, packageGeneration, activeTextureOverrides, sourceProvider),
        ] as const;
      } catch (cause) {
        console.warn('[warpaint-viewer] one layer-map source could not be loaded:', cause);
        return null;
      }
    })).then((entries) => {
      if (!cancelled) setLayerMapImages(Object.fromEntries(entries.filter((entry) => entry !== null)));
    });
    return () => { cancelled = true; };
  }, [
    activeTextureOverrides,
    groupAssignmentTargets,
    layerMapActive,
    packageGeneration,
    sourceProvider,
  ]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const bucket = panelPreviewGroup ?? hoverBucket;
    if (!viewer) return;
    if (groupAssignActive && bucket !== null && bucket > 0 && groupImage) {
      viewer.setGroupHighlight(
        groupImage.data,
        groupImage.width,
        groupImage.height,
        bucket,
        activeEditorLayerColor,
      );
    } else {
      viewer.clearGroupHighlight();
    }
  }, [
    activeEditorLayerColor,
    engineReady,
    groupAssignActive,
    groupImage,
    hoverBucket,
    panelPreviewGroup,
    viewerRef,
  ]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (!groupAssignActive || !showLayerMap) {
      viewer.clearGroupLayerOverlay();
      return;
    }
    const maps = Object.entries(layerMapImages).flatMap(([groupsRef, image]) => {
      const layers = groupAssignmentTargets.flatMap((target, layerIndex) => {
        if (target.groupsRef !== groupsRef) return [];
        const color = editorLayerColors[layerIndex]
          ?? fallbackColor(layerIndex);
        return visibleBuckets(target.selectedGroupIds).map((bucket) => ({ bucket, color }));
      });
      return layers.length > 0 ? [{
        pixels: image.data,
        width: image.width,
        height: image.height,
        layers,
      }] : [];
    });
    viewer.setGroupLayerOverlay(maps);
  }, [
    engineReady,
    editorLayerColors,
    groupAssignActive,
    groupAssignmentTargets,
    layerMapImages,
    showLayerMap,
    viewerRef,
  ]);

  if (!groupAssignActive && (hoverBucket !== null || panelPreviewGroup !== null)) {
    setHoverBucket(null);
    setPanelPreviewGroup(null);
  }

  useEffect(() => {
    if (!groupAssignActive) groupPointerRef.current = null;
  }, [groupAssignActive]);
  const editorUnavailableReason = useMemo(() => {
    if (editableKitId === null) return 'Choose a war paint to edit.';
    if (editorStatus === 'loading') return 'Loading editable areas…';
    if (editorStatus === 'error') return 'This paint could not be opened.';
    if (!groupDiscovery) return 'This paint can’t be edited yet.';
    if (editableGroupTargets.length === 0) {
      return 'This paint can’t be edited yet.';
    }
    if (!activeGroupEditTarget) return 'Loading editable areas…';
    if (groupImageError) return groupImageError;
    if (!groupImage) return 'Loading editable areas…';
    return undefined;
  }, [editableKitId, editorStatus, groupDiscovery, editableGroupTargets.length, activeGroupEditTarget, groupImageError, groupImage]);

  const toggleEditorGroup = useCallback((bucket: number) => {
    if (weaponBaseLayerActive) {
      const owner = groupAssignmentTargets.find((target) => target.selectedGroupIds.some(
        (groupId) => groupByteToCompositorBucket(groupId) === bucket,
      ));
      if (!owner?.canAssign) return;
      const ownedIds = owner.selectedGroupIds.filter(
        (groupId) => groupByteToCompositorBucket(groupId) === bucket,
      );
      if (!clearSessionGroups(owner.target, ownedIds)) return;
      const part = formatGroupNameForDisplay(activeGroupLabels[bucket] ?? 'Part');
      setHoverBucket(null);
      setPanelPreviewGroup(null);
      setEditorAssignmentNotice(`${part} moved to ${baseTextureTransform?.label ?? 'the base texture'}.`);
      return;
    }
    if (!activeGroupEditTarget || !activeGroupAssignmentTarget) return;
    const selectedRawIds = activeSelectedRawGroupIds.filter(
      (groupId) => groupByteToCompositorBucket(groupId) === bucket,
    );
    const rawIds = selectedRawIds.length > 0
      ? selectedRawIds
      : [rawGroupIdForBucket(bucket)].filter((groupId): groupId is number => groupId !== null);
    let moveNotice: string | null = null;
    const results = assignSessionGroups(activeGroupAssignmentTarget, groupAssignmentTargets, rawIds);
    if (results && results.length > 0) {
      for (const result of results) {
        if (result.action !== 'moved') continue;
        const from = result.displacedLabels.length === 1
          ? result.displacedLabels[0]
          : 'other paint layers';
        const part = formatGroupNameForDisplay(activeGroupLabels[bucket] ?? 'Part');
        moveNotice = `${part} moved from ${from}.`;
      }
      // The hover marker is only a targeting aid, so clear it once an edit lands. This also covers a chip
      // clicked while hovered, which may not get a mouse-leave.
      setHoverBucket(null);
      setPanelPreviewGroup(null);
      setEditorAssignmentNotice(moveNotice);
    }
  }, [activeGroupAssignmentTarget, activeGroupEditTarget, activeGroupLabels, activeSelectedRawGroupIds, assignSessionGroups, baseTextureTransform?.label, clearSessionGroups, groupAssignmentTargets, weaponBaseLayerActive]);

  const clearEditorGroups = useCallback(() => {
    if (weaponBaseLayerActive || !activeGroupEditTarget) return;
    if (clearSessionGroups(activeGroupEditTarget, activeSelectedRawGroupIds)) {
      setHoverBucket(null);
      setPanelPreviewGroup(null);
      setEditorAssignmentNotice(null);
    }
  }, [activeGroupEditTarget, activeSelectedRawGroupIds, clearSessionGroups, weaponBaseLayerActive]);

  const sampleEditorSurface = useCallback((clientX: number, clientY: number) => {
    if (!groupAssignActive || !groupImage) return null;
    const hit = viewerRef.current?.pickWeaponUv(clientX, clientY);
    const bucket = hit ? sampleGroupBucketAtUv(groupImage, hit.uv[0], hit.uv[1]) : null;
    setHoverBucket(bucket);
    return bucket === null ? null : { bucket };
  }, [groupAssignActive, groupImage, viewerRef]);

  const props = {
    enabled: editorEnabled,
    unavailableReason: editorUnavailableReason,
    selectedGroupIds: activeSelectedGroupBuckets,
    selectionContextId: weaponBaseLayerActive ? 'weapon-base' : String(activeEditorSelector),
    groupLabels: activeGroupLabels,
    notice: editorAssignmentNotice,
    activeLayerIndex: activeEditorLayerIndex,
    activeLayerLabel: weaponBaseLayerActive ? baseTextureTransform?.label : editorSelectors[activeEditorLayerIndex]?.label,
    groupLayerIndex: groupBucketLayerIndex,
    layerColors: editorLayerCssColors,
    layerSwatchColors: editorLayerSwatchCssColors,
    layerThumbnails: editableLayerTextureRefs.map((textureRef) => (
      textureRef ? layerTexturePreviewUrls[textureRef] ?? null : null
    )),
    baseLayer: baseTextureTransform ? {
      label: baseTextureTransform.label,
      thumbnail: baseLayerTextureRef ? layerTexturePreviewUrls[baseLayerTextureRef] ?? null : null,
      active: weaponBaseLayerActive,
      onSelect: () => {
        setPanelPreviewGroup(null);
        setEditorAssignmentNotice(null);
        setWeaponBaseLayerActive(true);
      },
    } : undefined,
    showLayerMap,
    onShowLayerMapChange: setShowLayerMap,
    onToggleGroup: toggleEditorGroup,
    onClearSelection: clearEditorGroups,
    clearSelectionDisabled: weaponBaseLayerActive,
    onPreviewGroup: setPanelPreviewGroup,
    groupTextureChoices,
    activeGroupTextureRef: activeGroupTextureValue,
    onGroupTextureChange: groupTextureTarget ? (ref) => {
      const normalizedRef = normalizeGroupTextureReference(ref);
      setRequestedGroupTextureRef(normalizedRef);
      const { groupIds, albedoTarget } = unassignedAlbedoParts(ref, groupAssignmentTargets);
      const defaultAssignment = groupIds.length > 0 && albedoTarget ? {
        active: albedoTarget,
        candidates: groupAssignmentTargets,
        groupIds,
      } : undefined;
      if (setSessionGroupTexture(groupTextureTarget, ref, defaultAssignment)) {
        setHoverBucket(null);
        setPanelPreviewGroup(null);
      } else {
        setRequestedGroupTextureRef(null);
      }
    } : undefined,
    selectors: editorSelectors,
    activeSelectorId: weaponBaseLayerActive ? 'weapon-base' : String(activeEditorSelector),
    onActiveSelectorChange: (id) => {
      setPanelPreviewGroup(null);
      setEditorAssignmentNotice(null);
      setWeaponBaseLayerActive(false);
      setActiveEditorSelector(Number(id));
    },
  } satisfies Partial<WorkbenchEditorProps>;

  return {
    groupImage,
    activeSelectedGroupBuckets,
    groupAssignActive,
    groupPointerRef,
    setHoverBucket,
    setPanelPreviewGroup,
    sampleEditorSurface,
    toggleEditorGroup,
    props,
  };
}
export type PartsEditor = ReturnType<typeof usePartsEditor>;
