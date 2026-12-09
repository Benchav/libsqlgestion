"use client";

import { useEffect, useMemo, useState } from 'react';
import { Search, Table2 } from 'lucide-react';
import type { DiagramSchema } from '../../lib/diagram-types';
import { DiagramModal, PrimaryButton, SecondaryButton } from './DiagramModal';

type AddTablesDialogProps = {
  open: boolean;
  schema: DiagramSchema;
  includedTables: string[];
  onClose: () => void;
  onApply: (includedTables: string[]) => void;
};

export function AddTablesDialog({
  open,
  schema,
  includedTables,
  onClose,
  onApply,
}: AddTablesDialogProps) {
  const [selected, setSelected] = useState<string[]>(includedTables);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelected(includedTables);
    setSearch('');
  }, [includedTables, open]);

  const filteredTables = useMemo(() => {
    const term = search.trim().toLowerCase();
    return schema.tables.filter((table) => !term
      || table.name.toLowerCase().includes(term)
      || table.columns.some((column) => column.name.toLowerCase().includes(term)));
  }, [schema.tables, search]);

  const selectableNames = filteredTables.map((table) => table.name);
  const allVisibleSelected = selectableNames.length > 0 && selectableNames.every((name) => selected.includes(name));

  const toggle = (tableName: string) => {
    setSelected((current) => current.includes(tableName)
      ? current.filter((name) => name !== tableName)
      : [...current, tableName]);
  };

  return (
    <DiagramModal
      open={open}
      title="Tables in this diagram"
      description="Add or remove tables from the canvas. Removing a table here never deletes it from the database."
      icon={<Table2 size={18} />}
      onClose={onClose}
      footer={(
        <>
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton onClick={() => onApply(selected)}>Apply selection</PrimaryButton>
        </>
      )}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-zinc-400">
            {selected.length} of {schema.tables.length} selected
          </span>
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                if (allVisibleSelected) {
                  setSelected((current) => current.filter((name) => !selectableNames.includes(name)));
                } else {
                  setSelected((current) => [...new Set([...current, ...selectableNames])]);
                }
              }}
              className="text-emerald-300 hover:text-emerald-200"
            >
              {allVisibleSelected ? 'Clear visible' : 'Select visible'}
            </button>
            <button type="button" onClick={() => setSelected([])} className="text-zinc-500 hover:text-zinc-300">
              Clear all
            </button>
          </div>
        </div>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search tables or columns"
            className="w-full rounded-lg border border-zinc-800 bg-[#050505] py-2 pl-9 pr-3 text-sm text-zinc-100 outline-none transition-colors focus:border-zinc-600"
          />
        </div>

        <div className="diagram-scrollbar max-h-[50vh] space-y-1 overflow-y-auto rounded-xl border border-zinc-800 bg-[#050505] p-2">
          {filteredTables.length === 0 ? (
            <div className="px-2 py-8 text-center text-sm text-zinc-500">No tables or views found.</div>
          ) : filteredTables.map((table) => (
            <label
              key={table.name}
              className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm text-zinc-300 transition-colors hover:bg-zinc-900"
            >
              <input
                type="checkbox"
                checked={selected.includes(table.name)}
                onChange={() => toggle(table.name)}
                className="accent-emerald-500"
              />
              <Table2 size={14} className="text-zinc-500" />
              <span className="min-w-0 flex-1 truncate font-medium">{table.name}</span>
              <span className="text-[10px] uppercase tracking-wider text-zinc-600">
                {table.kind === 'view' ? 'View' : 'Table'}
              </span>
              <span className="font-mono text-[10px] text-zinc-600">{table.columns.length}c</span>
            </label>
          ))}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-[#0b0b0b] px-4 py-3 text-xs leading-5 text-zinc-500">
          Tables already in the diagram keep their position. New tables are placed beside the current layout.
        </div>
      </div>
    </DiagramModal>
  );
}
