import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  ConnectionLineType,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getViewportForBounds,
  useReactFlow,
  useUpdateNodeInternals,
  type Connection,
  type NodeChange,
  type XYPosition,
} from '@xyflow/react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Focus,
  LayoutDashboard,
  Plus,
  Search,
  Trash2,
  Waypoints,
  X,
} from 'lucide-react';
import '@xyflow/react/dist/style.css';

import {
  layoutOperationGraph,
  validateOperationGraph,
  type OperationGraphDiagnostic,
  type OperationGraphEdge,
  type OperationStageKind,
} from '../../editor/graph';
import { OperationFlowEdge } from './OperationFlowEdge';
import { NodeKindIcon, OperationFlowNode } from './OperationFlowNode';
import {
  canonicalDimension,
  connectionIsValid,
  flowConnectionFromReactFlow,
  nodeKindLabel,
  portTypeClass,
  portTypeLabel,
  sameFlowNodeData,
  sourceSummary,
  traceNodes,
} from './operationGraphFlowModel';
import {
  CONNECTION_LINE_STYLE,
  CONNECTION_RADIUS,
  EDGE_ARROW_MARKERS,
  FIT_VIEW_OPTIONS,
  LAYOUT_OPTIONS,
  NEW_NODE_SIZE,
  NO_ITEMS,
  PRO_OPTIONS,
  RECONNECT_RADIUS,
  STAGE_OPTIONS,
  TRACE_OPTIONS,
  type FlowEdge,
  type FlowNode,
  type FlowNodeData,
  type OperationGraphEditorProps,
} from './operationGraphTypes';
import { Button } from '../primitives/Button';
import { cn } from '../primitives/cn';
import { Input } from '../primitives/Input';
import { ToggleGroup } from '../primitives/ToggleGroup';
import { EDITOR_BUTTON, EDITOR_HEAD, EDITOR_NOTE, EDITOR_TITLE } from './editorStyles';
import './operationGraph.css';

export type {
  OperationGraphEditorChange,
  OperationGraphEditorProps,
  OperationGraphExportFormat,
} from './operationGraphTypes';

const NODE_TYPES = Object.freeze({ operation: OperationFlowNode });

const EDGE_TYPES = Object.freeze({ operation: OperationFlowEdge });

const SEARCH_BUTTON = 'size-5 flex-none';
const TOOLBAR_GROUP = 'flex items-center gap-1 border-l border-border pl-2 first:border-l-0 first:pl-0';
// Narrow, the icons alone carry the toolbar. Their titles still name them.
const TOOLBAR_LABEL = '@max-[600px]:hidden';
// In the drawer these give up their labels first, so that the toolbar keeps to one row and the canvas its height.
const TOOLBAR_LABEL_SECONDARY = '@max-[800px]:hidden';
const FOCUS_AFTER_SELECT_MS = 120;
const FOCUS_MAX_ZOOM = 1.3;
const GRAPH_MIN_ZOOM = 0.08;

