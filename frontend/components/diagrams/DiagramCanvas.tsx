"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  getNodesBounds,
  getViewportForBounds,
  type EdgeTypes,
  type NodeTypes,
  type OnMove,
  type Viewport,
} from '@xyflow/react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { buildFlowGraph } from '../../lib/diagram-graph';
import {
  tableNodeId,
  type DiagramLayout,
  type DiagramSchema,
  type DiagramViewport,
  type RelationshipFlowEdge,
  type TableFlowNode,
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
  zoomTo: (zoomLevel: number) => void;
  zoomToTable: (tableName: string, zoomLevel?: number) => void;
  fitNeighborhood: (tableName: string) => void;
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

function DiagramZoomHud({
  onZoomIn,
  onZoomOut,
  onFit,
  onZoomTo,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onZoomTo: (zoomLevel: number) => void;
}) {
  const { zoom } = useViewport();
  const percent = Math.round(zoom * 100);
  const sliderValue = Math.min(250, Math.max(10, percent));

  return (
    <div className="diagram-zoom-hud diagram-export-ignore nodrag nopan">
      <button type="button" onClick={onZoomOut} className="diagram-zoom-button" title="Zoom out (-)" aria-label="Zoom out">
        <Minus size={15} />
      </button>
      <input
        type="range"
        min={10}
        max={250}
        step={5}
        value={sliderValue}
        onChange={(event) => onZoomTo(Number(event.target.value) / 100)}
        className="diagram-zoom-slider"
        aria-label="Zoom level"
        title="Zoom level"
      />
      <span className="diagram-zoom-value" aria-live="polite">{percent}%</span>
      <button type="button" onClick={onZoomIn} className="diagram-zoom-button" title="Zoom in (+)" aria-label="Zoom in">
        <Plus size={15} />
      </button>
      <div className="diagram-zoom-divider" />
      <button type="button" onClick={onFit} className="diagram-zoom-button" title="Fit diagram (F)" aria-label="Fit diagram">
        <Maximize2 size={14} />
      </button>
      <button type="button" onClick={() => onZoomTo(1)} className="diagram-zoom-reset" title="Reset to 100% (1)">
        100%
      </button>
    </div>
  );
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
    onToggleCollapsed,
  }), []);

  const [nodes, setNodes, onNodesChange] = useNodesState<TableFlowNode>(initialGraph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationshipFlowEdge>(initialGraph.edges);
  const [exporting, setExporting] = useState(false);
  const {
    fitView,
    zoomIn,
    zoomOut,
    zoomTo,
    getNode,
    getNodes,
    setCenter,
    setViewport,
  } = useReactFlow<TableFlowNode, RelationshipFlowEdge>();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    const graph = buildFlowGraph({
      schema,
      layout,
      selectedTable: exporting ? null : selectedTable,
      selectedRelationshipId: exporting ? null : selectedRelationshipId,
      focusTable: exporting ? null : focusTable,
      search: exporting ? '' : search,
      onToggleCollapsed,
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
    exporting,
    onToggleCollapsed,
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

  const zoomToTable = useCallback(async (tableName: string, zoomLevel = 1.05) => {
    const node = getNode(tableNodeId(tableName));
    if (!node) return;

    const width = node.measured?.width ?? node.width ?? 292;
    const height = node.measured?.height ?? node.height ?? 220;
    const safeZoom = Math.max(0.2, Math.min(2, zoomLevel));
    await setCenter(
      node.position.x + width / 2,
      node.position.y + height / 2,
      { zoom: safeZoom, duration: 320 },
    );
  }, [getNode, setCenter]);

  const fitNeighborhood = useCallback((tableName: string) => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const target = tableName.toLowerCase();
    const ids = new Set<string>([tableNodeId(tableName)]);

    for (const relationship of schema.relationships) {
      if (
        relationship.childTable.toLowerCase() === target
        || relationship.parentTable.toLowerCase() === target
      ) {
        ids.add(tableNodeId(relationship.childTable));
        ids.add(tableNodeId(relationship.parentTable));
      }
    }

    const relatedNodes = getNodes().filter((node) => ids.has(node.id));
    if (relatedNodes.length === 0) return;

    const bounds = getNodesBounds(relatedNodes);
    if (bounds.width <= 0 || bounds.height <= 0) return;

    const viewport = getViewportForBounds(
      bounds,
      wrapper.clientWidth,
      wrapper.clientHeight,
      0.2,
      1.5,
      0.18,
    );
    setViewport(viewport, { duration: 340 });
  }, [getNodes, schema.relationships, setViewport]);

  const resetZoom = useCallback(() => {
    zoomTo(1, { duration: 220 });
  }, [zoomTo]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;

      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;

      switch (event.key) {
        case '+':
        case '=':
          event.preventDefault();
          zoomIn({ duration: 160 });
          break;
        case '-':
          event.preventDefault();
          zoomOut({ duration: 160 });
          break;
        case '0':
        case 'f':
        case 'F':
          event.preventDefault();
          fitDiagram();
          break;
        case '1':
          event.preventDefault();
          resetZoom();
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [fitDiagram, resetZoom, zoomIn, zoomOut]);

  const capture = useCallback(async (mode: 'view' | 'full') => {
    const wrapper = wrapperRef.current;
    if (!wrapper) throw new Error('The diagram canvas is not ready.');

    if (mode === 'view') {
      wrapper.classList.add('diagram-canvas--exporting');
      try {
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
      }
    }

    // Full export: unmount culling, measure every table, then capture the
    // viewport clone at the diagram's native size instead of squeezing it into
    // the current browser window. This is what makes the downloaded file
    // contain every table and remain readable.
    setExporting(true);
    try {
      await nextAnimationFrame();
      await nextAnimationFrame();
      await new Promise<void>((resolve) => window.setTimeout(resolve, 250));

      const viewportElement = wrapper.querySelector('.react-flow__viewport') as HTMLElement | null;
      if (!viewportElement) throw new Error('The diagram viewport is not ready.');

      const allNodes = getNodes();
      const bounds = getNodesBounds(allNodes);
      if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) || bounds.width <= 0 || bounds.height <= 0) {
        throw new Error('The diagram is empty or has not finished rendering.');
      }

      const margin = 120;
      const rawWidth = Math.max(320, Math.ceil(bounds.width + margin * 2));
      const rawHeight = Math.max(240, Math.ceil(bounds.height + margin * 2));
      const maxDimension = 8192;
      const outputScale = Math.min(1, maxDimension / Math.max(rawWidth, rawHeight));
      const imageWidth = Math.max(320, Math.round(rawWidth * outputScale));
      const imageHeight = Math.max(240, Math.round(rawHeight * outputScale));
      const exportViewport = getViewportForBounds(
        bounds,
        imageWidth,
        imageHeight,
        0.05,
        1,
        `${margin}px`,
      );

      viewportElement.classList.add('diagram-exporting');
      try {
        const { toPng } = await import('html-to-image');
        const pixelRatio = Math.max(1, Math.min(2, 8192 / Math.max(imageWidth, imageHeight)));
        return await toPng(viewportElement, {
          backgroundColor: '#0a0a0a',
          cacheBust: true,
          width: imageWidth,
          height: imageHeight,
          pixelRatio,
          style: {
            width: `${imageWidth}px`,
            height: `${imageHeight}px`,
            transform: `translate(${exportViewport.x}px, ${exportViewport.y}px) scale(${exportViewport.zoom})`,
          },
        });
      } finally {
        viewportElement.classList.remove('diagram-exporting');
      }
    } finally {
      setExporting(false);
    }
  }, [getNodes]);

  useImperativeHandle(ref, () => ({
    fitView: fitDiagram,
    zoomIn: () => {
      zoomIn({ duration: 160 });
    },
    zoomOut: () => {
      zoomOut({ duration: 160 });
    },
    zoomTo: (zoomLevel) => {
      zoomTo(zoomLevel, { duration: 220 });
    },
    zoomToTable,
    fitNeighborhood,
    exportPng: async (mode) => {
      const dataUrl = await capture(mode);
      const suffix = mode === 'full' ? 'full' : 'view';
      downloadDataUrl(dataUrl, downloadFileName(`${exportName}-${suffix}`, 'png'));
    },
    copyPng: async () => {
      const dataUrl = await capture('view');
      await copyPngDataUrl(dataUrl);
    },
    print: async () => {
      const dataUrl = await capture('full');
      openPrintWindow(dataUrl, `${exportName} (full diagram)`);
    },
  }), [capture, exportName, fitDiagram, fitNeighborhood, zoomIn, zoomOut, zoomTo, zoomToTable]);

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
        onNodeDoubleClick={(_event, node) => {
          onSelectTable(node.data.table.name);
          onSelectRelationship(null);
          void zoomToTable(node.data.table.name, 1.05);
        }}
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
        panOnScroll={false}
        zoomOnScroll
        zoomOnPinch
        zoomOnDoubleClick={false}
        minZoom={0.05}
        maxZoom={2.5}
        snapToGrid={layout.options.snapToGrid}
        snapGrid={[16, 16]}
        onlyRenderVisibleElements={!exporting && nodes.length > 80}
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
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          style={{ width: 196, height: 138 }}
          maskColor="rgba(0, 0, 0, 0.64)"
          nodeColor={(node) => (node.selected ? '#34d399' : '#3f3f46')}
          nodeStrokeColor="#52525b"
          nodeBorderRadius={4}
        />
      </ReactFlow>
      <DiagramZoomHud
        onZoomIn={() => zoomIn({ duration: 160 })}
        onZoomOut={() => zoomOut({ duration: 160 })}
        onFit={fitDiagram}
        onZoomTo={(level) => zoomTo(level, { duration: 160 })}
      />
      <div className="diagram-zoom-hint diagram-export-ignore">
        Scroll to zoom · Drag to pan · Double-click a table to zoom
      </div>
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
