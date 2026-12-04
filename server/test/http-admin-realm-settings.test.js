import test from 'node:test';
import assert from 'node:assert/strict';

import {
  withRealmDatabase,
  createHttpHarness,
} from './helpers/http-harness.js';

test('HTTP admin realm settings', async (t) => {
  const harness = await createHttpHarness();
  const {
    acme,
    env,
    adminToken,
    adminRequest,
  } = harness;

  try {
    await t.test('admin realm settings update name, branding, and login behavior', async () => {
      const acmeAdmin = await adminToken('it@acme.test');
      const systemAdmin = await adminToken();
      let original = null;
      let originalBranding = null;

      const readBranding = () =>
        withRealmDatabase(env, 'acme', (database) =>
          database.prepare('SELECT branding FROM realm_settings WHERE id = 1').get().branding
        );
      const writeBranding = (value) =>
        withRealmDatabase(env, 'acme', (database) => {
          database
            .prepare('UPDATE realm_settings SET branding = ? WHERE id = 1')
            .run(value);
        });

      try {
        originalBranding = readBranding();

        const initial = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/acme/settings',
        });
        assert.equal(initial.status, 200);
        assert.equal(initial.json.settings.slug, 'acme');
        assert.equal(typeof initial.json.settings.created_at, 'number');
        assert.equal(initial.json.settings.logo_url, null);
        assert.equal(initial.json.settings.primary_color, '#2255aa');
        original = initial.json.settings;

        const crossRealm = await adminRequest(acmeAdmin, {
          path: '/api/v1/admin/realms/globex/settings',
        });
        assert.equal(crossRealm.status, 403);

        const renamed = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { display_name: '  Acme Inc  ' },
        });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.json.ok, true);
        assert.equal(renamed.json.settings.display_name, 'Acme Inc');
        assert.equal(renamed.json.settings.allow_session_duration_choice, true);
        assert.equal(renamed.json.settings.logo_url, null);
        assert.equal(renamed.json.settings.primary_color, '#2255aa');

        const realms = await adminRequest(systemAdmin, {
          path: '/api/v1/admin/realms',
        });
        assert.ok(
          realms.json.realms.some(
            (realm) => realm.slug === 'acme' && realm.display_name === 'Acme Inc'
          )
        );

        const publicRenamed = await acme({ path: '/api/v1/realm' });
        assert.equal(publicRenamed.json.display_name, 'Acme Inc');
        assert.equal(publicRenamed.json.allow_session_duration_choice, true);
        assert.equal(publicRenamed.json.branding.primary_color, '#2255aa');

        const disabledChoice = await adminRequest(systemAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { allow_session_duration_choice: false },
        });
        assert.equal(disabledChoice.status, 200);
        assert.equal(disabledChoice.json.settings.display_name, 'Acme Inc');
        assert.equal(disabledChoice.json.settings.allow_session_duration_choice, false);
        assert.equal(disabledChoice.json.settings.logo_url, null);
        assert.equal(disabledChoice.json.settings.primary_color, '#2255aa');

        const publicDisabledChoice = await acme({ path: '/api/v1/realm' });
        assert.equal(publicDisabledChoice.json.display_name, 'Acme Inc');
        assert.equal(publicDisabledChoice.json.allow_session_duration_choice, false);

        const logoUpdated = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { logo_url: ' https://acme.test/logo.svg?size=large ' },
        });
        assert.equal(logoUpdated.status, 200);
        assert.equal(logoUpdated.json.settings.display_name, 'Acme Inc');
        assert.equal(logoUpdated.json.settings.allow_session_duration_choice, false);
        assert.equal(
          logoUpdated.json.settings.logo_url,
          'https://acme.test/logo.svg?size=large'
        );
        assert.equal(logoUpdated.json.settings.primary_color, '#2255aa');

        const publicLogo = await acme({ path: '/api/v1/realm' });
        assert.equal(publicLogo.json.branding.logo_url, 'https://acme.test/logo.svg?size=large');
        assert.equal(publicLogo.json.branding.primary_color, '#2255aa');

        const discovery = await acme({
          path: '/oidc/internal-app/openid-configuration',
        });
        assert.equal(discovery.status, 200);
        assert.equal(discovery.json.branding.logo_url, 'https://acme.test/logo.svg?size=large');
        assert.equal(discovery.json.branding.primary_color, '#2255aa');

        const colorUpdated = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { primary_color: '#abc' },
        });
        assert.equal(colorUpdated.status, 200);
        assert.equal(colorUpdated.json.settings.display_name, 'Acme Inc');
        assert.equal(colorUpdated.json.settings.allow_session_duration_choice, false);
        assert.equal(
          colorUpdated.json.settings.logo_url,
          'https://acme.test/logo.svg?size=large'
        );
        assert.equal(colorUpdated.json.settings.primary_color, '#aabbcc');

        const updatedDiscovery = await acme({
          path: '/oidc/internal-app/openid-configuration',
        });
        assert.equal(updatedDiscovery.json.branding.primary_color, '#aabbcc');

        const emptyPatch = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: {},
        });
        assert.equal(emptyPatch.status, 400);
        assert.equal(emptyPatch.json.error.code, 'invalid_request');

        for (const body of [
          { slug: 'globex' },
          { status: 'disabled' },
          { display_name: '   ' },
          { display_name: 'A'.repeat(101) },
          { display_name: 'Acme\nInc' },
          { allow_session_duration_choice: 'false' },
          { logo_url: 'http://acme.test/logo.svg' },
          { logo_url: 'data:image/svg+xml,%3Csvg/%3E' },
          { logo_url: 'https://acme.test/logo.svg#fragment' },
          { primary_color: 'red' },
          { primary_color: '#25aa' },
        ]) {
          const invalid = await adminRequest(acmeAdmin, {
            method: 'PATCH',
            path: '/api/v1/admin/realms/acme/settings',
            body,
          });
          assert.equal(invalid.status, 400);
          assert.equal(invalid.json.error.code, 'invalid_request');
        }

        writeBranding(
          JSON.stringify({
            custom_asset: 'https://acme.test/custom.png',
            primary_color: '#123456',
          })
        );

        const preservedName = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { display_name: 'Custom Acme' },
        });
        assert.equal(preservedName.status, 200);
        assert.equal(preservedName.json.settings.logo_url, null);
        assert.equal(preservedName.json.settings.primary_color, '#123456');
        assert.deepEqual(JSON.parse(readBranding()), {
          custom_asset: 'https://acme.test/custom.png',
          primary_color: '#123456',
        });

        const preservedLogo = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { logo_url: 'https://acme.test/custom-logo.svg' },
        });
        assert.equal(preservedLogo.status, 200);
        assert.deepEqual(JSON.parse(readBranding()), {
          custom_asset: 'https://acme.test/custom.png',
          primary_color: '#123456',
          logo_url: 'https://acme.test/custom-logo.svg',
        });

        const clearedLogo = await adminRequest(acmeAdmin, {
          method: 'PATCH',
          path: '/api/v1/admin/realms/acme/settings',
          body: { logo_url: '' },
        });
        assert.equal(clearedLogo.status, 200);
        assert.equal(clearedLogo.json.settings.logo_url, null);
        assert.equal(clearedLogo.json.settings.primary_color, '#123456');
        assert.deepEqual(JSON.parse(readBranding()), {
          custom_asset: 'https://acme.test/custom.png',
          primary_color: '#123456',
        });

        const stored = withRealmDatabase(env, 'acme', (database) =>
          database
            .prepare('SELECT slug, status FROM realm_settings WHERE id = 1')
            .get()
        );
        assert.equal(stored.slug, 'acme');
        assert.equal(stored.status, 'active');
      } finally {
        if (original) {
          await adminRequest(systemAdmin, {
            method: 'PATCH',
            path: '/api/v1/admin/realms/acme/settings',
            body: {
              display_name: original.display_name,
              allow_session_duration_choice: original.allow_session_duration_choice,
            },
          });
        }
        if (originalBranding !== null) {
          writeBranding(originalBranding);
        }
      }
    });

  } finally {
    await harness.close();
  }
});
