/**
 * Turns the workbench's replaced textures into a mod TF2 loads from tf/custom/. Viewer texture
 * refs are already game material paths, so textures/patterns/camo/australia.webp maps to
 * materials/patterns/camo/australia.vtf (sourceTextureIdentity()). Only user-supplied files
 * are written: built-in textures already sit in the player's game, and re-emitting them would
 * bloat the pack and redistribute Valve's assets.
 */

import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import type { TextureMetadata } from '../data/types';
import { collectVmtTextureRefs, defaultFlagsFor, exportPathFor, formatFor, sanitizePackName, warningsFor } from './plan';
import { sourcePathExtension, sourceTextureCandidates } from '../source/paths';
import { MAX_PATCH_DEPTH, decodeVmtText, patchIncludePath } from '../source/vmt';
import type { ExportCompression, ExportTextureKind } from './plan';
import { decodeImageExact, decodePackageImage } from './decodeImage';
import { encodeVtf, type VtfEncodeFlags } from './vtfEncode';
import { writeVpk, type VpkFileEntry } from './vpkWrite';

export interface ExportTextureInput {
  /** Viewer texture ref, e.g. "textures/patterns/workshop/mypaint/base.webp". */
  ref: string;
  source: Blob;
  kind: ExportTextureKind;
  /** Sampling flags of the file being replaced, so the export keeps them. */
  metadata?: TextureMetadata;
}

export interface ExportOptions {
  /** Folder name inside a folder export, or the wrapped .vpk's file name. */
  packName: string;
  container: 'zip' | 'vpk';
  /**
   * 'auto' uses DXT for artwork and uncompressed for masks. 'lossless' keeps everything
   * uncompressed.
   */
  compression: ExportCompression;
  paintName?: string;
  weaponName?: string;
  /** TF2 build the shipped data snapshot came from, recorded in the README. */
  gameBuild?: string | null;
  /** When that snapshot was taken, which is what a reader can compare against. */
  snapshotDate?: string | null;
  /**
   * The pack contains an unsigned proto_defs.vpd, so it needs the custom_items_games plugin
   * and an -insecure TF2 launch.
   */
  requiresDefinitionBypass?: boolean;
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
}

function describeInstall(options: ExportOptions, packName: string): string {
  return options.container === 'vpk'
    ? [
        `Drop ${packName}.vpk into:`,
        '',
        '    Steam/steamapps/common/Team Fortress 2/tf/custom/',
        '',
        'Then restart TF2.',
      ].join('\n')
    : [
        `Extract the ${packName} folder into:`,
        '',
        '    Steam/steamapps/common/Team Fortress 2/tf/custom/',
        '',
        `You should end up with tf/custom/${packName}/materials/. Then restart TF2.`,
      ].join('\n');
}

