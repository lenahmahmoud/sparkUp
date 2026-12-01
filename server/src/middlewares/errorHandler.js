import { AppError } from '../utils/AppError.js';

function sendError(res, status, code, message, details) {
  if (details?.retryAfterSeconds) {
    res.set('Retry-After', String(details.retryAfterSeconds));
  }

  const error = { code, message };
  if (details !== undefined) error.details = details;

  return res.status(status).json({ success: false, error });
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof AppError) {
    return sendError(res, err.status, err.code, err.message, err.details);
  }

  if (err?.type === 'entity.parse.failed') {
    return sendError(res, 400, 'INVALID_JSON', 'Malformed JSON body');
  }

  if (err?.type === 'entity.too.large') {
    return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  }

  if (err?.status === 415) {
    return sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported media type');
  }

  const safeCode = err?.code ? ` (${err.code})` : '';
  console.error(`[error] ${err?.name ?? 'Error'}${safeCode}`);

  return sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error');
}
