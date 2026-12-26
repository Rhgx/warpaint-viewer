import { many, type Many, type OperationMsg, type OperationNodeMsg } from '../../protodefs/messages';
import {
  manyShape,
  type ManyShape,
  type OperationGraph,
  type OperationGraphBuildOptions,
  type OperationGraphEdge,
  type OperationGraphNode,
  type OperationGraphNodeKind,
  type OperationGraphPath,
  type OperationGraphPort,
  type OperationPortType,
  type OperationStageKind,
} from './types';

export const STAGE_KINDS: readonly OperationStageKind[] = [
  'texture_lookup',
  'select',
  'combine_add',
  'combine_multiply',
  'combine_lerp',
  'apply_sticker',
];

/** Stages that own nested operation_node children, and therefore accept graph inputs. */
export const CONTAINER_KINDS: ReadonlySet<OperationGraphNodeKind> = new Set<OperationGraphNodeKind>([
  'combine_add',
  'combine_multiply',
  'combine_lerp',
  'apply_sticker',
]);

function pathId(path: OperationGraphPath): string {
  return `operation-node:${path.map((segment) => (
    typeof segment === 'number' ? `#${segment}` : encodeURIComponent(segment)
  )).join('/')}`;
}

type ContainerKind = Extract<OperationStageKind, 'combine_add' | 'combine_multiply' | 'combine_lerp' | 'apply_sticker'>;

function isContainerKind(kind: OperationGraphNodeKind): kind is ContainerKind {
  return CONTAINER_KINDS.has(kind);
}

export function operationGraphNodeKind(node: OperationNodeMsg): OperationGraphNodeKind {
  if (node.operation_template !== undefined) return 'operation_template';
  const stage = node.stage;
  if (!stage || typeof stage !== 'object') return 'invalid';
  return STAGE_KINDS.find((kind) => stage[kind] !== undefined) ?? 'invalid';
}

function nestedNodesOf(node: OperationNodeMsg, kind: OperationGraphNodeKind): Many<OperationNodeMsg> {
  return isContainerKind(kind) ? node.stage?.[kind]?.operation_node : undefined;
}

export function outputTypeOf(kind: OperationGraphNodeKind): OperationPortType {
  switch (kind) {
    case 'select': return 'mask';
    case 'texture_lookup':
    case 'combine_add':
    case 'combine_multiply':
    case 'combine_lerp':
    case 'apply_sticker': return 'texture';
    case 'operation_template':
    case 'invalid': return 'unknown';
    case 'output': return 'none';
  }
}

function operationGraphPort(id: string, label: string, index: number, type: OperationPortType, required = true, variadic = false): OperationGraphPort {
  return { id, label, index, type, required, ...(variadic ? { variadic: true } : {}) };
}

export function inputPortsFor(kind: OperationGraphNodeKind, childCount: number): readonly OperationGraphPort[] {
  switch (kind) {
    case 'combine_add':
    case 'combine_multiply': {
      const count = Math.max(2, childCount);
      return Array.from({ length: count }, (_, index) => operationGraphPort(
        `input-${index}`,
        `Input ${index + 1}`,
        index,
        'texture',
        index < 2,
        true,
      ));
    }
    case 'combine_lerp':
      return [
        operationGraphPort('input-0', 'Background', 0, 'texture'),
        operationGraphPort('input-1', 'Foreground', 1, 'texture'),
        operationGraphPort('input-2', 'Blend Mask', 2, 'mask'),
      ];
    case 'apply_sticker':
      return [operationGraphPort('input-0', 'Surface', 0, 'texture')];
    case 'output':
      return Array.from({ length: childCount }, (_, index) => operationGraphPort(
        `input-${index}`,
        `Result ${index + 1}`,
        index,
        'unknown',
        true,
        true,
      ));
    default:
      return [];
  }
}

export function labelFor(kind: OperationGraphNodeKind, raw: OperationNodeMsg): string {
  switch (kind) {
    case 'texture_lookup': return 'Texture Lookup';
    case 'select': return 'Select Groups';
    case 'combine_add': return 'Add Textures';
    case 'combine_multiply': return 'Multiply Textures';
    case 'combine_lerp': return 'Blend Textures';
    case 'apply_sticker': return 'Apply Sticker';
    case 'operation_template': {
      const defindex = raw.operation_template?.defindex;
      return defindex === undefined ? 'Operation Template' : `Operation Template #${defindex}`;
    }
    case 'output': return 'Paint Output';
    case 'invalid': return 'Unknown Operation';
  }
}

export function makeEdge(source: string, target: string, inputIndex: number, type: OperationPortType): OperationGraphEdge {
  return {
    id: `operation-edge:${source}->${target}:${inputIndex}`,
    source,
    target,
    sourceHandle: 'output',
    targetHandle: `input-${inputIndex}`,
    inputIndex,
    type,
  };
}

function setNestedNodes(node: OperationNodeMsg, kind: ContainerKind, children: Many<OperationNodeMsg>): void {
  const stage = node.stage?.[kind];
  if (!stage) throw new Error(`Cannot serialize a ${kind} node without its authored stage.`);
  stage.operation_node = children;
}

function childrenWithShape(children: readonly OperationNodeMsg[], shape: ManyShape): Many<OperationNodeMsg> {
  if (children.length === 0) return shape === 'array' ? [] : undefined;
  if (children.length === 1 && shape !== 'array') return structuredClone(children[0]);
  return children.map((child) => structuredClone(child));
}

function rootsFromEdges(graph: OperationGraph): readonly string[] {
  return graph.edges
    .filter((edge) => edge.target === graph.outputId)
    .sort((a, b) => a.inputIndex - b.inputIndex || a.id.localeCompare(b.id))
    .map((edge) => edge.source);
}