function OperationGraphCanvas(props: OperationGraphEditorProps): React.JSX.Element {
  const {
    graph,
    selectedNodeId: activeNodeId,
    committedStageIds,
    onSelectNode,
    onGraphChange,
    onUpdateParameter,
    textureOptions,
    variables,
    onOpenTextureEditor,
    onOpenSelectEditor,
    onOpenStickerEditor,
    onPreviewNode,
    onExportNode,
    paintNames,
    onSelectKit,
    readOnly,
  } = props;
  const { fitView, screenToFlowPosition, setViewport } = useReactFlow<FlowNode, FlowEdge>();
  const updateNodeInternals = useUpdateNodeInternals();
  const [positions, setPositions] = useState<Record<string, XYPosition>>({});
  const [measurements, setMeasurements] = useState<Record<string, { readonly width?: number; readonly height?: number }>>({});
  const pendingMeasurementsRef = useRef<Record<string, { readonly width?: number; readonly height?: number }>>({});
  const measurementFrameRef = useRef<number | null>(null);
  const [query, setQuery] = useState('');
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const [traceMode, setTraceMode] = useState<'both' | 'upstream' | 'downstream'>('both');
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | undefined>();
  const [isConnecting, setIsConnecting] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const flowWrapperRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  // The edge being moved must not count as occupying the input it leaves.
  const reconnectingEdgeIdRef = useRef<string | undefined>(undefined);
  const flowNodesRef = useRef<FlowNode[]>([]);
  // Spot for the stage the toolbar is adding; consumed when that stage arrives.
  const placementRef = useRef<XYPosition | null>(null);
  const knownNodeIdsRef = useRef<ReadonlySet<string>>(new Set());
  const selectedEdge = selectedEdgeId
    ? graph.edges.find((edge) => edge.id === selectedEdgeId)
    : undefined;
  if (selectedEdgeId && !selectedEdge) setSelectedEdgeId(undefined);
  const validation = useMemo(() => validateOperationGraph(graph), [graph]);
  const diagnosticsByNode = useMemo(() => {
    const map = new Map<string, OperationGraphDiagnostic[]>();
    for (const diagnostic of validation.diagnostics) {
      if (!diagnostic.nodeId) continue;
      const values = map.get(diagnostic.nodeId) ?? [];
      values.push(diagnostic);
      map.set(diagnostic.nodeId, values);
    }
    return map;
  }, [validation]);
  const nodesById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes],
  );
  const connectedEdgesByTarget = useMemo(() => {
    const map = new Map<string, OperationGraphEdge[]>();
    for (const edge of graph.edges) {
      const values = map.get(edge.target) ?? [];
      values.push(edge);
      map.set(edge.target, values);
    }
    for (const values of map.values()) values.sort((left, right) => left.inputIndex - right.inputIndex);
    return map;
  }, [graph.edges]);
  const nodeDimensions = useMemo(() => Object.fromEntries(Object.entries(measurements).flatMap(([id, size]) => (
    size.width !== undefined && size.height !== undefined
      ? [[id, { width: size.width, height: size.height }]]
      : []
  ))), [measurements]);
  const layout = useMemo(
    () => layoutOperationGraph(graph, { nodeDimensions, ...LAYOUT_OPTIONS }),
    [graph, nodeDimensions],
  );
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const searchMatchIds = useMemo(() => {
    if (!normalizedQuery) return [];
    return graph.nodes.filter((node) => {
      const parameterText = sourceSummary(node).map((summary) => summary.value).join(' ');
      const haystack = `${node.label} ${node.kind} ${node.sourcePath.join(' ')} ${parameterText}`.toLocaleLowerCase();
      return haystack.includes(normalizedQuery);
    }).map((node) => node.id);
  }, [graph.nodes, normalizedQuery]);
  const searchMatches = useMemo(() => new Set(searchMatchIds), [searchMatchIds]);
  const searchCurrentId = normalizedQuery ? searchMatchIds[searchMatchIndex] : undefined;

  const [searchSync, setSearchSync] = useState({ query: normalizedQuery, ids: searchMatchIds, activeNodeId });
  if (searchSync.query !== normalizedQuery || searchSync.ids !== searchMatchIds || searchSync.activeNodeId !== activeNodeId) {
    setSearchSync({ query: normalizedQuery, ids: searchMatchIds, activeNodeId });
    // A new query starts at the first match, a shorter list clamps the cursor, and a selected match takes it over.
    let nextIndex = searchSync.query !== normalizedQuery ? 0 : searchMatchIndex;
    if (searchSync.ids.length !== searchMatchIds.length) {
      nextIndex = searchMatchIds.length > 0 ? Math.min(nextIndex, searchMatchIds.length - 1) : 0;
    }
    const selectedMatchIndex = activeNodeId ? searchMatchIds.indexOf(activeNodeId) : -1;
    setSearchMatchIndex(selectedMatchIndex >= 0 ? selectedMatchIndex : nextIndex);
  }
  /** Selecting a stage traces its lineage and fades the rest of the canvas. */
  const relatedNodes = useMemo(() => {
    if (!activeNodeId) return new Set<string>();
    const upstream = traceMode !== 'downstream' ? traceNodes(graph, activeNodeId, 'upstream') : new Set<string>();
    const downstream = traceMode !== 'upstream' ? traceNodes(graph, activeNodeId, 'downstream') : new Set<string>();
    return new Set([...upstream, ...downstream]);
  }, [activeNodeId, graph, traceMode]);

  useEffect(() => () => {
    if (measurementFrameRef.current !== null) cancelAnimationFrame(measurementFrameRef.current);
  }, []);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    // The panel mounts before the drawer opens, so the first measurement can be zero-size.
    // Re-measuring on every resize recovers from that first frame.
    const observer = new ResizeObserver(() => updateNodeInternals(flowNodesRef.current.map((node) => node.id)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [updateNodeInternals]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && addMenuRef.current?.contains(target)) return;
      setAddMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // Escape should close only the menu, not also the workbench.
      event.preventDefault();
      setAddMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [addMenuOpen]);

  // A committed stage keeps the spot its card had in the draft.
  const [syncedStageIds, setSyncedStageIds] = useState(committedStageIds);
  if (syncedStageIds !== committedStageIds) {
    setSyncedStageIds(committedStageIds);
    setPositions((current) => {
      const next = { ...current };
      for (const [draftId, id] of committedStageIds) {
        const position = current[draftId];
        if (position) next[id] = position;
      }
      return next;
    });
  }

  useEffect(() => {
    const currentIds = new Set(graph.nodes.map((node) => node.id));
    const added = graph.nodes.filter((node) => !knownNodeIdsRef.current.has(node.id));
    // The placement belongs to the one stage the toolbar just made, so claim it on arrival.
    const placement = added.length === 1 ? placementRef.current : null;
    if (added.length > 0) placementRef.current = null;
    knownNodeIdsRef.current = currentIds;
    setPositions((current) => {
      const next: Record<string, XYPosition> = {};
      let changed = false;
      for (const node of graph.nodes) {
        const currentPosition = current[node.id];
        const fallback = placement && added[0]?.id === node.id
          ? placement
          : layout[node.id] ?? { x: 0, y: 0 };
        next[node.id] = currentPosition ?? { x: fallback.x, y: fallback.y };
        if (!currentPosition) changed = true;
      }
      for (const id of Object.keys(current)) {
        if (!currentIds.has(id)) changed = true;
      }
      return changed ? next : current;
    });
  }, [graph.nodes, layout]);

  const focusNode = (nodeId: string | undefined): void => {
    if (!nodeId) return;
    const node = flowNodesRef.current.find((candidate) => candidate.id === nodeId);
    if (!node) return;
    onSelectNode(nodeId);
    // Selecting opens the stage's fields. React Flow's own measure can lag behind that, so the card itself is read, once it has rendered.
    window.setTimeout(() => {
      const card = canvasRef.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);
      const current = flowNodesRef.current.find((candidate) => candidate.id === nodeId);
      const canvas = flowWrapperRef.current;
      if (!card || !current || !canvas) return;
      // Centred and capped, as a card's menus scale with the zoom. A card too tall for the cap fits at less.
      void setViewport(getViewportForBounds({ ...current.position, width: card.offsetWidth, height: card.offsetHeight }, canvas.clientWidth, canvas.clientHeight, GRAPH_MIN_ZOOM, FOCUS_MAX_ZOOM, 0.55), { duration: 220 });
    }, FOCUS_AFTER_SELECT_MS);
  };

  const focusSearchMatch = (index: number): void => {
    if (searchMatchIds.length === 0) return;
    const nextIndex = (index + searchMatchIds.length) % searchMatchIds.length;
    setSearchMatchIndex(nextIndex);
    focusNode(searchMatchIds[nextIndex]);
  };

  const stepSearchMatch = (direction: -1 | 1): void => {
    const selectedMatchIndex = activeNodeId ? searchMatchIds.indexOf(activeNodeId) : -1;
    // With no match selected, the one the counter shows has not been visited yet, so Next goes to it.
    if (selectedMatchIndex < 0 && direction === 1) focusSearchMatch(searchMatchIndex);
    else focusSearchMatch((selectedMatchIndex >= 0 ? selectedMatchIndex : searchMatchIndex) + direction);
  };

  const handleAddNode = (kind: OperationStageKind): void => {
    setAddMenuOpen(false);
    const rect = flowWrapperRef.current?.getBoundingClientRect();
    const centre = rect
      ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      : { x: 0, y: 0 };
    placementRef.current = {
      x: centre.x - NEW_NODE_SIZE.width / 2,
      y: centre.y - NEW_NODE_SIZE.height / 2,
    };
    onGraphChange({ type: 'add', kind });
  };

  const handleNodeChanges = useCallback((changes: NodeChange<FlowNode>[]): void => {
    const changedNodes = applyNodeChanges(changes, flowNodesRef.current);
    setPositions((current) => {
      const next: Record<string, XYPosition> = { ...current };
      let changed = false;
      for (const change of changes) {
        if (change.type !== 'position' || !change.position) continue;
        const previous = current[change.id];
        if (previous?.x === change.position.x && previous.y === change.position.y) continue;
        next[change.id] = change.position;
        changed = true;
      }
      return changed ? next : current;
    });
    for (const node of changedNodes) {
      if (!node.measured) continue;
      const width = canonicalDimension(node.measured.width);
      const height = canonicalDimension(node.measured.height);
      pendingMeasurementsRef.current[node.id] = { width, height };
    }
    if (measurementFrameRef.current === null) {
      measurementFrameRef.current = requestAnimationFrame(() => {
        measurementFrameRef.current = null;
        const pending = pendingMeasurementsRef.current;
        pendingMeasurementsRef.current = {};
        setMeasurements((currentMeasurements) => {
          const next = { ...currentMeasurements };
          let changed = false;
          for (const [id, measurement] of Object.entries(pending)) {
            const previous = currentMeasurements[id];
            if (previous?.width === measurement.width && previous?.height === measurement.height) continue;
            next[id] = measurement;
            changed = true;
          }
          return changed ? next : currentMeasurements;
        });
      });
    }
  }, []);

  const disconnectEdge = useCallback((edge: OperationGraphEdge): void => {
    if (readOnly) return;
    setSelectedEdgeId(undefined);
    onGraphChange({ type: 'disconnect', edge });
  }, [onGraphChange, readOnly]);

  const disconnectEdgeById = useCallback((edgeId: string): void => {
    const edge = graph.edges.find((candidate) => candidate.id === edgeId);
    if (edge) disconnectEdge(edge);
  }, [disconnectEdge, graph.edges]);

  const handleConnect = useCallback((connection: Connection): void => {
    if (!connectionIsValid(connection, graph)) return;
    const normalized = flowConnectionFromReactFlow(connection, graph);
    if (!normalized) return;
    setSelectedEdgeId(undefined);
    onGraphChange({ type: 'connect', connection: normalized });
  }, [graph, onGraphChange]);

  const handleReconnect = useCallback((oldEdge: FlowEdge, connection: Connection): void => {
    if (!connectionIsValid(connection, graph, oldEdge.id)) return;
    const normalized = flowConnectionFromReactFlow(connection, graph);
    const previous = graph.edges.find((edge) => edge.id === oldEdge.id);
    if (!normalized || !previous) return;
    // Dropped back where it was: no edit, so no undo step.
    if (normalized.source === previous.source && normalized.target === previous.target && normalized.inputIndex === previous.inputIndex) return;
    setSelectedEdgeId(undefined);
    onGraphChange({ type: 'reconnect', previous, connection: normalized });
  }, [graph, onGraphChange]);

  const arrange = (): void => {
    setPositions(layout);
    void fitView({ padding: 0.2, duration: 250 });
  };

  const handleDelete = (): void => {
    if (readOnly) return;
    if (activeNodeId) {
      const node = graph.nodes.find((candidate) => candidate.id === activeNodeId);
      if (node && node.kind !== 'output' && !node.locked) {
        onGraphChange({ type: 'delete', nodeId: activeNodeId });
        return;
      }
    }
    if (selectedEdge) disconnectEdge(selectedEdge);
  };

  const handleDuplicate = (): void => {
    if (readOnly || !activeNodeId) return;
    const node = graph.nodes.find((candidate) => candidate.id === activeNodeId);
    if (!node || node.kind === 'output' || node.locked) return;
    onGraphChange({ type: 'duplicate', nodeId: activeNodeId });
  };

  const selectNode = (nodeId: string): void => {
    setSelectedEdgeId(undefined);
    onSelectNode(nodeId);
  };

  const selectEdge = (edgeId: string): void => {
    onSelectNode(null);
    setSelectedEdgeId(edgeId);
  };

  const handleCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.tagName === 'BUTTON' || target.isContentEditable) {
      if (event.key === 'Enter' && target.dataset.slot === 'graph-search-input' && searchMatchIds.length > 0) {
        event.preventDefault();
        stepSearchMatch(1);
      }
      return;
    }
    // React Flow keeps its own selection for these keys, which this controlled canvas does not read.
    const focusedId = target.matches('.react-flow__node, .react-flow__edge') ? target.dataset.id : undefined;
    if (focusedId && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (target.matches('.react-flow__edge')) selectEdge(focusedId);
      else selectNode(focusedId);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      handleDelete();
    } else if (event.ctrlKey || event.metaKey) {
      if (event.key.toLocaleLowerCase() !== 'd') return;
      event.preventDefault();
      handleDuplicate();
    } else if (event.key.toLocaleLowerCase() === 'f') {
      event.preventDefault();
      focusNode(activeNodeId);
    }
  };

  // Unchanged node data keeps its identity, so memoized cards skip renders during drags.
  // Node objects stay new: React Flow mutates selection state and relies on fresh nodes.
  const nodeData = useMemo((): FlowNodeData[] => graph.nodes.map((node): FlowNodeData => {
    const isActive = activeNodeId === node.id;
    const emphasis: FlowNodeData['emphasis'] = isActive
      ? 'active'
      // Greying the canvas for a stage with no connections would read as a fault.
      : relatedNodes.size > 1
        ? relatedNodes.has(node.id) ? 'related' : 'dimmed'
        : 'normal';
    return {
      graphNode: node,
      nodesById,
      connectedEdges: connectedEdgesByTarget.get(node.id) ?? NO_ITEMS,
      diagnostics: diagnosticsByNode.get(node.id) ?? NO_ITEMS,
      variables,
      textureOptions,
      previewUrl: onPreviewNode(node.id),
      readOnly,
      onGraphChange,
      onUpdateParameter,
      onOpenTextureEditor,
      onOpenSelectEditor,
      onOpenStickerEditor,
      onExportNode,
      paintNames,
      onSelectKit,
      emphasis,
      searchMatch: normalizedQuery ? searchMatches.has(node.id) : undefined,
      searchCurrent: node.id === searchCurrentId,
    };
  }), [activeNodeId, connectedEdgesByTarget, diagnosticsByNode, graph.nodes, nodesById, normalizedQuery, searchCurrentId, onExportNode, onGraphChange, onOpenSelectEditor, onOpenStickerEditor, onOpenTextureEditor, onPreviewNode, onSelectKit, onUpdateParameter, paintNames, readOnly, relatedNodes, searchMatches, textureOptions, variables]);
  const [stableNodeData, setStableNodeData] = useState<{ raw: FlowNodeData[]; stable: FlowNodeData[] }>(
    () => ({ raw: [], stable: [] }),
  );
  let stableData = stableNodeData.stable;
  if (stableNodeData.raw !== nodeData) {
    const previousById = new Map(stableNodeData.stable.map((data) => [data.graphNode.id, data]));
    stableData = nodeData.map((data) => {
      const previous = previousById.get(data.graphNode.id);
      return previous && sameFlowNodeData(previous, data) ? previous : data;
    });
    setStableNodeData({ raw: nodeData, stable: stableData });
  }
  const flowNodes = useMemo((): FlowNode[] => stableData.map((data): FlowNode => {
    const node = data.graphNode;
    const defaultPosition = layout[node.id] ?? { x: 0, y: 0 };
    return {
      id: node.id,
      type: 'operation',
      position: positions[node.id] ?? { x: defaultPosition.x, y: defaultPosition.y },
      ...(measurements[node.id] ? { measured: measurements[node.id] } : {}),
      data,
      selected: data.emphasis === 'active',
      draggable: !readOnly && node.kind !== 'output',
      ariaLabel: `${node.label}, ${nodeKindLabel(node.kind)} node`,
    };
  }), [layout, measurements, positions, readOnly, stableData]);

  const flowEdges = useMemo((): FlowEdge[] => graph.edges.map((edge) => {
    const onPath = relatedNodes.has(edge.source) && relatedNodes.has(edge.target);
    const traced = relatedNodes.size > 1 && onPath;
    const direct = edge.source === activeNodeId || edge.target === activeNodeId;
    const selected = edge.id === selectedEdgeId;
    const sourceLabel = nodesById.get(edge.source)?.label ?? edge.source;
    const targetLabel = nodesById.get(edge.target)?.label ?? edge.target;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle,
      targetHandle: edge.targetHandle,
      type: 'operation',
      data: { sourceLabel, targetLabel, traced, direct, readOnly, onDisconnect: disconnectEdgeById },
      selected,
      markerEnd: EDGE_ARROW_MARKERS[edge.type],
      ariaLabel: `${sourceLabel} to ${targetLabel}, ${portTypeLabel(edge.type)} connection`,
      className: [
        portTypeClass(edge.type),
        (relatedNodes.size <= 1 || onPath) && (!normalizedQuery || (searchMatches.has(edge.source) && searchMatches.has(edge.target))) ? '' : 'opacity-14',
        traced ? 'graph-edge-traced' : '',
        direct ? 'graph-edge-direct' : '',
      ].filter(Boolean).join(' '),
    };
  }), [activeNodeId, disconnectEdgeById, graph.edges, nodesById, normalizedQuery, readOnly, relatedNodes, searchMatches, selectedEdgeId]);

  useLayoutEffect(() => {
    flowNodesRef.current = flowNodes;
  }, [flowNodes]);

  const stageCount = graph.nodes.filter((node) => node.kind !== 'output').length;
  const errorCount = validation.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;

  return (
    <div ref={canvasRef} className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col bg-panel text-11 text-text outline-none" data-slot="graph-editor" tabIndex={0} onKeyDown={handleCanvasKeyDown}>
      <div className={cn(EDITOR_HEAD, 'bg-panel')} data-slot="graph-toolbar">
        <div className="flex min-w-max items-baseline gap-1.75 @max-[600px]:hidden">
          <strong className={EDITOR_TITLE}>Operation Graph</strong>
          <span className={cn(EDITOR_NOTE, '@max-[800px]:hidden')}>{stageCount} stage{stageCount === 1 ? '' : 's'}</span>
          {errorCount > 0 && (
            <span className="inline-flex items-center gap-0.75 self-center text-10 text-fail tabular-nums" title="This draft is not serializable yet">
              <AlertCircle size={12} /> {errorCount}
            </span>
          )}
        </div>
        <div className="flex min-h-control max-w-75 min-w-30 flex-[1_1_100px] items-center gap-1.5 rounded-sm border border-border bg-panel pr-1 pl-2 text-dim transition-fast hover:border-strong has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent" role="search" title="Search stages by name, type, or source path">
          <Search className="flex-none" size={14} />
          <Input
            className="h-6.5 min-h-0 min-w-0 flex-1 border-0 bg-transparent p-0 [font-family:inherit] text-11 text-text placeholder:text-dim focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
            data-slot="graph-search-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find stages..."
            aria-label="Find stages"
          />
          {normalizedQuery && (
            <>
              <span className="flex-none text-10 text-dim tabular-nums">
                {searchMatchIds.length > 0 ? searchMatchIndex + 1 : 0} of {searchMatchIds.length}
              </span>
              <Button variant="ghost" size="icon-sm" className={SEARCH_BUTTON} title="Previous match" aria-label="Previous search match" onClick={() => stepSearchMatch(-1)} disabled={searchMatchIds.length === 0}><ChevronUp size={12} /></Button>
              <Button variant="ghost" size="icon-sm" className={SEARCH_BUTTON} title="Next match (Enter)" aria-label="Next search match" onClick={() => stepSearchMatch(1)} disabled={searchMatchIds.length === 0}><ChevronDown size={12} /></Button>
            </>
          )}
          {query && <Button variant="ghost" size="icon-sm" className={SEARCH_BUTTON} title="Clear search" aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></Button>}
        </div>
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 @max-[620px]:ml-0 @max-[620px]:w-full">
          <div className={TOOLBAR_GROUP}>
            <Button size="compact" className={EDITOR_BUTTON} title="Focus selected stage (F)" onClick={() => focusNode(activeNodeId)} disabled={!activeNodeId}><Focus size={14} /><span className={TOOLBAR_LABEL_SECONDARY}>Focus</span></Button>
            <ToggleGroup
              size="inline"
              label="Trace direction"
              value={traceMode}
              onChange={setTraceMode}
              options={TRACE_OPTIONS.map((option) => ({
                value: option.mode,
                title: option.title,
                ariaLabel: option.title,
                disabled: !activeNodeId,
                label: (
                  <>
                    {option.mode === 'both' ? <Waypoints size={13} aria-hidden /> : null}
                    {option.mode === 'upstream' ? <ArrowUp size={13} aria-hidden /> : null}
                    {option.mode === 'downstream' ? <ArrowDown size={13} aria-hidden /> : null}
                    <span className={TOOLBAR_LABEL}>{option.label}</span>
                  </>
                ),
              }))}
            />
            <Button size="compact" className={EDITOR_BUTTON} title="Arrange stages automatically" onClick={arrange}><LayoutDashboard size={14} /><span className={TOOLBAR_LABEL_SECONDARY}>Arrange</span></Button>
          </div>
          {!readOnly && (
            <div className={TOOLBAR_GROUP}>
              <Button size="compact" className={EDITOR_BUTTON} title="Duplicate selected stage (Ctrl+D)" onClick={handleDuplicate} disabled={!activeNodeId}><Copy size={14} /><span className={TOOLBAR_LABEL_SECONDARY}>Duplicate</span></Button>
              <Button variant="danger" size="compact" className={EDITOR_BUTTON} title="Delete the selected stage or connection (Delete)" onClick={handleDelete} disabled={!activeNodeId && !selectedEdge}><Trash2 size={14} /><span className={TOOLBAR_LABEL_SECONDARY}>Delete</span></Button>
              <div className="relative" ref={addMenuRef}>
                <Button variant="accent" size="compact" className={cn(EDITOR_BUTTON, 'aria-expanded:bg-accent aria-expanded:text-accent-text')} data-slot="graph-add-stage" aria-haspopup="menu" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen((open) => !open)}><Plus size={14} /> <span>Add Stage</span><ChevronDown size={12} /></Button>
                {addMenuOpen && (
                  <div className="absolute top-[calc(100%+5px)] right-0 z-1100 grid w-58 rounded-md border border-strong bg-panel p-1 shadow-pop" role="menu">
                    {STAGE_OPTIONS.map((option) => (
                      <button
                        type="button"
                        key={option.kind}
                        role="menuitem"
                        className="group flex cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-1.75 py-1.5 text-left text-text focus-ring hover:bg-accent hover:text-accent-text focus-visible:-outline-offset-2"
                        data-graph-kind={option.kind.replaceAll('_', '-')}
                        onClick={() => handleAddNode(option.kind)}
                      >
                        <span className="grid size-5 flex-none place-items-center rounded-sm border border-(--graph-kind)/45 bg-(--graph-kind)/12 text-(--graph-kind) group-hover:bg-panel"><NodeKindIcon kind={option.kind} /></span>
                        <span className="grid gap-px">{option.label}<small className="text-9 text-dim group-hover:text-inherit group-hover:opacity-72">{option.description}</small></span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <div
        ref={flowWrapperRef}
        className="group/canvas relative min-h-0 flex-auto bg-panel-2/40"
        data-slot="graph-canvas"
        role="application"
        aria-label="Warpaint operation graph"
        data-connecting={isConnecting ? 'true' : 'false'}
      >
        <ReactFlow<FlowNode, FlowEdge>
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={handleNodeChanges}
          onNodeClick={(_event, node) => selectNode(node.id)}
          onEdgeClick={(_event, edge) => selectEdge(edge.id)}
          onPaneClick={() => { setSelectedEdgeId(undefined); onSelectNode(null); }}
          onConnect={handleConnect}
          onConnectStart={() => { setSelectedEdgeId(undefined); setIsConnecting(true); }}
          onConnectEnd={() => setIsConnecting(false)}
          onReconnect={handleReconnect}
          onReconnectStart={(_event, edge) => { reconnectingEdgeIdRef.current = edge.id; }}
          onReconnectEnd={() => { reconnectingEdgeIdRef.current = undefined; }}
          isValidConnection={(connection) => connectionIsValid(connection, graph, reconnectingEdgeIdRef.current)}
          nodesConnectable={!readOnly}
          nodesDraggable={!readOnly}
          edgesReconnectable={!readOnly}
          connectionRadius={CONNECTION_RADIUS}
          reconnectRadius={RECONNECT_RADIUS}
          connectionLineType={ConnectionLineType.SmoothStep}
          connectionLineStyle={CONNECTION_LINE_STYLE}
          deleteKeyCode={null}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={GRAPH_MIN_ZOOM}
          maxZoom={2.5}
          proOptions={PRO_OPTIONS}
        >
          <Background gap={24} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable maskStrokeWidth={1} />
        </ReactFlow>
      </div>
      <footer className="flex min-h-6 flex-none items-center gap-3 border-t border-border px-3 text-10.5 text-dim">
        <span>
          {readOnly
            ? 'Read-only graph'
            : isConnecting
              ? 'Release on a highlighted input to connect'
              : selectedEdge
                ? 'Connection selected. Delete removes it, or drag either end to move it.'
                : activeNodeId
                  ? 'Traced connections animate toward where this stage feeds. Drag from a port to connect.'
                  : 'Select a stage to edit its values and trace its path. Drag from a port to connect.'}
        </span>
      </footer>
    </div>
  );
}

/** Standalone operation graph canvas. The workbench owns persistence and graph mutations. */
export function OperationGraphEditor(props: OperationGraphEditorProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <OperationGraphCanvas {...props} />
    </ReactFlowProvider>
  );
}
