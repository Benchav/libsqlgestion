const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');

const { DatabaseExportPerFormatIndex1710000008000 } = require(
  '../dist/migrations/1710000008000-DatabaseExportPerFormatIndex',
);

const ACTIVE_SQL = "('queued', 'preparing', 'uploading', 'converting', 'validating')";

async function createDataSource() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'libsqlite-export-index-'));
  const dataSource = new DataSource({
    type: 'sqlite',
    database: path.join(directory, 'control.db'),
    entities: [],
    migrations: [],
    synchronize: false,
    logging: false,
  });
  await dataSource.initialize();
  await dataSource.query(`
    CREATE TABLE "database_exports" (
      "id" varchar PRIMARY KEY NOT NULL,
      "databaseId" varchar NOT NULL,
      "format" varchar NOT NULL,
      "status" varchar NOT NULL,
      "errorMessage" varchar,
      "finishedAt" datetime,
      "createdAt" datetime NOT NULL,
      "updatedAt" datetime NOT NULL
    )
  `);
  return { dataSource, directory };
}

async function withRunner(dataSource, callback) {
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    return await callback(runner);
  } finally {
    await runner.release();
  }
}

async function insertExport(dataSource, values) {
  await dataSource.query(
    `INSERT INTO "database_exports"
      ("id", "databaseId", "format", "status", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      values.id,
      values.databaseId,
      values.format,
      values.status,
      values.createdAt || '2026-12-11 10:00:00',
      values.updatedAt || '2026-12-11 10:00:00',
    ],
  );
}

async function activeRows(dataSource) {
  return dataSource.query(
    `SELECT "id", "databaseId", "format", "status"
       FROM "database_exports"
      WHERE "status" IN ${ACTIVE_SQL}
      ORDER BY "id"`,
  );
}

async function indexNames(dataSource) {
  const rows = await dataSource.query('PRAGMA index_list("database_exports")');
  return rows.map((row) => row.name);
}

test.describe('database export per-format index migration', () => {
  test('upgrades from the old per-database index without breaking PostgreSQL', async () => {
    const { dataSource, directory } = await createDataSource();
    try {
      await dataSource.query(`
        CREATE UNIQUE INDEX "IDX_database_exports_one_active"
        ON "database_exports" ("databaseId")
        WHERE "status" IN ${ACTIVE_SQL}
      `);
      await insertExport(dataSource, {
        id: 'pg-1',
        databaseId: 'db-1',
        format: 'postgresql',
        status: 'converting',
      });

      const migration = new DatabaseExportPerFormatIndex1710000008000();
      await withRunner(dataSource, (runner) => migration.up(runner));

      const indexes = await indexNames(dataSource);
      assert.equal(indexes.includes('IDX_database_exports_one_active'), false);
      assert.equal(indexes.includes('IDX_database_exports_one_active_format'), true);

      // The whole point: a SQLite download can exist beside the PostgreSQL job.
      await insertExport(dataSource, {
        id: 'sqlite-1',
        databaseId: 'db-1',
        format: 'sqlite',
        status: 'preparing',
      });
      assert.deepEqual(
        (await activeRows(dataSource)).map((row) => row.id),
        ['pg-1', 'sqlite-1'],
      );

      // A second active job of the same format is still rejected.
      await assert.rejects(() => insertExport(dataSource, {
        id: 'pg-2',
        databaseId: 'db-1',
        format: 'postgresql',
        status: 'preparing',
      }), /UNIQUE|constraint/i);
    } finally {
      await dataSource.destroy();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('retires duplicate active rows before creating the unique index', async () => {
    const { dataSource, directory } = await createDataSource();
    try {
      await insertExport(dataSource, {
        id: 'pg-old',
        databaseId: 'db-1',
        format: 'postgresql',
        status: 'converting',
        createdAt: '2026-12-11 09:00:00',
      });
      await insertExport(dataSource, {
        id: 'pg-new',
        databaseId: 'db-1',
        format: 'postgresql',
        status: 'preparing',
        createdAt: '2026-12-11 11:00:00',
      });
      await insertExport(dataSource, {
        id: 'sqlite-old',
        databaseId: 'db-1',
        format: 'sqlite',
        status: 'preparing',
        createdAt: '2026-12-11 08:00:00',
      });
      await insertExport(dataSource, {
        id: 'sqlite-new',
        databaseId: 'db-1',
        format: 'sqlite',
        status: 'preparing',
        createdAt: '2026-12-11 12:00:00',
      });

      const migration = new DatabaseExportPerFormatIndex1710000008000();
      await withRunner(dataSource, (runner) => migration.up(runner));

      assert.deepEqual(
        (await activeRows(dataSource)).map((row) => row.id),
        ['pg-new', 'sqlite-new'],
      );
      const retired = await dataSource.query(
        `SELECT "id" FROM "database_exports" WHERE "status" = 'failed' ORDER BY "id"`,
      );
      assert.deepEqual(retired.map((row) => row.id), ['pg-old', 'sqlite-old']);
    } finally {
      await dataSource.destroy();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('down restores the old index and leaves only one active job per database', async () => {
    const { dataSource, directory } = await createDataSource();
    try {
      const migration = new DatabaseExportPerFormatIndex1710000008000();
      await withRunner(dataSource, (runner) => migration.up(runner));
      await insertExport(dataSource, {
        id: 'pg-1',
        databaseId: 'db-1',
        format: 'postgresql',
        status: 'converting',
        createdAt: '2026-12-11 09:00:00',
      });
      await insertExport(dataSource, {
        id: 'sqlite-1',
        databaseId: 'db-1',
        format: 'sqlite',
        status: 'preparing',
        createdAt: '2026-12-11 10:00:00',
      });

      await withRunner(dataSource, (runner) => migration.down(runner));

      const indexes = await indexNames(dataSource);
      assert.equal(indexes.includes('IDX_database_exports_one_active_format'), false);
      assert.equal(indexes.includes('IDX_database_exports_one_active'), true);
      assert.deepEqual(
        (await activeRows(dataSource)).map((row) => row.id),
        ['sqlite-1'],
      );
    } finally {
      await dataSource.destroy();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
