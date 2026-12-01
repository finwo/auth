import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app } from '../src/app.js';
import { HttpError } from '../src/lib/http/http-error.js';
import { HttpOk } from '../src/lib/http/http-ok.js';
import { HttpResponse } from '../src/lib/http/http-response.js';
import { signToken } from '../src/lib/oidc/keys.js';
import { systemIssuer } from '../src/lib/oidc/context.js';
import {
  closeRealms,
  createRealm,
  getSystemDatabase,
  initRealms,
  openRealmDatabase,
} from '../src/lib/realm.js';
import { createHostSession } from '../src/lib/session.js';
import { createUser, ensureMembership } from '../src/lib/users.js';
import listRoute from '../src/controller/admin/user-sessions-global/list.js';
import terminateAllRoute from '../src/controller/admin/user-sessions-global/terminate-all.js';
import terminateRoute from '../src/controller/admin/user-sessions-global/terminate.js';

const PUBLIC_HOST = 'identity.test';
const PUBLIC_URL = `http://${PUBLIC_HOST}`;

Object.assign(app, { HttpError, HttpOk, HttpResponse });
app.config = { server: { public_url: PUBLIC_URL } };

async function withAdminApi(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-user-sessions-global-'));
  try {
    await initRealms({
      database: {
        dialect: 'sqlite',
        path: path.join(dir, 'system.sqlite'),
        realms: path.join(dir, 'realms'),
      },
    });
    await fn(getSystemDatabase());
  } finally {
    await closeRealms();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function invokeRoute(route, { url, bearer, params }) {
  const req = {
    method: route.method,
    url,
    params,
    headers: { host: PUBLIC_HOST, authorization: `Bearer ${bearer}` },
  };
  try {
    const response = await route.handler(req);
    return { status: response.status, headers: response.headers, json: response.body };
  } catch (error) {
    if (error instanceof HttpError) {
      return { status: error.status, json: error.toResponse().body };
    }
    throw error;
  }
}

async function issueAdminBearer(systemDb, userId) {
  const { session } = await createHostSession(systemDb, {
    context: { mode: 'canonical', host: PUBLIC_HOST },
    userId,
    ttl: 3600,
  });
  return signToken(
    systemDb,
    { sub: userId, client_id: 'admin', scope: 'openid', roles: [], sid: session.id },
    {
      issuer: systemIssuer(PUBLIC_URL),
      audience: 'admin',
      expiresIn: 3600,
      table: 'system_signing_keys',
    }
  );
}

async function makeActor(systemDb, { username, isSystemAdmin = false }) {
  const id = await createUser(systemDb, { username, isSystemAdmin });
  return { id, bearer: await issueAdminBearer(systemDb, id) };
}

async function makeRealmAdmin(systemDb, realm, username) {
  const actor = await makeActor(systemDb, { username });
  const realmDb = await openRealmDatabase(realm);
  await ensureMembership(realmDb, actor.id, 'active');
  await realmDb.run(
    `INSERT INTO membership_roles (user_id, role_id)
     SELECT {userId}, id FROM roles WHERE slug = 'realm-admin'`,
    { userId: actor.id }
  );
  return actor;
}

// carol has no home realm, the gap realm-scoped routes cannot cover.
async function seedFixtures(systemDb) {
  const acme = await createRealm({ slug: 'acme', displayName: 'Acme' });
  const globex = await createRealm({ slug: 'globex', displayName: 'Globex' });
  const carol = await createUser(systemDb, { username: 'carol' });
  const bob = await createUser(systemDb, { username: 'bob', homeRealmId: acme.id });

  const base = Date.now();
  const firefox = await createHostSession(
    systemDb,
    {
      context: { mode: 'canonical', host: PUBLIC_HOST },
      userId: carol,
      ttl: 3600,
      userAgent: 'Firefox/1.0',
      ip: '10.1.0.1',
    },
    base + 1000
  );
  const safari = await createHostSession(
    systemDb,
    {
      context: { mode: 'realm', host: 'globex.localhost', realm: globex },
      userId: carol,
      ttl: 3600,
      userAgent: 'Safari/1.0',
      ip: '10.1.0.2',
    },
    base + 2000
  );
  const chrome = await createHostSession(
    systemDb,
    {
      context: {
        mode: 'client',
        host: 'app.acme.localhost',
        realm: acme,
        clientId: 'internal-app',
      },
      userId: carol,
      ttl: 3600,
      userAgent: 'Chrome/1.0',
      ip: '10.1.0.3',
    },
    base + 3000
  );
  const expired = await createHostSession(
    systemDb,
    {
      context: { mode: 'realm', host: 'acme.localhost', realm: acme },
      userId: carol,
      ttl: 3600,
      userAgent: 'Edge/1.0',
    },
    base - 7_200_000
  );
  const bobSession = await createHostSession(systemDb, {
    context: { mode: 'realm', host: 'acme.localhost', realm: acme },
    userId: bob,
    ttl: 3600,
    userAgent: 'Wget/1.0',
  });

  return { acme, globex, carol, bob, expired, bobSession, sessions: { firefox, safari, chrome } };
}

function listPath(userId, query = '') {
  const base = `/api/v1/admin/users/${userId}/sessions`;
  return query ? `${base}?${query}` : base;
}

function listRequest(actor, userId, query) {
  return invokeRoute(listRoute, {
    url: listPath(userId, query),
    bearer: actor.bearer,
    params: { userId },
  });
}

function terminateAllRequest(actor, userId) {
  return invokeRoute(terminateAllRoute, {
    url: listPath(userId),
    bearer: actor.bearer,
    params: { userId },
  });
}

function terminateRequest(actor, userId, publicId) {
  return invokeRoute(terminateRoute, {
    url: `${listPath(userId)}/${publicId}`,
    bearer: actor.bearer,
    params: { userId, publicId },
  });
}

async function sessionExists(systemDb, id) {
  return Boolean(
    await systemDb.get('SELECT id FROM sessions WHERE id = {id}', { id })
  );
}

test('global list returns live sessions on every host newest first', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, sessions } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const response = await listRequest(actor, carol);
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(
      response.json.sessions.map((session) => session.user_agent),
      ['Chrome/1.0', 'Safari/1.0', 'Firefox/1.0']
    );

    const first = response.json.sessions[0];
    assert.equal(first.public_id, sessions.chrome.session.public_id);
    assert.deepEqual(first.scope, {
      type: 'client',
      host: 'app.acme.localhost',
      client_id: 'internal-app',
    });
    assert.equal(first.user.id, carol);
    assert.equal(first.user.username, 'carol');
    assert.equal(first.ip, '10.1.0.3');
    assert.equal(first.revoked_at, null);
    assert.equal(first.revoked_by, null);
    assert.equal(first.can_terminate, true);
  });
});

