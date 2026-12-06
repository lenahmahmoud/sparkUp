import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import * as httpProvider from './httpProvider.js';
import * as mockProvider from './mockProvider.js';

const PROVIDERS = Object.freeze({
  mock: mockProvider,
  http: httpProvider,
});

const serviceUnavailable = () =>
  new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'AI service is unavailable');

export function providerName() {
  return env.AI_PITCHDECK_PROVIDER;
}

export function getProvider() {
  const provider = PROVIDERS[providerName()];

  if (!provider) {
    throw new AppError(
      503,
      'AI_SERVICE_UNAVAILABLE',
      'AI service is not configured'
    );
  }

  return provider;
}

function translateError(error) {
  // Never expose raw provider text. A safe AppError from the provider is
  // passed through; everything else becomes the standard 503.
  if (error instanceof AppError && error.code === 'AI_SERVICE_UNAVAILABLE') {
    return error;
  }

  return serviceUnavailable();
}

/**
 * The only AI entry point controllers may use. Provider selection and
 * translation stay centralized here.
 */
export const analyzer = {
  async submit(input) {
    try {
      return await getProvider().submit(input);
    } catch (error) {
      throw translateError(error);
    }
  },

  async poll(input) {
    try {
      return await getProvider().poll(input);
    } catch (error) {
      throw translateError(error);
    }
  },

  async cancel(input) {
    // Best effort: cancellation must never throw to callers.
    try {
      await getProvider().cancel(input);
    } catch {
      // Ignore provider cancellation failures.
    }
  },
};
