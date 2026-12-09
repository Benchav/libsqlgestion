"use client";

import { useEffect, useMemo, useState } from 'react';
import { Network, Search, Table2 } from 'lucide-react';
import type { DiagramSchema } from '../../lib/diagram-types';
import { DiagramModal, PrimaryButton, SecondaryButton } from './DiagramModal';

type StartMode = 'all' | 'selected' | 'empty';

type CreateDiagramDialogProps = {
  open: boolean;
  schema: DiagramSchema | null;
  existingNames: string[];
  onClose: () => void;
  onCreate: (input: { name: string; tableNames: string[] }) => void;
};

function tableKindLabel(kind: 'table' | 'view') {
  return kind === 'view' ? 'View' : 'Table';
}

export function CreateDiagramDialog({
  open,
  schema,
  existingNames,
  onClose,
  onCreate,
}: CreateDiagramDialogProps) {
  const [name, setName] = useState('Database overview');
  const [mode, setMode] = useState<StartMode>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const tables = useMemo(() => schema?.tables ?? [], [schema]);
  const databaseTables = useMemo(() => tables.filter((table) => table.kind === 'table'), [tables]);
  const filteredTables = useMemo(() => {
    const term = search.trim().toLowerCase();
    return tables.filter((table) => !term
      || table.name.toLowerCase().includes(term)
      || table.columns.some((column) => column.name.toLowerCase().includes(term)));
  }, [search, tables]);

  useEffect(() => {
    if (!open) return;
    const firstTable = tables.find((table) => table.kind === 'table')?.name;
    setName('Database overview');
    setMode('all');
    setSelected(firstTable ? [firstTable] : []);
    setSearch('');
    setError('');
  }, [open, tables]);

  const toggleTable = (tableName: string) => {
    setSelected((current) => current.includes(tableName)
      ? current.filter((nameValue) => nameValue !== tableName)
      : [...current, tableName]);
  };

  const submit = () => {
    const normalizedName = name.trim();
    if (!normalizedName) {
      setError('Give the diagram a name.');
      return;
    }
    if (existingNames.some((existing) => existing.toLowerCase() === normalizedName.toLowerCase())) {
      setError('A diagram with this name already exists in this database.');
      return;
    }

    const tableNames = mode === 'all'
      ? databaseTables.map((table) => table.name)
      : mode === 'empty'
        ? []
        : selected;

    onCreate({ name: normalizedName, tableNames });
  };

  return (
    <DiagramModal
      open={open}
      title="Create diagram"
      description="Choose the tables to visualize. The layout is saved only in this browser; your database is never modified."
      icon={<Network size={18} />}
      onClose={onClose}
      footer={(
        <>
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton onClick={submit} disabled={!schema}>Create diagram</PrimaryButton>
        </>
      )}
    >
      <div className="space-y-5">
        <div>
          <label htmlFor="diagram-name" className="mb-2 block text-sm font-medium text-zinc-300">Name</label>
          <input
            id="diagram-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError('');
            }}
            maxLength={80}
            className="w-full rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 outline-none transition-colors focus:border-zinc-600"
            placeholder="Database overview"
          />
          {error && (
            <div className="mt-2 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-400">
              {error}
            </div>
          )}
        </div>

        <div>
          <span className="mb-2 block text-sm font-medium text-zinc-300">Start with</span>
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              { id: 'all' as const, title: 'All tables', description: `${databaseTables.length} table${databaseTables.length === 1 ? '' : 's'}` },
              { id: 'selected' as const, title: 'Select tables', description: `${selected.length} selected` },
              { id: 'empty' as const, title: 'Empty canvas', description: 'Add later' },
            ].map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setMode(option.id)}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  mode === option.id
                    ? 'border-emerald-500/40 bg-emerald-500/10'
                    : 'border-zinc-800 bg-[#0b0b0d] hover:border-zinc-700'
                }`}
              >
                <span className={`block text-sm font-medium ${mode === option.id ? 'text-emerald-200' : 'text-zinc-200'}`}>
                  {option.title}
                </span>
                <span className="mt-1 block text-xs text-zinc-500">{option.description}</span>
              </button>
            ))}
          </div>
        </div>

        {mode === 'selected' && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium text-zinc-300">Tables and views</span>
              <div className="flex gap-2 text-xs">
                <button type="button" onClick={() => setSelected(filteredTables.map((table) => table.name))} className="text-emerald-300 hover:text-emerald-200">
                  Select all
                </button>
                <button type="button" onClick={() => setSelected([])} className="text-zinc-500 hover:text-zinc-300">
                  Clear
                </button>
              </div>
            </div>
            <div className="relative mb-2">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search tables or columns"
                className="w-full rounded-lg border border-zinc-800 bg-[#050505] py-2 pl-9 pr-3 text-sm text-zinc-100 outline-none focus:border-zinc-600"
              />
            </div>
            <div className="diagram-scrollbar max-h-64 space-y-1 overflow-y-auto rounded-xl border border-zinc-800 bg-[#050505] p-2">
              {filteredTables.length === 0 ? (
                <div className="px-2 py-6 text-center text-sm text-zinc-500">No tables or views found.</div>
              ) : filteredTables.map((table) => (
                <label
                  key={table.name}
                  className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm text-zinc-300 transition-colors hover:bg-zinc-900"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(table.name)}
                    onChange={() => toggleTable(table.name)}
                    className="accent-emerald-500"
                  />
                  <Table2 size={14} className="text-zinc-500" />
                  <span className="min-w-0 flex-1 truncate font-medium">{table.name}</span>
                  <span className="text-[10px] uppercase tracking-wider text-zinc-600">{tableKindLabel(table.kind)}</span>
                  <span className="font-mono text-[10px] text-zinc-600">{table.columns.length}c</span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-zinc-800 bg-[#0b0b0b] px-4 py-3 text-xs leading-5 text-zinc-500">
          Diagrams are stored in this browser for this database and account. They are not written to the
          database or the control plane. Use Export in the diagram toolbar to keep a copy.
        </div>
      </div>
    </DiagramModal>
  );
}
