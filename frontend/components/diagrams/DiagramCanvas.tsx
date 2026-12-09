"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  getNodesBounds,
  getViewportForBounds,
  type EdgeTypes,
  type NodeTypes,
  type OnMove,
  type Viewport,
} from '@xyflow/react';
import { buildFlowGraph } from '../../lib/diagram-graph';
import type {
  DiagramLayout,
  DiagramSchema,
  DiagramViewport,
  RelationshipFlowEdge,
  TableFlowNode,
} from '../../lib/diagram-types';
import {
  copyPngDataUrl,
  downloadDataUrl,
  openPrintWindow,
  sanitizeFileName,
} from '../../lib/diagram-export';
import { TableNode } from './TableNode';
import { RelationshipEdge } from './RelationshipEdge';

const nodeTypes = { table: TableNode } satisfies NodeTypes;
const edgeTypes = { relationship: RelationshipEdge } satisfies EdgeTypes;

export type DiagramCanvasHandle = {
  fitView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  exportPng: (mode: 'view' | 'full') => Promise<void>;
  copyPng: () => Promise<void>;
  print: () => Promise<void>;
};

type DiagramCanvasProps = {
  schema: DiagramSchema;
  layout: DiagramLayout;
  selectedTable: string | null;
  selectedRelationshipId: string | null;
  focusTable: string | null;
  search: string;
  exportName: string;
  onSelectTable: (table: string | null) => void;
  onSelectRelationship: (relationshipId: string | null) => void;
  onNodePositionChange: (table: string, position: { x: number; y: number }) => void;
  onViewportChange: (viewport: DiagramViewport) => void;
  onTableContextMenu: (table: string, x: number, y: number) => void;
  onToggleCollapsed: (table: string) => void;
  children?: React.ReactNode;
};

function nextAnimationFrame() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function downloadFileName(name: string, extension: string) {
  return `${sanitizeFileName(name)}.${extension}`;
}

