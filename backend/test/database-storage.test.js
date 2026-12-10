const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libsqlite-database-storage-test-'));
process.env.SQLITE_STORAGE_ROOT = path.join(tempDir, 'storage');
process.env.SQLD_DATA_DIR = path.join(tempDir, 'sqld');

const { resolveDatabaseStorage } = require('../dist/application/databases/database-storage');

function writeFile(filePath, bytes) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes));
}

test.describe('Database storage usage', () => {
  test.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('sums the main SQLite file and its WAL sidecars', async () => {
    const projectId = '11111111-1111-4111-8111-111111111111';
    const databaseId = '22222222-2222-4222-8222-222222222222';
    const filePath = path.join(
      process.env.SQLITE_STORAGE_ROOT,
      'projects',
      projectId,
      'databases',
      `${databaseId}.db`,
    );
    writeFile(filePath, 1000);
    writeFile(`${filePath}-wal`, 200);
    writeFile(`${filePath}-shm`, 50);

    const result = await resolveDatabaseStorage({
      id: databaseId,
      type: 'sqlite',
      project: { id: projectId },
      metadata: { runtime: { provider: 'local-file' } },
    });

    assert.equal(result.available, true);
    assert.equal(result.bytes, 1250);
    assert.ok(result.checkedAt);
  });

  test('uses metadata.runtime.databasePath for docker libSQL runtimes', async () => {
    const databaseId = '33333333-3333-4333-8333-333333333333';
    const filePath = path.join(
      process.env.SQLITE_STORAGE_ROOT,
      'projects',
      'runtime-project',
      'databases',
      databaseId,
      'dbs',
      'default',
      'data',
    );
    writeFile(filePath, 4096);
    writeFile(`${filePath}-wal`, 512);

    const result = await resolveDatabaseStorage({
      id: databaseId,
      type: 'libsql',
      project: { id: 'runtime-project' },
      metadata: {
        runtime: {
          provider: 'docker-libsql',
          databasePath: filePath,
        },
      },
    });

    assert.equal(result.available, true);
    assert.equal(result.bytes, 4608);
  });

  test('uses the sqld namespace path for namespace databases', async () => {
    const namespace = 'erp-test';
    const filePath = path.join(process.env.SQLD_DATA_DIR, 'data', 'dbs', namespace, 'data');
    writeFile(filePath, 2048);
    writeFile(`${filePath}-wal`, 128);

    const result = await resolveDatabaseStorage({
      id: '44444444-4444-4444-8444-444444444444',
      type: 'libsql',
      subdomain: namespace,
      project: { id: 'namespace-project' },
      metadata: {
        runtime: {
          provider: 'sqld-namespace',
          namespace,
        },
      },
    });

    assert.equal(result.available, true);
    assert.equal(result.bytes, 2176);
  });

  test('reports unavailable instead of a misleading zero when no file exists', async () => {
    const result = await resolveDatabaseStorage({
      id: '55555555-5555-4555-8555-555555555555',
      type: 'remote',
      url: 'libsql://external.example.com',
      project: { id: 'remote-project' },
      metadata: { runtime: { provider: 'remote' } },
    });

    assert.equal(result.available, false);
    assert.equal(result.bytes, 0);
    assert.ok(result.checkedAt);
  });
});
