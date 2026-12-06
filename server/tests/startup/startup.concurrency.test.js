import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { connectDB } from '../../src/config/db.js';
import { api } from '../helpers.js';
import {
  authedUser,
  patchProfile,
  skipAi,
  startSetup,
} from './phase2.helpers.js';

describe('Phase 2 database indexes and concurrency', () => {
  it('creates the unique owner and unique sparse slug indexes', async () => {
    await connectDB();

    const indexes = await Startup.collection.indexes();
    const ownerIndex = indexes.find((index) => index.key?.ownerId === 1);
    const slugIndex = indexes.find((index) => index.key?.slug === 1);

    expect(ownerIndex?.unique).toBe(true);
    expect(slugIndex?.unique).toBe(true);
    expect(slugIndex?.sparse).toBe(true);
  });

  it('creates exactly one startup under twenty parallel starts', async () => {
    const { cookie } = await authedUser();

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => startSetup(cookie))
    );

    expect(responses.filter((res) => res.status === 201)).toHaveLength(1);
    expect(responses.filter((res) => res.status === 200)).toHaveLength(19);
    expect(new Set(responses.map((res) => res.body.data.startup.id)).size).toBe(1);
    expect(await Startup.countDocuments()).toBe(1);
  });

  it('persists two concurrent patches on different fields', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    const [a, b] = await Promise.all([
      patchProfile(cookie, { basics: { name: 'Apex AI' } }),
      patchProfile(cookie, { basics: { category: 'Technology' } }),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const raw = await Startup.findOne({ ownerId: user._id }).lean();
    expect(raw.profile.basics.name).toBe('Apex AI');
    expect(raw.profile.basics.category).toBe('Technology');
    expect(raw.revision).toBe(2);
  });

  it('does not increment revision for a no-op profile patch', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);
    await patchProfile(cookie, { basics: { name: 'Apex AI' } });

    const before = await Startup.findOne({ ownerId: user._id }).lean();
    const res = await patchProfile(cookie, { basics: { name: 'Apex AI' } });
    const after = await Startup.findOne({ ownerId: user._id }).lean();

    expect(res.status).toBe(200);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
  });

  it('does not increment revision for a same-step request', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    const before = await Startup.findOne({ ownerId: user._id }).lean();
    const res = await api().put(
      '/api/startups/me/setup/step',
      { step: 'upload' },
      { headers: { cookie } }
    );
    const after = await Startup.findOne({ ownerId: user._id }).lean();

    expect(res.status).toBe(200);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
  });

  it('does not increment revision for repeated skip-AI', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);
    await skipAi(cookie);

    const before = await Startup.findOne({ ownerId: user._id }).lean();
    const res = await skipAi(cookie);
    const after = await Startup.findOne({ ownerId: user._id }).lean();

    expect(res.status).toBe(200);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
    expect(after.fieldMeta).toEqual({});
  });

  it('does not increment revision when all confirmed fields are already confirmed', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.basics.name': 'Apex AI',
          'fieldMeta.name': {
            state: 'confirmed',
            source: 'user',
            note: null,
            sourceRef: null,
          },
        },
      }
    );

    const before = await Startup.findOne({ ownerId: user._id }).lean();
    const res = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['name'] },
      { headers: { cookie } }
    );
    const after = await Startup.findOne({ ownerId: user._id }).lean();

    expect(res.status).toBe(200);
    expect(after.revision).toBe(before.revision);
    expect(after.setup.lastSavedAt.getTime()).toBe(before.setup.lastSavedAt.getTime());
  });
});
