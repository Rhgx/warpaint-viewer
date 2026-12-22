// Loads the game's own compressed textures, which the GPU reads as they are.
import { decodeGameTextureParts, type GameTexture } from './gameTextureFormat';

type Reply = { id: number; texture: GameTexture } | { id: number; error: string };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (texture: GameTexture) => void; reject: (cause: Error) => void }>();

function startWorker(): Worker {
  const created = new Worker(new URL('./gameTextures.worker.ts', import.meta.url), { type: 'module' });
  created.onmessage = ({ data }: MessageEvent<Reply>) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    if ('error' in data) request?.reject(new Error(data.error));
    else request?.resolve(data.texture);
  };
  created.onerror = () => {
    created.terminate();
    worker = null;
    for (const request of pending.values()) request.reject(new Error('The texture worker stopped.'));
    pending.clear();
  };
  return created;
}

/** Unpacks consecutive parts of one texture, largest first, off the main thread. */
export function unpackGameTexture(parts: ArrayBuffer[]): Promise<GameTexture> {
  if (typeof Worker === 'undefined') return decodeGameTextureParts(parts);
  worker ??= startWorker();
  const target = worker;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    target.postMessage({ id, parts }, parts);
  });
}
