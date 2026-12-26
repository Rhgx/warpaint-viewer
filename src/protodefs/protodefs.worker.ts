/// <reference lib="webworker" />

// Thin message plumbing over decoder.ts. The decoded container is tens of megabytes of
// plain objects; holding it here keeps the main thread's heap small, and terminating the
// worker frees it.

import { decodeBaseContainer, type RawDecoded } from './decodeContainer';
import { decodeProtoDefs, overlayJsonFragments } from './decoder';
import { runKitQuery, type KitQuery } from './kitQueries';
import { AppError } from '../errors';
import type { DecodedContainer } from './decoderShared';
import type { ProtoDefJsonFragment, ProtoDefOpenOptions } from './types';

interface OpenRequest {
  id: number;
  kind: 'open';
  bytes: ArrayBuffer;
  options: ProtoDefOpenOptions;
}

interface OpenJsonRequest {
  id: number;
  kind: 'openJson';
  /** Left out when the base is the one sent last. */
  baseBytes?: ArrayBuffer;
  fragments: ProtoDefJsonFragment[];
  options: ProtoDefOpenOptions;
}

type Request = OpenRequest | OpenJsonRequest | ({ id: number } & KitQuery);

let decoded: DecodedContainer | null = null;
// Decoding the base is nearly all the work of opening fragments, and editing opens them on every change.
let base: RawDecoded | null = null;

function reply(id: number, result: unknown): void {
  self.postMessage({ id, ok: true, result });
}

function fail(id: number, cause: unknown): void {
  const message = cause instanceof Error ? cause.message : 'Failed to process the proto_defs container.';
  // An AppError's code and location do not survive postMessage as a class, so its fields travel as plain data.
  const appError = cause instanceof AppError
    ? { code: cause.code, userMessage: cause.userMessage, technicalDetail: cause.technicalDetail, path: cause.path, location: cause.location }
    : undefined;
  self.postMessage({ id, ok: false, message, appError });
}

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    switch (request.kind) {
      case 'open': {
        decoded = decodeProtoDefs(new Uint8Array(request.bytes), request.options);
        reply(request.id, decoded.index);
        break;
      }
      case 'openJson': {
        if (request.baseBytes) base = decodeBaseContainer(new Uint8Array(request.baseBytes));
        if (!base) throw new Error('No base definitions were supplied.');
        decoded = overlayJsonFragments(base, request.fragments, request.options);
        reply(request.id, decoded.index);
        break;
      }
      default:
        reply(request.id, decoded && runKitQuery(decoded, request));
    }
  } catch (cause) {
    fail(request.id, cause);
  }
};
