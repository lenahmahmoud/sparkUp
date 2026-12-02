import { serializeUser } from '../utils/serializeUser.js';
import { ok } from '../utils/respond.js';

export function getSession(req, res) {
  if (!req.auth) {
    return ok(res, { status: 'anonymous', user: null });
  }

  const { session, user } = req.auth;
  const status =
    session.type === 'full' && user.emailVerifiedAt
      ? 'authenticated'
      : 'pending_verification';

  return ok(res, { status, user: serializeUser(user) });
}
