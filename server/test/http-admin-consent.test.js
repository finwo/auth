import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearBans,
  clearConsent,
  locationQuery,
  mergeCookies,
  pkce,
  setConsentMode,
  userId,
  withSystemDatabase,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP admin consent and ban scope APIs', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    origin,
    env,
    accessToken,
    adminToken,
  } = harness;

  try {
    await t.test('admin consent revocation applies to realm users and forces consent', async () => {
      const aliceId = userId(env, 'alice');
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
      const admin = await adminToken('it@acme.test');
      const redirectUri = `${origin('app.acme.localhost')}/callback`;

      try {
        const alice = await accessToken(acme, {
          clientId: 'internal-app',
          identifier: 'alice@acme.test',
          redirectUri,
        });

        const before = withSystemDatabase(env, (database) =>
          database
            .prepare(
              `SELECT revoked_at
                 FROM client_consents
                WHERE user_id = ?
                  AND realm_id = (SELECT id FROM realms WHERE slug = 'acme')
                  AND client_id = 'internal-app'`
            )
            .get(aliceId)
        );
        assert.equal(before.revoked_at, null);

        const revoked = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/internal-app`,
          bearer: admin.access_token,
        });
        assert.equal(revoked.status, 200);
        assert.equal(revoked.json.ok, true);
        assert.equal(revoked.json.consent.client_id, 'internal-app');
        assert.ok(revoked.json.consent.revoked_at);
        assert.deepEqual(revoked.json.consent.scopes, ['openid', 'profile']);

        const repeated = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/internal-app`,
          bearer: admin.access_token,
        });
        assert.equal(repeated.status, 200);

        const { challenge } = pkce();
        const authorizePath =
          `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
          `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile` +
          `&state=admin-revoked&code_challenge=${challenge}&code_challenge_method=S256`;
        const prompt = await acme({ path: authorizePath, cookie: alice.cookie });
        assert.equal(prompt.status, 302);
        assert.equal(locationQuery(prompt).pathname, '/oidc/internal-app/consent');
      } finally {
        clearConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'internal-app',
        });
      }
    });

    await t.test('admin consent revocation forces a prompt for trusted clients', async () => {
      setConsentMode(env, {
        realm: 'acme',
        clientId: 'acme-members-app',
        mode: 'trusted',
      });
      clearConsent(env, {
        username: 'alice',
        realm: 'acme',
        clientId: 'acme-members-app',
      });
      const aliceId = userId(env, 'alice');
      const admin = await adminToken('it@acme.test');

      try {
        const revoked = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/acme-members-app`,
          bearer: admin.access_token,
        });
        assert.equal(revoked.status, 200);
        assert.ok(revoked.json.consent.revoked_at);

        const login = await acme({
          method: 'POST',
          path: '/api/v1/login/password',
          body: {
            client_id: 'acme-members-app',
            identifier: 'alice@acme.test',
            password: 'demo',
          },
        });
        const jar = mergeCookies('', login);
        const { challenge } = pkce();
        const authorizePath =
          `/oidc/acme-members-app/authorize?response_type=code` +
          `&client_id=acme-members-app&redirect_uri=${encodeURIComponent(
            `${origin('members.localhost')}/callback`
          )}&scope=openid%20email&state=trusted-revoked` +
          `&code_challenge=${challenge}&code_challenge_method=S256`;
        const prompt = await acme({ path: authorizePath, cookie: jar });
        assert.equal(prompt.status, 302);
        assert.equal(
          locationQuery(prompt).pathname,
          '/oidc/acme-members-app/consent'
        );
      } finally {
        setConsentMode(env, {
          realm: 'acme',
          clientId: 'acme-members-app',
          mode: 'remembered',
        });
        clearConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'acme-members-app',
        });
      }
    });

    await t.test('admin consent and ban APIs enforce target scope', async () => {
      const aliceId = userId(env, 'alice');
      const admin = await adminToken('it@acme.test');

      try {
        const crossRealm = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/globex/users/${aliceId}/consents/globex-members-app`,
          bearer: admin.access_token,
        });
        assert.equal(crossRealm.status, 403);

        const unknownUser = await identity({
          method: 'DELETE',
          path: '/api/v1/admin/realms/acme/users/missing-user/consents/internal-app',
          bearer: admin.access_token,
        });
        assert.equal(unknownUser.status, 404);
        assert.equal(unknownUser.json.error.code, 'user_not_found');

        const crossClient = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/globex-members-app`,
          bearer: admin.access_token,
        });
        assert.equal(crossClient.status, 404);
        assert.equal(crossClient.json.error.code, 'client_not_found');

        const systemClient = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/admin`,
          bearer: admin.access_token,
        });
        assert.equal(systemClient.status, 404);
        assert.equal(systemClient.json.error.code, 'client_not_found');

        const missingBody = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans`,
          bearer: admin.access_token,
        });
        assert.equal(missingBody.status, 400);
        assert.equal(missingBody.json.error.code, 'invalid_request');

        const missingBan = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans/internal-app`,
          bearer: admin.access_token,
        });
        assert.equal(missingBan.status, 404);
        assert.equal(missingBan.json.error.code, 'ban_not_found');

        const systemAdmin = await adminToken();
        const systemBan = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/globex/users/${aliceId}/bans`,
          bearer: systemAdmin.access_token,
          body: { client_id: '*' },
        });
        assert.equal(systemBan.status, 200);
        assert.equal(systemBan.json.ban.client_id, '*');

        const systemUnban = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/globex/users/${aliceId}/bans/*`,
          bearer: systemAdmin.access_token,
        });
        assert.equal(systemUnban.status, 200);
      } finally {
        clearBans(env, { username: 'alice', realm: 'acme' });
        clearBans(env, { username: 'alice', realm: 'globex' });
        clearConsent(env, {
          username: 'alice',
          realm: 'globex',
          clientId: 'globex-members-app',
        });
      }
    });

  } finally {
    await harness.close();
  }
});
