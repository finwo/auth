import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, jwtVerify } from 'jose';

import {
  locationQuery,
  mergeCookies,
  pkce,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP OIDC authorization code flows', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    app,
    origin,
    publicUrl,
    env,
    completeAuthorization,
  } = harness;

  try {
    await t.test('authorization code flow issues verifiable tokens', async () => {
      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      const authorizePath =
        `/oidc/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile%20email` +
        `&state=state-1&nonce=nonce-1&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await app({ path: authorizePath });
      assert.equal(first.status, 302);
      assert.equal(locationQuery(first).pathname, '/oidc/login');
      let jar = mergeCookies('', first);

      const login = await app({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
        cookie: jar,
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.pending_auth_request, true);
      jar = mergeCookies(jar, login);

      const second = await completeAuthorization(app, {
        path: authorizePath,
        cookie: jar,
        clientId: 'internal-app',
      });
      assert.equal(second.response.status, 302);
      const redirected = locationQuery(second.response);
      assert.equal(redirected.origin + redirected.pathname, redirectUri);
      assert.equal(redirected.searchParams.get('state'), 'state-1');
      const code = redirected.searchParams.get('code');
      assert.ok(code);

      const tokenResponse = await app({
        method: 'POST',
        path: '/oidc/token',
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: 'internal-app',
          code_verifier: verifier,
        },
      });
      assert.equal(tokenResponse.status, 200);
      assert.ok(tokenResponse.json.id_token);
      assert.ok(tokenResponse.json.access_token);

      const jwks = await app({ path: '/oidc/jwks' });
      const keySet = createLocalJWKSet(jwks.json);
      const { payload } = await jwtVerify(tokenResponse.json.id_token, keySet, {
        issuer: `${publicUrl}/oidc/acme`,
        audience: 'internal-app',
      });
      assert.equal(payload.preferred_username, 'alice');
      assert.equal(payload.email, 'alice@acme.test');
      assert.equal(payload.nonce, 'nonce-1');

      const userinfo = await app({
        path: '/oidc/userinfo',
        bearer: tokenResponse.json.access_token,
      });
      assert.equal(userinfo.status, 200);
      assert.equal(userinfo.json.preferred_username, 'alice');

      const reuse = await app({
        method: 'POST',
        path: '/oidc/token',
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: 'internal-app',
          code_verifier: verifier,
        },
      });
      assert.equal(reuse.status, 400);
      assert.equal(reuse.json.error, 'invalid_grant');
    });

    await t.test('canonical realm-client flow resolves the realm from its mapping', async () => {
      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      const authorizePath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=state-canonical&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await identity({ path: authorizePath });
      assert.equal(first.status, 302);
      assert.equal(locationQuery(first).pathname, '/oidc/internal-app/login');
      let jar = mergeCookies('', first);

      const login = await identity({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'internal-app',
          identifier: 'alice@acme.test',
          password: 'demo',
        },
        cookie: jar,
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.pending_auth_request, true);
      jar = mergeCookies(jar, login);

      const second = await completeAuthorization(identity, {
        path: authorizePath,
        cookie: jar,
        clientId: 'internal-app',
      });
      assert.equal(second.response.status, 302);
      const redirected = locationQuery(second.response);
      assert.equal(redirected.searchParams.get('state'), 'state-canonical');
      const code = redirected.searchParams.get('code');
      assert.ok(code);

      const tokenResponse = await identity({
        method: 'POST',
        path: '/oidc/internal-app/token',
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: 'internal-app',
          code_verifier: verifier,
        },
      });
      assert.equal(tokenResponse.status, 200);

      const database = new DatabaseSync(env.AUTH_DATABASE_PATH, { readOnly: true });
      try {
        const binding = database
          .prepare(
            `SELECT COUNT(*) AS count
               FROM session_realms sr
               JOIN sessions s ON s.id = sr.session_id
               JOIN realms r ON r.id = sr.realm_id
              WHERE r.slug = 'acme' AND s.scope_type = 'global'`
          )
          .get();
        assert.equal(binding.count, 1);
      } finally {
        database.close();
      }
    });

    await t.test('public clients allow non-members through authorize', async () => {
      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('public.localhost')}/callback`;
      const authorizePath =
        `/oidc/acme-public-app/authorize?response_type=code&client_id=acme-public-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=state-2&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await acme({ path: authorizePath });
      assert.equal(first.status, 302);
      let jar = mergeCookies('', first);

      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: {
          client_id: 'acme-public-app',
          identifier: 'contractor@personal.test',
          password: 'demo',
        },
        cookie: jar,
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.pending_auth_request, true);
      jar = mergeCookies(jar, login);

      const second = await completeAuthorization(acme, {
        path: authorizePath,
        cookie: jar,
        clientId: 'acme-public-app',
      });
      assert.equal(second.response.status, 302);
      const code = locationQuery(second.response).searchParams.get('code');
      assert.ok(code);

      const tokenResponse = await acme({
        method: 'POST',
        path: '/oidc/acme-public-app/token',
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: 'acme-public-app',
          code_verifier: verifier,
        },
      });
      assert.equal(tokenResponse.status, 200);
    });

    await t.test('a new authorization request replaces a stale pending request', async () => {
      const redirectUri = `${origin('identity.test')}/app/admin/callback`;
      const stale = pkce();
      const fresh = pkce();
      const authorizePath = (state, challenge) =>
        `/oidc/admin/authorize?response_type=code&client_id=admin` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile` +
        `&state=${state}&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await identity({ path: authorizePath('stale', stale.challenge) });
      assert.equal(first.status, 302);
      let jar = mergeCookies('', first);

      const second = await identity({
        path: authorizePath('fresh', fresh.challenge),
        cookie: jar,
      });
      assert.equal(second.status, 302);
      const loginRedirect = locationQuery(second);
      assert.equal(loginRedirect.pathname, '/oidc/admin/login');
      assert.equal(loginRedirect.searchParams.get('error'), null);
      jar = mergeCookies(jar, second);

      const login = await identity({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'admin', identifier: 'admin@system.test', password: 'demo' },
        cookie: jar,
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.pending_auth_request, true);
      jar = mergeCookies(jar, login);

      const third = await identity({
        path: authorizePath('fresh', fresh.challenge).split('?')[0],
        cookie: jar,
      });
      assert.equal(third.status, 302);
      const redirected = locationQuery(third);
      assert.equal(redirected.searchParams.get('state'), 'fresh');
      assert.ok(redirected.searchParams.get('code'));
    });

  } finally {
    await harness.close();
  }
});
