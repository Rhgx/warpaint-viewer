import type { OperationGraph, OperationGraphEdge } from '../types';
import { CONTAINER_KINDS, findOperationGraphNode, makeEdge } from '../operationGraph';
import {
  diagnosticResult,
  editFailure,
  editSuccess,
  incomingEdges,
  isVariadicTarget,
  mutableGraph,
  portAt,
  setOrderedInputs,
  type OperationGraphEditDiagnostic,
  type OperationGraphEditResult,
} from './core';

function reaches(graph: OperationGraph, start: string, goal: string): boolean {
  const visited = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || visited.has(current)) continue;
    if (current === goal) return true;
    visited.add(current);
    for (const edge of graph.edges) {
      if (edge.source === current && edge.target !== graph.outputId) stack.push(edge.target);
    }
  }
  return false;
}

function guardConnection(
  graph: OperationGraph,
  sourceId: string,
  targetId: string,
  inputIndex: number,
): OperationGraphEditDiagnostic | undefined {
  const source = findOperationGraphNode(graph, sourceId);
  const target = findOperationGraphNode(graph, targetId);
  if (!source) return { code: 'missing-node', severity: 'error', message: `Source node ${sourceId} does not exist.`, nodeId: sourceId };
  if (!target) return { code: 'missing-node', severity: 'error', message: `Target node ${targetId} does not exist.`, nodeId: targetId };
  if (source.kind === 'output') return { code: 'invalid-source', severity: 'error', message: 'The synthetic output cannot be used as a connection source.', nodeId: sourceId };
  if (source.outputType === 'none') return { code: 'invalid-source', severity: 'error', message: `${source.label} has no output port.`, nodeId: sourceId };
  if (target.kind !== 'output' && !CONTAINER_KINDS.has(target.kind)) {
    return { code: 'invalid-target', severity: 'error', message: `${target.label} does not accept graph inputs.`, nodeId: targetId };
  }
  if (!Number.isInteger(inputIndex) || inputIndex < 0) {
    return { code: 'invalid-input-index', severity: 'error', message: 'Connection input index must be a non-negative integer.', nodeId: targetId };
  }
  if (!portAt(target, inputIndex)) {
    return { code: 'invalid-input-index', severity: 'error', message: `Input ${inputIndex} does not exist on ${target.label}.`, nodeId: targetId };
  }
  if (graph.edges.some((edge) => edge.target === targetId && edge.inputIndex === inputIndex)) {
    return { code: 'occupied-input', severity: 'error', message: `${target.label} input ${inputIndex + 1} is already connected.`, nodeId: targetId };
  }
  if (graph.edges.some((edge) => edge.source === sourceId)) {
    return { code: 'multiple-parents', severity: 'error', message: `${source.label} already has a parent. Duplicate the subtree before reusing it.`, nodeId: sourceId };
  }
  if (sourceId === targetId || reaches(graph, targetId, sourceId)) {
    return { code: 'cycle', severity: 'error', message: `Connecting ${source.label} to ${target.label} would create a cycle.`, nodeId: targetId };
  }
  if (target.kind === 'output' && source.outputType === 'mask') {
    return { code: 'invalid-root-type', severity: 'error', message: `${source.label} produces a mask and cannot be a final paint output.`, nodeId: sourceId };
  }
  return undefined;
}

function advisoryForConnection(
  graph: OperationGraph,
  sourceId: string,
  targetId: string,
  inputIndex: number,
): OperationGraphEditDiagnostic | undefined {
  const source = findOperationGraphNode(graph, sourceId);
  const target = findOperationGraphNode(graph, targetId);
  const targetPort = target ? portAt(target, inputIndex) : undefined;
  if (!source || !target || !targetPort) return undefined;
  const roleCrossing = (source.outputType === 'texture' && targetPort.type === 'mask')
    || (source.outputType === 'mask' && targetPort.type === 'texture');
  if (!roleCrossing) return undefined;
  return {
    code: 'invalid-port-type',
    severity: 'warning',
    message: `${target.label} input ${inputIndex + 1} crosses the advisory ${targetPort.type}/${source.outputType} role; both stages produce RGBA data.`,
    nodeId: targetId,
  };
}

export function connectOperationGraph(
  graph: OperationGraph,
  sourceId: string,
  targetId: string,
  inputIndex: number,
): OperationGraphEditResult<undefined> {
  const diagnostic = guardConnection(graph, sourceId, targetId, inputIndex);
  if (diagnostic) return diagnosticResult(graph, diagnostic);
  const mutable = mutableGraph(graph);
  const sourceType = findOperationGraphNode(graph, sourceId)?.outputType ?? 'unknown';
  mutable.edges.push(makeEdge(sourceId, targetId, inputIndex, sourceType));
  const advisory = advisoryForConnection(graph, sourceId, targetId, inputIndex);
  return editSuccess(mutable, undefined, advisory ? [advisory] : []);
}

export function reconnectOperationGraph(
  graph: OperationGraph,
  edgeIdValue: string,
  sourceId: string,
  targetId: string,
  inputIndex: number,
): OperationGraphEditResult<undefined> {
  if (!graph.edges.some((edge) => edge.id === edgeIdValue)) {
    return editFailure(graph, 'missing-edge', `Edge ${edgeIdValue} does not exist.`);
  }
  const withoutEdge: OperationGraph = { ...graph, edges: graph.edges.filter((edge) => edge.id !== edgeIdValue) };
  const result = connectOperationGraph(withoutEdge, sourceId, targetId, inputIndex);
  return result.ok ? result : { ...result, graph };
}

/** Remove one connection. The returned graph may be temporarily incomplete and can be validated by the caller. */
export function disconnectOperationGraph(
  graph: OperationGraph,
  edgeIdValue: string,
): OperationGraphEditResult<undefined> {
  if (!graph.edges.some((edge) => edge.id === edgeIdValue)) {
    return editFailure(graph, 'missing-edge', `Edge ${edgeIdValue} does not exist.`);
  }
  const mutable = mutableGraph(graph);
  mutable.edges = mutable.edges.filter((edge) => edge.id !== edgeIdValue);
  return editSuccess(mutable, undefined);
}

/** Reorder the ordered inputs of a variadic combine node, or the ordered paint roots. */
export function reorderOperationGraphInputs(
  graph: OperationGraph,
  targetId: string,
  order: readonly string[],
): OperationGraphEditResult<undefined> {
  const target = findOperationGraphNode(graph, targetId);
  if (!target) return editFailure(graph, 'missing-node', `Target node ${targetId} does not exist.`, targetId);
  if (!isVariadicTarget(target)) {
    return editFailure(graph, 'invalid-target', `${target.label} does not have ordered variadic inputs.`, targetId);
  }
  const current = incomingEdges(graph, targetId);
  if (order.length !== current.length) {
    return editFailure(graph, 'invalid-order', `Expected ${current.length} input IDs, received ${order.length}.`, targetId);
  }
  const bySource = new Map(current.map((edge) => [edge.source, edge]));
  const selected: OperationGraphEdge[] = [];
  for (const sourceId of order) {
    const edge = bySource.get(sourceId);
    if (!edge || selected.includes(edge)) {
      return editFailure(graph, 'invalid-order', 'Input order must contain every existing input exactly once.', targetId);
    }
    selected.push(edge);
  }
  const mutable = mutableGraph(graph);
  setOrderedInputs(mutable, targetId, selected);
  return editSuccess(mutable, undefined);
}
