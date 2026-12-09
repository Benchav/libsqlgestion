import {
  columnHandleId,
  fallbackHandleId,
  tableNodeId,
  type DiagramLayout,
  type DiagramRelationship,
  type DiagramSchema,
  type DiagramTable,
  type RelationshipEdgeData,
  type RelationshipFlowEdge,
  type TableFlowNode,
  type TableNodeData,
} from './diagram-types';
import {
  getTableSettings,
  visibleColumns,
} from './diagram-layout';
import { findDiagramTable } from './diagram-normalize';

export type BuildFlowGraphInput = {
  schema: DiagramSchema;
  layout: DiagramLayout;
  selectedTable: string | null;
  selectedRelationshipId: string | null;
  focusTable: string | null;
  search: string;
  onToggleCollapsed?: (tableName: string) => void;
};

export type BuiltFlowGraph = {
  nodes: TableFlowNode[];
  edges: RelationshipFlowEdge[];
};

function firstVisibleColumn(
  table: DiagramTable | undefined,
  columnName: string,
  layout: DiagramLayout,
) {
  if (!table) return false;
  const settings = getTableSettings(layout, table.name);
  return visibleColumns(table, layout.options.detailLevel, settings)
    .some((column) => column.name.toLowerCase() === columnName.toLowerCase());
}

function relationshipTouches(relationship: DiagramRelationship, tableName: string) {
  const target = tableName.toLowerCase();
  return relationship.childTable.toLowerCase() === target
    || relationship.parentTable.toLowerCase() === target;
}

