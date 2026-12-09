import dagre from '@dagrejs/dagre';
import {
  DEFAULT_DIAGRAM_OPTIONS,
  TABLE_COLORS,
  tableNodeId,
  type DiagramDetailLevel,
  type DiagramLayout,
  type DiagramLayoutDirection,
  type DiagramSchema,
  type DiagramTable,
  type DiagramViewport,
  type TableColor,
  type TableLayoutSettings,
} from './diagram-types';

export const DIAGRAM_STORAGE_VERSION = 1;
export const MAX_DIAGRAMS_PER_DATABASE = 30;
export const MAX_TABLES_PER_DIAGRAM = 500;
export const MAX_LAYOUT_BYTES = 512 * 1024;

const MAX_POSITION = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeRecordKey(key: string) {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function finiteNumber(value: unknown, fallback: number) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clampPosition(value: unknown) {
  return Math.max(-MAX_POSITION, Math.min(MAX_POSITION, finiteNumber(value, 0)));
}

function uniqueStrings(value: unknown, limit = MAX_TABLES_PER_DIAGRAM) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    // SQLite identifiers can legally start or end with spaces, so preserve
    // the exact name while ignoring whitespace-only entries.
    if (!entry.trim() || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
    if (result.length >= limit) break;
  }

  return result;
}

function normalizeColor(value: unknown): TableColor {
  return TABLE_COLORS.includes(value as TableColor) ? value as TableColor : 'zinc';
}

function normalizeViewport(value: unknown): DiagramViewport | undefined {
  if (!isRecord(value)) return undefined;
  const zoom = finiteNumber(value.zoom, 1);
  if (zoom < 0.05 || zoom > 3) return undefined;

  return {
    x: clampPosition(value.x),
    y: clampPosition(value.y),
    zoom,
  };
}

export function defaultTableSettings(): TableLayoutSettings {
  return {
    color: 'zinc',
    collapsed: false,
    hiddenColumns: [],
  };
}

export function getTableSettings(layout: DiagramLayout, tableName: string): TableLayoutSettings {
  const existing = layout.tableSettings[tableName];
  if (!existing) return defaultTableSettings();

  return {
    color: normalizeColor(existing.color),
    collapsed: Boolean(existing.collapsed),
    hiddenColumns: uniqueStrings(existing.hiddenColumns, 200),
  };
}

export function createEmptyLayout(includedTables: string[] = []): DiagramLayout {
  return {
    version: DIAGRAM_STORAGE_VERSION,
    includedTables: uniqueStrings(includedTables),
    positions: {},
    options: { ...DEFAULT_DIAGRAM_OPTIONS },
    tableSettings: {},
  };
}

export function normalizeDiagramLayout(value: unknown): DiagramLayout {
  const raw = isRecord(value) ? value : {};
  const rawOptions = isRecord(raw.options) ? raw.options : {};
  const rawPositions = isRecord(raw.positions) ? raw.positions : {};
  const rawSettings = isRecord(raw.tableSettings) ? raw.tableSettings : {};

  const positions: DiagramLayout['positions'] = {};
  for (const [tableName, position] of Object.entries(rawPositions)) {
    if (!tableName.trim() || !isSafeRecordKey(tableName) || !isRecord(position)) continue;
    positions[tableName] = {
      x: clampPosition(position.x),
      y: clampPosition(position.y),
    };
    if (Object.keys(positions).length >= MAX_TABLES_PER_DIAGRAM) break;
  }

  const tableSettings: DiagramLayout['tableSettings'] = {};
  for (const [tableName, settings] of Object.entries(rawSettings)) {
    if (!tableName.trim() || !isSafeRecordKey(tableName) || !isRecord(settings)) continue;
    tableSettings[tableName] = {
      color: normalizeColor(settings.color),
      collapsed: Boolean(settings.collapsed),
      hiddenColumns: uniqueStrings(settings.hiddenColumns, 200),
    };
    if (Object.keys(tableSettings).length >= MAX_TABLES_PER_DIAGRAM) break;
  }

  const detailLevel: DiagramDetailLevel = ['standard', 'keys', 'names', 'header'].includes(String(rawOptions.detailLevel))
    ? rawOptions.detailLevel as DiagramDetailLevel
    : DEFAULT_DIAGRAM_OPTIONS.detailLevel;

  const layoutDirection: DiagramLayoutDirection = ['LR', 'TB'].includes(String(rawOptions.layoutDirection))
    ? rawOptions.layoutDirection as DiagramLayoutDirection
    : DEFAULT_DIAGRAM_OPTIONS.layoutDirection;

  return {
    version: DIAGRAM_STORAGE_VERSION,
    includedTables: uniqueStrings(raw.includedTables),
    positions,
    viewport: normalizeViewport(raw.viewport),
    options: {
      notation: rawOptions.notation === 'ssms' ? 'ssms' : 'crowfoot',
      detailLevel,
      layoutDirection,
      showGrid: rawOptions.showGrid !== false,
      snapToGrid: rawOptions.snapToGrid !== false,
    },
    tableSettings,
  };
}

