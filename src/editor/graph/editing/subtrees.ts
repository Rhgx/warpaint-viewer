import type { OperationGraph, OperationGraphNode } from '../types';
import { validateOperationGraph } from '../validation';
import { findOperationGraphNode, makeEdge } from '../operationGraph';
import {
  editFailure,
  editSuccess,
  immutableGraph,
  incomingEdges,
  isVariadicTarget,
  mutableGraph,
  setOrderedInputs,
  uniqueId,
  type OperationGraphEditDiagnostic,
  type OperationGraphEditResult,
} from './core';

export interface DuplicatedOperationGraphSubtree {
  readonly rootId: string;
  readonly nodeIds: readonly string[];
}

export interface DeletedOperationGraphSubtree {
  readonly deletedNodeIds: readonly string[];
}

export interface DeleteOperationGraphSubtreeOptions {
  /** Permit a deliberately incomplete graph. This is useful for editors with a staged repair flow. */
  readonly allowInvalid?: boolean;
}

function validationDiagnostics(graph: OperationGraph): readonly OperationGraphEditDiagnostic[] {
  return validateOperationGraph(graph).diagnostics;
}

/** Duplicate a node and every incoming descendant as a detached, independently editable subtree. */
export function duplicateOperationGraphSubtree(
  graph: OperationGraph,
  nodeId: string,
): OperationGraphEditResult<DuplicatedOperationGraphSubtree> {
  const root = findOperationGraphNode(graph, nodeId);
  if (!root) return editFailure(graph, 'missing-node', `Node ${nodeId} does not exist.`, nodeId);
  if (root.kind === 'output') return editFailure(graph, 'cannot-duplicate', 'The synthetic output cannot be duplicated.', nodeId);
  const mutable = mutableGraph(graph);
  const usedIds = new Set(mutable.nodes.map((node) => node.id));
  const createdIds: string[] = [];
  const duplicateNode = (original: OperationGraphNode): string => {
    const id = uniqueId(usedIds, original.kind, original.id);
    usedIds.add(id);
    mutable.nodes.push({
      ...original,
      id,
      raw: structuredClone(original.raw),
      sourcePath: [...original.sourcePath, 'duplicate', id],
      children: [],
    });
    createdIds.push(id);
    for (const { source, inputIndex } of incomingEdges(graph, original.id)) {
      const child = findOperationGraphNode(graph, source);
      if (child) mutable.edges.push(makeEdge(duplicateNode(child), id, inputIndex, child.outputType));
    }
    return id;
  };
  const duplicatedRoot = duplicateNode(root);
  return editSuccess(mutable, { rootId: duplicatedRoot, nodeIds: createdIds });
}

/** Delete a node's entire incoming subtree, repairing variadic ordering when the result remains valid. */
export function deleteOperationGraphSubtree(
  graph: OperationGraph,
  nodeId: string,
  options: DeleteOperationGraphSubtreeOptions = {},
): OperationGraphEditResult<DeletedOperationGraphSubtree> {
  const root = findOperationGraphNode(graph, nodeId);
  if (!root) return editFailure(graph, 'missing-node', `Node ${nodeId} does not exist.`, nodeId);
  if (root.kind === 'output') return editFailure(graph, 'locked-node', 'The synthetic output cannot be deleted.', nodeId);

  const parentId = graph.edges.find((edge) => edge.source === nodeId)?.target;
  const parent = parentId === undefined ? undefined : findOperationGraphNode(graph, parentId);
  if (parent) {
    if (!isVariadicTarget(parent)) {
      return editFailure(graph, 'cannot-delete', `${parent.label} requires this fixed input; delete the parent subtree instead.`, parent.id);
    }
    const minimum = parent.kind === 'output' ? 1 : 2;
    if (incomingEdges(graph, parent.id).length - 1 < minimum) {
      return editFailure(graph, 'invalid-arity', `Deleting ${root.label} would leave ${parent.label} with too few inputs.`, parent.id);
    }
  }

  const deleted = new Set<string>();
  const collect = (currentId: string): void => {
    deleted.add(currentId);
    for (const edge of incomingEdges(graph, currentId)) collect(edge.source);
  };
  collect(nodeId);

  const mutable = mutableGraph(graph);
  mutable.nodes = mutable.nodes.filter((node) => !deleted.has(node.id));
  mutable.edges = mutable.edges.filter((edge) => !deleted.has(edge.source) && !deleted.has(edge.target));
  if (parent) setOrderedInputs(mutable, parent.id, incomingEdges(mutable, parent.id));
  const next = immutableGraph(mutable);
  const wasValid = validateOperationGraph(graph).valid;
  const nextValidation = validateOperationGraph(next);
  if (!options.allowInvalid && wasValid && !nextValidation.valid) {
    return {
      ok: false,
      graph,
      diagnostics: validationDiagnostics(next),
    };
  }
  return {
    ok: true,
    graph: next,
    value: { deletedNodeIds: [...deleted] },
    diagnostics: options.allowInvalid ? validationDiagnostics(next) : [],
  };
}
