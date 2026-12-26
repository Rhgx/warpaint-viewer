import * as THREE from 'three';
import type { TextureResolver } from './types';
import type { TextureMetadata } from '../data/types';
import { defaultFlagsFor } from '../export/plan';
import { TOUCH_ONLY_DEVICE } from '../device';
import { solidTexture } from './constantTextures';
import { unpackGameTexture } from './gameTextures';
import { partsSampled, type TextureRepeat } from './mipRange';

export interface LoadOpts {
  /** Parts of the game's own compressed texture to use (see partsFor); the shipped image stands in where they fail. */
  parts?: string;
  /** Used as a sticker, which clamps when the texture's own flags are unknown, as the export writes it. */
  sticker?: boolean;
}

interface Entry {
  /** The full texture, ready on the GPU; set when the full texture is first requested. */
  promise?: Promise<THREE.Texture>;
  bytes: number; // 0 until the image is decoded
  settled: boolean;
  failed: boolean;
  /** Network or 5xx failure that should be retried instead of sticking for the whole session. */
  transientFailure: boolean;
  // Decoded by this entry alone (THREE.Cache is off), so it is the bitmap's only owner.
  bitmap?: ImageBitmap;
  /** The full file, once something needs it; kept until the full texture is up so smaller copies decode from it. */
  file?: Promise<Blob>;
  /** Downscaled copies for small composites, by size. */
  tiers: Map<number, Promise<THREE.Texture>>;
  tierBitmaps: ImageBitmap[];
}

// Uploads larger than this go up in strips across tasks: one 2048 px texture is
// 16 MiB, and a single call froze low-end machines on every paint switch.
const STREAM_MIN_SIZE = 512;
const STRIP_BYTES = 256 * 1024;
// Upload work allowed per task before yielding, so frames keep coming.
const UPLOAD_BUDGET_MS = 6;

interface UploadJob { work: () => void; done: () => void; fail: (cause: unknown) => void }
/** Pending uploads by priority, lowest first: small copies go up before the full textures. */
const uploadQueues = new Map<number, UploadJob[]>();
let uploadScheduled = false;

function nextUpload(): UploadJob | undefined {
  const priority = Math.min(...[...uploadQueues.keys()]);
  const queue = uploadQueues.get(priority);
  const job = queue?.shift();
  if (queue && !queue.length) uploadQueues.delete(priority);
  return job;
}

function pumpUploads() {
  uploadScheduled = false;
  const start = performance.now();
  // The work runs here, not in a promise continuation, so the budget measures it.
  while (uploadQueues.size && performance.now() - start < UPLOAD_BUDGET_MS) {
    const job = nextUpload()!;
    try {
      job.work();
      job.done();
    } catch (cause) {
      job.fail(cause);
    }
  }
  if (uploadQueues.size) scheduleUploads();
}

function scheduleUploads() {
  if (uploadScheduled) return;
  uploadScheduled = true;
  setTimeout(pumpUploads, 0);
}

/** Run one piece of upload work in a later task, within the shared per-task budget. */
function queueUpload(work: () => void, priority: number): Promise<void> {
  return new Promise((done, fail) => {
    const queue = uploadQueues.get(priority) ?? [];
    queue.push({ work, done, fail });
    uploadQueues.set(priority, queue);
    scheduleUploads();
  });
}

/** Smaller textures upload first, as they finish soonest. */
const uploadPriority = (image: { width: number; height: number }) => Math.max(image.width, image.height);

/**
 * Upload a decoded texture strip by strip into storage allocated up front,
 * with the same sampling, generating mipmaps once the last strip lands.
 */
async function streamTexture(renderer: THREE.WebGLRenderer, source: THREE.Texture, image: ImageBitmap): Promise<THREE.Texture> {
  const target = new THREE.DataTexture(null, image.width, image.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  target.colorSpace = source.colorSpace;
  target.wrapS = source.wrapS;
  target.wrapT = source.wrapT;
  target.magFilter = source.magFilter;
  target.minFilter = source.minFilter;
  target.anisotropy = source.anisotropy;
  target.generateMipmaps = source.generateMipmaps;
  // Storage only; the pixels arrive through the strip copies below.
  target.source.dataReady = false;
  target.needsUpdate = true;
  const priority = uploadPriority(image);
  await queueUpload(() => renderer.initTexture(target), priority);
  const mipmaps = target.generateMipmaps;
  target.generateMipmaps = false;
  const rows = Math.max(1, Math.floor(STRIP_BYTES / (image.width * 4)));
  const strips: Promise<void>[] = [];
  for (let y = 0; y < image.height; y += rows) {
    const last = y + rows >= image.height;
    const region = new THREE.Box2(new THREE.Vector2(0, y), new THREE.Vector2(image.width, Math.min(image.height, y + rows)));
    const position = new THREE.Vector2(0, y);
    strips.push(queueUpload(() => {
      if (last) target.generateMipmaps = mipmaps;
      renderer.copyTextureToTexture(source, target, region, position);
    }, priority));
  }
  await Promise.all(strips);
  return target;
}

const MIB = 1024 * 1024;
const TEXTURE_RETRY_DELAYS_MS = [250, 750] as const;

class TextureFetchError extends Error {
  readonly transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.transient = transient;
  }
}

