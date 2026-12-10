import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { DatabaseService } from '../../../application/databases/DatabaseService';
import { getDatabaseExportService } from '../../../application/exports/DatabaseExportService';
import { AnalyticsService, DatabaseIoSummary } from '../../../application/analytics/AnalyticsService';
import { resolveDatabaseStorage } from '../../../application/databases/database-storage';
import { userHasPermission } from '../../../application/auth/authorization';
import { ensurePermission, ensureDatabaseAccess, ensureProjectAccess } from '../guards';
import { parseAndValidate, createDatabaseSchema, importSqliteSchema, updateDatabaseSchema, updateDatabaseProtectionSchema, backupDatabaseSchema, pageQuerySchema, convertToRuntimeSchema, storageModeSchema } from '../../../types/validations';
import { ValidationError } from '../../../types/validations';
import { AppDataSource } from '../../../infrastructure/db/data-source';
import { Database } from '../../../domain/entities/Database';
import { decrypt } from '../../../infrastructure/crypto';
import { ConnectionPool } from '../../../infrastructure/db/ConnectionPool';
import { SqliteClient } from '../../../infrastructure/sqlite/SqliteClient';
import { LibsqlNamespaceService } from '../../../infrastructure/libsql/LibsqlNamespaceService';
import { presentDatabase } from '../database-presenter';
import { analyticsCollector } from '../../../application/analytics/AnalyticsCollector';
import { resolveImportStagingRoot, sanitizeUploadFileName, cleanupStaleUploadDirs } from '../upload-utils';
import { getMaxUploadBytes } from '../../../config/uploads';
import {
  assertDatabaseReadsAllowed,
  assertDatabaseSqlAllowed,
  DatabaseProtectionError,
} from '../../../application/databases/database-protection';

let lastStagingCleanupAt = 0;
const STAGING_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

function formatHranaValue(val: any) {
  if (val === null || val === undefined) return { type: 'null' };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { type: 'integer', value: String(val) };
    return { type: 'float', value: val };
  }
  if (typeof val === 'bigint') {
    return { type: 'integer', value: String(val) };
  }
  if (Buffer.isBuffer(val)) {
    return { type: 'blob', base64: val.toString('base64') };
  }
  return { type: 'text', value: String(val) };
}