function buildReadme(
  options: ExportOptions,
  packName: string,
  files: readonly VpkFileEntry[],
  warnings: string[],
): string {
  const lines: string[] = [];
  lines.push(options.paintName ? `${options.paintName} (custom textures)` : 'Custom war paint textures');
  lines.push('='.repeat(lines[0].length));
  lines.push('');
  if (options.paintName) {
    lines.push(`Built from the war paint "${options.paintName}"${options.weaponName ? ` on the ${options.weaponName}` : ''}.`);
  }
  lines.push(`Exported ${new Date().toISOString().slice(0, 10)} by the TF2 Warpaint Viewer.`);
  if (options.snapshotDate || options.gameBuild) {
    const day = options.snapshotDate ? new Date(options.snapshotDate).toISOString().slice(0, 10) : null;
    lines.push(
      `Built against TF2 game data from ${day ?? 'an earlier snapshot'}`
      + `${options.gameBuild ? ` (build ${options.gameBuild})` : ''}.`,
    );
  }
  lines.push('');
  lines.push('INSTALL');
  lines.push('-------');
  lines.push(describeInstall(options, packName));
  lines.push('');
  if (options.requiresDefinitionBypass) {
    lines.push('REQUIRED: CUSTOM DEFINITIONS PLUGIN');
    lines.push('-----------------------------------');
    lines.push('This pack contains a modified scripts/protodefs/proto_defs.vpd.');
    lines.push('Stock TF2 rejects that file during startup unless its integrity check is bypassed.');
    lines.push('');
    lines.push('1. Install the latest custom_items_games release:');
    lines.push('   https://github.com/ficool2/custom_items_games/releases/latest');
    lines.push('2. Extract its addons folder into Team Fortress 2/tf/.');
    lines.push('3. Add -insecure to TF2 launch options and restart the game.');
    lines.push('4. Confirm in the developer console that the plugin loaded before using this pack.');
    lines.push('');
    lines.push('Without the plugin and -insecure, remove this pack before starting TF2.');
    lines.push('Remove -insecure for normal multiplayer; client plugins do not load without it.');
    lines.push('');
  }
  lines.push('CONTENTS');
  lines.push('--------');
  lines.push(`  ${files.length} file${files.length === 1 ? '' : 's'} total`);
  const byExtension = new Map<string, number>();
  for (const file of files) {
    const extension = sourcePathExtension(file.path)?.toUpperCase() ?? 'other';
    byExtension.set(extension, (byExtension.get(extension) ?? 0) + 1);
  }
  const extensionLabels: Record<string, string> = {
    VTF: 'texture',
    VMT: 'material',
    VPD: 'definition',
    TXT: 'localization',
  };
  for (const [extension, count] of [...byExtension].sort(([a], [b]) => a.localeCompare(b))) {
    const label = extensionLabels[extension] ?? 'asset';
    lines.push(`  ${count} ${extension} ${label} file${count === 1 ? '' : 's'}`);
  }
  lines.push('');
  if (warnings.length) {
    lines.push('NOTES');
    lines.push('-----');
    for (const warning of warnings) lines.push(`  - ${warning}`);
    lines.push('');
  }
  lines.push('These files replace textures the game reads by path, so they change any');
  lines.push('war paint that reads the same file, not only the one they were made for.');
  lines.push('Delete them from tf/custom/ to go back to the stock look.');
  lines.push('');
  lines.push('Team Fortress 2 and its assets are the property of Valve Corporation.');
  lines.push('This pack is not affiliated with or endorsed by Valve.');
  return `${lines.join('\n')}\n`;
}

async function encodeTexture(
  input: ExportTextureInput,
  compression: ExportCompression,
  warnings: string[],
): Promise<VpkFileEntry> {
  const image = await decodeImageExact(input.source);
  warnings.push(...warningsFor(input.ref, image.width, image.height, input.metadata));
  const data = encodeVtf({
    ...image,
    format: formatFor(input.kind, compression),
    flags: input.metadata ?? defaultFlagsFor(input.kind),
  });
  return { path: exportPathFor(input.ref), data };
}

/**
 * The game loads only VTF textures, so a package's other image formats are converted. The
 * image may be a group map or mask, so its exact values are kept.
 */
async function readForPack(
  path: string,
  writeAs: string,
  read: (path: string) => Promise<Uint8Array>,
  flags?: VtfEncodeFlags,
): Promise<Uint8Array> {
  const data = await read(path);
  const extension = sourcePathExtension(path);
  if (!writeAs.endsWith('.vtf') || !extension || extension === 'vtf') return data;
  return encodeVtf({ ...await decodePackageImage(data, extension), format: 'bgra8888', flags });
}

/**
 * Carries package textures into the pack. A VTF is copied byte for byte, so it keeps the
 * author's mip chain, format and flags. A slot the user replaced by hand wins over the
 * package copy, as in the viewer. An entry that cannot be read is left out and listed in `failed`.
 */
export async function collectPackageFiles(
  entries: readonly {
    /** Path inside the mounted package. */
    path: string;
    /** Canonical Source path to emit when fallback matching repaired the layout. */
    writeAs?: string;
    /** Sampling flags for a texture that has to be converted. */
    flags?: VtfEncodeFlags;
  }[],
  read: (path: string) => Promise<Uint8Array>,
  skip: ReadonlySet<string>,
): Promise<{ files: VpkFileEntry[]; failed: string[] }> {
  const files: VpkFileEntry[] = [];
  const failed: string[] = [];
  for (const { path, writeAs = path, flags } of entries) {
    if (skip.has(writeAs)) continue;
    try {
      files.push({ path: writeAs, data: await readForPack(path, writeAs, read, flags) });
    } catch {
      failed.push(writeAs);
    }
  }
  return { files, failed };
}

/**
 * Carries a definition's materials, the materials those patch, and the textures they name.
 * None of these appear in the recipe, so they are followed from the definition directly, and
 * whatever the package holds is taken.
 */
