// Proto loader + proto_defs.vpd container parser.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.join(__dirname, '..', 'proto', 'tf_proto_def_messages.proto');

// Container defType values. The container tags each block with the ProtoDefTypes enum, not the
// CMsgProtoDefID.instance field numbers (9..12). The same values appear in CMsgProtoDefID.type.
export const DEF_TYPE = {
  PAINTKIT_VARIABLES: 6,
  PAINTKIT_OPERATION: 7,
  PAINTKIT_ITEM_DEFINITION: 8,
  PAINTKIT_DEFINITION: 9,
};

const MSG_FOR_DEFTYPE = {
  6: 'CMsgPaintKit_Variables',
  7: 'CMsgPaintKit_Operation',
  8: 'CMsgPaintKit_ItemDefinition',
  9: 'CMsgPaintKit_Definition',
};

// Remove custom options, extends and imports that protobufjs cannot resolve.
function stripProtoOptions(src) {
  let s = src;
  // Drop the descriptor import (we do not need descriptor.proto for decoding).
  s = s.replace(/import\s+"google\/protobuf\/descriptor\.proto"\s*;/g, '');
  s = s.replace(/extend\s+google\.protobuf\.\w+\s*\{[^}]*\}/g, '');
  s = s.replace(/^\s*option\s+[^;]*;/gm, '');
  // Field option brackets, which may span lines.
  s = s.replace(/\[[\s\S]*?\]/g, '');
  return s;
}

export function loadRoot() {
  const raw = fs.readFileSync(PROTO_PATH, 'utf8');
  const stripped = stripProtoOptions(raw);
  return protobuf.parse(stripped, { keepCase: true }).root;
}

// Parse the proto_defs.vpd container. Little-endian. Repeated blocks until EOF:
//   int32 defType; int32 numDefs; repeat numDefs: int32 size; byte[size] payload
// Returns { byType: { [defType]: [ {size, buffer} ] } }.
export function parseContainer(vpdPath) {
  const buf = fs.readFileSync(vpdPath);
  const byType = {};
  let off = 0;
  while (off + 8 <= buf.length) {
    const defType = buf.readInt32LE(off); off += 4;
    const numDefs = buf.readInt32LE(off); off += 4;
    if (numDefs < 0 || numDefs > 1000000) {
      throw new Error(`Suspicious numDefs=${numDefs} at offset ${off - 4} (defType=${defType})`);
    }
    const list = byType[defType] || (byType[defType] = []);
    for (let i = 0; i < numDefs; i++) {
      const size = buf.readInt32LE(off); off += 4;
      if (size < 0 || off + size > buf.length) {
        throw new Error(`Bad size=${size} at offset ${off - 4} for defType=${defType} idx=${i}`);
      }
      const payload = buf.subarray(off, off + size);
      off += size;
      list.push({ size, buffer: payload });
    }
  }
  return { byType };
}

// Decode all payloads of the given container into plain JS objects, in container order.
export function decodeType(root, byType, defType) {
  const typeName = MSG_FOR_DEFTYPE[defType];
  if (!typeName) throw new Error(`No message mapping for defType ${defType}`);
  const Msg = root.lookupType(typeName);
  const list = byType[defType] || [];
  const out = [];
  for (const { buffer } of list) {
    const decoded = Msg.decode(buffer);
    const obj = Msg.toObject(decoded, {
      longs: Number,
      enums: Number,
      bytes: String,
      defaults: false,
      arrays: false,
      objects: false,
    });
    out.push(obj);
  }
  return out;
}
