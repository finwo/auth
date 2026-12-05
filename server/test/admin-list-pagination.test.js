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
import { createAdminRealmClient, normalizeCreateInput } from '../src/lib/admin-clients.js';
import {
  addOidcClientHost,
  addRealmEmailDomain,
  addRealmHost,
  closeRealms,
  createRealm,
  getSystemDatabase,
  initRealms,
  openRealmDatabase,
} from '../src/lib/realm.js';
import { createUser } from '../src/lib/users.js';
import { createHostSession } from '../src/lib/session.js';
import clientRoutes from '../src/controller/admin/clients.js';
import clientHostRoutes from '../src/controller/admin/client-hosts.js';
import emailDomainRoutes from '../src/controller/admin/realm-email-domains.js';
import hostRoutes from '../src/controller/admin/realm-hosts.js';
import providerRoutes from '../src/controller/admin/realm-providers.js';

const PUBLIC_HOST = 'identity.test';
const PUBLIC_URL = `http://${PUBLIC_HOST}`;

Object.assign(app, { HttpError, HttpOk, HttpResponse });
app.config = { server: { public_url: PUBLIC_URL } };

const hostsListRoute = hostRoutes.find((route) => route.name === 'admin.realm-hosts.list');
const domainsListRoute = emailDomainRoutes.find(
  (route) => route.name === 'admin.realm-email-domains.list'
);
const clientsListRoute = clientRoutes.find((route) => route.name === 'admin.clients.list');
const providersListRoute = providerRoutes.find(
  (route) => route.name === 'admin.realm-providers.list'
);
const clientHostsListRoute = clientHostRoutes.find(
  (route) => route.name === 'admin.client-hosts.list'
);

