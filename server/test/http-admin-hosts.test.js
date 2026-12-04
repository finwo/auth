import test from 'node:test';
import assert from 'node:assert/strict';

import {
  withSystemDatabase,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP admin realm and client host management', async (t) => {
  const harness = await createHttpHarness();
  const {
    env,
    adminToken,
    adminRequest,
  } = harness;

  try {
    await t.test('admin realm host management', async () => {
      const systemAdmin = await adminToken();
      const acmeAdmin = await adminToken('it@acme.test');
      const globexAdmin = await adminToken('contractor@personal.test');
      const added = [];

      const cleanupHost = async (realm, host) => {
        await adminRequest(systemAdmin, {
          method: 'DELETE',
          path: `/api/v1/admin/realms/${realm}/hosts/${encodeURIComponent(host)}`,
        });
      };

      try {
        const list = await adminRequest(systemAdmin, {
          path: '/api/v1/admin/realms/acme/hosts',
        });
        assert.equal(list.status, 200);
        assert.ok(Array.isArray(list.json.hosts));
        const seeded = list.json.hosts.find((entry) => entry.host === 'acme.localhost');
        assert.ok(seeded, 'seeded acme.localhost present');
        assert.equal(typeof seeded.created_at, 'number');

        const crossRealmList = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/globex/hosts',
        });
        assert.equal(crossRealmList.status, 403);
        assert.equal(crossRealmList.json.error.code, 'forbidden');

        const foreignList = await adminRequest(globexAdmin, {
          path: '/api/v1/admin/realms/acme/hosts',
        });
        assert.equal(foreignList.status, 403);

        const unknownRealm = await adminRequest(systemAdmin, {
          path: '/api/v1/admin/realms/does-not-exist/hosts',
        });
        assert.equal(unknownRealm.status, 404);

        const created = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: ' Login.Acme.test ' },
        });
        assert.equal(created.status, 200);
        assert.equal(created.json.ok, true);
        assert.equal(created.json.host.host, 'login.acme.test');
        assert.equal(typeof created.json.host.created_at, 'number');
        added.push('login.acme.test');

        const listed = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/acme/hosts',
        });
        assert.ok(listed.json.hosts.some((entry) => entry.host === 'login.acme.test'));

        for (const host of [
          'HTTPS://login.acme.test',
          'login.acme.test:8443',
          'login.acme.test/path',
          '*.acme.test',
          'user@login.acme.test',
          'two words.test',
          'nodot',
          'trailing.dot.test.',
          'UPPER.acme.test!',
        ]) {
          const invalid = await adminRequest(acmeAdmin, {
            method: 'POST',
            path: '/api/v1/admin/realms/acme/hosts',
            body: { host },
          });
          assert.equal(invalid.status, 400, `expected 400 for ${host}`);
          assert.equal(invalid.json.error.code, 'invalid_request');
        }

        const emptyBody = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: {},
        });
        assert.equal(emptyBody.status, 400);
        assert.equal(emptyBody.json.error.code, 'invalid_request');

        const unknownField = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { hostname: 'ok.acme.test' },
        });
        assert.equal(unknownField.status, 400);
        assert.equal(unknownField.json.error.code, 'invalid_request');

        const sameRealm = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: 'acme.localhost' },
        });
        assert.equal(sameRealm.status, 409);
        assert.equal(sameRealm.json.error.code, 'host_in_use');
        assert.match(sameRealm.json.error.message, /this realm/i);

        const otherSystem = await adminRequest(systemAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: 'globex.localhost' },
        });
        assert.equal(otherSystem.status, 409);
        assert.equal(otherSystem.json.error.code, 'host_in_use');
        assert.match(otherSystem.json.error.message, /globex/);

        const otherAcme = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: 'globex.localhost' },
        });
        assert.equal(otherAcme.status, 409);
        assert.equal(otherAcme.json.error.code, 'host_in_use');
        assert.ok(!otherAcme.json.error.message.includes('globex'));

        const reserved = await adminRequest(systemAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: 'identity.test' },
        });
        assert.equal(reserved.status, 409);
        assert.equal(reserved.json.error.code, 'host_reserved');

        withSystemDatabase(env, (database) => {
          database
            .prepare('INSERT INTO oidc_client_hosts (host, client_id, created_at) VALUES (?, ?, ?)')
            .run('app.acme.test', 'internal-app', Date.now());
        });
        const clientCollision = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: '/api/v1/admin/realms/acme/hosts',
          body: { host: 'app.acme.test' },
        });
        assert.equal(clientCollision.status, 409);
        assert.equal(clientCollision.json.error.code, 'host_in_use');
        withSystemDatabase(env, (database) => {
          database.prepare('DELETE FROM oidc_client_hosts WHERE host = ?').run('app.acme.test');
        });

        const removeWrongRealm = await adminRequest(systemAdmin, {
          method: 'DELETE',
          path: '/api/v1/admin/realms/acme/hosts/globex.localhost',
        });
        assert.equal(removeWrongRealm.status, 404);
        assert.equal(removeWrongRealm.json.error.code, 'host_not_found');

        const forbiddenRemove = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: '/api/v1/admin/realms/globex/hosts/globex.localhost',
        });
        assert.equal(forbiddenRemove.status, 403);

        const removed = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: '/api/v1/admin/realms/acme/hosts/login.acme.test',
        });
        assert.equal(removed.status, 200);
        assert.equal(removed.json.ok, true);
        assert.equal(removed.json.removed, true);
        assert.equal(removed.json.host, 'login.acme.test');
        const index = added.indexOf('login.acme.test');
        if (index >= 0) added.splice(index, 1);

        const again = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: '/api/v1/admin/realms/acme/hosts/login.acme.test',
        });
        assert.equal(again.status, 404);
        assert.equal(again.json.error.code, 'host_not_found');
      } finally {
        for (const host of added) {
          await cleanupHost('acme', host);
        }
      }
    });

    await t.test('admin client host management', async () => {
      const systemAdmin = await adminToken();
      const acmeAdmin = await adminToken('it@acme.test');
      const globexAdmin = await adminToken('contractor@personal.test');
      const added = [];

      const hostPath = (host) =>
        `/api/v1/admin/realms/acme/clients/internal-app/hosts${
          host ? `/${encodeURIComponent(host)}` : ''
        }`;
      const cleanupHost = async (host) => {
        await adminRequest(systemAdmin, { method: 'DELETE', path: hostPath(host) });
      };
      const sessionCount = () =>
        withSystemDatabase(env, (database) =>
          database
            .prepare(
              'SELECT COUNT(*) AS c FROM sessions WHERE scope_host = ? AND client_id = ?'
            )
            .get('portal.internal.acme.test', 'internal-app').c
        );

      try {
        const list = await adminRequest(systemAdmin, { path: hostPath() });
        assert.equal(list.status, 200);
        assert.ok(Array.isArray(list.json.hosts));
        const seeded = list.json.hosts.find((entry) => entry.host === 'app.acme.localhost');
        assert.ok(seeded, 'seeded app.acme.localhost present');
        assert.equal(typeof seeded.created_at, 'number');

        const crossRealmList = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/globex/clients/internal-app/hosts',
        });
        assert.equal(crossRealmList.status, 403);
        assert.equal(crossRealmList.json.error.code, 'forbidden');

        const foreignList = await adminRequest(globexAdmin, {
          path: '/api/v1/admin/realms/acme/clients/internal-app/hosts',
        });
        assert.equal(foreignList.status, 403);

        const unknownRealm = await adminRequest(systemAdmin, {
          path: '/api/v1/admin/realms/does-not-exist/clients/internal-app/hosts',
        });
        assert.equal(unknownRealm.status, 404);

        const unknownClient = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/acme/clients/does-not-exist/hosts',
        });
        assert.equal(unknownClient.status, 404);
        assert.equal(unknownClient.json.error.code, 'client_not_found');

        const foreignClient = await adminRequest(systemAdmin, {
          path: '/api/v1/admin/realms/acme/clients/globex-members-app/hosts',
        });
        assert.equal(foreignClient.status, 404);
        assert.equal(foreignClient.json.error.code, 'client_not_found');

        const reservedClient = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/acme/clients/admin/hosts',
        });
        assert.equal(reservedClient.status, 400);
        assert.equal(reservedClient.json.error.code, 'reserved_client_id');

        const created = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { host: ' Portal.Internal.Acme.test ' },
        });
        assert.equal(created.status, 200);
        assert.equal(created.json.ok, true);
        assert.equal(created.json.host.host, 'portal.internal.acme.test');
        assert.equal(typeof created.json.host.created_at, 'number');
        added.push('portal.internal.acme.test');

        const listed = await adminRequest(acmeAdmin, { path: hostPath() });
        assert.ok(listed.json.hosts.some((entry) => entry.host === 'portal.internal.acme.test'));

        for (const host of [
          'HTTPS://portal.internal.acme.test',
          'portal.internal.acme.test:8443',
          'portal.internal.acme.test/path',
          '*.acme.test',
          'user@portal.internal.acme.test',
          'two words.test',
          'nodot',
          'trailing.dot.test.',
          'UPPER.acme.test!',
        ]) {
          const invalid = await adminRequest(acmeAdmin, {
            method: 'POST',
            path: hostPath(),
            body: { host },
          });
          assert.equal(invalid.status, 400, `expected 400 for ${host}`);
          assert.equal(invalid.json.error.code, 'invalid_request');
        }

        const emptyBody = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: {},
        });
        assert.equal(emptyBody.status, 400);
        assert.equal(emptyBody.json.error.code, 'invalid_request');

        const unknownField = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { hostname: 'ok.acme.test' },
        });
        assert.equal(unknownField.status, 400);
        assert.equal(unknownField.json.error.code, 'invalid_request');

        const sameClient = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { host: 'app.acme.localhost' },
        });
        assert.equal(sameClient.status, 409);
        assert.equal(sameClient.json.error.code, 'host_in_use');
        assert.match(sameClient.json.error.message, /this client/i);

        const realmCollision = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { host: 'acme.localhost' },
        });
        assert.equal(realmCollision.status, 409);
        assert.equal(realmCollision.json.error.code, 'host_in_use');
        assert.match(realmCollision.json.error.message, /this realm/i);

        const reserved = await adminRequest(systemAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { host: 'identity.test' },
        });
        assert.equal(reserved.status, 409);
        assert.equal(reserved.json.error.code, 'host_reserved');

        withSystemDatabase(env, (database) => {
          database
            .prepare(
              'INSERT INTO oidc_client_hosts (host, client_id, created_at) VALUES (?, ?, ?)'
            )
            .run('confidential.acme.test', 'confidential-app', Date.now());
        });
        const otherClient = await adminRequest(acmeAdmin, {
          method: 'POST',
          path: hostPath(),
          body: { host: 'confidential.acme.test' },
        });
        assert.equal(otherClient.status, 409);
        assert.equal(otherClient.json.error.code, 'host_in_use');
        assert.match(otherClient.json.error.message, /client application/i);
        withSystemDatabase(env, (database) => {
          database.prepare('DELETE FROM oidc_client_hosts WHERE host = ?').run('confidential.acme.test');
        });

        withSystemDatabase(env, (database) => {
          const realm = database.prepare("SELECT id FROM realms WHERE slug = 'acme'").get();
          database
            .prepare(
              'INSERT INTO session_groups (id, host, active_session_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run('ch-test-group', 'portal.internal.acme.test', 'ch-test-session', Date.now(), Date.now());
          database
            .prepare(
              `INSERT INTO sessions
                 (id, public_id, group_id, user_id, scope_type, scope_host, realm_id, client_id,
                  ttl, auth_time, created_at, expires_at, last_seen_at)
               VALUES (?, ?, ?, ?, 'client', ?, ?, 'internal-app', ?, ?, ?, ?, ?)`
            )
            .run(
              'ch-test-session',
              'ch-test-public',
              'ch-test-group',
              'ch-test-user',
              'portal.internal.acme.test',
              realm.id,
              3600,
              Date.now(),
              Date.now(),
              Date.now() + 3600000,
              Date.now()
            );
        });
        assert.equal(sessionCount(), 1, 'seeded client session present');

        const removed = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: hostPath('portal.internal.acme.test'),
        });
        assert.equal(removed.status, 200);
        assert.equal(removed.json.ok, true);
        assert.equal(removed.json.removed, true);
        assert.equal(removed.json.host, 'portal.internal.acme.test');
        assert.equal(sessionCount(), 0, 'client sessions on the removed host are terminated');
        const groupGone = withSystemDatabase(
          env,
          (database) =>
            database.prepare('SELECT COUNT(*) AS c FROM session_groups WHERE id = ?').get('ch-test-group').c
        );
        assert.equal(groupGone, 0, 'empty session group is removed');
        const index = added.indexOf('portal.internal.acme.test');
        if (index >= 0) added.splice(index, 1);

        const again = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: hostPath('portal.internal.acme.test'),
        });
        assert.equal(again.status, 404);
        assert.equal(again.json.error.code, 'host_not_found');

        const wrongRealmRemove = await adminRequest(acmeAdmin, {
          method: 'DELETE',
          path: '/api/v1/admin/realms/globex/clients/internal-app/hosts/app.acme.localhost',
        });
        assert.equal(wrongRealmRemove.status, 403);
      } finally {
        for (const host of added) {
          await cleanupHost(host);
        }
      }
    });

  } finally {
    await harness.close();
  }
});
