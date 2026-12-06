import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { api } from '../helpers.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  cookieFor,
  createUser,
  fillRequiredProfile,
  moveToReview,
  patchProfile,
  skipAi,
  startSetup,
} from './phase2.helpers.js';

const OWNER_ENDPOINTS = [
  ['get', '/api/startups/me'],
  ['post', '/api/startups/me/setup/start'],
  ['put', '/api/startups/me/setup/step'],
  ['post', '/api/startups/me/setup/skip-ai'],
  ['patch', '/api/startups/me/profile'],
  ['post', '/api/startups/me/profile/confirm'],
];

const BASE_REQUIRED = [
  ['name', 'basics'],
  ['oneLineDescription', 'basics'],
  ['category', 'basics'],
  ['stage', 'basics'],
  ['problemStatement', 'problemSolution'],
  ['proposedSolution', 'problemSolution'],
  ['targetAudience', 'market'],
];

describe('Phase 2 access control', () => {
  it.each(OWNER_ENDPOINTS)('returns 401 for %s %s without a session', async (method, url) => {
    const res = await api()[method](url, method === 'get' ? undefined : {});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it.each(OWNER_ENDPOINTS)('returns 403 for a developer on %s %s', async (method, url) => {
    const { cookie } = await authedUser({ role: 'technical' });
    const res =
      method === 'get'
        ? await api().get(url, { headers: { cookie } })
        : await api()[method](url, {}, { headers: { cookie } });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it.each(OWNER_ENDPOINTS)('returns 403 for an investor on %s %s', async (method, url) => {
    const { cookie } = await authedUser({ role: 'investor' });
    const res =
      method === 'get'
        ? await api().get(url, { headers: { cookie } })
        : await api()[method](url, {}, { headers: { cookie } });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it.each(OWNER_ENDPOINTS)(
    'returns 403 for an unverified entrepreneur on %s %s',
    async (method, url) => {
      const { cookie } = await authedUser({ emailVerified: false });
      const res =
        method === 'get'
          ? await api().get(url, { headers: { cookie } })
          : await api()[method](url, {}, { headers: { cookie } });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    }
  );

  it('allows a verified entrepreneur to read their own view', async () => {
    const { cookie } = await authedUser();

    const res = await api().get('/api/startups/me', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { startup: null } });
  });
});

describe('Phase 2 draft lifecycle', () => {
  it('returns null before the startup is created', async () => {
    const { cookie } = await authedUser();

    const res = await api().get('/api/startups/me', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup).toBeNull();
  });

  it('creates the draft on the first setup/start with 201', async () => {
    const { cookie } = await authedUser();

    const res = await startSetup(cookie);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const startup = res.body.data.startup;
    expect(startup.id).toMatch(/^[a-f0-9]{24}$/);
    expect(startup.status).toBe('draft');
    expect(startup.revision).toBe(0);
    expect(startup.setup.currentStep).toBe('upload');
    expect(startup.setup.stepNumber).toBe(1);
    expect(startup.setup.aiSkipped).toBe(false);
    expect(startup.setup.lastSavedAt).toBeTruthy();
    expect(startup.fieldMeta).toEqual({});
    expect(startup.profile.basics.name).toBeNull();
    expect(startup.profile.market.revenueModel).toEqual([]);
    expect(startup.profile.funding.seekingInvestment).toBe(false);
  });

  it('is idempotent on a second setup/start with 200 and the same id', async () => {
    const { cookie } = await authedUser();

    const first = await startSetup(cookie);
    const second = await startSetup(cookie);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.startup.id).toBe(first.body.data.startup.id);
    expect(second.body.data.startup.revision).toBe(0);
  });

  it('never resets an existing draft', async () => {
    const { cookie } = await authedUser();

    await startSetup(cookie);
    await skipAi(cookie);
    const patched = await patchProfile(cookie, { company: { location: 'Cairo' } });
    expect(patched.status).toBe(200);

    const again = await startSetup(cookie);

    expect(again.status).toBe(200);
    expect(again.body.data.startup.setup.currentStep).toBe('review');
    expect(again.body.data.startup.profile.company.location).toBe('Cairo');
  });

  it('creates exactly one document under twenty parallel start requests', async () => {
    const { cookie } = await authedUser();

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => startSetup(cookie))
    );

    expect(responses.every((res) => res.status === 200 || res.status === 201)).toBe(true);
    expect(responses.filter((res) => res.status === 201)).toHaveLength(1);

    const ids = new Set(responses.map((res) => res.body.data.startup.id));
    expect(ids.size).toBe(1);
    expect(await Startup.countDocuments()).toBe(1);
  });

  it('isolates owners: a second user cannot read or modify the first startup', async () => {
    const first = await authedUser();
    const second = await authedUser();

    const created = await startSetup(first.cookie);
    expect(created.status).toBe(201);

    const read = await api().get('/api/startups/me', {
      headers: { cookie: second.cookie },
    });
    expect(read.status).toBe(200);
    expect(read.body.data.startup).toBeNull();

    const write = await patchProfile(second.cookie, { company: { location: 'Cairo' } });
    expect(write.status).toBe(404);
    expect(write.body.error.code).toBe('STARTUP_NOT_FOUND');

    const firstRead = await api().get('/api/startups/me', {
      headers: { cookie: first.cookie },
    });
    expect(firstRead.body.data.startup.profile.company.location).toBeNull();
  });
});

describe('Phase 2 skip-AI', () => {
  it('moves upload to review and sets aiSkipped without field metadata', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await skipAi(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.startup.setup.currentStep).toBe('review');
    expect(res.body.data.startup.setup.aiSkipped).toBe(true);
    expect(res.body.data.startup.fieldMeta).toEqual({});
    expect(res.body.data.startup.revision).toBe(1);
  });

  it('is idempotent at review and does not write or increment revision', async () => {
    const { cookie } = await authedUser();
    const started = await startSetup(cookie);
    const first = await skipAi(cookie);

    const second = await skipAi(cookie);

    expect(second.status).toBe(200);
    expect(second.body.data.startup.revision).toBe(first.body.data.startup.revision);
    expect(second.body.data.startup.setup.lastSavedAt).toBe(
      first.body.data.startup.setup.lastSavedAt
    );
    expect(started.body.data.startup.revision).toBe(0);
  });

  it('rejects skip-AI from complete with 409', async () => {
    const { cookie } = await authedUser();
    await moveToReview(cookie);
    await fillRequiredProfile(cookie);

    const moved = await api().put(
      '/api/startups/me/setup/step',
      { step: 'complete' },
      { headers: { cookie } }
    );
    expect(moved.status).toBe(200);

    const res = await skipAi(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STEP_TRANSITION');
    expect(res.body.error.details).toEqual({ from: 'complete', to: 'review' });
  });

  it('preserves existing deck metadata', async () => {
    const { cookie, user } = await authedUser();
    await startSetup(cookie);

    const deck = {
      fileId: 'deck-1',
      originalName: 'pitch.pdf',
      sizeBytes: 1234,
      pageCount: 9,
      storageKey: 'private/deck-key',
      uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
    };

    await Startup.updateOne({ ownerId: user._id }, { $set: { deck } });

    const res = await skipAi(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.startup.deck).toEqual({
      fileId: 'deck-1',
      originalName: 'pitch.pdf',
      sizeBytes: 1234,
      pageCount: 9,
      uploadedAt: '2031-01-01T00:00:00.000Z',
    });

    const raw = await Startup.findOne({ ownerId: user._id }).lean();
    expect(raw.deck.storageKey).toBe('private/deck-key');
  });
});

describe('Phase 2 step transitions', () => {
  it('blocks review -> complete when the profile is incomplete', async () => {
    const { cookie } = await authedUser();
    await moveToReview(cookie);
    const before = await api().get('/api/startups/me', { headers: { cookie } });

    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'complete' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(res.body.error.details.missing).toEqual(
      BASE_REQUIRED.map(([key, group]) => ({ key, group }))
    );
    expect(Object.keys(res.body.error.details.fields).sort()).toEqual(
      BASE_REQUIRED.map(([key, group]) => `${group}.${key}`).sort()
    );

    const after = await api().get('/api/startups/me', { headers: { cookie } });
    expect(after.body.data.startup.setup.currentStep).toBe('review');
    expect(after.body.data.startup.revision).toBe(before.body.data.startup.revision);
  });

  it('allows review -> complete after the required fields are patched', async () => {
    const { cookie } = await authedUser();
    await moveToReview(cookie);

    const patched = await patchProfile(cookie, REQUIRED_PROFILE);
    expect(patched.status).toBe(200);

    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'complete' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data.startup.setup.currentStep).toBe('complete');
    expect(res.body.data.startup.requiredMissing).toEqual([]);
  });

  it('rejects upload -> preview with correct from/to details', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'preview' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STEP_TRANSITION');
    expect(res.body.error.details).toEqual({ from: 'upload', to: 'preview' });
  });

  it('rejects processing and confirmation with 422', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    for (const step of ['processing', 'confirmation']) {
      const res = await api().put(
        '/api/startups/me/setup/step',
        { step },
        { headers: { cookie } }
      );

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('treats a same-step request as a no-op', async () => {
    const { cookie } = await authedUser();
    const created = await startSetup(cookie);

    const same = await api().put(
      '/api/startups/me/setup/step',
      { step: 'upload' },
      { headers: { cookie } }
    );

    expect(same.status).toBe(200);
    expect(same.body.data.startup.revision).toBe(created.body.data.startup.revision);
    expect(same.body.data.startup.setup.lastSavedAt).toBe(
      created.body.data.startup.setup.lastSavedAt
    );

    const review = await skipAi(cookie);
    const sameReview = await api().put(
      '/api/startups/me/setup/step',
      { step: 'review' },
      { headers: { cookie } }
    );

    expect(sameReview.status).toBe(200);
    expect(sameReview.body.data.startup.revision).toBe(
      review.body.data.startup.revision
    );
  });

  it('reports both conditional funding fields when seeking investment', async () => {
    const { cookie } = await authedUser();
    await moveToReview(cookie);

    await patchProfile(cookie, { funding: { seekingInvestment: true } });

    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'complete' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    const keys = res.body.error.details.missing.map((item) => item.key);
    expect(keys).toContain('amountRequestedUsd');
    expect(keys).toContain('equityOfferedPercent');
  });

  it('returns VALIDATION_ERROR for cross-field issues on a transition', async () => {
    const { user, cookie } = await authedUser();
    await moveToReview(cookie);
    await fillRequiredProfile(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.funding.amountRequestedUsd': 100,
          'profile.funding.committedUsd': 150,
        },
      }
    );

    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'complete' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields).toHaveProperty('funding.committedUsd');

    const current = await api().get('/api/startups/me', { headers: { cookie } });
    expect(current.body.data.startup.setup.currentStep).toBe('review');
  });

  it('does not overwrite a concurrent step change', async () => {
    const { cookie } = await authedUser();
    await moveToReview(cookie);
    await fillRequiredProfile(cookie);

    const [a, b] = await Promise.all([
      api().put(
        '/api/startups/me/setup/step',
        { step: 'upload' },
        { headers: { cookie } }
      ),
      api().put(
        '/api/startups/me/setup/step',
        { step: 'complete' },
        { headers: { cookie } }
      ),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe('INVALID_STEP_TRANSITION');

    const current = await api().get('/api/startups/me', { headers: { cookie } });
    expect(['upload', 'complete']).toContain(
      current.body.data.startup.setup.currentStep
    );

    const winner = a.status === 200 ? a : b;
    expect(current.body.data.startup.setup.currentStep).toBe(
      winner.body.data.startup.setup.currentStep
    );
  });
});
