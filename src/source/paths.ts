import { SourcePackageError } from './contracts';

const SUPPORTED_TEXTURE_EXTENSIONS = [
  'vtf',
  'tga',
  'png',
  'webp',
  'jpg',
  'jpeg',
] as const;

const SUPPORTED_TEXTURE_EXTENSION_SET = new Set<string>(SUPPORTED_TEXTURE_EXTENSIONS);
const SOURCE_EXTENSION_PATTERN = /\.(?:vtf|tga|psd|png|webp|jpe?g)$/i;

/**
 * Converts a path into a case-insensitive Source asset identity. Stricter than URL
 * normalization: no traversal, drive paths, control characters or absolute paths.
 */
export function normalizeSourcePath(input: string): string {
  if (input.length === 0) {
    throw new SourcePackageError('invalid-path', 'Source paths cannot be empty.');
  }
  if (hasControlCharacter(input)) {
    throw new SourcePackageError('invalid-path', 'Source paths cannot contain null bytes or control characters.', input);
  }

  const path = input.replace(/\\/g, '/');
  if (/^[a-z]:/i.test(path)) {
    throw new SourcePackageError('absolute-path', 'Drive-qualified paths are not valid Source paths.', input);
  }
  if (path.startsWith('/')) {
    throw new SourcePackageError('absolute-path', 'Absolute paths are not valid Source paths.', input);
  }

  const components: string[] = [];
  for (const component of path.split('/')) {
    if (component.length === 0) continue;
    if (component === '.' || component === '..') {
      throw new SourcePackageError('path-traversal', 'Source paths cannot contain relative traversal components.', input);
    }
    components.push(component);
  }
  if (components.length === 0) {
    throw new SourcePackageError('invalid-path', 'Source paths cannot be empty.', input);
  }
  return components.join('/').toLowerCase();
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.charCodeAt(index);
    if (codePoint < 0x20 || codePoint === 0x7f) return true;
  }
  return false;
}

/** Returns the extension without its dot for a canonical Source path. */
export function sourcePathExtension(path: string): string | undefined {
  const filename = path.slice(path.lastIndexOf('/') + 1);
  const extensionIndex = filename.lastIndexOf('.');
  if (extensionIndex <= 0 || extensionIndex === filename.length - 1) return undefined;
  return filename.slice(extensionIndex + 1).toLowerCase();
}

export function isSupportedTexturePath(path: string): boolean {
  const extension = sourcePathExtension(path);
  return extension !== undefined && SUPPORTED_TEXTURE_EXTENSION_SET.has(extension);
}

/** Recipe references occasionally contain a harmless leading separator, which archive paths may not. */
function normalizeReference(reference: string): string {
  return normalizeSourcePath(reference.replace(/^[\\/]+/, ''));
}

/**
 * Maps either a generated viewer URL (`textures/foo.webp`) or a Source
 * material reference into an extension-free `materials/...` asset identity.
 */
export function sourceTextureIdentity(reference: string): string {
  let path = normalizeReference(reference);
  if (path.startsWith('textures/')) path = path.slice('textures/'.length);
  else if (path.startsWith('materials/')) path = path.slice('materials/'.length);
  path = path.replace(SOURCE_EXTENSION_PATTERN, '');
  if (!path) {
    throw new SourcePackageError('invalid-texture-reference', 'Texture references must name a material.', reference);
  }
  return normalizeSourcePath(`materials/${path}`);
}

/**
 * Orders package texture lookup deterministically. Explicit supported
 * extensions are attempted before the documented Source-compatible priority.
 */
export function sourceTextureCandidates(reference: string): string[] {
  const normalized = normalizeReference(reference);
  const explicitExtension = sourcePathExtension(normalized);
  const identity = sourceTextureIdentity(normalized);
  // Generated viewer URLs end in .webp only as the built-in encoding, so that extension must
  // not outrank a package VTF.
  const generatedViewerUrl = normalized.startsWith('textures/');
  const extensions = !generatedViewerUrl && explicitExtension && SUPPORTED_TEXTURE_EXTENSION_SET.has(explicitExtension)
    ? [explicitExtension, ...SUPPORTED_TEXTURE_EXTENSIONS.filter((extension) => extension !== explicitExtension)]
    : SUPPORTED_TEXTURE_EXTENSIONS;
  return extensions.map((extension) => `${identity}.${extension}`);
}
