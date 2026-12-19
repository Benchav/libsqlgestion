const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libsqlite-project-sharing-'));
process.env.DATABASE_FILE = path.join(tempDir, 'control.db');
process.env.SQLITE_STORAGE_ROOT = path.join(tempDir, 'storage');
process.env.MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.ALLOW_PUBLIC_REGISTRATION = 'false';
process.env.LIBSQL_ADMIN_URL = '';
process.env.LIBSQL_ENABLE_NAMESPACES = 'false';
process.env.LIBSQL_NAMESPACE_IMPORTS = 'false';
process.env.LIBSQL_IMPORT_RUNTIME = 'false';
process.env.DOCKER_SOCKET_PATH = path.join(tempDir, 'no-docker.sock');

const { AppDataSource } = require('../dist/infrastructure/db/data-source');
const { ConnectionPool } = require('../dist/infrastructure/db/ConnectionPool');
const { bootstrapSecurityCatalog } = require('../dist/application/auth/auth.bootstrap');
const { SqliteClient } = require('../dist/infrastructure/sqlite/SqliteClient');
const { buildServer } = require('../dist/server');
const { Project } = require('../dist/domain/entities/Project');
const { Database } = require('../dist/domain/entities/Database');
const { User } = require('../dist/domain/entities/User');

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

