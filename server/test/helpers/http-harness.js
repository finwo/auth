import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runNode(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      cwd: serverDir,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${script} exited ${code}\n${stdout}\n${stderr}`));
    });
  });
}

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/index.js'], {
      cwd: serverDir,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== 0 && !stdout.includes('Listening on')) {
        reject(new Error(`server exited ${code}\n${stdout}\n${stderr}`));
      }
    });
    const deadline = Date.now() + 15_000;
    const timer = setInterval(() => {
      if (stdout.includes('Listening on')) {
        clearInterval(timer);
        resolve(child);
        return;
      }
      if (Date.now() > deadline) {
        clearInterval(timer);
        child.kill('SIGTERM');
        reject(new Error(`server did not start\n${stdout}\n${stderr}`));
      }
    }, 50);
  });
}

function request(
  port,
  { method = 'GET', path: requestPath = '/', host, body, form, cookie, bearer, headers: extraHeaders = {} } = {}
) {
  return new Promise((resolve, reject) => {
    let payload = null;
    const headers = { host, ...extraHeaders };
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    } else if (form !== undefined) {
      payload = new URLSearchParams(form).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    if (cookie) headers.cookie = cookie;
    if (bearer) headers.authorization = `Bearer ${bearer}`;

    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.once('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function responseCookies(response) {
  const values = response.headers['set-cookie'];
  return Array.isArray(values) ? values.map((value) => value.split(';')[0]) : [];
}

function mergeCookies(existing, response) {
  const jar = new Map();
  for (const pair of existing ? existing.split('; ') : []) {
    const index = pair.indexOf('=');
    if (index !== -1) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  for (const pair of responseCookies(response)) {
    const index = pair.indexOf('=');
    if (index !== -1) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function maxAge(response) {
  const values = response.headers['set-cookie'];
  if (!values || values.length === 0) return null;
  const match = /Max-Age=(\d+)/.exec(values[0]);
  return match ? Number(match[1]) : null;
}

function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function locationQuery(response) {
  return new URL(response.headers.location, 'http://localhost');
}

function cookieValue(cookie, name) {
  const pair = cookie
    .split('; ')
    .find((value) => value.startsWith(`${name}=`));
  return pair ? pair.slice(name.length + 1) : null;
}

function withSystemDatabase(env, fn) {
  const database = new DatabaseSync(env.AUTH_DATABASE_PATH);
  try {
    return fn(database);
  } finally {
    database.close();
  }
}

function activeSessionId(env, cookie) {
  const token = cookieValue(cookie, 'auth_session');
  const groupId = crypto.createHash('sha256').update(token).digest('hex');
  return withSystemDatabase(env, (database) => {
    const row = database
      .prepare('SELECT active_session_id FROM session_groups WHERE id = ?')
      .get(groupId);
    return row.active_session_id;
  });
}

function activeSessionPublicId(env, cookie) {
  const token = cookieValue(cookie, 'auth_session');
  const groupId = crypto.createHash('sha256').update(token).digest('hex');
  return withSystemDatabase(env, (database) => {
    const row = database
      .prepare(
        `SELECT s.public_id
           FROM sessions s
           JOIN session_groups g ON g.active_session_id = s.id
          WHERE g.id = ?`
      )
      .get(groupId);
    return row.public_id;
  });
}

function sessionGroupId(env, cookie) {
  const token = cookieValue(cookie, 'auth_session');
  return crypto.createHash('sha256').update(token).digest('hex');
}

function sessionGroupCount(env, groupId) {
  return withSystemDatabase(env, (database) =>
    database.prepare('SELECT COUNT(*) AS count FROM session_groups WHERE id = ?').get(groupId).count
  );
}

function clearConsent(env, { username, realm, clientId }) {
  withSystemDatabase(env, (database) => {
    database
      .prepare(
        `DELETE FROM client_consents
          WHERE user_id = (SELECT id FROM users WHERE username = ?)
            AND client_id = ?
            AND realm_id = (SELECT id FROM realms WHERE slug = ?)`
      )
      .run(username, clientId, realm);
  });
}

function setAdminConsent(
  env,
  { username, realm, clientId, scopes = 'openid', grantedVia = 'user', revokedAt = null }
) {
  const now = Date.now();
  const targetUserId = userId(env, username);
  const targetRealmId = realmId(env, realm);
  withSystemDatabase(env, (database) => {
    database
      .prepare(
        `INSERT OR REPLACE INTO client_consents
          (user_id, realm_id, client_id, scopes, granted_via, created_at, updated_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        targetUserId,
        targetRealmId,
        clientId,
        scopes,
        grantedVia,
        now,
        revokedAt || now,
        revokedAt
      );
  });
  return revokedAt || now;
}

