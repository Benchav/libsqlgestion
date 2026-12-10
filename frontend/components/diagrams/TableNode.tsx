"use client";

import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle, ChevronDown, ChevronRight, KeyRound, Link2, Rows3 } from 'lucide-react';
import {
  columnHandleId,
  fallbackHandleId,
  type TableFlowNode,
} from '../../lib/diagram-types';
import { visibleColumns } from '../../lib/diagram-layout';

function TableNodeComponent({ data, selected }: NodeProps<TableFlowNode>) {
  const { table, settings, detailLevel } = data;
  const columns = visibleColumns(table, detailLevel, settings);
  const collapsed = settings.collapsed || detailLevel === 'header';
  const nodeClass = [
    'diagram-table-node',
    detailLevel === 'keys' ? 'diagram-table-node--keys' : '',
    detailLevel === 'header' ? 'diagram-table-node--header' : '',
    collapsed ? 'is-collapsed' : '',
    data.isDimmed ? 'is-dimmed' : '',
    data.isFocused ? 'is-focused' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={nodeClass} data-color={settings.color} data-selected={selected || undefined}>
      <div className="diagram-table-header">
        <Handle
          type="target"
          position={Position.Left}
          id={fallbackHandleId('target', 'left')}
          className="diagram-table-handle diagram-table-fallback-handle"
          isConnectable={false}
        />
        <Handle
          type="source"
          position={Position.Right}
          id={fallbackHandleId('source', 'right')}
          className="diagram-table-handle diagram-table-fallback-handle"
          isConnectable={false}
        />
        <Handle
          type="source"
          position={Position.Left}
          id={fallbackHandleId('source', 'left')}
          className="diagram-table-handle diagram-table-fallback-handle"
          isConnectable={false}
        />
        <Handle
          type="target"
          position={Position.Right}
          id={fallbackHandleId('target', 'right')}
          className="diagram-table-handle diagram-table-fallback-handle"
          isConnectable={false}
        />
        <div className="diagram-table-title-wrap">
          <div className="diagram-table-title" title={table.name}>{table.name}</div>
          <div className="diagram-table-subtitle">
            <span className="diagram-table-kind">{table.kind === 'view' ? 'view' : 'table'}</span>
            <span>·</span>
            <span>{table.columns.length} col{table.columns.length === 1 ? '' : 's'}</span>
            {data.externalReferences > 0 && (
              <span className="diagram-table-warning" title={`${data.externalReferences} relationship endpoint${data.externalReferences === 1 ? '' : 's'} outside this diagram`}>
                <AlertTriangle size={10} />
              </span>
            )}
          </div>
        </div>

        <div className="diagram-table-header-meta">
          <span className="diagram-table-column-count" title={`${table.columns.length} columns`}>
            <Rows3 size={11} />
          </span>
          <button
            type="button"
            className="diagram-table-collapse nodrag nopan"
            onClick={(event) => {
              event.stopPropagation();
              data.onToggleCollapsed?.(table.name);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            title={collapsed ? 'Expand table' : 'Collapse table'}
            aria-label={collapsed ? `Expand ${table.name}` : `Collapse ${table.name}`}
          >
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="diagram-table-body">
          {columns.length === 0 ? (
            <div className="diagram-table-more">No columns match this view.</div>
          ) : (
            columns.map((column) => {
              const source = data.sourceColumns.includes(column.name.toLowerCase());
              const target = data.targetColumns.includes(column.name.toLowerCase());
              return (
                <div className="diagram-table-row" key={column.name}>
                  {source && (
                    <Handle
                      type="source"
                      position={Position.Right}
                      id={columnHandleId('source', column.name, 'right')}
                      className="diagram-table-handle"
                      isConnectable={false}
                    />
                  )}
                  {source && (
                    <Handle
                      type="source"
                      position={Position.Left}
                      id={columnHandleId('source', column.name, 'left')}
                      className="diagram-table-handle"
                      isConnectable={false}
                    />
                  )}
                  {target && (
                    <Handle
                      type="target"
                      position={Position.Left}
                      id={columnHandleId('target', column.name, 'left')}
                      className="diagram-table-handle"
                      isConnectable={false}
                    />
                  )}
                  {target && (
                    <Handle
                      type="target"
                      position={Position.Right}
                      id={columnHandleId('target', column.name, 'right')}
                      className="diagram-table-handle"
                      isConnectable={false}
                    />
                  )}

                  <span
                    className={[
                      'diagram-table-column-icon',
                      column.primaryKey ? 'is-pk' : '',
                      column.foreignKey ? 'is-fk' : '',
                    ].filter(Boolean).join(' ')}
                    title={column.primaryKey ? 'Primary key' : column.foreignKey ? 'Foreign key' : undefined}
                  >
                    {column.primaryKey
                      ? <KeyRound size={11} />
                      : column.foreignKey
                        ? <Link2 size={11} />
                        : <span className="h-1 w-1 rounded-full bg-zinc-600" />}
                  </span>

                  <span
                    className={`diagram-table-column-name ${column.primaryKey ? 'is-primary' : ''}`}
                    title={`${column.name}${column.defaultValue ? ` · default ${column.defaultValue}` : ''}${column.generated ? ' · generated' : ''}`}
                  >
                    {column.name}
                  </span>

                  <span className="diagram-table-column-meta">
                    <span className="diagram-table-column-type" title={column.type}>{column.type || 'ANY'}</span>
                    {!column.notNull && !column.primaryKey && <span className="diagram-table-null-badge" title="Nullable">NULL</span>}
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}

      <Handle
        type="target"
        position={Position.Top}
        id={fallbackHandleId('target', 'top')}
        className="diagram-table-handle diagram-table-fallback-handle diagram-table-fallback-handle--vertical"
        style={{ left: '38%' }}
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Top}
        id={fallbackHandleId('source', 'top')}
        className="diagram-table-handle diagram-table-fallback-handle diagram-table-fallback-handle--vertical"
        style={{ left: '62%' }}
        isConnectable={false}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id={fallbackHandleId('target', 'bottom')}
        className="diagram-table-handle diagram-table-fallback-handle diagram-table-fallback-handle--vertical"
        style={{ left: '38%' }}
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id={fallbackHandleId('source', 'bottom')}
        className="diagram-table-handle diagram-table-fallback-handle diagram-table-fallback-handle--vertical"
        style={{ left: '62%' }}
        isConnectable={false}
      />
    </div>
  );
}

export const TableNode = memo(TableNodeComponent);
TableNode.displayName = 'TableNode';
