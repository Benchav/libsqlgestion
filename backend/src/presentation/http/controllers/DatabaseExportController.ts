import { Readable } from 'stream';
import fs from 'fs';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DatabaseExport } from '../../../domain/entities/DatabaseExport';
import { getDatabaseExportService } from '../../../application/exports/DatabaseExportService';
import { assertDatabaseReadsAllowed } from '../../../application/databases/database-protection';
import { ensureDatabaseAccess, ensurePermission } from '../guards';
import {
  createDatabaseExportSchema,
  databaseExportDownloadQuerySchema,
  parseAndValidate,
} from '../../../types/validations';

function presentExport(row: DatabaseExport) {
  const ready = row.status === 'ready';
  const isSqlite = row.format === 'sqlite';
  return {
    id: row.id,
    databaseId: row.databaseId,
    status: row.status,
    format: row.format,
    downloadFormats: ready
      ? (isSqlite ? ['db'] : ['sql', 'dump', 'manifest'])
      : [],
    phase: typeof row.metadata?.phase === 'string' ? row.metadata.phase : null,
    sourceBytes: row.sourceBytes,
    sqlBytes: row.sqlBytes,
    dumpBytes: row.dumpBytes,
    warnings: row.warnings || [],
    validation: row.metadata?.validation || null,
    sourceTables: row.metadata?.sourceTables || null,
    sourceRows: row.metadata?.sourceRows || null,
    errorMessage: row.errorMessage || null,
    expiresAt: row.expiresAt,
    finishedAt: row.finishedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export default async function databaseExportRoutes(app: FastifyInstance) {
  const exportService = getDatabaseExportService();

  app.get('/databases/:id/export-capabilities', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    try {
      reply.header('Cache-Control', 'no-store');
      return reply.send(await exportService.getCapabilities());
    } catch (error: any) {
      return reply.status(error?.statusCode || 500).send({
        error: error?.message || 'failed to read export capabilities',
      });
    }
  });

  app.get('/databases/:id/exports', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    try {
      const rows = await exportService.listExports(id, 20);
      reply.header('Cache-Control', 'no-store');
      return reply.send({ exports: rows.map(presentExport) });
    } catch (error: any) {
      return reply.status(error?.statusCode || 500).send({
        error: error?.message || 'failed to list exports',
      });
    }
  });

  app.post('/databases/:id/exports', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    try {
      assertDatabaseReadsAllowed(access);
      const body = parseAndValidate(createDatabaseExportSchema, request.body || {}, 'create export');
      const row = body.format === 'sqlite'
        ? await exportService.createSqliteDownloadJob(id, {
          actorId: (request as any).user?.sub,
          ipAddress: request.ip,
        })
        : await exportService.createExport(id, {
          actorId: (request as any).user?.sub,
          ipAddress: request.ip,
        });
      reply.header('Cache-Control', 'no-store');
      return reply.status(202).send({ export: presentExport(row) });
    } catch (error: any) {
      return reply.status(error?.statusCode || 500).send({
        error: error?.message || 'failed to start export',
      });
    }
  });

  app.get('/databases/:id/exports/:exportId', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id, exportId } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    try {
      const row = await exportService.getExport(id, exportId);
      reply.header('Cache-Control', 'no-store');
      return reply.send({ export: presentExport(row) });
    } catch (error: any) {
      return reply.status(error?.statusCode || 500).send({
        error: error?.message || 'failed to read export',
      });
    }
  });

  app.get('/databases/:id/exports/:exportId/download', { preHandler: [app.authenticate as any], config: { compress: false } }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await ensurePermission(request, reply, 'databases.read'))) return;
    const { id, exportId } = request.params as any;
    const access = await ensureDatabaseAccess(request, reply, id);
    if (!access) return;

    try {
      assertDatabaseReadsAllowed(access);
      const query = parseAndValidate(
        databaseExportDownloadQuerySchema,
        request.query || {},
        'export download',
      );

      if (query.format === 'db') {
        const download = await exportService.openSqliteDownload(id, exportId);
        const asciiName = download.fileName.replace(/[^\x20-\x7E]/g, '_');
        reply.header('Content-Type', 'application/x-sqlite3');
        reply.header(
          'Content-Disposition',
          `attachment; filename="${asciiName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(download.fileName)}`,
        );
        reply.header('Content-Length', String(download.sizeBytes));
        reply.header('Cache-Control', 'private, no-store, max-age=0');
        reply.header('X-Content-Type-Options', 'nosniff');
        const stream = fs.createReadStream(download.filePath);
        reply.raw.once('close', () => stream.destroy());
        return reply.send(stream);
      }

      const { response, fileName } = await exportService.openDownload(id, exportId, query.format);
      const contentType = query.format === 'sql'
        ? 'application/sql; charset=utf-8'
        : query.format === 'manifest'
          ? 'application/json; charset=utf-8'
          : 'application/octet-stream';

      reply.header('Content-Type', contentType);
      const asciiName = fileName.replace(/[^\x20-\x7E]/g, '_');
      reply.header(
        'Content-Disposition',
        `attachment; filename="${asciiName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      reply.header('Cache-Control', 'private, no-store, max-age=0');
      reply.header('X-Content-Type-Options', 'nosniff');

      const stream = Readable.fromWeb(response.body as any);
      reply.raw.once('close', () => stream.destroy());
      return reply.send(stream);
    } catch (error: any) {
      if (reply.sent) return;
      return reply.status(error?.statusCode || 500).send({
        error: error?.message || 'failed to download export',
      });
    }
  });
}
