"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ChevronRight,
  Focus,
  Maximize2,
  Network,
  Plus,
  Rows3,
  Table2,
  X,
} from 'lucide-react';
import '@xyflow/react/dist/style.css';
import './diagram.css';
import { ContextMenu, type ContextMenuItem } from '../studio/ContextMenu';
import type {
  DiagramOptions,
  DiagramSchema,
} from '../../lib/diagram-types';
import { downloadJson, sanitizeFileName } from '../../lib/diagram-export';
import {
  DiagramCanvas,
  type DiagramCanvasHandle,
} from './DiagramCanvas';
import { DiagramToolbar } from './DiagramToolbar';
import { DiagramInspector } from './DiagramInspector';
import { DiagramEmptyState, DiagramCanvasEmptyState } from './DiagramEmptyState';
import { CreateDiagramDialog } from './CreateDiagramDialog';
import { AddTablesDialog } from './AddTablesDialog';
import { DiagramListDialog } from './DiagramListDialog';
import { DiagramExportDialog } from './DiagramExportDialog';
import type { DiagramSession } from './useDiagramSession';

type MenuState = {
  open: boolean;
  x: number;
  y: number;
  table: string | null;
};

const emptyMenu: MenuState = { open: false, x: 0, y: 0, table: null };

type DiagramWorkspaceViewProps = {
  databaseId: string;
  databaseName: string;
  databaseType?: string;
  schema: DiagramSchema | null;
  schemaLoading: boolean;
  schemaError: string;
  session: DiagramSession;
  variant: 'full' | 'embedded';
  onRefreshSchema: () => void;
  fullscreen?: boolean;
  onEnterFullscreen?: () => void;
  onExitFullscreen?: () => void;
};

function RefreshPulse() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
      Schema
    </span>
  );
}

