import { app } from '../../../app.js';
import { authenticateAdminRequest } from '../../../lib/admin-auth.js';
import { HttpError } from '../../../lib/http/http-error.js';
import { isSystemAdmin } from '../../../lib/policy.js';
import { destroyUserSessions } from '../../../lib/session.js';
import { findUserById } from '../../../lib/users.js';

export default {
  method: 'delete',
  path: '/api/v1/admin/realms/:realm/users/:userId/sessions',
  name: 'admin.userSessions.terminateAll',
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
        'Only home-realm and system admins can terminate sessions for this user'
      );
    }

    const result = await destroyUserSessions(auth.systemDb, { userId: user.id });
    return new app.HttpOk(
      { ok: true, destroyed: result.destroyed },
      { 'cache-control': 'no-store' }
    );
  },
};
