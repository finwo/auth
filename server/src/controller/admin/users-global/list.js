import { app } from '../../../app.js';
import { authenticateAdminSession } from '../../../lib/admin-auth.js';
import { listAdminGlobalUsersPage } from '../../../lib/admin-users.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/users',
  name: 'admin.users.list_global',
  async handler(req) {
    const auth = await authenticateAdminSession(req);
    const pagination = parsePagination(
      Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
    );

    const result = await listAdminGlobalUsersPage(auth.systemDb, auth.user, { pagination });

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
