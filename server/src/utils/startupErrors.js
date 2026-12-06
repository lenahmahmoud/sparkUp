import { AppError } from './AppError.js';

export const STARTUP_ERROR_DEFINITIONS = Object.freeze({
  STARTUP_NOT_FOUND: { status: 404, message: 'Startup not found' },
  STARTUP_PUBLISHED: { status: 409, message: 'Startup is already published' },
  STARTUP_NOT_PUBLISHED: { status: 409, message: 'Startup is not published' },
  STARTUP_CONFLICT: { status: 409, message: 'Startup was modified, please retry' },
  INVALID_STEP_TRANSITION: { status: 409, message: 'Invalid setup step transition' },
  PROFILE_INCOMPLETE: { status: 422, message: 'Profile is incomplete' },
  DECK_REQUIRED: { status: 409, message: 'A pitch deck is required' },
  FILE_REQUIRED: { status: 400, message: 'A file is required' },
  FILE_TOO_LARGE: { status: 413, message: 'File is too large' },
  FILE_TYPE_INVALID: { status: 415, message: 'File type is invalid' },
  PDF_UNREADABLE: { status: 422, message: 'PDF could not be read' },
  LOGO_SVG_UNSAFE: { status: 422, message: 'SVG contains unsafe content' },
  DECK_NOT_FOUND: { status: 404, message: 'Pitch deck not found' },
  LOGO_NOT_FOUND: { status: 404, message: 'Logo not found' },
  VERIFICATION_NOT_PENDING: { status: 409, message: 'Verification is not pending' },
  ANALYSIS_NOT_FOUND: { status: 404, message: 'Analysis not found' },
  ANALYSIS_NOT_READY: { status: 409, message: 'Analysis is not ready' },
  ANALYSIS_STALE: { status: 409, message: 'Analysis is stale' },
  DOMAIN_NOT_SET: { status: 409, message: 'Website domain is not set' },
  DNS_LOOKUP_FAILED: { status: 502, message: 'DNS lookup failed' },
  AI_SERVICE_UNAVAILABLE: { status: 503, message: 'AI service is unavailable' },
});

export const JOB_ERROR_CODES = Object.freeze(['AI_TIMEOUT', 'AI_BAD_RESULT']);

export function startupError(code, message, details) {
  const definition = STARTUP_ERROR_DEFINITIONS[code];

  if (!definition) {
    throw new Error(`Unknown startup error code: ${code}`);
  }

  return new AppError(
    definition.status,
    code,
    message ?? definition.message,
    details
  );
}
