import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';

import { sanitizePackName } from '../../export/plan';
import { spliceProtoDefBundle } from '../../export/protoWrite';
import { isRecord } from '../../isRecord';
import { decodeBaseContainer } from '../../protodefs/decodeContainer';
import {
  classifyProtoDefFragment,
  headerDefindex,
  normalizeProtoDefFragments,
  renumberDefindexes,
  SYNTHETIC_DEFINDEX_BASE,
} from '../../protodefs/jsonFragments';
import type { NormalizedProtoDefFragment } from '../../protodefs/jsonFragments';
import type { ProtoDefJsonFragment, ProtoDefKitBundle } from '../../protodefs/types';
import { PACKAGE_PROTO_DEFS_PATH } from '../../protodefs/types';
import type { SourcePackage } from '../../source/contracts';
import { kitMessages, serializeProtoDefKitBundle, type KitMessage } from './jsonExport';

const MAX_FRAGMENT_ENTRIES = 128;
const MAX_FRAGMENT_BYTES = 8 * 1024 * 1024;

export interface EditedPackageExport {
  blob: Blob;
  fileName: string;
  replacedPaths: readonly string[];
  addedPaths: readonly string[];
}

export interface ExportEditedPackageOptions {
  package?: SourcePackage | null;
  name?: string;
}

function downloadName(pkg: SourcePackage | null | undefined, requestedName?: string): string {
  const source = pkg?.name.replace(/\.(?:zip|vpk)$/i, '') || requestedName || 'warpaint';
  return `${sanitizePackName(source)}-edited.zip`;
}

/** The package's proto_defs JSON files, with placeholder ids resolved as on import. */
async function readPackageFragments(pkg: SourcePackage): Promise<NormalizedProtoDefFragment[]> {
  const found: ProtoDefJsonFragment[] = [];
  for (const entry of pkg.entries.values()) {
    if (found.length >= MAX_FRAGMENT_ENTRIES) break;
    if (!entry.path.endsWith('.json') || entry.size > MAX_FRAGMENT_BYTES) continue;
    try {
      const text = new TextDecoder().decode(await pkg.read(entry.path));
      if (classifyProtoDefFragment(text)) found.push({ name: entry.path, text });
    } catch {
      // Unreadable or unrelated JSON is copied unchanged below.
    }
  }
  return normalizeProtoDefFragments(found);
}

const sameId = (left: KitMessage, right: KitMessage): boolean => (
  left.kind === right.kind && headerDefindex(left.value) === headerDefindex(right.value)
);

const headerName = (value: Record<string, unknown>): unknown => (
  isRecord(value.header) ? value.header.name : undefined
);

/**
 * The bundle as it can be written into the package. An id alone does not identify a paint, since placeholders
 * are always numbered from one base and new paints take the next free id. So a paint whose names differ from
 * the package's files is another paint, and gets new ids where the two clash.
 */
function bundleForPackage(bundle: ProtoDefKitBundle, packaged: readonly NormalizedProtoDefFragment[]): ProtoDefKitBundle {
  const copy = structuredClone(bundle);
  const messages = kitMessages(copy);
  const clashes = messages.map((message) => packaged.filter((entry) => sameId(entry, message)));
  const inPackage = clashes.flat().some(({ kind }) => kind === 'definition') && messages.every(({ value }, index) => (
    clashes[index].every((entry) => headerName(entry.value) === headerName(value))
  ));
  if (inPackage) return bundle;

  let lastId = Math.max(
    SYNTHETIC_DEFINDEX_BASE,
    ...[...packaged, ...messages].map(({ value }) => headerDefindex(value) ?? 0),
  );
  const newIds = new Map<string, number>();
  messages.forEach(({ kind, value }, index) => {
    if (clashes[index].length > 0) newIds.set(`${kind}:${headerDefindex(value)}`, lastId += 1);
  });
  for (const message of messages) renumberDefindexes(message, (id, kind) => newIds.get(`${kind}:${id}`) ?? id);
  return copy;
}

/** A path no package file has. ZIP entries cannot share one. */
function freePath(pkg: SourcePackage, path: string): string {
  let free = path;
  for (let copy = 2; pkg.has(free); copy += 1) free = path.replace(/\.json$/, `_${copy}.json`);
  return free;
}

/**
 * Rebuilds the mounted package as one ZIP, replacing only the selected kit's definitions.
 * Entries are read lazily, so no second expanded copy of the package is kept.
 */
export async function exportEditedPackage(
  bundle: ProtoDefKitBundle,
  options: ExportEditedPackageOptions = {},
): Promise<EditedPackageExport> {
  const pkg = options.package ?? null;
  const replacements = new Map<string, Uint8Array | string>();
  const added = new Map<string, string>();

  if (pkg?.has(PACKAGE_PROTO_DEFS_PATH)) {
    const baseBytes = await pkg.read(PACKAGE_PROTO_DEFS_PATH);
    const targetDefindex = headerDefindex(bundle.definition);
    // Another paint can hold the same id, so the name must match too before it is overwritten.
    const inPackage = decodeBaseContainer(baseBytes).defs.some(({ header }) => (
      header.defindex === targetDefindex && header.name === headerName(bundle.definition)
    ));
    let result;
    if (inPackage) {
      try {
        result = spliceProtoDefBundle({ baseBytes, bundle, mode: 'overwrite', targetDefindex });
      } catch {
        // The package's version has other weapon slots or wears, so it cannot be overwritten.
      }
    }
    result ??= spliceProtoDefBundle({ baseBytes, bundle, mode: 'append' });
    replacements.set(PACKAGE_PROTO_DEFS_PATH, result.bytes);
  } else if (pkg) {
    const packaged = await readPackageFragments(pkg);
    for (const fragment of serializeProtoDefKitBundle(bundleForPackage(bundle, packaged), options).fragments) {
      const replaced = packaged.filter(({ kind, value }) => kind === fragment.kind && headerDefindex(value) === fragment.defindex);
      for (const { name } of replaced) replacements.set(name, fragment.text);
      if (replaced.length === 0) added.set(freePath(pkg, `definitions/${fragment.name}`), fragment.text);
    }
  } else {
    for (const fragment of serializeProtoDefKitBundle(bundle, options).fragments) added.set(`definitions/${fragment.name}`, fragment.text);
  }

  const writer = new ZipWriter(new BlobWriter('application/zip'));
  if (pkg) {
    for (const entry of [...pkg.entries.values()].sort((left, right) => left.path.localeCompare(right.path))) {
      const replacement = replacements.get(entry.path);
      if (typeof replacement === 'string') await writer.add(entry.path, new TextReader(replacement));
      else await writer.add(entry.path, new Uint8ArrayReader(replacement ?? await pkg.read(entry.path)));
    }
  }
  for (const [path, text] of added) await writer.add(path, new TextReader(text));
  return {
    blob: await writer.close(),
    fileName: downloadName(pkg, options.name),
    replacedPaths: [...replacements.keys()],
    addedPaths: [...added.keys()],
  };
}
