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
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/useAuth';
import { ContextMenu, type ContextMenuItem } from '../studio/ContextMenu';
import type {
  DiagramLayout,
  DiagramOptions,
  DiagramSchema,
  DiagramStore,
  LocalDiagram,
  TableColor,
} from '../../lib/diagram-types';
import {
  MAX_DIAGRAMS_PER_DATABASE,
  autoArrangeLayout,
  getTableSettings,
  layoutWithTables,
  placeAddedTables,
} from '../../lib/diagram-layout';
import {
  findDiagramTable,
  normalizeSchema,
  relatedTableNames,
} from '../../lib/diagram-normalize';
import {
  createLocalDiagram,
  emptyDiagramStore,
  loadDiagramStore,
  makeExportPayload,
  parseDiagramExport,
  saveDiagramStore,
  sanitizeImportedDiagram,
} from '../../lib/diagram-storage';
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

type DatabaseInfo = {
  id: string;
  name: string;
  type?: string;
  status?: string;
};

type MenuState = {
  open: boolean;
  x: number;
  y: number;
  table: string | null;
};

type Notice = {
  message: string;
  tone: 'success' | 'error' | 'info';
};

type SchemaPayload = {
  tables?: Array<{
    table?: string;
    kind?: 'table' | 'view';
    columns?: unknown[];
    foreignKeys?: unknown[];
  }>;
  views?: Array<{
    table?: string;
    kind?: 'table' | 'view';
    columns?: unknown[];
    foreignKeys?: unknown[];
  }>;
};

const emptyMenu: MenuState = { open: false, x: 0, y: 0, table: null };

function workspaceSkeleton() {
  return (
    <div className="flex h-full flex-col bg-[#0a0a0a] text-zinc-300">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="skeleton h-4 w-24" />
          <div className="skeleton h-4 w-4" />
          <div className="skeleton h-4 w-36" />
        </div>
        <div className="skeleton h-6 w-20" />
      </div>
      <div className="flex items-center gap-2 border-b border-zinc-800/80 px-4 py-3">
        <div className="skeleton h-8 w-44" />
        <div className="skeleton h-8 w-20" />
        <div className="skeleton h-8 w-36" />
        <div className="skeleton h-8 w-24" />
      </div>
      <div className="p-4">
        <div className="skeleton h-full min-h-[420px] w-full rounded-2xl" />
      </div>
    </div>
  );
}

