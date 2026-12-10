import fs from 'fs';
import { Readable } from 'stream';
import { getPostgresExportConfig, PostgresExportConfig } from './export-config';

export type WorkerJobStatus = 'queued' | 'converting' | 'validating' | 'ready' | 'failed';

export type WorkerWarning = {
  code: string;
  message: string;
  object?: string;
};

export type WorkerJob = {
  jobId: string;
  databaseId?: string;
  name?: string;
  status: WorkerJobStatus;
  phase?: string;
  createdAt?: string;
  startedAt?: string;
  finishedAt?: string;
  sourceBytes?: number;
  sourceSha256?: string;
  sourceTables?: number;
  sourceRows?: number;
  sqlBytes?: number;
  dumpBytes?: number;
  validation?: Record<string, unknown>;
  warnings?: WorkerWarning[];
  files?: Record<string, string>;
  error?: string;
};

export class ExportWorkerError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'ExportWorkerError';
    this.statusCode = statusCode;
  }
}

const WORKER_JOB_ID = /^[0-9a-f-]{36}$/i;

export class PostgresExportWorkerClient {
  constructor(private readonly config: PostgresExportConfig = getPostgresExportConfig()) {}

  private get baseUrl() {
    return this.config.workerUrl.replace(/\/+$/, '');
  }

  private async fetchWithTimeout(
    pathname: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await fetch(`${this.baseUrl}${pathname}`, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'x-export-token': this.config.workerToken,
          ...(init.headers || {}),
        },
      });
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new ExportWorkerError(`export worker request timed out after ${timeoutMs}ms`, 504);
      }
      throw new ExportWorkerError(`export worker is unreachable: ${error?.message || error}`, 502);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readJson(response: Response): Promise<any> {
    const text = await response.text().catch(() => '');
    let payload: any = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { error: text.slice(0, 500) };
      }
    }
    if (!response.ok) {
      const message = typeof payload?.error === 'string'
        ? payload.error
        : `export worker returned HTTP ${response.status}`;
      throw new ExportWorkerError(message.slice(0, 4000), response.status === 401 ? 502 : response.status);
    }
    return payload;
  }

  async health(timeoutMs = 3000): Promise<{ ok: boolean; pgloader: boolean; version?: string }> {
    const response = await this.fetchWithTimeout('/health', { method: 'GET' }, timeoutMs);
    const payload = await this.readJson(response);
    return {
      ok: payload?.ok === true,
      pgloader: payload?.pgloader === true,
      version: typeof payload?.version === 'string' ? payload.version : undefined,
    };
  }

  async createJob(
    sourcePath: string,
    options: { databaseId: string; name: string; sha256: string; bytes: number },
  ): Promise<WorkerJob> {
    const stat = await fs.promises.stat(sourcePath);
    if (stat.size !== options.bytes) {
      throw new ExportWorkerError('source snapshot changed while preparing the export', 409);
    }
    const body = Readable.toWeb(fs.createReadStream(sourcePath)) as unknown as BodyInit;
    const response = await this.fetchWithTimeout(
      '/jobs',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/vnd.sqlite3',
          'content-length': String(stat.size),
          'x-export-database-id': options.databaseId,
          'x-export-database-name': options.name,
          'x-export-sha256': options.sha256,
        },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' },
      this.config.jobTimeoutMs,
    );
    return await this.readJson(response) as WorkerJob;
  }

  async getJob(jobId: string, timeoutMs = 15_000): Promise<WorkerJob> {
    if (!WORKER_JOB_ID.test(jobId)) {
      throw new ExportWorkerError('invalid export worker job id', 500);
    }
    const response = await this.fetchWithTimeout(`/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, timeoutMs);
    return await this.readJson(response) as WorkerJob;
  }

  async deleteJob(jobId: string, timeoutMs = 10_000): Promise<void> {
    if (!WORKER_JOB_ID.test(jobId)) return;
    const response = await this.fetchWithTimeout(`/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' }, timeoutMs);
    if (response.status === 404) return;
    await this.readJson(response);
  }

  async download(jobId: string, format: 'sql' | 'dump' | 'manifest', timeoutMs = 30_000): Promise<Response> {
    if (!WORKER_JOB_ID.test(jobId)) {
      throw new ExportWorkerError('invalid export worker job id', 500);
    }
    if (!['sql', 'dump', 'manifest'].includes(format)) {
      throw new ExportWorkerError('unsupported export format', 422);
    }
    const response = await this.fetchWithTimeout(
      `/jobs/${encodeURIComponent(jobId)}/download?format=${encodeURIComponent(format)}`,
      { method: 'GET' },
      timeoutMs,
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new ExportWorkerError(
        text.slice(0, 1000) || `export worker returned HTTP ${response.status}`,
        response.status === 404 ? 404 : 502,
      );
    }
    if (!response.body) {
      throw new ExportWorkerError('export worker returned an empty download', 502);
    }
    return response;
  }
}
