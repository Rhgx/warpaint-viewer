/**
 * Browser-safe reader for Source 1 VPK directory files. Only the header and tree are
 * read at mount time; entry data stays in the File objects and is sliced on demand.
 */

import type { SourceEntry, SourcePackage, SourcePackageOpenResult } from './contracts'
import { SourcePackageError } from './contracts'
import { normalizeSourcePath } from './paths'
import { crc32 } from './crc32'
import { VpkTreeReader } from './vpkParser'

export const VPK_SIGNATURE = 0x55aa1234
export const DIRECTORY_ARCHIVE_INDEX = 0x7fff
const VPK_V1_HEADER_SIZE = 12
const VPK_V2_HEADER_SIZE = 28
const MEBIBYTE = 1024 * 1024
const EMPTY_BYTES = new Uint8Array(0)

/**
 * Source's normal multipart target is roughly 200 MiB per segment, so these
 * limits allow ordinary texture mods while bounding all browser work.
 */
const LIMITS = {
  /** Total bytes across the directory VPK and every selected numbered segment. */
  maxPackageBytes: 512 * MEBIBYTE,
  /** Maximum size of any one selected directory or numbered VPK file. */
  maxFileBytes: 256 * MEBIBYTE,
  /** Maximum number of VPK files accepted in one multipart selection. */
  maxFiles: 64,
  maxTreeBytes: 16 * MEBIBYTE,
  maxEntries: 50_000,
  maxPreloadBytesPerEntry: 8 * MEBIBYTE,
  /** Maximum uncompressed bytes returned by one lazy entry read. */
  maxEntryBytes: 128 * MEBIBYTE,
}

interface VpkRecord extends SourceEntry {
  readonly crc32: number
  readonly offset: number
  readonly preload: Uint8Array
  readonly dataFile: File
  readonly dataBaseOffset: number
}

interface VpkHeader {
  readonly treeSize: number
  readonly treeStart: number
  readonly dataStart: number
  readonly embeddedDataSize: number
}

/** Error codes are stable enough for the UI to turn into helpful diagnostics. */
type VpkErrorCode =
  | 'vpk-invalid-input'
  | 'vpk-missing-directory'
  | 'vpk-multiple-directories'
  | 'vpk-invalid-signature'
  | 'vpk-unsupported-version'
  | 'vpk-truncated-header'
  | 'vpk-invalid-tree'
  | 'vpk-too-many-files'
  | 'vpk-file-too-large'
  | 'vpk-package-too-large'
  | 'vpk-entry-limit'
  | 'vpk-path'
  | 'vpk-duplicate-path'
  | 'vpk-entry-range'
  | 'vpk-missing-segments'
  | 'vpk-crc-mismatch'
  | 'vpk-disposed'

class VpkPackageError extends SourcePackageError {
  constructor(code: VpkErrorCode, message: string, path?: string) {
    super(code, message, path)
  }
}

/**
 * A mounted VPK. File bytes are never copied until an entry is requested.
 * The package owns no object URLs, so dispose only makes future reads fail and
 * releases its in-memory index/preload slices.
 */
class VpkSourcePackage implements SourcePackage {
  readonly format = 'vpk' as const
  readonly name: string
  readonly entries: ReadonlyMap<string, SourceEntry>
  /** Always false: VPK entries keep their real Source paths. */
  readonly rootIsMaterials = false

  #records: Map<string, VpkRecord>
  #disposed = false

  constructor(name: string, records: Map<string, VpkRecord>) {
    this.name = name
    this.#records = records
    this.entries = records
  }

  has(path: string): boolean {
    try {
      return this.#records.has(normalizeSourcePath(path))
    } catch {
      return false
    }
  }