function setConsentMode(env, { realm, clientId, mode }) {
  withRealmDatabase(env, realm, (database) => {
    database
      .prepare('UPDATE oidc_clients SET consent_mode = ? WHERE client_id = ?')
      .run(mode, clientId);
  });
}

function userId(env, username) {
  return withSystemDatabase(env, (database) =>
    database.prepare('SELECT id FROM users WHERE username = ?').get(username).id
  );
}

function realmId(env, slug) {
  return withSystemDatabase(env, (database) =>
    database.prepare('SELECT id FROM realms WHERE slug = ?').get(slug).id
  );
}

function clearBans(env, { username, realm, clientId = null }) {
  const id = userId(env, username);
  withRealmDatabase(env, realm, (database) => {
    if (clientId) {
      database
        .prepare('DELETE FROM app_bans WHERE user_id = ? AND client_id = ?')
        .run(id, clientId);
    } else {
      database.prepare('DELETE FROM app_bans WHERE user_id = ?').run(id);
    }
  });
}

function insertRefreshToken(
  env,
  { sessionId, userId: tokenUserId, realmId: tokenRealmId, clientId, scopes = 'openid' }
) {
  const id = crypto.randomUUID();
  const now = Date.now();
  withSystemDatabase(env, (database) => {
    database
      .prepare(
        `INSERT INTO refresh_tokens
          (id, family_id, session_id, user_id, realm_id, client_id, scopes,
           created_at, expires_at, consumed_at, replaced_by, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`
      )
      .run(
        id,
        crypto.randomUUID(),
        sessionId,
        tokenUserId,
        tokenRealmId,
        clientId,
        scopes,
        now,
        now + 60_000
      );
  });
  return id;
}

function withRealmDatabase(env, slug, fn) {
  const system = new DatabaseSync(env.AUTH_DATABASE_PATH);
  try {
    const realm = system
      .prepare('SELECT db_file FROM realms WHERE slug = ?')
      .get(slug);
    const database = new DatabaseSync(path.join(env.AUTH_REALMS_PATH, realm.db_file));
    try {
      return fn(database);
    } finally {
      database.close();
    }
  } finally {
    system.close();
  }
}

function insertTestUser(
  env,
  { username, email = null, displayName = username, status = 'active', isSystemAdmin = false }
) {
  const id = crypto.randomUUID();
  const now = Date.now();
  withSystemDatabase(env, (database) => {
    database
      .prepare(
        `INSERT INTO users
          (id, username, username_normalized, display_name, status, home_realm_id,
           is_system_admin, profile, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, '{}', ?, ?)`
      )
      .run(
        id,
        username,
        username.toLowerCase(),
        displayName,
        status,
        isSystemAdmin ? 1 : 0,
        now,
        now
      );
    if (email) {
      database
        .prepare(
          `INSERT INTO user_emails
            (id, user_id, email, email_normalized, verified, is_primary, created_at, verified_at)
           VALUES (?, ?, ?, ?, 1, 1, ?, ?)`
        )
        .run(crypto.randomUUID(), id, email, email.toLowerCase(), now, now);
    }
  });
  return id;
}

function setTestUserPasswordFrom(env, { username, sourceUsername }) {
  const source = withSystemDatabase(env, (database) =>
    database
      .prepare(
        `SELECT c.secret_hash
           FROM credentials c
           JOIN users u ON u.id = c.user_id
          WHERE u.username = ? AND c.type = 'password'`
      )
      .get(sourceUsername)
  );
  const targetId = userId(env, username);
  const now = Date.now();
  withSystemDatabase(env, (database) => {
    database
      .prepare(
        `INSERT INTO credentials (id, user_id, type, secret_hash, created_at, updated_at)
         VALUES (?, ?, 'password', ?, ?, ?)`
      )
      .run(crypto.randomUUID(), targetId, source.secret_hash, now, now);
  });
}

