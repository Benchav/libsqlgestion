const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libsqlite-user-delete-'));
process.env.DATABASE_FILE = path.join(tempDir, 'control.db');
process.env.SQLITE_STORAGE_ROOT = path.join(tempDir, 'storage');
process.env.MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.ALLOW_PUBLIC_REGISTRATION = 'false';
process.env.LIBSQL_ADMIN_URL = '';
process.env.LIBSQL_ENABLE_NAMESPACES = 'false';

const { AppDataSource } = require('../dist/infrastructure/db/data-source');
const { bootstrapSecurityCatalog } = require('../dist/application/auth/auth.bootstrap');
const { buildServer } = require('../dist/server');
const { User } = require('../dist/domain/entities/User');
const { Role } = require('../dist/domain/entities/Role');
const { UserRole } = require('../dist/domain/entities/UserRole');
const { Project } = require('../dist/domain/entities/Project');
const { Session } = require('../dist/domain/entities/Session');
const { AuditLog } = require('../dist/domain/entities/AuditLog');

function parseCookies(response) {
  const result = {};
  const setCookies = response.headers['set-cookie'];
  for (const item of Array.isArray(setCookies) ? setCookies : [setCookies]) {
    if (!item) continue;
    const [pair] = item.split(';');
    const [key, value] = pair.split('=');
    if (key && value) result[key.trim()] = value.trim();
  }
  return result;
}

function headersFor(cookies) {
  const csrf = cookies['libsqlite.csrfToken.v2'] || cookies['libsqlite.csrfToken'];
  return {
    cookie: `libsqlite.accessToken=${cookies['libsqlite.accessToken']}; libsqlite.csrfToken.v2=${csrf}`,
    'x-csrf-token-v2': csrf,
  };
}