/**
 * Flatten an authored operation-node tree into a graph. Each node keeps a detached raw copy,
 * so a no-op round trip keeps variable references and unknown fields.
 */
export function operationNodesToGraph(
  rootNodes: Many<OperationNodeMsg>,
  options: OperationGraphBuildOptions = {},
): OperationGraph {
  const rootShape = manyShape(rootNodes);
  const outputId = 'operation-output';
  const pathPrefix = options.pathPrefix ?? [];
  const nodes: OperationGraphNode[] = [];
  const edges: OperationGraphEdge[] = [];
  const roots: string[] = [];

  const visit = (rawInput: OperationNodeMsg, index: number, parentCollectionPath: OperationGraphPath): OperationGraphNode => {
    const raw = structuredClone(rawInput);
    const path: OperationGraphPath = [...parentCollectionPath, index];
    const id = pathId(path);
    const kind = operationGraphNodeKind(raw);
    const nested = nestedNodesOf(raw, kind);
    const nestedList = many(nested);
    const nodeIndex = nodes.length;
    const node: OperationGraphNode = {
      id,
      kind,
      label: labelFor(kind, raw),
      raw,
      sourcePath: path,
      outputType: outputTypeOf(kind),
      inputPorts: inputPortsFor(kind, nestedList.length),
      locked: kind === 'operation_template',
      children: [],
      ...(CONTAINER_KINDS.has(kind) ? { childrenShape: manyShape(nested) } : {}),
    };
    nodes.push(node);

    const childIds: string[] = [];
    const childCollectionPath: OperationGraphPath = [...path, 'stage', kind, 'operation_node'];
    nestedList.forEach((child, childIndex) => {
      const childNode = visit(child, childIndex, childCollectionPath);
      childIds.push(childNode.id);
      edges.push(makeEdge(childNode.id, id, childIndex, childNode.outputType));
    });
    nodes[nodeIndex] = { ...node, children: childIds };
    return node;
  };

  const rootCollectionPath: OperationGraphPath = [...pathPrefix, 'operation_node'];
  many(rootNodes).forEach((root, index) => {
    const rootNode = visit(root, index, rootCollectionPath);
    roots.push(rootNode.id);
    edges.push(makeEdge(rootNode.id, outputId, index, rootNode.outputType));
  });

  const outputRaw: OperationNodeMsg = {};
  nodes.push({
    id: outputId,
    kind: 'output',
    label: 'Paint Output',
    sourcePath: [...pathPrefix, 'output'],
    outputType: 'none',
    inputPorts: inputPortsFor('output', roots.length),
    locked: true,
    children: roots,
    raw: outputRaw,
  });

  return {
    nodes,
    edges,
    roots,
    outputId,
    rootShape,
    ...(options.operationSnapshot ? { operationSnapshot: structuredClone(options.operationSnapshot) } : {}),
  };
}

/** Build a graph from an OperationMsg while retaining a detached message snapshot. */
export function operationToGraph(operation: OperationMsg, options: Omit<OperationGraphBuildOptions, 'operationSnapshot'> = {}): OperationGraph {
  return operationNodesToGraph(operation.operation_node, { ...options, operationSnapshot: operation });
}

function nodeMap(graph: OperationGraph): Map<string, OperationGraphNode> {
  return new Map(graph.nodes.map((node) => [node.id, node]));
}

function incomingEdges(graph: OperationGraph, target: string): readonly OperationGraphEdge[] {
  return graph.edges
    .filter((edge) => edge.target === target)
    .sort((a, b) => a.inputIndex - b.inputIndex || a.id.localeCompare(b.id));
}

function serializeNode(graph: OperationGraph, nodes: Map<string, OperationGraphNode>, nodeId: string, active: Set<string>): OperationNodeMsg {
  const node = nodes.get(nodeId);
  if (!node || node.kind === 'output') throw new Error(`Cannot serialize missing authored node ${nodeId}.`);
  if (active.has(nodeId)) throw new Error(`Cannot serialize cyclic operation graph at ${nodeId}.`);
  active.add(nodeId);

  const raw = structuredClone(node.raw);
  const children = incomingEdges(graph, nodeId).map((edge) => serializeNode(graph, nodes, edge.source, active));
  if (isContainerKind(node.kind)) {
    setNestedNodes(raw, node.kind, childrenWithShape(children, node.childrenShape ?? 'array'));
  } else if (children.length > 0) {
    throw new Error(`Node ${nodeId} of kind ${node.kind} cannot own child nodes.`);
  }
  active.delete(nodeId);
  return raw;
}

/** Serialize the graph back to the operation_node field's original Many shape. */
export function graphToOperationNodes(graph: OperationGraph): Many<OperationNodeMsg> {
  const nodes = nodeMap(graph);
  const roots = rootsFromEdges(graph);
  const serialized = roots.map((rootId) => serializeNode(graph, nodes, rootId, new Set<string>()));
  return childrenWithShape(serialized, graph.rootShape);
}

/** Replace only `operation_node` on a detached OperationMsg snapshot. */
export function graphToOperation(graph: OperationGraph): OperationMsg {
  const source = graph.operationSnapshot;
  if (!source) throw new Error('graphToOperation requires an OperationMsg or a graph built from one.');
  const operation = structuredClone(source);
  operation.operation_node = graphToOperationNodes(graph);
  return operation;
}

export function findOperationGraphNode(graph: OperationGraph, nodeId: string): OperationGraphNode | undefined {
  return graph.nodes.find((node) => node.id === nodeId);
}

export function operationGraphChildren(graph: OperationGraph, nodeId: string): readonly string[] {
  return incomingEdges(graph, nodeId).map((edge) => edge.source);
}
