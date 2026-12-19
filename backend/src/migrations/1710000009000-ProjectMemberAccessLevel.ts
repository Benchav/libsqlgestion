import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectMemberAccessLevel1710000009000 implements MigrationInterface {
  name = 'ProjectMemberAccessLevel1710000009000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('PRAGMA foreign_keys = ON');
    const columns = await queryRunner.query('PRAGMA table_info("project_members")') as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'accessLevel')) {
      await queryRunner.query(
        'ALTER TABLE "project_members" ADD COLUMN "accessLevel" varchar NOT NULL DEFAULT (\'editor\')',
      );

      // Preserve the access existing members had through the old global
      // database permissions. Owners stay editors (ownership is implicit), and
      // members without the global write permission become viewers instead of
      // silently gaining write access.
      await queryRunner.query(`
        UPDATE "project_members"
        SET "accessLevel" = 'viewer'
        WHERE "projectId" NOT IN (
            SELECT "id" FROM "projects" WHERE "ownerId" = "project_members"."userId"
          )
          AND "userId" NOT IN (
            SELECT DISTINCT ur."userId"
            FROM "user_roles" ur
            JOIN "role_permissions" rp ON rp."rolesId" = ur."roleId"
            JOIN "permissions" p ON p."id" = rp."permissionsId"
            WHERE p."code" = 'databases.write'
          )
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const columns = await queryRunner.query('PRAGMA table_info("project_members")') as Array<{ name: string }>;
    if (columns.some((column) => column.name === 'accessLevel')) {
      await queryRunner.query('ALTER TABLE "project_members" DROP COLUMN "accessLevel"');
    }
  }
}
