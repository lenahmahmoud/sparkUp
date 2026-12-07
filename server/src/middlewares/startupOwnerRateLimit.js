import { consume } from '../services/rateLimit.service.js';
import { AppError } from '../utils/AppError.js';

export const STARTUP_LIMITS = Object.freeze({
  'profile-action': { limit: 120, windowSeconds: 900 },
  'profile-patch': { limit: 600, windowSeconds: 900 },
  'public-read': { limit: 300, windowSeconds: 60 },
  'deck-upload': { limit: 20, windowSeconds: 60 * 60 },
  'logo-upload': { limit: 20, windowSeconds: 60 * 60 },
  'analysis-start': { limit: 10, windowSeconds: 60 * 60 },
  'analysis-poll': { limit: 120, windowSeconds: 60 },
  'dns-check': { limit: 10, windowSeconds: 60 * 60 },
  publish: { limit: 20, windowSeconds: 60 * 60 },
});

export function startupRateLimit(action) {
  const config = STARTUP_LIMITS[action];

  if (!config) {
    throw new Error(`Unknown startup rate-limit action: ${action}`);
  }

  return async (req, res, next) => {
    try {
      await consume(
        action,
        String(req.user._id),
        config.limit,
        config.windowSeconds
      );

      return next();
    } catch (error) {
      if (error?.code === 'TOO_MANY_REQUESTS') {
        return next(
          new AppError(
            429,
            'RATE_LIMITED',
            'Too many requests',
            error.details
          )
        );
      }

      return next(error);
    }
  };
}