test.describe('Project sharing and project-scoped access', () => {
  let app;
  let fixturePath;
  let projectId;
  let databaseId;
  let root;
  let owner;
  let editor;
  let viewer;
  let outsider;
  let rootHeaders;
  let ownerHeaders;
  let editorHeaders;
  let viewerHeaders;
  let outsiderHeaders;

  async function login(email, password) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    assert.equal(response.statusCode, 200, response.payload);
    return parseCookies(response);
  }

  function request(cookies, method, url, payload) {
    return app.inject({
      method,
      url,
      headers: headersFor(cookies),
      ...(payload !== undefined ? { payload } : {}),
    });
  }

  function json(response) {
    return JSON.parse(response.payload);
  }

  test.before(async () => {
    await AppDataSource.initialize();
    await AppDataSource.runMigrations();
    await bootstrapSecurityCatalog();

    const fixtureDir = path.join(tempDir, 'fixtures');
    fs.mkdirSync(fixtureDir, { recursive: true });
    fixturePath = path.join(fixtureDir, 'shared.db');
    const fixture = new SqliteClient(fixturePath);
    await fixture.execAtomic(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO items (name) VALUES ('first item');
    `);
    await fixture.close();

    app = buildServer();

    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'root@test.test', password: 'RootPass123!' },
    });
    assert.equal(register.statusCode, 200, register.payload);
    rootHeaders = parseCookies(register);
    const rootRow = await AppDataSource.getRepository(User).findOneByOrFail({ email: 'root@test.test' });
    root = { id: rootRow.id, email: rootRow.email };

    const createUser = async (email, roleName) => {
      const response = await request(rootHeaders, 'POST', '/api/v1/users', {
        email,
        password: 'MemberPass123!',
        roleName,
      });
      assert.equal(response.statusCode, 201, response.payload);
      return json(response).user;
    };

    // Global roles deliberately contrast with project roles below:
    // owner/editor are globally "readonly" and viewer is globally "operator".
    owner = await createUser('owner@test.test', 'readonly');
    editor = await createUser('editor@test.test', 'readonly');
    viewer = await createUser('viewer@test.test', 'operator');
    outsider = await createUser('outsider@test.test', 'operator');
    ownerHeaders = await login('owner@test.test', 'MemberPass123!');
    editorHeaders = await login('editor@test.test', 'MemberPass123!');
    viewerHeaders = await login('viewer@test.test', 'MemberPass123!');
    outsiderHeaders = await login('outsider@test.test', 'MemberPass123!');

    const createdProject = await request(ownerHeaders, 'POST', '/api/v1/projects', { name: 'Shared Project' });
    assert.equal(createdProject.statusCode, 201, createdProject.payload);
    const project = json(createdProject).project;
    projectId = project.id;
    assert.equal(project.access.level, 'owner');
    assert.equal(project.access.canWrite, true);
    assert.equal(project.access.canManage, true);

    const imported = await request(ownerHeaders, 'POST', '/api/v1/databases/import-sqlite', {
      projectId,
      name: 'shared-db',
      sourcePath: fixturePath,
    });
    assert.equal(imported.statusCode, 201, imported.payload);
    const importedBody = json(imported);
    databaseId = importedBody.database.id;
    assert.equal(importedBody.database.access.level, 'owner');
    assert.equal(importedBody.database.access.canWrite, true);
  });

  test.after(async () => {
    await ConnectionPool.getInstance().shutdown();
    if (app) await app.close();
    await AppDataSource.destroy();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('personal projects and databases are isolated by default, while global admins see all', async () => {
    for (const headers of [editorHeaders, viewerHeaders, outsiderHeaders]) {
      const projects = await request(headers, 'GET', '/api/v1/projects');
      assert.equal(projects.statusCode, 200, projects.payload);
      assert.equal(json(projects).projects.some((project) => project.id === projectId), false);

      const databases = await request(headers, 'GET', '/api/v1/databases');
      assert.equal(databases.statusCode, 200, databases.payload);
      assert.equal(json(databases).databases.some((database) => database.id === databaseId), false);

      const projectDetail = await request(headers, 'GET', `/api/v1/projects/${projectId}`);
      assert.equal(projectDetail.statusCode, 403, projectDetail.payload);

      const databaseDetail = await request(headers, 'GET', `/api/v1/databases/${databaseId}`);
      assert.equal(databaseDetail.statusCode, 403, databaseDetail.payload);
    }

    const ownerProjects = await request(ownerHeaders, 'GET', '/api/v1/projects');
    assert.equal(json(ownerProjects).projects.find((project) => project.id === projectId).access.level, 'owner');
    const ownerDatabases = await request(ownerHeaders, 'GET', '/api/v1/databases');
    assert.equal(json(ownerDatabases).databases.find((database) => database.id === databaseId).access.level, 'owner');

    const rootProjects = await request(rootHeaders, 'GET', '/api/v1/projects');
    const adminProject = json(rootProjects).projects.find((project) => project.id === projectId);
    assert.equal(adminProject.access.level, 'admin');
    assert.equal(adminProject.access.canManage, true);
    const rootDatabases = await request(rootHeaders, 'GET', '/api/v1/databases');
    assert.equal(json(rootDatabases).databases.find((database) => database.id === databaseId).access.canWrite, true);
  });

  test('owner adds existing users with explicit levels and membership management is owner-only', async () => {
    const missing = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'missing@test.test',
      accessLevel: 'viewer',
    });
    assert.equal(missing.statusCode, 404, missing.payload);
    assert.equal(json(missing).code, 'USER_NOT_FOUND');

    const addEditor = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'editor@test.test',
      accessLevel: 'editor',
    });
    assert.equal(addEditor.statusCode, 201, addEditor.payload);
    const editorMember = json(addEditor).project.members.find((member) => member.user?.id === editor.id);
    assert.equal(editorMember.accessLevel, 'editor');
    assert.equal(editorMember.isOwner, false);

    const addViewer = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'viewer@test.test',
      accessLevel: 'viewer',
    });
    assert.equal(addViewer.statusCode, 201, addViewer.payload);
    const viewerMember = json(addViewer).project.members.find((member) => member.user?.id === viewer.id);
    assert.equal(viewerMember.accessLevel, 'viewer');
    const ownerMember = json(addViewer).project.members.find((member) => member.user?.id === owner.id);
    assert.equal(ownerMember.isOwner, true);
    assert.equal(ownerMember.accessLevel, 'owner');

    const duplicate = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'editor@test.test',
      accessLevel: 'viewer',
    });
    assert.equal(duplicate.statusCode, 409, duplicate.payload);
    assert.equal(json(duplicate).code, 'USER_ALREADY_MEMBER');

    for (const headers of [editorHeaders, viewerHeaders, outsiderHeaders]) {
      const forbidden = await request(headers, 'POST', `/api/v1/projects/${projectId}/members`, {
        email: 'outsider@test.test',
        accessLevel: 'viewer',
      });
      assert.equal(forbidden.statusCode, 403, forbidden.payload);
    }

    const editorProject = await request(editorHeaders, 'GET', `/api/v1/projects/${projectId}`);
    assert.equal(editorProject.statusCode, 200, editorProject.payload);
    assert.equal(json(editorProject).project.access.level, 'editor');
    assert.equal(json(editorProject).project.access.canWrite, true);
    assert.equal(json(editorProject).project.access.canManage, false);

    const viewerProject = await request(viewerHeaders, 'GET', `/api/v1/projects/${projectId}`);
    assert.equal(viewerProject.statusCode, 200, viewerProject.payload);
    assert.equal(json(viewerProject).project.access.level, 'viewer');
    assert.equal(json(viewerProject).project.access.canWrite, false);

    const editorDatabases = await request(editorHeaders, 'GET', '/api/v1/databases');
    assert.equal(json(editorDatabases).databases.find((database) => database.id === databaseId).access.level, 'editor');
    const viewerDatabases = await request(viewerHeaders, 'GET', '/api/v1/databases');
    const shared = json(viewerDatabases).databases.find((database) => database.id === databaseId);
    assert.equal(shared.access.level, 'viewer');
    assert.equal(shared.access.canWrite, false);
    assert.equal(shared.project.access.canWrite, false);

    const viewerCannotListOthersProject = await request(viewerHeaders, 'GET', `/api/v1/databases?projectId=${projectId}`);
    assert.equal(viewerCannotListOthersProject.statusCode, 200, viewerCannotListOthersProject.payload);
    assert.equal(json(viewerCannotListOthersProject).databases.length, 1);

    const outsiderCannotListProjectDatabases = await request(outsiderHeaders, 'GET', `/api/v1/databases?projectId=${projectId}`);
    assert.equal(outsiderCannotListProjectDatabases.statusCode, 403, outsiderCannotListProjectDatabases.payload);
  });

  test('viewers can read and SELECT, while editors can write but cannot delete or manage the project', async () => {
    const viewerSchema = await request(viewerHeaders, 'GET', `/api/v1/databases/${databaseId}/schema`);
    assert.equal(viewerSchema.statusCode, 200, viewerSchema.payload);

    const viewerSelect = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: 'SELECT name FROM items ORDER BY id',
      params: [],
    });
    assert.equal(viewerSelect.statusCode, 200, viewerSelect.payload);
    assert.equal(json(viewerSelect).rows[0].name, 'first item');

    const viewerInsert = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: "INSERT INTO items (name) VALUES ('blocked')",
      params: [],
    });
    assert.equal(viewerInsert.statusCode, 403, viewerInsert.payload);
    assert.equal(json(viewerInsert).code, 'READ_ONLY_ACCESS');
    assert.equal(json(viewerInsert).ok, false);

    const viewerScript = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: 'SELECT 1; SELECT 2',
      params: [],
    });
    assert.equal(viewerScript.statusCode, 403, viewerScript.payload);
    assert.equal(json(viewerScript).code, 'READ_ONLY_ACCESS');

    const viewerCreateDatabase = await request(viewerHeaders, 'POST', '/api/v1/databases', {
      projectId,
      name: 'viewer-db',
      type: 'sqlite',
    });
    assert.equal(viewerCreateDatabase.statusCode, 403, viewerCreateDatabase.payload);
    assert.equal(json(viewerCreateDatabase).code, 'INSUFFICIENT_PROJECT_ACCESS');

    const viewerPatchDatabase = await request(viewerHeaders, 'PATCH', `/api/v1/databases/${databaseId}`, { name: 'renamed-by-viewer' });
    assert.equal(viewerPatchDatabase.statusCode, 403, viewerPatchDatabase.payload);
    const viewerDeleteDatabase = await request(viewerHeaders, 'DELETE', `/api/v1/databases/${databaseId}`);
    assert.equal(viewerDeleteDatabase.statusCode, 403, viewerDeleteDatabase.payload);
    const viewerSnapshot = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/snapshots`);
    assert.equal(viewerSnapshot.statusCode, 403, viewerSnapshot.payload);
    const viewerReveal = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/reveal-token`);
    assert.equal(viewerReveal.statusCode, 403, viewerReveal.payload);
    const viewerDeleteProject = await request(viewerHeaders, 'DELETE', `/api/v1/projects/${projectId}`);
    assert.equal(viewerDeleteProject.statusCode, 403, viewerDeleteProject.payload);

    const editorInsert = await request(editorHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: "INSERT INTO items (name) VALUES ('from editor')",
      params: [],
    });
    assert.equal(editorInsert.statusCode, 200, editorInsert.payload);
    assert.equal(json(editorInsert).ok, true);

    const editorPatchDatabase = await request(editorHeaders, 'PATCH', `/api/v1/databases/${databaseId}`, { name: 'shared-db-edited' });
    assert.equal(editorPatchDatabase.statusCode, 200, editorPatchDatabase.payload);
    assert.equal(json(editorPatchDatabase).database.name, 'shared-db-edited');
    const restoreName = await request(editorHeaders, 'PATCH', `/api/v1/databases/${databaseId}`, { name: 'shared-db' });
    assert.equal(restoreName.statusCode, 200, restoreName.payload);

    const editorImport = await request(editorHeaders, 'POST', '/api/v1/databases/import-sqlite', {
      projectId,
      name: 'editor-created-db',
      sourcePath: fixturePath,
    });
    assert.equal(editorImport.statusCode, 201, editorImport.payload);
    const editorDatabaseId = json(editorImport).database.id;

    const editorDeleteDatabase = await request(editorHeaders, 'DELETE', `/api/v1/databases/${editorDatabaseId}`);
    assert.equal(editorDeleteDatabase.statusCode, 403, editorDeleteDatabase.payload);
    assert.equal(json(editorDeleteDatabase).code, 'INSUFFICIENT_PROJECT_ACCESS');

    const ownerDeleteDatabase = await request(ownerHeaders, 'DELETE', `/api/v1/databases/${editorDatabaseId}`);
    assert.equal(ownerDeleteDatabase.statusCode, 200, ownerDeleteDatabase.payload);

    const editorAddMember = await request(editorHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'outsider@test.test',
      accessLevel: 'viewer',
    });
    assert.equal(editorAddMember.statusCode, 403, editorAddMember.payload);
    const editorDeleteProject = await request(editorHeaders, 'DELETE', `/api/v1/projects/${projectId}`);
    assert.equal(editorDeleteProject.statusCode, 403, editorDeleteProject.payload);
    const editorTransfer = await request(editorHeaders, 'POST', `/api/v1/projects/${projectId}/transfer-ownership`, {
      userId: editor.id,
    });
    assert.equal(editorTransfer.statusCode, 403, editorTransfer.payload);
  });

  test('owner updates, removes, transfers ownership, and account deletion respects project ownership', async () => {
    const promoteViewer = await request(ownerHeaders, 'PATCH', `/api/v1/projects/${projectId}/members/${viewer.id}`, {
      accessLevel: 'editor',
    });
    assert.equal(promoteViewer.statusCode, 200, promoteViewer.payload);
    assert.equal(json(promoteViewer).project.members.find((member) => member.user?.id === viewer.id).accessLevel, 'editor');

    const viewerNowWrites = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: "INSERT INTO items (name) VALUES ('promoted viewer')",
      params: [],
    });
    assert.equal(viewerNowWrites.statusCode, 200, viewerNowWrites.payload);

    const demoteViewer = await request(ownerHeaders, 'PATCH', `/api/v1/projects/${projectId}/members/${viewer.id}`, {
      accessLevel: 'viewer',
    });
    assert.equal(demoteViewer.statusCode, 200, demoteViewer.payload);
    const viewerBlockedAgain = await request(viewerHeaders, 'POST', `/api/v1/databases/${databaseId}/query`, {
      sql: "INSERT INTO items (name) VALUES ('blocked again')",
      params: [],
    });
    assert.equal(viewerBlockedAgain.statusCode, 403, viewerBlockedAgain.payload);

    const ownerCannotChangeOwnAccess = await request(ownerHeaders, 'PATCH', `/api/v1/projects/${projectId}/members/${owner.id}`, {
      accessLevel: 'viewer',
    });
    assert.equal(ownerCannotChangeOwnAccess.statusCode, 409, ownerCannotChangeOwnAccess.payload);
    const ownerCannotRemoveSelf = await request(ownerHeaders, 'DELETE', `/api/v1/projects/${projectId}/members/${owner.id}`);
    assert.equal(ownerCannotRemoveSelf.statusCode, 409, ownerCannotRemoveSelf.payload);

    const removeViewer = await request(ownerHeaders, 'DELETE', `/api/v1/projects/${projectId}/members/${viewer.id}`);
    assert.equal(removeViewer.statusCode, 200, removeViewer.payload);
    const viewerProjectAfterRemoval = await request(viewerHeaders, 'GET', `/api/v1/projects/${projectId}`);
    assert.equal(viewerProjectAfterRemoval.statusCode, 403, viewerProjectAfterRemoval.payload);
    const viewerDatabaseAfterRemoval = await request(viewerHeaders, 'GET', `/api/v1/databases/${databaseId}`);
    assert.equal(viewerDatabaseAfterRemoval.statusCode, 403, viewerDatabaseAfterRemoval.payload);

    const transferToOutsider = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/transfer-ownership`, {
      userId: outsider.id,
    });
    assert.equal(transferToOutsider.statusCode, 409, transferToOutsider.payload);
    assert.equal(json(transferToOutsider).code, 'TARGET_NOT_MEMBER');

    const transfer = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/transfer-ownership`, {
      userId: editor.id,
    });
    assert.equal(transfer.statusCode, 200, transfer.payload);
    const transferredProject = json(transfer).project;
    assert.equal(transferredProject.owner.id, editor.id);
    assert.equal(transferredProject.access.level, 'editor');
    assert.equal(transferredProject.access.canManage, false);

    const newOwnerProject = await request(editorHeaders, 'GET', `/api/v1/projects/${projectId}`);
    assert.equal(json(newOwnerProject).project.access.level, 'owner');
    assert.equal(json(newOwnerProject).project.access.canManage, true);

    const oldOwnerCannotManage = await request(ownerHeaders, 'POST', `/api/v1/projects/${projectId}/members`, {
      email: 'outsider@test.test',
      accessLevel: 'viewer',
    });
    assert.equal(oldOwnerCannotManage.statusCode, 403, oldOwnerCannotManage.payload);

    const newOwnerUpdatesOldOwner = await request(editorHeaders, 'PATCH', `/api/v1/projects/${projectId}/members/${owner.id}`, {
      accessLevel: 'viewer',
    });
    assert.equal(newOwnerUpdatesOldOwner.statusCode, 200, newOwnerUpdatesOldOwner.payload);

    const deleteOldOwner = await request(rootHeaders, 'DELETE', `/api/v1/users/${owner.id}`);
    assert.equal(deleteOldOwner.statusCode, 200, deleteOldOwner.payload);
    const oldOwnerMe = await request(ownerHeaders, 'GET', '/api/v1/me');
    assert.equal(oldOwnerMe.statusCode, 401, oldOwnerMe.payload);

    const projectStillExists = await AppDataSource.getRepository(Project).findOne({
      where: { id: projectId },
      relations: ['owner'],
    });
    assert.ok(projectStillExists);
    assert.equal(projectStillExists.owner.id, editor.id);
    assert.ok(await AppDataSource.getRepository(Database).findOneBy({ id: databaseId }));

    const deleteNewOwnerBlocked = await request(rootHeaders, 'DELETE', `/api/v1/users/${editor.id}`);
    assert.equal(deleteNewOwnerBlocked.statusCode, 409, deleteNewOwnerBlocked.payload);
    assert.equal(json(deleteNewOwnerBlocked).code, 'USER_OWNS_PROJECTS');

    const newOwnerDeletesProject = await request(editorHeaders, 'DELETE', `/api/v1/projects/${projectId}`);
    assert.equal(newOwnerDeletesProject.statusCode, 200, newOwnerDeletesProject.payload);
    assert.equal(await AppDataSource.getRepository(Project).findOneBy({ id: projectId }), null);
    assert.equal(await AppDataSource.getRepository(Database).findOneBy({ id: databaseId }), null);

    const deleteNewOwnerAfterProjectRemoval = await request(rootHeaders, 'DELETE', `/api/v1/users/${editor.id}`);
    assert.equal(deleteNewOwnerAfterProjectRemoval.statusCode, 200, deleteNewOwnerAfterProjectRemoval.payload);
  });
});
