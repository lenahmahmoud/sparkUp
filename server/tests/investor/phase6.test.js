import { describe, expect, it } from 'vitest';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';
import Investor from '../../src/models/Investor.model.js';

const YEAR = new Date().getUTCFullYear();

const ANGEL_PROFILE = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['pre_seed', 'seed'], sectors: ['ai_ml', 'fintech'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

const VC_PROFILE = {
  identity: {
    classification: 'vc_firm',
    professionalTitle: 'Managing Partner',
    location: 'Cairo',
    bio: 'Investor bio',
  },
  organization: {
    firmName: 'Acme Capital',
    representativeName: 'Rep Person',
    representativeTitle: 'Partner',
    bio: 'Org bio',
  },
  ticket: {
    currency: 'USD',
    minCheckUsd: 25000,
    maxCheckUsd: 100000,
    followOnInvestments: true,
    annualDeploymentTarget: '3-5',
  },
  preferences: {
    stages: ['seed', 'pre_seed'],
    sectors: ['fintech', 'ai_ml'],
    customSectors: ['FoodTech'],
    keywords: ['b2b', 'logistics'],
  },
  geographic: { scope: 'regional', countries: ['US', 'CA'] },
  links: {
    linkedinUrl: 'https://www.linkedin.com/in/snapshot',
    personalWebsiteUrl: 'https://example.com',
    companyWebsiteUrl: 'https://acme.example.com',
    xUrl: 'https://x.com/snapshot',
  },
  track: { noPreviousInvestments: false },
};

const OLDER_INVESTMENT = {
  companyName: 'Older Co',
  stage: 'series_a',
  investedYear: YEAR - 3,
  sectors: ['SaaS'],
  status: 'active',
};

const NEWER_INVESTMENT = {
  companyName: 'Newer Co',
  websiteUrl: 'https://newer.example.com',
  stage: 'seed',
  investedYear: YEAR - 1,
  sectors: ['FinTech'],
  description: 'Newer deal',
  roles: ['angel', 'follow_on_participant'],
  status: 'exited',
  statusNote: 'Series A',
};

const INVESTMENT_KEYS = [
  'companyName',
  'description',
  'id',
  'investedYear',
  'roles',
  'sectors',
  'stage',
  'status',
  'statusNote',
  'websiteUrl',
].sort();

async function startMe(cookie) {
  return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } });
}

async function patchProfile(cookie, body) {
  return api().patch('/api/investors/me/profile', body, { headers: { cookie } });
}

async function addInvestment(cookie, body) {
  return api().post('/api/investors/me/investments', body, { headers: { cookie } });
}

async function putStep(cookie, step) {
  return api().put('/api/investors/me/setup/step', { step }, { headers: { cookie } });
}

async function publish(cookie) {
  return api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });
}

async function getPublic(slug, cookie) {
  return api().get(`/api/investors/${slug}`, cookie ? { headers: { cookie } } : undefined);
}

async function makeReviewReady(cookie, profile, investments = []) {
  const started = await startMe(cookie);
  expect(started.status).toBe(201);

  const patched = await patchProfile(cookie, profile);
  expect(patched.status).toBe(200);

  for (const investment of investments) {
    const added = await addInvestment(cookie, investment);
    expect(added.status).toBe(201);
  }

  for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
    const moved = await putStep(cookie, step);
    expect(moved.status).toBe(200);
  }
}

async function publishReady(cookie, profile, investments = []) {
  await makeReviewReady(cookie, profile, investments);
  const published = await publish(cookie);
  expect(published.status).toBe(201);
  return published.body.data.investor.slug;
}

