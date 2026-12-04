import test from 'node:test';
import assert from 'node:assert/strict';

import {
  maxAge,
  mergeCookies,
  responseCookies,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP password login and session cookies', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    globex,
    app,
  } = harness;

  try {
    await t.test('identifier resolution selects password or upstream OIDC', async () => {
      const password = await acme({
        method: 'POST',
        path: '/api/v1/login/resolve',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test' },
      });
      assert.equal(password.status, 200);
      assert.equal(password.json.next, 'password');

      const upstream = await acme({
        method: 'POST',
        path: '/api/v1/login/resolve',
        body: { client_id: 'internal-app', identifier: 'someone@sso.acme.test' },
      });
      assert.equal(upstream.status, 200);
      assert.equal(upstream.json.next, 'oidc');
      assert.equal(upstream.json.provider.display_name, 'Example SSO');
    });

    await t.test('password login creates a realm session with the short cookie', async () => {
      const response = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.json.user.username, 'alice');
      assert.equal(maxAge(response), 12 * 60 * 60);
      assert.ok(responseCookies(response)[0].startsWith('auth_session='));

      const cookie = mergeCookies('', response);
      const session = await acme({ path: '/api/v1/session', cookie });
      assert.equal(session.status, 200);
      assert.equal(session.json.user.username, 'alice');
      assert.equal(session.json.scope.type, 'realm');
      assert.equal(session.json.scope.host, 'acme.localhost');
      assert.equal(session.json.realm.slug, 'acme');
    });

    await t.test('canonical and client hosts create their own session scopes', async () => {
      const canonical = await identity({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      assert.equal(canonical.status, 200);
      const canonicalCookie = mergeCookies('', canonical);
      const canonicalSession = await identity({
        path: '/api/v1/session',
        cookie: canonicalCookie,
      });
      assert.equal(canonicalSession.status, 200);
      assert.equal(canonicalSession.json.scope.type, 'global');
      assert.equal(canonicalSession.json.scope.host, 'identity.test');
      assert.equal(canonicalSession.json.realm, null);

      const client = await app({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      assert.equal(client.status, 200);
      const clientSession = await app({
        path: '/api/v1/session',
        cookie: mergeCookies('', client),
      });
      assert.equal(clientSession.status, 200);
      assert.equal(clientSession.json.scope.type, 'client');
      assert.equal(clientSession.json.scope.host, 'app.acme.localhost');
      assert.equal(clientSession.json.scope.client_id, 'internal-app');
      assert.equal(clientSession.json.realm.slug, 'acme');
    });

    await t.test('sessions are scoped to their host and old cookies are rejected', async () => {
      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      const cookie = mergeCookies('', login);
      const token = cookie.slice('auth_session='.length);

      const wrongHost = await globex({ path: '/api/v1/session', cookie });
      assert.equal(wrongHost.status, 401);

      const oldCookie = `auth_session_acme=${token}`;
      const oldStyle = await acme({ path: '/api/v1/session', cookie: oldCookie });
      assert.equal(oldStyle.status, 401);
    });

    await t.test('long sessions are only issued when requested', async () => {
      const response = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'internal-app',
          identifier: 'alice@acme.test',
          password: 'demo',
          long_session: true,
        },
      });
      assert.equal(response.status, 200);
      assert.equal(maxAge(response), 7 * 24 * 60 * 60);
    });

    await t.test('bad credentials are generic', async () => {
      const response = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'wrong' },
      });
      assert.equal(response.status, 401);
      assert.equal(response.json.error.code, 'invalid_credentials');
    });

    await t.test('membership is required where the client demands it', async () => {
      const denied = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'acme-members-app',
          identifier: 'contractor@personal.test',
          password: 'demo',
        },
      });
      assert.equal(denied.status, 401);

      const allowed = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'acme-public-app',
          identifier: 'guest@personal.test',
          password: 'demo',
        },
      });
      assert.equal(allowed.status, 200);
    });

    await t.test('password login is rejected for upstream-mapped domains', async () => {
      const response = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'someone@sso.acme.test', password: 'demo' },
      });
      assert.equal(response.status, 403);
      assert.equal(response.json.error.code, 'provider_required');
    });

    await t.test('guests can hold realm-admin roles', async () => {
      const response = await globex({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'globex-members-app',
          identifier: 'contractor@personal.test',
          password: 'demo',
        },
      });
      assert.equal(response.status, 200);
      const session = await globex({
        path: '/api/v1/session',
        cookie: mergeCookies('', response),
      });
      assert.equal(session.status, 200);
      assert.ok(session.json.roles.includes('realm-admin'));
    });

    await t.test('logout removes only the current host session', async () => {
      const acmeLogin = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      const acmeCookie = mergeCookies('', acmeLogin);

      const globexLogin = await globex({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'globex-members-app',
          identifier: 'contractor@personal.test',
          password: 'demo',
        },
      });
      const globexCookie = mergeCookies('', globexLogin);

      const logout = await acme({
        method: 'POST',
        path: '/api/v1/logout',
        body: {},
        cookie: acmeCookie,
      });
      assert.equal(logout.status, 200);

      const acmeSession = await acme({ path: '/api/v1/session', cookie: acmeCookie });
      assert.equal(acmeSession.status, 401);

      const globexSession = await globex({ path: '/api/v1/session', cookie: globexCookie });
      assert.equal(globexSession.status, 200);
    });

    await t.test('sessions require a cookie', async () => {
      const response = await acme({ path: '/api/v1/session' });
      assert.equal(response.status, 401);
      assert.equal(response.json.error.code, 'not_authenticated');
    });

  } finally {
    await harness.close();
  }
});
