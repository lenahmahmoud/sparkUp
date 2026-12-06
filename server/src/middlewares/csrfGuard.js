import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const JSON_CONTENT_TYPE = /^application\/json\b/i;
const MULTIPART_CONTENT_TYPE = /^multipart\/form-data\b/i;

// Multipart is allowed only for these exact Startup upload endpoints.
// Every other unsafe request continues to require application/json.
const STARTUP_MULTIPART_PATHS = new Set([
  '/api/startups/me/deck',
  '/api/startups/me/logo',
]);
const STARTUP_PATH_PREFIX = '/api/startups/';

function requestPath(req) {
  return (req.originalUrl || req.url || '').split('?')[0];
}

function isStartupRoute(req) {
  return requestPath(req).startsWith(STARTUP_PATH_PREFIX);
}

function isStartupMultipartRoute(req) {
  return req.method === 'POST' && STARTUP_MULTIPART_PATHS.has(requestPath(req));
}

export function csrfGuard(req, res, next) {
  if (!MUTATING_METHODS.has(req.method)) return next();

  const startupRoute = isStartupRoute(req);
  const startupMultipartRoute = isStartupMultipartRoute(req);

  if (req.get('origin') !== env.CLIENT_URL) {
    // Preserve the existing Auth error code for every existing route.
    // Startup routes use the Phase 0 CSRF code while keeping exactly the same
    // Origin validation.
    return next(
      new AppError(
        403,
        startupRoute ? 'CSRF_BLOCKED' : 'BAD_ORIGIN',
        'Request origin is not allowed'
      )
    );
  }

  const contentType = req.get('content-type') ?? '';

  if (startupMultipartRoute && MULTIPART_CONTENT_TYPE.test(contentType)) {
    return next();
  }

  if (!JSON_CONTENT_TYPE.test(contentType)) {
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
