import { MigrationInterface, QueryRunner } from 'typeorm';

export class DatabaseExportFiles1710000007000 implements MigrationInterface {
  name = 'DatabaseExportFiles1710000007000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const columns: Array<{ name: string }> = await queryRunner.query(
      'PRAGMA table_info("database_exports")',
    );
    const existing = new Set(columns.map((column) => column.name));

    if (!existing.has('filePath')) {
      await queryRunner.query('ALTER TABLE "database_exports" ADD COLUMN "filePath" varchar');
    }
    if (!existing.has('fileName')) {
      await queryRunner.query('ALTER TABLE "database_exports" ADD COLUMN "fileName" varchar');
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const columns: Array<{ name: string }> = await queryRunner.query(
      'PRAGMA table_info("database_exports")',
    );
    const existing = new Set(columns.map((column) => column.name));

    if (existing.has('fileName')) {
      await queryRunner.query('ALTER TABLE "database_exports" DROP COLUMN "fileName"');
    }
    if (existing.has('filePath')) {
      await queryRunner.query('ALTER TABLE "database_exports" DROP COLUMN "filePath"');
    }
  }
}
