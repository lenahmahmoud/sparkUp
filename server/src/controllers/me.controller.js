import { ok } from '../utils/respond.js';
import { serializeUser } from '../utils/serializeUser.js';

export function getMe(req, res) {
  return ok(res, { user: serializeUser(req.user) });
}
