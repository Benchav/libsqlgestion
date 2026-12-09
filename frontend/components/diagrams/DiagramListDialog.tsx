"use client";

import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  ListTree,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { LocalDiagram } from '../../lib/diagram-types';
import { DiagramModal, PrimaryButton, SecondaryButton } from './DiagramModal';

type DiagramListDialogProps = {
  open: boolean;
  diagrams: LocalDiagram[];
  activeDiagramId?: string;
  onClose: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
};

export function DiagramListDialog({
  open,
  diagrams,
  activeDiagramId,
  onClose,
  onSelect,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  onExport,
  onImportFile,
}: DiagramListDialogProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sorted = [...diagrams].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  useEffect(() => {
    if (!open) return;
    setEditingId(null);
    setEditingName('');
    setDeletingId(null);
  }, [open]);

  const startRename = (diagram: LocalDiagram) => {
    setEditingId(diagram.id);
    setEditingName(diagram.name);
    setDeletingId(null);
  };

  const commitRename = () => {
    if (!editingId) return;
    const name = editingName.trim();
    if (!name) return;
    onRename(editingId, name);
    setEditingId(null);
    setEditingName('');
  };

  return (
    <DiagramModal
      open={open}
      title="Manage diagrams"
      description="Diagrams are stored in this browser for the current database and account."
      icon={<ListTree size={18} />}
      onClose={onClose}
      footer={(
        <>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mr-auto inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#0f0f0f] px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-800"
          >
            <Upload size={15} /> Import JSON
          </button>
          <SecondaryButton onClick={onExport}>Export JSON</SecondaryButton>
          <PrimaryButton onClick={onCreate}>New diagram</PrimaryButton>
        </>
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onImportFile(file);
          event.target.value = '';
        }}
      />

      <div className="space-y-2">
        {sorted.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center">
            <p className="text-sm text-zinc-400">You do not have any diagrams yet.</p>
            <p className="mt-1 text-xs text-zinc-600">Create one to start visualizing tables and foreign keys.</p>
          </div>
        ) : sorted.map((diagram) => {
          const active = diagram.id === activeDiagramId;
          const deleting = diagram.id === deletingId;
          const editing = diagram.id === editingId;

          return (
            <div
              key={diagram.id}
              className={`rounded-xl border px-3 py-3 transition-colors ${
                active ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-zinc-800 bg-[#0b0b0d]'
              }`}
            >
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onSelect(diagram.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                    active ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-zinc-800 bg-[#0f0f0f] text-zinc-500'
                  }`}>
                    {active ? <Check size={15} /> : <ListTree size={15} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    {editing ? (
                      <input
                        autoFocus
                        value={editingName}
                        onChange={(event) => setEditingName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitRename();
                          if (event.key === 'Escape') setEditingId(null);
                        }}
                        onBlur={commitRename}
                        onClick={(event) => event.stopPropagation()}
                        maxLength={80}
                        className="w-full rounded-md border border-zinc-700 bg-[#050505] px-2 py-1 text-sm text-zinc-100 outline-none"
                      />
                    ) : (
                      <span className={`block truncate text-sm font-medium ${active ? 'text-emerald-100' : 'text-zinc-200'}`}>
                        {diagram.name}
                      </span>
                    )}
                    <span className="mt-0.5 block text-[11px] text-zinc-500">
                      {diagram.layout.includedTables.length} table{diagram.layout.includedTables.length === 1 ? '' : 's'}
                      {' · '}
                      updated {new Date(diagram.updatedAt).toLocaleString()}
                    </span>
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" onClick={() => startRename(diagram)} className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" title="Rename diagram">
                    <Pencil size={13} />
                  </button>
                  <button type="button" onClick={() => onDuplicate(diagram.id)} className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" title="Duplicate diagram">
                    <Plus size={13} />
                  </button>
                  <button type="button" onClick={() => setDeletingId(deleting ? null : diagram.id)} className="rounded-md p-1.5 text-zinc-500 hover:bg-red-500/10 hover:text-red-300" title="Delete diagram">
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {deleting && (
                <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2">
                  <span className="text-xs text-red-300">Delete this local diagram? The database is not affected.</span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setDeletingId(null)} className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800">
                      <X size={12} className="inline" /> Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDelete(diagram.id);
                        setDeletingId(null);
                      }}
                      className="rounded-md bg-red-500 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-400"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex items-start gap-2 rounded-xl border border-zinc-800 bg-[#0b0b0b] px-4 py-3 text-xs leading-5 text-zinc-500">
        <Download size={13} className="mt-0.5 shrink-0 text-zinc-600" />
        <span>
          Export JSON to back up your layouts or move them to another browser. Import merges diagrams with
          new IDs and names, so nothing is overwritten.
        </span>
      </div>
    </DiagramModal>
  );
}
