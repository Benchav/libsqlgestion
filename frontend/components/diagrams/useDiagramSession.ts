"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../lib/useAuth';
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
import { findDiagramTable, relatedTableNames } from '../../lib/diagram-normalize';
import {
  createLocalDiagram,
  emptyDiagramStore,
  loadDiagramStore,
  makeExportPayload,
  parseDiagramExport,
  saveDiagramStore,
  sanitizeImportedDiagram,
} from '../../lib/diagram-storage';

export type DiagramDialog = 'create' | 'add-tables' | 'manage' | 'export' | null;

export type DiagramNotice = {
  message: string;
  tone: 'success' | 'error' | 'info';
};

type UseDiagramSessionOptions = {
  databaseId: string;
  schema: DiagramSchema | null;
};

export function useDiagramSession({ databaseId, schema }: UseDiagramSessionOptions) {
  const { user, loading: authLoading } = useAuth();
  const [store, setStore] = useState<DiagramStore>(emptyDiagramStore);
  const [hydrated, setHydrated] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [storageError, setStorageError] = useState('');
  const [dialog, setDialog] = useState<DiagramDialog>(null);
  const [notice, setNotice] = useState<DiagramNotice | null>(null);

  const storeRef = useRef(store);
  const hydratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  const activeDiagram = useMemo(() => (
    store.diagrams.find((diagram) => diagram.id === store.activeDiagramId) ?? store.diagrams[0]
  ), [store.activeDiagramId, store.diagrams]);

  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const showNotice = useCallback((message: string, tone: DiagramNotice['tone'] = 'info') => {
    setNotice({ message, tone });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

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
    setDialog(null);
  }, []);

  const createDiagram = useCallback((input: { name: string; tableNames: string[] }) => {
    if (!schema || !hydrated) return;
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
    showNotice(`Created "${created.name}".`, 'success');
  }, [hydrated, schema, showNotice, store.diagrams]);

  const addTables = useCallback((includedTables: string[]) => {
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

    setDialog(null);
    if (added.length > 0) showNotice(`Added ${added.length} table${added.length === 1 ? '' : 's'}.`, 'success');
    else if (removed.length > 0) showNotice(`Removed ${removed.length} table${removed.length === 1 ? '' : 's'} from the diagram.`, 'info');
  }, [activeDiagram, schema, showNotice, updateActiveDiagram]);

  const addRelated = useCallback((tableName: string) => {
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

  const removeTable = useCallback((tableName: string) => {
    if (!activeDiagram) return;
    const next = activeDiagram.layout.includedTables.filter((name) => name !== tableName);
    updateActiveDiagram((diagram) => ({
      ...diagram,
      updatedAt: new Date().toISOString(),
      layout: layoutWithTables(next, diagram.layout),
    }));
    showNotice(`Removed "${tableName}" from the diagram. The table is untouched in the database.`, 'info');
  }, [activeDiagram, showNotice, updateActiveDiagram]);

  const arrange = useCallback(() => {
    if (!schema || !activeDiagram) return null;
    const direction = activeDiagram.layout.options.layoutDirection;
    updateActiveLayout((layout) => autoArrangeLayout(schema, layout, direction));
    return direction;
  }, [activeDiagram, schema, updateActiveLayout]);

  const updateOptions = useCallback((patch: Partial<DiagramOptions>) => {
    const direction = patch.layoutDirection ?? null;

    updateActiveLayout((layout) => {
      if (patch.layoutDirection && schema) {
        return autoArrangeLayout(
          schema,
          {
            ...layout,
            options: { ...layout.options, ...patch },
          },
          patch.layoutDirection,
        );
      }
      return {
        ...layout,
        options: { ...layout.options, ...patch },
      };
    });

    return direction;
  }, [schema, updateActiveLayout]);

  const setTableColor = useCallback((tableName: string, color: TableColor) => {
    updateActiveLayout((layout) => ({
      ...layout,
      tableSettings: {
        ...layout.tableSettings,
        [tableName]: { ...getTableSettings(layout, tableName), color },
      },
    }));
  }, [updateActiveLayout]);

  const toggleCollapsed = useCallback((tableName: string) => {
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

  const toggleColumn = useCallback((tableName: string, columnName: string) => {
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

  const renameDiagram = useCallback((id: string, name: string) => {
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

  const duplicateDiagram = useCallback((id: string) => {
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
    showNotice(`Duplicated as "${copy.name}".`, 'success');
  }, [showNotice, store.diagrams]);

  const deleteDiagram = useCallback((id: string) => {
    setStore((current) => {
      const diagrams = current.diagrams.filter((diagram) => diagram.id !== id);
      const activeDiagramId = current.activeDiagramId === id
        ? diagrams[0]?.id
        : current.activeDiagramId;
      return { ...current, diagrams, activeDiagramId };
    });
    showNotice('Diagram deleted. The database was not changed.', 'info');
  }, [showNotice]);

  const importFile = useCallback(async (file: File) => {
    if (!hydrated) return;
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
      showNotice(`Imported ${merged.length - store.diagrams.length} diagram${merged.length - store.diagrams.length === 1 ? '' : 's'}.`, 'success');
    } catch (error: any) {
      showNotice(error?.message || 'Could not import that JSON file.', 'error');
    }
  }, [hydrated, showNotice, store.diagrams]);

  const syncSchema = useCallback(() => {
    if (!schema) return;
    updateActiveDiagram((diagram) => ({
      ...diagram,
      schemaFingerprint: schema.fingerprint,
      updatedAt: new Date().toISOString(),
    }));
    showNotice('Schema fingerprint updated. Layout preserved.', 'success');
  }, [schema, showNotice, updateActiveDiagram]);

  const exportPayload = useCallback(() => makeExportPayload(storeRef.current), []);

  return {
    user,
    authLoading,
    hydrated,
    diagrams: store.diagrams,
    activeDiagram,
    activeDiagramId: store.activeDiagramId,
    saveState,
    storageError,
    dismissStorageError: () => setStorageError(''),
    dialog,
    setDialog,
    openCreateDialog: () => setDialog('create'),
    openAddTablesDialog: () => setDialog('add-tables'),
    openManageDialog: () => setDialog('manage'),
    openExportDialog: () => setDialog('export'),
    closeDialog: () => setDialog(null),
    notice,
    dismissNotice,
    showNotice,
    setActiveDiagram,
    createDiagram,
    addTables,
    addRelated,
    removeTable,
    arrange,
    updateOptions,
    setTableColor,
    toggleCollapsed,
    toggleColumn,
    renameDiagram,
    duplicateDiagram,
    deleteDiagram,
    importFile,
    syncSchema,
    exportPayload,
    saveNow,
    updateActiveLayout,
  };
}

export type DiagramSession = ReturnType<typeof useDiagramSession>;
