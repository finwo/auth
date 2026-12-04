import test from 'node:test';
import assert from 'node:assert/strict';

import {
  activeSessionId,
  clearBans,
  clearConsent,
  insertRefreshToken,
  locationQuery,
  pkce,
  realmId,
  setAdminConsent,
  userId,
  withRealmDatabase,
  withSystemDatabase,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP app bans', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    globex,
    origin,
    env,
    completeAuthorization,
    accessToken,
    adminToken,
  } = harness;

  try {
    await t.test('exact app bans block authorization, code exchange and userinfo', async () => {
      const aliceId = userId(env, 'alice');
      const acmeId = realmId(env, 'acme');
      const itId = userId(env, 'acme-it');
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
      clearBans(env, { username: 'alice', realm: 'acme' });
      const admin = await adminToken('it@acme.test');

      try {
        const alice = await accessToken(acme, {
          clientId: 'internal-app',
          identifier: 'alice@acme.test',
          redirectUri,
        });
        const beforeUserinfo = await acme({
          path: '/oidc/internal-app/userinfo',
          bearer: alice.access_token,
        });
        assert.equal(beforeUserinfo.status, 200);

        const { verifier, challenge } = pkce();
        const authorizePath =
          `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
          `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile` +
          `&state=exact-ban-code&code_challenge=${challenge}` +
          `&code_challenge_method=S256`;
        const approved = await completeAuthorization(acme, {
          path: authorizePath,
          cookie: alice.cookie,
          clientId: 'internal-app',
        });
        const code = locationQuery(approved.response).searchParams.get('code');
        assert.ok(code);

        const sessionId = activeSessionId(env, alice.cookie);
        const refreshId = insertRefreshToken(env, {
          sessionId,
          userId: aliceId,
          realmId: acmeId,
          clientId: 'internal-app',
        });

        const ban = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans`,
          bearer: admin.access_token,
          body: { client_id: 'internal-app' },
        });
        assert.equal(ban.status, 200);
        assert.equal(ban.json.ok, true);
        assert.equal(ban.json.ban.user_id, aliceId);
        assert.equal(ban.json.ban.client_id, 'internal-app');
        assert.equal(ban.json.ban.created_by, itId);
        assert.ok(ban.json.ban.created_at);

        const duplicate = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans`,
          bearer: admin.access_token,
          body: { client_id: 'internal-app' },
        });
        assert.equal(duplicate.status, 200);
        assert.equal(duplicate.json.ban.created_at, ban.json.ban.created_at);

        const stored = withRealmDatabase(env, 'acme', (database) =>
          database
            .prepare(
              'SELECT user_id, client_id, created_by, created_at FROM app_bans WHERE user_id = ? AND client_id = ?'
            )
            .get(aliceId, 'internal-app')
        );
        assert.equal(stored.created_by, itId);

        const storedRefresh = withSystemDatabase(env, (database) =>
          database.prepare('SELECT revoked_at FROM refresh_tokens WHERE id = ?').get(refreshId)
        );
        assert.ok(storedRefresh.revoked_at);

        withSystemDatabase(env, (database) => {
          database
            .prepare(
              `UPDATE client_consents
                  SET revoked_at = NULL
                WHERE user_id = ? AND realm_id = ? AND client_id = 'internal-app'`
            )
            .run(aliceId, acmeId);
        });

        const bannedUserinfo = await acme({
          path: '/oidc/internal-app/userinfo',
          bearer: alice.access_token,
        });
        assert.equal(bannedUserinfo.status, 401);
        assert.equal(bannedUserinfo.json.error, 'invalid_token');

        const tokenResponse = await acme({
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
        assert.equal(tokenResponse.status, 400);
        assert.equal(tokenResponse.json.error, 'invalid_grant');

        const denied = await acme({ path: authorizePath, cookie: alice.cookie });
        assert.equal(denied.status, 302);
        assert.equal(locationQuery(denied).searchParams.get('error'), 'access_denied');

        const adminSessions = await identity({
          path: '/api/v1/admin/realms/acme/sessions',
          bearer: admin.access_token,
        });
        assert.equal(adminSessions.status, 200);

        const revoked = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/consents/internal-app`,
          bearer: admin.access_token,
        });
        assert.equal(revoked.status, 200);

        const unbanned = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans/internal-app`,
          bearer: admin.access_token,
        });
        assert.equal(unbanned.status, 200);
        assert.equal(unbanned.json.removed, true);

        const prompt = await acme({ path: authorizePath, cookie: alice.cookie });
        assert.equal(prompt.status, 302);
        assert.equal(locationQuery(prompt).pathname, '/oidc/internal-app/consent');
      } finally {
        clearBans(env, { username: 'alice', realm: 'acme' });
        clearConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'internal-app',
        });
      }
    });

    await t.test('wildcard app bans block every client in the realm only', async () => {
      const aliceId = userId(env, 'alice');
      const acmeId = realmId(env, 'acme');
      const acmeRedirect = `${origin('app.acme.localhost')}/callback`;
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
      clearConsent(env, {
        username: 'alice',
        realm: 'acme',
        clientId: 'acme-public-app',
      });
      clearConsent(env, {
        username: 'alice',
        realm: 'globex',
        clientId: 'globex-members-app',
      });
      clearBans(env, { username: 'alice', realm: 'acme' });
      const admin = await adminToken('it@acme.test');

      try {
        const alice = await accessToken(acme, {
          clientId: 'internal-app',
          identifier: 'alice@acme.test',
          redirectUri: acmeRedirect,
        });
        const account = await accessToken(acme, {
          clientId: 'account',
          identifier: 'alice@acme.test',
          redirectUri: `${origin('acme.localhost')}/app/account/callback`,
        });
        assert.ok(account.refresh_token);

        const ban = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans`,
          bearer: admin.access_token,
          body: { client_id: '*' },
        });
        assert.equal(ban.status, 200);
        assert.equal(ban.json.ban.client_id, '*');

        const accountRefresh = withSystemDatabase(env, (database) =>
          database
            .prepare(
              `SELECT revoked_at
                 FROM refresh_tokens
                WHERE user_id = ? AND realm_id = ? AND client_id = 'account'
                ORDER BY created_at DESC
                LIMIT 1`
            )
            .get(aliceId, acmeId)
        );
        assert.equal(accountRefresh.revoked_at, null);

        const accountRefreshed = await acme({
          method: 'POST',
          path: '/oidc/account/token',
          form: {
            grant_type: 'refresh_token',
            client_id: 'account',
            refresh_token: account.refresh_token,
          },
        });
        assert.equal(accountRefreshed.status, 200);
        assert.ok(accountRefreshed.json.access_token);

        const internal = pkce();
        const internalPath =
          `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
          `&redirect_uri=${encodeURIComponent(acmeRedirect)}&scope=openid%20profile` +
          `&state=wildcard-internal&code_challenge=${internal.challenge}` +
          `&code_challenge_method=S256`;
        const deniedInternal = await acme({ path: internalPath, cookie: alice.cookie });
        assert.equal(deniedInternal.status, 302);
        assert.equal(
          locationQuery(deniedInternal).searchParams.get('error'),
          'access_denied'
        );

        const publicRequest = pkce();
        const publicPath =
          `/oidc/acme-public-app/authorize?response_type=code` +
          `&client_id=acme-public-app&redirect_uri=${encodeURIComponent(
            `${origin('public.localhost')}/callback`
          )}&scope=openid&state=wildcard-public` +
          `&code_challenge=${publicRequest.challenge}&code_challenge_method=S256`;
        const deniedPublic = await acme({ path: publicPath, cookie: alice.cookie });
        assert.equal(deniedPublic.status, 302);
        assert.equal(locationQuery(deniedPublic).searchParams.get('error'), 'access_denied');

        const globexToken = await accessToken(globex, {
          clientId: 'globex-members-app',
          identifier: 'alice@acme.test',
          redirectUri: `${origin('members.localhost')}/callback`,
        });
        assert.ok(globexToken.access_token);

        const removed = await identity({
          method: 'DELETE',
          path: `/api/v1/admin/realms/acme/users/${aliceId}/bans/*`,
          bearer: admin.access_token,
        });
        assert.equal(removed.status, 200);
        assert.equal(removed.json.removed, true);

        const next = pkce();
        const nextPath =
          `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
          `&redirect_uri=${encodeURIComponent(acmeRedirect)}&scope=openid%20profile` +
          `&state=wildcard-unbanned&code_challenge=${next.challenge}` +
          `&code_challenge_method=S256`;
        const prompt = await acme({ path: nextPath, cookie: alice.cookie });
        assert.equal(prompt.status, 302);
        assert.equal(locationQuery(prompt).pathname, '/oidc/internal-app/consent');
      } finally {
        clearBans(env, { username: 'alice', realm: 'acme' });
        clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
        clearConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'acme-public-app',
        });
        clearConsent(env, {
          username: 'alice',
          realm: 'globex',
          clientId: 'globex-members-app',
        });
      }
    });

    await t.test('admin user directory and app restrictions are realm scoped', async () => {
      const admin = await adminToken('it@acme.test');
      const systemAdmin = await adminToken();
      const aliceId = userId(env, 'alice');
      const acmeId = realmId(env, 'acme');
      const adminId = userId(env, 'admin');

      clearBans(env, { username: 'alice', realm: 'acme' });
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
      clearConsent(env, {
        username: 'alice',
        realm: 'acme',
        clientId: 'acme-members-app',
      });

      try {
        setAdminConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'internal-app',
          scopes: 'openid profile',
          grantedVia: 'trusted',
        });
        const revokedAt = setAdminConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'acme-members-app',
          scopes: '',
          revokedAt: Date.now(),
        });

        withRealmDatabase(env, 'acme', (database) => {
          database
            .prepare(
              `INSERT INTO app_bans (user_id, client_id, created_by, created_at)
               VALUES (?, ?, ?, ?)`
            )
            .run(aliceId, 'internal-app', userId(env, 'acme-it'), Date.now());
        });

        const acmeUsers = await identity({
          path: '/api/v1/admin/realms/acme/users',
          bearer: admin.access_token,
        });
        assert.equal(acmeUsers.status, 200);
        assert.deepEqual(
          acmeUsers.json.users.map((user) => user.username).sort(),
          ['acme-it', 'alice', 'guest']
        );

        const acmeAlice = acmeUsers.json.users.find((user) => user.username === 'alice');
        assert.equal(acmeAlice.relationship, 'home');
        assert.equal(acmeAlice.membership_status, 'active');
        assert.equal(acmeAlice.email, 'alice@acme.test');
        assert.equal(acmeAlice.banned, true);
        assert.equal(acmeAlice.ban_count, 1);

        const acmeAdminUser = acmeUsers.json.users.find((user) => user.username === 'acme-it');
        assert.deepEqual(acmeAdminUser.roles, ['realm-admin']);

        const acmeGuest = acmeUsers.json.users.find((user) => user.username === 'guest');
        assert.equal(acmeGuest.relationship, 'guest');

        const globexUsers = await identity({
          path: '/api/v1/admin/realms/globex/users',
          bearer: systemAdmin.access_token,
        });
        assert.equal(globexUsers.status, 200);
        assert.deepEqual(
          globexUsers.json.users.map((user) => user.username).sort(),
          ['alice', 'contractor']
        );

        const detail = await identity({
          path: `/api/v1/admin/realms/acme/users/${aliceId}`,
          bearer: admin.access_token,
        });
        assert.equal(detail.status, 200);
        assert.equal(detail.json.user.id, aliceId);
        assert.equal(detail.json.user.relationship, 'home');
        assert.equal(detail.json.user.home_realm_id, acmeId);
        assert.equal(detail.json.user.banned, true);

        const internalConsent = detail.json.consents.find(
          (consent) => consent.client_id === 'internal-app'
        );
        assert.equal(internalConsent.active, true);
        assert.equal(internalConsent.granted_via, 'trusted');
        assert.deepEqual(internalConsent.scopes, ['openid', 'profile']);
        assert.equal(internalConsent.client_name, 'Internal App');

        const revokedConsent = detail.json.consents.find(
          (consent) => consent.client_id === 'acme-members-app'
        );
        assert.equal(revokedConsent.active, false);
        assert.equal(revokedConsent.revoked_at, revokedAt);
        assert.deepEqual(revokedConsent.scopes, []);

        const ban = detail.json.bans.find((item) => item.client_id === 'internal-app');
        assert.equal(ban.client_name, 'Internal App');
        assert.equal(ban.created_by_username, 'acme-it');

        const outsiderDetail = await identity({
          path: `/api/v1/admin/realms/acme/users/${adminId}`,
          bearer: admin.access_token,
        });
        assert.equal(outsiderDetail.status, 404);
        assert.equal(outsiderDetail.json.error.code, 'user_not_found');

        const outsiderBan = await identity({
          method: 'POST',
          path: `/api/v1/admin/realms/acme/users/${adminId}/bans`,
          bearer: admin.access_token,
          body: { client_id: '*' },
        });
        assert.equal(outsiderBan.status, 404);
        assert.equal(outsiderBan.json.error.code, 'user_not_found');
        assert.equal(
          withRealmDatabase(env, 'acme', (database) =>
            database.prepare('SELECT COUNT(*) AS count FROM app_bans WHERE user_id = ?').get(adminId).count
          ),
          0
        );
      } finally {
        clearBans(env, { username: 'alice', realm: 'acme' });
        clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
        clearConsent(env, {
          username: 'alice',
          realm: 'acme',
          clientId: 'acme-members-app',
        });
      }
    });

  } finally {
    await harness.close();
  }
});