async function withAdminApi(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-list-pagination-'));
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

function get(actor, route, url, params) {
  return invokeRoute(route, { url, bearer: actor.bearer, params });
}

async function seedClient(systemDb, realmDb, realmId, clientId, name) {
  return createAdminRealmClient({
    systemDb,
    realmDb,
    realmId,
    input: normalizeCreateInput({
      client_id: clientId,
      name,
      redirect_uris: ['https://app.acme.test/callback'],
    }),
  });
}

test('realm hosts list paginates, totals, and filters by host', async () => {
  await withAdminApi(async (systemDb) => {
    const acme = await createRealm({ slug: 'acme', displayName: 'Acme' });
    await addRealmHost(acme.id, 'b1.acme.test');
    await addRealmHost(acme.id, 'a2.acme.test');
    await addRealmHost(acme.id, 'a1.acme.test');
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const base = '/api/v1/admin/realms/acme/hosts';
    const params = { realm: 'acme' };

    const all = await get(actor, hostsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.hosts.map((host) => host.host), [
      'a1.acme.test',
      'a2.acme.test',
      'b1.acme.test',
    ]);

    const slice = await get(actor, hostsListRoute, `${base}?limit=2&offset=1`, params);
    assert.deepEqual(slice.json.hosts.map((host) => host.host), ['a2.acme.test', 'b1.acme.test']);
    assert.deepEqual(slice.json.page, { limit: 2, offset: 1, total: 3 });

    const past = await get(actor, hostsListRoute, `${base}?limit=2&offset=9`, params);
    assert.deepEqual(past.json.hosts, []);
    assert.deepEqual(past.json.page, { limit: 2, offset: 9, total: 3 });

    const search = await get(actor, hostsListRoute, `${base}?q=A2`, params);
    assert.deepEqual(search.json.hosts.map((host) => host.host), ['a2.acme.test']);
    assert.equal(search.json.page.total, 1);

    const miss = await get(actor, hostsListRoute, `${base}?q=zzzz`, params);
    assert.deepEqual(miss.json.hosts, []);
    assert.equal(miss.json.page.total, 0);
  });
});

test('email domain list paginates by domain and keeps verification fields', async () => {
  await withAdminApi(async (systemDb) => {
    const acme = await createRealm({ slug: 'acme', displayName: 'Acme' });
    await addRealmEmailDomain(acme.id, 'two.test', { verified: false });
    await addRealmEmailDomain(acme.id, 'one.test', { verified: false });
    await addRealmEmailDomain(acme.id, 'three.test', { verified: false });
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const base = '/api/v1/admin/realms/acme/email-domains';
    const params = { realm: 'acme' };

    const all = await get(actor, domainsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.email_domains.map((domain) => domain.domain), [
      'one.test',
      'three.test',
      'two.test',
    ]);
    assert.equal(all.json.email_domains[0].status, 'pending');

    const slice = await get(actor, domainsListRoute, `${base}?limit=1&offset=1`, params);
    assert.deepEqual(slice.json.email_domains.map((domain) => domain.domain), ['three.test']);
    assert.deepEqual(slice.json.page, { limit: 1, offset: 1, total: 3 });

    const past = await get(actor, domainsListRoute, `${base}?limit=1&offset=7`, params);
    assert.deepEqual(past.json.email_domains, []);
    assert.equal(past.json.page.total, 3);

    const search = await get(actor, domainsListRoute, `${base}?q=thr`, params);
    assert.deepEqual(search.json.email_domains.map((domain) => domain.domain), ['three.test']);
    assert.equal(search.json.page.total, 1);
  });
});

async function seedClientRealm(systemDb) {
  const acme = await createRealm({ slug: 'acme', displayName: 'Acme' });
  const realmDb = await openRealmDatabase(acme);
  await seedClient(systemDb, realmDb, acme.id, 'gamma-app', 'Gamma App');
  await seedClient(systemDb, realmDb, acme.id, 'api-app', 'Alpha App');
  const beta = await seedClient(systemDb, realmDb, acme.id, 'beta-app', 'Beta App');
  const betaRow = await realmDb.get('SELECT id FROM oidc_clients WHERE client_id = {clientId}', {
    clientId: 'beta-app',
  });
  const adminRole = await realmDb.get("SELECT id FROM roles WHERE slug = 'realm-admin'");
  await realmDb.run(
    'INSERT INTO oidc_client_roles (client_id, role_id) VALUES ({id}, {roleId})',
    { id: betaRow.id, roleId: adminRole.id }
  );
  const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
  return { acme, realmDb, actor, beta };
}

test('client list paginates by mapped realm clients and attaches roles per page', async () => {
  await withAdminApi(async (systemDb) => {
    const { actor } = await seedClientRealm(systemDb);
    const base = '/api/v1/admin/realms/acme/clients';
    const params = { realm: 'acme' };

    const all = await get(actor, clientsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.clients.map((client) => client.client_id), [
      'api-app',
      'beta-app',
      'gamma-app',
    ]);
    assert.deepEqual(
      all.json.clients.find((client) => client.client_id === 'beta-app').required_roles,
      ['realm-admin']
    );

    const slice = await get(actor, clientsListRoute, `${base}?limit=1&offset=1`, params);
    assert.deepEqual(slice.json.clients.map((client) => client.client_id), ['beta-app']);
    assert.deepEqual(slice.json.page, { limit: 1, offset: 1, total: 3 });

    const past = await get(actor, clientsListRoute, `${base}?limit=1&offset=8`, params);
    assert.deepEqual(past.json.clients, []);
    assert.equal(past.json.page.total, 3);

    const byName = await get(actor, clientsListRoute, `${base}?q=alpha`, params);
    assert.deepEqual(byName.json.clients.map((client) => client.client_id), ['api-app']);
    assert.equal(byName.json.page.total, 1);

    const byId = await get(actor, clientsListRoute, `${base}?q=gamma-app`, params);
    assert.deepEqual(byId.json.clients.map((client) => client.client_id), ['gamma-app']);

    const miss = await get(actor, clientsListRoute, `${base}?q=zzzz`, params);
    assert.deepEqual(miss.json.clients, []);
    assert.equal(miss.json.page.total, 0);
  });
});

test('client list stays exact when mapped ids exceed one marker chunk', async () => {
  await withAdminApi(async (systemDb) => {
    const bulk = await createRealm({ slug: 'bulk', displayName: 'Bulk' });
    const realmDb = await openRealmDatabase(bulk);
    const now = Date.now();
    for (let index = 0; index < 501; index += 1) {
      const clientId = `bulk-client-${index}`;
      await realmDb.run(
        `INSERT INTO oidc_clients (id, client_id, name, created_at, updated_at)
         VALUES ({id}, {clientId}, {name}, {now}, {now})`,
        { id: crypto.randomUUID(), clientId, name: `Bulk ${index}`, now }
      );
      await systemDb.run(
        'INSERT INTO client_realms (client_id, realm_id, created_at) VALUES ({clientId}, {realmId}, {now})',
        { clientId, realmId: bulk.id, now }
      );
    }
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const base = '/api/v1/admin/realms/bulk/clients';
    const params = { realm: 'bulk' };

    const all = await get(actor, clientsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 501 });
    assert.equal(all.json.clients.length, 25);

    const tail = await get(actor, clientsListRoute, `${base}?limit=100&offset=500`, params);
    assert.equal(tail.json.clients.length, 1);
    assert.deepEqual(tail.json.page, { limit: 100, offset: 500, total: 501 });

    const lastChunkOnly = await get(actor, clientsListRoute, `${base}?q=bulk-client-500`, params);
    assert.deepEqual(
      lastChunkOnly.json.clients.map((client) => client.client_id),
      ['bulk-client-500']
    );
    assert.equal(lastChunkOnly.json.page.total, 1);

    const allMatched = await get(actor, clientsListRoute, `${base}?q=bulk-&limit=100&offset=400`, params);
    assert.equal(allMatched.json.page.total, 501);
    assert.equal(allMatched.json.clients.length, 100);
  });
});

