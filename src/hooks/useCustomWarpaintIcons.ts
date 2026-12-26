import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Compositor } from '../compositor/compositor';
import type { RecipeNode } from '../compositor/types';
import type { PaintkitEntry, Team, WeaponEntry } from '../data/types';
import { TF2_ITEM_PANEL_FOV, weaponIconView } from '../viewer/presets';
import { PAINTKIT_ICON_LIGHTING_ID } from '../viewer/lighting/lightingPresetIds';
import type { Viewer } from '../viewer/Viewer';
import { requestIdle } from './idle';

const ICON_RENDER_IDLE_TIMEOUT_MS = 750;
const ICON_RENDER_IDLE_BUDGET_MS = 12;
const ICON_RENDER_FALLBACK_DELAY_MS = 50;

interface Options {
  enabled: boolean;
  generation: number;
  packageGeneration: number;
  kits: readonly PaintkitEntry[];
  paintTool: WeaponEntry | undefined;
  modelUrl: string | null;
  compositorRef: RefObject<Compositor | null>;
  getRecipe: (kitId: number, weaponKey: string, team: Team, wearIndex: number) => Promise<RecipeNode | null>;
  resolveTexture: (ref: string) => string | Promise<string>;
  visibleKitIds: readonly number[];
}

/** Renders imported paints on TF2's paint-tool model; the definition thumbnail shows until it lands. */
export function useCustomWarpaintIcons({
  enabled,
  generation,
  packageGeneration,
  kits,
  paintTool,
  modelUrl,
  compositorRef,
  getRecipe,
  resolveTexture,
  visibleKitIds,
}: Options): Record<number, string> {
  const [icons, setIcons] = useState<Record<number, string>>({});
  const visibleKitIdsRef = useRef(new Set<number>());
  const scheduleRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    visibleKitIdsRef.current = new Set(visibleKitIds);
  }, [visibleKitIds]);

  useEffect(() => {
    if (!enabled || !paintTool || !modelUrl) return;
    const renderable = kits.filter((kit) => kit.weapons.includes('paintkit_tool'));
    if (renderable.length === 0) return;

    let cancelled = false;
    let processing = false;
    let viewer: Viewer | null = null;
    let host: HTMLDivElement | null = null;
    /** Cancels the queued idle render, or null while none is queued. */
    let cancelIdle: (() => void) | null = null;
    const createdUrls: string[] = [];
    const attemptedIds = new Set<number>();

    const releaseViewer = () => {
      viewer?.dispose();
      viewer = null;
      host?.remove();
      host = null;
    };

    const ensureViewer = async (): Promise<Viewer | null> => {
      if (viewer) return viewer;
      const { Viewer: ViewerCls } = await import('../viewer/Viewer');
      if (cancelled) return null;

      host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, {
        position: 'fixed',
        left: '-10000px',
        top: '0',
        width: '128px',
        height: '128px',
        pointerEvents: 'none',
      });
      const canvas = document.createElement('canvas');
      canvas.style.width = '128px';
      canvas.style.height = '128px';
      host.append(canvas);
      document.body.append(host);

      try {
        const created = new ViewerCls(canvas);
        viewer = created;
        created.setFov(TF2_ITEM_PANEL_FOV);
        // Wait for every load, even after one fails: textures that arrive after dispose() would leak.
        const loads = await Promise.allSettled([
          created.ready(),
          created.loadModel(modelUrl, weaponIconView(paintTool, true)),
          created.applyMaterialParams(paintTool.material, resolveTexture),
        ]);
        if (cancelled) {
          // Frees textures that started loading after the cleanup disposed this viewer.
          created.dispose();
          return null;
        }
        const failed = loads.find((load) => load.status === 'rejected');
        if (failed) throw failed.reason;
        created.setLighting(PAINTKIT_ICON_LIGHTING_ID);
        return created;
      } catch (error) {
        releaseViewer();
        throw error;
      }
    };

    const renderVisible = async () => {
      const visible = visibleKitIdsRef.current;
      const pending = renderable.filter((kit) => visible.has(kit.id) && !attemptedIds.has(kit.id));
      if (pending.length === 0) return;

      processing = true;
      let setupFailed = false;
      try {
        const compositor = compositorRef.current;
        if (!compositor) return;
        const iconViewer = await ensureViewer().catch((error: unknown) => {
          setupFailed = true;
          throw error;
        });
        if (!iconViewer || cancelled) return;
        for (const kit of pending) {
          if (cancelled || !visibleKitIdsRef.current.has(kit.id)) continue;
          attemptedIds.add(kit.id);
          const recipe = await getRecipe(kit.id, 'paintkit_tool', 'red', 0);
          if (!recipe || cancelled) continue;
          if (!visibleKitIdsRef.current.has(kit.id)) {
            attemptedIds.delete(kit.id);
            continue;
          }
          const result = await compositor.compose(recipe, '1', { width: 512, height: 512 });
          let iconTexture: ReturnType<Compositor['toTransferTexture']> | null = null;
          try {
            if (cancelled || !visibleKitIdsRef.current.has(kit.id)) {
              attemptedIds.delete(kit.id);
              continue;
            }
            // The icon Viewer has its own WebGL context, so copy the bytes into a transferable texture.
            // Alpha must stay untouched: TF2 reads it as the phong mask.
            iconTexture = compositor.toTransferTexture(result.target);
            iconViewer.setMap(iconTexture);
            const blob = await iconViewer.captureScreenshot(1);
            if (cancelled || !visibleKitIdsRef.current.has(kit.id)) {
              attemptedIds.delete(kit.id);
              continue;
            }
            const url = URL.createObjectURL(blob);
            createdUrls.push(url);
            setIcons((current) => ({ ...current, [kit.id]: url }));
          } finally {
            iconViewer.setMap(null);
            iconTexture?.dispose();
            compositor.releaseResult(result);
          }
        }
      } catch (error) {
        // A thumbnail must never fail a valid import; abort quietly if it was replaced mid-render.
        if (!cancelled) console.warn('[warpaint-viewer] could not render imported war paint icon', error);
      } finally {
        processing = false;
        // A failed setup waits for the next change of visible kits, so a broken one cannot retry forever.
        if (!cancelled && (!setupFailed || visibleKitIdsRef.current !== visible)) schedule();
      }
    };

    const schedule = () => {
      if (cancelled || processing || cancelIdle) return;
      cancelIdle = requestIdle(() => {
        cancelIdle = null;
        void renderVisible();
      }, {
        timeoutMs: ICON_RENDER_IDLE_TIMEOUT_MS,
        fallbackDelayMs: ICON_RENDER_FALLBACK_DELAY_MS,
        minRemainingMs: ICON_RENDER_IDLE_BUDGET_MS,
      });
    };

    scheduleRef.current = schedule;
    schedule();
    return () => {
      cancelled = true;
      cancelIdle?.();
      releaseViewer();
      for (const url of createdUrls) URL.revokeObjectURL(url);
      scheduleRef.current = null;
      // The icons point at the URLs revoked above, so clear them too.
      setIcons({});
    };
  }, [compositorRef, enabled, generation, getRecipe, kits, modelUrl, packageGeneration, paintTool, resolveTexture]);

  useEffect(() => {
    scheduleRef.current?.();
  }, [visibleKitIds]);

  return icons;
}
