"use client";

import { useMemo, useState, type MouseEvent } from 'react';
import {
  Search,
  RotateCw,
  LayoutGrid,
  MoreVertical,
  Network,
  Plus,
  Settings2,
} from 'lucide-react';
import type { LocalDiagram } from '../../lib/diagram-types';

type TableInfo = {
  table: string;
  kind: 'table' | 'view';
  rowCount: number | null;
  columns: Array<{ name: string; type: string; pk: number }>;
};

type Props = {
  tables: TableInfo[];
  activeTable: string | null;
  activeKind: 'table' | 'view';
  activeTab: 'data' | 'sql' | 'diagram';
  diagrams: LocalDiagram[];
  activeDiagramId?: string;
  onSelectTable: (table: string) => void;
  onSelectKind: (kind: 'table' | 'view') => void;
  onSelectTab: (tab: 'data' | 'sql' | 'diagram') => void;
  onSelectDiagram: (id: string) => void;
  onCreateDiagram: () => void;
  onManageDiagrams: () => void;
  onRefresh: () => void;
  onTableMenu?: (table: string, event: MouseEvent) => void;
  loading?: boolean;
  diagramReady?: boolean;
  canCreateDiagram?: boolean;
};

export function TableSidebar({
  tables,
  activeTable,
  activeKind,
  activeTab,
  diagrams,
  activeDiagramId,
  onSelectTable,
  onSelectKind,
  onSelectTab,
  onSelectDiagram,
  onCreateDiagram,
  onManageDiagrams,
  onRefresh,
  onTableMenu,
  loading = false,
  diagramReady = false,
  canCreateDiagram = false,
}: Props) {
  const [tableQuery, setTableQuery] = useState('');
  const [diagramQuery, setDiagramQuery] = useState('');
  const isDiagramTab = activeTab === 'diagram';

  const visibleTables = useMemo(
    () => tables.filter((table) => (
      table.kind === activeKind
      && table.table.toLowerCase().includes(tableQuery.toLowerCase())
    )),
    [activeKind, tableQuery, tables],
  );

  const visibleDiagrams = useMemo(
    () => diagrams.filter((diagram) => diagram.name.toLowerCase().includes(diagramQuery.toLowerCase())),
    [diagramQuery, diagrams],
  );

  const searchValue = isDiagramTab ? diagramQuery : tableQuery;
  const setSearchValue = isDiagramTab ? setDiagramQuery : setTableQuery;

  return (
    <div className="w-64 flex-shrink-0 bg-[#09090b] border-r border-zinc-800/80 flex flex-col h-full text-[13px]">
      <div className="p-4 flex flex-col gap-4">
        <button
          onClick={() => onSelectTab('sql')}
          className={`w-full flex items-center gap-2 px-3 py-2 rounded-md transition-colors text-left ${
            activeTab === 'sql'
              ? 'bg-zinc-800/80 text-zinc-100'
              : 'text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200'
          }`}
        >
          <div className="w-4 h-4 rounded-sm border border-zinc-500 flex items-center justify-center text-[10px] font-mono">_</div>
          <span className="font-medium">SQL console</span>
        </button>

        <div className="flex items-center justify-between mt-2">
          <span className="text-[10px] font-semibold tracking-widest text-zinc-500 uppercase">
            {isDiagramTab ? 'Diagrams' : 'Schema'}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="text-zinc-500 hover:text-zinc-300 transition-colors p-1 rounded hover:bg-zinc-800"
            title="Refresh schema"
          >
            <RotateCw size={14} />
          </button>
        </div>

        <div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" size={14} />
            <input
              type="text"
              placeholder={
                isDiagramTab
                  ? 'Search diagrams'
                  : activeKind === 'view'
                    ? 'Search views'
                    : 'Search tables'
              }
              value={searchValue}
              onChange={(event) => setSearchValue(event.target.value)}
              className="w-full bg-[#18181b] border border-zinc-800 rounded-lg pl-9 pr-3 py-1.5 text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600 transition-colors"
            />
          </div>
          <div className="text-[11px] text-zinc-600 mt-2 font-medium">
            {isDiagramTab
              ? `${visibleDiagrams.length} diagram${visibleDiagrams.length === 1 ? '' : 's'}`
              : `${visibleTables.length} ${activeKind === 'view' ? 'view' : 'table'}${visibleTables.length === 1 ? '' : 's'}`}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onSelectKind('table');
              onSelectTab('data');
            }}
            className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
              activeTab === 'data' && activeKind === 'table'
                ? 'bg-zinc-800 text-zinc-200'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Tables
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectKind('view');
              onSelectTab('data');
            }}
            className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
              activeTab === 'data' && activeKind === 'view'
                ? 'bg-zinc-800 text-zinc-200'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Views
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('diagram')}
            className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
              isDiagramTab
                ? 'bg-emerald-500/15 text-emerald-200'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Diagrams
          </button>
        </div>

        {isDiagramTab && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCreateDiagram}
              disabled={!diagramReady || !canCreateDiagram}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus size={13} /> New
            </button>
            <button
              type="button"
              onClick={onManageDiagrams}
              disabled={!diagramReady}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Settings2 size={13} /> Manage
            </button>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-4 custom-scrollbar">
        {isDiagramTab ? (
          !diagramReady ? (
            <div className="flex flex-col gap-1.5 px-1">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between px-3 py-2.5 rounded-md"
                  style={{ animationDelay: `${index * 50}ms` }}
                >
                  <div className="flex items-center gap-2">
                    <div className="skeleton w-4 h-4 rounded" />
                    <div className="skeleton skeleton-text" style={{ width: `${70 + index * 18}px` }} />
                  </div>
                  <div className="skeleton skeleton-text-sm w-5" />
                </div>
              ))}
            </div>
          ) : visibleDiagrams.length === 0 ? (
            <div className="px-3 py-6 text-center animate-fadeIn">
              <Network size={20} className="mx-auto text-zinc-600" />
              <div className="mt-2 text-xs text-zinc-500">No diagrams yet</div>
              <button
                type="button"
                onClick={onCreateDiagram}
                disabled={!canCreateDiagram}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus size={12} /> Create diagram
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {visibleDiagrams.map((diagram, index) => {
                const active = activeDiagramId === diagram.id;
                return (
                  <div
                    key={diagram.id}
                    role="button"
                    tabIndex={0}
                    className={`group w-full flex items-center justify-between px-3 py-2 rounded-md transition-all text-left stagger-item cursor-default ${
                      active
                        ? 'bg-emerald-500/10 text-emerald-100'
                        : 'text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200'
                    }`}
                    style={{ animationDelay: `${index * 30}ms` }}
                    onClick={() => {
                      onSelectDiagram(diagram.id);
                      onSelectTab('diagram');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectDiagram(diagram.id);
                        onSelectTab('diagram');
                      }
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2 overflow-hidden">
                      <Network size={14} className={active ? 'text-emerald-300' : 'text-zinc-500'} />
                      <span className="truncate font-medium">{diagram.name}</span>
                    </div>
                    <span className={`ml-2 shrink-0 font-mono text-[10px] ${active ? 'text-emerald-300/80' : 'text-zinc-600'}`}>
                      {diagram.layout.includedTables.length}
                    </span>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <>
            {loading ? (
              <div className="flex flex-col gap-1.5 px-1">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between px-3 py-2.5 rounded-md"
                    style={{ animationDelay: `${i * 50}ms` }}
                  >
                    <div className="flex items-center gap-2">
                      <div className="skeleton w-4 h-4 rounded" />
                      <div className="skeleton skeleton-text" style={{ width: `${60 + Math.random() * 60}px` }} />
                    </div>
                    <div className="skeleton skeleton-text-sm w-5" />
                  </div>
                ))}
              </div>
            ) : visibleTables.length === 0 ? (
              <div className="px-3 py-5 text-center animate-fadeIn">
                <div className="text-xs text-zinc-500">
                  No {activeKind === 'table' ? 'tables' : 'views'} found
                </div>
                {activeKind === 'view' && (
                  <div className="mt-2 text-[11px] leading-5 text-zinc-600">
                    Views are read-only SQL queries stored in the database. Create one with
                    <span className="font-mono text-zinc-500"> CREATE VIEW </span>
                    in the SQL console, then refresh the schema.
                  </div>
                )}
              </div>
            ) : null}

            {!loading && (
              <div className="flex flex-col gap-0.5">
                {visibleTables.map((table, index) => (
                  <div
                    key={table.table}
                    role="button"
                    tabIndex={0}
                    className={`group w-full flex items-center justify-between px-3 py-2 rounded-md transition-all text-left stagger-item cursor-default ${
                      activeTab === 'data' && activeTable === table.table
                        ? 'bg-zinc-800/80 text-zinc-100'
                        : 'text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200'
                    }`}
                    style={{ animationDelay: `${index * 30}ms` }}
                    onClick={() => {
                      onSelectTable(table.table);
                      onSelectTab('data');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectTable(table.table);
                        onSelectTab('data');
                      }
                    }}
                    onContextMenu={(event) => {
                      if (!onTableMenu) return;
                      event.preventDefault();
                      onTableMenu(table.table, event);
                    }}
                  >
                    <div className="flex items-center gap-2 overflow-hidden">
                      <LayoutGrid
                        size={14}
                        className={activeTab === 'data' && activeTable === table.table ? 'text-zinc-300' : 'text-zinc-500'}
                      />
                      <span className="font-medium truncate">{table.table}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono ${activeTable === table.table ? 'text-zinc-400' : 'text-zinc-600'}`}
                        title={table.rowCount === null ? 'Row count loads when you open the table' : undefined}
                      >
                        {table.rowCount === null ? '—' : table.rowCount}
                      </span>
                      {onTableMenu && (
                        <MoreVertical size={12} className="text-zinc-600 opacity-0 group-hover:opacity-100" />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </nav>
    </div>
  );
}
