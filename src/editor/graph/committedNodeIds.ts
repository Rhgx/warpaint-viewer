import { graphToOperation, operationGraphChildren, operationToGraph } from './operationGraph';
import type { OperationGraph } from './types';

/** Maps every node id of a valid graph to the path id the same node gets once the graph is committed and rebuilt. */
export function committedOperationGraphNodeIds(graph: OperationGraph): ReadonlyMap<string, string> {
  const ids: string[] = [];
  const visit = (id: string): void => {
    ids.push(id);
    for (const child of operationGraphChildren(graph, id)) visit(child);
  };
  for (const root of graph.roots) visit(root);
  ids.push(graph.outputId);
  // A rebuilt graph lists its nodes in this same order: each parent before its children, the output last.
  const committed = operationToGraph(graphToOperation(graph)).nodes;
  return new Map(ids.map((id, index) => [id, committed[index].id]));
}
