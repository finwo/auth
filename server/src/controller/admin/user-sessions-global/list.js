import { app } from '../../../app.js';
import { listUserSessions } from '../../../lib/admin-user-sessions.js';
import { authenticateAdminSession } from '../../../lib/admin-auth.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/users/:userId/sessions',
  name: 'admin.userSessionsGlobal.list',
  async handler(req) {
    const auth = await authenticateAdminSession(req);
    const url = new URL(req.url, 'http://localhost');
    const pagination = parsePagination(Object.fromEntries(url.searchParams));

    const result = await listUserSessions(auth.systemDb, {
      userId: req.params.userId,
      actor: auth.user,
      realmId: null,
      pagination,
    });

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
