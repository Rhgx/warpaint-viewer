import { kvGet, parseKV } from '../../tools/lib/kv.mjs';
import type { KvBlock, KvValue } from '../../tools/lib/kv.d.mts';
import type { WeaponMaterial } from '../data/types';
import { texturePublicPath } from '../protodefs/values';
import type { SourcePackage } from './contracts';
import { isSupportedTexturePath, sourcePathExtension, sourceTextureCandidates, sourceTextureIdentity } from './paths';

// Runtime VMT support for imported packages. The stock weapon materials are baked into
// manifest.json by tools/extract/warpaints.mjs, but community packs ship replacement VMTs
// (glow passes, alpha-tested bodies), so the browser maps them here the way the pipeline's
// resolveWeaponMaterials does.

function kvString(value: KvValue | undefined): string | undefined {
  if (typeof value === 'string') return value;
  // A duplicated key keeps its last value, matching Source's own overwrite.
  return Array.isArray(value) ? value.findLast((entry) => typeof entry === 'string') : undefined;
}

function vmtVector(value: KvValue | undefined): number[] | null {
  const raw = kvString(value);
  if (raw == null) return null;
  const numbers = raw.replace(/[[\]{}]/g, ' ').trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
  return numbers.length ? numbers : null;
}

function vmtBool(body: KvBlock, key: string): boolean {
  return (vmtVector(kvGet(body, key))?.[0] ?? 0) !== 0;
}

function vmtNumber(body: KvBlock, key: string, fallback: number): number {
  const value = vmtVector(kvGet(body, key));
  return value ? value[0] : fallback;
}

function vmtColor(body: KvBlock, key: string): [number, number, number] | null;
function vmtColor(body: KvBlock, key: string, fallback: [number, number, number]): [number, number, number];
function vmtColor(body: KvBlock, key: string, fallback: [number, number, number] | null = null): [number, number, number] | null {
  const value = vmtVector(kvGet(body, key));
  if (!value) return fallback;
  if (value.length === 1) return [value[0], value[0], value[0]];
  return value.length >= 3 ? [value[0], value[1], value[2]] : fallback;
}

function hasProxy(body: KvBlock, name: string): boolean {
  return kvGet(kvGet(body, 'proxies'), name) !== undefined;
}

/** Shaders whose parameters this mapping actually describes. */
const KNOWN_SHADERS = new Set(['vertexlitgeneric', 'unlitgeneric', 'skin', 'weaponinvis']);

/**
 * VMT parameters that visibly change a weapon but that this viewer does not reproduce,
 * so an imported material can say so rather than silently dropping them.
 */
const UNSUPPORTED_PARAMETERS: { key: string; label: string }[] = [
  { key: '$translucent', label: 'sorted translucency' },
  { key: '$additive', label: 'additive blending' },
  { key: '$envmapmask', label: 'a separate env-map mask texture' },
  { key: '$blendtintbybasealpha', label: 'base-alpha tint blending' },
];

/**
 * Detail blend modes (TCOMBINE_* from common_ps_fxc.h) this viewer implements. The two
 * self-shadowed-bump modes are left out: they need an ssbump basis the viewer never makes.
 */
const SUPPORTED_DETAIL_MODES = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

interface ParsedVmt {
  material: WeaponMaterial;
  /** Every texture the material names, in `textures/<path>.webp` form. */
  textureRefs: string[];
  /** Visible features of this VMT the viewer does not reproduce. */
  unsupported: string[];
}

interface Vmt {
  shader: string;
  body: KvBlock;
}

function isKvBlock(value: KvValue | undefined): value is KvBlock {
  return typeof value === 'object' && !Array.isArray(value);
}

function parseVmt(text: string): Vmt {
  const root = parseKV(text);
  const shader = Object.keys(root)[0] ?? '';
  const body = root[shader];
  return { shader, body: isKvBlock(body) ? body : {} };
}

/** Reads one VMT on its own, for tools/verify/source/vmt-parity.test.mjs. */
export function parseWeaponMaterialVmt(text: string): ParsedVmt {
  return mapWeaponMaterial(parseVmt(text));
}

/**
 * Maps one VMT onto the viewer's material parameters. A VMT is self-contained, so unset
 * parameters take shader defaults, not the built-in material's.
 */