  async read(path: string): Promise<Uint8Array> {
    this.#assertActive()

    let normalized: string
    try {
      normalized = normalizeSourcePath(path)
    } catch (error) {
      throw new VpkPackageError('vpk-path', `Invalid VPK entry path: ${String(error)}`, path)
    }

    const record = this.#records.get(normalized)
    if (!record) {
      throw new VpkPackageError('vpk-invalid-input', `VPK does not contain “${normalized}”.`, normalized)
    }

    const archiveLength = record.size - record.preload.byteLength
    const archive = archiveLength === 0
      ? EMPTY_BYTES
      : await readFileRange(record.dataFile, record.dataBaseOffset + record.offset, archiveLength, normalized)
    this.#assertActive()
    const actualCrc32 = crc32(record.preload, archive)
    if (actualCrc32 !== record.crc32) {
      throw new VpkPackageError(
        'vpk-crc-mismatch',
        `CRC32 mismatch for “${normalized}” (expected ${formatCrc32(record.crc32)}, got ${formatCrc32(actualCrc32)}).`,
        normalized,
      )
    }

    // Validate before allocating the combined buffer, so corrupt entries cost no second allocation.
    return joinBytes(record.preload, archive)
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#records.clear()
  }

  #assertActive(): void {
    if (this.#disposed) {
      throw new VpkPackageError('vpk-disposed', 'This VPK package has already been removed.')
    }
  }
}

/**
 * Opens a standalone directory VPK or a complete multipart selection. Selecting
 * a numbered archive without its matching _dir.vpk is rejected before mounting.
 */
export async function openVpkSourcePackage(files: readonly File[]): Promise<SourcePackageOpenResult> {
  validateSelectedFiles(files)

  const nameIndex = indexFilesByName(files)
  const directoryCandidates = files.filter((file) => /_dir\.vpk$/i.test(file.name))
  if (directoryCandidates.length > 1) {
    throw new VpkPackageError('vpk-multiple-directories', 'Select exactly one _dir.vpk directory file at a time.')
  }
  if (directoryCandidates.length === 0 && files.length > 1) {
    throw new VpkPackageError('vpk-missing-directory', 'Multipart VPK imports require their matching _dir.vpk file.')
  }
  if (directoryCandidates.length === 0 && /_\d{3}\.vpk$/i.test(files[0].name)) {
    throw new VpkPackageError('vpk-missing-directory', 'This appears to be a numbered VPK archive segment. Select its matching _dir.vpk file as well.')
  }

  const directoryFile = directoryCandidates[0] ?? files[0]
  const packageName = packageNameFromDirectoryFile(directoryFile.name)
  const header = await readVpkHeader(directoryFile)
  const tree = await readFileRange(directoryFile, header.treeStart, header.treeSize, directoryFile.name)
  const records = parseTree(tree, header, directoryFile, nameIndex, packageName)

  // VPK parsing reports no non-fatal diagnostics.
  return { package: new VpkSourcePackage(packageName, records), diagnostics: [] }
}

function validateSelectedFiles(files: readonly File[]): void {
  if (files.length > LIMITS.maxFiles) {
    throw new VpkPackageError('vpk-too-many-files', `VPK imports may contain at most ${LIMITS.maxFiles.toLocaleString()} selected files.`)
  }

  let packageBytes = 0
  for (const file of files) {
    if (file.size > LIMITS.maxFileBytes) {
      throw new VpkPackageError(
        'vpk-file-too-large',
        `“${file.name}” (${formatBytes(file.size)}) exceeds the ${formatBytes(LIMITS.maxFileBytes)} per-file VPK limit.`,
        file.name,
      )
    }
    packageBytes += file.size
    if (packageBytes > LIMITS.maxPackageBytes) {
      throw new VpkPackageError(
        'vpk-package-too-large',
        `The selected VPK files exceed the ${formatBytes(LIMITS.maxPackageBytes)} package limit.`,
      )
    }
  }
}

function indexFilesByName(files: readonly File[]): ReadonlyMap<string, File> {
  const index = new Map<string, File>()
  for (const file of files) {
    const key = file.name.toLowerCase()
    if (index.has(key)) {
      throw new VpkPackageError('vpk-invalid-input', `The selected files contain duplicate name “${file.name}”.`)
    }
    index.set(key, file)
  }
  return index
}

