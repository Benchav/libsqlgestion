"use client";

import { useCallback, useEffect, useState } from 'react';
import { Database, Network } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { DiagramSchema } from '../../lib/diagram-types';
import { normalizeSchema } from '../../lib/diagram-normalize';
import { useDiagramSession } from './useDiagramSession';
import { DiagramWorkspaceView } from './DiagramWorkspaceView';

type DatabaseInfo = {
  id: string;
  name: string;
  type?: string;
  status?: string;
};

type SchemaPayload = {
  tables?: unknown[];
  views?: unknown[];
};

function WorkspaceSkeleton() {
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
        <div className="skeleton h-8 w-40" />
        <div className="skeleton h-8 w-20" />
        <div className="skeleton h-8 w-36" />
        <div className="skeleton h-8 w-24" />
      </div>
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-zinc-500">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900">
            <Network size={22} className="text-zinc-400" />
          </div>
          <div className="text-sm font-medium text-zinc-300">Loading diagram workspace</div>
          <div className="text-xs text-zinc-600">Reading schema metadata only — no database writes.</div>
          <Database size={14} className="text-zinc-700" />
        </div>
      </div>
    </div>
  );
}

export function DiagramWorkspace({ databaseId }: { databaseId: string }) {
  const [database, setDatabase] = useState<DatabaseInfo | null>(null);
  const [databaseLoading, setDatabaseLoading] = useState(true);
  const [schema, setSchema] = useState<DiagramSchema | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaError, setSchemaError] = useState('');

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

  useEffect(() => {
    loadSchema(false);
  }, [loadSchema]);

  const session = useDiagramSession({ databaseId, schema });

  useEffect(() => {
    if (!session.hydrated || !session.activeDiagram) return;
    const url = new URL(window.location.href);
    url.searchParams.set('diagram', session.activeDiagram.id);
    window.history.replaceState(null, '', url);
  }, [session.activeDiagram?.id, session.hydrated]);

  if (session.authLoading || !session.hydrated || (databaseLoading && !schema)) {
    return <WorkspaceSkeleton />;
  }

  return (
    <DiagramWorkspaceView
      databaseId={databaseId}
      databaseName={database?.name || 'Database'}
      databaseType={database?.type}
      schema={schema}
      schemaLoading={schemaLoading}
      schemaError={schemaError}
      session={session}
      variant="full"
      onRefreshSchema={() => loadSchema(true)}
    />
  );
}
