import { useEffect } from 'react';
import { useStableCallback } from '../../hooks/useStableCallback';
import type { PickedTexture, TextureLink } from '../../workbench/textureLink';
import type { WarpaintAssetState } from '../../workbench/types';

const POLL_MS = 500;
const MISSING = 'missing';

/** Reloads linked textures when their files are saved, also while the viewer is visible but not focused. */
export function useLinkedTextures({ assetsRef, isImporting, onChanged, onMissing }: {
  assetsRef: { current: Record<string, WarpaintAssetState> };
  isImporting: (ref: string) => boolean;
  onChanged: (ref: string, picked: PickedTexture) => Promise<unknown>;
  onMissing: (ref: string, fileName: string) => void;
}) {
  const importing = useStableCallback(isImporting);
  const changed = useStableCallback(onChanged);
  const missing = useStableCallback(onMissing);

  useEffect(() => {
    let stopped = false;
    let polling = false;
    let timer = 0;
    const seen = new WeakMap<TextureLink, string>();
    // A successful reload replaces the link, so this only holds files that failed or went missing.
    const handled = new WeakMap<TextureLink, string>();

    const poll = async () => {
      polling = true;
      let readingMs = 0;
      for (const [ref, asset] of document.hidden ? [] : Object.entries(assetsRef.current)) {
        const link = asset.color?.link;
        if (!link) continue;
        const started = performance.now();
        const read = await link.read().catch(() => null);
        readingMs += performance.now() - started;
        if (stopped) return;
        const stamp = read?.stamp ?? MISSING;
        if (stamp === (handled.get(link) ?? link.stamp)) continue;
        // Editors write in steps or swap the file, so wait until two polls agree.
        if (seen.get(link) !== stamp) {
          seen.set(link, stamp);
          continue;
        }
        // The slot was given another file, or is about to be.
        if (importing(ref) || assetsRef.current[ref]?.color?.link !== link) continue;
        handled.set(link, stamp);
        if (read) await changed(ref, { file: read.file, link: { ...link, stamp } });
        else missing(ref, link.name);
        if (stopped) return;
      }
      polling = false;
      timer = window.setTimeout(() => void poll(), Math.max(POLL_MS, readingMs * 10)); // at most a tenth of the time spent reading
    };
    // Browsers slow a hidden page's timers down to once a minute, so coming back to the viewer checks at once.
    const onVisible = () => {
      if (document.hidden || polling) return;
      window.clearTimeout(timer);
      void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [assetsRef, importing, changed, missing]);
}
