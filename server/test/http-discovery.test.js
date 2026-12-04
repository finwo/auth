import test from 'node:test';
import assert from 'node:assert/strict';

import {
  request,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP realm, client and host discovery', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    globex,
    app,
    origin,
    publicUrl,
    port,
  } = harness;

  try {
    await t.test('realm metadata is served for a realm hostname', async () => {
      const response = await acme({ path: '/api/v1/realm' });
      assert.equal(response.status, 200);
      assert.equal(response.json.slug, 'acme');
      assert.equal(response.json.allow_session_duration_choice, true);
    });

    await t.test('hostname wins over a conflicting path slug', async () => {
      const response = await acme({ path: '/api/v1/realm?realm=globex' });
      assert.equal(response.status, 404);
      assert.equal(response.json.error.code, 'unknown_realm');
    });

    await t.test('client discovery works on identity, realm and client hosts', async () => {
      const canonical = await identity({
        path: '/oidc/internal-app/openid-configuration',
      });
      assert.equal(canonical.status, 200);
      assert.equal(canonical.json.client_id, 'internal-app');
      assert.equal(canonical.json.issuer, `${publicUrl}/oidc/acme`);
      assert.equal(
        canonical.json.authorization_endpoint,
        `${origin('identity.test')}/oidc/internal-app/authorize`
      );

      const realmHost = await acme({ path: '/oidc/internal-app/openid-configuration' });
      assert.equal(realmHost.status, 200);
      assert.equal(
        realmHost.json.token_endpoint,
        `${origin('acme.localhost')}/oidc/internal-app/token`
      );

      const clientHost = await app({ path: '/oidc/openid-configuration' });
      assert.equal(clientHost.status, 200);
      assert.equal(clientHost.json.client_id, 'internal-app');
      assert.equal(clientHost.json.token_endpoint, `${origin('app.acme.localhost')}/oidc/token`);
    });

    await t.test('realm slugs are not accepted in OIDC paths', async () => {
      const oldCanonical = await identity({
        path: '/oidc/acme/internal-app/openid-configuration',
      });
      assert.equal(oldCanonical.status, 404);

      const oldRealmHost = await acme({
        path: '/oidc/acme/internal-app/openid-configuration',
      });
      assert.equal(oldRealmHost.status, 404);
    });

    await t.test('client-to-realm mappings enforce host and canonical routing', async () => {
      const mismatch = await globex({ path: '/oidc/internal-app/openid-configuration' });
      assert.equal(mismatch.status, 404);
      assert.equal(mismatch.json.error.code, 'unknown_client');

      const unknownCanonicalHost = await request(port, {
        host: `unknown.test:${port}`,
        path: '/oidc/internal-app/openid-configuration',
      });
      assert.equal(unknownCanonicalHost.status, 404);

      const otherRealm = await identity({
        path: '/oidc/globex-members-app/openid-configuration',
      });
      assert.equal(otherRealm.status, 200);
      assert.equal(otherRealm.json.issuer, `${publicUrl}/oidc/globex`);
    });

    await t.test('system clients are discoverable on their allowed hosts', async () => {
      const admin = await identity({ path: '/oidc/admin/openid-configuration' });
      assert.equal(admin.status, 200);
      assert.equal(admin.json.system_client, true);
      assert.equal(admin.json.access_mode, 'admin');
      assert.equal(admin.json.issuer, publicUrl);

      const adminRealm = await acme({ path: '/oidc/admin/openid-configuration' });
      assert.equal(adminRealm.status, 404);

      const account = await identity({ path: '/oidc/account/openid-configuration' });
      assert.equal(account.status, 200);
      assert.equal(account.json.system_client, true);
      assert.equal(account.json.access_mode, 'public');

      const accountRealm = await acme({ path: '/oidc/account/openid-configuration' });
      assert.equal(accountRealm.status, 200);
      assert.equal(accountRealm.json.system_client, true);
    });

    await t.test('unknown hosts are rejected by auth and session APIs', async () => {
      const unknown = (options = {}) =>
        request(port, { host: `unknown.test:${port}`, ...options });

      const login = await unknown({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      assert.equal(login.status, 404);

      const session = await unknown({ path: '/api/v1/session' });
      assert.equal(session.status, 404);
    });

  } finally {
    await harness.close();
  }
});
