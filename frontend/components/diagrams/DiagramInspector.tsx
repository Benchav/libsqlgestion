"use client";

import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronRight,
  Columns3,
  ExternalLink,
  Eye,
  EyeOff,
  Focus,
  KeyRound,
  Link2,
  Maximize2,
  Network,
  Plus,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DiagramLayout,
  DiagramSchema,
  DiagramTable,
  TableColor,
} from '../../lib/diagram-types';
import { TABLE_COLORS } from '../../lib/diagram-types';
import { getTableSettings } from '../../lib/diagram-layout';
import { findDiagramTable } from '../../lib/diagram-normalize';

type DiagramInspectorProps = {
  databaseId: string;
  schema: DiagramSchema;
  layout: DiagramLayout;
  selectedTable: string | null;
  selectedRelationshipId: string | null;
  onClose: () => void;
  onSelectTable: (table: string | null) => void;
  onSelectRelationship: (relationshipId: string | null) => void;
  onFocusTable: (table: string) => void;
  onZoomToTable: (table: string) => void;
  onFitNeighborhood: (table: string) => void;
  onAddRelated: (table: string) => void;
  onRemoveTable: (table: string) => void;
  onToggleColumn: (table: string, column: string) => void;
  onToggleCollapsed: (table: string) => void;
  onTableColor: (table: string, color: TableColor) => void;
};

