import { clearSessionCookie, findSession, SESSION_COOKIE } from '../services/session.service.js';

export async function loadSession(req, res, next) {
  req.auth = null;

  const raw = req.cookies?.[SESSION_COOKIE];
  if (!raw) return next();

  try {
    const found = await findSession(raw);

    if (!found) {
      clearSessionCookie(res);
      return next();
    }

    req.auth = found;
    return next();
  } catch (error) {
    return next(error);
  }
}
