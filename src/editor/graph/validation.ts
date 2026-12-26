import type {
  OperationGraph,
  OperationGraphDiagnostic,
  OperationGraphEdge,
  OperationGraphNode,
  OperationGraphValidation,
  OperationPortType,
} from './types';
import { CONTAINER_KINDS, STAGE_KINDS } from './operationGraph';

function add(
  diagnostics: OperationGraphDiagnostic[],
  code: OperationGraphDiagnostic['code'],
  message: string,
  node?: OperationGraphNode,
  severity: OperationGraphDiagnostic['severity'] = 'error',
): void {
  diagnostics.push({
    code,
    severity,
    message,
    ...(node ? { nodeId: node.id } : {}),
  });
}

/** TF2 stages all carry RGBA, so texture and mask labels are guidance only and a crossing just warns. */
function isRoleCrossing(actual: OperationPortType, expected: OperationPortType): boolean {
  return (actual === 'texture' && expected === 'mask')
    || (actual === 'mask' && expected === 'texture');
}

function stageVariantCount(node: OperationGraphNode): number {
  const templates = node.raw.operation_template !== undefined ? 1 : 0;
  return templates + STAGE_KINDS.filter((kind) => node.raw.stage?.[kind] !== undefined).length;
}

/** Kept short because this lands in a single-line status strip. */
const MAX_SUMMARIZED_DIAGNOSTICS = 2;

/** One readable status line from validation. Only errors show, one per node, so one mistake does not become a wall of text. */
export function summarizeOperationGraphDiagnostics(
  diagnostics: readonly Pick<OperationGraphDiagnostic, 'severity' | 'message' | 'nodeId'>[],
): string | null {
  // One complaint per node: a disconnected stage trips two checks that say the same thing.
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== 'error') continue;
    const key = diagnostic.nodeId ?? diagnostic.message;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push(diagnostic.message);
  }
  if (errors.length === 0) return null;
  const shown = errors.slice(0, MAX_SUMMARIZED_DIAGNOSTICS);
  const remaining = errors.length - shown.length;
  return remaining > 0 ? `${shown.join(' ')} (${remaining} more)` : shown.join(' ');
}

/**
 * Validate graph topology and authored-node invariants before writing back to proto-def messages.
 * Edges run from child (source) to parent (target).
 */
