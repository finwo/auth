import { app } from '../../../app.js';
import { authenticateAdminSession } from '../../../lib/admin-auth.js';
import { listAdminRealmsDetailPage } from '../../../lib/admin-realms.js';
import { parsePagination } from '../../../lib/pagination.js';

export default {
  method: 'get',
  path: '/api/v1/admin/realms',
  name: 'admin.realms.list',
  async handler(req) {
    const auth = await authenticateAdminSession(req);
    const pagination = parsePagination(
      Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
    );

    const result = await listAdminRealmsDetailPage(auth.systemDb, auth.user, { pagination });

    return new app.HttpOk(result, { 'cache-control': 'no-store' });
  },
};
