import { BlobReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';

import {
  type SourceDiagnostic,
  type SourceEntry,
  type SourcePackage,
  type SourcePackageOpenResult,
  SourcePackageError,
} from './contracts';
import { isSupportedTexturePath, normalizeSourcePath } from './paths';

const MEBIBYTE = 1024 * 1024;

/** Conservative limits for an untrusted browser upload. */
const LIMITS = {
  /** Limits central-directory work before any entry is decompressed. */
  maxArchiveBytes: 512 * MEBIBYTE,
  maxEntries: 10_000,
  maxEntryBytes: 128 * MEBIBYTE,
  maxTotalExpandedBytes: 512 * MEBIBYTE,
  /** Reports unusually dense entries; expanded-byte limits provide the hard bound. */
  maxCompressionRatio: 200,
};

function ensureFiniteNonNegative(value: number, label: string, path: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new SourcePackageError('invalid-entry-size', `${label} is invalid.`, path);
  }
  return value;
}

function isHarmlessMetadataPath(path: string): boolean {
  return path === '__macosx' || path.startsWith('__macosx/');
}

/**
 * Finds the first `materials` directory component in an archive path.
 * A trailing component only counts for an explicit directory entry, so a file
 * that merely happens to be named `materials` is left alone. Returns -1 when there is none.
 */
function materialsComponentIndex(path: string, isDirectoryEntry: boolean): number {
  const components = path.split('/');
  return (isDirectoryEntry ? components : components.slice(0, -1)).indexOf('materials');
}

class ZipSourcePackage implements SourcePackage {
  readonly format = 'zip' as const;
  readonly entries: ReadonlyMap<string, SourceEntry>;
  readonly name: string;
  readonly rootIsMaterials: boolean;
  #disposed = false;
  private readonly reader: ZipReader<Blob>;
  private readonly zipEntries: ReadonlyMap<string, FileEntry>;

  constructor(
    name: string,
    reader: ZipReader<Blob>,
    zipEntries: ReadonlyMap<string, FileEntry>,
    entries: ReadonlyMap<string, SourceEntry>,
    rootIsMaterials: boolean,
  ) {
    this.name = name;
    this.reader = reader;
    this.zipEntries = zipEntries;
    this.entries = entries;
    this.rootIsMaterials = rootIsMaterials;
  }

  has(path: string): boolean {
    try {
      return this.entries.has(normalizeSourcePath(path));
    } catch {
      return false;
    }
  }

