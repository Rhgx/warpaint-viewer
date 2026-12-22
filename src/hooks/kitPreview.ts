import type { ProtoDefIndex, ProtoDefKitBundle, ProtoDefSource } from '../protodefs/types';

// The source a preview just replaced waits here for the next edit: its worker already holds the
// decoded base, which takes far longer to load than an edit. It is freed once editing pauses.
const IDLE_SOURCE_MS = 60_000;
let idle: { source: ProtoDefSource; timer: ReturnType<typeof setTimeout> } | null = null;

function takeIdleSource(): ProtoDefSource | null {
  if (!idle) return null;
  const { source, timer } = idle;
  clearTimeout(timer);
  idle = null;
  return source;
}

/** Give back a source from openKitPreviewSource; the caller must not use it again. */
export function releaseKitPreviewSource(source: ProtoDefSource): void {
  takeIdleSource()?.dispose();
  idle = { source, timer: setTimeout(() => takeIdleSource()?.dispose(), IDLE_SOURCE_MS) };
}

// Overlays the bundle's operations and items on the stock base, so an edited per-wear operation resolves.
// The caller owns the returned source and must pass it to releaseKitPreviewSource.
export async function openKitPreviewSource(
  bundle: ProtoDefKitBundle,
  baseBytes: Promise<Uint8Array>,
  weaponsByItemDef: Promise<Record<string, string>>,
  builtInIds: number[],
): Promise<{ source: ProtoDefSource; index: ProtoDefIndex }> {
  // The client and JSON exporter stay out of the main chunk, so they load here alongside the base defs.
  const [{ createProtoDefSource }, { serializeProtoDefKitBundlePreview }, base, weapons] = await Promise.all([
    import('../protodefs/client'),
    import('../editor/export/jsonExport'),
    baseBytes,
    weaponsByItemDef,
  ]);
  const source = takeIdleSource() ?? createProtoDefSource();
  try {
    const index = await source.openJsonFragments(base, serializeProtoDefKitBundlePreview(bundle).fragments, {
      weaponsByItemDef: weapons,
      builtInIds,
      computeTeamFlags: false,
    });
    return { source, index };
  } catch (cause) {
    releaseKitPreviewSource(source);
    throw cause;
  }
}
