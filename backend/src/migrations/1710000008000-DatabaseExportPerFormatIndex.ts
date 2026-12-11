import { MigrationInterface, QueryRunner } from 'typeorm';

const ACTIVE_STATUSES_SQL = "('queued', 'preparing', 'uploading', 'converting', 'validating')";

/**
 * SQLite downloads and PostgreSQL exports are independent lanes. The original
 * partial index allowed only one active export per database, which meant a
 * long PostgreSQL conversion could reject a SQLite download before it even
 * started. Keep one active job per database *and format* instead.
 */
export class DatabaseExportPerFormatIndex1710000008000 implements MigrationInterface {
  name = 'DatabaseExportPerFormatIndex1710000008000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_database_exports_one_active"');

    // A previous process crash could theoretically leave more than one active
    // row for the same format. Keep the newest one and retire the rest before
    // creating the unique index.
    await queryRunner.query(`
      UPDATE "database_exports"
      SET "status" = 'failed',
          "errorMessage" = COALESCE(
            "errorMessage",
            'superseded by a newer active export'
          ),
          "finishedAt" = COALESCE("finishedAt", CURRENT_TIMESTAMP),
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "status" IN ${ACTIVE_STATUSES_SQL}
        AND "id" NOT IN (
          SELECT "id" FROM (
            SELECT "id",
                   ROW_NUMBER() OVER (
                     PARTITION BY "databaseId", "format"
                     ORDER BY "createdAt" DESC, "id" DESC
                   ) AS "rowNumber"
            FROM "database_exports"
            WHERE "status" IN ${ACTIVE_STATUSES_SQL}
          )
          WHERE "rowNumber" = 1
        )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_database_exports_one_active_format"
      ON "database_exports" ("databaseId", "format")
      WHERE "status" IN ${ACTIVE_STATUSES_SQL}
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_database_exports_one_active_format"');

    // The old schema could only represent one active export per database. If
    // both lanes are currently active, retire the older one so the rollback
    // cannot fail on a unique constraint.
    await queryRunner.query(`
      UPDATE "database_exports"
      SET "status" = 'failed',
          "errorMessage" = COALESCE(
            "errorMessage",
            'cancelled while rolling back the per-format export index'
          ),
          "finishedAt" = COALESCE("finishedAt", CURRENT_TIMESTAMP),
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "status" IN ${ACTIVE_STATUSES_SQL}
        AND "id" NOT IN (
          SELECT "id" FROM (
            SELECT "id",
                   ROW_NUMBER() OVER (
                     PARTITION BY "databaseId"
                     ORDER BY "createdAt" DESC, "id" DESC
                   ) AS "rowNumber"
            FROM "database_exports"
            WHERE "status" IN ${ACTIVE_STATUSES_SQL}
          )
          WHERE "rowNumber" = 1
        )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_database_exports_one_active"
      ON "database_exports" ("databaseId")
      WHERE "status" IN ${ACTIVE_STATUSES_SQL}
    `);
  }
}