function mapWeaponMaterial({ shader: shaderKey, body }: Vmt): ParsedVmt {
  const phongExponent = vmtVector(kvGet(body, '$phongexponent'));
  const phongExponentFactor = vmtVector(kvGet(body, '$phongexponentfactor'));
  const bumpMap = kvString(kvGet(body, '$bumpmap'));
  const exponentTexture = kvString(kvGet(body, '$phongexponenttexture'));
  const lightwarpTexture = kvString(kvGet(body, '$lightwarptexture'));
  const envmapTexture = texturePublicPath(kvString(kvGet(body, '$envmap')));
  // Source only reads $envmaptint when the material has an $envmap; a material
  // with a cubemap but no explicit tint reflects it at full strength.
  const hasEnvMap = kvGet(body, '$envmap') !== undefined;
  const scroll = vmtVector(kvGet(body, '$emissiveblendscrollvector'));

  const selfIllum = vmtBool(body, '$selfillum');
  const selfIllumMask = selfIllum ? texturePublicPath(kvString(kvGet(body, '$selfillummask'))) : null;
  const emissiveBlend = vmtBool(body, '$emissiveblendenabled');
  const detailTexture = texturePublicPath(kvString(kvGet(body, '$detail')));
  const detailBlendMode = Math.trunc(vmtNumber(body, '$detailblendmode', 0));

  const material: WeaponMaterial = {
    phongExponent: phongExponent ? phongExponent[0] : null,
    phongBoost: vmtNumber(body, '$phongboost', 1),
    envmapTint: vmtColor(body, '$envmaptint', hasEnvMap ? [1, 1, 1] : [0, 0, 0]),
    envmapTexture,
    normalMap: texturePublicPath(bumpMap),
    phong: vmtBool(body, '$phong'),
    phongExponentFactor: phongExponentFactor ? phongExponentFactor[0] : null,
    phongExponentTexture: texturePublicPath(exponentTexture),
    lightwarpTexture: texturePublicPath(lightwarpTexture),
    halfLambert: vmtBool(body, '$halflambert'),
    baseMapAlphaPhongMask: vmtBool(body, '$basemapalphaphongmask'),
    baseMapAlphaEnvmapMask: vmtBool(body, '$basealphaenvmapmask'),
    normalMapAlphaEnvmapMask: vmtBool(body, '$normalmapalphaenvmapmask'),
    phongAlbedoTint: vmtBool(body, '$phongalbedotint'),
    phongTint: vmtColor(body, '$phongtint'),
    phongFresnelRanges: vmtColor(body, '$phongfresnelranges', [0, 0.5, 1]),
    rimLight: vmtBool(body, '$rimlight'),
    rimLightExponent: vmtNumber(body, '$rimlightexponent', 4),
    rimLightBoost: vmtNumber(body, '$rimlightboost', 1),
    rimMask: vmtBool(body, '$rimmask'),
    ...(selfIllum ? {
      selfIllum: true,
      selfIllumMask,
      selfIllumTint: vmtColor(body, '$selfillumtint', [1, 1, 1]),
      selfIllumFresnel: vmtBool(body, '$selfillumfresnel'),
      selfIllumFresnelMinMaxExp: vmtColor(body, '$selfillumfresnelminmaxexp', [0, 1, 1]),
      modelGlowColor: hasProxy(body, 'modelglowcolor'),
    } : {}),
    ...(vmtBool(body, '$alphatest') ? {
      alphaTest: true,
      // A material that asks for alpha testing without naming a cutoff gets
      // the shader's own default rather than "discard nothing".
      alphaTestReference: vmtNumber(body, '$alphatestreference', 0.5) || 0.5,
      // Without it the test is a hard cut, which war paints with alpha just over the reference do not want.
      alphaToCoverage: vmtBool(body, '$allowalphatocoverage'),
    } : {}),
    // Defaults from vertexlitgeneric_dx9_helper.cpp InitParamsVertexLitGeneric.
    ...(detailTexture && SUPPORTED_DETAIL_MODES.has(detailBlendMode) ? {
      detailTexture,
      detailBlendMode,
      detailScale: vmtNumber(body, '$detailscale', 4),
      detailBlendFactor: vmtNumber(body, '$detailblendfactor', 1),
      detailTint: vmtColor(body, '$detailtint', [1, 1, 1]),
    } : {}),
    // Defaults from the SHADER_PARAM declarations in vertexlitgeneric_dx9.cpp.
    ...(emissiveBlend ? {
      emissiveBlend: true,
      emissiveBlendStrength: vmtNumber(body, '$emissiveblendstrength', 1),
      emissiveBlendTint: vmtColor(body, '$emissiveblendtint', [1, 1, 1]),
      emissiveBlendBaseTexture: texturePublicPath(kvString(kvGet(body, '$emissiveblendbasetexture'))),
      emissiveBlendTexture: texturePublicPath(kvString(kvGet(body, '$emissiveblendtexture'))),
      emissiveBlendFlowTexture: texturePublicPath(kvString(kvGet(body, '$emissiveblendflowtexture'))),
      emissiveBlendScrollVector: [scroll?.[0] ?? 0.11, scroll?.[1] ?? 0.124] as [number, number],
    } : {}),
  };

  const textureRefs = [
    material.envmapTexture,
    material.normalMap,
    material.phongExponentTexture,
    material.lightwarpTexture,
    material.selfIllumMask,
    material.detailTexture,
    material.emissiveBlendBaseTexture,
    material.emissiveBlendTexture,
    material.emissiveBlendFlowTexture,
  ].filter((ref): ref is string => !!ref);

  const unsupported = UNSUPPORTED_PARAMETERS
    .filter(({ key }) => kvGet(body, key) !== undefined)
    .map(({ label }) => label);
  const shader = shaderKey || 'VertexLitGeneric';
  if (!KNOWN_SHADERS.has(shader.toLowerCase())) {
    unsupported.push(`the ${shader} shader (drawn as VertexLitGeneric)`);
  }
  if (detailTexture && !SUPPORTED_DETAIL_MODES.has(detailBlendMode)) {
    unsupported.push(`detail blend mode ${detailBlendMode}`);
  }

  return { material, textureRefs, unsupported };
}

