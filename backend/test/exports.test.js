const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libsqlite-exports-test-'));
const testDbPath = path.join(tempDir, 'control.db');
const storageRoot = path.join(tempDir, 'storage');
const exportRoot = path.join(tempDir, 'exports');

process.env.DATABASE_FILE = testDbPath;
process.env.SQLITE_STORAGE_ROOT = storageRoot;
process.env.POSTGRES_EXPORT_ENABLED = 'false';
process.env.POSTGRES_EXPORT_STAGING_DIR = exportRoot;
process.env.POSTGRES_EXPORT_WORKER_URL = 'http://127.0.0.1:1';
process.env.POSTGRES_EXPORT_WORKER_TOKEN = 'x'.repeat(32);
process.env.SQLITE_DOWNLOAD_RETENTION_MINUTES = '60';
process.env.MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.DOCKER_SOCKET_PATH = path.join(tempDir, 'missing-docker.sock');
process.env.LIBSQL_REQUIRE_PRIMARY = 'false';
process.env.LIBSQL_ALLOW_LOCAL_FILE = 'true';
process.env.LIBSQL_ADMIN_URL = '';
process.env.LIBSQL_ENABLE_NAMESPACES = 'false';
process.env.LIBSQL_NAMESPACE_IMPORTS = 'false';
process.env.LIBSQL_IMPORT_RUNTIME = 'false';
process.env.SNAPSHOTS_ENABLED = 'true';
process.env.SNAPSHOT_MIN_FREE_BYTES = '1048576';

const { AppDataSource } = require('../dist/infrastructure/db/data-source');
const { bootstrapSecurityCatalog } = require('../dist/application/auth/auth.bootstrap');
const { buildServer } = require('../dist/server');
const { DatabaseService } = require('../dist/application/databases/DatabaseService');
const { SnapshotService } = require('../dist/application/snapshots/SnapshotService');
const { DatabaseExportService, resetDatabaseExportServiceForTests } = require('../dist/application/exports/DatabaseExportService');
const { SqliteClient } = require('../dist/infrastructure/sqlite/SqliteClient');
const { User } = require('../dist/domain/entities/User');

const STUB_JOB_ID = '11111111-1111-4111-8111-111111111111';
const STUB_TOKEN = 't'.repeat(40);

