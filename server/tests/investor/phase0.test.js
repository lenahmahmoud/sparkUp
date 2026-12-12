import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../src/index.js';
import { api, CLIENT_URL } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';
import { updateWithRevision } from '../../src/utils/investorRevisionUpdate.js';

describe('Phase 0 - investor scaffolding', () => {
  it('GET /api/investors/me requires auth', async () => {
    const res = await api().get('/api/investors/me');

    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it('GET /api/investors/me rejects entrepreneur role', async () => {
    const { cookie } = await authedUser({ role: 'entrepreneur' });
    const res = await api().get('/api/investors/me', { headers: { cookie } });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'FORBIDDEN' },
    });
  });

  it('GET /api/investors/me rejects developer/technical role', async () => {
    const { cookie } = await authedUser({ role: 'technical' });
    const res = await api().get('/api/investors/me', { headers: { cookie } });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'FORBIDDEN' },
    });
  });

  it('GET /api/investors/me returns null investor stub for investor role', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    const res = await api().get('/api/investors/me', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { investor: null },
    });
  });

  it('CSRF: wrong Origin on investor JSON POST is rejected by guard (real code returns BAD_ORIGIN for non-startup routes)', async () => {
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await api().post(
      '/api/investors/me',
      {},
      { headers: { cookie, origin: 'http://evil.example' } }
    );

    // csrfGuard.js is not edited (forbidden). For non-/api/startups/ routes it
    // returns BAD_ORIGIN; for /api/startups/ it returns CSRF_BLOCKED. Investor
    // routes fall under the non-startup branch.
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'BAD_ORIGIN' },
    });
  });

  it('CSRF: multipart POST to /api/investors/me/investments is rejected by guard (JSON required)', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    const boundary = '----sparkup-investor-multipart-boundary';

    const res = await request(app)
      .post('/api/investors/me/investments')
      .set('origin', CLIENT_URL)
      .set('cookie', cookie)
      .set('content-type', `multipart/form-data; boundary=${boundary}`)
      .send(`--${boundary}--\r\n`);

    expect(res.status).toBe(415);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'UNSUPPORTED_MEDIA_TYPE' },
    });
  });

  it('regression: GET /api/startups/me still works for an entrepreneur', async () => {
    const { cookie } = await authedUser({ role: 'entrepreneur' });
    const res = await api().get('/api/startups/me', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('startup');
  });

  it('regression: POST /api/startups/me/deck multipart still passes CSRF/content-type guard', async () => {
    const { cookie } = await authedUser({ role: 'entrepreneur' });
    const boundary = '----sparkup-deck-guard-check';

    // Empty multipart body: guard should allow it through (not 403/415). The
    // route may return 400/422 for missing file, which is fine - the point is
    // the CSRF/content-type guard did not block it.
    const res = await request(app)
      .post('/api/startups/me/deck')
      .set('origin', CLIENT_URL)
      .set('cookie', cookie)
      .set('content-type', `multipart/form-data; boundary=${boundary}`)
      .send(`--${boundary}--\r\n`);

    expect(res.status).not.toBe(403);
    expect(res.status).not.toBe(415);
    expect(res.body?.error?.code).not.toBe('CSRF_BLOCKED');
    expect(res.body?.error?.code).not.toBe('BAD_ORIGIN');
    expect(res.body?.error?.code).not.toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('router scoping: entrepreneur GET /api/investors/some-slug gets 404 INVESTOR_NOT_FOUND (not 403)', async () => {
    const { cookie } = await authedUser({ role: 'entrepreneur' });
    const res = await api().get('/api/investors/some-slug', {
      headers: { cookie },
    });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'INVESTOR_NOT_FOUND' },
    });
  });
});

describe('Phase 0 - investor revision helper (unit)', () => {
  const schema = new mongoose.Schema(
    {
      name: { type: String, default: '' },
      revision: { type: Number, default: 0 },
    },
    { versionKey: false }
  );
  const TestModel =
    mongoose.models.__InvestorRevisionTest ||
    mongoose.model('__InvestorRevisionTest', schema);

  it('success path bumps revision and returns fresh lean doc', async () => {
    const created = await TestModel.create({ name: 'before', revision: 0 });

    const result = await updateWithRevision(
      TestModel,
      created._id,
      () => TestModel.findById(created._id).lean(),
      (doc) => ({
        update: { $set: { name: `after-${doc.name}` } },
      })
    );

    expect(result.name).toBe('after-before');
    expect(result.revision).toBe(1);

    const stored = await TestModel.findById(created._id).lean();
    expect(stored.revision).toBe(1);
    expect(stored.name).toBe('after-before');
  });

  it('skip path does not write or bump revision', async () => {
    const created = await TestModel.create({ name: 'same', revision: 2 });

    const result = await updateWithRevision(
      TestModel,
      created._id,
      () => TestModel.findById(created._id).lean(),
      () => ({ skip: true })
    );

    expect(result.name).toBe('same');
    expect(result.revision).toBe(2);

    const stored = await TestModel.findById(created._id).lean();
    expect(stored.revision).toBe(2);
    expect(stored.name).toBe('same');
  });

  it('conflict path throws INVESTOR_CONFLICT after maxTries', async () => {
    const created = await TestModel.create({ name: 'conflict', revision: 0 });

    await expect(
      updateWithRevision(
        TestModel,
        created._id,
        () => TestModel.findById(created._id).lean(),
        (doc) => ({
          filter: { revision: doc.revision + 999 },
          update: { $set: { name: 'never' } },
        }),
        { maxTries: 2, jitterMs: 0 }
      )
    ).rejects.toMatchObject({
      name: 'AppError',
      status: 409,
      code: 'INVESTOR_CONFLICT',
    });

    const stored = await TestModel.findById(created._id).lean();
    expect(stored.name).toBe('conflict');
    expect(stored.revision).toBe(0);
  });

  it('missing doc throws INVESTOR_NOT_FOUND', async () => {
    const missingId = new mongoose.Types.ObjectId();

    await expect(
      updateWithRevision(
        TestModel,
        missingId,
        () => TestModel.findById(missingId).lean(),
        () => ({ update: { $set: { name: 'x' } } })
      )
    ).rejects.toMatchObject({
      name: 'AppError',
      status: 404,
      code: 'INVESTOR_NOT_FOUND',
    });
  });
});