const DiagramCanvasInner = forwardRef<DiagramCanvasHandle, DiagramCanvasProps>(function DiagramCanvasInner(
  {
    schema,
    layout,
    selectedTable,
    selectedRelationshipId,
    focusTable,
    search,
    exportName,
    onSelectTable,
    onSelectRelationship,
    onNodePositionChange,
    onViewportChange,
    onTableContextMenu,
    onToggleCollapsed,
    children,
  },
  ref,
) {
  const initialGraph = useMemo(() => buildFlowGraph({
    schema,
    layout,
    selectedTable,
    selectedRelationshipId,
    focusTable,
    search,
  }), []);

  const [nodes, setNodes, onNodesChange] = useNodesState<TableFlowNode>(initialGraph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationshipFlowEdge>(initialGraph.edges);
  const {
    fitView,
    zoomIn,
    zoomOut,
    getNodes,
    getViewport,
    setViewport,
  } = useReactFlow<TableFlowNode, RelationshipFlowEdge>();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    const graph = buildFlowGraph({
      schema,
      layout,
      selectedTable,
      selectedRelationshipId,
      focusTable,
      search,
    });
    setNodes(graph.nodes);
    setEdges(graph.edges);
  }, [
    schema,
    layout.includedTables,
    layout.positions,
    layout.options,
    layout.tableSettings,
    selectedTable,
    selectedRelationshipId,
    focusTable,
    search,
    setNodes,
    setEdges,
  ]);

  const fitDiagram = useCallback(() => {
    fitView({ padding: 0.2, duration: 240 });
    // A second pass after React Flow has measured freshly mounted rows avoids
    // clipping the bottom or right edge of large tables after auto-arrange.
    window.setTimeout(() => fitView({ padding: 0.2, duration: 160 }), 300);
  }, [fitView]);

  const handleInit = useCallback(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    if (layout.viewport) {
      setViewport(layout.viewport, { duration: 0 });
    } else {
      window.requestAnimationFrame(() => {
        fitDiagram();
      });
    }
  }, [fitDiagram, layout.viewport, setViewport]);

  const capture = useCallback(async (mode: 'view' | 'full') => {
    const wrapper = wrapperRef.current;
    if (!wrapper) throw new Error('The diagram canvas is not ready.');

    const previousViewport = getViewport();
    wrapper.classList.add('diagram-canvas--exporting');

    try {
      if (mode === 'full') {
        const bounds = getNodesBounds(getNodes());
        if (bounds.width > 0 && bounds.height > 0) {
          const viewport = getViewportForBounds(
            bounds,
            wrapper.clientWidth,
            wrapper.clientHeight,
            0.05,
            2,
            0.08,
          );
          await setViewport(viewport, { duration: 0 });
          await nextAnimationFrame();
          await nextAnimationFrame();
        }
      }

      const { toPng } = await import('html-to-image');
      const maxDimension = Math.max(wrapper.clientWidth, wrapper.clientHeight);
      const pixelRatio = Math.max(1, Math.min(2, 8192 / Math.max(1, maxDimension)));

      return await toPng(wrapper, {
        backgroundColor: '#0a0a0a',
        cacheBust: true,
        pixelRatio,
      });
    } finally {
      wrapper.classList.remove('diagram-canvas--exporting');
      if (mode === 'full') {
        await setViewport(previousViewport, { duration: 0 });
      }
    }
  }, [getNodes, getViewport, setViewport]);

  useImperativeHandle(ref, () => ({
    fitView: fitDiagram,
    zoomIn: () => {
      zoomIn({ duration: 160 });
    },
    zoomOut: () => {
      zoomOut({ duration: 160 });
    },
    exportPng: async (mode) => {
      const dataUrl = await capture(mode);
      downloadDataUrl(dataUrl, downloadFileName(exportName, 'png'));
    },
    copyPng: async () => {
      const dataUrl = await capture('view');
      await copyPngDataUrl(dataUrl);
    },
    print: async () => {
      const dataUrl = await capture('full');
      openPrintWindow(dataUrl, exportName);
    },
  }), [capture, exportName, fitDiagram, zoomIn, zoomOut]);

  const onMoveEnd: OnMove = useCallback((_event, viewport: Viewport) => {
    onViewportChange(viewport);
  }, [onViewportChange]);

  return (
    <div
      ref={wrapperRef}
      className="diagram-canvas"
      data-diagram-export-root
    >
      <ReactFlow<TableFlowNode, RelationshipFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onInit={handleInit}
        onNodeClick={(_event, node) => {
          onSelectTable(node.data.table.name);
          onSelectRelationship(null);
        }}
        onNodeDoubleClick={(_event, node) => onToggleCollapsed(node.data.table.name)}
        onEdgeClick={(_event, edge) => {
          onSelectRelationship(edge.data?.relationship.id ?? null);
          onSelectTable(null);
        }}
        onPaneClick={() => {
          onSelectTable(null);
          onSelectRelationship(null);
        }}
        onNodeDragStop={(_event, node) => {
          onNodePositionChange(node.data.table.name, node.position);
        }}
        onNodeContextMenu={(event: ReactMouseEvent, node) => {
          event.preventDefault();
          onTableContextMenu(node.data.table.name, event.clientX, event.clientY);
        }}
        onMoveEnd={onMoveEnd}
        nodesConnectable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        selectionOnDrag={false}
        panOnScroll
        minZoom={0.05}
        maxZoom={2.5}
        snapToGrid={layout.options.snapToGrid}
        snapGrid={[16, 16]}
        onlyRenderVisibleElements={nodes.length > 80}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'relationship' }}
      >
        {layout.options.showGrid && (
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={1}
            color="#27272a"
          />
        )}
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          maskColor="rgba(0, 0, 0, 0.64)"
          nodeColor={(node) => (node.selected ? '#34d399' : '#3f3f46')}
          nodeStrokeColor="#52525b"
          nodeBorderRadius={4}
        />
      </ReactFlow>
      {children}
    </div>
  );
});

export const DiagramCanvas = forwardRef<DiagramCanvasHandle, DiagramCanvasProps>(function DiagramCanvas(props, ref) {
  return (
    <ReactFlowProvider>
      <DiagramCanvasInner {...props} ref={ref} />
    </ReactFlowProvider>
  );
});
