import { AppError } from './AppError.js';

export const INVESTOR_ERROR_DEFINITIONS = Object.freeze({
  INVESTOR_NOT_FOUND: { status: 404, message: 'Investor profile not found' },
  INVESTOR_PUBLISHED: { status: 409, message: 'Investor profile is already published' },
  INVESTOR_NOT_PUBLISHED: { status: 409, message: 'Investor profile is not published' },
  INVESTOR_CONFLICT: { status: 409, message: 'Investor profile was modified, please retry' },
  INVESTMENT_NOT_FOUND: { status: 404, message: 'Investment not found' },
  INVESTMENT_DUPLICATE: { status: 409, message: 'Investment already exists' },
  INVESTMENT_LIMIT_REACHED: { status: 409, message: 'Investment limit reached' },
  CONSENT_REQUIRED: { status: 422, message: 'Consent is required before publishing' },
});

export function investorError(code, message, details) {
  const definition = INVESTOR_ERROR_DEFINITIONS[code];

  if (!definition) {
    throw new Error(`Unknown investor error code: ${code}`);
  }

  return new AppError(
    definition.status,
    code,
    message ?? definition.message,
    details
  );
}
