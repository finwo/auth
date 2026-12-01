import { ADMIN_SESSION_FIELDS, serialize } from './admin-sessions.js';
import { HttpError } from './http/http-error.js';
import { pagedResult, searchClause } from './pagination.js';
import { isSystemAdmin } from './policy.js';
import { findUserById } from './users.js';

const SEARCH_COLUMNS = ['s.user_agent', 's.ip', 's.scope_host', 's.client_id', 's.scope_type'];

// A null realmId drops the session_realms join. The single-row NULL stub keeps
// the ADMIN_SESSION_FIELDS projection and serialize() shape without a realm
// context; can_terminate then falls out of the system-admin check below.
function realmBinding(realmId) {
  if (realmId === null) {
    return 'CROSS JOIN (SELECT NULL AS revoked_at, NULL AS revoked_by) sr';
  }
  return `LEFT JOIN session_realms sr
         ON sr.session_id = s.id AND sr.realm_id = {realmId}`;
}

export async function listUserSessions(
  systemDb,
  { userId, actor, realmId, pagination }
) {
  const user = await findUserById(systemDb, userId);
  if (!user) {
    throw new HttpError(404, 'user_not_found', 'User not found');
  }
  if (!isSystemAdmin(actor)) {
    if (realmId === null) {
      throw new HttpError(403, 'forbidden', 'System administrator access is required');
    }
    if (user.home_realm_id !== realmId) {
      throw new HttpError(
        403,
        'forbidden',
        'Only home-realm and system admins can list sessions for this user'
      );
    }
  }

  const params = {
    userId: user.id,
    now: Date.now(),
    limit: pagination.limit,
    offset: pagination.offset,
  };
  if (realmId !== null) params.realmId = realmId;

  let filter = 's.user_id = {userId} AND s.expires_at > {now}';
  if (pagination.q) {
    const search = searchClause(pagination.q, SEARCH_COLUMNS);
    filter += ` AND ${search.clause}`;
    Object.assign(params, search.params);
  }

  const rows = await systemDb.all(
    `SELECT ${ADMIN_SESSION_FIELDS}
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       ${realmBinding(realmId)}
      WHERE ${filter}
      ORDER BY s.last_seen_at DESC, s.created_at DESC, s.id DESC
      LIMIT {limit} OFFSET {offset}`,
    params
  );
  const count = await systemDb.get(
    `SELECT COUNT(*) AS total
       FROM sessions s
      WHERE ${filter}`,
    params
  );

  return pagedResult('sessions', rows.map((row) => serialize(row, actor, realmId)), {
    limit: pagination.limit,
    offset: pagination.offset,
    total: count.total,
  });
}