export function DiagramWorkspace({ databaseId }: { databaseId: string }) {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [database, setDatabase] = useState<DatabaseInfo | null>(null);
  const [databaseLoading, setDatabaseLoading] = useState(true);
  const [schema, setSchema] = useState<DiagramSchema | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaError, setSchemaError] = useState('');
  const [store, setStore] = useState<DiagramStore>(emptyDiagramStore);
  const [hydrated, setHydrated] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [storageError, setStorageError] = useState('');
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [focusTable, setFocusTable] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [menu, setMenu] = useState<MenuState>(emptyMenu);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<'create' | 'add-tables' | 'manage' | 'export' | null>(null);
  const canvasRef = useRef<DiagramCanvasHandle>(null);
  const storeRef = useRef(store);
  const hydratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  const activeDiagram = useMemo(() => (
    store.diagrams.find((diagram) => diagram.id === store.activeDiagramId) ?? store.diagrams[0]
  ), [store.activeDiagramId, store.diagrams]);

  const databaseName = database?.name || 'Database';
  const exportName = `${databaseName}-${activeDiagram?.name || 'diagram'}`;

  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  const showNotice = useCallback((message: string, tone: Notice['tone'] = 'info') => {
    setNotice({ message, tone });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    let cancelled = false;
    setDatabaseLoading(true);
    apiRequest<{ database: DatabaseInfo }>(`/databases/${databaseId}`)
      .then((result) => {
        if (!cancelled) setDatabase(result.database);
      })
      .catch((error: any) => {
        if (!cancelled) setSchemaError(error?.message || 'Could not load this database.');
      })
      .finally(() => {
        if (!cancelled) setDatabaseLoading(false);
      });
    return () => { cancelled = true; };
  }, [databaseId]);

  const loadSchema = useCallback(async (refresh = false) => {
    setSchemaLoading(true);
    setSchemaError('');
    try {
      const payload = await apiRequest<SchemaPayload>(
        `/databases/${databaseId}/schema?counts=0${refresh ? '&refresh=1' : ''}`,
      );
      setSchema(normalizeSchema(payload));
    } catch (error: any) {
      setSchemaError(error?.message || 'Could not load the database schema.');
    } finally {
      setSchemaLoading(false);
    }
  }, [databaseId]);

  useEffect(() => {
    loadSchema(false);
  }, [loadSchema]);

  useEffect(() => {
    if (!user?.sub) return;
    const loaded = loadDiagramStore(user.sub, databaseId);
    const requestedId = new URLSearchParams(window.location.search).get('diagram');
    const requested = requestedId && loaded.diagrams.some((diagram) => diagram.id === requestedId)
      ? requestedId
      : undefined;
    setStore({
      ...loaded,
      activeDiagramId: requested ?? loaded.activeDiagramId,
    });
    setHydrated(true);
  }, [databaseId, user?.sub]);

  useEffect(() => {
    if (!hydrated || !store.activeDiagramId) return;
    const url = new URL(window.location.href);
    url.searchParams.set('diagram', store.activeDiagramId);
    window.history.replaceState(null, '', url);
  }, [hydrated, store.activeDiagramId]);

  const saveNow = useCallback(() => {
    if (!user?.sub || !hydratedRef.current) return false;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const result = saveDiagramStore(user.sub, databaseId, storeRef.current);
    if (result.ok) {
      setSaveState('saved');
      setStorageError('');
      return true;
    }
    setSaveState('error');
    setStorageError(result.error);
    return false;
  }, [databaseId, user?.sub]);

  useEffect(() => {
    if (!hydrated || !user?.sub) return;
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }

    setSaveState('saving');
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      saveNow();
    }, 450);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [store, hydrated, saveNow, user?.sub]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saveState === 'saved') return;
      saveNow();
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [saveNow, saveState]);

  useEffect(() => () => {
    if (hydratedRef.current) saveNow();
  }, [saveNow]);

  const updateActiveDiagram = useCallback((updater: (diagram: LocalDiagram) => LocalDiagram) => {
    setStore((current) => {
      const activeId = current.activeDiagramId
        && current.diagrams.some((diagram) => diagram.id === current.activeDiagramId)
        ? current.activeDiagramId
        : current.diagrams[0]?.id;
      if (!activeId) return current;
      return {
        ...current,
        diagrams: current.diagrams.map((diagram) => (
          diagram.id === activeId ? updater(diagram) : diagram
        )),
      };
    });
  }, []);

  const updateActiveLayout = useCallback((updater: (layout: DiagramLayout) => DiagramLayout) => {
    updateActiveDiagram((diagram) => ({
      ...diagram,
      updatedAt: new Date().toISOString(),
      layout: updater(diagram.layout),
    }));
  }, [updateActiveDiagram]);

  const setActiveDiagram = useCallback((id: string) => {
    setStore((current) => (
      current.diagrams.some((diagram) => diagram.id === id)
        ? { ...current, activeDiagramId: id }
        : current
    ));
    setSelectedTable(null);
    setSelectedRelationshipId(null);
    setFocusTable(null);
    setMenu(emptyMenu);
  }, []);

  const handleCreate = useCallback((input: { name: string; tableNames: string[] }) => {
    if (!schema) return;
    const name = input.name.trim();
    if (store.diagrams.some((diagram) => diagram.name.toLowerCase() === name.toLowerCase())) {
      showNotice('A diagram with this name already exists.', 'error');
      return;
    }
    if (store.diagrams.length >= MAX_DIAGRAMS_PER_DATABASE) {
      showNotice(`This database already has ${MAX_DIAGRAMS_PER_DATABASE} local diagrams. Delete one before creating another.`, 'error');
      return;
    }

    const created = createLocalDiagram(name, schema.fingerprint);
    created.layout = autoArrangeLayout(
      schema,
      layoutWithTables(input.tableNames, created.layout),
      created.layout.options.layoutDirection,
    );
    setStore((current) => ({
      ...current,
      diagrams: [...current.diagrams, created],
      activeDiagramId: created.id,
    }));
    setDialog(null);
    setSelectedTable(null);
    setSelectedRelationshipId(null);
    setFocusTable(null);
    showNotice(`Created "${created.name}".`, 'success');
  }, [schema, showNotice, store.diagrams]);

  const handleAddTables = useCallback((includedTables: string[]) => {
    if (!schema || !activeDiagram) return;
    const previous = new Set(activeDiagram.layout.includedTables);
    const next = [...new Set(includedTables)];
    const added = next.filter((tableName) => !previous.has(tableName));
    const removed = [...previous].filter((tableName) => !next.includes(tableName));

    let layout = layoutWithTables(next, activeDiagram.layout);
    if (added.length > 0) layout = placeAddedTables(schema, layout, added);

    updateActiveDiagram((diagram) => ({
      ...diagram,
      updatedAt: new Date().toISOString(),
      layout,
    }));

    if (removed.includes(selectedTable ?? '')) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    if (removed.includes(focusTable ?? '')) setFocusTable(null);
    setDialog(null);
    if (added.length > 0) showNotice(`Added ${added.length} table${added.length === 1 ? '' : 's'}.`, 'success');
    else if (removed.length > 0) showNotice(`Removed ${removed.length} table${removed.length === 1 ? '' : 's'} from the diagram.`, 'info');
  }, [activeDiagram, focusTable, schema, selectedTable, showNotice, updateActiveDiagram]);

  const handleAddRelated = useCallback((tableName: string) => {
    if (!schema || !activeDiagram) return;
    const related = relatedTableNames(schema, tableName)
      .filter((name) => findDiagramTable(schema, name))
      .filter((name) => !activeDiagram.layout.includedTables.includes(name));

    if (related.length === 0) {
      showNotice('There are no additional related tables outside this diagram.', 'info');
      return;
    }

    const next = [...activeDiagram.layout.includedTables, ...related];
    const layout = placeAddedTables(
      schema,
      layoutWithTables(next, activeDiagram.layout),
      related,
    );
    updateActiveDiagram((diagram) => ({
      ...diagram,
      updatedAt: new Date().toISOString(),
      layout,
    }));
    showNotice(`Added ${related.length} related table${related.length === 1 ? '' : 's'}.`, 'success');
  }, [activeDiagram, schema, showNotice, updateActiveDiagram]);

  const handleRemoveTable = useCallback((tableName: string) => {
    if (!activeDiagram) return;
    const next = activeDiagram.layout.includedTables.filter((name) => name !== tableName);
    updateActiveDiagram((diagram) => ({
      ...diagram,
      updatedAt: new Date().toISOString(),
      layout: layoutWithTables(next, diagram.layout),
    }));
    if (selectedTable === tableName) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    if (focusTable === tableName) setFocusTable(null);
    showNotice(`Removed "${tableName}" from the diagram. The table is untouched in the database.`, 'info');
  }, [activeDiagram, focusTable, selectedTable, showNotice, updateActiveDiagram]);

  const handleArrange = useCallback(() => {
    if (!schema || !activeDiagram) return;
    updateActiveLayout((layout) => autoArrangeLayout(schema, layout, layout.options.layoutDirection));
    window.setTimeout(() => canvasRef.current?.fitView(), 120);
    showNotice('Tables arranged automatically.', 'success');
  }, [activeDiagram, schema, showNotice, updateActiveLayout]);

  const handleOptionChange = useCallback((patch: Partial<DiagramOptions>) => {
    if (patch.layoutDirection && schema) {
      const direction = patch.layoutDirection;
      updateActiveLayout((layout) => autoArrangeLayout(
        schema,
        {
          ...layout,
          options: { ...layout.options, ...patch },
        },
        direction,
      ));
      window.setTimeout(() => canvasRef.current?.fitView(), 120);
      return;
    }

    updateActiveLayout((layout) => ({
      ...layout,
      options: { ...layout.options, ...patch },
    }));
  }, [schema, updateActiveLayout]);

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
  }, []);

  const handleTableColor = useCallback((tableName: string, color: TableColor) => {
    updateActiveLayout((layout) => ({
      ...layout,
      tableSettings: {
        ...layout.tableSettings,
        [tableName]: { ...getTableSettings(layout, tableName), color },
      },
    }));
  }, [updateActiveLayout]);

  const handleToggleCollapsed = useCallback((tableName: string) => {
    updateActiveLayout((layout) => {
      const settings = getTableSettings(layout, tableName);
      return {
        ...layout,
        tableSettings: {
          ...layout.tableSettings,
          [tableName]: { ...settings, collapsed: !settings.collapsed },
        },
      };
    });
  }, [updateActiveLayout]);

  const handleToggleColumn = useCallback((tableName: string, columnName: string) => {
    updateActiveLayout((layout) => {
      const settings = getTableSettings(layout, tableName);
      const hidden = settings.hiddenColumns.includes(columnName)
        ? settings.hiddenColumns.filter((name) => name !== columnName)
        : [...settings.hiddenColumns, columnName];
      return {
        ...layout,
        tableSettings: {
          ...layout.tableSettings,
          [tableName]: { ...settings, hiddenColumns: hidden },
        },
      };
    });
  }, [updateActiveLayout]);

  const handleRenameDiagram = useCallback((id: string, name: string) => {
    const normalized = name.trim();
    if (!normalized) return;
    if (store.diagrams.some((diagram) => diagram.id !== id && diagram.name.toLowerCase() === normalized.toLowerCase())) {
      showNotice('Another diagram already uses that name.', 'error');
      return;
    }
    setStore((current) => ({
      ...current,
      diagrams: current.diagrams.map((diagram) => (
        diagram.id === id
          ? { ...diagram, name: normalized, updatedAt: new Date().toISOString() }
          : diagram
      )),
    }));
    showNotice('Diagram renamed.', 'success');
  }, [showNotice, store.diagrams]);

  const handleDuplicateDiagram = useCallback((id: string) => {
    const source = store.diagrams.find((diagram) => diagram.id === id);
    if (!source) return;
    if (store.diagrams.length >= MAX_DIAGRAMS_PER_DATABASE) {
      showNotice('The local diagram limit has been reached.', 'error');
      return;
    }
    let name = `${source.name} copy`;
    let counter = 2;
    while (store.diagrams.some((diagram) => diagram.name.toLowerCase() === name.toLowerCase())) {
      name = `${source.name} copy ${counter}`;
      counter += 1;
    }
    const copy = createLocalDiagram(name, source.schemaFingerprint);
    copy.layout = {
      ...source.layout,
      positions: { ...source.layout.positions },
      options: { ...source.layout.options },
      tableSettings: Object.fromEntries(Object.entries(source.layout.tableSettings).map(([key, value]) => [
        key,
        { ...value, hiddenColumns: [...value.hiddenColumns] },
      ])),
      includedTables: [...source.layout.includedTables],
    };
    setStore((current) => ({
      ...current,
      diagrams: [...current.diagrams, copy],
      activeDiagramId: copy.id,
    }));
    setDialog(null);
    setSelectedTable(null);
    setSelectedRelationshipId(null);
    setFocusTable(null);
    showNotice(`Duplicated as "${copy.name}".`, 'success');
  }, [showNotice, store.diagrams]);

  const handleDeleteDiagram = useCallback((id: string) => {
    setStore((current) => {
      const diagrams = current.diagrams.filter((diagram) => diagram.id !== id);
      const activeDiagramId = current.activeDiagramId === id
        ? diagrams[0]?.id
        : current.activeDiagramId;
      return { ...current, diagrams, activeDiagramId };
    });
    if (selectedTable || selectedRelationshipId) {
      setSelectedTable(null);
      setSelectedRelationshipId(null);
    }
    setFocusTable(null);
    showNotice('Diagram deleted. The database was not changed.', 'info');
  }, [selectedRelationshipId, selectedTable, showNotice]);

  const handleImportFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const imported = parseDiagramExport(parsed);
      if (imported.length === 0) throw new Error('The file does not contain valid LibSQLite diagram layouts.');

      const merged = [...store.diagrams];
      const names = new Set(merged.map((diagram) => diagram.name.toLowerCase()));
      let firstImportedId: string | undefined;

      for (const candidate of imported) {
        if (merged.length >= MAX_DIAGRAMS_PER_DATABASE) break;
        const diagram = sanitizeImportedDiagram(candidate, names);
        if (!diagram) continue;
        merged.push(diagram);
        names.add(diagram.name.toLowerCase());
        firstImportedId ??= diagram.id;
      }

      setStore((current) => ({
        ...current,
        diagrams: merged,
        activeDiagramId: firstImportedId ?? current.activeDiagramId,
      }));
      setDialog(null);
      setSelectedTable(null);
      setSelectedRelationshipId(null);
      setFocusTable(null);
      showNotice(`Imported ${merged.length - store.diagrams.length} diagram${merged.length - store.diagrams.length === 1 ? '' : 's'}.`, 'success');
    } catch (error: any) {
      showNotice(error?.message || 'Could not import that JSON file.', 'error');
    }
  }, [showNotice, store.diagrams]);

  const handleExport = useCallback(async (action: 'view' | 'full' | 'copy' | 'print' | 'json') => {
    if (!activeDiagram) return;
    if (action === 'json') {
      downloadJson(makeExportPayload(storeRef.current), `${sanitizeFileName(exportName)}-layouts.json`);
      return;
    }
    if (!canvasRef.current) throw new Error('The diagram canvas is not ready.');
    if (action === 'view') await canvasRef.current.exportPng('view');
    if (action === 'full') await canvasRef.current.exportPng('full');
    if (action === 'copy') await canvasRef.current.copyPng();
    if (action === 'print') await canvasRef.current.print();
  }, [activeDiagram, exportName]);

  const handleSyncSchema = useCallback(() => {
    if (!schema) return;
    updateActiveDiagram((diagram) => ({
      ...diagram,
      schemaFingerprint: schema.fingerprint,
      updatedAt: new Date().toISOString(),
    }));
    showNotice('Schema fingerprint updated. Layout preserved.', 'success');
  }, [schema, showNotice, updateActiveDiagram]);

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
        onClick: () => handleAddRelated(tableName),
      },
      {
        label: 'Collapse / expand',
        icon: <Rows3 size={14} />,
        onClick: () => handleToggleCollapsed(tableName),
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
  }, [databaseId, handleAddRelated, handleFitNeighborhood, handleRemoveTable, handleToggleCollapsed, handleZoomToTable, menu.table, router]);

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

  if (authLoading || !hydrated || (databaseLoading && !schema)) {
    return workspaceSkeleton();
  }

  if (!user) return null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0a0a0a] text-zinc-300">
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
          {database?.type && <span className="rounded border border-zinc-800 bg-zinc-800/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400">{database.type}</span>}
        </div>
      </div>

      {schemaError && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{schemaError}</span>
          <button type="button" onClick={() => loadSchema(true)} className="shrink-0 rounded-md border border-red-500/30 px-2 py-1 text-xs text-red-200 hover:bg-red-500/10">
            Retry
          </button>
        </div>
      )}

      {storageError && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <span>{storageError}</span>
          <button type="button" onClick={() => setStorageError('')} className="shrink-0 text-amber-300/80 hover:text-amber-200" aria-label="Dismiss storage warning">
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
            canCreate={Boolean(schema) && !schemaError}
            onCreate={() => setDialog('create')}
            onRetry={() => loadSchema(true)}
          />
        </div>
      ) : (
        <>
          <DiagramToolbar
            diagrams={store.diagrams}
            activeDiagram={activeDiagram}
            saveState={saveState}
            schemaLoading={schemaLoading}
            search={search}
            onSearchChange={setSearch}
            tables={(schema?.tables ?? []).filter((table) => activeDiagram.layout.includedTables.includes(table.name))}
            onSearchSelectTable={handleZoomToTable}
            onSelectDiagram={setActiveDiagram}
            onCreateDiagram={() => setDialog('create')}
            onManageDiagrams={() => setDialog('manage')}
            onAddTables={() => setDialog('add-tables')}
            onArrange={handleArrange}
            onFitView={() => canvasRef.current?.fitView()}
            onRefreshSchema={() => loadSchema(true)}
            onOptionChange={handleOptionChange}
            onExport={() => setDialog('export')}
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
                <button type="button" onClick={() => setDialog('add-tables')} className="rounded-md border border-amber-500/30 px-2.5 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/10">
                  Review tables
                </button>
                <button type="button" onClick={handleSyncSchema} className="rounded-md bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400">
                  Acknowledge
                </button>
              </div>
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1 p-3">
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
                    if (relationshipId) setSelectedTable(null);
                  }}
                  onNodePositionChange={(table, position) => {
                    updateActiveLayout((layout) => ({
                      ...layout,
                      positions: { ...layout.positions, [table]: position },
                    }));
                  }}
                  onViewportChange={(viewport) => {
                    updateActiveLayout((layout) => ({ ...layout, viewport }));
                  }}
                  onTableContextMenu={handleTableContextMenu}
                  onToggleCollapsed={handleToggleCollapsed}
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
                      <DiagramCanvasEmptyState onAddTables={() => setDialog('add-tables')} />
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
                        onClick={() => loadSchema(true)}
                        className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-200 hover:bg-red-500/20"
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="hidden xl:flex">
              {schema ? (
                <DiagramInspector
                  databaseId={databaseId}
                  schema={schema}
                  layout={activeDiagram.layout}
                  selectedTable={selectedTable}
                  selectedRelationshipId={selectedRelationshipId}
                  onClose={() => {
                    setSelectedTable(null);
                    setSelectedRelationshipId(null);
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
                  onAddRelated={handleAddRelated}
                  onRemoveTable={handleRemoveTable}
                  onToggleColumn={handleToggleColumn}
                  onToggleCollapsed={handleToggleCollapsed}
                  onTableColor={handleTableColor}
                />
              ) : (
                <aside className="flex h-full w-[320px] shrink-0 flex-col border-l border-zinc-800/80 bg-[#09090b] p-4">
                  <div className="skeleton h-4 w-24" />
                  <div className="mt-4 skeleton h-20 w-full rounded-xl" />
                  <div className="mt-3 skeleton h-12 w-full rounded-xl" />
                </aside>
              )}
            </div>
          </div>
        </>
      )}

      <CreateDiagramDialog
        open={dialog === 'create'}
        schema={schema}
        existingNames={store.diagrams.map((diagram) => diagram.name)}
        onClose={() => setDialog(null)}
        onCreate={handleCreate}
      />

      {schema && activeDiagram && (
        <AddTablesDialog
          open={dialog === 'add-tables'}
          schema={schema}
          includedTables={activeDiagram.layout.includedTables}
          onClose={() => setDialog(null)}
          onApply={handleAddTables}
        />
      )}

      <DiagramListDialog
        open={dialog === 'manage'}
        diagrams={store.diagrams}
        activeDiagramId={activeDiagram?.id}
        onClose={() => setDialog(null)}
        onSelect={(id) => {
          setActiveDiagram(id);
          setDialog(null);
        }}
        onCreate={() => setDialog('create')}
        onRename={handleRenameDiagram}
        onDuplicate={handleDuplicateDiagram}
        onDelete={handleDeleteDiagram}
        onExport={() => {
          downloadJson(makeExportPayload(storeRef.current), `${sanitizeFileName(databaseName)}-diagrams.json`);
        }}
        onImportFile={handleImportFile}
      />

      <DiagramExportDialog
        open={dialog === 'export'}
        diagramName={activeDiagram?.name || 'Diagram'}
        onClose={() => setDialog(null)}
        onExport={handleExport}
      />

      <ContextMenu
        open={menu.open}
        x={menu.x}
        y={menu.y}
        items={menuItems}
        onClose={closeMenu}
      />

      {notice && (
        <div className={`fixed bottom-4 right-4 z-50 flex max-w-sm items-start gap-2 rounded-xl border px-4 py-3 text-sm shadow-2xl animate-slideUp ${
          notice.tone === 'error'
            ? 'border-red-500/25 bg-[#1a0f11] text-red-300'
            : notice.tone === 'success'
              ? 'border-emerald-500/25 bg-[#0d1512] text-emerald-200'
              : 'border-zinc-700 bg-[#111114] text-zinc-300'
        }`} role="status">
          <span className="min-w-0 flex-1">{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 opacity-60 hover:opacity-100" aria-label="Dismiss notification">
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

function RefreshPulse() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
      Schema
    </span>
  );
}
