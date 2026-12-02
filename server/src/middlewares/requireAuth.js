import { AppError } from '../utils/AppError.js';

export function requireAuth(req, res, next) {
  if (!req.auth) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }

  const { session, user } = req.auth;

  if (!user.emailVerifiedAt) {
    return next(new AppError(403, 'EMAIL_NOT_VERIFIED', 'Email is not verified'));
  }

  if (session.type !== 'full') {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }

  req.user = user;
  return next();
}
