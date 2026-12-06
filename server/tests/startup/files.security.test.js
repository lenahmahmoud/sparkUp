import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/index.js';
import Startup from '../../src/models/Startup.js';
import { STARTUP_LIMITS } from '../../src/middlewares/startupOwnerRateLimit.js';
import { consume, resetLimit } from '../../src/services/rateLimit.service.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import { makePdf, pngBuffer, uploadRequest } from './files.helpers.js';

const DECK_URL = '/api/startups/me/deck';
const LOGO_URL = '/api/startups/me/logo';
const BAD_ORIGIN = 'http://evil.example.com';

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

describe('Phase 3 CSRF and origin protection', () => {
  it('returns 403 CSRF_BLOCKED for a bad Origin on deck upload', async () => {
    const res = await uploadRequest({
      url: DECK_URL,
      cookie: null,
      origin: BAD_ORIGIN,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_BLOCKED');
  });

  it('returns 403 CSRF_BLOCKED for a bad Origin on logo upload', async () => {
    const res = await uploadRequest({
      url: LOGO_URL,
      cookie: null,
      origin: BAD_ORIGIN,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_BLOCKED');
  });

  it('returns 403 CSRF_BLOCKED for a bad Origin on deck deletion', async () => {
    const res = await request(app)
      .delete(DECK_URL)
      .set('origin', BAD_ORIGIN)
      .set('content-type', 'application/json');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_BLOCKED');
  });

  it('lets a good Origin through to the deck controller', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(201);
  });

  it('lets a good Origin through to the logo controller', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });

    expect(res.status).toBe(201);
  });
});

describe('Phase 3 deck upload rate limit', () => {
  it('uses a 20-per-hour deck upload limit', () => {
    expect(STARTUP_LIMITS['deck-upload']).toEqual({
      limit: 20,
      windowSeconds: 3600,
    });
  });

  it('returns 429 on the 21st deck upload within the window', async () => {
    const { user, cookie } = await startedUser();
    const key = String(user._id);

    await resetLimit('deck-upload', key);
    for (let index = 0; index < 20; index += 1) {
      await consume('deck-upload', key, 20, 3600);
    }

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBeTruthy();

    const raw = await Startup.findOne({ ownerId: user._id }).lean();
    expect(raw.deck).toBeNull();
  });
});