export interface PackageMaterialPathIndex {
  readonly paths: ReadonlySet<string>;
  readonly uniqueFilenames: ReadonlySet<string>;
}

/** Indexes VMT paths once so material override rows do not rescan a large archive. */
export function indexPackageMaterialPaths(pkg: SourcePackage): PackageMaterialPathIndex {
  const paths = new Set<string>();
  const filenameCounts = new Map<string, number>();
  for (const path of pkg.entries.keys()) {
    if (sourcePathExtension(path) !== 'vmt') continue;
    paths.add(path);
    const filename = path.slice(path.lastIndexOf('/') + 1);
    filenameCounts.set(filename, (filenameCounts.get(filename) ?? 0) + 1);
  }
  return {
    paths,
    uniqueFilenames: new Set(
      [...filenameCounts].flatMap(([filename, count]) => count === 1 ? [filename] : []),
    ),
  };
}

/** Matches the exact override path or one unambiguous relocated VMT filename. */
export function packageHasMaterialOverride(
  index: PackageMaterialPathIndex,
  materialOverrideId: string,
): boolean {
  let path: string;
  try { path = vmtPathFor(materialOverrideId); }
  catch { return false; }
  if (index.paths.has(path)) return true;
  return index.uniqueFilenames.has(path.slice(path.lastIndexOf('/') + 1));
}

/** The package path of a material reference. Throws when the reference is not a valid Source path. */
function vmtPathFor(reference: string): string {
  return `${sourceTextureIdentity(reference.replace(/\.vmt$/i, ''))}.vmt`;
}

/**
 * Where a package would place this weapon's material, most specific first. A war paint's
 * material override is what the game loads for a painted weapon, so it ranks first; the
 * rest mirror the paths tools/extract/warpaints.mjs resolves.
 */
function weaponMaterialPaths(weaponKey: string, materialOverrideId?: string): string[] {
  const references = materialOverrideId ? [materialOverrideId] : [];
  references.push(
    `models/weapons/c_models/${weaponKey}/${weaponKey}`,
    `models/workshop/weapons/c_models/${weaponKey}/${weaponKey}`,
    `models/weapons/c_models/${weaponKey}`,
    `models/weapons/c_items/${weaponKey}`,
  );
  return references.flatMap((reference) => {
    try { return [vmtPathFor(reference)]; }
    catch { return []; }
  });
}

/** VMTs are plain text, but authors' editors leave byte-order marks behind. */
function decodeVmtText(bytes: Uint8Array): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
}

/** Merges one block of a patch material. As in Source, `replace` only changes keys the material has. */
function patchVmtBody(body: KvBlock, changes: KvValue | undefined, existingOnly: boolean): KvBlock {
  if (!isKvBlock(changes)) return body;
  const next = { ...body };
  for (const [key, value] of Object.entries(changes)) {
    const authoredKey = Object.keys(next).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
    if (existingOnly && authoredKey === undefined) continue;
    const current = authoredKey === undefined ? undefined : next[authoredKey];
    next[authoredKey ?? key] = isKvBlock(value) && isKvBlock(current)
      ? patchVmtBody(current, value, existingOnly)
      : value;
  }
  return next;
}

const MAX_PATCH_DEPTH = 10; // as in Source

