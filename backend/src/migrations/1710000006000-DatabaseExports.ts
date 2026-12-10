import { MigrationInterface, QueryRunner } from 'typeorm';

export class DatabaseExports1710000006000 implements MigrationInterface {
  name = 'DatabaseExports1710000006000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('PRAGMA foreign_keys = ON');

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "database_exports" (
        "id" varchar PRIMARY KEY NOT NULL,
        "databaseId" varchar NOT NULL,
        "projectId" varchar NOT NULL,
        "status" varchar NOT NULL DEFAULT ('queued'),
        "format" varchar NOT NULL DEFAULT ('postgresql'),
        "workerJobId" varchar,
        "sourceBytes" integer NOT NULL DEFAULT (0),
        "sourceSha256" varchar,
        "sqlBytes" integer NOT NULL DEFAULT (0),
        "dumpBytes" integer NOT NULL DEFAULT (0),
        "errorMessage" varchar,
        "warnings" text,
        "metadata" text,
        "expiresAt" datetime NOT NULL,
        "finishedAt" datetime,
        "createdBy" varchar,
        "createdAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        "updatedAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        CONSTRAINT "FK_database_exports_database" FOREIGN KEY ("databaseId")
          REFERENCES "databases" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )
    `);

    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_database_exports_database_created" ON "database_exports" ("databaseId", "createdAt")',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_database_exports_status" ON "database_exports" ("status")',
    );
    await queryRunner.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS "IDX_database_exports_one_active" ON "database_exports" ("databaseId") ' +
      "WHERE \"status\" IN ('queued', 'preparing', 'uploading', 'converting', 'validating')",
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_database_exports_one_active"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_database_exports_status"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_database_exports_database_created"');
    await queryRunner.query('DROP TABLE IF EXISTS "database_exports"');
  }
}