async function fetchTextureBlob(url: string, retryDelays: readonly number[] = TEXTURE_RETRY_DELAYS_MS): Promise<Blob> {
  const inline = url.startsWith('data:') || url.startsWith('blob:');
  for (let attempt = 0; ; attempt += 1) {
    let error: TextureFetchError;
    try {
      const response = await fetch(url);
      if (response.ok) return await response.blob();
      error = new TextureFetchError(`HTTP ${response.status}`, response.status >= 500 || response.status === 429);
    } catch (cause) {
      error = new TextureFetchError(cause instanceof Error ? cause.message : String(cause), !inline);
    }
    if (!error.transient || attempt >= retryDelays.length) throw error;
    await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
  }
}

// One console warning per ref for the whole session, not one per composite.
const reportedMissing = new Set<string>();

/**
 * LRU byte budget for source textures, sized to leave room for the viewer, the
 * compositor targets and the page. Losing a texture costs a reload; losing the GPU
 * context costs far more, so the tiers are conservative. Phones report no memory
 * and their browsers drop WebGL once a tab grows too large, so touch-only devices
 * are capped at 128 MiB.
 */
export function textureCacheBudgetBytes(maxTextureSize?: number): number {
  // Only soft hints: Safari and test runners leave some of them out.
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const memory = nav?.deviceMemory;
  const cores = nav?.hardwareConcurrency;
  let budgetMiB = 256;

  if (Number.isFinite(memory)) {
    if (memory! <= 2) budgetMiB = 96;
    else if (memory! <= 4) budgetMiB = 160;
    else if (memory! <= 8) budgetMiB = 256;
    else budgetMiB = 384;
  }

  // CPU count is a weaker signal than RAM, but it still spots phones and Chromebooks.
  if (Number.isFinite(cores)) {
    if (cores! <= 2) budgetMiB = Math.min(budgetMiB, 96);
    else if (cores! <= 4) budgetMiB = Math.min(budgetMiB, 160);
    else if (cores! <= 6) budgetMiB = Math.min(budgetMiB, 256);
  }

  // maxTextureSize is not VRAM, but 2048/4096 limits are a useful guardrail
  // for integrated and mobile adapters. Do not reduce 8192+ desktop GPUs.
  if (Number.isFinite(maxTextureSize)) {
    if (maxTextureSize! <= 2048) budgetMiB = Math.min(budgetMiB, 96);
    else if (maxTextureSize! <= 4096) budgetMiB = Math.min(budgetMiB, 160);
  }

  if (TOUCH_ONLY_DEVICE) budgetMiB = Math.min(budgetMiB, 128);

  return budgetMiB * MIB;
}

// Estimated GPU bytes for a decoded texture (RGBA + ~1/3 for mips).
function textureBytes(tex: THREE.Texture): number {
  const img = tex.image as { width?: number; height?: number } | undefined;
  const w = img?.width ?? 0;
  const h = img?.height ?? 0;
  const base = w * h * 4;
  return tex.generateMipmaps ? Math.ceil(base * 1.34) : base;
}

