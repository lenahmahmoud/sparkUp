import { AppError } from '../utils/AppError.js';

export function requirePending(req, res, next) {
  if (!req.auth) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }

  if (req.auth.user.emailVerifiedAt) {
    return next(new AppError(409, 'ALREADY_VERIFIED', 'Email is already verified'));
  }

  if (req.auth.session.type !== 'pending') {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }

  return next();
}
