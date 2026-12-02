import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validate } from '../src/middlewares/validate.js';
import { errorHandler } from '../src/middlewares/errorHandler.js';
import { AppError } from '../src/utils/AppError.js';

function buildApp() {
  const app = express();
  app.use(express.json());

  app.post(
    '/validated',
    validate(z.object({ name: z.string().min(2) })),
    (req, res) => res.json({ success: true, data: req.body })
  );

  app.get('/rate-limited', (req, res, next) =>
    next(
      new AppError(429, 'TOO_MANY_REQUESTS', 'Too many requests', {
        retryAfterSeconds: 42,
      })
    )
  );

  app.get('/boom', () => {
    throw new Error('internal secret detail');
  });

  app.use(errorHandler);

  return app;
}

describe('validate', () => {
  it('replaces the body with the parsed data', async () => {
    const res = await request(buildApp())
      .post('/validated')
      .set('content-type', 'application/json')
      .send({ name: 'Ada', ignored: 'value' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { name: 'Ada' } });
  });

  it('returns VALIDATION_ERROR with issues', async () => {
    const res = await request(buildApp())
      .post('/validated')
      .set('content-type', 'application/json')
      .send({ name: 'A' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual({
      fields: { name: expect.any(String) },
    });
  });

  it('treats a missing body as an empty object', async () => {
    const res = await request(buildApp())
      .post('/validated')
      .set('content-type', 'application/json')
      .send();

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('errorHandler', () => {
  it('sets Retry-After when retryAfterSeconds is present', async () => {
    const res = await request(buildApp()).get('/rate-limited');

    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('42');
    expect(res.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(res.body.error.details.retryAfterSeconds).toBe(42);
  });

  it('hides internal error details behind 500 INTERNAL_ERROR', async () => {
    const res = await request(buildApp()).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    expect(JSON.stringify(res.body)).not.toContain('internal secret detail');
  });
});