// Loads and caches source textures. All are sampled RAW (NoColorSpace); sRGB decode
// happens in the compositor shader, per input, as the fxc does.
//
// Byte-budgeted LRU. Patterns run up to 2048x2048 (about 22 MB on the GPU with mips),
// so the corpus far exceeds any sane budget. Refs pinned via pin() are never evicted
// while an in-flight compose uses them.
export class TextureCache {
  // Map preserves insertion order; entries are re-inserted on hit, so iteration
  // order is least-recently-used first.
  private cache = new Map<string, Entry>();
  private resolve: TextureResolver;
  private budget: number;
  private pinned = new Map<string, number>();
  private standIns = new WeakSet<THREE.Texture>();
  private metadata: Record<string, TextureMetadata>;
  private metadataResolver: ((ref: string) => Partial<TextureMetadata> | undefined) | undefined;
  private maxAnisotropy: number;
  /** Streams large uploads when present; without one, textures upload on first use. */
  private renderer: THREE.WebGLRenderer | null;
  private onTransientError: ((ref: string, cause: unknown) => void) | undefined;
  private smallUrl: ((url: string, size: number) => string | null) | undefined;
  private gameUrl: ((url: string) => string | null) | undefined;

  constructor(resolve: TextureResolver, budgetBytes: number, metadata: Record<string, TextureMetadata> = {}, metadataResolver?: (ref: string) => Partial<TextureMetadata> | undefined, maxAnisotropy = 1, renderer: THREE.WebGLRenderer | null = null, onTransientError?: (ref: string, cause: unknown) => void, smallUrl?: (url: string, size: number) => string | null, gameUrl?: (url: string) => string | null) {
    this.renderer = renderer;
    this.resolve = resolve;
    this.budget = budgetBytes;
    this.metadata = metadata;
    this.metadataResolver = metadataResolver;
    // Cap anisotropy at 8, and never above what the renderer supports.
    this.maxAnisotropy = Math.max(1, Math.min(8, maxAnisotropy));
    this.onTransientError = onTransientError;
    this.smallUrl = smallUrl;
    // Phones rarely read DXT; without it every texture loads as its shipped image.
    this.gameUrl = gameUrl && renderer?.extensions.has('WEBGL_compressed_texture_s3tc') ? gameUrl : undefined;
  }

  keyFor(ref: string, opts: LoadOpts = {}): string {
    return `${ref}${opts.parts ? `@${opts.parts}` : ''}${opts.sticker ? '#sticker' : ''}`;
  }

  /** How the game samples a texture: an imported file's own flags, else those of the stock texture. */
  samplingFor(ref: string, sticker = false): Partial<TextureMetadata> {
    const stock = this.metadata[ref];
    const imported = this.metadataResolver?.(ref);
    if (!stock && !imported) return (sticker ? defaultFlagsFor('sticker') : undefined) ?? {};
    return { ...stock, ...imported };
  }

  /** Whether this is the white square drawn for a texture that could not load. */
  isStandIn(texture: THREE.Texture): boolean {
    return this.standIns.has(texture);
  }

  /**
   * The parts of the game's compressed texture a compose at this size samples, or undefined without a host
   * or GPU support for them. Where an imported texture turns out to replace it, load() uses that instead.
   */
  partsFor(ref: string, repeat: TextureRepeat, width: number, height: number): string | undefined {
    const texture = this.metadata[ref];
    return this.gameUrl && texture ? partsSampled(texture, repeat, width, height) : undefined;
  }

  // Pin a set of cache keys for the duration of a compose; returns unpin.
  pin(keys: string[]): () => void {
    for (const k of keys) {
      this.dropTransientFailure(k);
      this.pinned.set(k, (this.pinned.get(k) ?? 0) + 1);
    }
    return () => {
      for (const k of keys) {
        const count = this.pinned.get(k) ?? 0;
        if (count <= 1) this.pinned.delete(k);
        else this.pinned.set(k, count - 1);
      }
      this.evictIfNeeded();
    };
  }

  /** Forgets a failed download so the next load retries it, unless a compose is already drawing its white stand-in. */
  private dropTransientFailure(key: string) {
    const entry = this.cache.get(key);
    if (!entry?.transientFailure || this.pinned.has(key)) return;
    this.cache.delete(key);
    this.discard(entry, true);
  }

  private evictIfNeeded() {
    // Summed here, as a running total would keep the bytes of loads that finish after their entry was dropped.
    let total = 0;
    for (const entry of this.cache.values()) total += entry.bytes;
    for (const [k, entry] of this.cache) {
      if (total <= this.budget) break;
      // Skip entries still loading a full texture, and ones with nothing decoded yet to free.
      if (this.pinned.has(k) || !entry.bytes || (entry.promise && !entry.settled) || (entry.failed && !entry.transientFailure)) continue;
      this.cache.delete(k);
      total -= entry.bytes;
      this.discard(entry, true);
    }
  }

