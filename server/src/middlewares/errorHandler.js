import { AppError } from '../utils/AppError.js';

const MULTER_VALIDATION_CODES = new Set([
  'LIMIT_FIELD_COUNT',
  'LIMIT_PART_COUNT',
  'LIMIT_FIELD_KEY',
  'LIMIT_FIELD_VALUE',
  'LIMIT_FILE_COUNT',
]);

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

  if (err?.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return sendError(res, 413, 'FILE_TOO_LARGE', 'File is too large');
    }

    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return sendError(
        res,
        422,
        'VALIDATION_ERROR',
        "Send the file in the field named 'file'"
      );
    }

    if (MULTER_VALIDATION_CODES.has(err.code)) {
      return sendError(
        res,
        422,
        'VALIDATION_ERROR',
        'Invalid multipart form data'
      );
    }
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
