import type { OperationNodeMsg, OperationStageMsg } from '../../../protodefs/messages';
import type { OperationGraph, OperationStageKind } from '../types';
import {
  CONTAINER_KINDS,
  inputPortsFor as portsFor,
  labelFor,
  outputTypeOf,
} from '../operationGraph';
import {
  editSuccess,
  mutableGraph,
  uniqueId,
  type OperationGraphEditResult,
} from './core';

export interface CreatedOperationGraphNode {
  readonly nodeId: string;
}

function defaultRaw(kind: OperationStageKind): OperationNodeMsg {
  const stage: OperationStageMsg = {};
  switch (kind) {
    case 'texture_lookup': stage.texture_lookup = {}; break;
    case 'select': stage.select = {}; break;
    case 'combine_add': stage.combine_add = { operation_node: [] }; break;
    case 'combine_multiply': stage.combine_multiply = { operation_node: [] }; break;
    case 'combine_lerp': stage.combine_lerp = { operation_node: [] }; break;
    case 'apply_sticker': stage.apply_sticker = { operation_node: [] }; break;
  }
  return { stage };
}

/** Add one editable authored operation stage. The node starts detached until connected. */
export function createOperationGraphNode(
  graph: OperationGraph,
  kind: OperationStageKind,
): OperationGraphEditResult<CreatedOperationGraphNode> {
  const mutable = mutableGraph(graph);
  const id = uniqueId(new Set(mutable.nodes.map((node) => node.id)), kind);
  const raw = defaultRaw(kind);
  mutable.nodes.push({
    id,
    kind,
    label: labelFor(kind, raw),
    raw,
    sourcePath: ['graph', 'generated', kind, id],
    outputType: outputTypeOf(kind),
    inputPorts: portsFor(kind, 0),
    locked: false,
    ...(CONTAINER_KINDS.has(kind) ? { childrenShape: 'array' as const } : {}),
  });
  return editSuccess(mutable, { nodeId: id });
}
