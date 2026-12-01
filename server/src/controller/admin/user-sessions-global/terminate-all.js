import { app } from '../../../app.js';
import { authenticateAdminSession } from '../../../lib/admin-auth.js';
import { HttpError } from '../../../lib/http/http-error.js';
import { isSystemAdmin } from '../../../lib/policy.js';
import { destroyUserSessions } from '../../../lib/session.js';
import { findUserById } from '../../../lib/users.js';

export default {
  method: 'delete',
  path: '/api/v1/admin/users/:userId/sessions',
  name: 'admin.userSessionsGlobal.terminateAll',
  async handler(req) {
    const auth = await authenticateAdminSession(req);
    if (!isSystemAdmin(auth.user)) {
      throw new HttpError(403, 'forbidden', 'System administrator access is required');
    }
    const user = await findUserById(auth.systemDb, req.params.userId);
    if (!user) {
      throw new HttpError(404, 'user_not_found', 'User not found');
    }

    const result = await destroyUserSessions(auth.systemDb, { userId: user.id });
    return new app.HttpOk(
      { ok: true, destroyed: result.destroyed },
      { 'cache-control': 'no-store' }
    );
  },
};