async function readVpkHeader(file: File): Promise<VpkHeader> {
  if (file.size < VPK_V1_HEADER_SIZE) {
    throw new VpkPackageError('vpk-truncated-header', `“${file.name}” is too small to be a VPK directory file.`)
  }

  const initial = await readFileRange(file, 0, Math.min(file.size, VPK_V2_HEADER_SIZE), file.name)
  const view = new DataView(initial.buffer, initial.byteOffset, initial.byteLength)
  if (view.getUint32(0, true) !== VPK_SIGNATURE) {
    throw new VpkPackageError('vpk-invalid-signature', `“${file.name}” does not have a Source VPK signature.`)
  }

  const version = view.getUint32(4, true)
  if (version !== 1 && version !== 2) {
    throw new VpkPackageError('vpk-unsupported-version', `“${file.name}” uses unsupported VPK version ${version}.`)
  }

  const headerSize = version === 1 ? VPK_V1_HEADER_SIZE : VPK_V2_HEADER_SIZE
  if (file.size < headerSize) {
    throw new VpkPackageError('vpk-truncated-header', `“${file.name}” has a truncated VPK v${version} header.`)
  }

  const treeSize = view.getUint32(8, true)
  if (treeSize > LIMITS.maxTreeBytes) {
    throw new VpkPackageError('vpk-invalid-tree', `The VPK directory tree (${treeSize.toLocaleString()} bytes) exceeds the configured limit.`)
  }

  const treeStart = headerSize
  const dataStart = treeStart + treeSize
  let embeddedDataSize = file.size - dataStart
  if (version === 2) {
    const fileDataSectionSize = view.getUint32(12, true)
    const archiveMd5SectionSize = view.getUint32(16, true)
    const otherMd5SectionSize = view.getUint32(20, true)
    const signatureSectionSize = view.getUint32(24, true)
    const sectionsEnd = dataStart + fileDataSectionSize + archiveMd5SectionSize + otherMd5SectionSize + signatureSectionSize
    if (sectionsEnd > file.size) {
      throw new VpkPackageError('vpk-invalid-tree', `“${file.name}” declares VPK v2 sections outside the file bounds.`)
    }
    embeddedDataSize = fileDataSectionSize
  }
  if (dataStart > file.size) {
    throw new VpkPackageError('vpk-invalid-tree', `“${file.name}” declares a directory tree outside the file bounds.`)
  }

  return { treeSize, treeStart, dataStart, embeddedDataSize }
}

