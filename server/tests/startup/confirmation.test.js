import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { hash } from '../../src/services/matching/index.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import { confirmation, publishedUser } from './phase5.helpers.js';

async function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

describe('GET /api/startups/me/confirmation', () => {
  it('returns STARTUP_NOT_FOUND when no startup exists', async () => {
    const { cookie } = await authedUser();

    const res = await confirmation(cookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('returns STARTUP_NOT_PUBLISHED for a draft', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await confirmation(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STARTUP_NOT_PUBLISHED');
  });

  it('returns the exact confirmation shape for a published startup', async () => {
    const { cookie, published } = await publishedUser();
    const ownerView = published.body.data.startup;

    const res = await confirmation(cookie);

    expect(res.status).toBe(200);
    const value = res.body.data.confirmation;

    expect(Object.keys(value)).toEqual([
      'name',
      'slug',
      'publicPath',
      'publicUrl',
      'publishedAt',
      'profileCompletion',
      'matching',
    ]);
    expect(value.name).toBe('Apex AI');
    expect(value.slug).toBe('apex-ai');
    expect(value.publicPath).toBe('/startup/apex-ai');
    expect(value.publicUrl).toBe('http://localhost:5173/startup/apex-ai');
    expect(value.publishedAt).toBe(ownerView.publishedAt);
    expect(new Date(value.publishedAt).toISOString()).toBe(value.publishedAt);
    expect(value.profileCompletion.percent).toBeGreaterThanOrEqual(0);
    expect(value.profileCompletion.percent).toBeLessThanOrEqual(100);
    expect(Array.isArray(value.profileCompletion.missing)).toBe(true);
    expect(value.matching).toEqual({
      matchedInvestorsCount: expect.any(Number),
      discoveryTier: expect.stringMatching(/^(Standard|Enhanced|Premium)$/),
      source: 'mock',
    });
  });

  it('computes matchedInvestorsCount deterministically from the startup id', async () => {
    const { user, cookie } = await publishedUser();
    const startup = await rawStartup(user);

    const first = await confirmation(cookie);
    const second = await confirmation(cookie);

    const expected = 12 + (hash(String(startup._id)) % 40);

    expect(first.status).toBe(200);
    expect(second.body.data.confirmation.matching).toEqual(
      first.body.data.confirmation.matching
    );
    expect(first.body.data.confirmation.matching.matchedInvestorsCount).toBe(
      expected
    );
    expect(expected).toBeGreaterThanOrEqual(12);
    expect(expected).toBeLessThanOrEqual(51);
  });

  it('changes the discovery tier when profile completion grows', async () => {
    const { user, cookie } = await publishedUser();

    const low = await confirmation(cookie);
    expect(low.body.data.confirmation.profileCompletion.percent).toBeLessThan(
      50
    );
    expect(low.body.data.confirmation.matching.discoveryTier).toBe('Standard');

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          logo: {
            fileId: 'logo-file-id',
            mimeType: 'image/png',
            storageKey: 'private/logo-key',
            uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
          },
          'profile.basics.targetMarket': 'Global',
          'profile.problemSolution.uvp': 'Faster planning',
          'profile.problemSolution.competitiveAdvantage': 'Proprietary data',
          'profile.market.targetGeography': 'Global',
          'profile.market.revenueModel': ['SaaS'],
          'profile.market.tam': { amountUsd: 1000000, description: null },
          'profile.market.sam': { amountUsd: 500000, description: null },
          'profile.market.som': { amountUsd: 100000, description: null },
          'profile.market.icp': {
            description: 'Ops leads',
            tags: ['logistics'],
            timeToValueDays: 30,
          },
          'profile.businessModel.summary': 'Annual contracts',
          'profile.businessModel.avgContractValueUsd': 5000,
          'profile.company.location': 'Dubai',
          'profile.company.foundedYear': 2024,
          'profile.company.employeesRange': '1-10',
          'profile.leadership.members': [
            { name: 'Mona Founder', title: 'CEO', background: null },
          ],
          'profile.links.linkedinUrl':
            'https://www.linkedin.com/company/apex-ai',
        },
      }
    );

    const high = await confirmation(cookie);
    const percent = high.body.data.confirmation.profileCompletion.percent;

    expect(percent).toBeGreaterThanOrEqual(80);
    expect(high.body.data.confirmation.matching.discoveryTier).toBe('Premium');
  });
});
