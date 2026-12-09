"use client";

import { useState } from 'react';
import {
  Clipboard,
  Download,
  FileJson,
  Image as ImageIcon,
  Printer,
} from 'lucide-react';
import { DiagramModal } from './DiagramModal';

type ExportAction = 'view' | 'full' | 'copy' | 'print' | 'json';

type DiagramExportDialogProps = {
  open: boolean;
  diagramName: string;
  onClose: () => void;
  onExport: (action: ExportAction) => Promise<void>;
};

const actions: Array<{
  id: ExportAction;
  title: string;
  description: string;
  icon: typeof ImageIcon;
  recommended?: boolean;
}> = [
  {
    id: 'full',
    title: 'PNG · full diagram',
    description: 'Every table and relationship, at the diagram’s native resolution.',
    icon: Download,
    recommended: true,
  },
  {
    id: 'view',
    title: 'PNG · current view',
    description: 'Only the area currently visible on the canvas.',
    icon: ImageIcon,
  },
  {
    id: 'copy',
    title: 'Copy image',
    description: 'Copy the current view to the clipboard as PNG.',
    icon: Clipboard,
  },
  {
    id: 'print',
    title: 'Print / Save as PDF',
    description: 'Open the browser print dialog with the full diagram.',
    icon: Printer,
  },
  {
    id: 'json',
    title: 'Layout JSON',
    description: 'Export every local diagram for backup or another browser.',
    icon: FileJson,
  },
];

export function DiagramExportDialog({
  open,
  diagramName,
  onClose,
  onExport,
}: DiagramExportDialogProps) {
  const [busy, setBusy] = useState<ExportAction | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const run = async (action: ExportAction) => {
    setBusy(action);
    setMessage('');
    setError('');
    try {
      await onExport(action);
      if (action === 'copy') setMessage('Image copied to the clipboard.');
      else if (action === 'json') setMessage('Layout JSON downloaded.');
      else if (action === 'print') setMessage('Print dialog opened.');
      else if (action === 'full') setMessage('Complete diagram downloaded.');
      else setMessage('Current view downloaded.');
    } catch (caught: any) {
      setError(caught?.message || 'Export failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <DiagramModal
      open={open}
      title="Export diagram"
      description={`Export "${diagramName}" for documentation, review, or backup.`}
      onClose={onClose}
      widthClassName="max-w-2xl"
    >
      <div className="space-y-2">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              onClick={() => run(action.id)}
              disabled={busy !== null}
              className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors hover:bg-zinc-900 disabled:cursor-wait disabled:opacity-60 ${
                action.recommended
                  ? 'border-emerald-500/30 bg-emerald-500/[0.04] hover:border-emerald-500/40'
                  : 'border-zinc-800 bg-[#0b0b0d] hover:border-zinc-700'
              }`}
            >
              <span className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                action.recommended
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                  : 'border-zinc-800 bg-[#0f0f0f] text-zinc-400'
              }`}>
                <Icon size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="block text-sm font-medium text-zinc-200">{action.title}</span>
                  {action.recommended && (
                    <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-emerald-300">
                      Recommended
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-xs text-zinc-500">{action.description}</span>
              </span>
              {busy === action.id && <span className="text-xs text-emerald-300">Working…</span>}
            </button>
          );
        })}
      </div>

      {message && (
        <div className="mt-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-400">
          {error}
        </div>
      )}

      <div className="mt-4 rounded-xl border border-zinc-800 bg-[#0b0b0b] px-4 py-3 text-xs leading-5 text-zinc-500">
        Exports contain schema metadata only: table names, columns, keys, and relationships. No table rows,
        tokens, or query results are included.
      </div>
    </DiagramModal>
  );
}
