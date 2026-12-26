// Main-thread ProtoDefSource. Decoding runs in protodefs.worker.ts to keep the container
// off the main thread; decoder.ts runs in-process when Workers are unavailable or the worker
// dies. An error the worker reports for one request goes back to the caller instead.

import { AppError } from '../errors';
import type { DecodedContainer } from './decoderShared';
import type { KitQuery } from './kitQueries';
import type { Team } from '../data/types';
import type {
  ProtoDefIndex, ProtoDefJsonFragment, ProtoDefKitBundle, ProtoDefKitWeaponSlot, ProtoDefOpenOptions,
  ProtoDefRecipe, ProtoDefRecipeWithProvenance, ProtoDefSource,
} from './types';

interface WorkerSuccess {
  id: number;
  ok: true;
  result: unknown;
}

interface WorkerFailure {
  id: number;
  ok: false;
  message: string;
  /** Present when the worker threw an AppError; see fail() in protodefs.worker.ts. */
  appError?: Pick<AppError, 'code' | 'userMessage' | 'technicalDetail' | 'path' | 'location'>;
}

/** A failure of one request that must reach its caller. The in-process fallback cannot help, so nothing falls back. */
class RequestFailure {
  readonly error: Error;

  constructor(error: Error) { this.error = error; }
}

function workerError({ appError, message }: WorkerFailure): Error {
  return appError ? new AppError(appError.code, appError.userMessage, appError) : new Error(message);
}

function rethrowRequestFailure(cause: unknown): void {
  if (cause instanceof RequestFailure) throw cause.error;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

// The last open call, decoded again on this thread if the worker dies.
type LastOpen =
  | { kind: 'bytes'; bytes: Uint8Array; options: ProtoDefOpenOptions }
  | { kind: 'json'; baseBytes: Uint8Array; fragments: ProtoDefJsonFragment[]; options: ProtoDefOpenOptions };

class ProtoDefClient implements ProtoDefSource {
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextRequestId = 1;
  private pending = new Map<number, PendingRequest>();
  // Cached so a dead worker can be swapped for the in-process fallback mid-session.
  private lastOpen: LastOpen | null = null;
  /** The base the worker has decoded and kept, so it is not sent or decoded again. */
  private workerBase: Uint8Array | null = null;
  /** The container decoded on this thread, once the worker is missing or dead. */
  private fallback: DecodedContainer | null = null;

  private createWorker(): Worker | null {
    if (this.workerDisabled) return null;
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') { this.workerDisabled = true; return null; }
    try {
      const worker = new Worker(new URL('./protodefs.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerSuccess | WorkerFailure>) => {
        const message = event.data;
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        if (message.ok) request.resolve(message.result);
        else request.reject(new RequestFailure(workerError(message)));
      };
      worker.onerror = () => this.disableWorkerAndFallBack();
      worker.onmessageerror = () => this.disableWorkerAndFallBack();
      this.worker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private disableWorkerAndFallBack(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerBase = null;
    this.workerDisabled = true;
    const pending = [...this.pending.values()];
    this.pending.clear();
    // Fail in-flight requests so callers can retry; they would otherwise hang.
    for (const request of pending) request.reject(new Error('The proto_defs worker terminated unexpectedly.'));
  }

  /** Decodes on this thread. The fallback is only set once that worked, so a failed decode is retried. */
  private async openInProcess(open: LastOpen): Promise<DecodedContainer> {
    const { decodeProtoDefs, decodeProtoDefsFromJson } = await import('./decoder');
    this.fallback = open.kind === 'bytes'
      ? decodeProtoDefs(open.bytes, open.options)
      : decodeProtoDefsFromJson(open.baseBytes, open.fragments, open.options);
    return this.fallback;
  }

  private async queryInProcess(query: KitQuery) {
    const decoded = this.fallback ?? (this.lastOpen && await this.openInProcess(this.lastOpen));
    if (!decoded) return null;
    const { runKitQuery } = await import('./kitQueries');
    return runKitQuery(decoded, query);
  }

  private post(worker: Worker, message: Record<string, unknown>, transfer?: Transferable[]): Promise<unknown> {
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...message }, transfer ?? []);
    });
  }

  async open(bytes: Uint8Array, options: ProtoDefOpenOptions): Promise<ProtoDefIndex> {
    const open: LastOpen = { kind: 'bytes', bytes, options };
    this.lastOpen = open;
    const worker = this.createWorker();
    if (!worker) return (await this.openInProcess(open)).index;
    try {
      // Copy so the caller's bytes survive a failed postMessage and the in-process fallback.
      const transferable = bytes.slice().buffer;
      return (await this.post(worker, { kind: 'open', bytes: transferable, options }, [transferable])) as ProtoDefIndex;
    } catch (cause) {
      rethrowRequestFailure(cause);
      return (await this.openInProcess(open)).index;
    }
  }

  async openJsonFragments(
    baseBytes: Uint8Array,
    fragments: ProtoDefJsonFragment[],
    options: ProtoDefOpenOptions,
  ): Promise<ProtoDefIndex> {
    const open: LastOpen = { kind: 'json', baseBytes, fragments, options };
    this.lastOpen = open;
    const worker = this.createWorker();
    if (!worker) return (await this.openInProcess(open)).index;
    try {
      if (this.workerBase === baseBytes) return (await this.post(worker, { kind: 'openJson', fragments, options })) as ProtoDefIndex;
      // Same copy as open().
      const transferable = baseBytes.slice().buffer;
      const index = (await this.post(worker, { kind: 'openJson', baseBytes: transferable, fragments, options }, [transferable])) as ProtoDefIndex;
      this.workerBase = baseBytes;
      return index;
    } catch (cause) {
      rethrowRequestFailure(cause);
      return (await this.openInProcess(open)).index;
    }
  }

  // Once the in-process fallback is active it serves every call. Otherwise the
  // worker runs the request, and a dead or missing worker falls back for it. A request
  // the worker itself rejects is not a dead worker, so its error is thrown as it is.
  private async dispatch<T>(query: KitQuery): Promise<T | null> {
    if (this.fallback || !this.worker) return (await this.queryInProcess(query)) as T | null;
    try {
      return (await this.post(this.worker, query)) as T | null;
    } catch (cause) {
      rethrowRequestFailure(cause);
      return (await this.queryInProcess(query)) as T | null;
    }
  }

  async resolveRecipe(defindex: number, weaponKey: string, team: Team, wearIndex: number): Promise<ProtoDefRecipe | null> {
    return this.dispatch({ kind: 'resolveRecipe', defindex, weaponKey, team, wearIndex });
  }

  async resolveRecipeWithProvenance(
    defindex: number,
    weaponKey: string,
    team: Team,
    wearIndex: number,
  ): Promise<ProtoDefRecipeWithProvenance | null> {
    return this.dispatch({ kind: 'resolveRecipeWithProvenance', defindex, weaponKey, team, wearIndex });
  }

  async exportKitBundle(defindex: number): Promise<ProtoDefKitBundle | null> {
    return this.dispatch({ kind: 'exportKitBundle', defindex });
  }

  async exportKitWeaponSlots(defindex: number): Promise<ProtoDefKitWeaponSlot[] | null> {
    return this.dispatch({ kind: 'exportKitWeaponSlots', defindex });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerBase = null;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const request of pending) request.reject(new RequestFailure(new Error('The definitions were closed before this finished.')));
    this.fallback = null;
    this.lastOpen = null;
  }
}

export function createProtoDefSource(): ProtoDefSource {
  return new ProtoDefClient();
}
