import { describe, expect, it, vi } from 'vitest';
import RateLimit from '../src/models/RateLimit.js';
import {
  consume,
  LIMITS,
  resetLimit,
} from '../src/services/rateLimit.service.js';
import { sha256 } from '../src/utils/crypto.js';

describe('consume', () => {
  it('allows exactly N requests and rejects N+1', async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await expect(consume('login', '1.2.3.4', 3, 60)).resolves.toBe(attempt);
    }

    await expect(consume('login', '1.2.3.4', 3, 60)).rejects.toMatchObject({
      status: 429,
      code: 'TOO_MANY_REQUESTS',
    });
  });

  it('reports a retryAfterSeconds inside the window', async () => {
    await consume('login', 'retry-key', 1, 60);

    let error;
    try {
      await consume('login', 'retry-key', 1, 60);
    } catch (caught) {
      error = caught;
    }

    expect(error.details.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(error.details.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('starts a fresh window when the stored record has expired', async () => {
    const key = `login:${sha256('expired-key')}`;
    await RateLimit.create({
      key,
      count: 99,
      expiresAt: new Date(Date.now() - 5000),
    });

    await expect(consume('login', 'expired-key', 5, 60)).resolves.toBe(1);
    expect(await RateLimit.countDocuments({ key })).toBe(1);
  });

  it('does not extend the window while incrementing', async () => {
    await consume('login', 'stable-window', 5, 60);
    const first = await RateLimit.findOne({ key: `login:${sha256('stable-window')}` });

    await consume('login', 'stable-window', 5, 60);
    const second = await RateLimit.findOne({ key: `login:${sha256('stable-window')}` });

    expect(second.count).toBe(2);
    expect(second.expiresAt.getTime()).toBe(first.expiresAt.getTime());
  });

  it('retries once on a duplicate-key error', async () => {
    const spy = vi
      .spyOn(RateLimit, 'findOneAndUpdate')
      .mockRejectedValueOnce({ code: 11000 });

    await expect(consume('login', 'duplicate-key', 5, 60)).resolves.toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);

    spy.mockRestore();
  });
});

describe('resetLimit', () => {
  it('deletes only the matching hashed key', async () => {
    await consume('login', 'reset-me', 5, 60);
    await consume('login', 'keep-me', 5, 60);

    await resetLimit('login', 'reset-me');

    expect(await RateLimit.countDocuments({ key: `login:${sha256('reset-me')}` })).toBe(0);
    expect(await RateLimit.countDocuments({ key: `login:${sha256('keep-me')}` })).toBe(1);

    await expect(consume('login', 'reset-me', 5, 60)).resolves.toBe(1);
  });
});

describe('LIMITS', () => {
  it('matches the configured table', () => {
    expect(LIMITS).toEqual({
      'register-ip': { limit: 50, windowSeconds: 3600 },
      'register-email': { limit: 5, windowSeconds: 3600 },
      login: { limit: 10, windowSeconds: 900 },
      'login-ip': { limit: 100, windowSeconds: 900 },
      'resend-cooldown': { limit: 1, windowSeconds: 60 },
      'resend-hour': { limit: 5, windowSeconds: 3600 },
      'change-email': { limit: 3, windowSeconds: 3600 },
      'forgot-cooldown': { limit: 1, windowSeconds: 60 },
      'forgot-hour': { limit: 5, windowSeconds: 3600 },
      'forgot-ip': { limit: 50, windowSeconds: 3600 },
      'reset-ip': { limit: 60, windowSeconds: 900 },
      'google-ip': { limit: 100, windowSeconds: 900 },
      'google-link': { limit: 5, windowSeconds: 900 },
    });
  });
});
