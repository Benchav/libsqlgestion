import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ProjectService } from '../../../application/projects/ProjectService';
import { AppDataSource } from '../../../infrastructure/db/data-source';
import { User } from '../../../domain/entities/User';
import { ensureProjectAccess } from '../guards';
import { AuditService } from '../../../application/audit/AuditService';
import {
  addProjectMemberSchema,
  createProjectSchema,
  parseAndValidate,
  transferProjectOwnershipSchema,
  updateProjectMemberSchema,
} from '../../../types/validations';
import { presentDatabase, presentSafeProject } from '../database-presenter';
import {
  isGlobalAdminRoles,
  resolveProjectAccess,
} from '../../../application/auth/project-access';

function projectActor(request: FastifyRequest) {
  const user = (request as any).user;
  return {
    sub: user?.sub as string,
    roles: Array.isArray(user?.roles) ? (user.roles as string[]) : [],
  };
}

function withProjectAccess(project: any, actor: { sub?: string; roles?: string[] }) {
  if (!project) return project;
  const access = project.access || resolveProjectAccess(project, actor);
  return Object.assign(project, { access: access || null });
}

function presentProject(project: any) {
  const access = project?.access || null;
  const databases = Array.isArray(project?.databases)
    ? project.databases.map((database: any) => presentDatabase({ ...database, access }))
    : project?.databases;
  const databaseCount = typeof project?.databaseCount === 'number'
    ? project.databaseCount
    : Array.isArray(project?.databases)
      ? project.databases.length
      : 0;

  return {
    ...presentSafeProject(project),
    access,
    databaseCount,
    databases,
  };
}

export default async function projectRoutes(app: FastifyInstance) {
  const projectService = new ProjectService();
  const auditService = new AuditService();

  app.get('/projects', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const actor = projectActor(request);
    if (!actor.sub) return reply.status(401).send({ error: 'unauthorized' });
    const includeAll = isGlobalAdminRoles(actor.roles);
    const projects = await projectService.listProjects(actor.sub, includeAll);
    return reply.send({
      projects: projects.map((project) => presentProject(withProjectAccess(project, actor))),
    });
  });

  app.post('/projects', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = parseAndValidate(createProjectSchema, request.body, 'create project');
    const actor = projectActor(request);
    if (!actor.sub) return reply.status(401).send({ error: 'unauthorized' });

    const userRepo = AppDataSource.getRepository(User);
    const owner = await userRepo.findOneBy({ id: actor.sub });
    if (!owner) return reply.status(404).send({ error: 'owner not found' });

    const project = await projectService.createProject(owner, body.name);
    const presented = presentProject(withProjectAccess({
      ...project,
      owner,
      members: [{ user: owner, accessLevel: 'editor', isOwner: true }],
    }, actor));
    await auditService.record({
      action: 'project.create',
      resourceType: 'project',
      resourceId: project.id,
      actorId: actor.sub,
    });
    return reply.status(201).send({ project: presented });
  });

  app.get('/projects/:id', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'read');
    if (!access) return;
    const project = await projectService.getProject(id);
    if (!project) return reply.status(404).send({ error: 'project not found' });
    (project as any).access = (access as any).access;
    return reply.send({ project: presentProject(project) });
  });

  app.delete('/projects/:id', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'manage');
    if (!access) return;
    try {
      const result = await projectService.deleteProject(id);
      const actor = projectActor(request);
      await auditService.record({
        action: 'project.delete',
        resourceType: 'project',
        resourceId: id,
        actorId: actor.sub,
      });
      return reply.send(result);
    } catch (err: any) {
      return reply.status(err?.statusCode || 404).send({
        error: err.message,
        code: err?.code,
      });
    }
  });

  app.post('/projects/:id/members', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'manage');
    if (!access) return;
    const body = parseAndValidate(addProjectMemberSchema, request.body, 'add project member');
    try {
      const member = await projectService.addMember(id, body.email, body.accessLevel);
      const actor = projectActor(request);
      await auditService.record({
        action: 'project.member.add',
        resourceType: 'project',
        resourceId: id,
        actorId: actor.sub,
        ipAddress: request.ip,
        metadata: { email: body.email, accessLevel: body.accessLevel },
      });
      const project = await projectService.getProject(id);
      withProjectAccess(project, actor);
      return reply.status(201).send({ project: presentProject(project), memberId: member.id });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to add project member',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });

  app.patch('/projects/:id/members/:userId', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id, userId } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'manage');
    if (!access) return;
    const body = parseAndValidate(updateProjectMemberSchema, request.body, 'update project member');
    try {
      await projectService.updateMemberAccess(id, userId, body.accessLevel);
      const actor = projectActor(request);
      await auditService.record({
        action: 'project.member.update',
        resourceType: 'project',
        resourceId: id,
        actorId: actor.sub,
        ipAddress: request.ip,
        metadata: { userId, accessLevel: body.accessLevel },
      });
      const project = await projectService.getProject(id);
      withProjectAccess(project, actor);
      return reply.send({ project: presentProject(project) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to update project member',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });

  app.delete('/projects/:id/members/:userId', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id, userId } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'manage');
    if (!access) return;
    try {
      await projectService.removeMember(id, userId);
      const actor = projectActor(request);
      await auditService.record({
        action: 'project.member.remove',
        resourceType: 'project',
        resourceId: id,
        actorId: actor.sub,
        ipAddress: request.ip,
        metadata: { userId },
      });
      const project = await projectService.getProject(id);
      withProjectAccess(project, actor);
      return reply.send({ project: presentProject(project) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to remove project member',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });

  app.post('/projects/:id/transfer-ownership', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as any;
    const access = await ensureProjectAccess(request, reply, id, 'manage');
    if (!access) return;
    const body = parseAndValidate(transferProjectOwnershipSchema, request.body, 'transfer project ownership');
    try {
      const result = await projectService.transferOwnership(id, body.userId);
      const actor = projectActor(request);
      await auditService.record({
        action: 'project.transfer_ownership',
        resourceType: 'project',
        resourceId: id,
        actorId: actor.sub,
        ipAddress: request.ip,
        metadata: { previousOwnerId: result.previousOwnerId, newOwnerId: result.newOwnerId },
      });
      const project = await projectService.getProject(id);
      withProjectAccess(project, actor);
      return reply.send({ project: presentProject(project) });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        error: err?.message || 'failed to transfer project ownership',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });
}