function clearRealmMembership(env, realmSlug, membershipUserId) {
  withRealmDatabase(env, realmSlug, (database) => {
    database.prepare('DELETE FROM membership_roles WHERE user_id = ?').run(membershipUserId);
    database.prepare('DELETE FROM realm_memberships WHERE user_id = ?').run(membershipUserId);
  });
}

function clearUserRealmSessions(env, membershipUserId) {
  withSystemDatabase(env, (database) => {
    const sessions = database.prepare('SELECT id FROM sessions WHERE user_id = ?').all(membershipUserId);
    for (const session of sessions) {
      database.prepare('DELETE FROM session_realms WHERE session_id = ?').run(session.id);
      database.prepare('DELETE FROM refresh_tokens WHERE session_id = ?').run(session.id);
    }
    database.prepare('DELETE FROM sessions WHERE user_id = ?').run(membershipUserId);
    database
      .prepare(
        `DELETE FROM session_groups
          WHERE id NOT IN (SELECT group_id FROM sessions)`
      )
      .run();
  });
}

function setTestMembershipStatus(env, realmSlug, membershipUserId, status) {
  const now = Date.now();
  withRealmDatabase(env, realmSlug, (database) => {
    const existing = database
      .prepare('SELECT user_id FROM realm_memberships WHERE user_id = ?')
      .get(membershipUserId);
    if (existing) {
      database
        .prepare('UPDATE realm_memberships SET status = ?, updated_at = ? WHERE user_id = ?')
        .run(status, now, membershipUserId);
      return;
    }
    database
      .prepare('INSERT INTO realm_memberships (user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(membershipUserId, status, now, now);
  });
}

export {
  activeSessionId,
  activeSessionPublicId,
  clearBans,
  clearConsent,
  clearRealmMembership,
  clearUserRealmSessions,
  cookieValue,
  freePort,
  insertRefreshToken,
  insertTestUser,
  locationQuery,
  maxAge,
  mergeCookies,
  pkce,
  realmId,
  request,
  responseCookies,
  runNode,
  sessionGroupCount,
  sessionGroupId,
  setAdminConsent,
  setConsentMode,
  setTestMembershipStatus,
  setTestUserPasswordFrom,
  startServer,
  userId,
  withRealmDatabase,
  withSystemDatabase,
};

// retry reseeds into a fresh dir: seed-demo stores the port in client redirect uris
export async function createHttpHarness({ attempts = 3 } = {}) {
  async function openHarness(dir, port) {
    const publicUrl = `http://identity.test:${port}`;
    const env = {
      AUTH_DATABASE_PATH: path.join(dir, 'system.sqlite'),
      AUTH_REALMS_PATH: path.join(dir, 'realms'),
      AUTH_PORT: String(port),
      AUTH_PUBLIC_URL: publicUrl,
      AUTH_ADMIN_APP_URL: `http://admin.test:${port}`,
      AUTH_ACCOUNT_APP_URL: `http://account.test:${port}`,
      AUTH_SECRETS_KEY: 'ab'.repeat(32),
    };

    const origin = (host) => `http://${host}:${port}`;
    await runNode('scripts/seed-demo.js', env);
    const server = await startServer(env);

    const identity = (options = {}) =>
      request(port, { host: `identity.test:${port}`, ...options });
    const acme = (options = {}) => request(port, { host: `acme.localhost:${port}`, ...options });
    const globex = (options = {}) => request(port, { host: `globex.localhost:${port}`, ...options });
    const app = (options = {}) => request(port, { host: `app.acme.localhost:${port}`, ...options });

    async function completeAuthorization(requester, { path, cookie, clientId }) {
      let response = await requester({ path, cookie });
      let jar = cookie || '';

      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (response.status !== 302) break;
        const location = locationQuery(response);
        if (!location.pathname.endsWith('/consent')) break;

        jar = mergeCookies(jar, response);
        const consent = await requester({
          path: `/api/v1/consent?client_id=${encodeURIComponent(clientId)}`,
          cookie: jar,
        });
        assert.equal(consent.status, 200);
        assert.deepEqual(consent.json.client.id, clientId);

        const allow = await requester({
          method: 'POST',
          path: '/api/v1/consent',
          body: { client_id: clientId, decision: 'allow' },
          cookie: jar,
        });
        assert.equal(allow.status, 200);
        response = await requester({ path: path.split('?')[0], cookie: jar });
      }

      return { response, cookie: jar };
    }

    async function accessToken(
      requester,
      { clientId, identifier, redirectUri, scope = 'openid profile' }
    ) {
      const { verifier, challenge } = pkce();
      const authorizePath =
        `/oidc/${clientId}/authorize?response_type=code&client_id=${clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}` +
        `&state=admin-api&code_challenge=${challenge}&code_challenge_method=S256`;

      const first = await requester({ path: authorizePath });
      assert.equal(first.status, 302);
      let jar = mergeCookies('', first);
      const login = await requester({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: clientId, identifier, password: 'demo' },
        cookie: jar,
      });
      assert.equal(login.status, 200);
      jar = mergeCookies(jar, login);

      const completed = await completeAuthorization(requester, {
        path: authorizePath.split('?')[0],
        cookie: jar,
        clientId,
      });
      assert.equal(completed.response.status, 302);
      const code = locationQuery(completed.response).searchParams.get('code');
      assert.ok(code);

      const tokenResponse = await requester({
        method: 'POST',
        path: `/oidc/${clientId}/token`,
        form: {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        },
      });
      assert.equal(tokenResponse.status, 200);
      return {
        access_token: tokenResponse.json.access_token,
        refresh_token: tokenResponse.json.refresh_token,
        cookie: completed.cookie,
      };
    }

    async function adminToken(identifier = 'admin@system.test') {
      return accessToken(identity, {
        clientId: 'admin',
        identifier,
        redirectUri: `${origin('identity.test')}/app/admin/callback`,
      });
    }

    const adminRequest = (admin, options) =>
      identity({ bearer: admin.access_token, ...options });

    async function createAdminClient(admin, realm, body) {
      return adminRequest(admin, {
        method: 'POST',
        path: `/api/v1/admin/realms/${realm}/clients`,
        body,
      });
    }

    async function updateAdminClient(admin, realm, clientId, body) {
      return adminRequest(admin, {
        method: 'PATCH',
        path: `/api/v1/admin/realms/${realm}/clients/${encodeURIComponent(clientId)}`,
        body,
      });
    }

    async function deleteAdminClient(admin, realm, clientId) {
      return adminRequest(admin, {
        method: 'DELETE',
        path: `/api/v1/admin/realms/${realm}/clients/${encodeURIComponent(clientId)}`,
      });
    }

    async function authorizeCodeForClient(
      requester,
      { clientId, identifier, redirectUri, scope = 'openid profile', state }
    ) {
      const { verifier, challenge } = pkce();
      const authorizePath =
        `/oidc/${clientId}/authorize?response_type=code&client_id=${clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}` +
        `&state=${state}&code_challenge=${challenge}&code_challenge_method=S256`;
      const first = await requester({ path: authorizePath });
      let jar = mergeCookies('', first);
      const login = await requester({
        method: 'POST',
        path: '/api/v1/login/password',
        body: { client_id: clientId, identifier, password: 'demo' },
        cookie: jar,
      });
      jar = mergeCookies(jar, login);
      const completed = await completeAuthorization(requester, {
        path: authorizePath.split('?')[0],
        cookie: jar,
        clientId,
      });
      const code = locationQuery(completed.response).searchParams.get('code');
      assert.ok(code);
      return { verifier, code };
    }

    async function close() {
      server.kill('SIGTERM');
      await new Promise((resolve) => server.once('exit', resolve));
      await fs.rm(dir, { recursive: true, force: true });
    }

    return {
      dir,
      port,
      publicUrl,
      env,
      origin,
      server,
      identity,
      acme,
      globex,
      app,
      completeAuthorization,
      accessToken,
      adminToken,
      adminRequest,
      createAdminClient,
      updateAdminClient,
      deleteAdminClient,
      authorizeCodeForClient,
      close,
    };
  }

  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-http-'));
    const port = await freePort();
    try {
      return await openHarness(dir, port);
    } catch (error) {
      lastError = error;
      await fs.rm(dir, { recursive: true, force: true });
      if (attempt === attempts) break;
    }
  }
  throw lastError;
}