export function buildFlowGraph(input: BuildFlowGraphInput): BuiltFlowGraph {
  const { schema, layout, selectedTable, selectedRelationshipId, focusTable, search } = input;
  const included = new Set(layout.includedTables);
  const includedRelationships = schema.relationships.filter((relationship) => (
    !relationship.unresolved
    && included.has(relationship.childTable)
    && included.has(relationship.parentTable)
  ));

  const searchTerm = search.trim().toLowerCase();
  const focusRelationships = focusTable
    ? schema.relationships.filter((relationship) => relationshipTouches(relationship, focusTable))
    : [];
  const focusSet = focusTable
    ? new Set<string>([
      focusTable,
      ...focusRelationships.map((relationship) => relationship.childTable),
      ...focusRelationships.map((relationship) => relationship.parentTable),
    ])
    : null;

  const sourceColumnsByTable = new Map<string, Set<string>>();
  const targetColumnsByTable = new Map<string, Set<string>>();

  const addColumn = (map: Map<string, Set<string>>, tableName: string, columnName: string) => {
    const key = tableName.toLowerCase();
    const set = map.get(key) ?? new Set<string>();
    set.add(columnName.toLowerCase());
    map.set(key, set);
  };

  for (const relationship of includedRelationships) {
    if (relationship.childColumns[0]) addColumn(sourceColumnsByTable, relationship.childTable, relationship.childColumns[0]);
    if (relationship.parentColumns[0]) addColumn(targetColumnsByTable, relationship.parentTable, relationship.parentColumns[0]);
  }

  const nodes: TableFlowNode[] = [];

  for (const [index, table] of schema.tables.entries()) {
    if (!included.has(table.name)) continue;

    const matchesSearch = !searchTerm
      || table.name.toLowerCase().includes(searchTerm)
      || table.columns.some((column) => column.name.toLowerCase().includes(searchTerm));
    const connectedToFocus = focusSet ? focusSet.has(table.name) : true;
    const isDimmed = (!matchesSearch || !connectedToFocus);
    const settings = getTableSettings(layout, table.name);
    const position = layout.positions[table.name] ?? {
      x: 72 + (index % 4) * 340,
      y: 72 + Math.floor(index / 4) * 300,
    };
    const externalReferences = schema.relationships.filter((relationship) => (
      relationshipTouches(relationship, table.name)
      && (
        relationship.unresolved
        || !included.has(relationship.childTable)
        || !included.has(relationship.parentTable)
      )
    )).length;

    const data: TableNodeData = {
      table,
      settings,
      detailLevel: layout.options.detailLevel,
      notation: layout.options.notation,
      isDimmed,
      isFocused: focusTable === table.name,
      sourceColumns: [...(sourceColumnsByTable.get(table.name.toLowerCase()) ?? [])],
      targetColumns: [...(targetColumnsByTable.get(table.name.toLowerCase()) ?? [])],
      externalReferences,
      onToggleCollapsed: input.onToggleCollapsed,
    };

    nodes.push({
      id: tableNodeId(table.name),
      type: 'table',
      position,
      data,
      selected: selectedTable === table.name,
      draggable: true,
      selectable: true,
    });
  }

  const edges: RelationshipFlowEdge[] = [];

  for (const relationship of includedRelationships) {
    const childTable = findDiagramTable(schema, relationship.childTable);
    const parentTable = findDiagramTable(schema, relationship.parentTable);
    if (!childTable || !parentTable) continue;

    const firstChildColumn = relationship.childColumns[0];
    const firstParentColumn = relationship.parentColumns[0];
    if (!firstChildColumn || !firstParentColumn) continue;

    const sourceVisible = firstVisibleColumn(childTable, firstChildColumn, layout);
    const targetVisible = firstVisibleColumn(parentTable, firstParentColumn, layout);
    const verticalLayout = layout.options.layoutDirection === 'TB';
    const childPosition = layout.positions[childTable.name] ?? { x: 0, y: 0 };
    const parentPosition = layout.positions[parentTable.name] ?? { x: 0, y: 0 };

    let sourceHandle: string;
    let targetHandle: string;

    if (childTable.name === parentTable.name) {
      // Reflexive FK: both endpoints live on the same side of the table and the
      // edge is drawn as a compact loop beside the node.
      sourceHandle = sourceVisible
        ? columnHandleId('source', firstChildColumn, 'right')
        : fallbackHandleId('source', 'right');
      targetHandle = targetVisible
        ? columnHandleId('target', firstParentColumn, 'right')
        : fallbackHandleId('target', 'right');
    } else if (verticalLayout) {
      const childBelowParent = childPosition.y >= parentPosition.y;
      sourceHandle = fallbackHandleId('source', childBelowParent ? 'top' : 'bottom');
      targetHandle = fallbackHandleId('target', childBelowParent ? 'bottom' : 'top');
    } else {
      const childIsRightOfParent = childPosition.x > parentPosition.x;
      const sourceSide = childIsRightOfParent ? 'left' : 'right';
      const targetSide = childIsRightOfParent ? 'right' : 'left';
      sourceHandle = sourceVisible
        ? columnHandleId('source', firstChildColumn, sourceSide)
        : fallbackHandleId('source', sourceSide);
      targetHandle = targetVisible
        ? columnHandleId('target', firstParentColumn, targetSide)
        : fallbackHandleId('target', targetSide);
    }

    const highlighted = Boolean(
      (focusTable && relationshipTouches(relationship, focusTable))
      || selectedRelationshipId === relationship.id,
    );
    const dimmedBySearch = Boolean(searchTerm) && !(
      childTable.name.toLowerCase().includes(searchTerm)
      || parentTable.name.toLowerCase().includes(searchTerm)
      || relationship.childColumns.some((column) => column.toLowerCase().includes(searchTerm))
      || relationship.parentColumns.some((column) => column.toLowerCase().includes(searchTerm))
    );
    const dimmedByFocus = Boolean(focusTable) && !relationshipTouches(relationship, focusTable ?? '');
    const dimmed = dimmedBySearch || dimmedByFocus;

    const data: RelationshipEdgeData = {
      relationship,
      notation: layout.options.notation,
      highlighted,
      dimmed,
      selected: selectedRelationshipId === relationship.id,
    };

    edges.push({
      id: relationship.id,
      type: 'relationship',
      source: tableNodeId(relationship.childTable),
      target: tableNodeId(relationship.parentTable),
      sourceHandle,
      targetHandle,
      data,
      selected: selectedRelationshipId === relationship.id,
      selectable: true,
      focusable: true,
    });
  }

  return { nodes, edges };
}
