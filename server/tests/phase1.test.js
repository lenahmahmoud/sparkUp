import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { z } from 'zod';
import { api, CLIENT_URL } from './helpers.js';
import { connectDB } from '../src/config/db.js';
import { dbReady } from '../src/middlewares/dbReady.js';
import { errorHandler } from '../src/middlewares/errorHandler.js';
import { validate } from '../src/middlewares/validate.js';
import { consume, LIMITS } from '../src/services/rateLimit.service.js';
import { randomToken, sha256 } from '../src/utils/crypto.js';
import { AppError } from '../src/utils/AppError.js';
import { runInBackground, flushBackground } from '../src/utils/background.js';
import { serializeUser } from '../src/utils/serializeUser.js';
import AuthToken from '../src/models/AuthToken.js';
import RateLimit from '../src/models/RateLimit.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';

describe('Phase 1 security base', () => {
  it('health works without touching the database routes', async () => {
    const res = await api().get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: 'ok' } });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects a mutating request without Origin', async () => {
    const res = await api().post('/api/auth/register', {}, { skip: ['origin'] });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'BAD_ORIGIN',
        message: 'Request origin is not allowed',
      },
    });
  });

  it('rejects a non-JSON content type', async () => {
    const res = await api().post('/api/auth/register', '{}', {
      headers: { 'content-type': 'text/plain' },
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects malformed JSON', async () => {
    const res = await api().post('/api/auth/register', '{', {
      headers: { 'content-type': 'application/json' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects payloads larger than 10kb', async () => {
    const res = await api().post('/api/auth/register', {
      blob: 'x'.repeat(11 * 1024),
    });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns NOT_FOUND outside /api', async () => {
    const res = await api().get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
      },
    });
  });
});