function TableColumnList({
  table,
  hiddenColumns,
  onToggleColumn,
}: {
  table: DiagramTable;
  hiddenColumns: string[];
  onToggleColumn: (table: string, column: string) => void;
}) {
  return (
    <div className="space-y-0.5">
      {table.columns.map((column) => {
        const hidden = hiddenColumns.includes(column.name);
        return (
          <div
            key={column.name}
            className={`group flex items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-zinc-900 ${hidden ? 'opacity-45' : ''}`}
          >
            <span className={column.primaryKey ? 'text-amber-400' : column.foreignKey ? 'text-blue-400' : 'text-zinc-600'}>
              {column.primaryKey ? <KeyRound size={11} /> : column.foreignKey ? <Link2 size={11} /> : <span className="block h-1 w-1 rounded-full bg-zinc-700" />}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-zinc-300" title={column.name}>{column.name}</span>
            <span className="max-w-[86px] truncate font-mono text-[9px] text-zinc-600" title={column.type}>{column.type}</span>
            {!column.notNull && !column.primaryKey && <span className="font-mono text-[8px] text-zinc-600">NULL</span>}
            <button
              type="button"
              onClick={() => onToggleColumn(table.name, column.name)}
              className="rounded p-0.5 text-zinc-600 opacity-0 transition-opacity hover:text-zinc-200 group-hover:opacity-100"
              title={hidden ? 'Show column' : 'Hide column'}
            >
              {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function DiagramInspector({
  databaseId,
  schema,
  layout,
  selectedTable,
  selectedRelationshipId,
  onClose,
  onSelectTable,
  onSelectRelationship,
  onFocusTable,
  onZoomToTable,
  onFitNeighborhood,
  onAddRelated,
  onRemoveTable,
  onToggleColumn,
  onToggleCollapsed,
  onTableColor,
}: DiagramInspectorProps) {
  const table = selectedTable ? findDiagramTable(schema, selectedTable) : undefined;
  const relationship = selectedRelationshipId
    ? schema.relationships.find((entry) => entry.id === selectedRelationshipId)
    : undefined;
  const settings = table ? getTableSettings(layout, table.name) : null;

  const outgoing = table
    ? schema.relationships.filter((entry) => entry.childTable.toLowerCase() === table.name.toLowerCase())
    : [];
  const incoming = table
    ? schema.relationships.filter((entry) => entry.parentTable.toLowerCase() === table.name.toLowerCase())
    : [];
  const included = new Set(layout.includedTables);

  return (
    <aside className="flex h-full w-[320px] shrink-0 flex-col border-l border-zinc-800/80 bg-[#09090b]">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
        <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
          <Network size={13} />
          <span>Inspector</span>
        </div>
        {(table || relationship) && (
          <button type="button" onClick={onClose} className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" aria-label="Close inspector">
            <X size={14} />
          </button>
        )}
      </div>

      <div className="diagram-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
        {table && settings ? (
          <div className="space-y-5">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-[#0f0f0f] text-zinc-300">
                  {table.kind === 'view' ? <Columns3 size={15} /> : <Table2 size={15} />}
                </span>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-zinc-100" title={table.name}>{table.name}</h3>
                  <p className="text-[11px] text-zinc-500">
                    {table.kind === 'view' ? 'View' : 'Table'} · {table.columns.length} columns
                  </p>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => onFocusTable(table.name)} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                  <Focus size={13} /> Focus
                </button>
                <button type="button" onClick={() => onZoomToTable(table.name)} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                  <Maximize2 size={13} /> Zoom
                </button>
                <button type="button" onClick={() => onFitNeighborhood(table.name)} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                  <Network size={13} /> Relations
                </button>
                <button type="button" onClick={() => onAddRelated(table.name)} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-300 hover:bg-emerald-500/20">
                  <Plus size={13} /> Related
                </button>
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <span className="mr-1 text-[10px] uppercase tracking-wider text-zinc-600">Color</span>
                {TABLE_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => onTableColor(table.name, color)}
                    className={`h-4 w-4 rounded-full border transition-transform hover:scale-110 ${
                      settings.color === color ? 'border-zinc-100 ring-1 ring-zinc-500' : 'border-zinc-800'
                    }`}
                    style={{ background: {
                      zinc: '#3f3f46',
                      emerald: '#10b981',
                      blue: '#3b82f6',
                      amber: '#f59e0b',
                      violet: '#8b5cf6',
                      rose: '#f43f5e',
                    }[color] }}
                    title={color}
                    aria-label={`Set ${color} table color`}
                  />
                ))}
                <button type="button" onClick={() => onToggleCollapsed(table.name)} className="ml-auto rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" title={settings.collapsed ? 'Expand table' : 'Collapse table'}>
                  <Columns3 size={13} />
                </button>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">Columns</span>
                <span className="text-[10px] text-zinc-600">Click the eye to hide a column</span>
              </div>
              <TableColumnList
                table={table}
                hiddenColumns={settings.hiddenColumns}
                onToggleColumn={onToggleColumn}
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">Outgoing relationships</span>
                <span className="font-mono text-[10px] text-zinc-600">{outgoing.length}</span>
              </div>
              {outgoing.length === 0 ? (
                <p className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2 text-xs text-zinc-600">
                  No foreign keys declared on this table.
                </p>
              ) : (
                <div className="space-y-1">
                  {outgoing.map((entry) => {
                    const parentIncluded = included.has(entry.parentTable);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => {
                          if (!parentIncluded) {
                            onAddRelated(table.name);
                            return;
                          }
                          onSelectRelationship(entry.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2 text-left transition-colors hover:border-zinc-700 hover:bg-zinc-900"
                      >
                        <Link2 size={12} className="shrink-0 text-blue-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs text-zinc-300">
                            {entry.childColumns.join(', ')} <ChevronRight size={10} className="inline text-zinc-600" /> {entry.parentTable}.{entry.parentColumns.join(', ')}
                          </span>
                          <span className="mt-0.5 block text-[10px] text-zinc-600">
                            {entry.unresolved ? 'Unresolved relationship' : `ON DELETE ${entry.onDelete}`}
                            {!parentIncluded && ' · not in diagram'}
                          </span>
                        </span>
                        {!parentIncluded && <Plus size={12} className="shrink-0 text-emerald-400" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">Incoming relationships</span>
                <span className="font-mono text-[10px] text-zinc-600">{incoming.length}</span>
              </div>
              {incoming.length === 0 ? (
                <p className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2 text-xs text-zinc-600">
                  No tables reference this table with a declared FK.
                </p>
              ) : (
                <div className="space-y-1">
                  {incoming.map((entry) => {
                    const childIncluded = included.has(entry.childTable);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => {
                          if (!childIncluded) {
                            onAddRelated(table.name);
                            return;
                          }
                          onSelectRelationship(entry.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2 text-left transition-colors hover:border-zinc-700 hover:bg-zinc-900"
                      >
                        <ArrowLeftRight size={12} className="shrink-0 text-violet-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs text-zinc-300">
                            {entry.childTable}.{entry.childColumns.join(', ')} <ChevronRight size={10} className="inline text-zinc-600" /> {entry.parentColumns.join(', ')}
                          </span>
                          <span className="mt-0.5 block text-[10px] text-zinc-600">
                            {entry.unresolved ? 'Unresolved relationship' : `ON DELETE ${entry.onDelete}`}
                            {!childIncluded && ' · not in diagram'}
                          </span>
                        </span>
                        {!childIncluded && <Plus size={12} className="shrink-0 text-emerald-400" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2 text-[11px] leading-5 text-zinc-600">
              SQLite does not expose FK constraint names or unique indexes here. Relationships are inferred
              from declared foreign keys and primary keys.
            </div>

            <div className="flex flex-wrap gap-2">
              <Link href={`/databases/${databaseId}/studio`} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                <ExternalLink size={12} /> Open in Studio
              </Link>
              <button type="button" onClick={() => onRemoveTable(table.name)} className="inline-flex items-center gap-1.5 rounded-md border border-red-500/20 bg-red-500/10 px-2.5 py-2 text-xs text-red-300 hover:bg-red-500/20">
                <Trash2 size={12} /> Remove from diagram
              </button>
            </div>
          </div>
        ) : relationship ? (
          <div className="space-y-5">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-[#0f0f0f] text-blue-400">
                  <Link2 size={15} />
                </span>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-zinc-100">Foreign key</h3>
                  <p className="truncate font-mono text-[10px] text-zinc-500" title={relationship.name}>{relationship.name}</p>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-zinc-800 bg-[#0b0b0d] p-3">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-600">Child</div>
                    <button type="button" onClick={() => onSelectTable(relationship.childTable)} className="mt-1 block truncate text-xs font-medium text-zinc-200 hover:text-emerald-300">
                      {relationship.childTable}
                    </button>
                    <div className="mt-1 break-words font-mono text-[10px] text-blue-300">{relationship.childColumns.join(', ')}</div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-600">Parent</div>
                    <button type="button" onClick={() => onSelectTable(relationship.parentTable)} className="mt-1 block truncate text-xs font-medium text-zinc-200 hover:text-emerald-300">
                      {relationship.parentTable}
                    </button>
                    <div className="mt-1 break-words font-mono text-[10px] text-amber-300">{relationship.parentColumns.join(', ')}</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">Cardinality</div>
                <div className="mt-1 text-zinc-300">{relationship.oneToOne ? 'One to one' : 'Many to one'}</div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">Optional</div>
                <div className="mt-1 text-zinc-300">{relationship.optional ? 'Yes' : 'No'}</div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">On update</div>
                <div className="mt-1 font-mono text-[10px] text-zinc-300">{relationship.onUpdate}</div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">On delete</div>
                <div className="mt-1 font-mono text-[10px] text-zinc-300">{relationship.onDelete}</div>
              </div>
            </div>

            {relationship.unresolved && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                This FK has an unresolved target. It is shown in the inspector but not drawn on the canvas.
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => onSelectTable(relationship.childTable)} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                <Focus size={12} /> Focus child
              </button>
              <button type="button" onClick={() => onSelectTable(relationship.parentTable)} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0f0f0f] px-2.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800">
                <Focus size={12} /> Focus parent
              </button>
              <button type="button" onClick={() => onAddRelated(relationship.childTable)} className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-300 hover:bg-emerald-500/20">
                <Plus size={12} /> Add related
              </button>
            </div>

            <button type="button" onClick={onClose} className="text-xs text-zinc-500 hover:text-zinc-300">
              Back to diagram overview
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-[#0f0f0f] text-emerald-400">
                  <Network size={15} />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Diagram overview</h3>
                  <p className="text-[11px] text-zinc-500">{layout.includedTables.length} tables · {schema.relationships.length} FK relationships</p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">Tables</div>
                <div className="mt-1 text-lg font-semibold text-zinc-100">{schema.tables.filter((entry) => entry.kind === 'table').length}</div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-[#0b0b0d] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-600">Views</div>
                <div className="mt-1 text-lg font-semibold text-zinc-100">{schema.tables.filter((entry) => entry.kind === 'view').length}</div>
              </div>
            </div>

            <div>
              <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">Legend</span>
              <div className="mt-2 space-y-1.5 text-xs text-zinc-400">
                <div className="flex items-center gap-2"><KeyRound size={12} className="text-amber-400" /><span>Primary key</span></div>
                <div className="flex items-center gap-2"><Link2 size={12} className="text-blue-400" /><span>Foreign key</span></div>
                <div className="flex items-center gap-2"><span className="font-mono text-[10px] text-zinc-300">1 ─── &lt;</span><span>Many-to-one relationship</span></div>
                <div className="flex items-center gap-2"><span className="font-mono text-[10px] text-zinc-300">○</span><span>Optional relationship</span></div>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-[#0b0b0d] px-4 py-3 text-xs leading-5 text-zinc-500">
              <p className="font-medium text-zinc-400">Read-only visualization</p>
              <p className="mt-1">
                This diagram reads schema metadata through the same endpoint as Studio. It never writes to
                the database. Drag tables, arrange them, and hide columns to focus on what matters.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-[#0b0b0d] px-4 py-3 text-xs leading-5 text-zinc-500">
              <p className="font-medium text-zinc-400">Saved locally</p>
              <p className="mt-1">
                Layouts are stored in this browser for this account and database. Use Manage → Export JSON
                to back them up or move them to another device.
              </p>
            </div>

            <div className="text-[11px] leading-5 text-zinc-600">
              Tip: scroll to zoom, drag to pan, and double-click a table to zoom to it. Use the chevron in
              a table header to collapse it. Select a relationship to inspect its cardinality.
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
