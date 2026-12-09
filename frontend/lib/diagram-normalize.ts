import type {
  DiagramColumn,
  DiagramRelationship,
  DiagramSchema,
  DiagramTable,
} from './diagram-types';

type RecordLike = Record<string, unknown>;

type RawTableEntry = {
  table?: unknown;
  name?: unknown;
  kind?: unknown;
  columns?: unknown;
  foreignKeys?: unknown;
};

type RawColumn = {
  cid?: unknown;
  name?: unknown;
  type?: unknown;
  notnull?: unknown;
  dflt_value?: unknown;
  pk?: unknown;
  hidden?: unknown;
};

type RawForeignKey = {
  id?: unknown;
  seq?: unknown;
  table?: unknown;
  from?: unknown;
  to?: unknown;
  on_update?: unknown;
  on_delete?: unknown;
  match?: unknown;
};

type ForeignKeyGroup = {
  childTable: string;
  foreignKeyId: number;
  rows: Array<{
    seq: number;
    parentTable: string;
    childColumn: string;
    parentColumn: string | null;
    onUpdate: string;
    onDelete: string;
    match: string;
  }>;
};

function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function asNullableString(value: unknown) {
  return typeof value === 'string' ? value : null;
}

function parseColumn(raw: unknown, index: number): DiagramColumn | null {
  if (!isRecord(raw)) return null;
  const column = raw as RawColumn;
  const name = asString(column.name);
  if (!name.trim()) return null;

  const pkOrder = asNumber(column.pk, 0);
  return {
    name,
    type: asString(column.type).trim() || 'ANY',
    notNull: asNumber(column.notnull, 0) === 1,
    defaultValue: asNullableString(column.dflt_value),
    primaryKey: pkOrder > 0,
    primaryKeyOrder: pkOrder,
    generated: asNumber(column.hidden, 0) === 2 || asNumber(column.hidden, 0) === 3,
    hidden: asNumber(column.hidden, 0) === 1,
    foreignKey: false,
  };
}

function parseForeignKeys(raw: unknown): RawForeignKey[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord) as RawForeignKey[];
}

function findTableMapEntry(tableMap: Map<string, DiagramTable>, tableName: string) {
  return tableMap.get(tableName.toLowerCase());
}