/**
 * The columns that are actually rendered inside a table card. This function is
 * shared by the layout estimator, the node renderer, and edge handle selection
 * so those three never disagree about where a relationship should attach.
 */
export function visibleColumns(
  table: DiagramTable,
  detailLevel: DiagramDetailLevel,
  settings: TableLayoutSettings,
) {
  if (detailLevel === 'header') return [];

  const hidden = new Set(settings.hiddenColumns);
  const columns = table.columns.filter((column) => !column.hidden && !hidden.has(column.name));

  if (detailLevel === 'keys') {
    return columns.filter((column) => column.primaryKey || column.foreignKey);
  }

  return columns;
}

export function estimateTableNodeSize(
  table: DiagramTable,
  detailLevel: DiagramDetailLevel,
  settings: TableLayoutSettings,
) {
  if (detailLevel === 'header' || settings.collapsed) {
    return { width: 244, height: 46 };
  }

  const columnCount = visibleColumns(table, detailLevel, settings).length;
  const width = detailLevel === 'keys' ? 262 : 292;
  const height = 46 + columnCount * 27 + 10;
  return { width, height };
}

function findTable(schema: DiagramSchema, tableName: string) {
  const target = tableName.toLowerCase();
  return schema.tables.find((table) => table.name.toLowerCase() === target);
}

export function autoArrangeLayout(
  schema: DiagramSchema,
  layout: DiagramLayout,
  direction: DiagramLayoutDirection = layout.options.layoutDirection,
): DiagramLayout {
  const included = new Set(layout.includedTables);
  const tables = layout.includedTables
    .map((tableName) => findTable(schema, tableName))
    .filter((table): table is DiagramTable => Boolean(table));

  if (tables.length === 0) {
    return { ...layout, positions: {} };
  }

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: direction,
    nodesep: direction === 'LR' ? 58 : 46,
    ranksep: direction === 'LR' ? 110 : 82,
    marginx: 48,
    marginy: 48,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const table of tables) {
    const settings = getTableSettings(layout, table.name);
    const size = estimateTableNodeSize(table, layout.options.detailLevel, settings);
    graph.setNode(tableNodeId(table.name), size);
  }

  for (const relationship of schema.relationships) {
    if (relationship.unresolved) continue;
    if (!included.has(relationship.childTable) || !included.has(relationship.parentTable)) continue;

    // Ranking parent -> child puts referenced tables on the left/top, which is
    // the conventional reading order for an ER diagram. The rendered edge
    // still points from the FK child to the referenced parent.
    graph.setEdge(
      tableNodeId(relationship.parentTable),
      tableNodeId(relationship.childTable),
    );
  }

  dagre.layout(graph);

  const positions: DiagramLayout['positions'] = { ...layout.positions };
  for (const table of tables) {
    const node = graph.node(tableNodeId(table.name));
    if (!node || !isSafeRecordKey(table.name)) continue;
    positions[table.name] = {
      x: Math.round(node.x - node.width / 2),
      y: Math.round(node.y - node.height / 2),
    };
  }

  return {
    ...layout,
    positions,
    options: {
      ...layout.options,
      layoutDirection: direction,
    },
  };
}

export function placeAddedTables(
  schema: DiagramSchema,
  layout: DiagramLayout,
  addedTableNames: string[],
): DiagramLayout {
  const included = new Set(layout.includedTables);
  const positions = { ...layout.positions };
  const existing = Object.values(positions);

  let cursorX = existing.length > 0
    ? Math.max(...existing.map((position) => position.x)) + 360
    : 72;
  let cursorY = existing.length > 0
    ? Math.min(...existing.map((position) => position.y))
    : 72;
  let columnHeight = 0;

  for (const tableName of addedTableNames) {
    if (!isSafeRecordKey(tableName) || !included.has(tableName) || positions[tableName]) continue;
    const table = findTable(schema, tableName);
    if (!table) continue;

    const settings = getTableSettings(layout, table.name);
    const size = estimateTableNodeSize(table, layout.options.detailLevel, settings);

    if (columnHeight > 0 && columnHeight + size.height > 1000) {
      cursorX += 360;
      cursorY = existing.length > 0 ? Math.min(...existing.map((position) => position.y)) : 72;
      columnHeight = 0;
    }

    positions[table.name] = { x: cursorX, y: cursorY };
    cursorY += size.height + 42;
    columnHeight += size.height + 42;
  }

  return {
    ...layout,
    positions,
  };
}

export function layoutWithTables(includedTables: string[], layout: DiagramLayout): DiagramLayout {
  return {
    ...layout,
    includedTables: uniqueStrings(includedTables),
  };
}

export function layoutByteSize(layout: DiagramLayout) {
  return JSON.stringify(layout).length;
}

export function isLayoutWithinSizeLimit(layout: DiagramLayout) {
  return layoutByteSize(layout) <= MAX_LAYOUT_BYTES;
}
