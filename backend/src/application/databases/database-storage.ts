import fs from 'fs';
import path from 'path';
import type { Database } from '../../domain/entities/Database';
import { SqliteStorageService } from '../../infrastructure/storage/SqliteStorageService';
import { getRuntimeMetadata } from './database-runtime';
import { resolveLocalDatabasePath } from './local-database-path';

export type DatabaseStorageInfo = {
  bytes: number;
  available: boolean;
  checkedAt: string;
};

const SIDECAR_SUFFIXES = ['', '-wal', '-shm'] as const;
const REMOTE_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Only absolute filesystem paths are accepted. Remote URLs are ignored so a
 * usage lookup can never turn into an outbound request or an arbitrary stat.
 */
function absolutePathCandidate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || REMOTE_URL_PATTERN.test(trimmed)) return null;
  if (!path.isAbsolute(trimmed)) return null;
  return path.normalize(trimmed);
}

function storageCandidates(database: Database, storageService: SqliteStorageService) {
  const candidates = new Set<string>();
  const runtime = getRuntimeMetadata(database);

  const runtimePath = absolutePathCandidate(runtime?.databasePath);
  if (runtimePath) candidates.add(runtimePath);

  const urlPath = absolutePathCandidate(database.url);
  if (urlPath) candidates.add(urlPath);

  // Legacy records may point at an old absolute path; the resolver can rebase
  // it onto the current storage root without creating any file.
  const localPath = resolveLocalDatabasePath(database, { createIfMissing: false });
  if (localPath) candidates.add(path.normalize(localPath));

  if (database.project?.id) {
    candidates.add(storageService.managedDatabasePath(database.project.id, database.id, database.type));
  }

  if (runtime?.provider === 'sqld-namespace' && database.subdomain) {
    candidates.add(storageService.namespaceDatabasePath(database.subdomain));
  }

  return candidates;
}

async function sizeForCandidate(filePath: string): Promise<number | null> {
  let total = 0;
  let mainFound = false;

  for (const suffix of SIDECAR_SUFFIXES) {
    try {
      const stats = await fs.promises.stat(`${filePath}${suffix}`);
      if (!stats.isFile()) continue;
      if (suffix === '') mainFound = true;
      total += stats.size;
    } catch {
      // Missing sidecars and permission errors are expected for some
      // providers; they must never break the database detail page.
    }
  }

  return mainFound ? total : null;
}

/**
 * Resolves the current on-disk size of a managed database, including SQLite
 * WAL sidecars. Returns `available: false` (never a misleading zero) when no
 * local file can be found, for example for external remote databases.
 */
export async function resolveDatabaseStorage(database: Database): Promise<DatabaseStorageInfo> {
  const checkedAt = new Date().toISOString();

  try {
    const storageService = new SqliteStorageService();
    let bytes: number | null = null;

    for (const candidate of storageCandidates(database, storageService)) {
      const candidateSize = await sizeForCandidate(candidate);
      if (candidateSize !== null && (bytes === null || candidateSize > bytes)) {
        bytes = candidateSize;
      }
    }

    return bytes === null
      ? { bytes: 0, available: false, checkedAt }
      : { bytes, available: true, checkedAt };
  } catch {
    return { bytes: 0, available: false, checkedAt };
  }
}
