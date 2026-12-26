import { useCallback, useEffect, useRef, useState } from 'react';

import type { Viewer } from '../viewer/Viewer';
import type { Compositor, ComposeResult } from '../compositor/compositor';
import type { RecipeNode } from '../compositor/types';
import type { DataSource } from '../data/loader';
import type { PaintkitEntry } from '../data/types';
import type { ControlsState } from '../viewer/controls';
import type { WarpaintAssetOverrides } from '../workbench/types';
import { isCustomKitId } from '../protodefs/types';
import { stickerSpecularRef } from '../workbench/assetSlots';
import { requestIdle } from './idle';

const COMPOSE_BADGE_DELAY_MS = 250;
const IDLE_TIMEOUT_MS = 2_000;
const IDLE_FALLBACK_DELAY_MS = 250;
// Leave headroom for browser bookkeeping. Warmups retry in a later idle period
// rather than start GPU work at the deadline.
const IDLE_BUDGET_MS = 12;
const INTERACTIVE_COMPOSE_MAX_DIMENSION = 256;

/** Keyed by object identity so a repeated tree skips serialization. Values stay structural. */
const recipeFingerprintCache = new WeakMap<object, string>();

/** Stable, compact identity for a resolved recipe used by the GPU-result LRU. */
export function recipeFingerprint(recipe: RecipeNode): string {
  const cached = recipeFingerprintCache.get(recipe);
  if (cached) return cached;
  const text = JSON.stringify(recipe);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
    second ^= second >>> 13;
  }
  const fingerprint = `${text.length}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
  recipeFingerprintCache.set(recipe, fingerprint);
  return fingerprint;
}

/** Stable identity for texture inputs that can become available after a package mount. */
export function textureOverridesFingerprint(textures: Record<string, string>): string {
  return JSON.stringify(Object.entries(textures).sort(([left], [right]) => left.localeCompare(right)));
}

type ResourceAwareNavigator = Navigator & {
  deviceMemory?: number;
  connection?: {
    saveData?: boolean;
  };
};

// A 2048 px composite is 16 MiB of GPU memory, so constrained devices keep fewer.
function composeCacheLimit(): number {
  const nav = navigator as ResourceAwareNavigator;
  if ((nav.deviceMemory !== undefined && nav.deviceMemory <= 4) || nav.hardwareConcurrency <= 4) return 4;
  if (nav.deviceMemory !== undefined && nav.deviceMemory <= 8) return 6;
  return 8;
}

export function allowSpeculativeCompose(): boolean {
  const nav = navigator as ResourceAwareNavigator;
  return document.visibilityState === 'visible'
    && !nav.connection?.saveData
    && (nav.deviceMemory === undefined || nav.deviceMemory > 4)
    && nav.hardwareConcurrency > 4;
}

/** The children with overrides applied, or null when none of them changed. */
function applyTextureOverridesToChildren(children: readonly RecipeNode[], textures: Record<string, string>): RecipeNode[] | null {
  const nodes = children.map((child) => applyTextureOverridesInTree(child, textures));
  return nodes.some((node, index) => node !== children[index]) ? nodes : null;
}

function applyTextureOverridesInTree(node: RecipeNode, textures: Record<string, string>): RecipeNode {
  switch (node.type) {
    case 'texture_lookup': {
      const replacement = textures[node.texture];
      return replacement && replacement !== node.texture
        ? { ...node, texture: replacement }
        : node;
    }
    case 'select': {
      const replacement = textures[node.groups];
      return replacement && replacement !== node.groups
        ? { ...node, groups: replacement }
        : node;
    }
    case 'apply_sticker': {
      const stickers = node.stickers.map((sticker) => {
        const base = textures[sticker.base] ?? sticker.base;
        const spec = textures[sticker.spec ?? stickerSpecularRef(sticker.base)] ?? sticker.spec;
        return base === sticker.base && spec === sticker.spec ? sticker : { ...sticker, base, spec };
      });
      const stickersChanged = stickers.some((sticker, index) => sticker !== node.stickers[index]);
      const nodes = applyTextureOverridesToChildren(node.nodes, textures);
      return stickersChanged || nodes
        ? { ...node, stickers: stickersChanged ? stickers : node.stickers, nodes: nodes ?? node.nodes }
        : node;
    }
    default: {
      const nodes = applyTextureOverridesToChildren(node.nodes, textures);
      return nodes ? { ...node, nodes } : node;
    }
  }
}

export function applyTextureOverrides(node: RecipeNode, textures: Record<string, string>): RecipeNode {
  if (Object.keys(textures).length === 0) return node;
  return applyTextureOverridesInTree(node, textures);
}

/** Retained compose results and their reset callbacks, shared with useComposedPaint. */
export function useComposeCache() {
  const lastResultRef = useRef<ComposeResult | null>(null);
  // A result kept out of the cache. It stays on the weapon until the next compose replaces and releases it.
  const uncachedResultRef = useRef<ComposeResult | null>(null);
  const composeCacheRef = useRef(new Map<string, ComposeResult>());
  const lastComposeKeyRef = useRef<string>('');
  const lastRequestKeyRef = useRef<string>('');
  const firstPaintLoggedRef = useRef(false);

  const resetComposeKey = useCallback(() => {
    lastComposeKeyRef.current = '';
    lastRequestKeyRef.current = '';
  }, []);

  const disposeCache = useCallback(() => {
    const composeCache = composeCacheRef.current;
    resetComposeKey();
    for (const result of new Set(composeCache.values())) result.target.dispose();
    composeCache.clear();
    lastResultRef.current = null;
  }, [resetComposeKey]);

  return {
    lastResultRef,
    uncachedResultRef,
    composeCacheRef,
    lastComposeKeyRef,
    lastRequestKeyRef,
    firstPaintLoggedRef,
    resetComposeKey,
    disposeCache,
  };
}

/** Resolves a kit's recipe. Built-in kits fetch a bundle; imported kits resolve in memory. */
export type ResolveRecipe = (
  kit: PaintkitEntry,
  weaponKey: string,
  team: ControlsState['team'],
  wearIndex: number,
) => Promise<RecipeNode | null>;

interface UseComposedPaintOptions {
  cache: ReturnType<typeof useComposeCache>;
  /** Another editor-owned composition is currently supplying the visible map. */
  suspended: boolean;
  /** Prefer a fast, lower-resolution map while a continuous edit is active. */
  interactive: boolean;
  /** Detached recipe used only while a continuous editor gesture is active. */
  interactiveRecipe: RecipeNode | null;
  interactiveKey: string;
  /** Receives the exact accepted target already installed on the 3D weapon. */
  onVisibleResult: (result: ComposeResult, context: { interactive: boolean }) => void;
  engineReady: boolean;
  /** Bumped after a WebGL context restore, which leaves the composed paint blank. */
  contextRestores: number;
  data: DataSource | null;
  selectedKit: PaintkitEntry | null;
  resolveRecipe: ResolveRecipe;
  selectedAssetKey: string;
  loadedAssetKey: string;
  state: ControlsState;
  assetOverrides: WarpaintAssetOverrides;
  packageGeneration: number;
  definitionGeneration: number;
  retryToken: number;
  activeTextureOverrides: Record<string, string>;
  viewerRef: React.RefObject<Viewer | null>;
  compositorRef: React.RefObject<Compositor | null>;
  transientTextureErrorCountRef: React.RefObject<number>;
  advanceBoot: (progress: number, label: string) => void;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  onLoadProblem: (message: string) => void;
  onLoadRecovered: () => void;
}

/** The size a weapon's paint is composed at. */
export function compositeDimensions(data: DataSource | null, weaponKey: string): { width: number; height: number } {
  const weapon = data?.manifest.weapons.find((entry) => entry.key === weaponKey);
  return { width: weapon?.compositeWidth ?? 1024, height: weapon?.compositeHeight ?? 1024 };
}

export function useComposedPaint({
  cache,
  suspended,
  interactive,
  interactiveRecipe,
  interactiveKey,
  onVisibleResult,
  engineReady,
  contextRestores,
  data,
  selectedKit,
  resolveRecipe,
  selectedAssetKey,
  loadedAssetKey,
  state,
  assetOverrides,
  packageGeneration,
  definitionGeneration,
  retryToken,
  activeTextureOverrides,
  viewerRef,
  compositorRef,
  transientTextureErrorCountRef,
  advanceBoot,
  setError,
  onLoadProblem,
  onLoadRecovered,
}: UseComposedPaintOptions) {
  const {
    lastResultRef,
    uncachedResultRef,
    composeCacheRef,
    lastComposeKeyRef,
    lastRequestKeyRef,
    firstPaintLoggedRef,
  } = cache;

  const [composing, setComposing] = useState(false);
  const canCompose = !suspended && engineReady && data && selectedKit && state.weaponKey
    && loadedAssetKey === selectedAssetKey && selectedKit.weapons.includes(state.weaponKey);
  // A cancelled request leaves its badge up for the next one to lower, and here there is no next one.
  if (composing && !canCompose) setComposing(false);
  const [visibleDefinitionGeneration, setVisibleDefinitionGeneration] = useState(-1);

  // The compose below waits for the weapon, but its textures need not: they download alongside the model.
  useEffect(() => {
    if (suspended || interactive || !engineReady || !selectedKit || !state.weaponKey || loadedAssetKey === selectedAssetKey) return;
    if (!selectedKit.weapons.includes(state.weaponKey)) return;
    const dimensions = compositeDimensions(data, state.weaponKey);
    let cancelled = false;
    resolveRecipe(selectedKit, state.weaponKey, state.team, state.wearIndex).then((recipe) => {
      if (recipe && !cancelled) compositorRef.current?.prefetchFullSources(applyTextureOverrides(recipe, activeTextureOverrides), state.seed, dimensions);
    }).catch((cause: unknown) => {
      console.warn('[warpaint-viewer] source prefetch failed:', cause);
    });
    return () => { cancelled = true; };
  }, [suspended, interactive, engineReady, data, selectedKit, resolveRecipe, selectedAssetKey, loadedAssetKey, state.weaponKey, state.team, state.wearIndex, state.seed, activeTextureOverrides, compositorRef]);

  // Recompose on recipe input changes; the previous texture stays until the new one is ready.
  useEffect(() => {
    if (!canCompose) return;
    const fullDimensions = compositeDimensions(data, state.weaponKey);
    const interactiveScale = interactive
      ? Math.min(1, INTERACTIVE_COMPOSE_MAX_DIMENSION / Math.max(fullDimensions.width, fullDimensions.height))
      : 1;
    const dimensions = {
      width: Math.max(1, Math.round(fullDimensions.width * interactiveScale)),
      height: Math.max(1, Math.round(fullDimensions.height * interactiveScale)),
    };

    const overrideFingerprint = textureOverridesFingerprint(activeTextureOverrides);
    const requestKey = `${data.kind}|${selectedKit.id}|${state.weaponKey}|${state.team}|${state.wearIndex}|${state.seed}|files:${assetOverrides.revision}|package:${packageGeneration}|definition:${definitionGeneration}|overrides:${overrideFingerprint}|interactive:${interactive ? interactiveKey : '0'}`;
    if (requestKey === lastRequestKeyRef.current) {
      // A consumer that activates after the texture was accepted (opening Transform
      // from Parts) replays the retained result instead of recomposing.
      const retained = lastResultRef.current;
      if (retained) onVisibleResult(retained, { interactive });
      // A cancelled request may also have raised the badge on its way out.
      setComposing(false);
      return;
    }

    let cancelled = false;
    let badgeTimer = 0;
    let cancelPendingIdle: (() => void) | null = null;

    const cacheResult = (key: string, result: ComposeResult, comp: Compositor) => {
      const cache = composeCacheRef.current;
      const old = cache.get(key);
      if (old && old !== result) comp.releaseResult(old);
      cache.delete(key);
      cache.set(key, result);
      // Sized for 2048 px composites (16 MiB each); the count limit usually binds first.
      const byteBudget = composeCacheLimit() * 2048 * 2048 * 4;
      let bytes = [...cache.values()].reduce((sum, entry) => sum + entry.target.width * entry.target.height * 4, 0);
      while (cache.size > composeCacheLimit() || bytes > byteBudget) {
        const victim = [...cache.keys()].find((candidate) => candidate !== lastComposeKeyRef.current && candidate !== key);
        if (!victim) break;
        const evicted = cache.get(victim);
        cache.delete(victim);
        if (evicted) {
          bytes -= evicted.target.width * evicted.target.height * 4;
          comp.releaseResult(evicted);
        }
      }
    };

    const likelyVariant = (): { team: ControlsState['team']; wear: number } | null => {
      if (interactive || Object.keys(activeTextureOverrides).length || !allowSpeculativeCompose()) return null;
      // A team toggle is the likeliest next interaction; otherwise warm the adjacent wear.
      if (selectedKit.hasTeamTextures) {
        return { team: state.team === 'red' ? 'blu' : 'red', wear: state.wearIndex };
      }
      if (!selectedKit.perWear) return null;
      const wearCount = data.manifest.wearLevels.length;
      const adjacentWear = state.wearIndex + 1 < wearCount ? state.wearIndex + 1 : state.wearIndex - 1;
      return adjacentWear >= 0 ? { team: state.team, wear: adjacentWear } : null;
    };

    // Keep speculative work off the first-paint path. The timeout lets browsers
    // without requestIdleCallback progress; the idle wait stops warmups competing with input.
    const waitForIdle = () => new Promise<void>((resolve) => {
      const cancelRequest = requestIdle(() => resolve(), {
        timeoutMs: IDLE_TIMEOUT_MS,
        fallbackDelayMs: IDLE_FALLBACK_DELAY_MS,
        minRemainingMs: IDLE_BUDGET_MS,
      });
      // A cancelled wait still resolves, so the warmup chain that awaits it can unwind.
      cancelPendingIdle = () => {
        cancelRequest();
        resolve();
      };
    });

    const timer = window.setTimeout(async () => {
      const comp = compositorRef.current;
      const viewer = viewerRef.current;
      if (cancelled || !comp || !viewer) return;
      let sourceRecipe: RecipeNode | null;
      try {
        sourceRecipe = interactiveRecipe
          ?? await resolveRecipe(selectedKit, state.weaponKey, state.team, state.wearIndex);
      } catch (cause) {
        console.error('[warpaint-viewer] recipe resolution failed:', cause);
        if (!cancelled) {
          if (!firstPaintLoggedRef.current && !isCustomKitId(selectedKit.id)) {
            setError(`Failed to load initial warpaint recipe: ${String(cause)}`);
          } else {
            onLoadProblem('Could not load the warpaint recipe. Check your connection and try again.');
          }
          setComposing(false);
        }
        return;
      }
      if (cancelled) return;
      if (!sourceRecipe) {
        console.warn(`[warpaint-viewer] no recipe for ${requestKey}`);
        if (!firstPaintLoggedRef.current && !isCustomKitId(selectedKit.id)) {
          setError('The initial warpaint recipe is missing.');
        }
        setComposing(false);
        return;
      }
      const recipe = applyTextureOverrides(sourceRecipe, activeTextureOverrides);
      const composeKey = `${data.kind}|${selectedKit.id}|${state.weaponKey}|${state.team}|${state.wearIndex}|${state.seed}|files:${assetOverrides.revision}|package:${packageGeneration}|recipe:${recipeFingerprint(recipe)}|interactive:${interactive ? interactiveKey : '0'}`;

      const cached = composeCacheRef.current.get(composeKey);
      if (cached) {
        composeCacheRef.current.delete(composeKey);
        composeCacheRef.current.set(composeKey, cached);
        viewer.setMap(cached.texture);
        if (import.meta.env.VITE_PERF_MARKS) performance.mark('wpv:paint-cached');
        onVisibleResult(cached, { interactive: false });
        if (uncachedResultRef.current) {
          comp.releaseResult(uncachedResultRef.current);
          uncachedResultRef.current = null;
        }
        setVisibleDefinitionGeneration(definitionGeneration);
        lastResultRef.current = cached;
        lastComposeKeyRef.current = composeKey;
        lastRequestKeyRef.current = requestKey;
        setComposing(false);
        return;
      }

      // Show the badge only for cold or network-bound requests; warm composes finish silently.
      badgeTimer = window.setTimeout(() => setComposing(true), COMPOSE_BADGE_DELAY_MS);
      const transientErrorsBefore = transientTextureErrorCountRef.current;
      try {
        // Load only the textures this seed selects; do not block first paint on every alternative.
        if (!firstPaintLoggedRef.current) advanceBoot(70, 'Composing initial warpaint…');
        // The wear category selects a whole recipe, with no crossfade.
        const result = await comp.composeLatest('visible-paint', recipe, state.seed, dimensions, () => cancelled);
        if (!result) return;
        if (cancelled) {
          comp.releaseResult(result);
          return;
        }
        const hadTransientTextureError = transientTextureErrorCountRef.current !== transientErrorsBefore;
        viewer.setMap(result.texture);
        if (import.meta.env.VITE_PERF_MARKS) {
          performance.mark('wpv:paint-final');
          (window as unknown as { __perfPaint?: unknown }).__perfPaint = { renderer: viewer.renderer, target: result.target };
        }
        onVisibleResult(result, { interactive });
        // Pointer previews and degraded transient-error renders stay out of the cache so retry recomposes fresh.
        const cacheable = !interactive && !hadTransientTextureError;
        const priorUncached = uncachedResultRef.current;
        uncachedResultRef.current = cacheable ? null : result;
        if (priorUncached && priorUncached !== result) comp.releaseResult(priorUncached);
        setVisibleDefinitionGeneration(definitionGeneration);
        if (cacheable) cacheResult(composeKey, result, comp);
        lastResultRef.current = result;
        lastComposeKeyRef.current = hadTransientTextureError ? '' : composeKey;
        lastRequestKeyRef.current = hadTransientTextureError ? '' : requestKey;
        if (hadTransientTextureError) {
          onLoadProblem('Some warpaint textures failed to load. Click Retry to try again.');
        } else {
          onLoadRecovered();
        }
        if (!firstPaintLoggedRef.current) {
          firstPaintLoggedRef.current = true;
          advanceBoot(100, 'Ready');
        }

        // Warm at most one likely variant once the paint is visible, during idle time.
        // allowSpeculativeCompose skips hidden tabs, data-saver connections and low-end devices.
        void (async () => {
          const stale = () => cancelled || compositorRef.current !== comp || !allowSpeculativeCompose();
          const variant = likelyVariant();
          if (!variant || cancelled || compositorRef.current !== comp) return;
          await waitForIdle();
          if (stale()) return;
          const variantRecipe = await resolveRecipe(selectedKit, state.weaponKey, variant.team, variant.wear);
          if (!variantRecipe || cancelled) return;
          const key = `${data.kind}|${selectedKit.id}|${state.weaponKey}|${variant.team}|${variant.wear}|${state.seed}|files:${assetOverrides.revision}|package:${packageGeneration}|recipe:${recipeFingerprint(variantRecipe)}|interactive:0`;
          if (composeCacheRef.current.has(key)) return;
          await comp.preload(variantRecipe, dimensions, waitForIdle, stale);
          if (stale()) return;
          await waitForIdle();
          if (stale()) return;
          const warmed = await comp.composeLatest('speculative-paint', variantRecipe, state.seed, dimensions, stale);
          if (!warmed) return;
          if (stale()) {
            comp.releaseResult(warmed);
            return;
          }
          cacheResult(key, warmed, comp);
        })().catch((cause: unknown) => {
          if (!cancelled) console.warn('[warpaint-viewer] speculative compose failed:', cause);
        });
      } catch (e) {
        console.error('[warpaint-viewer] compose failed:', e);
        // A built-in paint failing means shipped data is broken, so show the fatal screen.
        // An imported paint is user input: keep the previous paint and let the drawer report it.
        if (!firstPaintLoggedRef.current && !isCustomKitId(selectedKit.id)) {
          setError(`Failed to prepare initial warpaint: ${String(e)}`);
        } else if (!cancelled && !isCustomKitId(selectedKit.id)) {
          onLoadProblem('Could not compose the warpaint. Check your connection and try again.');
        }
      } finally {
        window.clearTimeout(badgeTimer);
        if (!cancelled) setComposing(false);
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearTimeout(badgeTimer);
      cancelPendingIdle?.();
    };
  }, [canCompose, interactive, interactiveRecipe, interactiveKey, onVisibleResult, contextRestores, data, selectedKit, resolveRecipe, selectedAssetKey, state.weaponKey, state.team, state.wearIndex, state.seed, assetOverrides, packageGeneration, definitionGeneration, retryToken, activeTextureOverrides, advanceBoot, compositorRef, viewerRef, transientTextureErrorCountRef, setError, onLoadProblem, onLoadRecovered, lastResultRef, uncachedResultRef, composeCacheRef, lastComposeKeyRef, lastRequestKeyRef, firstPaintLoggedRef]);

  return { composing, visibleDefinitionGeneration };
}
