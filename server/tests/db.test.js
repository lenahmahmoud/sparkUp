import { afterEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { connectDB } from '../src/config/db.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import AuthToken from '../src/models/AuthToken.js';
import RateLimit from '../src/models/RateLimit.js';
import { api } from './helpers.js';

const makeUser = (overrides = {}) => ({
  fullName: 'Test User',
  email: `user-${Math.random().toString(36).slice(2)}@example.com`,
  passwordHash: 'stored-hash',
  role: 'entrepreneur',
  termsAcceptedAt: new Date(),
  termsVersion: '1.0',
  ...overrides,
});

const indexByKey = (indexes, key) => indexes.find((index) => index.key?.[key] === 1);

afterEach(async () => {
  vi.restoreAllMocks();
  delete globalThis.__sparkupDb;
  await connectDB();
});

describe('connectDB', () => {
  it('connects to MongoDB', async () => {
    await connectDB();
    expect(mongoose.connection.readyState).toBe(1);
  });

  it('caches the connection promise on globalThis', async () => {
    delete globalThis.__sparkupDb;

    const first = connectDB();
    const second = connectDB();

    expect(globalThis.__sparkupDb).toBe(first);
    expect(second).toBe(first);

    await first;
  });

  it('shares one connection attempt between concurrent calls', async () => {
    delete globalThis.__sparkupDb;
    const realConnect = mongoose.connect.bind(mongoose);
    const spy = vi
      .spyOn(mongoose, 'connect')
      .mockImplementation((...args) => realConnect(...args));

    const [first, second] = [connectDB(), connectDB()];
    expect(first).toBe(second);

    await first;
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('clears the cache when the connection fails', async () => {
    delete globalThis.__sparkupDb;
    vi.spyOn(mongoose, 'connect').mockRejectedValueOnce(new Error('connection failed'));

    await expect(connectDB()).rejects.toThrow('connection failed');
    expect(globalThis.__sparkupDb).toBeUndefined();
  });

  it('retries successfully after a failed connection', async () => {
    delete globalThis.__sparkupDb;
    const spy = vi
      .spyOn(mongoose, 'connect')
      .mockRejectedValueOnce(new Error('temporary failure'));

    await expect(connectDB()).rejects.toThrow('temporary failure');
    spy.mockRestore();

    await connectDB();
    expect(mongoose.connection.readyState).toBe(1);
  });

  it('rejects and clears the cache when index creation fails', async () => {
    delete globalThis.__sparkupDb;
    vi.spyOn(User, 'createIndexes').mockRejectedValueOnce(new Error('index failure'));

    await expect(connectDB()).rejects.toThrow('index failure');
    expect(globalThis.__sparkupDb).toBeUndefined();
  });

  it('answers 503 when the database is unavailable', async () => {
    delete globalThis.__sparkupDb;
    vi.spyOn(mongoose, 'connect').mockRejectedValueOnce(new Error('db down'));

    const res = await api().get('/api/nope');

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});

describe('indexes', () => {
  it('creates the User indexes including unique email and partial googleId', async () => {
    await connectDB();
    const indexes = await User.collection.indexes();

    const email = indexByKey(indexes, 'email');
    expect(email.unique).toBe(true);

    const googleId = indexByKey(indexes, 'googleId');
    expect(googleId.unique).toBe(true);
    expect(googleId.partialFilterExpression).toEqual({
      googleId: { $type: 'string' },
    });
  });

  it('creates Session indexes including a TTL on expiresAt', async () => {
    await connectDB();
    const indexes = await Session.collection.indexes();

    expect(indexByKey(indexes, 'tokenHash').unique).toBe(true);
    expect(indexByKey(indexes, 'userId')).toBeDefined();

    const ttl = indexByKey(indexes, 'expiresAt');
    expect(ttl.expireAfterSeconds).toBe(0);
  });

  it('creates AuthToken indexes including a TTL on expiresAt', async () => {
    await connectDB();
    const indexes = await AuthToken.collection.indexes();

    expect(indexByKey(indexes, 'tokenHash').unique).toBe(true);

    const ttl = indexByKey(indexes, 'expiresAt');
    expect(ttl.expireAfterSeconds).toBe(0);
  });

  it('creates RateLimit indexes including a TTL on expiresAt', async () => {
    await connectDB();
    const indexes = await RateLimit.collection.indexes();

    expect(indexByKey(indexes, 'key').unique).toBe(true);

    const ttl = indexByKey(indexes, 'expiresAt');
    expect(ttl.expireAfterSeconds).toBe(0);
  });
});

describe('unique index behavior', () => {
  it('rejects duplicate emails', async () => {
    await connectDB();
    await User.create(makeUser({ email: 'duplicate@example.com' }));

    await expect(
      User.create(makeUser({ email: 'duplicate@example.com' }))
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('allows multiple users without googleId', async () => {
    await connectDB();
    await User.create(makeUser());
    await User.create(makeUser());

    expect(await User.countDocuments()).toBe(2);
  });

  it('rejects duplicate non-empty googleId values', async () => {
    await connectDB();
    await User.create(makeUser({ googleId: 'google-123' }));

    await expect(
      User.create(makeUser({ googleId: 'google-123' }))
    ).rejects.toMatchObject({ code: 11000 });
  });
});