async function seedProvider(realmDb, { slug, displayName, issuer, clientId }) {
  const now = Date.now();
  await realmDb.run(
    `INSERT INTO identity_providers
       (id, slug, display_name, issuer, client_id, created_at, updated_at)
     VALUES ({id}, {slug}, {displayName}, {issuer}, {clientId}, {now}, {now})`,
    { id: crypto.randomUUID(), slug, displayName, issuer, clientId, now }
  );
  return realmDb.get('SELECT id FROM identity_providers WHERE slug = {slug}', { slug });
}

test('provider list paginates and filters over display_name, slug, and issuer', async () => {
  await withAdminApi(async (systemDb) => {
    const acme = await createRealm({ slug: 'acme', displayName: 'Acme' });
    const realmDb = await openRealmDatabase(acme);
    const one = await seedProvider(realmDb, {
      slug: 'one-sso',
      displayName: 'One SSO',
      issuer: 'https://one.identity.test',
      clientId: 'one-client',
    });
    await seedProvider(realmDb, {
      slug: 'two-sso',
      displayName: 'Two SSO',
      issuer: 'https://two.identity.test',
      clientId: 'two-client',
    });
    await seedProvider(realmDb, {
      slug: 'zeta-sso',
      displayName: 'Zeta SSO',
      issuer: 'https://zeta.identity.test',
      clientId: 'zeta-client',
    });
    await realmDb.run(
      'INSERT INTO email_domain_providers (domain, provider_id, created_at) VALUES ({domain}, {providerId}, {now})',
      { domain: 'one.test', providerId: one.id, now: Date.now() }
    );
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const base = '/api/v1/admin/realms/acme/providers';
    const params = { realm: 'acme' };

    const all = await get(actor, providersListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.providers.map((provider) => provider.slug), [
      'one-sso',
      'two-sso',
      'zeta-sso',
    ]);
    assert.deepEqual(all.json.providers[0].domains.map((domain) => domain.domain), ['one.test']);

    const slice = await get(actor, providersListRoute, `${base}?limit=1&offset=1`, params);
    assert.deepEqual(slice.json.providers.map((provider) => provider.slug), ['two-sso']);
    assert.deepEqual(slice.json.page, { limit: 1, offset: 1, total: 3 });

    const past = await get(actor, providersListRoute, `${base}?limit=1&offset=9`, params);
    assert.deepEqual(past.json.providers, []);
    assert.equal(past.json.page.total, 3);

    const byDisplay = await get(actor, providersListRoute, `${base}?q=zeta%20sso`, params);
    assert.deepEqual(byDisplay.json.providers.map((provider) => provider.slug), ['zeta-sso']);
    assert.equal(byDisplay.json.page.total, 1);

    const bySlug = await get(actor, providersListRoute, `${base}?q=one-sso`, params);
    assert.deepEqual(bySlug.json.providers.map((provider) => provider.slug), ['one-sso']);

    const byIssuer = await get(actor, providersListRoute, `${base}?q=two.identity`, params);
    assert.deepEqual(byIssuer.json.providers.map((provider) => provider.slug), ['two-sso']);

    const miss = await get(actor, providersListRoute, `${base}?q=zzzz`, params);
    assert.deepEqual(miss.json.providers, []);
    assert.equal(miss.json.page.total, 0);
  });
});

