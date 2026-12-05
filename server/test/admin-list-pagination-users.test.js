import test from 'node:test';
import assert from 'node:assert/strict';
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
import { addUserEmail, createUser, ensureMembership } from '../src/lib/users.js';
import realmsListRoute from '../src/controller/admin/realms/list.js';
import sessionsListRoute from '../src/controller/admin/sessions/list.js';
import usersListRoute from '../src/controller/admin/users/list.js';
import globalUsersListRoute from '../src/controller/admin/users-global/list.js';

const PUBLIC_HOST = 'identity.test';
const PUBLIC_URL = `http://${PUBLIC_HOST}`;

Object.assign(app, { HttpError, HttpOk, HttpResponse });
app.config = { server: { public_url: PUBLIC_URL } };

async function withAdminApi(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-list-users-'));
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

async function invokeRoute(route, { url, bearer, params = {} }) {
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

async function makeActor(systemDb, { username, isSystemAdmin = false }) {
  const id = await createUser(systemDb, { username, isSystemAdmin });
  const { session } = await createHostSession(systemDb, {
    context: { mode: 'canonical', host: PUBLIC_HOST },
    userId: id,
    ttl: 3600,
  });
  const bearer = await signToken(
    systemDb,
    { sub: id, client_id: 'admin', scope: 'openid', roles: [], sid: session.id },
    {
      issuer: systemIssuer(PUBLIC_URL),
      audience: 'admin',
      expiresIn: 3600,
      table: 'system_signing_keys',
    }
  );
  return { id, bearer };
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

function get(actor, route, url, params) {
  return invokeRoute(route, { url, bearer: actor.bearer, params });
}

async function seedDirectory(systemDb) {
  const acme = await createRealm({ slug: 'acme', displayName: 'Acme One' });
  const globex = await createRealm({ slug: 'globex', displayName: 'Globex Two' });

  const alice = await createUser(systemDb, {
    username: 'alice',
    displayName: 'Alice Anderson',
    homeRealmId: acme.id,
  });
  await addUserEmail(systemDb, alice, 'alice@acme.test', { verified: true, primary: true });
  const bob = await createUser(systemDb, { username: 'bob', homeRealmId: acme.id });
  await addUserEmail(systemDb, bob, 'bob@acme.test', { verified: true, primary: true });
  await addUserEmail(systemDb, bob, 'bob@pending.test', { verified: false });
  const carol = await createUser(systemDb, {
    username: 'carol',
    displayName: 'Carrie Cook',
    homeRealmId: acme.id,
  });
  const dave = await createUser(systemDb, { username: 'dave', homeRealmId: globex.id });
  await addUserEmail(systemDb, dave, 'dave@other.test', { verified: true, primary: true });
  const acmeDb = await openRealmDatabase(acme);
  await ensureMembership(acmeDb, dave, 'active');
  const eve = await createUser(systemDb, { username: 'eve', homeRealmId: globex.id });
  await addUserEmail(systemDb, eve, 'eve@acme.test', { verified: true, primary: true });

  const sysadmin = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
  return { acme, globex, alice, sysadmin };
}

test('realm list paginates, totals, and filters over slug, display name, and owner', async () => {
  await withAdminApi(async (systemDb) => {
    await createRealm({ slug: 'acme', displayName: 'Acme One' });
    await createRealm({ slug: 'globex', displayName: 'Globex Two' });
    await createRealm({ slug: 'initech', displayName: 'Initech' });
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const base = '/api/v1/admin/realms';

    const all = await get(actor, realmsListRoute, base, {});
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.realms.map((realm) => realm.slug), ['acme', 'globex', 'initech']);

    const slice = await get(actor, realmsListRoute, `${base}?limit=2&offset=1`, {});
    assert.deepEqual(slice.json.realms.map((realm) => realm.slug), ['globex', 'initech']);
    assert.deepEqual(slice.json.page, { limit: 2, offset: 1, total: 3 });

    const past = await get(actor, realmsListRoute, `${base}?limit=2&offset=9`, {});
    assert.deepEqual(past.json.realms, []);
    assert.deepEqual(past.json.page, { limit: 2, offset: 9, total: 3 });

    const bySlug = await get(actor, realmsListRoute, `${base}?q=glob`, {});
    assert.deepEqual(bySlug.json.realms.map((realm) => realm.slug), ['globex']);
    assert.equal(bySlug.json.page.total, 1);

    const byDisplay = await get(actor, realmsListRoute, `${base}?q=acme%20one`, {});
    assert.deepEqual(byDisplay.json.realms.map((realm) => realm.slug), ['acme']);
    assert.equal(byDisplay.json.page.total, 1);

    const miss = await get(actor, realmsListRoute, `${base}?q=zzzz`, {});
    assert.deepEqual(miss.json.realms, []);
    assert.equal(miss.json.page.total, 0);
  });
});

test('realm session list paginates and excludes expired sessions from the total', async () => {
  await withAdminApi(async (systemDb) => {
    const { acme, globex, alice, sysadmin } = await seedDirectory(systemDb);
    const base = '/api/v1/admin/realms/acme/sessions';
    const params = { realm: 'acme' };
    const now = Date.now();

    await createHostSession(
      systemDb,
      {
        context: { mode: 'client', host: 'app.acme.localhost', realm: acme, clientId: 'internal-app' },
        userId: alice,
        ttl: 3600,
        userAgent: 'Chrome/1.0',
        ip: '10.0.0.3',
      },
      now + 3000
    );
    await createHostSession(
      systemDb,
      {
        context: { mode: 'realm', host: 'globex.localhost', realm: globex },
        userId: alice,
        ttl: 3600,
        userAgent: 'Safari/1.0',
        ip: '10.0.0.2',
      },
      now + 2000
    );
    await createHostSession(
      systemDb,
      {
        context: { mode: 'canonical', host: PUBLIC_HOST },
        userId: alice,
        ttl: 3600,
        userAgent: 'Firefox/1.0',
        ip: '10.0.0.1',
      },
      now + 1000
    );
    await createHostSession(
      systemDb,
      {
        context: { mode: 'realm', host: 'acme.localhost', realm: acme },
        userId: alice,
        ttl: 3600,
        userAgent: 'Edge/1.0',
      },
      now - 7_200_000
    );

    const all = await get(sysadmin, sessionsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.sessions.map((session) => session.user_agent), [
      'Chrome/1.0',
      'Safari/1.0',
      'Firefox/1.0',
    ]);

    const slice = await get(sysadmin, sessionsListRoute, `${base}?limit=2&offset=1`, params);
    assert.deepEqual(slice.json.sessions.map((session) => session.user_agent), [
      'Safari/1.0',
      'Firefox/1.0',
    ]);
    assert.deepEqual(slice.json.page, { limit: 2, offset: 1, total: 3 });

    const past = await get(sysadmin, sessionsListRoute, `${base}?limit=2&offset=9`, params);
    assert.deepEqual(past.json.sessions, []);
    assert.equal(past.json.page.total, 3);

    const search = await get(sysadmin, sessionsListRoute, `${base}?q=safari`, params);
    assert.deepEqual(search.json.sessions.map((session) => session.user_agent), ['Safari/1.0']);
    assert.equal(search.json.page.total, 1);

    const byIp = await get(sysadmin, sessionsListRoute, `${base}?q=10.0.0.1`, params);
    assert.equal(byIp.json.sessions[0].user_agent, 'Firefox/1.0');
  });
});

test('realm user list paginates, filters emails, and never leaks out-of-realm users', async () => {
  await withAdminApi(async (systemDb) => {
    const { acme, sysadmin } = await seedDirectory(systemDb);
    const base = '/api/v1/admin/realms/acme/users';
    const params = { realm: 'acme' };

    const all = await get(sysadmin, usersListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 4 });
    assert.deepEqual(all.json.users.map((user) => user.username), ['alice', 'bob', 'carol', 'dave']);

    const slice = await get(sysadmin, usersListRoute, `${base}?limit=2&offset=1`, params);
    assert.deepEqual(slice.json.users.map((user) => user.username), ['bob', 'carol']);
    assert.deepEqual(slice.json.page, { limit: 2, offset: 1, total: 4 });

    const past = await get(sysadmin, usersListRoute, `${base}?limit=2&offset=8`, params);
    assert.deepEqual(past.json.users, []);
    assert.equal(past.json.page.total, 4);

    const byName = await get(sysadmin, usersListRoute, `${base}?q=anderson`, params);
    assert.deepEqual(byName.json.users.map((user) => user.username), ['alice']);
    assert.equal(byName.json.page.total, 1);

    const byEmail = await get(sysadmin, usersListRoute, `${base}?q=acme.test`, params);
    assert.deepEqual(byEmail.json.users.map((user) => user.username), ['alice', 'bob']);
    assert.equal(byEmail.json.page.total, 2);

    const byGuestEmail = await get(sysadmin, usersListRoute, `${base}?q=dave@other`, params);
    assert.deepEqual(byGuestEmail.json.users.map((user) => user.username), ['dave']);
    assert.equal(byGuestEmail.json.page.total, 1);

    const outsideRealmEmail = await get(sysadmin, usersListRoute, `${base}?q=eve@acme`, params);
    assert.deepEqual(outsideRealmEmail.json.users, []);
    assert.equal(outsideRealmEmail.json.page.total, 0);

    const unverifiedEmail = await get(sysadmin, usersListRoute, `${base}?q=pending`, params);
    assert.deepEqual(unverifiedEmail.json.users, []);
    assert.equal(unverifiedEmail.json.page.total, 0);
  });
});

test('global user list paginates, filters, and stays system-admin-only', async () => {
  await withAdminApi(async (systemDb) => {
    const { acme, sysadmin } = await seedDirectory(systemDb);
    const base = '/api/v1/admin/users';

    const all = await get(sysadmin, globalUsersListRoute, base, {});
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 6 });
    assert.deepEqual(all.json.users.map((user) => user.username), [
      'alice',
      'bob',
      'carol',
      'dave',
      'eve',
      'sysadmin',
    ]);

    const slice = await get(sysadmin, globalUsersListRoute, `${base}?limit=2&offset=4`, {});
    assert.deepEqual(slice.json.users.map((user) => user.username), ['eve', 'sysadmin']);
    assert.deepEqual(slice.json.page, { limit: 2, offset: 4, total: 6 });

    const past = await get(sysadmin, globalUsersListRoute, `${base}?limit=2&offset=9`, {});
    assert.deepEqual(past.json.users, []);
    assert.equal(past.json.page.total, 6);

    const byName = await get(sysadmin, globalUsersListRoute, `${base}?q=sysadmin`, {});
    assert.deepEqual(byName.json.users.map((user) => user.username), ['sysadmin']);
    assert.equal(byName.json.page.total, 1);

    const byEmail = await get(sysadmin, globalUsersListRoute, `${base}?q=eve@acme.test`, {});
    assert.deepEqual(byEmail.json.users.map((user) => user.username), ['eve']);
    assert.equal(byEmail.json.page.total, 1);

    const realmAdmin = await makeRealmAdmin(systemDb, acme, 'acme-admin');
    const forbidden = await get(realmAdmin, globalUsersListRoute, base, {});
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error.code, 'forbidden');
  });
});

test('directory lists reject invalid pagination parameters with 400', async () => {
  await withAdminApi(async (systemDb) => {
    const { acme, sysadmin } = await seedDirectory(systemDb);
    const endpoints = [
      { route: realmsListRoute, path: '/api/v1/admin/realms', params: {}, actor: sysadmin },
      {
        route: sessionsListRoute,
        path: '/api/v1/admin/realms/acme/sessions',
        params: { realm: 'acme' },
        actor: sysadmin,
      },
      {
        route: usersListRoute,
        path: '/api/v1/admin/realms/acme/users',
        params: { realm: 'acme' },
        actor: sysadmin,
      },
      { route: globalUsersListRoute, path: '/api/v1/admin/users', params: {}, actor: sysadmin },
    ];

    for (const endpoint of endpoints) {
      for (const query of ['limit=0', 'offset=-1', `q=${'x'.repeat(129)}`]) {
        const response = await get(
          endpoint.actor,
          endpoint.route,
          `${endpoint.path}?${query}`,
          endpoint.params
        );
        assert.equal(response.status, 400, `expected 400 for ${endpoint.path}?${query}`);
        assert.equal(response.json.error.code, 'invalid_request');
      }
    }
  });
});
