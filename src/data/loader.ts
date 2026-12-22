import type {
  Grade, Manifest, OperationTemplateData, OperationTemplateFile, OperationTemplateSlot, PaintkitEntry, Team, TextureDirectory,
} from './types';
import type { RecipeNode } from '../compositor/types';
import { mockManifest, mockRecipe } from '../dev/mock/data';
import { mockTextures } from '../dev/mock/textures';

export interface DataSource {
  readonly kind: 'real' | 'mock';
  readonly manifest: Manifest;
  // Resolve a texture ref (path or mock key or data: URL) to a loadable URL.
  resolveTexture: (ref: string) => string;
  // Load and parse a recipe stage tree; null if none exists for this combo.
  getRecipe(kit: PaintkitEntry, weaponKey: string, team: Team, wearIndex: number): Promise<RecipeNode | null>;
  // Absolute URL of a weapon GLB, or null when the stage should remain empty.
  getModelUrl(weaponKey: string): string | null;
  // Absolute URL for a manifest-relative asset (icons, etc.), or null when unavailable.
  getAssetUrl(rel: string): string | null;
}

const DATA_ROOT = `${import.meta.env.BASE_URL}data`;
// Production serves textures/ from Cloudflare Pages: GitHub Pages caps a site
// at 1 GB. Unset (local dev, forks), they load from DATA_ROOT like the rest.
const TEXTURE_ROOT = import.meta.env.VITE_TEXTURE_URL?.replace(/\/+$/, '') || DATA_ROOT;
const RECIPE_BUNDLE_CACHE_LIMIT = 8;
const FETCH_RETRY_DELAYS_MS = [250, 750] as const;

