import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import Startup from '../../src/models/Startup.js';
import { api } from '../helpers.js';
import { STEP_NUMBER } from '../../src/startup/constants.js';
import {
  FIELDS,
  GROUPS,
  computeCompletion,
  missingRequired,
} from '../../src/startup/fields.js';
import { authedUser, patchProfile, startSetup } from './phase2.helpers.js';

const OWNER_KEYS = [
  'id',
  'status',
  'slug',
  'publishedAt',
  'publicPath',
  'setup',
  'profile',
  'fieldMeta',
  'review',
  'deck',
  'logo',
  'completion',
  'requiredMissing',
  'analysis',
  'ownerDisplay',
  'revision',
  'createdAt',
  'updatedAt',
];

async function ownerView(cookie) {
  const res = await api().get('/api/startups/me', { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.body.data.startup;
}

describe('Phase 2 owner serializer', () => {
  it('returns every A15.1 top-level key for a brand-new startup', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const startup = await ownerView(cookie);

    expect(Object.keys(startup)).toEqual(OWNER_KEYS);
  });

  it('returns every normalized registry group and field', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const { profile } = await ownerView(cookie);

    for (const group of GROUPS) {
      expect(profile[group]).toBeTypeOf('object');
      for (const key of Object.keys(FIELDS[group])) {
        expect(profile[group]).toHaveProperty(key);
      }
    }

    expect(profile.market.revenueModel).toEqual([]);
    expect(profile.leadership.members).toEqual([]);
    expect(profile.funding.seekingInvestment).toBe(false);
    expect(profile.techTeam.seekingTechTeam).toBe(false);
    expect(profile.basics.name).toBeNull();
    expect(profile.website.domainVerification).toEqual({
      status: 'unverified',
      host: null,
      recordHost: null,
      recordValue: null,
      checkedAt: null,
      verifiedAt: null,
    });
  });

  it('serializes setup with the registry step number', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const startup = await ownerView(cookie);

    expect(startup.setup.currentStep).toBe('upload');
    expect(startup.setup.stepNumber).toBe(STEP_NUMBER.upload);
    expect(startup.setup.aiSkipped).toBe(false);
    expect(startup.setup.lastSavedAt).toBeTruthy();
  });

  it('uses reviewCounts, computeCompletion, and missingRequired', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const startup = await ownerView(cookie);
    const expectedCompletion = computeCompletion({
      profile: startup.profile,
      hasLogo: false,
      hasDeck: false,
    });

    expect(startup.review).toEqual({
      aiExtractedCount: 0,
      needsReviewCount: 0,
      missingCount: 0,
      lastAnalysis: null,
    });
    expect(startup.completion).toEqual(expectedCompletion);
    expect(startup.completion.percent).toBe(0);
    expect(startup.requiredMissing).toEqual(missingRequired(startup.profile));
    expect(startup.requiredMissing).toHaveLength(7);
  });

  it('uses actual user data and the founder title for ownerDisplay', async () => {
    const { cookie } = await authedUser({ fullName: 'Mona Founder' });
    await startSetup(cookie);

    let startup = await ownerView(cookie);
    expect(startup.ownerDisplay).toEqual({
      name: 'Mona Founder',
      title: null,
    });

    await patchProfile(cookie, { company: { founderTitle: 'CEO' } });
    startup = await ownerView(cookie);
    expect(startup.ownerDisplay.title).toBe('CEO');
  });

  it('derives publicPath only when a slug exists', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    let startup = await ownerView(cookie);
    expect(startup.slug).toBeNull();
    expect(startup.publicPath).toBeNull();

    await Startup.updateOne({ ownerId: user._id }, { $set: { slug: 'apex-ai' } });
    startup = await ownerView(cookie);
    expect(startup.slug).toBe('apex-ai');
    expect(startup.publicPath).toBe('/startup/apex-ai');
  });

  it('safely serializes deck and logo without private fields', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          deck: {
            fileId: 'deck-file-id',
            originalName: 'pitch.pdf',
            sizeBytes: 2048,
            pageCount: 12,
            storageKey: 'private/deck-storage-key',
            uploadedAt: new Date('2031-01-02T03:04:05.000Z'),
          },
          logo: {
            fileId: 'logo-file-id',
            mimeType: 'image/png',
            sizeBytes: 512,
            storageKey: 'private/logo-storage-key',
            uploadedAt: new Date('2031-02-03T04:05:06.000Z'),
          },
        },
      }
    );

    const startup = await ownerView(cookie);

    expect(startup.deck).toEqual({
      fileId: 'deck-file-id',
      originalName: 'pitch.pdf',
      sizeBytes: 2048,
      pageCount: 12,
      uploadedAt: '2031-01-02T03:04:05.000Z',
    });
    expect(startup.logo).toEqual({
      fileId: 'logo-file-id',
      mimeType: 'image/png',
      sizeBytes: 512,
      uploadedAt: '2031-02-03T04:05:06.000Z',
      url: '/api/startups/me/logo?v=logo-file-id',
    });

    const body = JSON.stringify(startup);
    expect(body).not.toContain('ownerId');
    expect(body).not.toContain('storageKey');
    expect(body).not.toContain('private/deck-storage-key');
    expect(body).not.toContain('private/logo-storage-key');
    expect(body).not.toContain('__v');
  });

  it('never exposes a stale lastAnalysis in Phase 2', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          lastAnalysis: {
            jobId: new mongoose.Types.ObjectId(),
            deckFileId: 'old-deck-file',
            slideCount: 10,
            parser: 'mock',
            appliedAt: new Date(),
          },
        },
      }
    );

    const startup = await ownerView(cookie);
    const body = JSON.stringify(startup);

    expect(startup.analysis).toBeNull();
    expect(startup.review.lastAnalysis).toBeNull();
    expect(body).not.toContain('old-deck-file');
  });
});
