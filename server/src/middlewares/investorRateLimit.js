import { consume } from '../services/rateLimit.service.js';
import { AppError } from '../utils/AppError.js';

export const INVESTOR_LIMITS = Object.freeze({
  'investor-patch': { limit: 600, windowSeconds: 900 },
  'investor-action': { limit: 120, windowSeconds: 900 },
  'investor-publish': { limit: 20, windowSeconds: 3600 },
  'investor-read': { limit: 300, windowSeconds: 60 },
});

export function investorRateLimit(action) {
  const config = INVESTOR_LIMITS[action];

  if (!config) {
    throw new Error(`Unknown investor rate-limit action: ${action}`);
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
