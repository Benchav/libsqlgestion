import fs from 'fs';
import path from 'path';
import { In, LessThan } from 'typeorm';
import { AppDataSource } from '../../infrastructure/db/data-source';
import { Database } from '../../domain/entities/Database';
import {
  DatabaseExport,
  DatabaseExportStatus,
  DatabaseExportWarning,
} from '../../domain/entities/DatabaseExport';
import { SnapshotService, ExportSnapshotPhase } from '../snapshots/SnapshotService';
import { AuditService } from '../audit/AuditService';
import {
  getPostgresExportConfig,
  getPostgresExportDisabledReason,
  PostgresExportConfig,
} from './export-config';
import {
  ExportWorkerError,
  PostgresExportWorkerClient,
  WorkerJob,
} from './PostgresExportWorkerClient';

const ACTIVE_STATUSES: DatabaseExportStatus[] = [
  'queued',
  'preparing',
  'uploading',
  'converting',
  'validating',
];
const READY_STATUS: DatabaseExportStatus = 'ready';
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FAILED_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type Capabilities = {
  sqlite: {
    enabled: true;
    consistentSnapshot: true;
    asynchronous: true;
  };
  postgresql: {
    enabled: boolean;
    available: boolean;
    reason: string | null;
    formats: Array<'sql' | 'dump' | 'manifest'>;
    maxSourceBytes: number;
    retentionHours: number;
    limitations: string[];
  };
};

type ExportActor = {
  actorId?: string;
  ipAddress?: string;
};

