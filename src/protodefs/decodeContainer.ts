// Container decoding: defType message mapping, the cached schema root and raw block decode.
import { Root } from 'protobufjs/light';

import { parseProtoDefGroups, type ProtoDefGroup } from './container';
import type { ItemDefinitionMsg, OperationMsg, PaintkitDefinitionMsg } from './messages';
import schemaJson from './schema.generated.json';

// Container defType values (tools/lib/proto.mjs DEF_TYPE / MSG_FOR_DEFTYPE).

export const DEF_TYPE = {
  PAINTKIT_OPERATION: 7,
  PAINTKIT_ITEM_DEFINITION: 8,
  PAINTKIT_DEFINITION: 9,
} as const;

export const MSG_FOR_DEFTYPE: Record<number, string> = {
  7: 'CMsgPaintKit_Operation',
  8: 'CMsgPaintKit_ItemDefinition',
  9: 'CMsgPaintKit_Definition',
};

// toObject() runs with arrays: false, so a repeated field with one entry decodes to the
// bare value. Many<T> models that, and many() restores an array.
const TO_OBJECT_OPTIONS = {
  longs: Number, enums: Number, bytes: String, defaults: false, arrays: false, objects: false,
};

let cachedRoot: Root | null = null;

export function loadRoot(): Root {
  if (cachedRoot) return cachedRoot;
  cachedRoot = Root.fromJSON(schemaJson);
  return cachedRoot;
}

function decodeType<T>(groups: readonly ProtoDefGroup[], defType: number): T[] {
  const Msg = loadRoot().lookupType(MSG_FOR_DEFTYPE[defType]);
  const out: T[] = [];
  for (const group of groups) {
    if (group.defType !== defType) continue;
    for (const payload of group.payloads) out.push(Msg.toObject(Msg.decode(payload), TO_OBJECT_OPTIONS) as T);
  }
  return out;
}

// Raw decoded blocks, before definitions are resolved into kits. Shared by the .vpd path
// (every defType) and the JSON path (defTypes 7 and 8 from the base, 9 from fragments).
export interface RawDecoded {
  operations: OperationMsg[];
  itemDefs: ItemDefinitionMsg[];
  defs: PaintkitDefinitionMsg[];
}

export function decodeBaseContainer(bytes: Uint8Array): RawDecoded {
  const groups = parseProtoDefGroups(bytes);
  return {
    operations: decodeType<OperationMsg>(groups, DEF_TYPE.PAINTKIT_OPERATION),
    itemDefs: decodeType<ItemDefinitionMsg>(groups, DEF_TYPE.PAINTKIT_ITEM_DEFINITION),
    defs: decodeType<PaintkitDefinitionMsg>(groups, DEF_TYPE.PAINTKIT_DEFINITION),
  };
}
