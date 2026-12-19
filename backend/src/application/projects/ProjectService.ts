import fs from 'fs';
import path from 'path';
import { AppDataSource } from '../../infrastructure/db/data-source';
import { Project } from '../../domain/entities/Project';
import { User } from '../../domain/entities/User';
import { ProjectMember } from '../../domain/entities/ProjectMember';
import { Database } from '../../domain/entities/Database';
import { SqliteStorageService } from '../../infrastructure/storage/SqliteStorageService';
import { DatabaseService } from '../databases/DatabaseService';
import { ProjectMemberAccessLevel } from '../auth/project-access';

function projectServiceError(statusCode: number, message: string, code?: string) {
  const error: any = new Error(message);
  error.statusCode = statusCode;
  if (code) error.code = code;
  return error;
}

export class ProjectService {
  private projectRepo = AppDataSource.getRepository(Project);
  private memberRepo = AppDataSource.getRepository(ProjectMember);
  private databaseRepo = AppDataSource.getRepository(Database);
  private userRepo = AppDataSource.getRepository(User);

  async createProject(owner: User, name: string) {
    const project = await this.projectRepo.save(this.projectRepo.create({ name, owner }));
    await this.memberRepo.save(this.memberRepo.create({ project, user: owner, accessLevel: 'editor' }));
    return Object.assign(project, { databaseCount: 0 });
  }

  async listProjects(userId?: string, includeAll = false) {
    const query = this.projectRepo
      .createQueryBuilder('project')
      .leftJoinAndSelect('project.owner', 'owner')
      .leftJoinAndSelect('project.members', 'members')
      .leftJoinAndSelect('members.user', 'membersUser');

    if (userId && !includeAll) {
      query
        .leftJoin('project.members', 'accessMember')
        .leftJoin('accessMember.user', 'accessUser')
        .where('owner.id = :userId OR accessUser.id = :userId', { userId });
    }

    const projects = await query.getMany();
    return this.attachDatabaseCounts(projects);
  }

  private async attachDatabaseCounts(projects: Project[]) {
    if (projects.length === 0) return projects;

    const rows = await this.databaseRepo
      .createQueryBuilder('database')
      .leftJoin('database.project', 'project')
      .select('project.id', 'projectId')
      .addSelect('COUNT(database.id)', 'count')
      .where('project.id IN (:...projectIds)', { projectIds: projects.map((project) => project.id) })
      .groupBy('project.id')
      .getRawMany<{ projectId: string; count: string | number }>();

    const counts = new Map(rows.map((row) => [row.projectId, Number(row.count) || 0]));
    return projects.map((project) => Object.assign(project, {
      databaseCount: counts.get(project.id) || 0,
    }));
  }

  async getProject(id: string) {
    return this.projectRepo.findOne({ where: { id }, relations: ['owner', 'members', 'members.user', 'databases'] });
  }

  private async getProjectWithMembers(id: string) {
    const project = await this.projectRepo.findOne({
      where: { id },
      relations: ['owner', 'members', 'members.user'],
    });
    if (!project) throw projectServiceError(404, 'project not found');
    return project;
  }

  async addMember(projectId: string, email: string, accessLevel: ProjectMemberAccessLevel) {
    const project = await this.getProjectWithMembers(projectId);
    const normalizedEmail = email.trim();
    const user = await this.userRepo.findOneBy({ email: normalizedEmail });
    if (!user) {
      throw projectServiceError(
        404,
        `No account exists for ${normalizedEmail}. Create it in User Management first.`,
        'USER_NOT_FOUND',
      );
    }
    if (!user.active) {
      throw projectServiceError(
        409,
        'The selected user is inactive. Activate the account before adding it to a project.',
        'USER_INACTIVE',
      );
    }
    if (project.owner?.id === user.id) {
      throw projectServiceError(409, 'The project owner is already a member.', 'USER_IS_OWNER');
    }

    const existing = await this.memberRepo.findOne({
      where: { project: { id: projectId }, user: { id: user.id } },
    });
    if (existing) {
      throw projectServiceError(409, 'This user is already a member of the project.', 'USER_ALREADY_MEMBER');
    }

    const member = await this.memberRepo.save(this.memberRepo.create({
      project,
      user,
      accessLevel,
    }));
    return Object.assign(member, { project, user });
  }