function parseTree(
  tree: Uint8Array,
  header: VpkHeader,
  directoryFile: File,
  fileIndex: ReadonlyMap<string, File>,
  packageName: string,
): Map<string, VpkRecord> {
  const reader = new VpkTreeReader(tree)
  const records = new Map<string, VpkRecord>()
  const missingSegments = new Set<string>()

  while (true) {
    const extension = reader.string('extension')
    if (extension === '') break
    while (true) {
      const directory = reader.string('directory')
      if (directory === '') break
      while (true) {
        const filename = reader.string('filename')
        if (filename === '') break
        if (records.size >= LIMITS.maxEntries) {
          throw new VpkPackageError('vpk-entry-limit', `The VPK contains more than ${LIMITS.maxEntries.toLocaleString()} entries.`)
        }

        const crc = reader.uint32('entry CRC32')
        const preloadBytes = reader.uint16('entry preload byte count')
        const archiveIndex = reader.uint16('entry archive index')
        const offset = reader.uint32('entry offset')
        const archiveLength = reader.uint32('entry length')
        const terminator = reader.uint16('entry terminator')
        if (terminator !== 0xffff) {
          throw new VpkPackageError('vpk-invalid-tree', `VPK entry “${filename}” has an invalid 0x${terminator.toString(16)} terminator.`)
        }
        if (preloadBytes > LIMITS.maxPreloadBytesPerEntry) {
          throw new VpkPackageError('vpk-entry-range', `VPK entry “${filename}” preload data exceeds the configured limit.`)
        }
        const size = preloadBytes + archiveLength
        if (size > LIMITS.maxEntryBytes) {
          throw new VpkPackageError('vpk-entry-range', `VPK entry “${filename}” (${size.toLocaleString()} bytes) exceeds the configured limit.`)
        }
        const preload = reader.bytes(preloadBytes, `preload data for “${filename}”`)
        const path = buildVpkPath(directory, filename, extension)

        let dataFile: File
        let dataBaseOffset: number
        if (archiveLength === 0) {
          // A preload-only entry need not have a selected external segment.
          dataFile = directoryFile
          dataBaseOffset = 0
        } else if (archiveIndex === DIRECTORY_ARCHIVE_INDEX) {
          dataFile = directoryFile
          dataBaseOffset = header.dataStart
          assertRange(offset, archiveLength, header.embeddedDataSize, path)
        } else {
          const segmentName = `${packageName}_${archiveIndex.toString().padStart(3, '0')}.vpk`
          const segment = fileIndex.get(segmentName.toLowerCase())
          if (!segment) {
            missingSegments.add(segmentName)
            // Continue parsing so all missing segments can be reported at once.
            dataFile = directoryFile
            dataBaseOffset = 0
          } else {
            dataFile = segment
            dataBaseOffset = 0
            assertRange(offset, archiveLength, dataFile.size, path)
          }
        }

        if (records.has(path)) {
          throw new VpkPackageError('vpk-duplicate-path', `VPK contains duplicate normalized path “${path}”.`, path)
        }
        records.set(path, { path, size, crc32: crc, offset, preload, dataFile, dataBaseOffset })
      }
    }
  }

  if (!reader.done) {
    throw new VpkPackageError('vpk-invalid-tree', 'VPK tree contains bytes after its final terminator.')
  }
  if (missingSegments.size > 0) {
    const names = [...missingSegments].sort()
    throw new VpkPackageError('vpk-missing-segments', `The VPK is missing ${names.length === 1 ? 'archive segment' : 'archive segments'}: ${names.join(', ')}.`)
  }
  return records
}

function buildVpkPath(directory: string, filename: string, extension: string): string {
  const safeDirectory = directory === ' ' ? '' : directory
  const safeExtension = extension === ' ' ? '' : extension
  const rawPath = `${safeDirectory ? `${safeDirectory}/` : ''}${filename}${safeExtension ? `.${safeExtension}` : ''}`
  try {
    return normalizeSourcePath(rawPath)
  } catch (error) {
    throw new VpkPackageError('vpk-path', `VPK contains unsafe path “${rawPath}”: ${String(error)}`, rawPath)
  }
}

function packageNameFromDirectoryFile(name: string): string {
  const dirMatch = /^(.*)_dir\.vpk$/i.exec(name)
  if (dirMatch) return dirMatch[1]
  return name.replace(/\.vpk$/i, '')
}

function assertRange(offset: number, length: number, fileSize: number, path: string): void {
  if (offset + length > fileSize) {
    throw new VpkPackageError('vpk-entry-range', `VPK entry “${path}” points outside its archive file.`, path)
  }
}

async function readFileRange(file: File, offset: number, length: number, path: string): Promise<Uint8Array> {
  assertRange(offset, length, file.size, path)
  const buffer = await file.slice(offset, offset + length).arrayBuffer()
  if (buffer.byteLength !== length) {
    throw new VpkPackageError('vpk-entry-range', `Could not read the complete requested range for “${path}”.`, path)
  }
  return new Uint8Array(buffer)
}

function joinBytes(preload: Uint8Array, archive: Uint8Array): Uint8Array {
  if (preload.byteLength === 0) return archive
  const combined = new Uint8Array(preload.byteLength + archive.byteLength)
  combined.set(preload)
  combined.set(archive, preload.byteLength)
  return combined
}

function formatCrc32(value: number): string {
  return `0x${value.toString(16).padStart(8, '0')}`
}

function formatBytes(value: number): string {
  return `${(value / MEBIBYTE).toLocaleString(undefined, { maximumFractionDigits: 1 })} MiB`
}
