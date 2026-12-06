import { consume } from '../services/rateLimit.service.js';

// Phase 0 does not define per-endpoint Startup limits yet. This provisional
// owner-wide limiter is intentionally high and lives only on /me routes.
export const STARTUP_OWNER_LIMIT = Object.freeze({
  limit: 1000,
  windowSeconds: 15 * 60,
});

export async function startupOwnerRateLimit(req, res, next) {
  try {
    await consume(
      'startup-owner',
      String(req.user._id),
      STARTUP_OWNER_LIMIT.limit,
      STARTUP_OWNER_LIMIT.windowSeconds
    );

    return next();
  } catch (error) {
    return next(error);
  }
}