test('global list pages results with limit and offset while total stays unpaginated', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, sessions } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const second = await listRequest(actor, carol, 'limit=1&offset=1');
    assert.equal(second.status, 200);
    assert.deepEqual(second.json.page, { limit: 1, offset: 1, total: 3 });
    assert.deepEqual(
      second.json.sessions.map((session) => session.public_id),
      [sessions.safari.session.public_id]
    );

    const past = await listRequest(actor, carol, 'limit=1&offset=3');
    assert.deepEqual(past.json.sessions, []);
    assert.deepEqual(past.json.page, { limit: 1, offset: 3, total: 3 });
  });
});

test('global list filters sessions across the whitelisted columns', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, sessions } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const byAgent = await listRequest(actor, carol, 'q=chrome');
    assert.deepEqual(byAgent.json.page, { limit: 25, offset: 0, total: 1 });
    assert.equal(byAgent.json.sessions[0].public_id, sessions.chrome.session.public_id);

    const byHost = await listRequest(actor, carol, 'q=globex.localhost');
    assert.equal(byHost.json.sessions[0].public_id, sessions.safari.session.public_id);

    const byIp = await listRequest(actor, carol, 'q=10.1.0.1');
    assert.equal(byIp.json.sessions[0].public_id, sessions.firefox.session.public_id);

    const byClient = await listRequest(actor, carol, 'q=internal-app');
    assert.equal(byClient.json.page.total, 1);

    const byType = await listRequest(actor, carol, 'q=global');
    assert.equal(byType.json.page.total, 1);

    const miss = await listRequest(actor, carol, 'q=zzzz');
    assert.deepEqual(miss.json.sessions, []);
    assert.equal(miss.json.page.total, 0);
  });
});

