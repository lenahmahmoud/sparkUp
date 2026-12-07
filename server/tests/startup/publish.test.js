import { describe, expect, it, vi } from 'vitest';
import Startup from '../../src/models/Startup.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  patchProfile,
  startSetup,
} from './phase2.helpers.js';
import {
  moveStep,
  moveToPreview,
  publish,
  publishedUser,
} from './phase5.helpers.js';
import {
  makePdf,
  pngBuffer,
  uploadRequest,
} from './files.helpers.js';

const APEX = REQUIRED_PROFILE;

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

describe('POST /api/startups/me/publish', () => {
  it('returns STARTUP_NOT_FOUND when no startup exists', async () => {
    const { cookie } = await authedUser();

    const res = await publish(cookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('rejects publishing before reaching the preview step', async () => {
    const { cookie } = await startedUser();

    const res = await publish(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STEP_TRANSITION');
    expect(res.body.error.details).toEqual({ from: 'upload', to: 'confirmation' });
  });

  it('returns PROFILE_INCOMPLETE with the missing keys', async () => {
    const { cookie } = await authedUser();
    await moveToPreview(cookie);
    await patchProfile(cookie, { basics: { name: null } });

    const res = await publish(cookie);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(res.body.error.details.missing).toContainEqual({
      key: 'name',
      group: 'basics',
    });
    expect(res.body.error.details.fields).toHaveProperty('basics.name');
  });

  it('publishes a complete profile with 201 and a permanent slug', async () => {
    const { cookie } = await authedUser();
    await moveToPreview(cookie);

    const res = await publish(cookie);

    expect(res.status).toBe(201);
    const startup = res.body.data.startup;

    expect(startup.status).toBe('published');
    expect(startup.slug).toBe('apex-ai');
    expect(startup.publicPath).toBe('/startup/apex-ai');
    expect(startup.setup.currentStep).toBe('confirmation');
    expect(startup.publishedAt).toBeTruthy();
    expect(startup.revision).toBeGreaterThan(0);
  });

  it('is idempotent: a second publish returns 200 with the same slug', async () => {
    const { cookie } = await authedUser();
    await moveToPreview(cookie);

    const first = await publish(cookie);
    const second = await publish(cookie);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.startup.slug).toBe(first.body.data.startup.slug);
    expect(second.body.data.startup.publishedAt).toBe(
      first.body.data.startup.publishedAt
    );
  });

  it('is race-safe: 20 parallel publishes yield one slug and no errors', async () => {
    const { cookie } = await authedUser();
    await moveToPreview(cookie);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => publish(cookie))
    );

    const statuses = results.map((result) => result.status);
    expect(statuses.every((status) => status === 200 || status === 201)).toBe(
      true
    );

    const slugs = new Set(
      results.map((result) => result.body.data.startup.slug)
    );
    expect(slugs.size).toBe(1);
    expect([...slugs][0]).toBe('apex-ai');
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
  });

  it('gives two startups with the same name different slugs', async () => {
    const firstUser = await authedUser();
    await moveToPreview(firstUser.cookie);
    const first = await publish(firstUser.cookie);

    const secondUser = await authedUser();
    await moveToPreview(secondUser.cookie);
    const second = await publish(secondUser.cookie);

    expect(first.body.data.startup.slug).toBe('apex-ai');
    expect(second.body.data.startup.slug).toBe('apex-ai-2');
  });

  it('retries with the next slug when the database rejects a colliding slug', async () => {
    const firstUser = await authedUser();
    await moveToPreview(firstUser.cookie);
    const first = await publish(firstUser.cookie);
    expect(first.body.data.startup.slug).toBe('apex-ai');

    const secondUser = await authedUser();
    await moveToPreview(secondUser.cookie);

    const realExists = Startup.exists.bind(Startup);
    let calls = 0;
    const spy = vi
      .spyOn(Startup, 'exists')
      .mockImplementation(async (filter) => {
        calls += 1;
        // Pretend the base slug is free on the first probe so the insert
        // races into the unique index and raises a real E11000 error.
        if (calls === 1) return null;
        return realExists(filter);
      });

    try {
      const res = await publish(secondUser.cookie);

      expect(res.status).toBe(201);
      expect(res.body.data.startup.slug).toBe('apex-ai-2');
      expect(calls).toBeGreaterThan(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('falls back to the reserved base slug for a non-latin name', async () => {
    const { cookie } = await authedUser();
    await moveToPreview(cookie, {
      ...APEX,
      basics: { ...APEX.basics, name: 'شركة سبارك' },
    });

    const res = await publish(cookie);

    expect(res.status).toBe(201);
    expect(res.body.data.startup.slug).toBe('startup');
  });

  it('never changes the slug when the name changes after publishing', async () => {
    const { cookie } = await publishedUser();

    const patched = await patchProfile(cookie, {
      basics: { name: 'Apex AI Renamed' },
    });

    expect(patched.status).toBe(200);
    expect(patched.body.data.startup.slug).toBe('apex-ai');
    expect(patched.body.data.startup.profile.basics.name).toBe(
      'Apex AI Renamed'
    );
  });
});

describe('after publishing', () => {
  it('blocks setup step changes, skip-ai, and analysis start', async () => {
    const { cookie } = await publishedUser();
    const { api } = await import('../helpers.js');

    const step = await moveStep(cookie, 'complete');
    const skip = await api().post(
      '/api/startups/me/setup/skip-ai',
      {},
      { headers: { cookie } }
    );
    const analysis = await api().post(
      '/api/startups/me/analysis',
      {},
      { headers: { cookie } }
    );

    for (const res of [step, skip, analysis]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('STARTUP_PUBLISHED');
    }
  });

  it('still allows profile updates', async () => {
    const { cookie } = await publishedUser();

    const res = await patchProfile(cookie, {
      basics: { oneLineDescription: 'Updated after publishing' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.status).toBe('published');
    expect(res.body.data.startup.profile.basics.oneLineDescription).toBe(
      'Updated after publishing'
    );
  });

  it('rejects a profile update that would empty a required field', async () => {
    const { cookie } = await publishedUser();

    const res = await patchProfile(cookie, { basics: { name: null } });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(res.body.error.details.missing).toContainEqual({
      key: 'name',
      group: 'basics',
    });
  });

  it('still allows deck and logo uploads', async () => {
    const { cookie } = await publishedUser();
    const pdf = await makePdf(2);

    const deck = await uploadRequest({
      url: '/api/startups/me/deck',
      cookie,
      buffer: pdf,
      filename: 'pitch.pdf',
      contentType: 'application/pdf',
    });
    const logo = await uploadRequest({
      url: '/api/startups/me/logo',
      cookie,
      buffer: pngBuffer(64),
      filename: 'logo.png',
      contentType: 'image/png',
    });

    expect(deck.status).toBe(201);
    expect(logo.status).toBe(201);
    expect(deck.body.data.startup.status).toBe('published');
    expect(logo.body.data.startup.status).toBe('published');
    expect(deck.body.data.startup.deck.available).toBeUndefined();
    expect(deck.body.data.startup.deck.fileId).toBeTruthy();
    expect(logo.body.data.startup.logo.fileId).toBeTruthy();
  });
});
