import type { Edge, Node } from '@xyflow/react';

export const TABLE_COLORS = ['zinc', 'emerald', 'blue', 'amber', 'violet', 'rose'] as const;

export type TableColor = (typeof TABLE_COLORS)[number];
export type DiagramNotation = 'crowfoot' | 'ssms';
export type DiagramDetailLevel = 'standard' | 'keys' | 'names' | 'header';
export type DiagramLayoutDirection = 'LR' | 'TB';

export type DiagramOptions = {
  notation: DiagramNotation;
  detailLevel: DiagramDetailLevel;
  layoutDirection: DiagramLayoutDirection;
  showGrid: boolean;
  snapToGrid: boolean;
};

export const DEFAULT_DIAGRAM_OPTIONS: DiagramOptions = {
  notation: 'crowfoot',
  detailLevel: 'standard',
  layoutDirection: 'LR',
  showGrid: true,
  snapToGrid: true,
};

export type DiagramViewport = {
  x: number;
  y: number;
  zoom: number;
};

export type TableLayoutSettings = {
  color: TableColor;
  collapsed: boolean;
  hiddenColumns: string[];
};

export type DiagramLayout = {
  version: 1;
  includedTables: string[];
  positions: Record<string, { x: number; y: number }>;
  viewport?: DiagramViewport;
  options: DiagramOptions;
  tableSettings: Record<string, TableLayoutSettings>;
};

export type LocalDiagram = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  schemaFingerprint?: string;
  layout: DiagramLayout;
};

export type DiagramStore = {
  version: 1;
  diagrams: LocalDiagram[];
  activeDiagramId?: string;
};

export type DiagramExportPayload = {
  format: 'libsqlite-diagrams';
  version: 1;
  exportedAt: string;
  diagrams: LocalDiagram[];
};

export type DiagramColumn = {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  primaryKeyOrder: number;
  generated: boolean;
  hidden: boolean;
  foreignKey: boolean;
};

export type DiagramTable = {
  name: string;
  kind: 'table' | 'view';
  columns: DiagramColumn[];
};

export type DiagramRelationship = {
  id: string;
  name: string;
  childTable: string;
  childColumns: string[];
  parentTable: string;
  parentColumns: string[];
  onUpdate: string;
  onDelete: string;
  match: string;
  oneToOne: boolean;
  optional: boolean;
  unresolved: boolean;
};

export type DiagramSchema = {
  tables: DiagramTable[];
  relationships: DiagramRelationship[];
  fingerprint: string;
  loadedAt: number;
};

export type TableNodeData = {
  table: DiagramTable;
  settings: TableLayoutSettings;
  detailLevel: DiagramDetailLevel;
  notation: DiagramNotation;
  isDimmed: boolean;
  isFocused: boolean;
  sourceColumns: string[];
  targetColumns: string[];
  externalReferences: number;
  onToggleCollapsed?: (tableName: string) => void;
};

export type TableFlowNode = Node<TableNodeData, 'table'>;

export type RelationshipEdgeData = {
  relationship: DiagramRelationship;
  notation: DiagramNotation;
  highlighted: boolean;
  dimmed: boolean;
  selected: boolean;
};

export type RelationshipFlowEdge = Edge<RelationshipEdgeData, 'relationship'>;

export type HandleSide = 'left' | 'right' | 'top' | 'bottom';

export function tableNodeId(tableName: string) {
  return `table:${encodeURIComponent(tableName)}`;
}

export function columnHandleId(kind: 'source' | 'target', columnName: string, side: Extract<HandleSide, 'left' | 'right'>) {
  return `${kind}:${side}:${encodeURIComponent(columnName)}`;
}

export function fallbackHandleId(kind: 'source' | 'target', side: HandleSide) {
  return `${kind}:any:${side}`;
}
