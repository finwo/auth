import test from 'node:test';
import assert from 'node:assert/strict';

import {
  locationQuery,
  mergeCookies,
  pkce,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP confidential client secrets', async (t) => {
  const harness = await createHttpHarness();
  const {
    acme,
    origin,
    completeAuthorization,
    adminToken,
    adminRequest,
    createAdminClient,
    updateAdminClient,
    deleteAdminClient,
    authorizeCodeForClient,
  } = harness;

  try {
    await t.test('admin clients rotate confidential client secrets', async () => {
      const admin = await adminToken('it@acme.test');
      const clientId = 'admin-created-confidential';
      const redirectUri = `${origin('created-conf.localhost')}/callback`;
      try {
        const created = await createAdminClient(admin, 'acme', {
          client_id: clientId,
          name: 'Admin Created Confidential',
          access_mode: 'members',
          token_endpoint_auth_method: 'client_secret_basic',
          redirect_uris: [redirectUri],
        });
        assert.equal(created.status, 200);
        assert.match(created.json.client_secret, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(created.json.client.has_secret, true);

        const initial = await authorizeCodeForClient(acme, {
          clientId,
          identifier: 'alice@acme.test',
          redirectUri,
          state: 'conf-initial',
        });
        const initialToken = await acme({
          method: 'POST',
          path: `/oidc/${clientId}/token`,
          form: {
            grant_type: 'authorization_code',
            code: initial.code,
            redirect_uri: redirectUri,
            code_verifier: initial.verifier,
          },
          headers: {
            authorization: `Basic ${Buffer.from(`${clientId}:${created.json.client_secret}`).toString('base64')}`,
          },
        });
        assert.equal(initialToken.status, 200);

        const rotated = await adminRequest(admin, {
          method: 'POST',
          path: `/api/v1/admin/realms/acme/clients/${clientId}/secret`,
        });
        assert.equal(rotated.status, 200);
        assert.match(rotated.json.client_secret, /^[A-Za-z0-9_-]{43}$/);
        assert.notEqual(rotated.json.client_secret, created.json.client_secret);
        assert.equal(rotated.json.client.token_endpoint_auth_method, 'client_secret_basic');

        const second = await authorizeCodeForClient(acme, {
          clientId,
          identifier: 'alice@acme.test',
          redirectUri,
          state: 'conf-old-secret',
        });
        const oldDenied = await acme({
          method: 'POST',
          path: `/oidc/${clientId}/token`,
          form: {
            grant_type: 'authorization_code',
            code: second.code,
            redirect_uri: redirectUri,
            code_verifier: second.verifier,
          },
          headers: {
            authorization: `Basic ${Buffer.from(`${clientId}:${created.json.client_secret}`).toString('base64')}`,
          },
        });
        assert.equal(oldDenied.status, 401);
        assert.equal(oldDenied.json.error, 'invalid_client');

        const newAllowed = await acme({
          method: 'POST',
          path: `/oidc/${clientId}/token`,
          form: {
            grant_type: 'authorization_code',
            code: second.code,
            redirect_uri: redirectUri,
            code_verifier: second.verifier,
          },
          headers: {
            authorization: `Basic ${Buffer.from(`${clientId}:${rotated.json.client_secret}`).toString('base64')}`,
          },
        });
        assert.equal(newAllowed.status, 200);

        const cleared = await updateAdminClient(admin, 'acme', clientId, {
          token_endpoint_auth_method: 'none',
        });
        assert.equal(cleared.status, 200);
        assert.equal(cleared.json.client.has_secret, false);
        assert.equal(cleared.json.client.require_pkce, true);

        const discovery = await acme({ path: `/oidc/${clientId}/openid-configuration` });
        assert.deepEqual(discovery.json.token_endpoint_auth_methods_supported, ['none']);

        const publicAccess = await authorizeCodeForClient(acme, {
          clientId,
          identifier: 'alice@acme.test',
          redirectUri,
          state: 'conf-to-public',
        });
        const publicToken = await acme({
          method: 'POST',
          path: `/oidc/${clientId}/token`,
          form: {
            grant_type: 'authorization_code',
            code: publicAccess.code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: publicAccess.verifier,
          },
        });
        assert.equal(publicToken.status, 200);
      } finally {
        const cleanup = await deleteAdminClient(admin, 'acme', clientId);
        assert.ok(cleanup.status === 200 || cleanup.status === 404);
      }
    });

    await t.test('confidential clients authenticate with client_secret_basic', async () => {
      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('confidential.localhost')}/callback`;
      const authorizePath =
        `/oidc/confidential-app/authorize?response_type=code&client_id=confidential-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=state-4&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await acme({ path: authorizePath });
      let jar = mergeCookies('', first);
      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'confidential-app', identifier: 'alice@acme.test', password: 'demo' },
        cookie: jar,
      });
      jar = mergeCookies(jar, login);
      const second = await completeAuthorization(acme, {
        path: authorizePath,
        cookie: jar,
        clientId: 'confidential-app',
      });
      const code = locationQuery(second.response).searchParams.get('code');

      const tokenResponse = await acme({
        method: 'POST',
        path: '/oidc/confidential-app/token',
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        headers: {
          authorization: `Basic ${Buffer.from('confidential-app:demo-secret').toString('base64')}`,
        },
      });
      assert.equal(tokenResponse.status, 200);
    });

  } finally {
    await harness.close();
  }
});