export function validateOperationGraph(graph: OperationGraph): OperationGraphValidation {
  const diagnostics: OperationGraphDiagnostic[] = [];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const output = byId.get(graph.outputId);
  const outgoing = new Map<string, OperationGraphEdge[]>();
  const incoming = new Map<string, OperationGraphEdge[]>();
  for (const edge of graph.edges) {
    const targetEdges = incoming.get(edge.target) ?? [];
    if (targetEdges.some((candidate) => candidate.inputIndex === edge.inputIndex)) {
      add(diagnostics, 'duplicate-input', `Node ${edge.target} has multiple connections for input ${edge.inputIndex}.`);
    }
    targetEdges.push(edge);
    incoming.set(edge.target, targetEdges);
    const sourceEdges = outgoing.get(edge.source) ?? [];
    sourceEdges.push(edge);
    outgoing.set(edge.source, sourceEdges);

    const targetNode = byId.get(edge.target);
    if (targetNode && targetNode.kind !== 'output' && edge.inputIndex >= targetNode.inputPorts.length) {
      add(diagnostics, 'invalid-input-index', `Input ${edge.inputIndex} does not exist on ${targetNode.label}.`, targetNode);
    }
  }

  const outputEdges = incoming.get(graph.outputId) ?? [];
  if (outputEdges.length === 0) add(diagnostics, 'missing-root', 'The operation graph must have at least one root connected to Paint Output.');
  const outputIndexes = new Set<number>();
  for (const edge of outputEdges) {
    outputIndexes.add(edge.inputIndex);
    const sourceNode = byId.get(edge.source);
    if (sourceNode?.outputType === 'mask') {
      add(
        diagnostics,
        'invalid-root-type',
        `${sourceNode.label} is labeled as a mask at Paint Output; this role is advisory because the compositor accepts RGBA data.`,
        sourceNode,
        'warning',
      );
    }
  }
  for (let index = 0; index < outputEdges.length; index += 1) {
    if (!outputIndexes.has(index)) {
      add(diagnostics, 'invalid-input-index', `Paint Output root inputs must be ordered from zero; input ${index} is missing.`, output);
    }
  }

  const authoredNodes = graph.nodes.filter((node) => node.kind !== 'output');
  for (const node of authoredNodes) {
    const parents = outgoing.get(node.id) ?? [];
    const children = (incoming.get(node.id) ?? []).slice().sort((a, b) => a.inputIndex - b.inputIndex || a.id.localeCompare(b.id));
    if (parents.length > 1) add(diagnostics, 'shared-output', `${node.label} has a shared output; duplicate the subtree before reusing it.`, node);
    if (parents.length === 0) add(diagnostics, 'orphan-node', `${node.label} is not connected to a parent or Paint Output.`, node);

    const variants = stageVariantCount(node);
    if (node.kind === 'invalid' || variants === 0) add(diagnostics, 'invalid-stage', `${node.label} does not contain a recognized operation stage.`, node);
    if (variants > 1) add(diagnostics, 'multiple-stage-variants', `${node.label} contains more than one operation variant.`, node);

    if (node.kind === 'operation_template') {
      const ref = node.raw.operation_template;
      if (!ref || !Number.isSafeInteger(ref.defindex) || ref.defindex < 0) {
        add(diagnostics, 'operation-template-missing-id', 'Operation template references must include a non-negative defindex.', node);
      }
      if (!node.locked) add(diagnostics, 'locked-reference-modified', 'Operation template references are locked and cannot be made editable in place.', node);
      if (children.length > 0) add(diagnostics, 'locked-reference-children', 'An opaque operation-template reference cannot own graph inputs.', node);
      continue;
    }

    if (!CONTAINER_KINDS.has(node.kind) && children.length > 0) {
      add(diagnostics, 'unexpected-inputs', `${node.label} does not accept graph inputs.`, node);
      continue;
    }

    if (node.kind === 'combine_add' || node.kind === 'combine_multiply') {
      if (children.length < 2) add(diagnostics, 'invalid-arity', `${node.kind.replace('_', '-')} requires at least two ordered inputs.`, node);
    } else if (node.kind === 'combine_lerp') {
      if (children.length !== 3) add(diagnostics, 'invalid-arity', 'combine-lerp requires Background, Foreground, and Blend Mask inputs.', node);
    } else if (node.kind === 'apply_sticker' && children.length !== 1) {
      add(diagnostics, 'invalid-arity', 'apply-sticker requires exactly one Surface input.', node);
    }

    for (const edge of children) {
      const expected = node.kind === 'combine_lerp' && edge.inputIndex === 2 ? 'mask' : 'texture';
      const sourceType = byId.get(edge.source)?.outputType ?? edge.type;
      if (isRoleCrossing(sourceType, expected)) {
        add(
          diagnostics,
          'invalid-port-type',
          `${node.label} input ${edge.inputIndex + 1} crosses the advisory ${expected}/${sourceType} role; both stages produce RGBA data.`,
          node,
          'warning',
        );
      }
    }
    const requiredPorts = node.inputPorts.filter((input) => input.required && !input.variadic);
    for (const input of requiredPorts) {
      if (!children.some((edge) => edge.inputIndex === input.index)) {
        add(diagnostics, 'missing-input', `${node.label} is missing required input ${input.label}.`, node);
      }
    }
  }

  // Reachability is checked separately from parent counting, so a disconnected leaf is still reported.
  const reachable = new Set<string>();
  const markReachable = (nodeId: string): void => {
    if (reachable.has(nodeId)) return;
    reachable.add(nodeId);
    for (const edge of incoming.get(nodeId) ?? []) markReachable(edge.source);
  };
  markReachable(graph.outputId);
  for (const node of authoredNodes) {
    if (!reachable.has(node.id)) add(diagnostics, 'orphan-node', `${node.label} is not on a path to Paint Output.`, node);
  }

  // Cycle check follows source to target, skipping edges into the terminal output.
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (nodeId: string): void => {
    if (visiting.has(nodeId)) {
      const node = byId.get(nodeId);
      add(diagnostics, 'cycle', `The operation graph contains a cycle involving ${node?.label ?? nodeId}.`, node);
      return;
    }
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    for (const edge of outgoing.get(nodeId) ?? []) {
      if (edge.target !== graph.outputId) walk(edge.target);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  for (const node of authoredNodes) walk(node.id);

  return { valid: diagnostics.every((diagnostic) => diagnostic.severity !== 'error'), diagnostics };
}