export async function collectMaterialFiles(
  overrides: readonly string[],
  resolve: (path: string) => string | undefined,
  read: (path: string) => Promise<Uint8Array>,
): Promise<{ files: VpkFileEntry[]; missing: string[]; repaired: string[]; failed: string[] }> {
  const files: VpkFileEntry[] = [];
  const missing: string[] = [];
  const repaired: string[] = [];
  const failed: string[] = [];
  const taken = new Set<string>();

  const take = async (path: string, writeAs = path): Promise<Uint8Array | null> => {
    if (taken.has(writeAs)) return null;
    const readFrom = resolve(path);
    if (!readFrom) return null;
    try {
      const data = await readForPack(readFrom, writeAs, read);
      taken.add(writeAs);
      files.push({ path: writeAs, data });
      return data;
    } catch {
      return null;
    }
  };

  for (const override of overrides) {
    const materialPath = `materials/${override.replace(/\\/g, '/').replace(/^materials\//i, '').replace(/\.vmt$/i, '')}.vmt`.toLowerCase();
    let data = await take(materialPath);
    if (!data && !taken.has(materialPath)) {
      // Packs disagree on the "c_" prefix of this file, and the game uses both spellings. When
      // the definition and archive differ, carry the bytes under the name the definition asks
      // for, so the reference does not dangle.
      const slash = materialPath.lastIndexOf('/');
      const directory = materialPath.slice(0, slash + 1);
      const filename = materialPath.slice(slash + 1);
      const alternate = filename.startsWith('c_') ? filename.slice(2) : `c_${filename}`;
      data = await take(`${directory}${alternate}`, materialPath);
      if (data) repaired.push(materialPath);
    }
    if (!data) {
      if (!taken.has(materialPath)) missing.push(materialPath);
      continue;
    }
    // A patch material is only its changes, so the materials it builds on go along.
    for (let depth = 0; data && depth <= MAX_PATCH_DEPTH; depth += 1) {
      for (const ref of collectVmtTextureRefs(decodeVmtText(data))) {
        let writeAs: string;
        let candidates: string[];
        try {
          writeAs = exportPathFor(`materials/${ref}`);
          candidates = sourceTextureCandidates(`materials/${ref}`);
        } catch {
          continue; // Not a path a package can hold, such as one with "..".
        }
        if (taken.has(writeAs)) continue;
        for (const candidate of candidates) {
          if (await take(candidate, writeAs)) break;
        }
        if (!taken.has(writeAs) && candidates.some((candidate) => resolve(candidate))) failed.push(writeAs);
      }
      const include = patchIncludePath(data);
      // Only the exact path: a lookup by filename could find the patch itself. Any other is a stock file the game has.
      const held = include !== null && resolve(include) === include;
      data = held ? await take(include) : null;
      if (held && !taken.has(include)) failed.push(include);
    }
  }
  return { files, missing, repaired, failed };
}

export async function buildWarpaintExport(
  inputs: readonly ExportTextureInput[],
  options: ExportOptions,
  extras: readonly VpkFileEntry[] = [],
): Promise<ExportResult> {
  if (inputs.length === 0 && extras.length === 0) {
    throw new Error('There is nothing to export yet. Replace a texture first.');
  }
  const packName = sanitizePackName(options.packName);
  const warnings: string[] = [];
  const payload: VpkFileEntry[] = [];
  const payloadPaths = new Set<string>();
  const addPayload = (entry: VpkFileEntry): void => {
    // Inputs are added before extras, so a hand-edited texture wins when collectors converge on
    // one Source path. Duplicates would also make the ZIP ambiguous and make writeVpk() throw.
    const identity = entry.path.replace(/\\/g, '/').toLowerCase();
    if (payloadPaths.has(identity)) return;
    payloadPaths.add(identity);
    payload.push(entry);
  };

  for (const input of inputs) addPayload(await encodeTexture(input, options.compression, warnings));
  for (const extra of extras) addPayload(extra);

  const writer = new ZipWriter(new BlobWriter('application/zip'));
  let readmePath = `${packName}/README.txt`;
  if (options.container === 'vpk') {
    // A README inside a VPK is invisible to most installers, so the VPK ships in a zip beside
    // its instructions.
    await writer.add(`${packName}.vpk`, new Uint8ArrayReader(writeVpk(payload)));
    readmePath = 'README.txt';
  } else {
    for (const entry of payload) {
      await writer.add(`${packName}/${entry.path}`, new Uint8ArrayReader(entry.data));
    }
  }
  await writer.add(readmePath, new TextReader(buildReadme(options, packName, payload, warnings)));
  return { blob: await writer.close(), fileName: `${packName}.zip` };
}
