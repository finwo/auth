import { app } from '../../../app.js';
import { authenticateAdminRequest } from '../../../lib/admin-auth.js';
import { ADMIN_SESSION_FIELDS, serialize } from '../../../lib/admin-sessions.js';
import { HttpError } from '../../../lib/http/http-error.js';
import { pagedResult, parsePagination, searchClause } from '../../../lib/pagination.js';
import { isSystemAdmin } from '../../../lib/policy.js';
import { findUserById } from '../../../lib/users.js';

const SEARCH_COLUMNS = ['s.user_agent', 's.ip', 's.scope_host', 's.client_id', 's.scope_type'];

export default {
  method: 'get',
  path: '/api/v1/admin/realms/:realm/users/:userId/sessions',
  name: 'admin.userSessions.list',
  async handler(req) {
    const auth = await authenticateAdminRequest(req, {
      realmSlug: req.params.realm,
    });
    const user = await findUserById(auth.systemDb, req.params.userId);
    if (!user) {
      throw new HttpError(404, 'user_not_found', 'User not found');
    }
    if (!isSystemAdmin(auth.user) && user.home_realm_id !== auth.realm.id) {
      throw new HttpError(
        403,
        'forbidden',
        'Only home-realm and system admins can list sessions for this user'
      );
    }

    const url = new URL(req.url, 'http://localhost');
    const page = parsePagination(Object.fromEntries(url.searchParams));
    const params = {
      userId: user.id,
      realmId: auth.realm.id,
      now: Date.now(),
      limit: page.limit,
      offset: page.offset,
    };
    let filter = 's.user_id = {userId} AND s.expires_at > {now}';
    if (page.q) {
      const search = searchClause(page.q, SEARCH_COLUMNS);
      filter += ` AND ${search.clause}`;
      Object.assign(params, search.params);
    }

    const rows = await auth.systemDb.all(
      `SELECT ${ADMIN_SESSION_FIELDS}
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN session_realms sr
           ON sr.session_id = s.id AND sr.realm_id = {realmId}
        WHERE ${filter}
        ORDER BY s.last_seen_at DESC, s.created_at DESC, s.id DESC
        LIMIT {limit} OFFSET {offset}`,
      params
    );
    const count = await auth.systemDb.get(
      `SELECT COUNT(*) AS total
         FROM sessions s
        WHERE ${filter}`,
      params
    );

    const sessions = rows.map((row) => serialize(row, auth.user, auth.realm.id));
    return new app.HttpOk(
      pagedResult('sessions', sessions, {
        limit: page.limit,
        offset: page.offset,
        total: count.total,
      }),
      { 'cache-control': 'no-store' }
    );
  },
};