describe('Phase 6 - public investor profile', () => {
  it('requires an authenticated, email-verified session', async () => {
    const noSession = await getPublic('example-slug');
    expect(noSession.status).toBe(401);
    expect(noSession.body.error.code).toBe('UNAUTHENTICATED');

    for (const role of ['investor', 'entrepreneur', 'technical']) {
      const { cookie } = await authedUser({ role, emailVerified: false, fullName: `Unverified ${role}` });
      const res = await getPublic('example-slug', cookie);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    }
  });

  it('allows investor, entrepreneur, and developer viewers to read a published profile', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Role Owner' });
    const slug = await publishReady(owner.cookie, ANGEL_PROFILE);

    for (const role of ['investor', 'entrepreneur', 'technical']) {
      const viewer = await authedUser({ role, fullName: `${role} Viewer` });
      const res = await getPublic(slug, viewer.cookie);
      expect(res.status).toBe(200);
      const investor = res.body.data.investor;
      expect(investor.isOwner).toBe(false);
      expect(investor.fullName).toBe('Role Owner');
      expect(investor.networkSignals).toBeTruthy();
    }
  });

  it('returns the same 404 for unknown, draft, uppercase, invalid, and hidden slugs', async () => {
    const viewer = await authedUser({ role: 'entrepreneur', fullName: '404 Viewer' });
    const unknown = await getPublic('no-such-investor-404', viewer.cookie);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('INVESTOR_NOT_FOUND');

    const draft = await authedUser({ role: 'investor', fullName: 'Draft 404' });
    await startMe(draft.cookie);
    await Investor.collection.updateOne(
      { ownerId: draft.user._id },
      { $set: { slug: 'draft-404' } }
    );
    const draftRes = await getPublic('draft-404', viewer.cookie);

    const publicOwner = await authedUser({ role: 'investor', fullName: 'Upper Case Owner' });
    const publicSlug = await publishReady(publicOwner.cookie, ANGEL_PROFILE);
    const upperRes = await getPublic(publicSlug.toUpperCase(), viewer.cookie);
    const invalidRes = await getPublic('bad_slug', viewer.cookie);
    const longRes = await getPublic('a'.repeat(41), viewer.cookie);

    const hiddenOwner = await authedUser({ role: 'investor', fullName: 'Hidden Owner' });
    const hiddenSlug = await publishReady(hiddenOwner.cookie, ANGEL_PROFILE);
    const hide = await api().patch(
      '/api/investors/me/visibility',
      { discoverable: false },
      { headers: { cookie: hiddenOwner.cookie } }
    );
    expect(hide.status).toBe(200);
    const hiddenRes = await getPublic(hiddenSlug, viewer.cookie);
    const hiddenOwnerRes = await getPublic(hiddenSlug, hiddenOwner.cookie);

    for (const res of [draftRes, upperRes, invalidRes, longRes, hiddenRes]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(unknown.body);
    }

    expect(hiddenOwnerRes.status).toBe(200);
    expect(hiddenOwnerRes.body.data.investor.isOwner).toBe(true);
    expect(hiddenOwnerRes.body.data.investor.networkSignals).toBeNull();
  });

  it('returns the exact A15.3 public key set and never leaks private fields', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Snapshot Owner' });
    const slug = await publishReady(owner.cookie, VC_PROFILE, [OLDER_INVESTMENT, NEWER_INVESTMENT]);
    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Snapshot Viewer' });

    const res = await getPublic(slug, viewer.cookie);
    expect(res.status).toBe(200);
    const investor = res.body.data.investor;

    expect(Object.keys(investor).sort()).toEqual([
      'bio',
      'classification',
      'classificationLabel',
      'displayName',
      'fullName',
      'geographic',
      'investments',
      'isOwner',
      'links',
      'location',
      'networkSignals',
      'organization',
      'preferences',
      'professionalTitle',
      'publishedAt',
      'slug',
      'ticket',
      'trackRecord',
    ].sort());

    expect(investor.slug).toBe(slug);
    expect(investor.isOwner).toBe(false);
    expect(typeof investor.publishedAt).toBe('string');
    expect(investor.displayName).toBe('Acme Capital');
    expect(investor.fullName).toBe('Snapshot Owner');
    expect(investor.classification).toBe('vc_firm');
    expect(investor.classificationLabel).toBe('Venture Capital Firm');
    expect(investor.professionalTitle).toBe('Managing Partner');
    expect(investor.location).toBe('Cairo');
    expect(investor.bio).toBe('Investor bio');

    expect(Object.keys(investor.organization).sort()).toEqual([
      'bio',
      'firmName',
      'representativeName',
      'representativeTitle',
    ]);
    expect(investor.organization).toEqual({
      firmName: 'Acme Capital',
      representativeName: 'Rep Person',
      representativeTitle: 'Partner',
      bio: 'Org bio',
    });

    expect(Object.keys(investor.ticket).sort()).toEqual([
      'annualDeploymentTarget',
      'currency',
      'followOnInvestments',
      'maxCheckUsd',
      'minCheckUsd',
      'sweetSpotUsd',
    ]);
    expect(investor.ticket).toEqual({
      currency: 'USD',
      minCheckUsd: 25000,
      maxCheckUsd: 100000,
      sweetSpotUsd: 50000,
      followOnInvestments: true,
      annualDeploymentTarget: '3-5',
    });

    expect(Object.keys(investor.preferences).sort()).toEqual(['keywords', 'sectors', 'stages']);
    expect(investor.preferences.stages).toEqual([
      { key: 'seed', label: 'Seed' },
      { key: 'pre_seed', label: 'Pre-Seed' },
    ]);
    expect(investor.preferences.sectors).toEqual([
      { key: 'fintech', label: 'FinTech' },
      { key: 'ai_ml', label: 'AI & Machine Learning' },
      { key: null, label: 'FoodTech' },
    ]);
    expect(investor.preferences.keywords).toEqual(['b2b', 'logistics']);
    expect(Object.keys(investor.preferences.stages[0]).sort()).toEqual(['key', 'label']);
    expect(Object.keys(investor.preferences.sectors[0]).sort()).toEqual(['key', 'label']);

    expect(Object.keys(investor.geographic).sort()).toEqual(['countries', 'scope', 'scopeLabel']);
    expect(investor.geographic).toEqual({
      scope: 'regional',
      scopeLabel: 'Regional',
      countries: [
        { code: 'US', name: 'United States' },
        { code: 'CA', name: 'Canada' },
      ],
    });
    expect(Object.keys(investor.geographic.countries[0]).sort()).toEqual(['code', 'name']);

    expect(Object.keys(investor.links).sort()).toEqual([
      'companyWebsiteUrl',
      'linkedinUrl',
      'personalWebsiteUrl',
      'xUrl',
    ]);
    expect(investor.links).toEqual({
      linkedinUrl: 'https://www.linkedin.com/in/snapshot',
      personalWebsiteUrl: 'https://example.com',
      companyWebsiteUrl: 'https://acme.example.com',
      xUrl: 'https://x.com/snapshot',
    });

    expect(Object.keys(investor.trackRecord).sort()).toEqual([
      'count',
      'exits',
      'noPreviousInvestments',
    ]);
    expect(investor.trackRecord).toEqual({
      count: 2,
      exits: 1,
      noPreviousInvestments: false,
    });

    expect(investor.investments.map((item) => item.companyName)).toEqual(['Newer Co', 'Older Co']);
    for (const item of investor.investments) {
      expect(Object.keys(item).sort()).toEqual(INVESTMENT_KEYS);
      expect(item).not.toHaveProperty('createdAt');
      expect(item).not.toHaveProperty('_id');
    }

    expect(Object.keys(investor.networkSignals).sort()).toEqual([
      'breakdown',
      'explanation',
      'label',
      'score',
      'source',
    ]);
    expect(Object.keys(investor.networkSignals.breakdown).sort()).toEqual([
      'sectorCohesion',
      'stageCheckFit',
    ]);
    expect(investor.networkSignals.source).toBe('mock');
    expect(investor.networkSignals.score).toBeGreaterThanOrEqual(70);
    expect(investor.networkSignals.score).toBeLessThanOrEqual(99);
    expect(investor.networkSignals.breakdown.sectorCohesion).toBeGreaterThanOrEqual(75);
    expect(investor.networkSignals.breakdown.sectorCohesion).toBeLessThanOrEqual(99);
    expect(investor.networkSignals.breakdown.stageCheckFit).toBeGreaterThanOrEqual(70);
    expect(investor.networkSignals.breakdown.stageCheckFit).toBeLessThanOrEqual(99);

    const json = JSON.stringify(investor);
    for (const forbidden of [
      'ownerId',
      'email',
      'consentAcceptedAt',
      'revision',
      '"setup"',
      '"discoverable"',
      'fastTrackEligible',
      '"readiness"',
      'requiredMissing',
      'createdAt',
      '__v',
    ]) {
      expect(json).not.toContain(forbidden);
    }
    expect(investor.status).toBeUndefined();
    expect(investor.discoverable).toBeUndefined();
    expect(investor.readiness).toBeUndefined();
    expect(investor.requiredMissing).toBeUndefined();
  });

  it('returns the organization block only for org types or a filled firmName', async () => {
    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Org Viewer' });

    const angel = await authedUser({ role: 'investor', fullName: 'Plain Angel' });
    const angelSlug = await publishReady(angel.cookie, ANGEL_PROFILE);
    const angelRes = await getPublic(angelSlug, viewer.cookie);
    expect(angelRes.status).toBe(200);
    expect(angelRes.body.data.investor.organization).toBeNull();
    expect(angelRes.body.data.investor.displayName).toBe('Plain Angel');

    const vc = await authedUser({ role: 'investor', fullName: 'VC Person' });
    const vcSlug = await publishReady(vc.cookie, VC_PROFILE);
    const vcRes = await getPublic(vcSlug, viewer.cookie);
    expect(vcRes.status).toBe(200);
    expect(vcRes.body.data.investor.organization).toEqual({
      firmName: 'Acme Capital',
      representativeName: 'Rep Person',
      representativeTitle: 'Partner',
      bio: 'Org bio',
    });
    expect(vcRes.body.data.investor.displayName).toBe('Acme Capital');

    const angelWithFirm = await authedUser({ role: 'investor', fullName: 'Angel With Firm' });
    const angelWithFirmSlug = await publishReady(angelWithFirm.cookie, {
      ...ANGEL_PROFILE,
      organization: { firmName: 'Angel Firm' },
    });
    const firmRes = await getPublic(angelWithFirmSlug, viewer.cookie);
    expect(firmRes.status).toBe(200);
    expect(firmRes.body.data.investor.organization).toEqual({
      firmName: 'Angel Firm',
      representativeName: null,
      representativeTitle: null,
      bio: null,
    });
    expect(firmRes.body.data.investor.displayName).toBe('Angel With Firm');
  });

  it('sorts public investments newest first and omits createdAt', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Deals Owner' });
    const slug = await publishReady(
      owner.cookie,
      { ...ANGEL_PROFILE, track: { noPreviousInvestments: false } },
      [
        { companyName: 'Older Deal', stage: 'idea', investedYear: YEAR - 3, sectors: ['fintech'] },
        { companyName: 'Tie A', stage: 'seed', investedYear: YEAR - 1, sectors: ['saas'] },
        { companyName: 'Tie B', stage: 'seed', investedYear: YEAR - 1, sectors: ['saas'] },
        { companyName: 'Newest Deal', stage: 'series_a', investedYear: YEAR, sectors: ['ai_ml'] },
      ]
    );
    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Deals Viewer' });
    const res = await getPublic(slug, viewer.cookie);

    expect(res.status).toBe(200);
    const investor = res.body.data.investor;
    expect(investor.investments.map((item) => item.companyName)).toEqual([
      'Newest Deal',
      'Tie A',
      'Tie B',
      'Older Deal',
    ]);
    expect(investor.trackRecord).toEqual({
      count: 4,
      exits: 0,
      noPreviousInvestments: false,
    });
    for (const item of investor.investments) {
      expect(Object.keys(item).sort()).toEqual(INVESTMENT_KEYS);
      expect(item).not.toHaveProperty('createdAt');
      expect(item).not.toHaveProperty('_id');
    }
  });

  it('makes networkSignals deterministic per viewer and null for owner/preview', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Signal Owner' });
    const slug = await publishReady(owner.cookie, ANGEL_PROFILE);

    const ownerRes = await getPublic(slug, owner.cookie);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.data.investor.isOwner).toBe(true);
    expect(ownerRes.body.data.investor.networkSignals).toBeNull();

    const preview = await api().get('/api/investors/me/preview', {
      headers: { cookie: owner.cookie },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data.preview.networkSignals).toBeNull();

    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Signal Viewer' });
    const first = await getPublic(slug, viewer.cookie);
    const second = await getPublic(slug, viewer.cookie);
    expect(first.status).toBe(200);
    expect(first.body.data.investor.isOwner).toBe(false);
    expect(first.body.data.investor.networkSignals).toEqual(
      second.body.data.investor.networkSignals
    );

    const signals = first.body.data.investor.networkSignals;
    expect(Object.keys(signals).sort()).toEqual([
      'breakdown',
      'explanation',
      'label',
      'score',
      'source',
    ]);
    expect(Object.keys(signals.breakdown).sort()).toEqual(['sectorCohesion', 'stageCheckFit']);
    expect(signals.source).toBe('mock');
    expect(signals.score).toBeGreaterThanOrEqual(70);
    expect(signals.score).toBeLessThanOrEqual(99);
    expect(signals.breakdown.sectorCohesion).toBeGreaterThanOrEqual(75);
    expect(signals.breakdown.sectorCohesion).toBeLessThanOrEqual(99);
    expect(signals.breakdown.stageCheckFit).toBeGreaterThanOrEqual(70);
    expect(signals.breakdown.stageCheckFit).toBeLessThanOrEqual(99);
  });

  it('keeps preview and non-owner public view deep-equal except for isOwner/networkSignals', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Parity Owner' });
    const slug = await publishReady(owner.cookie, VC_PROFILE);

    const preview = await api().get('/api/investors/me/preview', {
      headers: { cookie: owner.cookie },
    });
    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Parity Viewer' });
    const publicRes = await getPublic(slug, viewer.cookie);

    expect(preview.status).toBe(200);
    expect(publicRes.status).toBe(200);

    const previewView = preview.body.data.preview;
    const publicView = publicRes.body.data.investor;
    expect(previewView.isOwner).toBe(true);
    expect(publicView.isOwner).toBe(false);
    expect(previewView.networkSignals).toBeNull();
    expect(publicView.networkSignals).toBeTruthy();
    expect(previewView.slug).toBe(publicView.slug);
    expect(previewView.publishedAt).toBe(publicView.publishedAt);

    const stripParityKeys = (view) => {
      const copy = structuredClone(view);
      delete copy.isOwner;
      delete copy.networkSignals;
      return copy;
    };
    expect(stripParityKeys(previewView)).toEqual(stripParityKeys(publicView));
  });

  it('keeps /investors/me routes out of the public slug route', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Route Owner' });
    const started = await startMe(owner.cookie);
    expect(started.status).toBe(201);

    const me = await api().get('/api/investors/me', { headers: { cookie: owner.cookie } });
    expect(me.status).toBe(200);
    expect(me.body.data.investor.profile).toBeDefined();
    expect(me.body.data.investor.displayName).toBeUndefined();

    const preview = await api().get('/api/investors/me/preview', {
      headers: { cookie: owner.cookie },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data.preview).toBeDefined();
    expect(preview.body.data.investor).toBeUndefined();

    const viewer = await authedUser({ role: 'entrepreneur', fullName: 'Route Viewer' });
    const forbidden = await api().get('/api/investors/me', {
      headers: { cookie: viewer.cookie },
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
  });
});