export function DiagramWorkspaceView({
  databaseId,
  databaseName,
  databaseType,
  schema,
  schemaLoading,
  schemaError,
  session,
  variant,
  onRefreshSchema,
  fullscreen = false,
  onEnterFullscreen,
  onExitFullscreen,
}: DiagramWorkspaceViewProps) {
  const router = useRouter();
  const canvasRef = useRef<DiagramCanvasHandle>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [focusTable, setFocusTable] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [menu, setMenu] = useState<MenuState>(emptyMenu);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const activeDiagram = session.activeDiagram;
  const exportName = `${databaseName}-${activeDiagram?.name || 'diagram'}`;
  const dialog = session.dialog;

  useEffect(() => {
    setSelectedTable(null);
    setSelectedRelationshipId(null);
    setFocusTable(null);
    setSearch('');
    setMenu(emptyMenu);
    setInspectorOpen(false);
  }, [activeDiagram?.id]);

  useEffect(() => {
    if (!activeDiagram) return;
    if (selectedTable && !activeDiagram.layout.includedTables.includes(selectedTable)) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    if (focusTable && !activeDiagram.layout.includedTables.includes(focusTable)) {
      setFocusTable(null);
    }
  }, [activeDiagram, focusTable, selectedTable]);

  const handleZoomToTable = useCallback((tableName: string) => {
    setSearch('');
    setSelectedTable(tableName);
    setSelectedRelationshipId(null);
    setFocusTable(null);
    canvasRef.current?.zoomToTable(tableName, 1.05);
  }, []);

  const handleFitNeighborhood = useCallback((tableName: string) => {
    setSearch('');
    setSelectedTable(tableName);
    setSelectedRelationshipId(null);
    canvasRef.current?.fitNeighborhood(tableName);
    if (variant === 'embedded') setInspectorOpen(true);
  }, [variant]);

  const handleArrange = useCallback(() => {
    if (!session.arrange()) return;
    window.setTimeout(() => canvasRef.current?.fitView(), 120);
    session.showNotice('Tables arranged automatically.', 'success');
  }, [session]);

  const handleOptionChange = useCallback((patch: Partial<DiagramOptions>) => {
    const direction = session.updateOptions(patch);
    if (direction) window.setTimeout(() => canvasRef.current?.fitView(), 120);
  }, [session]);

  const handleAddTables = useCallback((includedTables: string[]) => {
    if (!activeDiagram) return;
    const previous = new Set(activeDiagram.layout.includedTables);
    const next = new Set(includedTables);
    session.addTables(includedTables);
    if (selectedTable && !next.has(selectedTable)) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    if (focusTable && !next.has(focusTable)) setFocusTable(null);
    if ([...previous].some((name) => !next.has(name)) && variant === 'embedded') {
      setInspectorOpen(false);
    }
  }, [activeDiagram, focusTable, selectedTable, session, variant]);

  const handleRemoveTable = useCallback((tableName: string) => {
    session.removeTable(tableName);
    if (selectedTable === tableName) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    if (focusTable === tableName) setFocusTable(null);
    if (variant === 'embedded') setInspectorOpen(false);
  }, [focusTable, selectedTable, session, variant]);

  const handleExport = useCallback(async (action: 'view' | 'full' | 'copy' | 'print' | 'json') => {
    if (!activeDiagram) return;
    if (action === 'json') {
      downloadJson(session.exportPayload(), `${sanitizeFileName(databaseName)}-diagrams.json`);
      return;
    }
    if (!canvasRef.current) throw new Error('The diagram canvas is not ready.');
    if (action === 'view') await canvasRef.current.exportPng('view');
    if (action === 'full') await canvasRef.current.exportPng('full');
    if (action === 'copy') await canvasRef.current.copyPng();
    if (action === 'print') await canvasRef.current.print();
  }, [activeDiagram, databaseName, session]);

  const handleTableContextMenu = useCallback((tableName: string, x: number, y: number) => {
    setMenu({ open: true, x, y, table: tableName });
  }, []);

  const closeMenu = useCallback(() => setMenu(emptyMenu), []);

  const menuItems = useMemo<ContextMenuItem[]>(() => {
    if (!menu.table) return [];
    const tableName = menu.table;
    return [
      {
        label: 'Focus table and relationships',
        icon: <Focus size={14} />,
        onClick: () => {
          setSelectedTable(tableName);
          setSelectedRelationshipId(null);
          setFocusTable((current) => current === tableName ? null : tableName);
        },
      },
      {
        label: 'Zoom to table',
        icon: <Maximize2 size={14} />,
        onClick: () => handleZoomToTable(tableName),
      },
      {
        label: 'Fit table and relationships',
        icon: <Network size={14} />,
        onClick: () => handleFitNeighborhood(tableName),
      },
      {
        label: 'Add related tables',
        icon: <Plus size={14} />,
        onClick: () => session.addRelated(tableName),
      },
      {
        label: 'Collapse / expand',
        icon: <Rows3 size={14} />,
        onClick: () => session.toggleCollapsed(tableName),
      },
      {
        label: 'Open in Studio',
        icon: <Table2 size={14} />,
        onClick: () => router.push(`/databases/${databaseId}/studio`),
      },
      {
        label: 'Remove from diagram',
        icon: <X size={14} />,
        danger: true,
        separatorBefore: true,
        onClick: () => handleRemoveTable(tableName),
      },
    ];
  }, [databaseId, handleFitNeighborhood, handleRemoveTable, handleZoomToTable, menu.table, router, session]);

  const schemaChanged = Boolean(
    activeDiagram?.schemaFingerprint
    && schema
    && activeDiagram.schemaFingerprint !== schema.fingerprint,
  );
  const schemaNames = new Set(schema?.tables.map((table) => table.name) ?? []);
  const missingIncluded = activeDiagram
    ? activeDiagram.layout.includedTables.filter((name) => !schemaNames.has(name))
    : [];
  const visibleIncludedCount = activeDiagram
    ? activeDiagram.layout.includedTables.filter((name) => schemaNames.has(name)).length
    : 0;
  const notIncludedCount = activeDiagram && schema
    ? schema.tables.filter((table) => !activeDiagram.layout.includedTables.includes(table.name)).length
    : 0;

  const inspector = activeDiagram && schema ? (
    <DiagramInspector
      databaseId={databaseId}
      schema={schema}
      layout={activeDiagram.layout}
      selectedTable={selectedTable}
      selectedRelationshipId={selectedRelationshipId}
      onClose={() => {
        setSelectedTable(null);
        setSelectedRelationshipId(null);
        setInspectorOpen(false);
      }}
      onSelectTable={(table) => {
        setSelectedTable(table);
        setSelectedRelationshipId(null);
      }}
      onSelectRelationship={(relationshipId) => {
        setSelectedRelationshipId(relationshipId);
        setSelectedTable(null);
      }}
      onFocusTable={(table) => {
        setSelectedTable(table);
        setSelectedRelationshipId(null);
        setFocusTable((current) => current === table ? null : table);
      }}
      onZoomToTable={handleZoomToTable}
      onFitNeighborhood={handleFitNeighborhood}
      onAddRelated={session.addRelated}
      onRemoveTable={handleRemoveTable}
      onToggleColumn={session.toggleColumn}
      onToggleCollapsed={session.toggleCollapsed}
      onTableColor={session.setTableColor}
    />
  ) : null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0a0a0a] text-zinc-300">
      {variant === 'full' && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-[#09090b] px-4 py-3 text-sm">
          <div className="flex min-w-0 items-center text-zinc-400">
            <span className="cursor-pointer transition-colors hover:text-zinc-200" onClick={() => router.push('/databases')}>Databases</span>
            <ChevronRight size={14} className="mx-2 text-zinc-600" />
            <span className="cursor-pointer truncate transition-colors hover:text-zinc-200" onClick={() => router.push(`/databases/${databaseId}`)}>{databaseName}</span>
            <ChevronRight size={14} className="mx-2 text-zinc-600" />
            <span className="flex items-center gap-1.5 font-medium text-zinc-100"><Network size={14} /> Diagrams</span>
          </div>

          <div className="flex items-center gap-2">
            {schemaLoading && <RefreshPulse />}
            <span className="rounded border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
              Read-only schema
            </span>
            <span className="hidden rounded border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500 sm:inline">
              Local layouts
            </span>
            {databaseType && <span className="rounded border border-zinc-800 bg-zinc-800/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">{databaseType}</span>}
          </div>
        </div>
      )}

      {variant === 'full' && schemaError && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{schemaError}</span>
          <button type="button" onClick={onRefreshSchema} className="shrink-0 rounded-md border border-red-500/30 px-2 py-1 text-xs text-red-200 hover:bg-red-500/10">
            Retry
          </button>
        </div>
      )}

      {session.storageError && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <span>{session.storageError}</span>
          <button type="button" onClick={session.dismissStorageError} className="shrink-0 text-amber-300/80 hover:text-amber-200" aria-label="Dismiss storage warning">
            <X size={14} />
          </button>
        </div>
      )}

      {!activeDiagram ? (
        <div className="min-h-0 flex-1">
          <DiagramEmptyState
            databaseName={databaseName}
            tableCount={schema?.tables.filter((table) => table.kind === 'table').length ?? 0}
            loading={schemaLoading}
            error={schemaError || undefined}
            canCreate={Boolean(schema) && !schemaError && session.hydrated}
            onCreate={session.openCreateDialog}
            onRetry={onRefreshSchema}
          />
        </div>
      ) : (
        <>
          <DiagramToolbar
            variant={variant}
            diagrams={session.diagrams}
            activeDiagram={activeDiagram}
            saveState={session.saveState}
            schemaLoading={schemaLoading}
            search={search}
            onSearchChange={setSearch}
            tables={(schema?.tables ?? []).filter((table) => activeDiagram.layout.includedTables.includes(table.name))}
            onSearchSelectTable={handleZoomToTable}
            onSelectDiagram={session.setActiveDiagram}
            onCreateDiagram={session.openCreateDialog}
            onManageDiagrams={session.openManageDialog}
            onAddTables={session.openAddTablesDialog}
            onArrange={handleArrange}
            onFitView={() => canvasRef.current?.fitView()}
            onRefreshSchema={onRefreshSchema}
            onOptionChange={handleOptionChange}
            onExport={session.openExportDialog}
            fullscreen={fullscreen}
            onOpenFullScreen={fullscreen ? onExitFullscreen : onEnterFullscreen}
            onToggleInspector={() => setInspectorOpen((current) => !current)}
            inspectorOpen={inspectorOpen}
          />

          {schemaChanged && schema && (
            <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              <div className="flex items-start gap-2">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                <div>
                  <span className="font-medium">Schema changed since this diagram was saved.</span>
                  <span className="ml-1 text-amber-200/75">
                    {missingIncluded.length > 0
                      ? `${missingIncluded.length} table${missingIncluded.length === 1 ? '' : 's'} no longer exist. `
                      : ''}
                    {notIncludedCount > 0 ? `${notIncludedCount} table${notIncludedCount === 1 ? '' : 's'} are not in this diagram.` : ''}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={session.openAddTablesDialog} className="rounded-md border border-amber-500/30 px-2.5 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/10">
                  Review tables
                </button>
                <button type="button" onClick={session.syncSchema} className="rounded-md bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400">
                  Acknowledge
                </button>
              </div>
            </div>
          )}

          <div className="relative flex min-h-0 flex-1">
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col p-3">
              {schema ? (
                <DiagramCanvas
                  key={activeDiagram.id}
                  ref={canvasRef}
                  schema={schema}
                  layout={activeDiagram.layout}
                  selectedTable={selectedTable}
                  selectedRelationshipId={selectedRelationshipId}
                  focusTable={focusTable}
                  search={deferredSearch}
                  exportName={exportName}
                  onSelectTable={(table) => {
                    setSelectedTable(table);
                    if (!table) setFocusTable(null);
                    else if (focusTable && table !== focusTable) setFocusTable(null);
                  }}
                  onSelectRelationship={(relationshipId) => {
                    setSelectedRelationshipId(relationshipId);
                    if (relationshipId) {
                      setSelectedTable(null);
                      if (variant === 'embedded') setInspectorOpen(true);
                    }
                  }}
                  onNodePositionChange={(table, position) => {
                    session.updateActiveLayout((layout) => ({
                      ...layout,
                      positions: { ...layout.positions, [table]: position },
                    }));
                  }}
                  onViewportChange={(viewport) => {
                    session.updateActiveLayout((layout) => ({ ...layout, viewport }));
                  }}
                  onTableContextMenu={handleTableContextMenu}
                  onToggleCollapsed={session.toggleCollapsed}
                >
                  {focusTable && (
                    <div className="diagram-export-ignore pointer-events-auto absolute left-3 top-3 z-10 flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-[#0d1512]/95 px-3 py-1.5 text-xs text-emerald-200 shadow-lg">
                      <Focus size={12} />
                      <span>Focused on <span className="font-mono">{focusTable}</span></span>
                      <button type="button" onClick={() => setFocusTable(null)} className="ml-1 text-emerald-300/70 hover:text-emerald-200" aria-label="Clear focus">
                        <X size={12} />
                      </button>
                    </div>
                  )}

                  {(activeDiagram.layout.includedTables.length === 0 || visibleIncludedCount === 0) && (
                    <div className="diagram-canvas__empty diagram-export-ignore">
                      <DiagramCanvasEmptyState onAddTables={session.openAddTablesDialog} />
                    </div>
                  )}
                </DiagramCanvas>
              ) : (
                <div className="diagram-canvas flex items-center justify-center p-6">
                  {schemaLoading ? (
                    <div className="rounded-2xl border border-zinc-800 bg-[#0b0b0d]/95 px-6 py-5 text-center shadow-2xl">
                      <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-zinc-700 border-t-emerald-400" />
                      <p className="mt-3 text-sm text-zinc-300">Loading schema metadata…</p>
                      <p className="mt-1 text-xs text-zinc-600">No table data is read.</p>
                    </div>
                  ) : (
                    <div className="max-w-sm rounded-2xl border border-red-500/20 bg-[#140d0f]/95 px-6 py-5 text-center shadow-2xl">
                      <AlertTriangle size={20} className="mx-auto text-red-400" />
                      <p className="mt-3 text-sm text-red-300">Schema metadata is unavailable.</p>
                      <p className="mt-1 text-xs leading-5 text-zinc-500">
                        The database may be unreachable, blocked for reads, or still provisioning.
                      </p>
                      <button
                        type="button"
                        onClick={onRefreshSchema}
                        className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-200 hover:bg-red-500/20"
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {variant === 'full' && (
              <div className="hidden xl:flex">
                {inspector ?? (
                  <aside className="flex h-full w-[320px] shrink-0 flex-col border-l border-zinc-800/80 bg-[#09090b] p-4">
                    <div className="skeleton h-4 w-24" />
                    <div className="mt-4 skeleton h-20 w-full rounded-xl" />
                    <div className="mt-3 skeleton h-12 w-full rounded-xl" />
                  </aside>
                )}
              </div>
            )}

            {variant === 'embedded' && inspectorOpen && (
              <div className="absolute inset-y-0 right-0 z-30 flex max-w-[90%] shadow-2xl shadow-black/50">
                {inspector ?? (
                  <aside className="flex h-full w-[320px] flex-col border-l border-zinc-800/80 bg-[#09090b] p-4">
                    <div className="skeleton h-4 w-24" />
                    <div className="mt-4 skeleton h-20 w-full rounded-xl" />
                  </aside>
                )}
              </div>
            )}
          </div>
        </>
      )}

      <CreateDiagramDialog
        open={dialog === 'create'}
        schema={schema}
        existingNames={session.diagrams.map((diagram) => diagram.name)}
        onClose={session.closeDialog}
        onCreate={session.createDiagram}
      />

      {schema && activeDiagram && (
        <AddTablesDialog
          open={dialog === 'add-tables'}
          schema={schema}
          includedTables={activeDiagram.layout.includedTables}
          onClose={session.closeDialog}
          onApply={handleAddTables}
        />
      )}

      <DiagramListDialog
        open={dialog === 'manage'}
        diagrams={session.diagrams}
        activeDiagramId={activeDiagram?.id}
        onClose={session.closeDialog}
        onSelect={(id) => {
          session.setActiveDiagram(id);
          session.closeDialog();
        }}
        onCreate={session.openCreateDialog}
        onRename={session.renameDiagram}
        onDuplicate={session.duplicateDiagram}
        onDelete={session.deleteDiagram}
        onExport={() => {
          downloadJson(session.exportPayload(), `${sanitizeFileName(databaseName)}-diagrams.json`);
        }}
        onImportFile={session.importFile}
      />

      <DiagramExportDialog
        open={dialog === 'export'}
        diagramName={activeDiagram?.name || 'Diagram'}
        onClose={session.closeDialog}
        onExport={handleExport}
      />

      <ContextMenu
        open={menu.open}
        x={menu.x}
        y={menu.y}
        items={menuItems}
        onClose={closeMenu}
      />

      {session.notice && (
        <div className={`fixed bottom-4 right-4 z-50 flex max-w-sm items-start gap-2 rounded-xl border px-4 py-3 text-sm shadow-2xl animate-slideUp ${
          session.notice.tone === 'error'
            ? 'border-red-500/25 bg-[#1a0f11] text-red-300'
            : session.notice.tone === 'success'
              ? 'border-emerald-500/25 bg-[#0d1512] text-emerald-200'
              : 'border-zinc-700 bg-[#111114] text-zinc-300'
        }`} role="status">
          <span className="min-w-0 flex-1">{session.notice.message}</span>
          <button type="button" onClick={session.dismissNotice} className="shrink-0 opacity-60 hover:opacity-100" aria-label="Dismiss notification">
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
