"use client";

import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  ListTree,
  Maximize2,
  Plus,
  RefreshCw,
  Search,
  WandSparkles,
} from 'lucide-react';
import type {
  DiagramOptions,
  LocalDiagram,
} from '../../lib/diagram-types';

type DiagramToolbarProps = {
  diagrams: LocalDiagram[];
  activeDiagram: LocalDiagram;
  saveState: 'saved' | 'saving' | 'error';
  schemaLoading: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  onSelectDiagram: (id: string) => void;
  onCreateDiagram: () => void;
  onManageDiagrams: () => void;
  onAddTables: () => void;
  onArrange: () => void;
  onFitView: () => void;
  onRefreshSchema: () => void;
  onOptionChange: (patch: Partial<DiagramOptions>) => void;
  onExport: () => void;
};

const selectClassName = 'h-8 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2 text-xs text-zinc-300 outline-none transition-colors hover:border-zinc-700 focus:border-zinc-600';

const buttonClassName = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50';

export function DiagramToolbar({
  diagrams,
  activeDiagram,
  saveState,
  schemaLoading,
  search,
  onSearchChange,
  onSelectDiagram,
  onCreateDiagram,
  onManageDiagrams,
  onAddTables,
  onArrange,
  onFitView,
  onRefreshSchema,
  onOptionChange,
  onExport,
}: DiagramToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/80 bg-[#09090b] px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <div className="relative">
          <select
            value={activeDiagram.id}
            onChange={(event) => onSelectDiagram(event.target.value)}
            className={`${selectClassName} max-w-[230px] min-w-[150px] appearance-none pr-7 font-medium text-zinc-100`}
            aria-label="Select diagram"
          >
            {diagrams.map((diagram) => (
              <option key={diagram.id} value={diagram.id}>{diagram.name}</option>
            ))}
          </select>
          <ChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500" />
        </div>
        <button type="button" onClick={onCreateDiagram} className={buttonClassName} title="Create diagram">
          <Plus size={13} />
          <span className="hidden lg:inline">New</span>
        </button>
        <button type="button" onClick={onManageDiagrams} className={buttonClassName} title="Manage diagrams">
          <ListTree size={13} />
          <span className="hidden lg:inline">Manage</span>
        </button>
      </div>

      <div className="h-5 w-px bg-zinc-800" />

      <div className="relative min-w-[150px] flex-1 sm:max-w-[230px]">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Search tables or columns"
          className="h-8 w-full rounded-md border border-zinc-800 bg-[#0f0f0f] pl-8 pr-2 text-xs text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors focus:border-zinc-600"
          aria-label="Search tables or columns"
        />
      </div>

      <button
        type="button"
        onClick={onAddTables}
        disabled={schemaLoading}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
        title="Add tables to this diagram"
      >
        <Plus size={13} />
        <span className="hidden md:inline">Add tables</span>
      </button>

      <button type="button" onClick={onArrange} disabled={schemaLoading} className={buttonClassName} title="Auto-arrange tables">
        <WandSparkles size={13} />
        <span className="hidden xl:inline">Arrange</span>
      </button>
      <button type="button" onClick={onFitView} className={buttonClassName} title="Fit diagram to view">
        <Maximize2 size={13} />
      </button>
      <button
        type="button"
        onClick={onRefreshSchema}
        disabled={schemaLoading}
        className={buttonClassName}
        title="Refresh schema from database"
      >
        <RefreshCw size={13} className={schemaLoading ? 'animate-spin' : ''} />
      </button>

      <div className="h-5 w-px bg-zinc-800" />

      <label className="sr-only" htmlFor="diagram-detail-level">Detail level</label>
      <select
        id="diagram-detail-level"
        value={activeDiagram.layout.options.detailLevel}
        onChange={(event) => onOptionChange({ detailLevel: event.target.value as DiagramOptions['detailLevel'] })}
        className={selectClassName}
        title="Table detail level"
      >
        <option value="standard">Standard</option>
        <option value="keys">Keys only</option>
        <option value="names">Names only</option>
        <option value="header">Headers only</option>
      </select>

      <label className="sr-only" htmlFor="diagram-notation">Notation</label>
      <select
        id="diagram-notation"
        value={activeDiagram.layout.options.notation}
        onChange={(event) => onOptionChange({ notation: event.target.value as DiagramOptions['notation'] })}
        className={selectClassName}
        title="Relationship notation"
      >
        <option value="crowfoot">Crow&apos;s foot</option>
        <option value="ssms">SQL Server</option>
      </select>

      <button
        type="button"
        onClick={() => onOptionChange({
          layoutDirection: activeDiagram.layout.options.layoutDirection === 'LR' ? 'TB' : 'LR',
        })}
        disabled={schemaLoading}
        className={buttonClassName}
        title={`Layout direction: ${activeDiagram.layout.options.layoutDirection === 'LR' ? 'left to right' : 'top to bottom'}`}
      >
        {activeDiagram.layout.options.layoutDirection}
      </button>

      <button type="button" onClick={onExport} className={buttonClassName} title="Export diagram">
        <Download size={13} />
        <span className="hidden lg:inline">Export</span>
      </button>

      <div className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-500" aria-live="polite">
        {saveState === 'saving' && (
          <>
            <RefreshCw size={12} className="animate-spin text-zinc-500" />
            <span>Saving locally…</span>
          </>
        )}
        {saveState === 'saved' && (
          <>
            <Check size={12} className="text-emerald-400" />
            <span className="hidden sm:inline">Saved in this browser</span>
          </>
        )}
        {saveState === 'error' && (
          <>
            <AlertTriangle size={12} className="text-amber-400" />
            <span className="text-amber-300">Not saved</span>
          </>
        )}
      </div>
    </div>
  );
}
