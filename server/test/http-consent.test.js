import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearConsent,
  locationQuery,
  mergeCookies,
  pkce,
  setConsentMode,
  withSystemDatabase,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP client consent prompts', async (t) => {
  const harness = await createHttpHarness();
  const {
    acme,
    app,
    origin,
    publicUrl,
    env,
    completeAuthorization,
  } = harness;

  try {
    await t.test('remembered consent prompts once and can be denied', async () => {
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });

      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      let jar = mergeCookies('', login);

      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      const authorizePath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=consent-once&code_challenge=${challenge}&code_challenge_method=S256`;

      const prompt = await acme({ path: authorizePath, cookie: jar });
      assert.equal(prompt.status, 302);
      assert.equal(locationQuery(prompt).pathname, '/oidc/internal-app/consent');
      jar = mergeCookies(jar, prompt);

      const request = await acme({
        path: '/api/v1/consent?client_id=internal-app',
        cookie: jar,
      });
      assert.equal(request.status, 200);
      assert.equal(request.json.client.id, 'internal-app');
      assert.equal(request.json.user.username, 'alice');
      assert.ok(request.json.scopes.includes('email'));

      const allow = await acme({
        method: 'POST',
        path: '/api/v1/consent',
        body: { client_id: 'internal-app', decision: 'allow' },
        cookie: jar,
      });
      assert.equal(allow.status, 200);
      assert.equal(new URL(allow.json.redirect).pathname, '/oidc/internal-app/authorize');

      const approved = await acme({ path: authorizePath.split('?')[0], cookie: jar });
      assert.equal(approved.status, 302);
      assert.ok(locationQuery(approved).searchParams.get('code'));

      const stored = withSystemDatabase(env, (database) =>
        database
          .prepare(
            `SELECT scopes, granted_via, revoked_at
               FROM client_consents
              WHERE user_id = (SELECT id FROM users WHERE username = 'alice')
                AND client_id = 'internal-app'
                AND realm_id = (SELECT id FROM realms WHERE slug = 'acme')`
          )
          .get()
      );
      assert.equal(stored.granted_via, 'user');
      assert.equal(stored.revoked_at, null);
      assert.ok(stored.scopes.includes('email'));

      const repeat = pkce();
      const repeatPath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=consent-repeat&code_challenge=${repeat.challenge}&code_challenge_method=S256`;
      const direct = await acme({ path: repeatPath, cookie: jar });
      assert.equal(direct.status, 302);
      assert.ok(locationQuery(direct).searchParams.get('code'));

      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });
      const denied = pkce();
      const denyPath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=consent-deny&code_challenge=${denied.challenge}&code_challenge_method=S256`;
      const denyPrompt = await acme({ path: denyPath, cookie: jar });
      assert.equal(locationQuery(denyPrompt).pathname, '/oidc/internal-app/consent');
      jar = mergeCookies(jar, denyPrompt);

      const deny = await acme({
        method: 'POST',
        path: '/api/v1/consent',
        body: { client_id: 'internal-app', decision: 'deny' },
        cookie: jar,
      });
      assert.equal(deny.status, 200);
      const deniedRedirect = new URL(deny.json.redirect);
      assert.equal(deniedRedirect.searchParams.get('error'), 'access_denied');
      assert.equal(deniedRedirect.searchParams.get('state'), 'consent-deny');

      const missing = await acme({
        path: '/api/v1/consent?client_id=internal-app',
        cookie: jar,
      });
      assert.equal(missing.status, 400);
    });

    await t.test('consent scope upgrades require a new prompt', async () => {
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });

      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      let jar = mergeCookies('', login);
      const redirectUri = `${origin('app.acme.localhost')}/callback`;

      const base = pkce();
      const basePath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile` +
        `&state=scope-base&code_challenge=${base.challenge}&code_challenge_method=S256`;
      const approved = await completeAuthorization(acme, {
        path: basePath,
        cookie: jar,
        clientId: 'internal-app',
      });
      jar = approved.cookie;
      assert.ok(locationQuery(approved.response).searchParams.get('code'));

      const upgrade = pkce();
      const upgradePath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20profile%20email` +
        `&state=scope-upgrade&code_challenge=${upgrade.challenge}&code_challenge_method=S256`;
      const prompt = await acme({ path: upgradePath, cookie: jar });
      assert.equal(prompt.status, 302);
      assert.equal(locationQuery(prompt).pathname, '/oidc/internal-app/consent');
    });

    await t.test('trusted clients skip consent for home users but guests still prompt', async () => {
      setConsentMode(env, { realm: 'acme', clientId: 'acme-members-app', mode: 'trusted' });
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'acme-members-app' });
      try {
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
        const home = pkce();
        const homePath =
          `/oidc/acme-members-app/authorize?response_type=code&client_id=acme-members-app` +
          `&redirect_uri=${encodeURIComponent(`${origin('members.localhost')}/callback`)}` +
          `&scope=openid%20email&state=trusted-home` +
          `&code_challenge=${home.challenge}&code_challenge_method=S256`;
        const direct = await acme({ path: homePath, cookie: jar });
        assert.equal(direct.status, 302);
        assert.ok(locationQuery(direct).searchParams.get('code'));

        const stored = withSystemDatabase(env, (database) =>
          database
            .prepare(
              `SELECT granted_via
                 FROM client_consents
                WHERE user_id = (SELECT id FROM users WHERE username = 'alice')
                  AND client_id = 'acme-members-app'
                  AND realm_id = (SELECT id FROM realms WHERE slug = 'acme')`
            )
            .get()
        );
        assert.equal(stored.granted_via, 'trusted');

        setConsentMode(env, {
          realm: 'acme',
          clientId: 'acme-members-app',
          mode: 'remembered',
        });
        const changed = pkce();
        const changedPath =
          `/oidc/acme-members-app/authorize?response_type=code&client_id=acme-members-app` +
          `&redirect_uri=${encodeURIComponent(`${origin('members.localhost')}/callback`)}` +
          `&scope=openid%20email&state=trusted-changed` +
          `&code_challenge=${changed.challenge}&code_challenge_method=S256`;
        const prompt = await acme({ path: changedPath, cookie: jar });
        assert.equal(prompt.status, 302);
        assert.equal(locationQuery(prompt).pathname, '/oidc/acme-members-app/consent');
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

      setConsentMode(env, { realm: 'acme', clientId: 'acme-public-app', mode: 'trusted' });
      clearConsent(env, {
        username: 'contractor',
        realm: 'acme',
        clientId: 'acme-public-app',
      });
      try {
        const guest = pkce();
        const guestPath =
          `/oidc/acme-public-app/authorize?response_type=code&client_id=acme-public-app` +
          `&redirect_uri=${encodeURIComponent(`${origin('public.localhost')}/callback`)}` +
          `&scope=openid%20email&state=trusted-guest` +
          `&code_challenge=${guest.challenge}&code_challenge_method=S256`;
        const first = await acme({ path: guestPath });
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

        const prompt = await acme({ path: guestPath, cookie: jar });
        assert.equal(prompt.status, 302);
        assert.equal(locationQuery(prompt).pathname, '/oidc/acme-public-app/consent');
      } finally {
        setConsentMode(env, {
          realm: 'acme',
          clientId: 'acme-public-app',
          mode: 'remembered',
        });
        clearConsent(env, {
          username: 'contractor',
          realm: 'acme',
          clientId: 'acme-public-app',
        });
      }
    });

    await t.test('client-host account shows and revokes current app consent', async () => {
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });

      const login = await app({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      let jar = mergeCookies('', login);
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      const { challenge } = pkce();
      const authorizePath =
        `/oidc/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=client-consent&code_challenge=${challenge}&code_challenge_method=S256`;

      const prompt = await app({ path: authorizePath, cookie: jar });
      assert.equal(prompt.status, 302);
      assert.equal(locationQuery(prompt).pathname, '/oidc/consent');
      jar = mergeCookies(jar, prompt);

      const allow = await app({
        method: 'POST',
        path: '/api/v1/consent',
        body: { client_id: 'internal-app', decision: 'allow' },
        cookie: jar,
      });
      assert.equal(allow.status, 200);
      const approved = await app({ path: authorizePath.split('?')[0], cookie: jar });
      assert.ok(locationQuery(approved).searchParams.get('code'));

      const current = await app({
        path: '/api/v1/account/clients/internal-app/consent',
        cookie: jar,
      });
      assert.equal(current.status, 200);
      assert.equal(current.json.active, true);
      assert.equal(current.json.client.id, 'internal-app');
      assert.equal(current.json.account_url, `${publicUrl}/app/account`);

      const wrongClient = await app({
        path: '/api/v1/account/clients/acme-members-app/consent',
        cookie: jar,
      });
      assert.equal(wrongClient.status, 404);

      const revoked = await app({
        method: 'DELETE',
        path: '/api/v1/account/clients/internal-app/consent',
        cookie: jar,
      });
      assert.equal(revoked.status, 200);
      assert.equal(revoked.json.ok, true);
      assert.equal(revoked.json.active, false);

      const session = await app({ path: '/api/v1/session', cookie: jar });
      assert.equal(session.status, 200);

      const next = pkce();
      const nextPath =
        `/oidc/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=client-revoked&code_challenge=${next.challenge}&code_challenge_method=S256`;
      const reprompt = await app({ path: nextPath, cookie: jar });
      assert.equal(reprompt.status, 302);
      assert.equal(locationQuery(reprompt).pathname, '/oidc/consent');
    });

    await t.test('revoking consent after authorization blocks the code exchange', async () => {
      clearConsent(env, { username: 'alice', realm: 'acme', clientId: 'internal-app' });

      const login = await acme({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: 'internal-app', identifier: 'alice@acme.test', password: 'demo' },
      });
      const jar = mergeCookies('', login);
      const { verifier, challenge } = pkce();
      const redirectUri = `${origin('app.acme.localhost')}/callback`;
      const authorizePath =
        `/oidc/internal-app/authorize?response_type=code&client_id=internal-app` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid%20email` +
        `&state=revoked-code&code_challenge=${challenge}&code_challenge_method=S256`;

      const approved = await completeAuthorization(acme, {
        path: authorizePath,
        cookie: jar,
        clientId: 'internal-app',
      });
      const code = locationQuery(approved.response).searchParams.get('code');
      assert.ok(code);

      withSystemDatabase(env, (database) => {
        database
          .prepare(
            `UPDATE client_consents
                SET revoked_at = ?
              WHERE user_id = (SELECT id FROM users WHERE username = 'alice')
                AND client_id = 'internal-app'
                AND realm_id = (SELECT id FROM realms WHERE slug = 'acme')`
          )
          .run(Date.now());
      });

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
    });

  } finally {
    await harness.close();
  }
});