/** Reads a package VMT, following a patch material to the one it includes. */
async function readPackageVmt(pkg: SourcePackage, path: string, depth = 0): Promise<Vmt> {
  const vmt = parseVmt(decodeVmtText(await pkg.read(path)));
  if (vmt.shader.toLowerCase() !== 'patch') return vmt;
  const include = kvString(kvGet(vmt.body, 'include')) ?? '';
  const includePath = vmtPathFor(include);
  if (!pkg.has(includePath)) throw new Error(`It patches ${includePath}, which the package does not include.`);
  if (depth === MAX_PATCH_DEPTH) throw new Error('Its patch materials include each other.');
  const base = await readPackageVmt(pkg, includePath, depth + 1);
  const inserted = patchVmtBody(base.body, kvGet(vmt.body, 'insert'), false);
  return { shader: base.shader, body: patchVmtBody(inserted, kvGet(vmt.body, 'replace'), true) };
}

function vmtFilenameIndex(pkg: SourcePackage): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const path of pkg.entries.keys()) {
    if (sourcePathExtension(path) !== 'vmt') continue;
    const filename = path.slice(path.lastIndexOf('/') + 1);
    const existing = index.get(filename);
    if (existing) existing.push(path);
    else index.set(filename, [path]);
  }
  return index;
}

/**
 * Whether the package can serve this texture, by exact path or, for a package with no
 * materials/ tree, by file name, as SourceTextureProvider will look it up.
 */
function packageHasTexture(pkg: SourcePackage, ref: string, textureStems: Set<string> | null): boolean {
  let candidates: string[];
  try { candidates = sourceTextureCandidates(ref); }
  catch { return true; }
  if (candidates.some((candidate) => pkg.has(candidate))) return true;
  if (!textureStems) return false;
  const identity = candidates[0];
  const filename = identity.slice(identity.lastIndexOf('/') + 1);
  return textureStems.has(filename.slice(0, filename.lastIndexOf('.')));
}

function textureStemIndex(pkg: SourcePackage): Set<string> {
  const stems = new Set<string>();
  for (const path of pkg.entries.keys()) {
    if (!isSupportedTexturePath(path)) continue;
    // isSupportedTexturePath guarantees a dot that is neither first nor last in the filename.
    const filename = path.slice(path.lastIndexOf('/') + 1);
    stems.add(filename.slice(0, filename.lastIndexOf('.')));
  }
  return stems;
}

export interface PackageMaterial extends ParsedVmt {
  /** Canonical package path the material was read from. */
  path: string;
  /** True when the file was bound by name because no exact path matched. */
  nameMatched: boolean;
  /** Texture refs this material names that the package does not provide. */
  missingTextures: string[];
}

export type PackageMaterialLookup =
  | { status: 'found'; material: PackageMaterial }
  | { status: 'none' }
  | { status: 'ambiguous'; paths: string[] }
  | { status: 'failed'; path: string; message: string };

/**
 * Finds and parses the material a mounted package supplies for one weapon. Exact Source
 * paths win; failing that, a single file anywhere in the package with the material override's
 * name or `<weaponKey>.vmt` is accepted, since packs often keep materials in loose folders.
 * Two `<weaponKey>.vmt` files are reported rather than guessed between.
 */
export async function readPackageWeaponMaterial(
  pkg: SourcePackage,
  weaponKey: string,
  materialOverrideId?: string,
): Promise<PackageMaterialLookup> {
  const candidates = weaponMaterialPaths(weaponKey, materialOverrideId);
  let path = candidates.find((candidate) => pkg.has(candidate));
  const nameMatched = !path;
  if (!path) {
    const byFilename = vmtFilenameIndex(pkg);
    const matches = candidates.map((candidate) => byFilename.get(candidate.slice(candidate.lastIndexOf('/') + 1)) ?? []);
    path = matches.find((paths) => paths.length === 1)?.[0];
    if (!path) {
      const paths = matches.at(-1) ?? []; // the ones named after the weapon
      if (paths.length) return { status: 'ambiguous', paths };
    }
  }
  if (!path) return { status: 'none' };

  try {
    const parsed = mapWeaponMaterial(await readPackageVmt(pkg, path));
    const textureStems = pkg.rootIsMaterials ? textureStemIndex(pkg) : null;
    const missingTextures = parsed.textureRefs.filter((ref) => !packageHasTexture(pkg, ref, textureStems));
    return { status: 'found', material: { ...parsed, path, nameMatched, missingTextures } };
  } catch (cause) {
    return { status: 'failed', path, message: cause instanceof Error ? cause.message : 'Could not read this material.' };
  }
}