async function fetchWithRetry(url: string): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= FETCH_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok || (response.status >= 400 && response.status < 500)) return response;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (cause) {
      lastError = cause;
    }
    const delay = FETCH_RETRY_DELAYS_MS[attempt];
    if (delay !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function joinData(rel: string): string {
  if (rel.startsWith('data:') || rel.startsWith('http')) return rel;
  rel = rel.replace(/^\/+/, '');
  return `${rel.startsWith('textures/') ? TEXTURE_ROOT : DATA_ROOT}/${rel}`;
}

/**
 * Where a shipped texture's packed DXT parts live, without the part suffix; null when it has none. Undefined
 * without the texture host, the only place that has them (see tools/build/game-textures.mjs).
 */
export const gameTextureUrl = TEXTURE_ROOT === DATA_ROOT ? undefined : (url: string): string | null => {
  const full = `${TEXTURE_ROOT}/textures/`;
  return url.startsWith(full) ? `${TEXTURE_ROOT}/textures-dxt/${url.slice(full.length).replace(/\.webp$/, '')}` : null;
};

/**
 * A shipped texture's pre-shrunk copy, or null when there is none. Only the texture host has them:
 * deploy-textures.yml makes them with tools/build/small-textures.mjs.
 */
export function smallTextureUrl(url: string, size: number): string | null {
  const full = `${TEXTURE_ROOT}/textures/`;
  if (TEXTURE_ROOT === DATA_ROOT || !url.startsWith(full) || (size !== 512 && size !== 1024)) return null;
  return `${TEXTURE_ROOT}/textures-${size}/${url.slice(full.length)}`;
}

// One per-kit recipe file: every variant's stage tree, deduplicated, plus a
// lookup from variant key ("<weaponKey>_<team>[_w<n>]") to a `trees` index.
interface RecipeBundle {
  trees: RecipeNode[];
  variants: Record<string, number>;
}

class RealDataSource implements DataSource {
  readonly kind = 'real' as const;
  private bundleCache = new Map<number, Promise<RecipeBundle | null>>();
  readonly manifest: Manifest;
  constructor(manifest: Manifest) {
    this.manifest = manifest;
  }

  resolveTexture = (ref: string) => joinData(ref);

  getModelUrl(weaponKey: string): string | null {
    const w = this.manifest.weapons.find((x) => x.key === weaponKey);
    return w ? joinData(w.model) : null;
  }

  getAssetUrl(rel: string): string | null {
    return joinData(rel);
  }

  private fetchBundle(kitId: number): Promise<RecipeBundle | null> {
    const cached = this.bundleCache.get(kitId);
    if (cached) {
      this.bundleCache.delete(kitId);
      this.bundleCache.set(kitId, cached);
      return cached;
    }

    const p = (async (): Promise<RecipeBundle | null> => {
      const res = await fetchWithRetry(`${DATA_ROOT}/recipes/${kitId}.json`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Failed to load warpaint recipe (${res.status}).`);
      return (await res.json()) as RecipeBundle;
    })();
    p.then(
      (bundle) => {
        if (!bundle && this.bundleCache.get(kitId) === p) this.bundleCache.delete(kitId);
      },
      () => {
        if (this.bundleCache.get(kitId) === p) this.bundleCache.delete(kitId);
      },
    );
    this.bundleCache.set(kitId, p);
    while (this.bundleCache.size > RECIPE_BUNDLE_CACHE_LIMIT) {
      const oldestKitId = this.bundleCache.keys().next().value;
      if (oldestKitId === undefined) break;
      this.bundleCache.delete(oldestKitId);
    }
    return p;
  }

  async getRecipe(kit: PaintkitEntry, weaponKey: string, team: Team, wearIndex: number): Promise<RecipeNode | null> {
    const bundle = await this.fetchBundle(kit.id);
    if (!bundle) return null;

    const wearSuffix = kit.perWear ? `_w${wearIndex}` : '';
    let key = `${weaponKey}_${team}${wearSuffix}`;
    // Team fallback: blu falls back to red when the bundle has no blu variant
    // (no team textures, or blu identical to red).
    if (!(key in bundle.variants) && team === 'blu') {
      key = `${weaponKey}_red${wearSuffix}`;
    }
    const idx = bundle.variants[key];
    return idx === undefined ? null : (bundle.trees[idx] ?? null);
  }
}

class MockDataSource implements DataSource {
  readonly kind = 'mock' as const;
  readonly manifest = mockManifest;
  private textures = mockTextures();

  resolveTexture = (ref: string) => {
    if (ref.startsWith('data:')) return ref;
    const url = this.textures[ref];
    if (!url) throw new Error(`mock texture not found: ${ref}`);
    return url;
  };

  getModelUrl(): string | null {
    return null;
  }

  getAssetUrl(): string | null {
    return null;
  }

  async getRecipe(kit: PaintkitEntry, _weaponKey: string, team: Team): Promise<RecipeNode | null> {
    const effectiveTeam: Team = kit.hasTeamTextures ? team : 'red';
    return mockRecipe(kit.id, effectiveTeam);
  }
}

// Rarity grade per paint name, generated by tools/extract/grades.mjs. Best-effort: a missing
// file leaves every kit's grade undefined.
async function loadGrades(): Promise<Record<string, Grade>> {
  try {
    const res = await fetch(`${DATA_ROOT}/grades.json`);
    if (!res.ok) return {};
    return (await res.json()) as Record<string, Grade>;
  } catch {
    return {};
  }
}

let textureDirectory: Promise<TextureDirectory> | null = null;

// Only fetched once the Settings toggle that shows it is on. A failed fetch is
// forgotten so the next attempt can retry.
export function loadTextureDirectory(): Promise<TextureDirectory> {
  if (!textureDirectory) {
    textureDirectory = fetch(`${DATA_ROOT}/texture-directory.json`).then((res) => {
      if (!res.ok) throw new Error(`texture-directory.json ${res.status}`);
      return res.json() as Promise<TextureDirectory>;
    });
    textureDirectory.catch(() => { textureDirectory = null; });
  }
  return textureDirectory;
}

let operationTemplates: Promise<OperationTemplateData> | null = null;
// The settled value, so a late-mounting component renders on its first frame.
let loadedOperationTemplates: OperationTemplateData | null = null;

export function peekOperationTemplates(): OperationTemplateData | null {
  return loadedOperationTemplates;
}

// Cached like loadTextureDirectory, and fetched in mock mode too. Weapon slots are stored as
// indexes into one shared table, expanded here so callers get slot objects.
export function loadOperationTemplates(): Promise<OperationTemplateData> {
  if (!operationTemplates) {
    operationTemplates = fetch(`${DATA_ROOT}/operation-templates.json`).then(async (res) => {
      if (!res.ok) throw new Error(`operation-templates.json ${res.status}`);
      const file = await res.json() as OperationTemplateFile;
      const slotFor = (index: number): OperationTemplateSlot => {
        const slot = file.slots[index];
        if (!slot) throw new Error(`operation-templates.json has no weapon slot ${index}`);
        return slot;
      };
      return {
        usage: file.usage,
        names: file.names,
        templates: file.templates.map((template) => ({
          ...template,
          items: Object.fromEntries(Object.entries(template.items).map(
            ([field, index]): [string, OperationTemplateSlot] => [field, slotFor(index)],
          )),
        })),
      };
    });
    operationTemplates.then(
      (loaded) => { loadedOperationTemplates = loaded; },
      () => { operationTemplates = null; },
    );
  }
  return operationTemplates;
}

let itemDefinitionMap: Promise<Record<string, string>> | null = null;
let baseProtoDefs: Promise<Uint8Array> | null = null;

// Both definition hooks read these two files, so a session that uses both
// fetches each once. A failed fetch is forgotten so the next attempt can retry.
export function loadItemDefinitionMap(url: string | null): Promise<Record<string, string>> {
  if (!itemDefinitionMap) {
    itemDefinitionMap = (async () => {
      if (!url) throw new Error('This data source has no item definition map.');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load the item definition map (${res.status}).`);
      return (await res.json()) as Record<string, string>;
    })();
    itemDefinitionMap.catch(() => { itemDefinitionMap = null; });
  }
  return itemDefinitionMap;
}

export function loadBaseProtoDefs(url: string | null): Promise<Uint8Array> {
  if (!baseProtoDefs) {
    baseProtoDefs = (async () => {
      if (!url) throw new Error('This data source has no base war paint definitions.');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load the base war paint definitions (${res.status}).`);
      return new Uint8Array(await res.arrayBuffer());
    })();
    baseProtoDefs.catch(() => { baseProtoDefs = null; });
  }
  return baseProtoDefs;
}

function applyGrades(manifest: Manifest, grades: Record<string, Grade>): Manifest {
  if (!Object.keys(grades).length) return manifest;
  return {
    ...manifest,
    paintkits: manifest.paintkits.map((kit) => {
      const grade = grades[kit.name];
      return grade ? { ...kit, grade } : kit;
    }),
  };
}

// The normal app is real-data only. Mock mode remains an explicit developer
// harness for compositor tests and is never selected as a startup fallback.
export async function loadDataSource(): Promise<DataSource> {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('data') ?? (params.get('mock') === '1' ? 'mock' : null);

  if (mode === 'mock') return new MockDataSource();

  const [res, grades] = await Promise.all([fetch(`${DATA_ROOT}/manifest.json`), loadGrades()]);
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  const manifest = applyGrades((await res.json()) as Manifest, grades);
  if (!manifest.paintkits?.length) throw new Error('empty manifest');
  return new RealDataSource(manifest);
}
