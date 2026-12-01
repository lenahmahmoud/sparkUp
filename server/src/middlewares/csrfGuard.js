import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const JSON_CONTENT_TYPE = /^application\/json\b/i;

export function csrfGuard(req, res, next) {
  if (!MUTATING_METHODS.has(req.method)) return next();

  if (req.get('origin') !== env.CLIENT_URL) {
    return next(new AppError(403, 'BAD_ORIGIN', 'Request origin is not allowed'));
  }

  if (!JSON_CONTENT_TYPE.test(req.get('content-type') ?? '')) {
    return next(
      new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json'
      )
    );
  }

  return next();
}
