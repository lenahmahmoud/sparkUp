import { AppError } from '../utils/AppError.js';
import { sha256 } from '../utils/crypto.js';
import RateLimit from '../models/RateLimit.js';

export const LIMITS = {
  'register-ip': { limit: 50, windowSeconds: 60 * 60 },
  'register-email': { limit: 5, windowSeconds: 60 * 60 },
  login: { limit: 10, windowSeconds: 15 * 60 },
  'login-ip': { limit: 100, windowSeconds: 15 * 60 },
  'resend-cooldown': { limit: 1, windowSeconds: 60 },
  'resend-hour': { limit: 5, windowSeconds: 60 * 60 },
  'change-email': { limit: 3, windowSeconds: 60 * 60 },
  'forgot-cooldown': { limit: 1, windowSeconds: 60 },
  'forgot-hour': { limit: 5, windowSeconds: 60 * 60 },
  'forgot-ip': { limit: 50, windowSeconds: 60 * 60 },
  'reset-ip': { limit: 60, windowSeconds: 15 * 60 },
  'google-ip': { limit: 100, windowSeconds: 15 * 60 },
  'google-link': { limit: 5, windowSeconds: 15 * 60 },
};

const DUPLICATE_KEY = 11000;

async function attemptIncrement(key, now, windowSeconds) {
  await RateLimit.deleteOne({ key, expiresAt: { $lte: now } });

  return RateLimit.findOneAndUpdate(
    { key },
    {
      $inc: { count: 1 },
      $setOnInsert: { expiresAt: new Date(now.getTime() + windowSeconds * 1000) },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
}

export async function consume(action, rawKey, limit, windowSeconds) {
  const key = `${action}:${sha256(rawKey)}`;
  const now = new Date();

  let record;

  try {
    record = await attemptIncrement(key, now, windowSeconds);
  } catch (error) {
    if (error?.code !== DUPLICATE_KEY) throw error;
    record = await attemptIncrement(key, now, windowSeconds);
  }

  if (!record) {
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
  }

  if (record.count > limit) {
    throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many requests', {
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((record.expiresAt.getTime() - now.getTime()) / 1000)
      ),
    });
  }

  return record.count;
}

export async function resetLimit(action, rawKey) {
  const key = `${action}:${sha256(rawKey)}`;
  await RateLimit.deleteOne({ key });
}
