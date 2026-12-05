import { app } from '../../app.js';
import { authenticateAdminRequest } from '../../lib/admin-auth.js';
import {
  addAdminClientHost,
  deleteAdminClientHost,
  listAdminClientHostsPage,
} from '../../lib/admin-client-hosts.js';
import { normalizeReservedHosts } from '../../lib/admin-realm-hosts.js';
import { HttpError } from '../../lib/http/http-error.js';
import { parsePagination } from '../../lib/pagination.js';
import { isSystemAdmin } from '../../lib/policy.js';

const reservedHosts = normalizeReservedHosts(app.config);

function assertBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object');
  }
  for (const field of Object.keys(body)) {
    if (field !== 'host') {
      throw new HttpError(400, 'invalid_request', `Unknown field: ${field}`);
    }
  }
}

export default [
  {
    method: 'get',
    path: '/api/v1/admin/realms/:realm/clients/:clientId/hosts',
    name: 'admin.client-hosts.list',
    async handler(req) {
      const auth = await authenticateAdminRequest(req, {
        realmSlug: req.params.realm,
      });
      const pagination = parsePagination(
        Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
      );

      const result = await listAdminClientHostsPage({
        systemDb: auth.systemDb,
        realm: auth.realm,
        clientId: req.params.clientId,
        pagination,
      });

      return new app.HttpOk(result, { 'cache-control': 'no-store' });
    },
  },
  {
    method: 'post',
    path: '/api/v1/admin/realms/:realm/clients/:clientId/hosts',
    name: 'admin.client-hosts.create',
    async handler(req) {
      const auth = await authenticateAdminRequest(req, {
        realmSlug: req.params.realm,
      });
      const body = req.body || {};
      assertBody(body);
      const host = await addAdminClientHost({
        systemDb: auth.systemDb,
        realm: auth.realm,
        clientId: req.params.clientId,
        host: body.host,
        isSystemAdmin: isSystemAdmin(auth.user),
        reservedHosts,
      });

      return new app.HttpOk({ ok: true, host }, { 'cache-control': 'no-store' });
    },
  },
  {
    method: 'delete',
    path: '/api/v1/admin/realms/:realm/clients/:clientId/hosts/:host',
    name: 'admin.client-hosts.delete',
    async handler(req) {
      const auth = await authenticateAdminRequest(req, {
        realmSlug: req.params.realm,
      });
      const result = await deleteAdminClientHost({
        systemDb: auth.systemDb,
        realm: auth.realm,
        clientId: req.params.clientId,
        host: req.params.host,
      });

      return new app.HttpOk({ ok: true, ...result }, { 'cache-control': 'no-store' });
    },
  },
];
