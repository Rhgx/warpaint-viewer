import {
  type OperationGraphDiagnosticCode,
  type OperationGraph,
  type OperationGraphEdge,
  type OperationGraphNode,
  type OperationGraphNodeKind,
  type OperationGraphPort,
} from '../types';
import {
  makeEdge,
  inputPortsFor as portsFor,
} from '../operationGraph';

type OperationGraphEditDiagnosticCode =
  | OperationGraphDiagnosticCode
  | 'missing-edge'
  | 'locked-node'
  | 'invalid-source'
  | 'invalid-target'
  | 'occupied-input'
  | 'invalid-order'
  | 'unsupported-kind'
  | 'cannot-delete'
  | 'cannot-duplicate'
  | 'invalid-parameter'
  | 'unresolved-variable'
  | 'ambiguous-variable';

export interface OperationGraphEditDiagnostic {
  readonly code: OperationGraphEditDiagnosticCode;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly nodeId?: string;
}

interface OperationGraphEditSuccess<T> {
  readonly ok: true;
  readonly graph: OperationGraph;
  readonly value: T;
  readonly diagnostics: readonly OperationGraphEditDiagnostic[];
}

interface OperationGraphEditFailure {
  readonly ok: false;
  /** The original graph is returned so a refused edit can be handled without a rollback. */
  readonly graph: OperationGraph;
  readonly diagnostics: readonly OperationGraphEditDiagnostic[];
}

export type OperationGraphEditResult<T> = OperationGraphEditSuccess<T> | OperationGraphEditFailure;

const VARIADIC_KINDS: ReadonlySet<OperationGraphNodeKind> = new Set<OperationGraphNodeKind>([
  'combine_add',
  'combine_multiply',
]);

export function incomingEdges(graph: OperationGraph, target: string): readonly OperationGraphEdge[] {
  return graph.edges
    .filter((candidate) => candidate.target === target)
    .sort((left, right) => left.inputIndex - right.inputIndex || left.id.localeCompare(right.id));
}

export interface MutableGraph {
  nodes: OperationGraphNode[];
  edges: OperationGraphEdge[];
  roots: string[];
  outputId: string;
  rootShape: OperationGraph['rootShape'];
  operationSnapshot?: OperationGraph['operationSnapshot'];
}

export function mutableGraph(graph: OperationGraph): MutableGraph {
  const copy = structuredClone(graph);
  return { ...copy, nodes: [...copy.nodes], edges: [...copy.edges], roots: [...copy.roots] };
}

export function immutableGraph(graph: MutableGraph): OperationGraph {
  const nodes = graph.nodes.map((node) => {
    const children = incomingEdges(graph, node.id).map((edge) => edge.source);
    return {
      ...node,
      children,
      ...(isVariadicTarget(node) ? { inputPorts: portsFor(node.kind, children.length) } : {}),
    };
  });
  return { ...graph, nodes, roots: incomingEdges(graph, graph.outputId).map((edge) => edge.source) };
}

export function editFailure<T>(
  graph: OperationGraph,
  code: OperationGraphEditDiagnosticCode,
  message: string,
  nodeId?: string,
): OperationGraphEditResult<T> {
  return {
    ok: false,
    graph,
    diagnostics: [{
      code,
      severity: 'error',
      message,
      ...(nodeId ? { nodeId } : {}),
    }],
  };
}

export function editSuccess<T>(
  graph: MutableGraph,
  value: T,
  diagnostics: readonly OperationGraphEditDiagnostic[] = [],
): OperationGraphEditSuccess<T> {
  return { ok: true, graph: immutableGraph(graph), value, diagnostics };
}

export function uniqueId(existing: ReadonlySet<string>, kind: string, sourceId?: string): string {
  const base = sourceId
    ? `operation-node:copy:${encodeURIComponent(sourceId)}`
    : `operation-node:generated:${kind}`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${base}:${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/** Replace a target's edges with the given ones, numbered from zero in their order. */
export function setOrderedInputs(graph: MutableGraph, target: string, ordered: readonly OperationGraphEdge[]): void {
  graph.edges = [
    ...graph.edges.filter((edge) => edge.target !== target),
    ...ordered.map((edge, index) => makeEdge(edge.source, target, index, edge.type)),
  ];
}

export function isVariadicTarget(node: OperationGraphNode): boolean {
  return node.kind === 'output' || VARIADIC_KINDS.has(node.kind);
}

export function portAt(node: OperationGraphNode, index: number): OperationGraphPort | undefined {
  const existing = node.inputPorts[index];
  if (existing || !isVariadicTarget(node)) return existing;
  return portsFor(node.kind, index + 1)[index];
}

export function diagnosticResult<T>(graph: OperationGraph, diagnostic: OperationGraphEditDiagnostic): OperationGraphEditResult<T> {
  return { ok: false, graph, diagnostics: [diagnostic] };
}
