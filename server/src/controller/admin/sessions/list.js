import { app } from '../../../app.js';
import { authenticateAdminRequest } from '../../../lib/admin-auth.js';
import { listAdminRealmSessionsPage } from '../../../lib/admin-sessions.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/realms/:realm/sessions',
  name: 'admin.sessions.list',
  async handler(req) {
    const auth = await authenticateAdminRequest(req, {
      realmSlug: req.params.realm,
    });
    const pagination = parsePagination(
      Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
    );

    const result = await listAdminRealmSessionsPage(auth.systemDb, {
      realmId: auth.realm.id,
      actor: auth.user,
      pagination,
    });

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