function startStubWorker() {
  const state = {
    uploadedBytes: 0,
    uploadedSha: '',
    token: '',
    downloads: 0,
    holdJob: false,
    released: false,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const auth = req.headers['x-export-token'];
    if (url.pathname !== '/health' && auth !== STUB_TOKEN) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, pgloader: true, version: 'test' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/jobs') {
      state.token = String(auth || '');
      state.uploadedSha = String(req.headers['x-export-sha256'] || '');
      req.on('data', (chunk) => {
        state.uploadedBytes += chunk.length;
      });
      req.on('end', () => {
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jobId: STUB_JOB_ID, status: 'queued', bytes: state.uploadedBytes }));
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === `/jobs/${STUB_JOB_ID}`) {
      if (state.holdJob && !state.released) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jobId: STUB_JOB_ID,
          status: 'converting',
          phase: 'loading data with pgloader',
          sourceTables: 1,
          sourceRows: 2,
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jobId: STUB_JOB_ID,
        status: 'ready',
        phase: 'ready',
        sourceTables: 1,
        sourceRows: 2,
        sqlBytes: 120,
        dumpBytes: 220,
        warnings: [
          { code: 'unsupported-view', message: 'view was not exported', object: 'v_items' },
        ],
        validation: {
          sourceIntegrity: 'ok',
          tables: true,
          rowCounts: true,
          sequences: true,
          plainRestore: true,
          customRestore: true,
        },
        files: { sql: 'items.postgres.sql', dump: 'items.postgres.dump', manifest: 'items.postgres.manifest.json' },
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === `/jobs/${STUB_JOB_ID}/download`) {
      state.downloads += 1;
      const format = url.searchParams.get('format');
      const body = format === 'dump' ? 'PGDMP' : 'SELECT 1;\n';
      res.writeHead(200, {
        'content-type': format === 'dump' ? 'application/octet-stream' : 'application/sql',
        'content-length': String(Buffer.byteLength(body)),
      });
      res.end(body);
      return;
    }
    if (req.method === 'DELETE' && url.pathname === `/jobs/${STUB_JOB_ID}`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        state,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

function exportConfig(workerUrl = 'http://127.0.0.1:1') {
  return {
    enabled: true,
    workerUrl,
    workerToken: STUB_TOKEN,
    stagingDir: exportRoot,
    retentionHours: 1,
    sqliteDownloadRetentionMinutes: 60,
    sqliteDownloadJobTimeoutMs: 30_000,
    maxSourceBytes: 10 * 1024 * 1024,
    pollIntervalMs: 50,
    jobTimeoutMs: 10_000,
    healthCacheMs: 1000,
  };
}

async function waitForExport(app, databaseId, exportId, cookie) {
  const deadline = Date.now() + 8000;
  let current;
  while (Date.now() < deadline) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/databases/${databaseId}/exports/${exportId}`,
      headers: { cookie },
    });
    assert.equal(res.statusCode, 200);
    current = JSON.parse(res.payload).export;
    if (['ready', 'failed', 'expired'].includes(current.status)) return current;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return current;
}

test.describe('Database downloads and PostgreSQL exports', () => {
  let app;
  let databaseService;
  let apiDatabaseId;
  let apiDatabaseName;
  let cookieHeader;
  let csrfToken;
  let userId;
  let stub;

  test.before(async () => {
    await AppDataSource.initialize();
    await AppDataSource.runMigrations();
    await bootstrapSecurityCatalog();
    databaseService = new DatabaseService();
    app = buildServer();

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'exports-admin@example.com', password: 'Password123!' },
    });
    assert.equal(regRes.statusCode, 200);

    const setCookies = regRes.headers['set-cookie'];
    const cookies = {};
    for (const item of Array.isArray(setCookies) ? setCookies : [setCookies]) {
      const parts = item.split(';')[0].split('=');
      if (parts.length === 2) cookies[parts[0].trim()] = parts[1].trim();
    }
    csrfToken = cookies['libsqlite.csrfToken.v2'] || cookies['libsqlite.csrfToken'];
    cookieHeader = `libsqlite.accessToken=${cookies['libsqlite.accessToken']}; libsqlite.csrfToken.v2=${csrfToken}`;

    const user = await AppDataSource.getRepository(User).findOneBy({ email: 'exports-admin@example.com' });
    userId = user.id;

    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie: cookieHeader, 'x-csrf-token-v2': csrfToken },
      payload: { name: 'Exports Project' },
    });
    assert.equal(projectRes.statusCode, 201);
    const projectId = JSON.parse(projectRes.payload).project.id;

    const dbRes = await app.inject({
      method: 'POST',
      url: '/api/v1/databases',
      headers: { cookie: cookieHeader, 'x-csrf-token-v2': csrfToken },
      payload: { projectId, name: 'exports-db', type: 'sqlite' },
    });
    assert.equal(dbRes.statusCode, 201);
    const db = JSON.parse(dbRes.payload).database;
    apiDatabaseId = db.id;
    apiDatabaseName = db.name;

    const filePath = await databaseService.getDatabaseFilePath(apiDatabaseId);
    const client = new SqliteClient(filePath);
    await client.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO items (name) VALUES ('alpha'), ('beta');
    `);
    await client.close();
  });

  test.after(async () => {
    if (stub?.server) await new Promise((resolve) => stub.server.close(resolve));
    if (app) await app.close();
    resetDatabaseExportServiceForTests();
    await AppDataSource.destroy();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('reports PostgreSQL export as disabled by default', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/databases/${apiDatabaseId}/export-capabilities`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(res.statusCode, 200);
    const payload = JSON.parse(res.payload);
    assert.equal(payload.sqlite.enabled, true);
    assert.equal(payload.sqlite.consistentSnapshot, true);
    assert.equal(payload.sqlite.asynchronous, true);
    assert.equal(payload.postgresql.enabled, false);
    assert.match(payload.postgresql.reason, /POSTGRES_EXPORT_ENABLED=false/);
  });

  test('refuses to start a PostgreSQL export when the feature is disabled', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/databases/${apiDatabaseId}/exports`,
      headers: { cookie: cookieHeader, 'x-csrf-token-v2': csrfToken },
      payload: { format: 'postgresql' },
    });
    assert.equal(res.statusCode, 503);
    assert.match(JSON.parse(res.payload).error, /disabled/i);
  });

  test('legacy synchronous download endpoint no longer blocks the request', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/databases/${apiDatabaseId}/download`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(res.statusCode, 202);
    assert.equal(JSON.parse(res.payload).code, 'ASYNC_DOWNLOAD_REQUIRED');
  });

  test('prepares and downloads a consistent SQLite snapshot asynchronously', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/v1/databases/${apiDatabaseId}/exports`,
      headers: { cookie: cookieHeader, 'x-csrf-token-v2': csrfToken },
      payload: { format: 'sqlite' },
    });
    assert.equal(createRes.statusCode, 202);
    const created = JSON.parse(createRes.payload).export;
    assert.equal(created.format, 'sqlite');
    assert.ok(['queued', 'preparing', 'ready'].includes(created.status));

    const current = await waitForExport(app, apiDatabaseId, created.id, cookieHeader);
    assert.equal(current.status, 'ready', current.errorMessage || '');
    assert.equal(current.format, 'sqlite');
    assert.equal(current.phase, 'ready');
    assert.deepEqual(current.downloadFormats, ['db']);
    assert.equal(current.sourceBytes > 0, true);

    const downloadRes = await app.inject({
      method: 'GET',
      url: `/api/v1/databases/${apiDatabaseId}/exports/${created.id}/download?format=db`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(downloadRes.statusCode, 200);
    assert.match(String(downloadRes.headers['content-type']), /sqlite3/);
    assert.match(String(downloadRes.headers['content-disposition']), /exports-db\.db/);
    assert.equal(downloadRes.rawPayload.subarray(0, 16).toString('utf8'), 'SQLite format 3\u0000');

    const downloaded = path.join(tempDir, 'downloaded-async.db');
    fs.writeFileSync(downloaded, downloadRes.rawPayload);
    const client = new SqliteClient(downloaded);
    const rows = await client.all('SELECT name FROM items ORDER BY name');
    await client.close();
    assert.deepEqual(rows.map((row) => row.name), ['alpha', 'beta']);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/databases/${apiDatabaseId}/exports`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(listRes.statusCode, 200);
    assert.ok(JSON.parse(listRes.payload).exports.some((entry) => entry.id === created.id));
  });

  test('creates a disposable export snapshot with phase callbacks', async () => {
    const service = new SnapshotService();
    const phases = [];
    const snapshot = await service.createExportSnapshot(apiDatabaseId, exportRoot, {
      onPhase: (phase) => { phases.push(phase); },
    });
    assert.ok(snapshot.filePath.endsWith('.db'));
    assert.equal(snapshot.checksumSha256.length, 64);
    assert.equal(snapshot.sizeBytes > 0, true);
    assert.ok(phases.includes('snapshot'));

    const client = new SqliteClient(snapshot.filePath);
    const count = await client.all('SELECT COUNT(*) AS count FROM items');
    await client.close();
    assert.equal(Number(count[0].count), 2);

    await fs.promises.rm(snapshot.filePath, { force: true });
    await fs.promises.rm(`${snapshot.filePath}-wal`, { force: true });
    await fs.promises.rm(`${snapshot.filePath}-shm`, { force: true });
  });

  test('runs the background PostgreSQL export against a worker and exposes its download', async () => {
    stub = await startStubWorker();
    const service = new DatabaseExportService(exportConfig(stub.url));
    try {
      const capabilities = await service.getCapabilities();
      assert.equal(capabilities.postgresql.enabled, true);
      assert.equal(capabilities.postgresql.available, true);

      const created = await service.createExport(apiDatabaseId, { actorId: userId });
      assert.equal(created.status, 'queued');

      let current = created;
      const deadline = Date.now() + 8000;
      while (!['ready', 'failed'].includes(current.status) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        current = await service.getExport(apiDatabaseId, created.id);
      }
      assert.equal(current.status, 'ready', current.errorMessage || '');
      assert.equal(current.warnings.length, 1);
      assert.equal(current.warnings[0].code, 'unsupported-view');
      assert.equal(current.metadata.sourceTables, 1);
      assert.equal(current.metadata.sourceRows, 2);
      assert.equal(current.sqlBytes, 120);
      assert.equal(stub.state.token, STUB_TOKEN);
      assert.equal(stub.state.uploadedBytes > 0, true);
      assert.match(stub.state.uploadedSha, /^[0-9a-f]{64}$/);

      const download = await service.openDownload(apiDatabaseId, created.id, 'sql');
      assert.equal(download.fileName, `${apiDatabaseName}.postgres.sql`);
      assert.match(await download.response.text(), /SELECT 1/);
      assert.equal(stub.state.downloads, 1);
    } finally {
      service.stop();
    }
  });

  test('allows a SQLite download while a PostgreSQL export is active', async () => {
    stub = stub || await startStubWorker();
    stub.state.holdJob = true;
    stub.state.released = false;
    const service = new DatabaseExportService(exportConfig(stub.url));

    try {
      const postgres = await service.createExport(apiDatabaseId, { actorId: userId });
      const deadline = Date.now() + 8000;
      let currentPostgres = postgres;
      while (Date.now() < deadline) {
        currentPostgres = await service.getExport(apiDatabaseId, postgres.id);
        if (currentPostgres.status === 'converting'
          || ['ready', 'failed'].includes(currentPostgres.status)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(currentPostgres.status, 'converting', currentPostgres.errorMessage || '');

      const sqlite = await service.createSqliteDownloadJob(apiDatabaseId, { actorId: userId });
      const sqliteCurrent = await waitForExport(app, apiDatabaseId, sqlite.id, cookieHeader);
      assert.equal(sqliteCurrent.status, 'ready', sqliteCurrent.errorMessage || '');
      assert.equal(sqliteCurrent.format, 'sqlite');

      // Starting SQLite must not cancel, fail, or restart the PostgreSQL lane.
      const postgresStillRunning = await service.getExport(apiDatabaseId, postgres.id);
      assert.equal(postgresStillRunning.status, 'converting');

      stub.state.released = true;
      const postgresDone = await waitForExport(app, apiDatabaseId, postgres.id, cookieHeader);
      assert.equal(postgresDone.status, 'ready', postgresDone.errorMessage || '');
      assert.equal(postgresDone.format, 'postgresql');
    } finally {
      stub.state.released = true;
      stub.state.holdJob = false;
      service.stop();
    }
  });

  test('fails a stalled SQLite preparation instead of leaving it preparing forever', async () => {
    const service = new DatabaseExportService({
      ...exportConfig('http://127.0.0.1:1'),
      enabled: false,
      sqliteDownloadJobTimeoutMs: 150,
    });
    const originalCreateSnapshot = service.snapshotService.createExportSnapshot;
    const latePath = path.join(exportRoot, 'late-prepared.db');
    let resolveLate;
    const late = new Promise((resolve) => { resolveLate = resolve; });

    service.snapshotService.createExportSnapshot = async () => {
      await late;
      fs.writeFileSync(latePath, 'late');
      return {
        filePath: latePath,
        fileName: 'late-prepared.db',
        sizeBytes: 4,
        checksumSha256: 'a'.repeat(64),
        metadata: { format: 'sqlite' },
      };
    };

    try {
      const created = await service.createSqliteDownloadJob(apiDatabaseId, { actorId: userId });
      const deadline = Date.now() + 4000;
      let current = created;
      while (Date.now() < deadline) {
        current = await service.getExport(apiDatabaseId, created.id);
        if (current.status === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(current.status, 'failed');
      assert.match(current.errorMessage, /timed out/i);

      // A late completion must not resurrect the failed row or leak its file.
      resolveLate();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const after = await service.getExport(apiDatabaseId, created.id);
      assert.equal(after.status, 'failed');
      assert.equal(fs.existsSync(latePath), false);
    } finally {
      resolveLate();
      service.snapshotService.createExportSnapshot = originalCreateSnapshot;
      service.stop();
      fs.rmSync(latePath, { force: true });
    }
  });

  test('rejects a second active export for the same database', async () => {
    stub = stub || await startStubWorker();
    const service = new DatabaseExportService(exportConfig(stub.url));
    const first = await service.createExport(apiDatabaseId, { actorId: userId });
    await assert.rejects(
      () => service.createExport(apiDatabaseId, { actorId: userId }),
      /already running/i,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const current = await service.getExport(apiDatabaseId, first.id);
    assert.ok(['ready', 'failed', 'converting', 'validating'].includes(current.status));
    service.stop();
  });
});
