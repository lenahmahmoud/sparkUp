import { describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { api } from './helpers.js';
import { connectDB } from '../src/config/db.js';

describe('application', () => {
  it('returns the exact health response', async () => {
    const res = await api().get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: 'ok' } });
  });

  it('serves health without a database connection', async () => {
    const spy = vi.spyOn(mongoose, 'connect').mockRejectedValueOnce(new Error('db down'));
    delete globalThis.__sparkupDb;

    try {
      const res = await api().get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { status: 'ok' } });
    } finally {
      spy.mockRestore();
      await connectDB();
    }
  });

  it('sets no-store and helmet headers', async () => {
    const res = await api().get('/api/health');

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects a mutating request without Origin', async () => {
    const res = await api().post('/api/nope', {}, { skip: ['origin'] });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'BAD_ORIGIN', message: expect.any(String) },
    });
  });

  it('rejects a mutating request with a wrong Origin', async () => {
    const res = await api().post('/api/nope', {}, {
      headers: { origin: 'http://evil.example.com' },
    });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BAD_ORIGIN');
  });

  it('rejects a non-JSON Content-Type with 415', async () => {
    const res = await api().post('/api/nope', 'payload', {
      headers: { 'content-type': 'text/plain' },
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects a missing Content-Type with 415', async () => {
    const res = await api().post('/api/nope', undefined, { skip: ['content-type'] });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects malformed JSON with 400 INVALID_JSON', async () => {
    const res = await api().post('/api/nope', '{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects bodies larger than 10 KB with 413', async () => {
    const res = await api().post('/api/nope', { data: 'x'.repeat(11 * 1024) });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns 404 NOT_FOUND for unknown non-API routes', async () => {
    const res = await api().get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
  });

  it('routes unknown API paths through the database middleware and protected router', async () => {
    const res = await api().get('/api/nope');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});