test('global routes reject a realm admin without system privileges', async () => {
  await withAdminApi(async (systemDb) => {
    const { acme, carol, sessions } = await seedFixtures(systemDb);
    const actor = await makeRealmAdmin(systemDb, acme, 'acme-admin');

    const forbiddenList = await listRequest(actor, carol);
    assert.equal(forbiddenList.status, 403);
    assert.equal(forbiddenList.json.error.code, 'forbidden');

    const forbiddenAll = await terminateAllRequest(actor, carol);
    assert.equal(forbiddenAll.status, 403);
    assert.equal(forbiddenAll.json.error.code, 'forbidden');

    const forbiddenOne = await terminateRequest(
      actor,
      carol,
      sessions.firefox.session.public_id
    );
    assert.equal(forbiddenOne.status, 403);
    assert.equal(forbiddenOne.json.error.code, 'forbidden');

    assert.ok(await sessionExists(systemDb, sessions.firefox.session.id));
  });
});

test('global routes return 404 for an unknown user id', async () => {
  await withAdminApi(async (systemDb) => {
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const unknownUser = crypto.randomUUID();

    const missingList = await listRequest(actor, unknownUser);
    assert.equal(missingList.status, 404);
    assert.equal(missingList.json.error.code, 'user_not_found');

    const missingAll = await terminateAllRequest(actor, unknownUser);
    assert.equal(missingAll.status, 404);
    assert.equal(missingAll.json.error.code, 'user_not_found');
  });
});

test('global terminate-all destroys sessions on every host including expired rows', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, expired, bobSession, sessions } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const response = await terminateAllRequest(actor, carol);
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { ok: true, destroyed: 4 });
    assert.equal(response.headers['cache-control'], 'no-store');

    assert.equal(
      (await systemDb.get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = {userId}', {
        userId: carol,
      })).count,
      0
    );
    for (const { group } of [sessions.firefox, sessions.safari, sessions.chrome, expired]) {
      assert.equal(
        await systemDb.get('SELECT id FROM session_groups WHERE id = {id}', { id: group.id }),
        undefined
      );
    }
    assert.ok(await sessionExists(systemDb, bobSession.session.id));

    const again = await terminateAllRequest(actor, carol);
    assert.deepEqual(again.json, { ok: true, destroyed: 0 });
  });
});

test('global terminate removes one session by public id and drops its group', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, expired, sessions } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const firefoxId = sessions.firefox.session.public_id;
    const response = await terminateRequest(actor, carol, firefoxId);
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { ok: true });
    assert.equal(response.headers['cache-control'], 'no-store');

    assert.ok(!(await sessionExists(systemDb, sessions.firefox.session.id)));
    assert.equal(
      await systemDb.get('SELECT id FROM session_groups WHERE id = {id}', {
        id: sessions.firefox.group.id,
      }),
      undefined
    );
    assert.ok(await sessionExists(systemDb, sessions.chrome.session.id));

    // Stale expired rows stay terminable by public id.
    const stale = await terminateRequest(actor, carol, expired.session.public_id);
    assert.equal(stale.status, 200);
    assert.ok(!(await sessionExists(systemDb, expired.session.id)));

    const again = await terminateRequest(actor, carol, firefoxId);
    assert.equal(again.status, 404);
    assert.equal(again.json.error.code, 'session_not_found');
  });
});

test('global terminate returns 404 for a public id owned by another user', async () => {
  await withAdminApi(async (systemDb) => {
    const { carol, bobSession } = await seedFixtures(systemDb);
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });

    const response = await terminateRequest(
      actor,
      carol,
      bobSession.session.public_id
    );
    assert.equal(response.status, 404);
    assert.equal(response.json.error.code, 'session_not_found');
    assert.ok(await sessionExists(systemDb, bobSession.session.id));
  });
});