  async updateMemberAccess(projectId: string, userId: string, accessLevel: ProjectMemberAccessLevel) {
    const project = await this.getProjectWithMembers(projectId);
    if (project.owner?.id === userId) {
      throw projectServiceError(
        409,
        'The project owner always has full access and cannot be changed here.',
        'OWNER_ACCESS_IMMUTABLE',
      );
    }

    const member = await this.memberRepo.findOne({
      where: { project: { id: projectId }, user: { id: userId } },
      relations: ['user', 'project'],
    });
    if (!member) throw projectServiceError(404, 'project member not found', 'MEMBER_NOT_FOUND');

    member.accessLevel = accessLevel;
    const saved = await this.memberRepo.save(member);
    return Object.assign(saved, { project, user: member.user });
  }

  async removeMember(projectId: string, userId: string) {
    const project = await this.getProjectWithMembers(projectId);
    if (project.owner?.id === userId) {
      throw projectServiceError(
        409,
        'The project owner cannot be removed. Transfer ownership first.',
        'OWNER_CANNOT_BE_REMOVED',
      );
    }

    const member = await this.memberRepo.findOne({
      where: { project: { id: projectId }, user: { id: userId } },
    });
    if (!member) throw projectServiceError(404, 'project member not found', 'MEMBER_NOT_FOUND');

    await this.memberRepo.remove(member);
    return { ok: true, userId };
  }

  async transferOwnership(projectId: string, targetUserId: string) {
    return AppDataSource.transaction(async (manager) => {
      const projectRepo = manager.getRepository(Project);
      const memberRepo = manager.getRepository(ProjectMember);
      const userRepo = manager.getRepository(User);

      const project = await projectRepo.findOne({
        where: { id: projectId },
        relations: ['owner', 'members', 'members.user'],
      });
      if (!project) throw projectServiceError(404, 'project not found');
      if (project.owner?.id === targetUserId) {
        throw projectServiceError(409, 'That user already owns this project.', 'ALREADY_OWNER');
      }

      const targetMembership = project.members?.find((member) => member.user?.id === targetUserId);
      if (!targetMembership) {
        throw projectServiceError(
          409,
          'The new owner must already be a member of the project.',
          'TARGET_NOT_MEMBER',
        );
      }

      const targetUser = await userRepo.findOneBy({ id: targetUserId });
      if (!targetUser) throw projectServiceError(404, 'user not found');
      if (!targetUser.active) {
        throw projectServiceError(
          409,
          'The selected user is inactive. Activate the account before transferring ownership.',
          'USER_INACTIVE',
        );
      }

      const previousOwner = project.owner;
      if (previousOwner) {
        const previousOwnerMembership = project.members?.find((member) => member.user?.id === previousOwner.id);
        if (previousOwnerMembership) {
          previousOwnerMembership.accessLevel = 'editor';
          await memberRepo.save(previousOwnerMembership);
        } else {
          await memberRepo.save(memberRepo.create({
            project,
            user: previousOwner,
            accessLevel: 'editor',
          }));
        }
      }

      project.owner = targetUser;
      await projectRepo.save(project);

      return {
        projectId,
        previousOwnerId: previousOwner?.id || null,
        newOwnerId: targetUser.id,
      };
    });
  }

  async deleteProject(id: string) {
    const project = await this.projectRepo.findOneByOrFail({ id });

    // The databases FK uses ON DELETE CASCADE. Without this preflight, deleting
    // a project would silently remove protected database rows and leave their
    // runtimes/files orphaned.
    const protectedDatabases = await this.databaseRepo.find({
      where: { project: { id }, deleteProtection: true },
    });
    if (protectedDatabases.length > 0) {
      const names = protectedDatabases.map((database) => database.name).join(', ');
      const error: any = new Error(
        `Delete Protection is enabled for: ${names}. Disable it before deleting this project.`,
      );
      error.statusCode = 409;
      error.code = 'DATABASE_DELETE_PROTECTED';
      throw error;
    }

    // Delete each database through the normal service so runtimes, namespace
    // files, local files and snapshots are cleaned up. The previous cascade
    // removed only the control-plane rows and left those resources orphaned.
    const databases = await this.databaseRepo.find({ where: { project: { id } } });
    const databaseService = new DatabaseService();
    for (const database of databases) {
      await databaseService.deleteDatabase(database.id);
    }

    await this.projectRepo.remove(project);

    const storageService = new SqliteStorageService();
    await fs.promises.rm(
      path.join(storageService.snapshotRootDirectory(), id),
      { recursive: true, force: true },
    ).catch(() => undefined);

    return { ok: true };
  }
}
