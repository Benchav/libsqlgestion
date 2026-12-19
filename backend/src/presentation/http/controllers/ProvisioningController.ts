import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ProvisioningService } from '../../../application/provisioning/ProvisioningService';
import { ensureProjectAccess } from '../guards';
import { presentDatabase } from '../database-presenter';

export default async function provisioningRoutes(app: FastifyInstance) {
  const provisioningService = new ProvisioningService();

  app.post('/provisioning/sqlite', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as any;
    if (!body.projectId || !body.name) return reply.status(400).send({ error: 'projectId and name required' });
    const access = await ensureProjectAccess(request, reply, body.projectId, 'write');
    if (!access) return;
    try {
      const result = await provisioningService.provisionSqlite(body.projectId, body.name, body.subdomain);
      return reply.status(201).send({ ...result, database: presentDatabase(result.database) });
    } catch (err: any) {
      return reply.status(500).send({ error: err?.message || 'failed to provision sqlite database' });
    }
  });

  app.post('/provisioning/libsql', { preHandler: [app.authenticate as any] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as any;
    if (!body.projectId || !body.name || !body.url || !body.token) return reply.status(400).send({ error: 'projectId, name, url and token required' });
    const access = await ensureProjectAccess(request, reply, body.projectId, 'write');
    if (!access) return;
    try {
      const result = await provisioningService.provisionLibsql(body.projectId, body);
      return reply.status(201).send({ ...result, database: presentDatabase(result.database) });
    } catch (err: any) {
      return reply.status(500).send({ error: err?.message || 'failed to provision libsql database' });
    }
  });
}