function stableHash(value: string) {
  // FNV-1a is enough for local schema-change detection. It is not used for
  // security and avoids an async Web Crypto round trip on every render.
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function canonicalColumn(column: DiagramColumn) {
  return [
    column.name,
    column.type,
    column.notNull ? 1 : 0,
    column.primaryKeyOrder,
    column.hidden ? 1 : 0,
    column.generated ? 1 : 0,
  ];
}

function canonicalRelationship(relationship: DiagramRelationship) {
  return [
    relationship.childTable,
    relationship.childColumns.join('\u0000'),
    relationship.parentTable,
    relationship.parentColumns.join('\u0000'),
    relationship.onUpdate,
    relationship.onDelete,
    relationship.match,
    relationship.oneToOne ? 1 : 0,
    relationship.optional ? 1 : 0,
    relationship.unresolved ? 1 : 0,
  ];
}

export function normalizeSchema(payload: unknown): DiagramSchema {
  const root = isRecord(payload) ? payload : {};
  const rawTables = Array.isArray(root.tables) ? root.tables as RawTableEntry[] : [];
  const rawViews = Array.isArray(root.views) ? root.views as RawTableEntry[] : [];
  const tables: DiagramTable[] = [];
  const tableMap = new Map<string, DiagramTable>();

  const addTable = (entry: RawTableEntry, fallbackKind: 'table' | 'view') => {
    const name = asString(entry.table ?? entry.name);
    if (!name.trim()) return;

    const key = name.toLowerCase();
    if (tableMap.has(key)) return;

    const columns = (Array.isArray(entry.columns) ? entry.columns : [])
      .map((column, index) => parseColumn(column, index))
      .filter((column): column is DiagramColumn => Boolean(column))
      .sort((left, right) => {
        if (left.primaryKey !== right.primaryKey) return left.primaryKey ? -1 : 1;
        if (left.primaryKey && right.primaryKey) return left.primaryKeyOrder - right.primaryKeyOrder;
        return 0;
      });

    const kind = entry.kind === 'view' || fallbackKind === 'view' ? 'view' : 'table';
    const table: DiagramTable = { name, kind, columns };
    tables.push(table);
    tableMap.set(key, table);
  };

  for (const entry of rawTables) addTable(entry, 'table');
  for (const entry of rawViews) addTable(entry, 'view');

  tables.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'table' ? -1 : 1;
    return left.name.localeCompare(right.name);
  });

  const foreignKeyGroups = new Map<string, ForeignKeyGroup>();

  for (const entry of [...rawTables, ...rawViews]) {
    const childName = asString(entry.table ?? entry.name);
    if (!childName.trim()) continue;
    const childTable = findTableMapEntry(tableMap, childName);
    if (!childTable || childTable.kind === 'view') continue;

    const foreignKeys = parseForeignKeys(entry.foreignKeys);
    for (const [fallbackIndex, foreignKey] of foreignKeys.entries()) {
      const rawId = asNumber(foreignKey.id, fallbackIndex);
      const groupKey = `${childTable.name.toLowerCase()}:${rawId}`;
      const rawParentColumn = asString(foreignKey.to);
      const row = {
        seq: asNumber(foreignKey.seq, 0),
        parentTable: asString(foreignKey.table),
        childColumn: asString(foreignKey.from),
        parentColumn: rawParentColumn.trim() ? rawParentColumn : null,
        onUpdate: asString(foreignKey.on_update, 'NO ACTION').toUpperCase(),
        onDelete: asString(foreignKey.on_delete, 'NO ACTION').toUpperCase(),
        match: asString(foreignKey.match, 'NONE').toUpperCase(),
      };

      if (!row.childColumn.trim() || !row.parentTable.trim()) continue;

      const existing = foreignKeyGroups.get(groupKey);
      if (existing) {
        existing.rows.push(row);
      } else {
        foreignKeyGroups.set(groupKey, {
          childTable: childTable.name,
          foreignKeyId: rawId,
          rows: [row],
        });
      }
    }
  }

  const relationships: DiagramRelationship[] = [];

  for (const group of foreignKeyGroups.values()) {
    const rows = [...group.rows].sort((left, right) => left.seq - right.seq);
    const childTable = findTableMapEntry(tableMap, group.childTable);
    const parentTable = findTableMapEntry(tableMap, rows[0]?.parentTable ?? '');

    let childColumns = rows.map((row) => row.childColumn);
    let parentColumns = rows.map((row) => row.parentColumn ?? '');
    let unresolved = false;

    if (!childTable) {
      unresolved = true;
    } else {
      for (const columnName of childColumns) {
        if (!childTable.columns.some((column) => column.name.toLowerCase() === columnName.toLowerCase())) {
          unresolved = true;
          break;
        }
      }
    }

    if (!parentTable) {
      unresolved = true;
    } else {
      const missingExplicitColumns = parentColumns.some((columnName) => !columnName.trim());
      if (missingExplicitColumns) {
        const parentPk = parentTable.columns
          .filter((column) => column.primaryKey)
          .sort((left, right) => left.primaryKeyOrder - right.primaryKeyOrder);

        if (parentPk.length !== rows.length) {
          unresolved = true;
        } else {
          parentColumns = parentPk.map((column) => column.name);
        }
      } else {
        for (const columnName of parentColumns) {
          if (!parentTable.columns.some((column) => column.name.toLowerCase() === columnName.toLowerCase())) {
            unresolved = true;
            break;
          }
        }
      }
    }

    // SQLite identifiers are case-insensitive, but the names in
    // foreign_key_list can differ in case from table_info. Normalize to the
    // canonical column names so React Flow handle IDs always match the rows.
    if (childTable) {
      childColumns = childColumns.map((columnName) => (
        childTable.columns.find((column) => column.name.toLowerCase() === columnName.toLowerCase())?.name ?? columnName
      ));
    }
    if (parentTable) {
      parentColumns = parentColumns.map((columnName) => (
        parentTable.columns.find((column) => column.name.toLowerCase() === columnName.toLowerCase())?.name ?? columnName
      ));
    }

    const childColumnObjects = childTable
      ? childColumns
        .map((columnName) => childTable.columns.find((column) => column.name.toLowerCase() === columnName.toLowerCase()))
        .filter((column): column is DiagramColumn => Boolean(column))
      : [];

    const childPrimaryKey = childTable?.columns.filter((column) => column.primaryKey) ?? [];
    const childPrimaryKeySet = new Set(childPrimaryKey.map((column) => column.name.toLowerCase()));
    const childForeignKeySet = new Set(childColumns.map((columnName) => columnName.toLowerCase()));
    const oneToOne = childPrimaryKeySet.size > 0
      && childPrimaryKeySet.size === childForeignKeySet.size
      && [...childPrimaryKeySet].every((columnName) => childForeignKeySet.has(columnName));

    const optional = childColumnObjects.length > 0
      && childColumnObjects.some((column) => !column.notNull && !column.primaryKey);
    const parentName = parentTable?.name ?? rows[0]?.parentTable ?? 'unknown';

    relationships.push({
      id: `fk:${encodeURIComponent(group.childTable)}:${group.foreignKeyId}`,
      name: `fk_${group.childTable}_${parentName}_${group.foreignKeyId}`.replace(/\s+/g, '_'),
      childTable: childTable?.name ?? group.childTable,
      childColumns,
      parentTable: parentName,
      parentColumns,
      onUpdate: rows[0]?.onUpdate ?? 'NO ACTION',
      onDelete: rows[0]?.onDelete ?? 'NO ACTION',
      match: rows[0]?.match ?? 'NONE',
      oneToOne,
      optional,
      unresolved,
    });
  }

  relationships.sort((left, right) => {
    const tableOrder = left.childTable.localeCompare(right.childTable);
    if (tableOrder !== 0) return tableOrder;
    return left.id.localeCompare(right.id);
  });

  for (const relationship of relationships) {
    const childTable = findTableMapEntry(tableMap, relationship.childTable);
    if (!childTable) continue;
    for (const columnName of relationship.childColumns) {
      const column = childTable.columns.find((entry) => entry.name.toLowerCase() === columnName.toLowerCase());
      if (column) column.foreignKey = true;
    }
  }

  const canonical = JSON.stringify({
    tables: [...tables]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((table) => ({
        name: table.name,
        kind: table.kind,
        columns: table.columns.map(canonicalColumn),
      })),
    relationships: [...relationships]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(canonicalRelationship),
  });

  return {
    tables,
    relationships,
    fingerprint: stableHash(canonical),
    loadedAt: Date.now(),
  };
}

export function findDiagramTable(schema: DiagramSchema, tableName: string) {
  const target = tableName.toLowerCase();
  return schema.tables.find((table) => table.name.toLowerCase() === target);
}

export function relationshipsForTable(schema: DiagramSchema, tableName: string) {
  const target = tableName.toLowerCase();
  return schema.relationships.filter((relationship) => (
    relationship.childTable.toLowerCase() === target
    || relationship.parentTable.toLowerCase() === target
  ));
}

export function relatedTableNames(schema: DiagramSchema, tableName: string) {
  const target = tableName.toLowerCase();
  const names = new Set<string>();

  for (const relationship of schema.relationships) {
    if (relationship.unresolved) continue;
    if (relationship.childTable.toLowerCase() === target) {
      names.add(relationship.parentTable);
    }
    if (relationship.parentTable.toLowerCase() === target) {
      names.add(relationship.childTable);
    }
  }

  return [...names];
}
