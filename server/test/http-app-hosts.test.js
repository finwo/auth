import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP system app hosting', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    acme,
    app,
    origin,
    publicUrl,
    port,
    accessToken,
  } = harness;

  try {
    await t.test('configured static app callbacks are accepted', async () => {
      const admin = await accessToken(identity, {
        clientId: 'admin',
        identifier: 'admin@system.test',
        redirectUri: `http://admin.test:${port}/callback`,
      });
      assert.ok(admin.access_token);

      const account = await accessToken(identity, {
        clientId: 'account',
        identifier: 'guest@personal.test',
        redirectUri: `http://account.test:${port}/callback`,
      });
      assert.ok(account.access_token);
    });

    await t.test('split apps are served on their allowed hosts', async (t) => {
      const admin = await identity({ path: '/app/admin' });
      if (admin.status === 503) {
        t.skip('app builds are not available');
        return;
      }
      assert.equal(admin.status, 200);
      assert.match(admin.headers['content-type'], /text\/html/);
      assert.match(admin.text, /app-shell/);

      const adminRealm = await acme({ path: '/app/admin' });
      assert.equal(adminRealm.status, 404);

      const accountCanonical = await identity({ path: '/app/account' });
      assert.equal(accountCanonical.status, 200);
      assert.match(accountCanonical.text, /app-shell/);

      const accountRealm = await acme({ path: '/app/account' });
      assert.equal(accountRealm.status, 200);

      const accountClient = await app({ path: '/app/account' });
      assert.equal(accountClient.status, 200);

      const login = await identity({ path: '/oidc/admin/login' });
      assert.equal(login.status, 200);
      assert.match(login.text, /auth-page/);

      const loginRealm = await acme({ path: '/oidc/admin/login' });
      assert.equal(loginRealm.status, 404);
    });

    await t.test('account clients work for guests on canonical and realm hosts', async (t) => {
      const canonical = await identity({ path: '/oidc/account/openid-configuration' });
      assert.equal(canonical.status, 200);
      assert.equal(canonical.json.issuer, publicUrl);

      const realmHost = await acme({ path: '/oidc/account/openid-configuration' });
      assert.equal(realmHost.status, 200);
      assert.equal(realmHost.json.issuer, publicUrl);

      const clientHost = await app({ path: '/oidc/account/openid-configuration' });
      assert.equal(clientHost.status, 404);

      const account = await accessToken(acme, {
        clientId: 'account',
        identifier: 'guest@personal.test',
        redirectUri: `${origin('acme.localhost')}/app/account/callback`,
      });
      assert.ok(account.access_token);
      assert.ok(account.refresh_token);

      const userinfo = await acme({
        path: '/oidc/account/userinfo',
        bearer: account.access_token,
      });
      assert.equal(userinfo.status, 200);
      assert.equal(userinfo.json.preferred_username, 'guest');

      const refreshed = await acme({
        method: 'POST',
        path: '/oidc/account/token',
        form: {
          grant_type: 'refresh_token',
          client_id: 'account',
          refresh_token: account.refresh_token,
        },
      });
      assert.equal(refreshed.status, 200);
      assert.ok(refreshed.json.refresh_token);
    });

  } finally {
    await harness.close();
  }
});
