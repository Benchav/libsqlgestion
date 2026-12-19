import { FastifyReply, FastifyRequest } from 'fastify';
import { getUserRoles, userHasPermission } from '../../application/auth/authorization';
import {
  hasRequiredProjectAccess,
  ProjectAccess,
  resolveProjectAccess,
} from '../../application/auth/project-access';
import { AppDataSource } from '../../infrastructure/db/data-source';
import { Project } from '../../domain/entities/Project';
import { Database } from '../../domain/entities/Database';

export type ProjectAccessRequirement = 'read' | 'write' | 'manage';

async function resolveRequestActor(request: FastifyRequest) {
  const user = (request as any).user;
  if (!user?.sub) return null;
  const roles = Array.isArray(user.roles) ? user.roles : await getUserRoles(user.sub);
  return { sub: user.sub as string, roles: roles as string[] };
}

function denyInsufficientAccess(reply: FastifyReply, required: ProjectAccessRequirement) {
  reply.code(403).send({
    error: 'forbidden',
    code: 'INSUFFICIENT_PROJECT_ACCESS',
    required,
  });
  return null;
}

export async function ensurePermission(request: FastifyRequest, reply: FastifyReply, permission: string) {
  const user = (request as any).user;
  if (!user?.sub) {
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }

  const allowed = await userHasPermission(user.sub, permission);
  if (!allowed) {
    reply.code(403).send({ error: 'forbidden' });
    return false;
  }

  return true;
}

/**
 * Loads a project and attaches the caller's effective access as `access`.
 * Owners and global admins can manage; editors can read/write; viewers can
 * only read. Global `readonly`/`operator` roles do not grant project data
 * access by themselves.
 */
export async function ensureProjectAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  required: ProjectAccessRequirement = 'read',
) {
  const actor = await resolveRequestActor(request);
  if (!actor) {
    reply.code(401).send({ error: 'unauthorized' });
    return null;
  }

  const project = await AppDataSource.getRepository(Project).findOne({
    where: { id: projectId },
    relations: ['owner', 'members', 'members.user'],
  });

  if (!project) {
    reply.code(404).send({ error: 'project not found' });
    return null;
  }

  const access = resolveProjectAccess(project, actor);
  if (!access) {
    reply.code(403).send({ error: 'forbidden' });
    return null;
  }
  if (!hasRequiredProjectAccess(access, required)) {
    return denyInsufficientAccess(reply, required);
  }

  return Object.assign(project, { access });
}

/**
 * Resolves database access through its project's ownership/membership.
 * The returned database carries the caller's effective `access`.
 */
export async function ensureDatabaseAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  databaseId: string,
  required: ProjectAccessRequirement = 'read',
) {
  const actor = await resolveRequestActor(request);
  if (!actor) {
    reply.code(401).send({ error: 'unauthorized' });
    return null;
  }

  const database = await AppDataSource.getRepository(Database).findOne({
    where: { id: databaseId },
    relations: ['project', 'project.owner', 'project.members', 'project.members.user'],
  });

  if (!database) {
    reply.code(404).send({ error: 'database not found' });
    return null;
  }

  const access = resolveProjectAccess(database.project, actor);
  if (!access) {
    reply.code(403).send({ error: 'forbidden' });
    return null;
  }
  if (!hasRequiredProjectAccess(access, required)) {
    return denyInsufficientAccess(reply, required);
  }

  if (database.project) {
    Object.assign(database.project, { access });
  }
  return Object.assign(database, { access }) as typeof database & { access: ProjectAccess };
}