  async read(path: string): Promise<Uint8Array> {
    if (this.#disposed) {
      throw new SourcePackageError('package-disposed', 'This Source package has been removed.');
    }
    const canonicalPath = normalizeSourcePath(path);
    const zipEntry = this.zipEntries.get(canonicalPath);
    if (!zipEntry) {
      throw new SourcePackageError('entry-not-found', 'The requested Source asset is not in this package.', canonicalPath);
    }

    try {
      const bytes = await zipEntry.getData(new Uint8ArrayWriter(), {
        checkAmbiguity: true,
        checkSignature: true,
      });
      if (this.#disposed) {
        throw new SourcePackageError('package-disposed', 'This Source package was removed while its entry was being read.', canonicalPath);
      }
      if (bytes.byteLength !== zipEntry.uncompressedSize) {
        throw new SourcePackageError('entry-size-mismatch', 'Extracted entry size does not match its validated archive metadata.', canonicalPath);
      }
      return bytes;
    } catch (error) {
      if (error instanceof SourcePackageError) throw error;
      throw new SourcePackageError('entry-read-failed', 'Could not read this ZIP entry.', canonicalPath, error);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    void this.reader.close().catch(() => undefined);
  }
}

/**
 * Validates a Source-root ZIP central directory without inflating its files.
 * The returned package keeps the supplied File open and extracts only on read.
 */
export async function openZipSourcePackage(file: File): Promise<SourcePackageOpenResult> {
  if (file.size > LIMITS.maxArchiveBytes) {
    throw new SourcePackageError('archive-too-large', `ZIP files may not exceed ${LIMITS.maxArchiveBytes} bytes.`, file.name);
  }

  const reader = new ZipReader(new BlobReader(file), { strictness: 'strict' });
  try {
    const entries = await reader.getEntries({
      checkAmbiguity: true,
      strictness: 'strict',
      maxAppendedDataSize: 0,
    });
    if (entries.length > LIMITS.maxEntries) {
      throw new SourcePackageError('too-many-entries', `ZIP files may contain at most ${LIMITS.maxEntries.toLocaleString()} entries.`, file.name);
    }

    // Mod ZIPs wrap the Source tree in one or more descriptive folders, and may bundle
    // several materials/ variants. Wrappers are presentation: every materials/ tree is
    // overlaid at the Source root. Distinct paths merge; an exact collision is rejected.
    const archivePaths = entries.map((entry) => ({
      entry,
      path: normalizeSourcePath(entry.filename),
    }));
    const normalizedArchivePaths = archivePaths.filter(({ path }) => !isHarmlessMetadataPath(path));
    const materialRootPrefixes = new Set<string>();
    for (const { entry, path } of normalizedArchivePaths) {
      const materialIndex = materialsComponentIndex(path, entry.directory);
      if (materialIndex === -1) continue;
      materialRootPrefixes.add(path.split('/').slice(0, materialIndex).join('/'));
    }
    const hasMaterialsRoot = materialRootPrefixes.size > 0;
    const mergesMaterialRoots = materialRootPrefixes.size > 1;
    // A loose file at the root counts as '', since only a directory can be a wrapper.
    const roots = new Set(normalizedArchivePaths.map(({ entry, path }) => (
      entry.directory || path.includes('/') ? path.split('/')[0] : ''
    )));
    const onlyRoot = roots.size === 1 ? roots.values().next().value : undefined;

    // A single materials/ root is itself the wrapper (empty when materials/ sits at the
    // archive root). Otherwise a shared outer folder is still stripped from non-material
    // files such as readmes.
    const wrapperRoot = materialRootPrefixes.size === 1
      ? materialRootPrefixes.values().next().value || undefined
      : onlyRoot;

    // A pack with no materials/ directory may still ship textures laid out as though its
    // root were the materials tree. Accept that reading only when it exposes a supported
    // texture; otherwise the archive is not a Source package.
    const hasAnySupportedTexture = normalizedArchivePaths.some(({ entry, path }) => !entry.directory && isSupportedTexturePath(path));
    const rootIsMaterials = !hasMaterialsRoot && hasAnySupportedTexture;
    if (!hasMaterialsRoot && !rootIsMaterials) {
      throw new SourcePackageError('missing-materials-root', 'ZIP packages must contain materials/ at some depth, or otherwise ship recognizable texture files at their root.', file.name);
    }

    const diagnostics: SourceDiagnostic[] = [];
    const sourceEntries = new Map<string, SourceEntry>();
    const zipEntries = new Map<string, FileEntry>();
    let totalExpandedBytes = 0;
    let ignoredMetadataEntries = 0;
    let deduplicatedMaterialEntryCount = 0;
    let firstDeduplicatedMaterialPath: string | undefined;
    let highCompressionEntryCount = 0;
    let highestCompressionRatio = 0;
    let highestCompressionPath: string | undefined;

    for (const { entry, path: archivePath } of archivePaths) {
      if (isHarmlessMetadataPath(archivePath)) {
        ignoredMetadataEntries += 1;
        continue;
      }
      const strippedPath = wrapperRoot && archivePath.startsWith(`${wrapperRoot}/`)
        ? archivePath.slice(wrapperRoot.length + 1)
        : archivePath;
      const materialIndex = materialsComponentIndex(strippedPath, entry.directory);
      // rootIsMaterials: the stripped archive stands in for the materials/ tree. Otherwise
      // discard any variant wrapper and overlay the path from materials/ downward.
      const canonicalPath = rootIsMaterials
        ? `materials/${strippedPath}`
        : materialIndex === -1
          ? strippedPath
          : strippedPath.split('/').slice(materialIndex).join('/');
      if (entry.encrypted) {
        throw new SourcePackageError('encrypted-entry', 'Encrypted ZIP entries are not supported.', entry.filename);
      }
      // Only files take part in collision detection; overlaid trees repeat directory entries.
      if (entry.directory) continue;

      const size = ensureFiniteNonNegative(entry.uncompressedSize, 'Uncompressed entry size', entry.filename);
      const compressedSize = ensureFiniteNonNegative(entry.compressedSize, 'Compressed entry size', entry.filename);
      if (size > LIMITS.maxEntryBytes) {
        throw new SourcePackageError('entry-too-large', `ZIP entries may not exceed ${LIMITS.maxEntryBytes} bytes when expanded.`, entry.filename);
      }
      totalExpandedBytes += size;
      if (totalExpandedBytes > LIMITS.maxTotalExpandedBytes) {
        throw new SourcePackageError('expanded-size-limit', `ZIP files may not expand beyond ${LIMITS.maxTotalExpandedBytes} bytes.`, file.name);
      }
      const compressionRatio = compressedSize === 0 ? (size === 0 ? 1 : Infinity) : size / compressedSize;
      if (compressionRatio > LIMITS.maxCompressionRatio) {
        highCompressionEntryCount += 1;
        if (compressionRatio > highestCompressionRatio) {
          highestCompressionRatio = compressionRatio;
          highestCompressionPath = canonicalPath;
        }
      }
      const source: SourceEntry = {
        path: canonicalPath,
        size,
        crc32: (entry.crc32 ?? 0) >>> 0,
      };
      const existing = sourceEntries.get(canonicalPath);
      if (existing) {
        // Variant bundles repeat shared textures in each materials/ tree. Matching size and CRC
        // mean identical bytes, so either copy behaves the same.
        if (
          mergesMaterialRoots &&
          canonicalPath.startsWith('materials/') &&
          existing.size === source.size &&
          existing.crc32 === source.crc32
        ) {
          deduplicatedMaterialEntryCount += 1;
          firstDeduplicatedMaterialPath ??= canonicalPath;
          continue;
        }
        throw new SourcePackageError('duplicate-path', 'ZIP contains conflicting files at the same path after merging its materials/ directories.', canonicalPath);
      }
      sourceEntries.set(canonicalPath, source);
      zipEntries.set(canonicalPath, entry);
    }

    if (wrapperRoot) {
      diagnostics.push({
        id: 'zip-wrapper-root',
        level: 'info',
        message: `Removed the package wrapper ${wrapperRoot.includes('/') ? 'directories' : 'directory'} to create a Source-style root.`,
        detail: `${wrapperRoot}/`,
      });
    }
    if (mergesMaterialRoots) {
      diagnostics.push({
        id: 'zip-merged-materials-roots',
        level: 'info',
        message: `Merged ${materialRootPrefixes.size.toLocaleString()} materials/ directories into one Source-style materials tree.`,
        detail: [...materialRootPrefixes].map((prefix) => prefix ? `${prefix}/materials/` : 'materials/').join(', '),
      });
    }
    if (deduplicatedMaterialEntryCount > 0) {
      diagnostics.push({
        id: 'zip-duplicate-material-file',
        level: 'warning',
        message: `Ignored ${deduplicatedMaterialEntryCount.toLocaleString()} duplicate ${deduplicatedMaterialEntryCount === 1 ? 'file' : 'files'}.`,
        detail: firstDeduplicatedMaterialPath,
      });
    }
    if (rootIsMaterials) {
      diagnostics.push({
        id: 'zip-root-is-materials',
        level: 'info',
        message: 'This package has no materials/ directory; treating its root as the materials tree so its texture files can still be matched by name.',
        detail: wrapperRoot ? `${wrapperRoot}/` : file.name,
      });
    }
    if (highCompressionEntryCount > 0) {
      diagnostics.push({
        id: 'zip-high-compression',
        level: 'info',
        message: `${highCompressionEntryCount.toLocaleString()} highly compressed ZIP ${highCompressionEntryCount === 1 ? 'entry' : 'entries'} detected (up to ${Math.round(highestCompressionRatio).toLocaleString()}:1); protected by expanded-size limits.`,
        detail: highestCompressionPath,
      });
    }
    if (ignoredMetadataEntries > 0) {
      diagnostics.push({
        id: 'zip-macos-metadata',
        level: 'info',
        message: `Ignored ${ignoredMetadataEntries.toLocaleString()} macOS metadata ${ignoredMetadataEntries === 1 ? 'entry' : 'entries'}.`,
        detail: '__MACOSX/',
      });
    }
    const materialTextureCount = [...sourceEntries.values()]
      .filter((entry) => entry.path.startsWith('materials/') && isSupportedTexturePath(entry.path)).length;
    if (materialTextureCount === 0) {
      diagnostics.push({
        id: 'zip-no-supported-material-textures',
        level: 'warning',
        message: 'This package has no supported texture files beneath materials/.',
        detail: 'materials/',
      });
    }

    // A numeric wrapper folder (`913/materials/...`) tags the pack with its paint kit's
    // defindex. With several wrappers the outermost numeric folder wins; a deeper one is
    // more likely an unrelated subfolder.
    const numericWrapperComponent = wrapperRoot?.split('/').find((component) => /^\d+$/.test(component));
    const suggestedPaintkitId = numericWrapperComponent !== undefined && Number.isSafeInteger(Number(numericWrapperComponent))
      ? Number(numericWrapperComponent)
      : undefined;
    if (suggestedPaintkitId !== undefined) {
      diagnostics.push({
        id: 'zip-paintkit-index',
        level: 'info',
        message: `Detected war paint index ${suggestedPaintkitId.toLocaleString()} from the package directory.`,
        detail: `${wrapperRoot}/`,
      });
    }
    return {
      package: new ZipSourcePackage(
        file.name,
        reader,
        zipEntries,
        sourceEntries,
        rootIsMaterials,
      ),
      diagnostics,
      suggestedPaintkitId,
    };
  } catch (error) {
    await reader.close().catch(() => undefined);
    if (error instanceof SourcePackageError) throw error;
    throw new SourcePackageError('invalid-zip', 'Could not read this ZIP archive.', file.name, error);
  }
}
