declare global {
  interface Window {
    /** Chromium only. */
    showOpenFilePicker?: (options: {
      id: string;
      startIn?: FileSystemHandle;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle[]>;
  }
  interface DataTransferItem {
    /** Chromium only. */
    getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
  }
}

// Without file handles, spotting a save means reading the whole file again.
const MAX_REREAD_BYTES = 128 * 1024 * 1024;

/** The file on disk behind a texture. The texture reloads when the stamp changes. */
export interface TextureLink {
  name: string;
  stamp: string;
  read: () => Promise<{ file: File; stamp: string }>;
  handle?: FileSystemFileHandle;
}

const entryOf = (file: File) => new DataTransfer().items.add(file)?.webkitGetAsEntry();

/** False in Chromium with file access turned off, as in Brave by default. */
export const canLinkFiles = () => 'showOpenFilePicker' in window || Boolean(entryOf(new File([], 'probe')));

export interface PickedTexture {
  file: File;
  link?: TextureLink;
}

export async function linkHandle(handle: FileSystemFileHandle): Promise<PickedTexture> {
  const read = async () => {
    const file = await handle.getFile();
    return { file, stamp: `${file.lastModified}:${file.size}` };
  };
  const { file, stamp } = await read();
  return { file, link: { name: handle.name, stamp, read, handle } };
}

/** Links a file from a plain input or drop. Works in Firefox and Safari, whose file entries read the file as it is now. */
export async function linkFile(file: File): Promise<PickedTexture> {
  const entry = entryOf(file);
  if (!entry?.isFile || file.size > MAX_REREAD_BYTES) return { file };
  const read = async () => {
    const current = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    // Copied, as Firefox keeps reporting the size and date from when the file was picked.
    const bytes = await current.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-1', bytes);
    return { file: new File([bytes], file.name, { type: file.type }), stamp: new Uint8Array(digest).join() };
  };
  try {
    const { file: copy, stamp } = await read();
    return { file: copy, link: { name: file.name, stamp, read } };
  } catch {
    return { file };
  }
}

/** Call it before any await, as the drop's items do not outlive the event. */
export async function linkDroppedFile(file: File, items: DataTransferItemList): Promise<PickedTexture> {
  const item = [...items].find((entry) => entry.kind === 'file');
  const handle = await item?.getAsFileSystemHandle?.().catch(() => null);
  return handle?.kind === 'file' ? linkHandle(handle as FileSystemFileHandle) : linkFile(file);
}
