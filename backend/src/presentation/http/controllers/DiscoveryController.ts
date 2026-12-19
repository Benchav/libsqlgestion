import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DiscoveryService } from '../../../application/databases/DiscoveryService';
import { ensureProjectAccess } from '../guards';

export default async function discoveryRoutes(app: FastifyInstance) {
  const discoveryService = new DiscoveryService();

  app.post('/discovery/sqlite/scan', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as any;
    if (!body.projectId) return reply.status(400).send({ error: 'projectId required' });
    const access = await ensureProjectAccess(request, reply, body.projectId, 'write');
    if (!access) return;
    const result = await discoveryService.scanMountedDirectory(body.projectId, body.rootPath, Boolean(body.adopt));
    return reply.send(result);
  });

  app.post('/discovery/sqlite/adopt', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as any;
    if (!body.projectId || !body.rootPath) return reply.status(400).send({ error: 'projectId and rootPath required' });
    const access = await ensureProjectAccess(request, reply, body.projectId, 'write');
    if (!access) return;
    const result = await discoveryService.scanMountedDirectory(body.projectId, body.rootPath, true);
    return reply.send(result);
  });
}
