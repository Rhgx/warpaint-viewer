/**
 * Fetches the game-data snapshots the definition builder splices into: byte-for-byte copies of
 * a TF2 install's files, emitted by tools/extract/warpaints.mjs. They are large, so nothing is
 * requested until a pack is built. A pack built from a stale snapshot shadows a newer game copy
 * and hides what Valve added since, so players on a newer build can supply their own files.
 */

const DATA_ROOT = `${import.meta.env.BASE_URL}data`;

async function fetchBytes(url: string, description: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`The ${description} could not be loaded (${response.status}). Supply your own file instead.`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

const cache = new Map<string, Promise<Uint8Array>>();

function loadOnce(url: string, description: string): Promise<Uint8Array> {
  const cached = cache.get(url);
  if (cached) return cached;
  const promise = fetchBytes(url, description).catch((cause: unknown) => {
    cache.delete(url);
    throw cause;
  });
  cache.set(url, promise);
  return promise;
}

/** The shipped proto_defs container, fetched once per session. */
export function loadSnapshotContainer(): Promise<Uint8Array> {
  return loadOnce(`${DATA_ROOT}/protodefs-full.bin`, 'base war paint definitions');
}

/**
 * Every language TF2 ships a paint-name file for. A pack with only English leaves the paint
 * unnamed elsewhere, and the files are small.
 */
const SNAPSHOT_LANGUAGES = [
  'brazilian', 'bulgarian', 'czech', 'danish', 'dutch', 'english', 'finnish', 'french',
  'german', 'greek', 'hungarian', 'italian', 'korean', 'koreana', 'latam', 'norwegian',
  'polish', 'portuguese', 'romanian', 'russian', 'schinese', 'spanish', 'swedish',
  'tchinese', 'thai', 'turkish', 'ukrainian',
] as const;

export async function loadSnapshotLocalizations(): Promise<Map<string, Uint8Array>> {
  const loaded = new Map<string, Uint8Array>();
  const results = await Promise.allSettled(
    SNAPSHOT_LANGUAGES.map(async (language) => (
      [language, await loadOnce(`${DATA_ROOT}/protodefs-loc/${language}.txt`, `${language} name list`)] as const
    )),
  );
  for (const result of results) {
    if (result.status === 'fulfilled') loaded.set(result.value[0], result.value[1]);
  }
  return loaded;
}