function httpError(statusCode: number, message: string) {
  const error: any = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function safeFileName(value: string) {
  const cleaned = String(value || 'database')
    .replace(/[\\/:*?"<>|\r\n]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'database';
}

function finiteBytes(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function normalizeWarnings(value: unknown): DatabaseExportWarning[] {
  if (!Array.isArray(value)) return [];
  const warnings: DatabaseExportWarning[] = [];
  for (const item of value.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message.trim() : '';
    if (!message) continue;
    warnings.push({
      code: typeof record.code === 'string' ? record.code.slice(0, 80) : 'warning',
      message: message.slice(0, 1000),
      ...(typeof record.object === 'string' ? { object: record.object.slice(0, 200) } : {}),
    });
  }
  return warnings;
}

function publicStatus(job: WorkerJob): DatabaseExportStatus {
  if (job.status === 'ready') return 'ready';
  if (job.status === 'failed') return 'failed';
  if (job.status === 'validating') return 'validating';
  return 'converting';
}

const LIMITATIONS = [
  'SQLite is dynamically typed; pgloader infers PostgreSQL column types.',
  'Views, triggers and FTS/virtual tables are not exported; they are listed in the manifest.',
  'Unsupported or unreproducible constraints are reported as warnings in the manifest.',
  'The dump is a logical PostgreSQL dump, not a PostgreSQL data directory.',
];

export class DatabaseExportService {
  private readonly exportRepo = AppDataSource.getRepository(DatabaseExport);
  private readonly databaseRepo = AppDataSource.getRepository(Database);
  private readonly snapshotService = new SnapshotService();
  private readonly auditService = new AuditService();
  private readonly config: PostgresExportConfig;
  private readonly worker: PostgresExportWorkerClient;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private healthCache: { at: number; available: boolean; reason: string | null } | null = null;

  constructor(config: PostgresExportConfig = getPostgresExportConfig()) {
    this.config = config;
    this.worker = new PostgresExportWorkerClient(config);
  }

  isEnabled() {
    return getPostgresExportDisabledReason(this.config) === null;
  }

  async getCapabilities(): Promise<Capabilities> {
    const reason = getPostgresExportDisabledReason(this.config);
    if (reason) {
      return {
        sqlite: { enabled: true, consistentSnapshot: true, asynchronous: true },
        postgresql: {
          enabled: false,
          available: false,
          reason,
          formats: ['sql', 'dump', 'manifest'],
          maxSourceBytes: this.config.maxSourceBytes,
          retentionHours: this.config.retentionHours,
          limitations: LIMITATIONS,
        },
      };
    }

    const now = Date.now();
    if (!this.healthCache || now - this.healthCache.at > this.config.healthCacheMs) {
      try {
        const health = await this.worker.health();
        this.healthCache = {
          at: now,
          available: health.ok && health.pgloader,
          reason: health.ok && health.pgloader
            ? null
            : 'The export worker is running but pgloader is not available.',
        };
      } catch (error: any) {
        this.healthCache = {
          at: now,
          available: false,
          reason: `The export worker is not reachable: ${error?.message || error}`.slice(0, 500),
        };
      }
    }

    return {
      sqlite: { enabled: true, consistentSnapshot: true, asynchronous: true },
      postgresql: {
        enabled: true,
        available: this.healthCache.available,
        reason: this.healthCache.reason,
        formats: ['sql', 'dump', 'manifest'],
        maxSourceBytes: this.config.maxSourceBytes,
        retentionHours: this.config.retentionHours,
        limitations: LIMITATIONS,
      },
    };
  }

  private assertEnabled() {
    const reason = getPostgresExportDisabledReason(this.config);
    if (reason) throw httpError(503, reason);
  }

  async createExport(databaseId: string, actor: ExportActor = {}) {
    this.assertEnabled();

    const database = await this.databaseRepo.findOne({ where: { id: databaseId }, relations: ['project'] });
    if (!database || !database.project) throw httpError(404, 'database not found');
    if (!this.snapshotService.supportsDatabase(database)) {
      throw httpError(409, 'PostgreSQL export is only available for managed SQLite and libSQL databases');
    }

    const existing = await this.exportRepo.findOne({
      where: { databaseId, format: 'postgresql', status: In(ACTIVE_STATUSES) },
    });
    if (existing) {
      throw httpError(409, 'a PostgreSQL export is already running for this database');
    }

    const retentionMs = this.config.retentionHours * 60 * 60 * 1000;
    let row: DatabaseExport;
    try {
      row = await this.exportRepo.save(this.exportRepo.create({
        databaseId,
        projectId: database.project.id,
        status: 'queued',
        format: 'postgresql',
        expiresAt: new Date(Date.now() + retentionMs),
        createdBy: actor.actorId,
        metadata: {
          databaseName: database.name,
          sourceType: database.type,
        },
      }));
    } catch (error: any) {
      if (/unique|constraint/i.test(String(error?.message || ''))) {
        throw httpError(409, 'a PostgreSQL export is already running for this database');
      }
      throw error;
    }

    await this.auditService.record({
      action: 'database.export.request',
      resourceType: 'database',
      resourceId: databaseId,
      actorId: actor.actorId,
      ipAddress: actor.ipAddress,
      metadata: {
        exportId: row.id,
        format: 'postgresql',
        databaseName: database.name,
      },
    }).catch((error: any) => {
      console.warn(`[exports] failed to audit export request ${row.id}: ${error?.message || error}`);
    });

    void this.runExport(row.id).catch((error: any) => {
      console.error(`[exports] unhandled export failure for ${row.id}: ${error?.message || error}`);
    });

    return row;
  }

  async createSqliteDownloadJob(databaseId: string, actor: ExportActor = {}) {
    const database = await this.databaseRepo.findOne({ where: { id: databaseId }, relations: ['project'] });
    if (!database || !database.project) throw httpError(404, 'database not found');
    if (!this.snapshotService.supportsDatabase(database)) {
      throw httpError(409, 'SQLite download is only available for managed SQLite and libSQL databases');
    }

    const existing = await this.exportRepo.findOne({
      where: { databaseId, format: 'sqlite', status: In(ACTIVE_STATUSES) },
    });
    if (existing) {
      throw httpError(409, 'a SQLite download is already running for this database');
    }

    const retentionMs = this.config.sqliteDownloadRetentionMinutes * 60 * 1000;
    let row: DatabaseExport;
    try {
      row = await this.exportRepo.save(this.exportRepo.create({
        databaseId,
        projectId: database.project.id,
        status: 'queued',
        format: 'sqlite',
        expiresAt: new Date(Date.now() + retentionMs),
        createdBy: actor.actorId,
        metadata: {
          databaseName: database.name,
          sourceType: database.type,
          phase: 'queued',
        },
      }));
    } catch (error: any) {
      if (/unique|constraint/i.test(String(error?.message || ''))) {
        throw httpError(409, 'a SQLite download is already running for this database');
      }
      throw error;
    }

    await this.auditService.record({
      action: 'database.download.request',
      resourceType: 'database',
      resourceId: databaseId,
      actorId: actor.actorId,
      ipAddress: actor.ipAddress,
      metadata: {
        exportId: row.id,
        format: 'sqlite',
        databaseName: database.name,
      },
    }).catch((error: any) => {
      console.warn(`[downloads] failed to audit request ${row.id}: ${error?.message || error}`);
    });

    void this.runSqliteDownloadJob(row.id).catch((error: any) => {
      console.error(`[downloads] unhandled SQLite download failure for ${row.id}: ${error?.message || error}`);
    });

    return row;
  }

  private async runSqliteDownloadJob(exportId: string) {
    let row = await this.exportRepo.findOne({ where: { id: exportId } });
    if (!row || row.format !== 'sqlite' || ['ready', 'failed', 'expired'].includes(row.status)) return;

    const database = await this.databaseRepo.findOne({
      where: { id: row.databaseId },
      relations: ['project'],
    });
    if (!database) {
      await this.fail(row.id, 'database no longer exists');
      return;
    }

    const startedAt = Date.now();
    let artifactPath: string | null = null;
    let ready = false;

    try {
      await fs.promises.mkdir(this.config.stagingDir, { recursive: true, mode: 0o700 });
      await fs.promises.chmod(this.config.stagingDir, 0o700).catch(() => undefined);
      await this.exportRepo.update(row.id, {
        status: 'preparing',
        errorMessage: undefined,
        metadata: {
          ...(row.metadata || {}),
          databaseName: database.name,
          sourceType: database.type,
          phase: 'waiting',
        },
      });
      console.log(`[downloads] SQLite snapshot queued: export=${row.id} database=${database.id} (${database.name})`);

      const snapshotPromise = this.snapshotService.createExportSnapshot(
        database.id,
        this.config.stagingDir,
        {
          onPhase: async (phase: ExportSnapshotPhase) => {
            const current = await this.exportRepo.findOneBy({ id: row.id });
            // A watchdog or operator action may have failed the job while the
            // snapshot engine was still shutting down. Never resurrect it.
            if (!current || current.status !== 'preparing') return;
            console.log(`[downloads] SQLite snapshot phase=${phase} export=${row.id} database=${database.id}`);
            await this.exportRepo.update(row.id, {
              status: 'preparing',
              metadata: {
                ...(current.metadata || {}),
                databaseName: database.name,
                sourceType: database.type,
                phase,
              },
            });
          },
        },
      );

      let snapshotTimeout: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        snapshotTimeout = setTimeout(() => {
          reject(httpError(
            504,
            `SQLite snapshot preparation timed out after ${this.config.sqliteDownloadJobTimeoutMs}ms; generate a new download`,
          ));
        }, this.config.sqliteDownloadJobTimeoutMs);
        snapshotTimeout.unref?.();
      });

      let snapshot: {
        filePath: string;
        sizeBytes: number;
        checksumSha256: string;
        metadata: Record<string, unknown>;
      };
      try {
        snapshot = await Promise.race([snapshotPromise, timeoutPromise]);
      } catch (error) {
        // The snapshot engine cannot always be interrupted immediately. If it
        // finishes after the watchdog fired, release its prepared file instead
        // of leaving an orphan in staging.
        void snapshotPromise
          .then((lateSnapshot) => this.removeSnapshot(lateSnapshot.filePath))
          .catch(() => undefined);
        throw error;
      } finally {
        if (snapshotTimeout) clearTimeout(snapshotTimeout);
      }

      artifactPath = snapshot.filePath;
      await fs.promises.chmod(artifactPath, 0o600).catch(() => undefined);

      const currentRow = await this.exportRepo.findOneBy({ id: row.id });
      if (!currentRow || currentRow.status !== 'preparing') {
        return;
      }

      const displayName = `${safeFileName(database.name)}.db`;
      await this.exportRepo.update(row.id, {
        status: 'ready',
        sourceBytes: snapshot.sizeBytes,
        sourceSha256: snapshot.checksumSha256,
        filePath: snapshot.filePath,
        fileName: displayName,
        errorMessage: undefined,
        metadata: {
          ...(row.metadata || {}),
          databaseName: database.name,
          sourceType: database.type,
          phase: 'ready',
          snapshotFormat: snapshot.metadata?.format || 'sqlite',
          elapsedMs: Date.now() - startedAt,
        },
        finishedAt: new Date(),
        expiresAt: new Date(Date.now() + this.config.sqliteDownloadRetentionMinutes * 60 * 1000),
      });
      ready = true;

      console.log(
        `[downloads] SQLite snapshot ready: export=${row.id} database=${database.id} ` +
        `bytes=${snapshot.sizeBytes} elapsedMs=${Date.now() - startedAt}`,
      );
      await this.auditService.record({
        action: 'database.download.ready',
        resourceType: 'database',
        resourceId: database.id,
        actorId: row.createdBy,
        metadata: {
          exportId: row.id,
          bytes: snapshot.sizeBytes,
          elapsedMs: Date.now() - startedAt,
        },
      }).catch(() => undefined);
    } catch (error: any) {
      await this.fail(row.id, error?.message || 'SQLite download preparation failed');
      console.error(
        `[downloads] SQLite snapshot failed: export=${row.id} database=${database.id} ` +
        `elapsedMs=${Date.now() - startedAt}: ${error?.message || error}`,
      );
    } finally {
      if (artifactPath && !ready) {
        await this.removeSnapshot(artifactPath);
      }
    }
  }

  async openSqliteDownload(databaseId: string, exportId: string): Promise<{
    filePath: string;
    fileName: string;
    sizeBytes: number;
  }> {
    const row = await this.getExport(databaseId, exportId);
    if (row.format !== 'sqlite') throw httpError(409, 'this export is not a SQLite download');
    if (row.status === 'expired') throw httpError(410, 'download has expired');
    if (row.status !== READY_STATUS || !row.filePath) {
      throw httpError(409, row.status === 'failed'
        ? `download failed: ${row.errorMessage || 'unknown error'}`
        : 'download is not ready yet');
    }

    const filePath = this.resolveStagingFile(row.filePath);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      await this.fail(row.id, 'the prepared SQLite file is no longer available; generate a new download');
      throw httpError(410, 'the prepared SQLite file is no longer available; generate a new download');
    }
    if (!stat.isFile()) {
      await this.fail(row.id, 'the prepared SQLite download is not a file');
      throw httpError(410, 'the prepared SQLite download is not a file');
    }

    return {
      filePath,
      fileName: row.fileName || `${safeFileName(String(row.metadata?.databaseName || 'database'))}.db`,
      sizeBytes: stat.size,
    };
  }

  private resolveStagingFile(filePath: string) {
    const root = path.resolve(this.config.stagingDir);
    const resolved = path.resolve(filePath);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      throw httpError(500, 'prepared download path is outside the export staging directory');
    }
    return resolved;
  }

  async listExports(databaseId: string, limit = 20) {
    const take = Math.min(50, Math.max(1, Math.floor(limit)));
    const rows = await this.exportRepo.find({
      where: { databaseId },
      order: { createdAt: 'DESC' },
      take,
    });
    return Promise.all(rows.map((row) => this.expireIfNeeded(row)));
  }

  async getExport(databaseId: string, exportId: string) {
    const row = await this.exportRepo.findOne({ where: { id: exportId, databaseId } });
    if (!row) throw httpError(404, 'export not found');
    return this.expireIfNeeded(row);
  }

  async openDownload(
    databaseId: string,
    exportId: string,
    format: 'sql' | 'dump' | 'manifest',
  ): Promise<{ response: Response; fileName: string }> {
    const row = await this.getExport(databaseId, exportId);
    if (row.format !== 'postgresql') throw httpError(409, 'this export is not a PostgreSQL dump');
    if (row.status === 'expired') throw httpError(410, 'export has expired');
    if (row.status !== READY_STATUS || !row.workerJobId) {
      throw httpError(409, row.status === 'failed'
        ? `export failed: ${row.errorMessage || 'unknown error'}`
        : 'export is not ready yet');
    }

    const database = await this.databaseRepo.findOne({ where: { id: databaseId } });
    const baseName = safeFileName(database?.name || String(row.metadata?.databaseName || 'database'));
    const extension = format === 'sql' ? 'sql' : format === 'dump' ? 'dump' : 'manifest.json';
    const fileName = `${baseName}.postgres.${extension}`;

    try {
      const response = await this.worker.download(row.workerJobId, format);
      return { response, fileName };
    } catch (error: any) {
      if (error instanceof ExportWorkerError && error.statusCode === 404) {
        await this.fail(row.id, 'the generated export file is no longer available; generate a new export');
      }
      throw error;
    }
  }

  start() {
    if (this.cleanupTimer) return;
    void this.sweepStaging().catch((error: any) => {
      console.warn(`[exports] staging cleanup failed: ${error?.message || error}`);
    });
    void this.recoverInterrupted().catch((error: any) => {
      console.warn(`[exports] recovery failed: ${error?.message || error}`);
    });
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((error: any) => {
        console.warn(`[exports] retention cleanup failed: ${error?.message || error}`);
      });
      void this.sweepStaging().catch((error: any) => {
        console.warn(`[exports] staging cleanup failed: ${error?.message || error}`);
      });
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  stop() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private async runExport(exportId: string, resume = false) {
    let row = await this.exportRepo.findOne({ where: { id: exportId } });
    if (!row || ['ready', 'failed', 'expired'].includes(row.status)) return;

    const database = await this.databaseRepo.findOne({
      where: { id: row.databaseId },
      relations: ['project'],
    });
    if (!database) {
      await this.fail(row.id, 'database no longer exists');
      return;
    }

    let localSnapshotPath: string | null = null;
    try {
      if (!resume) {
        await this.exportRepo.update(row.id, {
          status: 'preparing',
          errorMessage: undefined,
        });
        const preparingRow = await this.exportRepo.findOneBy({ id: row.id });
        if (!preparingRow) return;
        row = preparingRow;

        await fs.promises.mkdir(this.config.stagingDir, { recursive: true, mode: 0o700 });
        await fs.promises.chmod(this.config.stagingDir, 0o700).catch(() => undefined);
        const snapshot = await this.snapshotService.createExportSnapshot(
          database.id,
          this.config.stagingDir,
        );
        localSnapshotPath = snapshot.filePath;
        await fs.promises.chmod(localSnapshotPath, 0o600).catch(() => undefined);

        if (snapshot.sizeBytes > this.config.maxSourceBytes) {
          throw httpError(
            413,
            `database snapshot is ${Math.ceil(snapshot.sizeBytes / (1024 * 1024))} MB; ` +
            `the configured export limit is ${Math.ceil(this.config.maxSourceBytes / (1024 * 1024))} MB`,
          );
        }
        if (!snapshot.checksumSha256) {
          throw httpError(500, 'database snapshot checksum is missing');
        }

        await this.exportRepo.update(row.id, {
          status: 'uploading',
          sourceBytes: snapshot.sizeBytes,
          sourceSha256: snapshot.checksumSha256,
          metadata: {
            ...(row.metadata || {}),
            databaseName: database.name,
            sourceType: database.type,
            snapshotFormat: snapshot.metadata?.format || 'sqlite',
          },
        });
        const uploadingRow = await this.exportRepo.findOneBy({ id: row.id });
        if (!uploadingRow) return;
        row = uploadingRow;

        const job = await this.worker.createJob(snapshot.filePath, {
          databaseId: database.id,
          name: database.name,
          sha256: snapshot.checksumSha256,
          bytes: snapshot.sizeBytes,
        });
        if (!job?.jobId) {
          throw httpError(502, 'export worker did not return a job id');
        }

        await this.exportRepo.update(row.id, {
          status: publicStatus(job),
          workerJobId: job.jobId,
          metadata: {
            ...(row.metadata || {}),
            workerStatus: job.status,
            workerPhase: job.phase || '',
          },
        });
        const uploadedRow = await this.exportRepo.findOneBy({ id: row.id });
        if (!uploadedRow) return;
        row = uploadedRow;
      }

      if (!row.workerJobId) {
        throw httpError(500, 'export job is missing its worker job id');
      }
      const workerJobId = row.workerJobId;

      const deadline = Date.now() + this.config.jobTimeoutMs;
      while (true) {
        const refreshed = await this.exportRepo.findOneBy({ id: row.id });
        if (!refreshed) return;
        row = refreshed;
        if (['ready', 'failed', 'expired'].includes(row.status)) return;

        let job: WorkerJob;
        try {
          job = await this.worker.getJob(workerJobId);
        } catch (error: any) {
          if (error?.statusCode === 404) throw error;
          if (Date.now() > deadline) throw error;
          console.warn(
            `[exports] transient worker poll failure for ${row.id}: ${error?.message || error}`,
          );
          await sleep(this.config.pollIntervalMs);
          continue;
        }
        await this.applyWorkerJob(row, job);
        if (job.status === 'ready' || job.status === 'failed') return;

        if (Date.now() > deadline) {
          throw httpError(504, 'PostgreSQL export timed out; the worker will clean up the partial job');
        }
        await sleep(this.config.pollIntervalMs);
      }
    } catch (error: any) {
      await this.fail(row.id, error?.message || 'PostgreSQL export failed');
    } finally {
      if (localSnapshotPath) {
        await this.removeSnapshot(localSnapshotPath);
      }
    }
  }

  private async applyWorkerJob(row: DatabaseExport, job: WorkerJob) {
    const warnings = normalizeWarnings(job.warnings);
    const metadata = {
      ...(row.metadata || {}),
      workerStatus: job.status,
      workerPhase: job.phase || '',
      sourceTables: finiteBytes(job.sourceTables),
      sourceRows: finiteBytes(job.sourceRows),
      validation: job.validation || {},
    };

    if (job.status === 'ready') {
      const updated = await this.exportRepo.update(row.id, {
        status: 'ready',
        warnings,
        sqlBytes: finiteBytes(job.sqlBytes),
        dumpBytes: finiteBytes(job.dumpBytes),
        errorMessage: undefined,
        metadata,
        finishedAt: new Date(),
        expiresAt: new Date(Date.now() + this.config.retentionHours * 60 * 60 * 1000),
      });
      if (updated.affected && row.status !== 'ready') {
        await this.auditService.record({
          action: 'database.export.ready',
          resourceType: 'database',
          resourceId: row.databaseId,
          actorId: row.createdBy,
          metadata: {
            exportId: row.id,
            sqlBytes: finiteBytes(job.sqlBytes),
            dumpBytes: finiteBytes(job.dumpBytes),
            warnings: warnings.length,
          },
        }).catch(() => undefined);
      }
      return;
    }

    if (job.status === 'failed') {
      await this.fail(row.id, job.error || 'PostgreSQL export failed', warnings);
      return;
    }

    await this.exportRepo.update(row.id, {
      status: publicStatus(job),
      warnings,
      metadata,
    });
  }

  private async fail(exportId: string, message: string, warnings?: DatabaseExportWarning[]) {
    const row = await this.exportRepo.findOneBy({ id: exportId });
    if (!row) return;
    if (row.status === 'failed' || row.status === 'expired') return;

    const errorMessage = String(message || 'database export failed').slice(0, 4000);
    await this.exportRepo.update(row.id, {
      status: 'failed',
      errorMessage,
      warnings: warnings || row.warnings || [],
      finishedAt: new Date(),
    });
    await this.auditService.record({
      action: row.format === 'sqlite' ? 'database.download.failed' : 'database.export.failed',
      resourceType: 'database',
      resourceId: row.databaseId,
      actorId: row.createdBy,
      metadata: {
        exportId: row.id,
        error: errorMessage.slice(0, 1000),
      },
    }).catch(() => undefined);
  }

  private async expireIfNeeded(row: DatabaseExport) {
    if (row.status !== 'ready' && row.status !== 'failed') return row;
    if (!row.expiresAt || row.expiresAt.getTime() > Date.now()) return row;

    await this.exportRepo.update(row.id, { status: 'expired' });
    await this.removeExportArtifacts(row).catch((error: any) => {
      console.warn(`[exports] could not release artifacts for ${row.id}: ${error?.message || error}`);
    });
    return (await this.exportRepo.findOneBy({ id: row.id })) || row;
  }

  private async removeExportArtifacts(row: DatabaseExport) {
    if (row.format === 'sqlite') {
      if (row.filePath) {
        try {
          await this.removeSnapshot(this.resolveStagingFile(row.filePath));
        } catch (error: any) {
          console.warn(`[downloads] refusing to remove unsafe prepared path for ${row.id}: ${error?.message || error}`);
        }
      }
      return;
    }
    if (row.workerJobId) {
      await this.worker.deleteJob(row.workerJobId).catch(() => undefined);
    }
  }

  private async cleanupExpired() {
    const now = new Date();
    const expired = await this.exportRepo.find({
      where: {
        status: In(['ready', 'failed']),
        expiresAt: LessThan(now),
      },
      take: 200,
    });
    for (const row of expired) {
      await this.expireIfNeeded(row).catch(() => undefined);
    }

    const staleCutoff = new Date(Date.now() - FAILED_ROW_RETENTION_MS);
    const stale = await this.exportRepo.find({
      where: {
        status: In(['failed', 'expired']),
        updatedAt: LessThan(staleCutoff),
      },
      take: 200,
    });
    for (const row of stale) {
      await this.exportRepo.delete(row.id).catch(() => undefined);
    }
  }

  private async recoverInterrupted() {
    const rows = await this.exportRepo.find({
      where: { status: In(ACTIVE_STATUSES) },
      take: 200,
    });
    for (const row of rows) {
      if ((row.status === 'converting' || row.status === 'validating') && row.workerJobId) {
        console.log(`[exports] resuming worker job ${row.workerJobId} for export ${row.id}`);
        void this.runExport(row.id, true).catch((error: any) => {
          console.warn(`[exports] could not resume export ${row.id}: ${error?.message || error}`);
        });
      } else {
        await this.removeExportArtifacts(row).catch(() => undefined);
        await this.fail(
          row.id,
          row.format === 'sqlite'
            ? 'the backend restarted before the SQLite snapshot finished; generate a new download'
            : 'the backend restarted before the export snapshot was uploaded; generate a new export',
        );
      }
    }
  }

  private async sweepStaging() {
    await fs.promises.mkdir(this.config.stagingDir, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(this.config.stagingDir, 0o700).catch(() => undefined);
    const cutoff = Date.now() - STAGING_MAX_AGE_MS;
    const entries = await fs.promises.readdir(this.config.stagingDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const candidate = path.join(this.config.stagingDir, entry.name);
      try {
        const stat = await fs.promises.stat(candidate);
        if (stat.mtimeMs < cutoff) await this.removeSnapshot(candidate);
      } catch {
        // A concurrent download may have removed it already.
      }
    }
  }

  private async removeSnapshot(filePath: string) {
    await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
    await fs.promises.rm(`${filePath}-wal`, { force: true }).catch(() => undefined);
    await fs.promises.rm(`${filePath}-shm`, { force: true }).catch(() => undefined);
  }
}

let singleton: DatabaseExportService | null = null;

export function getDatabaseExportService(config?: PostgresExportConfig) {
  if (!singleton || config) {
    singleton = new DatabaseExportService(config);
  }
  return singleton;
}

export function resetDatabaseExportServiceForTests() {
  singleton?.stop();
  singleton = null;
}
