import {
  MAX_DIAGRAMS_PER_DATABASE,
  createEmptyLayout,
  isLayoutWithinSizeLimit,
  normalizeDiagramLayout,
} from './diagram-layout';
import type {
  DiagramExportPayload,
  DiagramStore,
  LocalDiagram,
} from './diagram-types';

const STORAGE_VERSION = 1;
const STORAGE_PREFIX = 'libsqlite.diagrams.v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeDate(value: unknown, fallback: string) {
  if (typeof value !== 'string') return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

export function newDiagramId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `diagram-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function diagramStorageKey(userId: string, databaseId: string) {
  return `${STORAGE_PREFIX}:${userId}:${databaseId}`;
}

function sanitizeDiagram(value: unknown): LocalDiagram | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, 80) : '';
  if (!id || !name) return null;

  const now = new Date().toISOString();
  const layout = normalizeDiagramLayout(value.layout);
  if (!isLayoutWithinSizeLimit(layout)) return null;

  return {
    id,
    name,
    createdAt: safeDate(value.createdAt, now),
    updatedAt: safeDate(value.updatedAt, now),
    schemaFingerprint: typeof value.schemaFingerprint === 'string' ? value.schemaFingerprint : undefined,
    layout,
  };
}

export function emptyDiagramStore(): DiagramStore {
  return { version: STORAGE_VERSION, diagrams: [] };
}

export function sanitizeDiagramStore(value: unknown): DiagramStore {
  if (!isRecord(value)) return emptyDiagramStore();

  const rawDiagrams = Array.isArray(value.diagrams) ? value.diagrams : [];
  const diagrams: LocalDiagram[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  for (const entry of rawDiagrams) {
    const diagram = sanitizeDiagram(entry);
    if (!diagram) continue;
    const nameKey = diagram.name.toLowerCase();
    if (seenIds.has(diagram.id) || seenNames.has(nameKey)) continue;
    seenIds.add(diagram.id);
    seenNames.add(nameKey);
    diagrams.push(diagram);
    if (diagrams.length >= MAX_DIAGRAMS_PER_DATABASE) break;
  }

  const activeCandidate = typeof value.activeDiagramId === 'string'
    ? value.activeDiagramId
    : undefined;
  const activeDiagramId = activeCandidate && diagrams.some((diagram) => diagram.id === activeCandidate)
    ? activeCandidate
    : diagrams[0]?.id;

  return {
    version: STORAGE_VERSION,
    diagrams,
    activeDiagramId,
  };
}

export function loadDiagramStore(userId: string, databaseId: string): DiagramStore {
  if (typeof window === 'undefined') return emptyDiagramStore();

  try {
    const raw = window.localStorage.getItem(diagramStorageKey(userId, databaseId));
    if (!raw) return emptyDiagramStore();
    return sanitizeDiagramStore(JSON.parse(raw));
  } catch {
    return emptyDiagramStore();
  }
}

export type SaveStoreResult = { ok: true } | { ok: false; error: string };

export function saveDiagramStore(userId: string, databaseId: string, store: DiagramStore): SaveStoreResult {
  if (typeof window === 'undefined') return { ok: true };

  for (const diagram of store.diagrams) {
    if (!isLayoutWithinSizeLimit(diagram.layout)) {
      return {
        ok: false,
        error: `"${diagram.name}" is too large to store in this browser. Export it and remove some tables or hidden data.`,
      };
    }
  }

  try {
    window.localStorage.setItem(diagramStorageKey(userId, databaseId), JSON.stringify(store));
    return { ok: true };
  } catch (error: any) {
    return {
      ok: false,
      error: error?.name === 'QuotaExceededError'
        ? 'Browser storage is full. Delete a diagram or export your layouts first.'
        : 'Could not save the diagram in this browser. Check that local storage is enabled.',
    };
  }
}

export function createLocalDiagram(name: string, schemaFingerprint?: string): LocalDiagram {
  const now = new Date().toISOString();
  return {
    id: newDiagramId(),
    name: name.trim().slice(0, 80) || 'Database overview',
    createdAt: now,
    updatedAt: now,
    schemaFingerprint,
    layout: createEmptyLayout(),
  };
}

export function sanitizeImportedDiagram(value: unknown, existingNames: Set<string>): LocalDiagram | null {
  const diagram = sanitizeDiagram(value);
  if (!diagram) return null;

  let name = diagram.name;
  if (existingNames.has(name.toLowerCase())) {
    let counter = 2;
    while (existingNames.has(`${diagram.name} (${counter})`.toLowerCase())) counter += 1;
    name = `${diagram.name} (${counter})`.slice(0, 80);
  }

  return {
    ...diagram,
    id: newDiagramId(),
    name,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function parseDiagramExport(raw: unknown): LocalDiagram[] {
  if (!isRecord(raw)) return [];
  const candidates = Array.isArray(raw.diagrams)
    ? raw.diagrams
    : isRecord(raw.store) && Array.isArray(raw.store.diagrams)
      ? raw.store.diagrams
      : [];

  const diagrams: LocalDiagram[] = [];
  const emptyNames = new Set<string>();
  for (const candidate of candidates) {
    const diagram = sanitizeImportedDiagram(candidate, emptyNames);
    if (!diagram) continue;
    emptyNames.add(diagram.name.toLowerCase());
    diagrams.push(diagram);
    if (diagrams.length >= MAX_DIAGRAMS_PER_DATABASE) break;
  }

  return diagrams;
}

export function makeExportPayload(store: DiagramStore): DiagramExportPayload {
  return {
    format: 'libsqlite-diagrams',
    version: STORAGE_VERSION,
    exportedAt: new Date().toISOString(),
    diagrams: store.diagrams,
  };
}