test('client host list paginates, keeps 404 for unknown clients, and filters by host', async () => {
  await withAdminApi(async (systemDb) => {
    const { actor } = await seedClientRealm(systemDb);
    await addOidcClientHost('api-app', 'app-3.test');
    await addOidcClientHost('api-app', 'app-1.test');
    await addOidcClientHost('api-app', 'app-2.test');
    const base = '/api/v1/admin/realms/acme/clients/api-app/hosts';
    const params = { realm: 'acme', clientId: 'api-app' };

    const all = await get(actor, clientHostsListRoute, base, params);
    assert.equal(all.status, 200);
    assert.equal(all.headers['cache-control'], 'no-store');
    assert.deepEqual(all.json.page, { limit: 25, offset: 0, total: 3 });
    assert.deepEqual(all.json.hosts.map((host) => host.host), [
      'app-1.test',
      'app-2.test',
      'app-3.test',
    ]);

    const slice = await get(actor, clientHostsListRoute, `${base}?limit=1&offset=2`, params);
    assert.deepEqual(slice.json.hosts.map((host) => host.host), ['app-3.test']);
    assert.deepEqual(slice.json.page, { limit: 1, offset: 2, total: 3 });

    const past = await get(actor, clientHostsListRoute, `${base}?limit=1&offset=5`, params);
    assert.deepEqual(past.json.hosts, []);
    assert.equal(past.json.page.total, 3);

    const search = await get(actor, clientHostsListRoute, `${base}?q=app-2`, params);
    assert.deepEqual(search.json.hosts.map((host) => host.host), ['app-2.test']);
    assert.equal(search.json.page.total, 1);

    const unknown = await get(
      actor,
      clientHostsListRoute,
      '/api/v1/admin/realms/acme/clients/does-not-exist/hosts',
      { realm: 'acme', clientId: 'does-not-exist' }
    );
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'client_not_found');
  });
});

test('subresource lists reject invalid pagination parameters with 400', async () => {
  await withAdminApi(async (systemDb) => {
    await createRealm({ slug: 'acme', displayName: 'Acme' });
    const actor = await makeActor(systemDb, { username: 'sysadmin', isSystemAdmin: true });
    const endpoints = [
      { route: hostsListRoute, path: '/api/v1/admin/realms/acme/hosts', params: { realm: 'acme' } },
      {
        route: domainsListRoute,
        path: '/api/v1/admin/realms/acme/email-domains',
        params: { realm: 'acme' },
      },
      {
        route: clientsListRoute,
        path: '/api/v1/admin/realms/acme/clients',
        params: { realm: 'acme' },
      },
      {
        route: providersListRoute,
        path: '/api/v1/admin/realms/acme/providers',
        params: { realm: 'acme' },
      },
      {
        route: clientHostsListRoute,
        path: '/api/v1/admin/realms/acme/clients/api-app/hosts',
        params: { realm: 'acme', clientId: 'api-app' },
      },
    ];

    for (const endpoint of endpoints) {
      for (const query of ['limit=0', 'offset=-1', `q=${'x'.repeat(129)}`]) {
        const response = await get(actor, endpoint.route, `${endpoint.path}?${query}`, endpoint.params);
        assert.equal(response.status, 400, `expected 400 for ${endpoint.path}?${query}`);
        assert.equal(response.json.error.code, 'invalid_request');
      }
    }
  });
});
