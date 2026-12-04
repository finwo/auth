import test from 'node:test';
import assert from 'node:assert/strict';

import {
  userId,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP system admin user management', async (t) => {
  const harness = await createHttpHarness();
  const {
    identity,
    publicUrl,
    env,
    adminToken,
  } = harness;

  try {
    await t.test('system admins can manage users outside a realm', async () => {
      const acmeAdmin = await adminToken('it@acme.test');
      const systemAdmin = await adminToken();
      const aliceId = userId(env, 'alice');

      const acmeMe = await identity({
        path: '/api/v1/admin/me',
        bearer: acmeAdmin.access_token,
      });
      assert.equal(acmeMe.status, 200);
      assert.equal(acmeMe.json.user.is_system_admin, false);
      assert.equal(acmeMe.json.user.home_realm_slug, 'acme');
      assert.equal(acmeMe.json.user.can_create_realm, false);

      const systemMe = await identity({
        path: '/api/v1/admin/me',
        bearer: systemAdmin.access_token,
      });
      assert.equal(systemMe.status, 200);
      assert.equal(systemMe.json.user.is_system_admin, true);
      assert.equal(systemMe.json.user.home_realm_slug, null);
      assert.equal(systemMe.json.user.can_create_realm, true);

      const forbidden = await identity({
        path: '/api/v1/admin/users',
        bearer: acmeAdmin.access_token,
      });
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.json.error.code, 'forbidden');

      const users = await identity({
        path: '/api/v1/admin/users',
        bearer: systemAdmin.access_token,
      });
      assert.equal(users.status, 200);
      const usernames = users.json.users.map((user) => user.username);
      assert.ok(usernames.includes('alice'));
      assert.ok(usernames.includes('admin'));

      const globalAlice = users.json.users.find((user) => user.username === 'alice');
      assert.equal(globalAlice.home_realm_slug, 'acme');
      assert.equal(globalAlice.membership_count, 2);

      const globalAdmin = users.json.users.find((user) => user.username === 'admin');
      assert.equal(globalAdmin.home_realm_slug, null);
      assert.equal(globalAdmin.membership_count, 0);
      assert.equal(globalAdmin.is_system_admin, true);

      const overview = await identity({
        path: `/api/v1/admin/users/${aliceId}`,
        bearer: systemAdmin.access_token,
      });
      assert.equal(overview.status, 200);
      assert.deepEqual(
        overview.json.memberships.map((membership) => [membership.slug, membership.relationship]).sort(),
        [['acme', 'home'], ['globex', 'guest']]
      );
    });

    await t.test('system admins can use the admin client on the canonical host', async () => {
      const admin = await adminToken();
      assert.ok(admin.access_token);
      assert.ok(admin.refresh_token);

      const discovery = await identity({ path: '/oidc/admin/openid-configuration' });
      assert.equal(discovery.status, 200);
      assert.equal(discovery.json.issuer, publicUrl);
      assert.ok(discovery.json.grant_types_supported.includes('refresh_token'));

      const userinfo = await identity({
        path: '/oidc/admin/userinfo',
        bearer: admin.access_token,
      });
      assert.equal(userinfo.status, 200);
      assert.equal(userinfo.json.preferred_username, 'admin');
      assert.equal(userinfo.json.is_system_admin, true);

      const refreshed = await identity({
        method: 'POST',
        path: '/oidc/admin/token',
        form: {
          grant_type: 'refresh_token',
          client_id: 'admin',
          refresh_token: admin.refresh_token,
        },
      });
      assert.equal(refreshed.status, 200);
      assert.ok(refreshed.json.access_token);
      assert.ok(refreshed.json.refresh_token);
      assert.notEqual(refreshed.json.refresh_token, admin.refresh_token);

      const reused = await identity({
        method: 'POST',
        path: '/oidc/admin/token',
        form: {
          grant_type: 'refresh_token',
          client_id: 'admin',
          refresh_token: admin.refresh_token,
        },
      });
      assert.equal(reused.status, 400);
      assert.equal(reused.json.error, 'invalid_grant');

      const revoked = await identity({
        method: 'POST',
        path: '/oidc/admin/token',
        form: {
          grant_type: 'refresh_token',
          client_id: 'admin',
          refresh_token: refreshed.json.refresh_token,
        },
      });
      assert.equal(revoked.status, 400);
    });

  } finally {
    await harness.close();
  }
});
