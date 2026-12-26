import assert from 'node:assert/strict';
import { test } from 'vitest';
import { connectOperationGraph, createOperationGraphNode, operationToGraph } from '../../../src/editor/graph';
import { committedOperationGraphNodeIds } from '../../../src/editor/graph/committedNodeIds';
import { graphToOperation } from '../../../src/editor/graph/operationGraph';
import { addNode as add, textureNode as texture } from '../fixtures';

test('a drafted stage is followed to its path id once connecting it commits the graph', () => {
  const graph = operationToGraph({ header: { defindex: 1 }, operation_node: [add([texture('a'), add([texture('b'), texture('c')])]), texture('d')] });
  const created = createOperationGraphNode(graph, 'texture_lookup');
  assert.ok(created.ok);
  const connected = connectOperationGraph(created.graph, created.value.nodeId, graph.roots[0], 2);
  assert.ok(connected.ok);

  const nodeIds = committedOperationGraphNodeIds(connected.graph);
  const committed = operationToGraph(graphToOperation(connected.graph));
  const stageId = nodeIds.get(created.value.nodeId);
  assert.equal(committed.edges.find((edge) => edge.source === stageId)?.inputIndex, 2);
  for (const node of graph.nodes) assert.equal(nodeIds.get(node.id), node.id);
});
