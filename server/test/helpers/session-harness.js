import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createRealm,
  getSystemDatabase,
  initRealms,
  openRealmDatabase,
} from '../../src/lib/realm.js';
import { createUser, ensureMembership } from '../../src/lib/users.js';

function realmContext(realm, host = 'acme.localhost') {
  return { mode: 'realm', host, realm };
}

function clientContext(realm, host = 'app.acme.localhost', clientId = 'internal-app') {
  return { mode: 'client', host, realm, clientId };
}

function canonicalContext(host = 'identity.test') {
  return { mode: 'canonical', host };
}

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-session-'));
  const cfg = {
    database: {
      dialect: 'sqlite',
      path: path.join(dir, 'system.sqlite'),
      realms: path.join(dir, 'realms'),
    },
  };
  await initRealms(cfg);
  const realm = await createRealm({ slug: 'acme', displayName: 'Acme' });
  const realmDb = await openRealmDatabase(realm);
  const systemDb = getSystemDatabase();
  const userId = await createUser(systemDb, { username: 'alice', displayName: 'Alice' });
  await ensureMembership(realmDb, userId, 'active');
  return { dir, realm, realmDb, systemDb, userId };
}

function mockRequest(cookie = '') {
  return {
    headers: { cookie },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function mockResponse() {
  const headers = {};
  return {
    headers,
    getHeader(name) {
      return headers[name.toLowerCase()];
    },
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
  };
}

export {
  canonicalContext,
  clientContext,
  mockRequest,
  mockResponse,
  realmContext,
  setup,
};
