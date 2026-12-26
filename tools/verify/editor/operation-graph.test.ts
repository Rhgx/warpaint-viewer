import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { Many, OperationNodeMsg } from '../../../src/protodefs/messages';
import {
  graphToOperation,
  graphToOperationNodes,
  operationNodesToGraph,
  operationToGraph,
  operationGraphChildren,
} from '../../../src/editor/graph/operationGraph';
import { validateOperationGraph } from '../../../src/editor/graph/validation';

// Return types are inferred, so the unknown future_* members are not excess-property errors.
function texture(variable: string) {
  return {
    stage: {
      texture_lookup: {
        texture: { variable },
        future_texture_field: { string: 'preserve-me' },
      },
    },
    future_node_field: { value: 42 },
  };
}

function select(): OperationNodeMsg {
  return {
    stage: {
      select: {
        groups: { variable: 'groups_texture' },
        select: [{ variable: 'group_1' }, { uint32: 0 }],
      },
    },
  };
}

function lerp(children: Many<OperationNodeMsg>) {
  return {
    stage: {
      combine_lerp: {
        operation_node: children,
        future_combine_field: { string: 'preserve-me-too' },
      },
    },
    future_container_field: ['untouched'],
  };
}

function operation(rootNodes: Many<OperationNodeMsg>) {
  return {
    header: { defindex: 123, name: 'graph-test' },
    operation_node: rootNodes,
    future_operation_field: { enabled: true },
  };
}

test('operation graph round trips raw messages, variable references, unknown fields, and order', () => {
  const original = operation(lerp([texture('background_texture'), texture('foreground_texture'), select()]));

  const graph = operationToGraph(original, { pathPrefix: ['operation'] });
  assert.equal(graph.nodes.filter((node) => node.kind === 'combine_lerp').length, 1);
  assert.deepEqual(operationGraphChildren(graph, graph.roots[0]), [
    'operation-node:operation/operation_node/#0/stage/combine_lerp/operation_node/#0',
    'operation-node:operation/operation_node/#0/stage/combine_lerp/operation_node/#1',
    'operation-node:operation/operation_node/#0/stage/combine_lerp/operation_node/#2',
  ]);

  assert.deepEqual(graphToOperation(graph), original);
});

test('graph preserves singleton and undefined Many shapes', () => {
  const singletonOperation = operation(lerp({
    stage: {
      combine_lerp: {
        operation_node: {
          stage: {
            combine_add: {
              operation_node: [texture('a'), texture('b')],
            },
          },
        },
      },
    },
  }));
  assert.deepEqual(graphToOperation(operationToGraph(singletonOperation)), singletonOperation);

  const undefinedGraph = operationNodesToGraph(undefined);
  assert.equal(undefinedGraph.rootShape, 'undefined');
  assert.equal(graphToOperationNodes(undefinedGraph), undefined);
});

test('operation-template nodes remain opaque and locked', () => {
  const template = {
    operation_template: { defindex: 777, type: 7 },
    future_template_field: { owner: 'base-game' },
  };
  const graph = operationToGraph(operation(template));
  const templateNode = graph.nodes.find((node) => node.kind === 'operation_template');
  assert.ok(templateNode);
  assert.equal(templateNode.locked, true);
  assert.equal(templateNode.outputType, 'unknown');
  assert.deepEqual(graphToOperation(graph), operation(template));
});

test('multiple roots connect to one synthetic output in authored order', () => {
  const original = operation([texture('first'), texture('second')]);
  const graph = operationToGraph(original);
  assert.deepEqual(graphToOperation(graph), original);
  assert.equal(validateOperationGraph(graph).valid, true);
});
