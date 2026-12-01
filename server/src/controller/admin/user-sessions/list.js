import { app } from '../../../app.js';
import { listUserSessions } from '../../../lib/admin-user-sessions.js';
import { authenticateAdminRequest } from '../../../lib/admin-auth.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/realms/:realm/users/:userId/sessions',
  name: 'admin.userSessions.list',
  async handler(req) {
    const auth = await authenticateAdminRequest(req, {
      realmSlug: req.params.realm,
    });
    const url = new URL(req.url, 'http://localhost');
    const pagination = parsePagination(Object.fromEntries(url.searchParams));

    const result = await listUserSessions(auth.systemDb, {
      userId: req.params.userId,
      actor: auth.user,
      realmId: auth.realm.id,
      pagination,
    });

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
