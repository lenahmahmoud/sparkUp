import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { api } from '../helpers.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  patchProfile,
  startSetup,
} from './phase2.helpers.js';

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

async function currentStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

describe('Phase 2 profile PATCH', () => {
  it('writes confirmed/user metadata for an AI field', async () => {
    const { user, cookie } = await startedUser();

    const res = await patchProfile(cookie, { basics: { name: 'Apex AI' } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.basics.name).toBe('Apex AI');
    expect(res.body.data.startup.fieldMeta.name).toEqual({
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: null,
    });
    expect(res.body.data.startup.revision).toBe(1);
    expect(res.body.data.startup.setup.lastSavedAt).toBeTruthy();

    const raw = await currentStartup(user);
    expect(raw.revision).toBe(1);
    expect(raw.profile.basics.name).toBe('Apex AI');
  });

  it('does not create AI metadata for a non-AI field', async () => {
    const { cookie } = await startedUser();

    const res = await patchProfile(cookie, { company: { location: 'Cairo' } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.company.location).toBe('Cairo');
    expect(res.body.data.startup.fieldMeta.location).toBeUndefined();
  });

  it('clears a nullable AI field and marks it missing/user', async () => {
    const { cookie } = await startedUser();
    await patchProfile(cookie, { basics: { targetMarket: 'Logistics' } });

    const res = await patchProfile(cookie, { basics: { targetMarket: null } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.basics.targetMarket).toBeNull();
    expect(res.body.data.startup.fieldMeta.targetMarket).toEqual({
      state: 'missing',
      source: 'user',
      note: null,
      sourceRef: null,
    });
  });

  it('marks a cleared AI array as missing/user', async () => {
    const { cookie } = await startedUser();
    await patchProfile(cookie, { market: { revenueModel: ['SaaS'] } });

    const res = await patchProfile(cookie, { market: { revenueModel: [] } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.market.revenueModel).toEqual([]);
    expect(res.body.data.startup.fieldMeta.revenueModel).toEqual({
      state: 'missing',
      source: 'user',
      note: null,
      sourceRef: null,
    });
  });

  it('rejects unknown groups and fields with 422', async () => {
    const { cookie } = await startedUser();

    const unknownGroup = await patchProfile(cookie, { evil: { name: 'x' } });
    expect(unknownGroup.status).toBe(422);
    expect(unknownGroup.body.error.code).toBe('VALIDATION_ERROR');

    const unknownField = await patchProfile(cookie, { basics: { evil: 'x' } });
    expect(unknownField.status).toBe(422);
    expect(unknownField.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects read-only properties with 422', async () => {
    const { cookie } = await startedUser();

    for (const body of [
      { website: { domainVerification: { status: 'verified' } } },
      { slug: 'apex-ai' },
      { status: 'published' },
      { deck: {} },
      { logo: {} },
    ]) {
      const res = await patchProfile(cookie, body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('resets domain verification when the website host changes', async () => {
    const { user, cookie } = await startedUser();
    await patchProfile(cookie, { website: { websiteUrl: 'https://apexai.io' } });
    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.website.domainVerification': {
            status: 'verified',
            host: 'apexai.io',
            recordHost: '_sparkup.apexai.io',
            recordValue: 'token',
            checkedAt: new Date(),
            verifiedAt: new Date(),
          },
        },
      }
    );

    const changed = await patchProfile(cookie, {
      website: { websiteUrl: 'https://newdomain.com' },
    });

    expect(changed.status).toBe(200);
    expect(changed.body.data.startup.profile.website.domainVerification).toEqual({
      status: 'unverified',
      host: null,
      recordHost: null,
      recordValue: null,
      checkedAt: null,
      verifiedAt: null,
    });
  });

  it('keeps domain verification when only the path changes', async () => {
    const { user, cookie } = await startedUser();
    await patchProfile(cookie, { website: { websiteUrl: 'https://apexai.io' } });
    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.website.domainVerification': {
            status: 'verified',
            host: 'apexai.io',
            recordHost: '_sparkup.apexai.io',
            recordValue: 'token',
            checkedAt: new Date(),
            verifiedAt: new Date(),
          },
        },
      }
    );

    const res = await patchProfile(cookie, {
      website: { websiteUrl: 'https://apexai.io/pricing' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.website.websiteUrl).toBe(
      'https://apexai.io/pricing'
    );
    expect(res.body.data.startup.profile.website.domainVerification.status).toBe(
      'verified'
    );
  });

  it('replaces arrays and objects as a whole', async () => {
    const { cookie } = await startedUser();

    await patchProfile(cookie, {
      market: {
        revenueModel: ['SaaS', 'Marketplace'],
        tam: { amountUsd: 1000, description: null },
      },
    });

    const res = await patchProfile(cookie, {
      market: {
        revenueModel: ['API'],
        tam: { amountUsd: null, description: 'Top-down estimate' },
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.market.revenueModel).toEqual(['API']);
    expect(res.body.data.startup.profile.market.tam).toEqual({
      amountUsd: null,
      description: 'Top-down estimate',
    });
  });

  it('rejects committed funding above the requested amount', async () => {
    const { user, cookie } = await startedUser();

    const res = await patchProfile(cookie, {
      funding: {
        seekingInvestment: true,
        amountRequestedUsd: 100,
        committedUsd: 150,
      },
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields).toHaveProperty('funding.committedUsd');

    const raw = await currentStartup(user);
    expect(raw.profile?.funding?.committedUsd ?? null).toBeNull();
  });

  it('increments revision exactly once for an effective patch', async () => {
    const { user, cookie } = await startedUser();

    const res = await patchProfile(cookie, { basics: { name: 'Apex AI' } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.revision).toBe(1);

    const raw = await currentStartup(user);
    expect(raw.revision).toBe(1);
  });

  it('does not write, save, or increment revision for a no-op patch', async () => {
    const { user, cookie } = await startedUser();
    await patchProfile(cookie, { basics: { name: 'Apex AI' } });

    const before = await currentStartup(user);

    const res = await patchProfile(cookie, { basics: { name: 'Apex AI' } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.revision).toBe(before.revision);
    expect(res.body.data.startup.setup.lastSavedAt).toBe(
      before.setup.lastSavedAt.toISOString()
    );

    const after = await currentStartup(user);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
  });

  it('preserves traction and website values when switching away from launched', async () => {
    const { cookie } = await startedUser();

    await patchProfile(cookie, { basics: { stage: 'launched' } });
    await patchProfile(cookie, {
      traction: { mrrUsd: 100 },
      website: { websiteUrl: 'https://apexai.io' },
    });

    const res = await patchProfile(cookie, { basics: { stage: 'idea' } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.traction.mrrUsd).toBe(100);
    expect(res.body.data.startup.profile.website.websiteUrl).toBe(
      'https://apexai.io'
    );
  });

  it('rejects a 101 KB PATCH body with 413', async () => {
    const { cookie } = await startedUser();

    const res = await patchProfile(cookie, { blob: 'x'.repeat(101 * 1024) });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects prototype-related keys with 422', async () => {
    const { cookie } = await startedUser();
    const body = JSON.parse(
      '{"__proto__":{"basics":{"name":"Evil"}},"constructor":{"x":1}}'
    );

    const res = await patchProfile(cookie, body);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('prevents a published profile from becoming incomplete', async () => {
    const { user, cookie } = await startedUser();
    await patchProfile(cookie, REQUIRED_PROFILE);
    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          status: 'published',
          slug: 'apex-ai',
          publishedAt: new Date(),
        },
      }
    );

    const res = await patchProfile(cookie, { basics: { name: null } });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(res.body.error.details.missing.map((item) => item.key)).toContain('name');

    const raw = await currentStartup(user);
    expect(raw.profile.basics.name).toBe('Apex AI');
  });

  it('persists two concurrent patches that change different fields', async () => {
    const { user, cookie } = await startedUser();

    const [a, b] = await Promise.all([
      patchProfile(cookie, { basics: { name: 'Apex AI' } }),
      patchProfile(cookie, { basics: { category: 'Technology' } }),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const raw = await currentStartup(user);
    expect(raw.profile.basics.name).toBe('Apex AI');
    expect(raw.profile.basics.category).toBe('Technology');
    expect(raw.revision).toBe(2);
  });
});

describe('Phase 2 profile confirmation', () => {
  async function seedMeta(user, key, value, meta) {
    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          [`profile.${key}`]: value,
          [`fieldMeta.${key.split('.').at(-1)}`]: meta,
        },
      }
    );
  }

  it('confirms a needs_review field and preserves sourceRef', async () => {
    const { user, cookie } = await startedUser();
    await seedMeta(user, 'basics.name', 'Apex AI', {
      state: 'needs_review',
      source: 'ai',
      note: 'verify revenue',
      sourceRef: 'slide 3',
    });

    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['name'] },
      { headers: { cookie } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data.startup.fieldMeta.name).toEqual({
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: 'slide 3',
    });
    expect(res.body.data.startup.revision).toBe(1);
  });

  it('confirms an ai_extracted field', async () => {
    const { user, cookie } = await startedUser();
    await seedMeta(user, 'basics.category', 'Technology', {
      state: 'ai_extracted',
      source: 'ai',
      note: null,
      sourceRef: 'slide 1',
    });

    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['category'] },
      { headers: { cookie } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data.startup.fieldMeta.category.state).toBe('confirmed');
    expect(res.body.data.startup.fieldMeta.category.source).toBe('user');
  });

  it('confirms multiple fields in one revision increment', async () => {
    const { user, cookie } = await startedUser();
    await seedMeta(user, 'basics.name', 'Apex AI', {
      state: 'needs_review',
      source: 'ai',
      note: null,
      sourceRef: null,
    });
    await seedMeta(user, 'basics.category', 'Technology', {
      state: 'ai_extracted',
      source: 'ai',
      note: null,
      sourceRef: null,
    });

    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['name', 'category'] },
      { headers: { cookie } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data.startup.revision).toBe(1);
    expect(res.body.data.startup.fieldMeta.name.state).toBe('confirmed');
    expect(res.body.data.startup.fieldMeta.category.state).toBe('confirmed');
  });

  it('ignores already-confirmed fields without a write', async () => {
    const { user, cookie } = await startedUser();
    await seedMeta(user, 'basics.name', 'Apex AI', {
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: null,
    });

    const before = await currentStartup(user);

    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['name'] },
      { headers: { cookie } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data.startup.revision).toBe(before.revision);
    expect(res.body.data.startup.setup.lastSavedAt).toBe(
      before.setup.lastSavedAt.toISOString()
    );

    const after = await currentStartup(user);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
  });

  it('rejects an empty field with 422 and Field is empty', async () => {
    const { user, cookie } = await startedUser();
    await seedMeta(user, 'basics.name', null, {
      state: 'needs_review',
      source: 'ai',
      note: null,
      sourceRef: null,
    });

    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['name'] },
      { headers: { cookie } }
    );

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.name).toBe('Field is empty');

    const raw = await currentStartup(user);
    expect(raw.revision).toBe(0);
  });

  it('rejects non-AI, unknown, duplicate, and oversized field lists', async () => {
    const { cookie } = await startedUser();

    for (const fields of [
      ['websiteUrl'],
      ['company.location'],
      ['notAField'],
      ['name', 'name'],
      Array.from({ length: 31 }, () => 'name'),
    ]) {
      const res = await api().post(
        '/api/startups/me/profile/confirm',
        { fields },
        { headers: { cookie } }
      );

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});
