"use client";

import { Database, Network, Plus, Table2 } from 'lucide-react';

type DiagramEmptyStateProps = {
  databaseName?: string;
  tableCount: number;
  loading: boolean;
  error?: string;
  canCreate: boolean;
  onCreate: () => void;
  onRetry?: () => void;
};

export function DiagramEmptyState({
  databaseName,
  tableCount,
  loading,
  error,
  canCreate,
  onCreate,
  onRetry,
}: DiagramEmptyStateProps) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-800 bg-[#0b0b0d] p-8 text-center shadow-2xl">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-300">
          <Network size={26} />
        </div>
        <h1 className="mt-5 text-xl font-semibold text-zinc-100">Database diagrams</h1>
        <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-zinc-400">
          Visualize the tables and foreign keys of {databaseName ? <span className="text-zinc-200">{databaseName}</span> : 'this database'} without changing anything.
          Arrange the canvas, focus on relationships, and export it for documentation.
        </p>

        {error ? (
          <div className="mt-5 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {error}
            {onRetry && (
              <button type="button" onClick={onRetry} className="ml-2 font-medium text-red-200 underline underline-offset-2">
                Try again
              </button>
            )}
          </div>
        ) : (
          <div className="mt-5 flex items-center justify-center gap-3 text-xs text-zinc-500">
            <span className="inline-flex items-center gap-1.5"><Table2 size={13} /> {tableCount} table{tableCount === 1 ? '' : 's'}</span>
            <span className="h-3 w-px bg-zinc-800" />
            <span className="inline-flex items-center gap-1.5"><Database size={13} /> Read-only schema</span>
          </div>
        )}

        <button
          type="button"
          onClick={onCreate}
          disabled={loading || !canCreate || Boolean(error)}
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={16} />
          {loading ? 'Loading schema…' : 'Create your first diagram'}
        </button>

        <p className="mt-4 text-[11px] leading-5 text-zinc-600">
          Diagrams are stored in this browser. The database, its schema, and its data are never modified by this view.
        </p>
      </div>
    </div>
  );
}

export function DiagramCanvasEmptyState({
  onAddTables,
}: {
  onAddTables: () => void;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-zinc-700 bg-[#0b0b0d]/95 px-8 py-7 text-center shadow-2xl">
      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-800 bg-[#0f0f0f] text-zinc-400">
        <Table2 size={20} />
      </div>
      <h2 className="mt-3 text-base font-semibold text-zinc-100">This diagram is empty</h2>
      <p className="mt-1 text-sm text-zinc-500">Add tables to start visualizing the schema.</p>
      <button
        type="button"
        onClick={onAddTables}
        className="mt-4 inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
      >
        <Plus size={15} /> Add tables
      </button>
    </div>
  );
}
