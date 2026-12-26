interface WorkerFailure {
  id: number;
  ok: false;
  message: string;
}

interface PendingRequest<Result> {
  fallback: () => Promise<Result>;
  resolve: (value: Result) => void;
  reject: (cause: unknown) => void;
}

/**
 * Sends requests to one worker, started on first use. If its script fails to load, every open and
 * later request runs its fallback instead.
 */
export function createWorkerClient<Result, Failure extends WorkerFailure = WorkerFailure>(
  startWorker: () => Worker,
  toError: (failure: Failure) => Error = ({ message }) => new Error(message),
) {
  const pending = new Map<number, PendingRequest<Result>>();
  let worker: Worker | null = null;
  let disabled = false;
  let nextId = 1;

  const disable = () => {
    worker?.terminate();
    worker = null;
    disabled = true;
    const requests = [...pending.values()];
    pending.clear();
    for (const { fallback, resolve, reject } of requests) void fallback().then(resolve, reject);
  };

  const start = () => {
    const started = startWorker();
    started.onmessage = ({ data: reply }: MessageEvent<{ id: number; ok: true; result: Result } | Failure>) => {
      const request = pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id);
      if (reply.ok) request.resolve(reply.result);
      else request.reject(toError(reply));
    };
    started.onerror = disable;
    started.onmessageerror = disable;
    return started;
  };

  return (message: object, transfer: Transferable[], fallback: () => Promise<Result>): Promise<Result> => {
    if (disabled) return fallback();
    const target = (worker ??= start());
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { fallback, resolve, reject });
      target.postMessage({ ...message, id }, transfer);
    });
  };
}
