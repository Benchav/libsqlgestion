import path from 'path';

export type PostgresExportConfig = {
  enabled: boolean;
  workerUrl: string;
  workerToken: string;
  stagingDir: string;
  retentionHours: number;
  sqliteDownloadRetentionMinutes: number;
  sqliteDownloadJobTimeoutMs: number;
  maxSourceBytes: number;
  pollIntervalMs: number;
  jobTimeoutMs: number;
  healthCacheMs: number;
};

function envBoolean(value: string | undefined, fallback: boolean) {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function positiveInt(value: string | undefined, fallback: number, minimum = 1) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return Math.floor(parsed);
}

function defaultStagingDir() {
  if (process.env.POSTGRES_EXPORT_STAGING_DIR) {
    return path.resolve(process.env.POSTGRES_EXPORT_STAGING_DIR);
  }
  if (process.env.IMPORT_STAGING_DIR) {
    return path.resolve(process.env.IMPORT_STAGING_DIR, 'exports');
  }
  const dataDir = process.env.DATABASE_FILE
    ? path.dirname(path.resolve(process.env.DATABASE_FILE))
    : path.join(process.cwd(), 'data');
  return path.join(dataDir, 'tmp', 'exports');
}

export function getPostgresExportConfig(): PostgresExportConfig {
  return {
    enabled: envBoolean(process.env.POSTGRES_EXPORT_ENABLED, false),
    workerUrl: String(process.env.POSTGRES_EXPORT_WORKER_URL || '').trim().replace(/\/+$/, ''),
    workerToken: String(process.env.POSTGRES_EXPORT_WORKER_TOKEN || '').trim(),
    stagingDir: defaultStagingDir(),
    retentionHours: positiveInt(process.env.POSTGRES_EXPORT_RETENTION_HOURS, 24, 1),
    sqliteDownloadRetentionMinutes: positiveInt(process.env.SQLITE_DOWNLOAD_RETENTION_MINUTES, 60, 5),
    sqliteDownloadJobTimeoutMs: positiveInt(process.env.SQLITE_DOWNLOAD_JOB_TIMEOUT_MS, 20 * 60 * 1000, 60_000),
    maxSourceBytes: positiveInt(process.env.POSTGRES_EXPORT_MAX_SOURCE_BYTES, 4 * 1024 * 1024 * 1024, 1024),
    pollIntervalMs: positiveInt(process.env.POSTGRES_EXPORT_POLL_INTERVAL_MS, 2000, 500),
    jobTimeoutMs: positiveInt(process.env.POSTGRES_EXPORT_JOB_TIMEOUT_MS, 45 * 60 * 1000, 60_000),
    healthCacheMs: positiveInt(process.env.POSTGRES_EXPORT_HEALTH_CACHE_MS, 10_000, 1000),
  };
}

export function getPostgresExportDisabledReason(config = getPostgresExportConfig()): string | null {
  if (!config.enabled) {
    return 'PostgreSQL export is disabled on this server (POSTGRES_EXPORT_ENABLED=false).';
  }
  if (!config.workerUrl) {
    return 'PostgreSQL export is enabled but POSTGRES_EXPORT_WORKER_URL is not configured.';
  }
  try {
    const parsed = new URL(config.workerUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return 'POSTGRES_EXPORT_WORKER_URL must use http or https.';
    }
  } catch {
    return 'POSTGRES_EXPORT_WORKER_URL is not a valid URL.';
  }
  if (!config.workerToken) {
    return 'PostgreSQL export is enabled but POSTGRES_EXPORT_WORKER_TOKEN is not configured.';
  }
  if (config.workerToken.length < 32) {
    return 'POSTGRES_EXPORT_WORKER_TOKEN must contain at least 32 characters.';
  }
  return null;
}

export function isPostgresExportConfigured() {
  return getPostgresExportDisabledReason() === null;
}