  // Frees the GPU upload, and the decoded bitmap unless an in-flight compose may still
  // draw or re-upload it. Callers pin before loading, so an unpinned entry has no users.
  private discard(entry: Entry, closeBitmap: boolean) {
    entry.promise?.then((t) => {
      t.dispose();
      if (closeBitmap) entry.bitmap?.close();
    }).catch(() => undefined);
    void Promise.allSettled([...entry.tiers.values()]).then((tiers) => {
      for (const tier of tiers) if (tier.status === 'fulfilled') tier.value.dispose();
      if (closeBitmap) for (const bitmap of entry.tierBitmaps) bitmap.close();
    });
  }

  /** Whether the full texture is already on the GPU, so a compose needs no smaller copies. */
  isReady(ref: string, opts: LoadOpts = {}): boolean {
    return this.cache.get(this.keyFor(ref, opts))?.settled ?? false;
  }

  /**
   * A copy `size` px square: all a small composite needs. It comes from the
   * ready-made small file where there is one, else straight from the full file. It
   * does not start the full texture; once that is up, it is returned instead.
   */
  loadTier(ref: string, size: number, { sticker }: Pick<LoadOpts, 'sticker'> = {}): Promise<THREE.Texture> {
    const entry = this.entryFor(ref, { sticker });
    const renderer = this.renderer;
    if (!renderer || !ref || entry.settled) return this.load(ref, { sticker });
    const existing = entry.tiers.get(size);
    if (existing) return existing;
    const tier = (async () => {
      // Decode from the file, not by resizing the full bitmap: browsers decode files off
      // the main thread but resize bitmaps on it. Square is fine; the compositor samples by UV.
      const decode = (file: Blob) => createImageBitmap(file, {
        resizeWidth: size,
        resizeHeight: size,
        resizeQuality: 'medium',
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      // The small file decodes to the same pixels as shrinking the full one here (see tools/build/small-textures.mjs).
      const url = await this.resolve(ref);
      const smallUrl = entry.file ? null : this.smallUrl?.(url, size);
      const small = await (smallUrl
        ? fetchTextureBlob(smallUrl).then(decode).catch(() => this.fileFor(entry, url).then(decode))
        : this.fileFor(entry, url).then(decode));
      entry.tierBitmaps.push(small);
      const texture = new THREE.Texture(small);
      this.configure(texture, ref, sticker);
      entry.bytes += textureBytes(texture);
      if (Math.max(small.width, small.height) > STREAM_MIN_SIZE) return streamTexture(renderer, texture, small);
      // Small copies upload at once; queueing them behind other work costs far more.
      renderer.initTexture(texture);
      return texture;
    })().catch(() => this.load(ref, { sticker }));
    entry.tiers.set(size, tier);
    return tier;
  }

  // Sampling state for a decoded source. All textures are sampled RAW; see load().
  private configure(tex: THREE.Texture, ref: string, sticker: boolean | undefined) {
    tex.colorSpace = THREE.NoColorSpace;
    // CRITICAL orientation contract: composites are sampled by glTF UVs, with v=0 at
    // the image top. TextureLoader's default flipY=true would mirror the whole
    // composite on the weapon, so every source uploads unflipped.
    tex.flipY = false;
    const meta = this.samplingFor(ref, sticker);
    tex.wrapS = meta.clampS || meta.border ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    tex.wrapT = meta.clampT || meta.border ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    tex.magFilter = meta.pointSample ? THREE.NearestFilter : THREE.LinearFilter;
    tex.generateMipmaps = !(meta.noMip || meta.noLod);
    tex.minFilter = !tex.generateMipmaps
      ? tex.magFilter
      : meta.pointSample ? THREE.NearestMipmapNearestFilter
        // Stickers show between mips: a nearest one can be blurrier at the edge, which tints the paint.
        : meta.trilinear || meta.anisotropic || sticker ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
    if (meta.anisotropic) tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
  }

  /** The cache entry for a source; LRU-touched. */
  private entryFor(ref: string, opts: LoadOpts = {}): Entry {
    const key = this.keyFor(ref, opts);
    this.dropTransientFailure(key);
    const existing = this.cache.get(key);
    if (existing) {
      // LRU touch: move to the end of the Map's insertion order.
      this.cache.delete(key);
      this.cache.set(key, existing);
      return existing;
    }
    const entry: Entry = {
      bytes: 0,
      settled: false,
      failed: false,
      transientFailure: false,
      tiers: new Map(),
      tierBitmaps: [],
    };
    this.cache.set(key, entry);
    return entry;
  }

  private fileFor(entry: Entry, url: string): Promise<Blob> {
    return entry.file ??= fetchTextureBlob(url);
  }

  load(ref: string, opts: LoadOpts = {}): Promise<THREE.Texture> {
    const entry = this.entryFor(ref, opts);
    if (entry.promise) return entry.promise;
    entry.promise = opts.parts
      ? this.loadGameTexture(entry, ref, opts.parts, opts.sticker).catch((cause) => {
        // Expected for a few textures that are not DXT in the game, and for imported ones that replace the game's.
        if (!(cause instanceof TextureFetchError)) console.warn(`[warpaint-viewer] could not use the game texture for ${ref}`, cause);
        return this.loadImage(entry, ref, opts.sticker);
      })
      : this.loadImage(entry, ref, opts.sticker);
    return entry.promise;
  }

  private async loadGameTexture(entry: Entry, ref: string, parts: string, sticker: boolean | undefined): Promise<THREE.Texture> {
    const renderer = this.renderer;
    const base = this.gameUrl?.(await this.resolve(ref));
    if (!renderer || !base) throw new TextureFetchError('No game texture.', false);
    // One attempt each: the shipped image is the retry.
    const files = await Promise.all([...parts].map(async (part) => (await fetchTextureBlob(`${base}.${part}.dxt`, [])).arrayBuffer()));
    const { dxt, levels } = await unpackGameTexture(files);
    const [{ width, height }] = levels;
    const texture = new THREE.CompressedTexture(levels, width, height, dxt === 5 ? THREE.RGBA_S3TC_DXT5_Format : THREE.RGB_S3TC_DXT1_Format);
    this.configure(texture, ref, sticker);
    texture.generateMipmaps = false;
    await queueUpload(() => renderer.initTexture(texture), Math.max(width, height));
    entry.settled = true;
    for (const { data } of levels) entry.bytes += data.byteLength;
    this.evictIfNeeded();
    return texture;
  }

  private async loadImage(entry: Entry, ref: string, sticker: boolean | undefined): Promise<THREE.Texture> {
    try {
      const source = await this.decodeImage(entry, ref, sticker);
      entry.bytes += textureBytes(source);
      const { bitmap } = entry;
      // Large bitmaps stream up in strips; small ones upload whole on first use.
      const texture = this.renderer && bitmap && Math.max(bitmap.width, bitmap.height) > STREAM_MIN_SIZE
        ? await streamTexture(this.renderer, source, bitmap)
        : source;
      entry.settled = true;
      entry.file = undefined;
      this.evictIfNeeded();
      return texture;
    } catch (cause) {
      entry.settled = true;
      entry.failed = true;
      throw cause;
    }
  }

  /**
   * The shipped image, or white where there is none: a texture the import names but never shipped must not
   * sink the composite, and white is the neutral element of multiply chains, so the rest of the paint draws.
   */
  private async decodeImage(entry: Entry, ref: string, sticker: boolean | undefined): Promise<THREE.Texture> {
    // An empty ref is a stage with no texture picked yet: it stays white, with no fetch or warning.
    if (ref) {
      const url = await this.resolve(ref);
      try {
        const file = await this.fileFor(entry, url);
        // Decoded off the main thread and raw (no premultiply, no color management), matching
        // how the textures are sampled. An <img> decodes premultiplied and would re-decode
        // 2048px patterns synchronously on upload: 100-300 ms hitches per paint switch.
        entry.bitmap = await createImageBitmap(file, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        const texture = new THREE.Texture(entry.bitmap);
        this.configure(texture, ref, sticker);
        return texture;
      } catch (cause) {
        if (cause instanceof TextureFetchError && cause.transient) {
          entry.transientFailure = true;
          console.warn(`[warpaint-viewer] failed to load texture, substituting white: ${ref} (${url})`, cause);
          this.onTransientError?.(ref, cause);
        } else if (!reportedMissing.has(ref)) {
          reportedMissing.add(ref);
          console.warn(`[warpaint-viewer] missing texture, substituting white: ${ref} (${url})`);
        }
      }
    }
    entry.failed = true;
    const standIn = solidTexture(255, 255, 255, 255);
    this.standIns.add(standIn);
    return standIn;
  }

  dispose() {
    for (const [k, e] of this.cache) this.discard(e, !this.pinned.has(k));
    this.cache.clear();
    this.pinned.clear();
  }
}