export default async function databaseRoutes(app: FastifyInstance) {
  const databaseService = new DatabaseService();
  const analyticsService = new AnalyticsService();

  app.get('/databases', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    try {
      const query = parseAndValidate(pageQuerySchema, request.query || {}, 'query');
      const databases = await databaseService.listDatabases((request.query as any)?.projectId);
      const enriched = databases.map((db) => presentDatabase(db));

      if (query.page && query.limit) {
        const start = (query.page - 1) * query.limit;
        const page = enriched.slice(start, start + query.limit);
        return reply.send({
          databases: page,
          total: enriched.length,
          page: query.page,
          limit: query.limit,
          hasMore: start + query.limit < enriched.length,
        });
      }

      return reply.send({ databases: enriched });
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      return reply.status(500).send({ error: 'failed to list databases' });
    }
  });

  app.get('/databases/storage-capabilities', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    try {
      return reply.send(await databaseService.getStorageCapabilities());
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to read storage capabilities' });
    }
  });

  app.post('/databases', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const body = parseAndValidate(createDatabaseSchema, request.body, 'create database');
    try {
      const result = await databaseService.createDatabase(body.projectId, body);
      return reply.status(201).send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to create database' });
    }
  });

  app.post('/databases/import-sqlite', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const body = parseAndValidate(importSqliteSchema, request.body, 'import sqlite');
    try {
      const result = await databaseService.importExistingSqlite(body.projectId, body);
      return reply.status(201).send({ ...result, database: presentDatabase(result.database) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to import database' });
    }
  });

  app.post('/databases/import-upload', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;

    const fields: Record<string, string> = {};
    let uploadedPath = '';
    let uploadedFileName = '';
    let uploadedTempDir = '';
    const isGzipUpload = String(request.headers['x-upload-compression'] || '').toLowerCase() === 'gzip';

    const cleanupUpload = async () => {
      if (!uploadedTempDir) return;
      const directory = uploadedTempDir;
      uploadedTempDir = '';
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    };

    try {
      for await (const part of request.parts() as any) {
        if (part.type === 'file') {
          // Ignore extra file parts instead of leaking temporary directories.
          if (part.fieldname !== 'file' || uploadedPath) {
            part.file.resume();
            continue;
          }

          const stagingRoot = resolveImportStagingRoot();
          await fs.promises.mkdir(stagingRoot, { recursive: true });
          if (Date.now() - lastStagingCleanupAt > STAGING_CLEANUP_INTERVAL_MS) {
            lastStagingCleanupAt = Date.now();
            await cleanupStaleUploadDirs(stagingRoot);
          }
          uploadedTempDir = await fs.promises.mkdtemp(path.join(stagingRoot, 'upload-'));
          uploadedFileName = sanitizeUploadFileName(part.filename);
          uploadedPath = path.join(uploadedTempDir, uploadedFileName);
          if (isGzipUpload) {
            const maxBytes = getMaxUploadBytes();
            let decompressedBytes = 0;
            const sizeGuard = new Transform({
              transform(chunk, _encoding, callback) {
                decompressedBytes += chunk.length;
                if (decompressedBytes > maxBytes) {
                  const error: any = new Error(
                    `Decompressed file exceeds the maximum upload size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
                  );
                  error.statusCode = 413;
                  callback(error);
                  return;
                }
                callback(null, chunk);
              },
            });
            await pipeline(part.file, createGunzip(), sizeGuard, fs.createWriteStream(uploadedPath));
          } else {
            await pipeline(part.file, fs.createWriteStream(uploadedPath));
          }
          continue;
        }

        if (typeof part.value === 'string') {
          fields[part.fieldname] = part.value;
        }
      }

      if (!fields.projectId || !uploadedPath) {
        return reply.status(400).send({ error: 'projectId and file required' });
      }

      const parsedStorageMode = storageModeSchema.safeParse(fields.storageMode || 'auto');
      if (!parsedStorageMode.success) {
        return reply.status(422).send({ error: 'storageMode must be auto, local, namespace or runtime' });
      }

      const access = await ensureProjectAccess(request, reply, fields.projectId);
      if (!access) return;

      const result = await databaseService.importExistingSqlite(fields.projectId, {
        name: fields.name,
        sourceName: uploadedFileName,
        sourcePath: uploadedPath,
        subdomain: fields.subdomain || undefined,
        storageMode: parsedStorageMode.data,
        sourceIsUpload: true,
      });
      await cleanupUpload();
      return reply.status(201).send({ ...result, database: presentDatabase(result.database) });
    } catch (err: any) {
      await cleanupUpload();
      const gzipFailure = isGzipUpload && (
        ['Z_DATA_ERROR', 'Z_BUF_ERROR', 'Z_NEED_DICT'].includes(String(err?.code || ''))
        || /incorrect header check|unexpected end of file|invalid (block type|distance|literal)/i.test(String(err?.message || ''))
      );
      if (gzipFailure) {
        return reply.status(400).send({
          error: 'Invalid gzip-compressed upload. Disable client compression and try again.',
        });
      }

      if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
        const maxMb = Math.round(getMaxUploadBytes() / (1024 * 1024));
        return reply.status(413).send({
          error: `File exceeds the maximum upload size (${maxMb} MB). Use Server path for larger databases or raise MAX_UPLOAD_SIZE_BYTES.`,
        });
      }

      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to import uploaded database',
      });
    } finally {
      await cleanupUpload();
    }
  });

  app.get('/databases/:id', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    const database = await databaseService.getDatabase(id);
    if (!database) return reply.status(404).send({ error: 'database not found' });
    return reply.send({ database: presentDatabase(database) });
  });

  app.get('/databases/:id/usage', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    let storage = { bytes: 0, available: false, checkedAt: new Date().toISOString() };
    try {
      storage = await resolveDatabaseStorage(access);
    } catch (error: any) {
      app.log.warn({ err: error }, 'failed to resolve database storage usage');
    }

    let io: DatabaseIoSummary | null = null;
    let ioDenied = false;
    try {
      const user = (request as any).user;
      const canReadAnalytics = user?.sub
        ? await userHasPermission(user.sub, 'analytics.read')
        : false;
      if (canReadAnalytics) {
        io = await analyticsService.getDatabaseIoSummary(id, 7);
      } else {
        ioDenied = true;
      }
    } catch (error: any) {
      app.log.warn({ err: error }, 'failed to resolve database io usage');
      io = null;
    }

    reply.header('Cache-Control', 'no-store');
    return reply.send({ storage, io, ioDenied });
  });

  app.post('/databases/:id/health-check', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const database = await databaseService.refreshRuntimeHealth(id, { publicTimeoutMs: 5000 });
      return reply.send({ database: presentDatabase(database) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to check runtime health',
      });
    }
  });

  app.patch('/databases/:id', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const body = parseAndValidate(updateDatabaseSchema, request.body, 'update database');
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const database = await databaseService.updateDatabase(id, body);
      return reply.send({ database: presentDatabase(database) });
    } catch (err: any) {
      return reply.status(404).send({ error: err.message });
    }
  });

  app.patch('/databases/:id/protection', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    const body = parseAndValidate(updateDatabaseProtectionSchema, request.body || {}, 'database protection');
    try {
      const database = await databaseService.updateProtection(
        id,
        body,
        (request as any).user?.sub,
        request.ip,
      );
      return reply.send({ database: presentDatabase(database) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to update database protection',
        code: err?.code,
      });
    }
  });

  app.delete('/databases/:id', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const result = await databaseService.deleteDatabase(id);
      return reply.send(result);
    } catch (err: any) {
      return reply.status(err?.statusCode || 404).send({
        error: err.message,
        code: err?.code,
      });
    }
  });

  app.post('/databases/:id/invalidate-tokens', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const result = await databaseService.invalidateTokens(
        id,
        (request as any).user?.sub,
        request.ip,
      );
      return reply.send({
        ...result,
        database: presentDatabase(result.database),
      });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to invalidate database tokens',
        code: err?.code,
      });
    }
  });

  app.patch('/databases/:id/rotate-token', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const result = await databaseService.rotateToken(id);
      return reply.send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      request.log.error({ err, databaseId: id }, '[DatabaseController] rotate-token failed');
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to rotate token' });
    }
  });

  app.post('/databases/:id/reveal-token', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const result = await databaseService.revealToken(id);
      reply.header('Cache-Control', 'no-store');
      return reply.send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      request.log.error({ err, databaseId: id }, '[DatabaseController] reveal-token failed');
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to reveal token' });
    }
  });

  app.post('/databases/:id/test-connection', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    const result = await databaseService.testConnection(id);
    if (!result.ok) {
      request.log.warn({ databaseId: id, details: result.details }, '[DatabaseController] test-connection failed');
      return reply.status(503).send({ ...result, error: result.details });
    }
    return reply.send(result);
  });

  app.get('/databases/:id/download', { preHandler: [app.authenticate as any], config: { compress: false } }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const database = await databaseService.getDatabase(id);
      if (!database) return reply.status(404).send({ error: 'database not found' });

      assertDatabaseReadsAllowed(database);

      // A live SQLite/libSQL file is not safe to stream while the engine is
      // writing. Materialize a verified snapshot first, then stream that file.
      const snapshot = await getDatabaseExportService().createSqliteDownloadSnapshot(id);
      const safeName = String(database.name || 'database').replace(/[\\/:*?"<>|\r\n]/g, '-');
      const asciiName = `${safeName}.db`.replace(/[^\x20-\x7E]/g, '_');
      reply.header(
        'Content-Disposition',
        `attachment; filename="${asciiName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(`${safeName}.db`)}`,
      );
      reply.header('Content-Type', 'application/x-sqlite3');
      reply.header('Cache-Control', 'private, no-store, max-age=0');
      reply.header('X-Content-Type-Options', 'nosniff');

      let released = false;
      const cleanup = () => {
        if (released) return;
        released = true;
        void snapshot.cleanup();
      };

      let stream: fs.ReadStream;
      try {
        stream = fs.createReadStream(snapshot.filePath);
      } catch (error) {
        cleanup();
        throw error;
      }
      stream.once('close', cleanup);
      stream.once('error', cleanup);

      try {
        return await reply.send(stream);
      } catch (error) {
        stream.destroy();
        cleanup();
        throw error;
      }
    } catch (err: any) {
      if (reply.sent) return;
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to download database file',
        code: err?.code,
      });
    }
  });

  app.post('/databases/:id/convert-to-local', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const database = await databaseService.convertNamespaceDatabaseToLocal(id);
      return reply.send({ database: presentDatabase(database) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to convert database to local file' });
    }
  });

  app.post('/databases/:id/convert-to-runtime', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    const body = parseAndValidate(convertToRuntimeSchema, request.body || {}, 'convert to runtime');
    try {
      const result = await databaseService.convertLocalDatabaseToRuntime(id, body);
      return reply.send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to convert database to libSQL runtime' });
    }
  });

  // Preferred entry point for the panel. LIBSQL_CONVERSION_MODE decides
  // between the shared sqld namespace (no Docker) and a dedicated runtime.
  app.post('/databases/:id/convert-to-public', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    const body = parseAndValidate(convertToRuntimeSchema, request.body || {}, 'convert to public libSQL');
    try {
      const result = await databaseService.convertLocalDatabaseToPublic(id, body);
      return reply.send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to convert database to public libSQL' });
    }
  });

  app.post('/databases/:id/convert-to-namespace', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    const body = parseAndValidate(convertToRuntimeSchema, request.body || {}, 'convert to namespace');
    try {
      const result = await databaseService.convertLocalDatabaseToNamespace(id, body);
      return reply.send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({ error: err?.message || 'failed to convert database to sqld namespace' });
    }
  });

  app.post('/databases/:id/backup', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.write'))) return;
    const { id } = request.params as any;
    const body = parseAndValidate(backupDatabaseSchema, request.body, 'backup database');
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;
    try {
      const result = await databaseService.backupDatabase(id, { name: body.name });
      return reply.status(201).send({ database: presentDatabase(result.database), token: result.token });
    } catch (err: any) {
      return reply.status(500).send({ error: err?.message || 'failed to create backup' });
    }
  });

  // ---------------------------------------------------------------------------
  // Turso-compatible LibSQL Hrana Pipeline Endpoint (/v2/pipeline, /v1/pipeline)
  // Allows any external @libsql/client to connect via URL and Auth Token
  // ---------------------------------------------------------------------------
  function parseHranaValue(a: any): any {
    if (a === null || a === undefined) return null;
    if (typeof a !== 'object') return a;
    if (a.type === 'null') return null;
    if (a.type === 'integer') {
      const num = Number(a.value);
      return Number.isSafeInteger(num) ? num : a.value;
    }
    if (a.type === 'float') return Number(a.value);
    if (a.type === 'text') return String(a.value);
    if (a.type === 'blob') return Buffer.from(a.base64 || '', 'base64');
    if ('value' in a) return parseHranaValue(a.value);
    return a;
  }

  function evalBatchCond(cond: any, stepResults: any[], stepErrors: any[]): boolean {
    if (!cond) return true;
    if (cond.type === 'ok') {
      const stepIdx = cond.step;
      return stepResults[stepIdx] !== null && stepResults[stepIdx] !== undefined;
    }
    if (cond.type === 'error') {
      const stepIdx = cond.step;
      return stepErrors[stepIdx] !== null && stepErrors[stepIdx] !== undefined;
    }
    if (cond.type === 'not') {
      return !evalBatchCond(cond.cond, stepResults, stepErrors);
    }
    if (cond.type === 'and') {
      return (cond.conds || []).every((c: any) => evalBatchCond(c, stepResults, stepErrors));
    }
    if (cond.type === 'or') {
      return (cond.conds || []).some((c: any) => evalBatchCond(c, stepResults, stepErrors));
    }
    if (cond.type === 'is_autocommit') {
      return true;
    }
    return true;
  }

  async function executeHranaStmt(client: any, stmt: any, sqlMap?: Map<number, string>) {
    const sql = stmt?.sql || (stmt?.sql_id != null && sqlMap ? sqlMap.get(stmt.sql_id) : undefined);
    if (!sql) throw new Error('missing sql statement');

    let args: any = [];
    if (Array.isArray(stmt.named_args) && stmt.named_args.length > 0) {
      const named: Record<string, any> = {};
      const sqlNamedParams = new Set<string>();
      for (const match of sql.matchAll(/([:@$])([A-Za-z_][A-Za-z0-9_]*)/g)) {
        sqlNamedParams.add(`${match[1]}${match[2]}`);
      }

      for (const na of stmt.named_args) {
        if (!na || !na.name) continue;
        const value = parseHranaValue(na.value);
        const name = String(na.name);
        const baseName = name.replace(/^[:@$]/, '');
        const candidates = [name, `:${baseName}`, `@${baseName}`, `$${baseName}`];
        const bindingName = candidates.find((candidate) => sqlNamedParams.has(candidate)) || name;
        named[bindingName] = value;
      }
      args = named;
    } else if (Array.isArray(stmt.args)) {
      args = stmt.args.map(parseHranaValue);
    }

    if (client instanceof SqliteClient) {
      const isSelect = /^\s*(WITH\b[\s\S]*?\bSELECT|SELECT|PRAGMA|EXPLAIN)\b/i.test(sql);
      const isReturning = /\bRETURNING\b/i.test(sql);
      if (isSelect || isReturning) {
        const rows = await client.all(sql, args);
        const cols = rows.length > 0 ? Object.keys(rows[0] as object).map((k) => ({ name: k })) : [];
        const hranaRows = rows.map((row: any) => Object.values(row).map(formatHranaValue));
        return {
          cols,
          rows: hranaRows,
          affected_row_count: isReturning ? rows.length : 0,
          last_insert_rowid: null,
        };
      } else {
        const runRes = await client.run(sql, args);
        return {
          cols: [],
          rows: [],
          affected_row_count: runRes.changes || 0,
          last_insert_rowid: runRes.lastID != null ? String(runRes.lastID) : null,
        };
      }
    } else {
      const res = await (client as any).execute({ sql, args });
      const cols = (res.columns || []).map((col: string) => ({ name: col }));
      const hranaRows = (res.rows || []).map((row: any) => Object.values(row).map(formatHranaValue));
      return {
        cols,
        rows: hranaRows,
        affected_row_count: res.rowsAffected || 0,
        last_insert_rowid: res.lastInsertRowid != null ? String(res.lastInsertRowid) : null,
      };
    }
  }

  type PipelineBatonState = {
    client: SqliteClient;
    databaseId: string;
    lastUsed: number;
    transactionOpen: boolean;
    sqlMap: Map<number, string>;
  };

  const pipelineBatons = new Map<string, PipelineBatonState>();

  function getRequestSql(reqItem: any, sqlMap: Map<number, string>): string[] {
    const sqls: string[] = [];
    const add = (stmt: any) => {
      const sql = stmt?.sql || (stmt?.sql_id != null ? sqlMap.get(stmt.sql_id) : undefined);
      if (typeof sql === 'string' && sql.trim()) sqls.push(sql);
    };

    if (reqItem?.type === 'execute') add(reqItem.stmt);
    if (reqItem?.type === 'sequence') {
      const sql = reqItem.sql || (reqItem.sql_id != null ? sqlMap.get(reqItem.sql_id) : undefined);
      if (typeof sql === 'string' && sql.trim()) sqls.push(sql);
    }
    if (reqItem?.type === 'batch') {
      for (const step of reqItem.batch?.steps || []) add(step?.stmt);
    }

    return sqls;
  }

  function pipelineStartsTransaction(requests: any[], sqlMap: Map<number, string>) {
    return requests.some((item) => getRequestSql(item, sqlMap).some((sql) => /^\s*BEGIN(?:\s+TRANSACTION)?\b/i.test(sql)));
  }

  function pipelineEndsTransaction(requests: any[], sqlMap: Map<number, string>) {
    return requests.some((item) => getRequestSql(item, sqlMap).some((sql) => /^\s*(?:COMMIT|END|ROLLBACK)\b/i.test(sql)));
  }

  async function closeBatonState(state: PipelineBatonState) {
    try {
      if (state.transactionOpen) {
        await state.client.exec('ROLLBACK;');
      }
    } catch {}
    try {
      await state.client.close();
    } catch {}
  }

  function sweepPipelineBatons() {
    const now = Date.now();
    for (const [id, state] of pipelineBatons) {
      if (now - state.lastUsed <= 5 * 60_000) continue;
      pipelineBatons.delete(id);
      void closeBatonState(state);
    }
  }

  const handlePipeline = async (request: FastifyRequest, reply: FastifyReply) => {
    const params = (request.params || {}) as any;
    const query = (request.query || {}) as any;
    const targetIdentifier = params.id || query.databaseId || request.headers['x-database-id'];

    const authHeader = request.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      return reply.code(401).send({ error: 'unauthorized: missing database authorization token' });
    }

    let database: Database | null = null;
    if (targetIdentifier) {
      database = await AppDataSource.getRepository(Database).findOne({
        where: [{ id: targetIdentifier }, { subdomain: targetIdentifier }],
        relations: ['project'],
      });
    }

    // If identifier was not provided or not found, identify database by token
    if (!database) {
      try {
        const namespaceService = new LibsqlNamespaceService();
        const payload = namespaceService.verifyToken(token);
        if (payload && payload.ns) {
          database = await AppDataSource.getRepository(Database).findOne({
            where: { subdomain: payload.ns },
            relations: ['project'],
          });
        }
      } catch {}

      if (!database) {
        const allDbs = await AppDataSource.getRepository(Database).find({ relations: ['project'] });
        for (const db of allDbs) {
          if (db.encryptedToken) {
            try {
              if (decrypt(db.encryptedToken) === token) {
                database = db;
                break;
              }
            } catch {}
          }
        }
      }
    }

    if (!database) {
      return reply.code(404).send({ error: 'database not found' });
    }

    // Authenticate database token
    let tokenValid = false;
    if (database.encryptedToken) {
      try {
        const expectedToken = decrypt(database.encryptedToken);
        if (token === expectedToken) {
          tokenValid = true;
        }
      } catch {}
    }

    // Only the credential currently stored for this database is accepted.
    // Previously any namespace JWT signed by the shared sqld key was accepted
    // here, which meant rotating the panel token did not revoke old tokens.
    if (!tokenValid) {
      return reply.code(401).send({ error: 'unauthorized: invalid database token' });
    }

    const body = (request.body || {}) as { requests?: any[]; baton?: unknown };
    const requests = Array.isArray(body.requests) ? body.requests : [];
    const results: any[] = [];
    const requestedBaton = typeof body.baton === 'string' ? body.baton : undefined;

    sweepPipelineBatons();

    let batonState = requestedBaton ? pipelineBatons.get(requestedBaton) : undefined;
    if (requestedBaton && (!batonState || batonState.databaseId !== database.id)) {
      return reply.code(400).send({ error: 'invalid baton' });
    }

    const requestSqlMap = new Map<number, string>();
    for (const reqItem of requests) {
      if (reqItem.type === 'store_sql' && reqItem.sql_id != null && reqItem.sql) {
        requestSqlMap.set(reqItem.sql_id, reqItem.sql);
      }
    }

    // Preflight every statement before opening a dedicated baton or executing
    // the first statement. A mixed batch must be rejected as a whole, never
    // partially applied.
    const preflightSqlMap = batonState
      ? new Map<number, string>([...batonState.sqlMap, ...requestSqlMap])
      : requestSqlMap;
    try {
      for (const reqItem of requests) {
        for (const sql of getRequestSql(reqItem, preflightSqlMap)) {
          assertDatabaseSqlAllowed(database, sql);
        }
      }
    } catch (error: any) {
      if (error instanceof DatabaseProtectionError) {
        return reply.code(error.statusCode).send({
          error: error.message,
          code: error.code,
        });
      }
      throw error;
    }

    let client: any = ConnectionPool.getInstance().getClient(database);
    let responseBaton: string | null = requestedBaton ?? null;

    if (client instanceof SqliteClient) {
      if (batonState) {
        client = batonState.client;
        for (const [sqlId, sql] of requestSqlMap) {
          batonState.sqlMap.set(sqlId, sql);
        }
        batonState.lastUsed = Date.now();
      } else if (pipelineStartsTransaction(requests, requestSqlMap)) {
        const dedicatedClient = ConnectionPool.getInstance().createDedicatedSqliteClient(database);
        const batonId = crypto.randomUUID();
        batonState = {
          client: dedicatedClient,
          databaseId: database.id,
          lastUsed: Date.now(),
          transactionOpen: true,
          sqlMap: requestSqlMap,
        };
        pipelineBatons.set(batonId, batonState);
        client = dedicatedClient;
        responseBaton = batonId;
      }
    } else if (requestedBaton) {
      return reply.code(400).send({ error: 'baton transactions are only supported for local SQLite databases' });
    }

    const activeSqlMap = batonState ? batonState.sqlMap : requestSqlMap;

    for (const reqItem of requests) {
      if (reqItem.type === 'store_sql') {
        if (reqItem.sql_id != null && reqItem.sql) {
          activeSqlMap.set(reqItem.sql_id, reqItem.sql);
        }
        results.push({ type: 'ok', response: { type: 'store_sql' } });
      } else if (reqItem.type === 'close_sql') {
        if (reqItem.sql_id != null) {
          activeSqlMap.delete(reqItem.sql_id);
        }
        results.push({ type: 'ok', response: { type: 'close_sql' } });
      } else if (reqItem.type === 'execute') {
        const startedAt = Date.now();
        const sql = reqItem.stmt?.sql
          || (reqItem.stmt?.sql_id != null ? activeSqlMap.get(reqItem.stmt.sql_id) : '')
          || 'unknown';
        try {
          const stmtResult = await executeHranaStmt(client, reqItem.stmt, activeSqlMap);
          analyticsCollector.recordQuery({
            databaseId: database.id,
            projectId: database.project?.id,
            source: 'pipeline',
            sql,
            durationMs: Date.now() - startedAt,
            rowsRead: stmtResult.rows?.length || 0,
            rowsWritten: stmtResult.affected_row_count || 0,
            success: true,
          });
          results.push({
            type: 'ok',
            response: {
              type: 'execute',
              result: stmtResult,
            },
          });
        } catch (err: any) {
          analyticsCollector.recordQuery({
            databaseId: database.id,
            projectId: database.project?.id,
            source: 'pipeline',
            sql,
            durationMs: Date.now() - startedAt,
            success: false,
            errorCode: err?.code || 'SQLITE_ERROR',
          });
          results.push({
            type: 'error',
            error: {
              message: err?.message || 'execution error',
              code: 'SQLITE_ERROR',
            },
          });
        }
      } else if (reqItem.type === 'batch') {
        const stepResults: any[] = [];
        const stepErrors: any[] = [];
        const steps = reqItem.batch?.steps || [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          const shouldRun = evalBatchCond(step.condition, stepResults, stepErrors);
          if (!shouldRun) {
            stepResults.push(null);
            stepErrors.push(null);
            continue;
          }

          const startedAt = Date.now();
          const sql = step.stmt?.sql
            || (step.stmt?.sql_id != null ? activeSqlMap.get(step.stmt.sql_id) : '')
            || 'unknown';
          try {
            const stmtResult = await executeHranaStmt(client, step.stmt, activeSqlMap);
            analyticsCollector.recordQuery({
              databaseId: database.id,
              projectId: database.project?.id,
              source: 'pipeline',
              sql,
              durationMs: Date.now() - startedAt,
              rowsRead: stmtResult.rows?.length || 0,
              rowsWritten: stmtResult.affected_row_count || 0,
              success: true,
            });
            stepResults.push(stmtResult);
            stepErrors.push(null);
          } catch (err: any) {
            analyticsCollector.recordQuery({
              databaseId: database.id,
              projectId: database.project?.id,
              source: 'pipeline',
              sql,
              durationMs: Date.now() - startedAt,
              success: false,
              errorCode: err?.code || 'SQLITE_ERROR',
            });
            stepResults.push(null);
            stepErrors.push({
              message: err?.message || 'batch step error',
              code: 'SQLITE_ERROR',
            });
          }
        }
        results.push({
          type: 'ok',
          response: {
            type: 'batch',
            result: {
              step_results: stepResults,
              step_errors: stepErrors,
            },
          },
        });
      } else if (reqItem.type === 'sequence') {
        const sequenceSql = reqItem.sql || (reqItem.sql_id != null ? activeSqlMap.get(reqItem.sql_id) : undefined);
        const startedAt = Date.now();
        try {
          if (sequenceSql) {
            if (client instanceof SqliteClient) {
              await client.exec(sequenceSql);
            } else {
              await (client as any).execute(sequenceSql);
            }
          }
          if (sequenceSql) {
            analyticsCollector.recordQuery({
              databaseId: database.id,
              projectId: database.project?.id,
              source: 'pipeline',
              sql: sequenceSql,
              durationMs: Date.now() - startedAt,
              success: true,
            });
          }
          results.push({ type: 'ok', response: { type: 'sequence' } });
        } catch (err: any) {
          if (sequenceSql) {
            analyticsCollector.recordQuery({
              databaseId: database.id,
              projectId: database.project?.id,
              source: 'pipeline',
              sql: sequenceSql,
              durationMs: Date.now() - startedAt,
              success: false,
              errorCode: err?.code || 'SQLITE_ERROR',
            });
          }
          results.push({
            type: 'error',
            error: {
              message: err?.message || 'sequence error',
              code: 'SQLITE_ERROR',
            },
          });
        }
      } else if (reqItem.type === 'close') {
        results.push({ type: 'ok', response: { type: 'close' } });
      } else {
        results.push({ type: 'ok', response: { type: reqItem.type } });
      }
    }

    if (batonState) {
      batonState.lastUsed = Date.now();
      if (pipelineEndsTransaction(requests, activeSqlMap)) {
        batonState.transactionOpen = false;
      }

      if (requests.some((item: any) => item.type === 'close')) {
        if (responseBaton) {
          pipelineBatons.delete(responseBaton);
        }
        await closeBatonState(batonState);
        responseBaton = null;
      }
    }

    return reply.send({
      baton: responseBaton,
      base_url: null,
      results,
    });
  };

  const handleVersion = async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.code(200).send({ version: 2 });
  };

  app.post('/databases/:id/v2/pipeline', handlePipeline);
  app.post('/databases/:id/v1/pipeline', handlePipeline);
  app.post('/databases/:id/pipeline', handlePipeline);
  app.post('/databases/v2/pipeline', handlePipeline);
  app.post('/databases/v1/pipeline', handlePipeline);
  app.post('/databases/pipeline', handlePipeline);

  app.get('/databases/:id/v2', handleVersion);
  app.get('/databases/:id/v1', handleVersion);
  app.get('/databases/v2', handleVersion);
  app.get('/databases/v1', handleVersion);
}
