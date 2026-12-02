import { describe, expect, it } from 'vitest';
import { randomToken, sha256 } from '../src/utils/crypto.js';
import { getClientIp } from '../src/utils/clientIp.js';
import { serializeUser } from '../src/utils/serializeUser.js';
import { flushBackground, runInBackground } from '../src/utils/background.js';

describe('crypto', () => {
  it('randomToken returns 32 random bytes as base64url', () => {
    const token = randomToken();
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(randomToken()).not.toBe(token);
  });

  it('sha256 returns the hex digest', () => {
    expect(sha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(sha256('abc')).toHaveLength(64);
  });
});

describe('getClientIp', () => {
  it('returns the socket address', () => {
    expect(getClientIp({ socket: { remoteAddress: '127.0.0.1' } })).toBe('127.0.0.1');
  });

  it('falls back to unknown', () => {
    expect(getClientIp({ socket: {} })).toBe('unknown');
    expect(getClientIp({})).toBe('unknown');
  });

  it('ignores forwarding headers', () => {
    const req = {
      socket: {},
      headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' },
    };
    expect(getClientIp(req)).toBe('unknown');
  });
});

describe('serializeUser', () => {
  it('returns exactly the public fields', () => {
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const serialized = serializeUser({
      id: 'abc',
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      role: 'entrepreneur',
      emailVerifiedAt: new Date('2025-12-31T00:00:00Z'),
      createdAt,
      passwordHash: 'hashed',
      googleId: 'google-1',
    });

    expect(Object.keys(serialized)).toEqual([
      'id',
      'fullName',
      'email',
      'role',
      'emailVerified',
      'createdAt',
    ]);
    expect(serialized).toEqual({
      id: 'abc',
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      role: 'entrepreneur',
      emailVerified: true,
      createdAt,
    });
    expect(serialized).not.toHaveProperty('passwordHash');
    expect(serialized).not.toHaveProperty('googleId');
    expect(typeof serialized.emailVerified).toBe('boolean');
  });

  it('reports unverified users as false', () => {
    const serialized = serializeUser({
      id: 'abc',
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      role: 'entrepreneur',
      emailVerifiedAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    expect(serialized.emailVerified).toBe(false);
  });
});

describe('background tasks', () => {
  it('flushBackground waits for pending work', async () => {
    let finished = false;
    runInBackground(
      new Promise((resolve) => {
        setTimeout(() => {
          finished = true;
          resolve();
        }, 50);
      })
    );

    expect(finished).toBe(false);
    await flushBackground();
    expect(finished).toBe(true);
  });

  it('handles rejections without unhandled rejections', async () => {
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);

    const logged = [];
    const originalError = console.error;
    console.error = (...args) => logged.push(args.join(' '));

    runInBackground(Promise.reject(new Error('background boom')));
    await flushBackground();
    await new Promise((resolve) => setTimeout(resolve, 50));

    console.error = originalError;
    process.off('unhandledRejection', onUnhandled);

    expect(unhandled).toBe(0);
    expect(logged.some((line) => line.includes('background boom'))).toBe(true);
  });
});