test.describe('User deletion', () => {
  let app;
  let rootCookies;
  let rootUser;
  let adminCookies;
  let superadminTargetId;
  let normalUserId;
  let normalUserCookies;

  async function login(email, password) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    assert.equal(response.statusCode, 200, response.payload);
    return parseCookies(response);
  }

  test.before(async () => {
    await AppDataSource.initialize();
    await AppDataSource.runMigrations();
    await bootstrapSecurityCatalog();
    app = buildServer();

    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'root@test.test', password: 'RootPass123!' },
    });
    assert.equal(register.statusCode, 200, register.payload);
    rootCookies = parseCookies(register);

    const userRepo = AppDataSource.getRepository(User);
    const roleRepo = AppDataSource.getRepository(Role);
    const userRoleRepo = AppDataSource.getRepository(UserRole);
    rootUser = await userRepo.findOneByOrFail({ email: 'root@test.test' });
    const superadminRole = await roleRepo.findOneByOrFail({ name: 'superadmin' });
    const existingSuper = await userRoleRepo.findOne({
      where: { user: { id: rootUser.id }, role: { id: superadminRole.id } },
    });
    if (!existingSuper) {
      await userRoleRepo.save(userRoleRepo.create({ user: rootUser, role: superadminRole }));
    }

    const createUser = async (email, roleName) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: headersFor(rootCookies),
        payload: { email, password: 'UserPass123!', roleName },
      });
      assert.equal(response.statusCode, 201, response.payload);
      return JSON.parse(response.payload).user;
    };

    await createUser('admin@test.test', 'admin');
    const superTarget = await createUser('super-target@test.test', 'superadmin');
    superadminTargetId = superTarget.id;
    const normal = await createUser('normal@test.test', 'readonly');
    normalUserId = normal.id;
    adminCookies = await login('admin@test.test', 'UserPass123!');
    normalUserCookies = await login('normal@test.test', 'UserPass123!');
  });

  test.after(async () => {
    if (app) await app.close();
    await AppDataSource.destroy();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('blocks self-deletion and superadmin deletion by an admin', async () => {
    const selfDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${rootUser.id}`,
      headers: headersFor(rootCookies),
    });
    assert.equal(selfDelete.statusCode, 409, selfDelete.payload);

    const adminSelfDelete = await app.inject({
      method: 'DELETE',
      url: '/api/v1/users/' + (await AppDataSource.getRepository(User).findOneByOrFail({ email: 'admin@test.test' })).id,
      headers: headersFor(adminCookies),
    });
    assert.equal(adminSelfDelete.statusCode, 409, adminSelfDelete.payload);

    const adminDeletesSuper = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${superadminTargetId}`,
      headers: headersFor(adminCookies),
    });
    assert.equal(adminDeletesSuper.statusCode, 403, adminDeletesSuper.payload);

    const stillThere = await AppDataSource.getRepository(User).findOneBy({ id: superadminTargetId });
    assert.ok(stillThere);

    const rootDeletesSuper = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${superadminTargetId}`,
      headers: headersFor(rootCookies),
    });
    assert.equal(rootDeletesSuper.statusCode, 200, rootDeletesSuper.payload);
    assert.equal(await AppDataSource.getRepository(User).findOneBy({ id: superadminTargetId }), null);
  });

  test('deletes a normal user, revokes sessions, removes roles/memberships, and preserves audit history', async () => {
    const ownerProject = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: headersFor(rootCookies),
      payload: { name: 'Deletion Project' },
    });
    assert.equal(ownerProject.statusCode, 201, ownerProject.payload);
    const projectId = JSON.parse(ownerProject.payload).project.id;

    const addMember = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/members`,
      headers: headersFor(rootCookies),
      payload: { email: 'normal@test.test', accessLevel: 'editor' },
    });
    assert.equal(addMember.statusCode, 201, addMember.payload);

    const forbiddenDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${rootUser.id}`,
      headers: headersFor(normalUserCookies),
    });
    assert.equal(forbiddenDelete.statusCode, 403, forbiddenDelete.payload);

    const deleteNormal = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${normalUserId}`,
      headers: headersFor(rootCookies),
    });
    assert.equal(deleteNormal.statusCode, 200, deleteNormal.payload);

    assert.equal(await AppDataSource.getRepository(User).findOneBy({ id: normalUserId }), null);
    assert.equal(await AppDataSource.getRepository(UserRole).findOne({ where: { user: { id: normalUserId } } }), null);
    assert.equal(await AppDataSource.getRepository(Session).findOne({ where: { user: { id: normalUserId } } }), null);

    const meAfterDelete = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: headersFor(normalUserCookies),
    });
    assert.equal(meAfterDelete.statusCode, 401, meAfterDelete.payload);

    const relogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'normal@test.test', password: 'UserPass123!' },
    });
    assert.equal(relogin.statusCode, 401, relogin.payload);

    const projectAfterDelete = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}`,
      headers: headersFor(rootCookies),
    });
    assert.equal(projectAfterDelete.statusCode, 200, projectAfterDelete.payload);
    const members = JSON.parse(projectAfterDelete.payload).project.members || [];
    assert.equal(members.some((member) => member.user?.id === normalUserId), false);

    const deleteAudit = await AppDataSource.getRepository(AuditLog).findOne({
      where: { action: 'user.delete', resourceId: normalUserId },
    });
    assert.ok(deleteAudit);
  });

  test('refuses to delete a user who owns projects and leaves all data untouched', async () => {
    const createOwner = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: headersFor(rootCookies),
      payload: { email: 'project-owner@test.test', password: 'OwnerPass123!', roleName: 'operator' },
    });
    assert.equal(createOwner.statusCode, 201, createOwner.payload);
    const ownerId = JSON.parse(createOwner.payload).user.id;
    const ownerCookies = await login('project-owner@test.test', 'OwnerPass123!');

    const ownedProject = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: headersFor(ownerCookies),
      payload: { name: 'Owner Project' },
    });
    assert.equal(ownedProject.statusCode, 201, ownedProject.payload);
    const ownedProjectId = JSON.parse(ownedProject.payload).project.id;

    const blocked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${ownerId}`,
      headers: headersFor(rootCookies),
    });
    assert.equal(blocked.statusCode, 409, blocked.payload);
    const blockedBody = JSON.parse(blocked.payload);
    assert.equal(blockedBody.code, 'USER_OWNS_PROJECTS');
    assert.equal(blockedBody.ownedProjectCount, 1);

    assert.ok(await AppDataSource.getRepository(User).findOneBy({ id: ownerId }));
    assert.ok(await AppDataSource.getRepository(Project).findOneBy({ id: ownedProjectId }));
  });
});
