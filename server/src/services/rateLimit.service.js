import { AppError } from '../utils/AppError.js';
import { sha256 } from '../utils/crypto.js';
import RateLimit from '../models/RateLimit.js';

export const LIMITS = {
  register: { limit: 5, windowSeconds: 60 * 60 },
  login: { limit: 10, windowSeconds: 15 * 60 },
  verifyEmail: { limit: 5, windowSeconds: 60 * 60 },
  resendVerification: { limit: 3, windowSeconds: 60 * 60 },
  forgotPassword: { limit: 3, windowSeconds: 60 * 60 },
  resetPassword: { limit: 5, windowSeconds: 60 * 60 },
  googleLogin: { limit: 10, windowSeconds: 15 * 60 },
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