describe('Phase 1 MongoDB rate limiter', () => {
  it('allows N requests, returns 429 with Retry-After, then allows after expiry', async () => {
    const action = 'phase1-test';
    const rawKey = 'phase1-user@example.com';
    const limit = 2;
    const windowSeconds = 60;

    const app = express();
    app.get('/limited', async (req, res, next) => {
      try {
        const count = await consume(action, rawKey, limit, windowSeconds);
        res.json({ success: true, data: { count } });
      } catch (error) {
        next(error);
      }
    });
    app.use(errorHandler);

    for (let i = 1; i <= limit; i += 1) {
      const res = await request(app).get('/limited');
      expect(res.status).toBe(200);
      expect(res.body.data.count).toBe(i);
    }

    const blocked = await request(app).get('/limited');
    expect(blocked.status).toBe(429);
    expect(blocked.body.success).toBe(false);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(blocked.body.error.details.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    const key = `${action}:${sha256(rawKey)}`;
    await RateLimit.updateOne(
      { key },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const allowedAgain = await request(app).get('/limited');
    expect(allowedAgain.status).toBe(200);
    expect(allowedAgain.body.data.count).toBe(1);
  });
});

describe('Phase 1 indexes', () => {
  const findIndexByKey = (indexes, key) =>
    indexes.find((index) => index.key?.[key] === 1);

  it('enforces unique email and partial googleId indexes', async () => {
    const baseUser = {
      fullName: 'Phase One User',
      role: 'technical',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
    };

    const withoutGoogleA = await User.create({
      ...baseUser,
      email: 'no-google-a@example.com',
    });
    const withoutGoogleB = await User.create({
      ...baseUser,
      email: 'no-google-b@example.com',
    });

    expect(withoutGoogleA.googleId).toBeUndefined();
    expect(withoutGoogleB.googleId).toBeUndefined();

    await expect(
      User.create({ ...baseUser, email: 'no-google-a@example.com' })
    ).rejects.toMatchObject({ code: 11000 });

    await expect(
      User.create({
        ...baseUser,
        email: 'google-a@example.com',
        googleId: 'google-user-1',
      })
    ).resolves.toBeTruthy();

    await expect(
      User.create({
        ...baseUser,
        email: 'google-b@example.com',
        googleId: 'google-user-1',
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('creates TTL and unique indexes for every required model', async () => {
    const [userIndexes, sessionIndexes, authTokenIndexes, rateLimitIndexes] =
      await Promise.all([
        User.collection.indexes(),
        Session.collection.indexes(),
        AuthToken.collection.indexes(),
        RateLimit.collection.indexes(),
      ]);

    const emailIndex = findIndexByKey(userIndexes, 'email');
    expect(emailIndex?.unique).toBe(true);

    const googleIndex = findIndexByKey(userIndexes, 'googleId');
    expect(googleIndex?.unique).toBe(true);
    expect(googleIndex?.partialFilterExpression).toEqual({
      googleId: { $type: 'string' },
    });

    const sessionTokenIndex = findIndexByKey(sessionIndexes, 'tokenHash');
    expect(sessionTokenIndex?.unique).toBe(true);
    expect(findIndexByKey(sessionIndexes, 'userId')).toBeTruthy();
    expect(findIndexByKey(sessionIndexes, 'expiresAt')?.expireAfterSeconds).toBe(0);

    const authTokenHashIndex = findIndexByKey(authTokenIndexes, 'tokenHash');
    expect(authTokenHashIndex?.unique).toBe(true);
    expect(findIndexByKey(authTokenIndexes, 'expiresAt')?.expireAfterSeconds).toBe(
      0
    );

    const rateLimitKeyIndex = findIndexByKey(rateLimitIndexes, 'key');
    expect(rateLimitKeyIndex?.unique).toBe(true);
    expect(findIndexByKey(rateLimitIndexes, 'expiresAt')?.expireAfterSeconds).toBe(0);
  });

  it('enforces the unique Session.tokenHash index', async () => {
    const session = {
      userId: new mongoose.Types.ObjectId(),
      tokenHash: 'session-token-hash',
      type: 'full',
      rememberMe: true,
      expiresAt: new Date(Date.now() + 60_000),
    };

    await Session.create(session);

    await expect(
      Session.create({
        ...session,
        userId: new mongoose.Types.ObjectId(),
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('enforces the unique AuthToken.tokenHash index', async () => {
    const token = {
      type: 'verify_email',
      tokenHash: 'auth-token-hash',
      userId: new mongoose.Types.ObjectId(),
      email: 'token-owner@example.com',
      expiresAt: new Date(Date.now() + 60_000),
    };

    await AuthToken.create(token);

    await expect(
      AuthToken.create({
        ...token,
        email: 'other-owner@example.com',
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('enforces the unique RateLimit.key index', async () => {
    const record = {
      key: 'unique-rate-limit-key',
      count: 1,
      expiresAt: new Date(Date.now() + 60_000),
    };

    await RateLimit.create(record);

    await expect(RateLimit.create({ ...record })).rejects.toMatchObject({
      code: 11000,
    });
  });
});

describe('Phase 1 database connection', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    delete globalThis.__sparkupDb;
    await connectDB();
  });

  it('caches the connection attempt and creates all model indexes once', async () => {
    const connectSpy = vi.spyOn(mongoose, 'connect');
    const indexSpies = [User, Session, AuthToken, RateLimit].map((Model) =>
      vi.spyOn(Model, 'createIndexes')
    );

    delete globalThis.__sparkupDb;

    const first = connectDB();
    const second = connectDB();

    await Promise.all([first, second]);

    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy).toHaveBeenCalledWith(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000,
      bufferCommands: false,
      autoIndex: false,
      maxIdleTimeMS: 5000,
    });

    for (const spy of indexSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    expect(globalThis.__sparkupDb).toBeDefined();
  });

  it('clears a rejected connection so the next call retries', async () => {
    const originalConnect = mongoose.connect.bind(mongoose);
    const connectSpy = vi
      .spyOn(mongoose, 'connect')
      .mockRejectedValueOnce(new Error('simulated connection failure'))
      .mockImplementation((...args) => originalConnect(...args));

    delete globalThis.__sparkupDb;

    await expect(connectDB()).rejects.toThrow('simulated connection failure');
    expect(globalThis.__sparkupDb).toBeUndefined();

    await expect(connectDB()).resolves.toBeUndefined();
    expect(globalThis.__sparkupDb).toBeDefined();
    expect(connectSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects and clears the cache when index creation fails', async () => {
    const indexSpy = vi
      .spyOn(AuthToken, 'createIndexes')
      .mockRejectedValueOnce(new Error('simulated index failure'));

    delete globalThis.__sparkupDb;

    await expect(connectDB()).rejects.toThrow('simulated index failure');
    expect(globalThis.__sparkupDb).toBeUndefined();
    expect(indexSpy).toHaveBeenCalledTimes(1);
  });

  it('dbReady returns 503 and blocks the request when index creation fails', async () => {
    const secret = 'mongodb+srv://user:pass@cluster/db';
    const failure = new Error(`index creation failed: ${secret}`);
    const indexSpy = vi
      .spyOn(RateLimit, 'createIndexes')
      .mockRejectedValueOnce(failure);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    delete globalThis.__sparkupDb;

    const app = express();
    let reached = false;
    app.get('/guarded', dbReady, (req, res) => {
      reached = true;
      res.json({ success: true });
    });
    app.use(errorHandler);

    const res = await request(app).get('/guarded');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable',
      },
    });
    expect(reached).toBe(false);
    expect(indexSpy).toHaveBeenCalledTimes(1);

    const log = errorSpy.mock.calls.map(([message]) => String(message)).join(' | ');
    expect(log).toContain('[db] Error while connecting or creating indexes');
    expect(log).not.toContain(secret);
  });

  it('dbReady returns 503 when the database connection fails', async () => {
    const secret = 'mongodb+srv://user:pass@cluster/db';
    const failure = new Error(secret);
    failure.name = 'MongoNetworkError';

    const originalConnect = mongoose.connect.bind(mongoose);
    vi.spyOn(mongoose, 'connect')
      .mockRejectedValueOnce(failure)
      .mockImplementation((...args) => originalConnect(...args));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    delete globalThis.__sparkupDb;

    const app = express();
    let reached = false;
    app.get('/guarded', dbReady, (req, res) => {
      reached = true;
      res.json({ success: true });
    });
    app.use(errorHandler);

    const res = await request(app).get('/guarded');

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(reached).toBe(false);

    const log = errorSpy.mock.calls.map(([message]) => String(message)).join(' | ');
    expect(log).toContain(
      '[db] MongoNetworkError while connecting or creating indexes'
    );
    expect(log).not.toContain(secret);
  });
});

describe('Phase 1 error sanitization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a generic 500 without leaking error details', async () => {
    const secret = 'mongodb+srv://user:pass@cluster/db';
    const failure = new Error(`connection failed: ${secret}`);
    failure.name = 'MongoNetworkError';
    failure.code = 'ECONNREFUSED';
    failure.body = { password: 'super-secret-password' };
    failure.cookies = { su_session: 'secret-cookie' };

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const app = express();
    app.get('/boom', (req, res, next) => next(failure));
    app.use(errorHandler);

    const res = await request(app).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });

    const log = errorSpy.mock.calls.map(([message]) => String(message)).join(' | ');
    expect(log).toBe('[error] MongoNetworkError (ECONNREFUSED)');
    expect(log).not.toContain(secret);
    expect(log).not.toContain('super-secret-password');
    expect(log).not.toContain('secret-cookie');
  });

  it('omits details when an AppError has none', async () => {
    const app = express();
    app.get('/app-error', (req, res, next) =>
      next(new AppError(400, 'VALIDATION_ERROR', 'Validation failed'))
    );
    app.use(errorHandler);

    const res = await request(app).get('/app-error');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
      },
    });
    expect(res.body.error).not.toHaveProperty('details');
  });

  it('delegates when headers have already been sent', () => {
    const failure = new Error('late failure');
    const next = vi.fn();
    const res = { headersSent: true };

    errorHandler(failure, {}, res, next);

    expect(next).toHaveBeenCalledWith(failure);
  });

  it('maps unsupported charset errors to 415', async () => {
    const res = await api().post('/api/auth/register', '{}', {
      headers: {
        'content-type': 'application/json; charset=definitely-not-a-charset',
      },
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });
});

describe('Phase 1 origin helper', () => {
  it('uses the configured client origin for mutating requests', async () => {
    expect(CLIENT_URL).toBe('http://localhost:5173');

    const res = await api().post('/api/auth/register', {});

    expect(res.status).not.toBe(403);
  });
});

describe('Phase 1 core utilities', () => {
  it('uses the A13 rate limit table', () => {
    expect(LIMITS).toEqual({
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
    });
  });

  it('returns the first validation message per field', async () => {
    const app = express();
    app.use(express.json());
    app.post(
      '/validate',
      validate(
        z.object({
          fullName: z.string().min(2, 'Name too short').max(80, 'Name too long'),
          email: z.string().min(3, 'Email too short'),
        })
      ),
      (req, res) => res.json({ success: true, data: req.body })
    );
    app.use(errorHandler);

    const res = await request(app)
      .post('/validate')
      .send({ fullName: 'x', email: 'a' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual({
      fields: {
        fullName: 'Name too short',
        email: 'Email too short',
      },
    });
  });

  it('serializes users without passwordHash or googleId', () => {
    const createdAt = new Date();
    const user = {
      _id: 'user-id',
      fullName: 'Safe User',
      email: 'safe@example.com',
      role: 'investor',
      emailVerifiedAt: new Date(),
      createdAt,
      passwordHash: 'must-not-appear',
      googleId: 'must-not-appear-either',
    };

    const serialized = serializeUser(user);

    expect(serialized).toEqual({
      id: 'user-id',
      fullName: 'Safe User',
      email: 'safe@example.com',
      role: 'investor',
      emailVerified: true,
      createdAt,
    });
    expect(JSON.stringify(serialized)).not.toContain('must-not-appear');
  });

  it('keeps AppError values and produces safe token hashes', () => {
    const error = new AppError(429, 'TOO_MANY_REQUESTS', 'Too many requests', {
      retryAfterSeconds: 12,
    });

    expect(error).toMatchObject({
      name: 'AppError',
      status: 429,
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests',
      details: { retryAfterSeconds: 12 },
    });
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sha256('abc')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('tracks background work until it settles', async () => {
    let resolveWork;
    const work = new Promise((resolve) => {
      resolveWork = resolve;
    });
    let settled = false;

    const tracked = runInBackground(work);
    tracked.finally(() => {
      settled = true;
    });
    resolveWork();

    await flushBackground();

    expect(settled).toBe(true);
  });

  it('logs only the rejected background error name and message', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    runInBackground(Promise.reject(new Error('background failure')));
    await flushBackground();

    expect(errorSpy).toHaveBeenCalledWith('[background] Error: background failure');
    errorSpy.mockRestore();
  });
});
