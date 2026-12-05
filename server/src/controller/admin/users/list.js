import { app } from '../../../app.js';
import { authenticateAdminRequest } from '../../../lib/admin-auth.js';
import { listAdminRealmUsersPage } from '../../../lib/admin-users.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/realms/:realm/users',
  name: 'admin.users.list',
  async handler(req) {
    const auth = await authenticateAdminRequest(req, {
      realmSlug: req.params.realm,
    });
    const pagination = parsePagination(
      Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
    );

    const result = await listAdminRealmUsersPage(
      auth.systemDb,
      auth.realmDb,
      auth.realm,
      { pagination }
    );

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
