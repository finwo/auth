import { app } from '../../../app.js';
import { authenticateAdminSession } from '../../../lib/admin-auth.js';
import { HttpError } from '../../../lib/http/http-error.js';
import { isSystemAdmin } from '../../../lib/policy.js';
import { destroySessionById } from '../../../lib/session.js';

export default {
  method: 'delete',
  path: '/api/v1/admin/users/:userId/sessions/:publicId',
  name: 'admin.userSessionsGlobal.terminate',
  async handler(req) {
    const auth = await authenticateAdminSession(req);
    if (!isSystemAdmin(auth.user)) {
      throw new HttpError(403, 'forbidden', 'System administrator access is required');
    }

    // Expired rows stay terminable so stale group and refresh state can be
    // cleared; ownership on user_id keeps cross-user guesses at 404.
    const row = await auth.systemDb.get(
      `SELECT id FROM sessions
        WHERE id = (SELECT id FROM sessions WHERE public_id = {publicId})
          AND user_id = {userId}`,
      { publicId: req.params.publicId, userId: req.params.userId }
    );
    if (!row) {
      throw new HttpError(404, 'session_not_found', 'Session not found');
    }

    await destroySessionById(auth.systemDb, row.id);
    return new app.HttpOk({ ok: true }, { 'cache-control': 'no-store' });
  },
};
