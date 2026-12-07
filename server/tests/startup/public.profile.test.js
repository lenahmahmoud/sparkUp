import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import RateLimit from '../../src/models/RateLimit.js';
import { getCompatibility } from '../../src/services/matching/index.js';
import { sha256 } from '../../src/utils/crypto.js';
import { api } from '../helpers.js';
import { authedUser, patchProfile, startSetup } from './phase2.helpers.js';
import {
  checkVerification,
  preview,
  publishedUser,
  startVerification,
} from './phase5.helpers.js';
import { pngBuffer, uploadRequest } from './files.helpers.js';

const SLUG = 'apex-ai';
const PUBLIC_URL = `/api/startups/${SLUG}`;

const OUTER_KEYS = [
  'slug',
  'isOwner',
  'publishedAt',
  'name',
  'oneLineDescription',
  'category',
  'targetMarket',
  'stage',
  'logoUrl',
  'website',
  'links',
  'problemSolution',
  'market',
  'businessModel',
  'traction',
  'funding',
  'techTeam',
  'company',
  'leadership',
  'deck',
  'networkSignals',
];

const WEBSITE_KEYS = ['websiteUrl', 'productDemoUrl', 'domainVerified'];
const LINKS_KEYS = ['linkedinUrl', 'xUrl', 'githubUrl'];
const PROBLEM_KEYS = [
  'problemStatement',
  'proposedSolution',
  'uvp',
  'competitiveAdvantage',
];
const MARKET_KEYS = [
  'targetAudience',
  'targetGeography',
  'marketSizeSummary',
  'revenueModel',
  'tam',
  'sam',
  'som',
  'marketSource',
  'icp',
];
const BUSINESS_MODEL_KEYS = [
  'pricingModels',
  'summary',
  'avgContractValueUsd',
  'grossMarginPercent',
  'cacPaybackMonths',
  'ltvCacRatio',
  'contractTerms',
];
const TRACTION_KEYS = [
  'totalRegisteredUsers',
  'monthlyActiveUsers',
  'mrrUsd',
  'momGrowthPercent',
  'enterprisePilots',
  'pilotsNote',
  'netRetentionPercent',
  'retentionNote',
  'mrrHistory',
];
const FUNDING_KEYS = [
  'seekingInvestment',
  'amountRequestedUsd',
  'equityOfferedPercent',
  'useOfFunds',
  'roundType',
  'instrument',
  'valuationCapUsd',
  'minimumCheckUsd',
  'closingDate',
  'committedUsd',
  'backers',
  'previousFunding',
  'useOfFundsAllocation',
  'runwayMonths',
];
const TECH_TEAM_KEYS = [
  'seekingTechTeam',
  'rolesNeeded',
  'collaborationTypes',
  'compensationType',
];
const COMPANY_KEYS = [
  'location',
  'foundedYear',
  'foundedQuarter',
  'employeesRange',
  'legalEntityType',
  'certifications',
];
const LEADERSHIP_KEYS = ['members'];
const NETWORK_KEYS = [
  'score',
  'label',
  'explanation',
  'sharedNetwork',
  'source',
];

const PARITY_KEYS = [
  'slug',
  'publishedAt',
  'isOwner',
  'logoUrl',
  'networkSignals',
];

function stripParityKeys(view) {
  const copy = structuredClone(view);
  for (const key of PARITY_KEYS) delete copy[key];
  return copy;
}

async function readPublic(cookie, slug = SLUG) {
  return api().get(`/api/startups/${slug}`, { headers: { cookie } });
}

async function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

async function setRaw(user, set) {
  await Startup.updateOne({ ownerId: user._id }, { $set: set });
}

async function createDraftWithSlug(slug) {
  const owner = await authedUser();
  await Startup.create({
    ownerId: owner.user._id,
    status: 'draft',
    slug,
  });
  return owner;
}

describe('GET /api/startups/:slug roles and guards', () => {
  it.each([
    ['entrepreneur', 'entrepreneur'],
    ['developer', 'technical'],
    ['investor', 'investor'],
  ])('lets a %s read a published startup', async (_label, role) => {
    await publishedUser();
    const { cookie } = await authedUser({ role });

    const res = await readPublic(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.startup.slug).toBe(SLUG);
  });

  it('returns 401 without a session', async () => {
    await publishedUser();

    const res = await api().get(PUBLIC_URL);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 403 for an authenticated but unverified user', async () => {
    await publishedUser();
    const { cookie } = await authedUser({
      role: 'investor',
      emailVerified: false,
    });

    const res = await readPublic(cookie);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('returns the same 404 body for a draft slug and an unknown slug', async () => {
    await createDraftWithSlug('draft-startup');
    const { cookie } = await authedUser({ role: 'investor' });

    const draft = await readPublic(cookie, 'draft-startup');
    const unknown = await readPublic(cookie, 'does-not-exist');

    expect(draft.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(draft.body).toEqual(unknown.body);
    expect(draft.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it.each([
    'Apex-AI',
    'apex_ai',
    'apex.ai',
    'apex%20ai',
    'a'.repeat(41),
  ])('returns 404 for an invalid slug: %s', async (slug) => {
    await publishedUser();
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie, slug);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('accepts a 40-character slug and rejects 41', async () => {
    const owner = await authedUser();
    await Startup.create({
      ownerId: owner.user._id,
      status: 'published',
      slug: 'b'.repeat(40),
      publishedAt: new Date(),
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const valid = await readPublic(cookie, 'b'.repeat(40));
    const tooLong = await readPublic(cookie, 'b'.repeat(41));

    expect(valid.status).toBe(200);
    expect(tooLong.status).toBe(404);
  });

  it('never treats /startups/me as a public slug', async () => {
    await publishedUser();
    const investor = await authedUser({ role: 'investor' });
    const entrepreneur = await authedUser({ role: 'entrepreneur' });

    const blocked = await api().get('/api/startups/me', {
      headers: { cookie: investor.cookie },
    });
    const owner = await api().get('/api/startups/me', {
      headers: { cookie: entrepreneur.cookie },
    });

    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('FORBIDDEN');
    expect(owner.status).toBe(200);
    expect(owner.body.data.startup).toBeNull();
  });
});

describe('public view shape', () => {
  it('returns the exact whitelist key set, including nested objects', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      'profile.basics.stage': 'launched',
      deck: {
        fileId: 'deck-file-id',
        originalName: 'private.pdf',
        sizeBytes: 1024,
        pageCount: 12,
        storageKey: 'private/deck-key',
        uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
      },
      'profile.traction.totalRegisteredUsers': 42,
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.status).toBe(200);
    const startup = res.body.data.startup;

    expect(Object.keys(startup)).toEqual(OUTER_KEYS);
    expect(Object.keys(startup.website)).toEqual(WEBSITE_KEYS);
    expect(Object.keys(startup.links)).toEqual(LINKS_KEYS);
    expect(Object.keys(startup.problemSolution)).toEqual(PROBLEM_KEYS);
    expect(Object.keys(startup.market)).toEqual(MARKET_KEYS);
    expect(Object.keys(startup.businessModel)).toEqual(BUSINESS_MODEL_KEYS);
    expect(Object.keys(startup.traction)).toEqual(TRACTION_KEYS);
    expect(Object.keys(startup.funding)).toEqual(FUNDING_KEYS);
    expect(Object.keys(startup.techTeam)).toEqual(TECH_TEAM_KEYS);
    expect(Object.keys(startup.company)).toEqual(COMPANY_KEYS);
    expect(Object.keys(startup.leadership)).toEqual(LEADERSHIP_KEYS);
    expect(Object.keys(startup.deck)).toEqual([
      'available',
      'pageCount',
      'locked',
    ]);
    expect(Object.keys(startup.networkSignals)).toEqual(NETWORK_KEYS);
  });

  it('never leaks private owner, storage, review, or verification data', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      'profile.company.founderTitle': 'Owner Private Title',
      'profile.website.websiteUrl': 'https://www.apex.ai',
      'profile.website.domainVerification': {
        status: 'verified',
        host: 'www.apex.ai',
        recordHost: '_sparkup-verify.www.apex.ai',
        recordValue: 'sparkup-site-verification=private-token',
        checkedAt: new Date('2031-01-01T00:00:00.000Z'),
        verifiedAt: new Date('2031-01-01T00:00:00.000Z'),
      },
      deck: {
        fileId: 'deck-file-id',
        originalName: 'private.pdf',
        sizeBytes: 1024,
        pageCount: 12,
        storageKey: 'private/deck-key',
        uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
      },
      logo: {
        fileId: 'logo-file-id',
        mimeType: 'image/png',
        sizeBytes: 64,
        storageKey: 'private/logo-key',
        uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
      },
      fieldMeta: { name: { state: 'confirmed', source: 'user' } },
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);
    const startup = res.body.data.startup;
    const body = JSON.stringify(res.body);

    expect(res.status).toBe(200);
    expect(startup.website.domainVerified).toBe(true);
    expect(body).not.toContain('ownerId');
    expect(body).not.toContain(String(user._id));
    expect(body).not.toContain(user.email);
    expect(body).not.toContain('storageKey');
    expect(body).not.toContain('private/deck-key');
    expect(body).not.toContain('private/logo-key');
    expect(body).not.toContain('private.pdf');
    expect(body).not.toContain('deck-file-id');
    expect(body).not.toContain('fieldMeta');
    expect(body).not.toContain('revision');
    expect(body).not.toContain('"setup"');
    expect(body).not.toContain('"status":');
    expect(body).not.toContain('sparkup-site-verification');
    expect(body).not.toContain('_sparkup-verify');
    expect(body).not.toContain('founderTitle');
    expect(body).not.toContain('Owner Private Title');
  });
});

describe('public profile data rules', () => {
  it('returns traction null for an idea-stage startup even when data exists', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      'profile.basics.stage': 'idea',
      'profile.traction.totalRegisteredUsers': 99,
      'profile.traction.mrrUsd': 5000,
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.body.data.startup.stage).toBe('idea');
    expect(res.body.data.startup.traction).toBeNull();
  });

  it('returns traction null for an mvp-stage startup even when data exists', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      'profile.basics.stage': 'mvp',
      'profile.traction.totalRegisteredUsers': 99,
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.body.data.startup.stage).toBe('mvp');
    expect(res.body.data.startup.traction).toBeNull();
  });

  it('returns traction for a launched startup', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      'profile.basics.stage': 'launched',
      'profile.traction.totalRegisteredUsers': 99,
      'profile.traction.mrrUsd': 5000,
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.body.data.startup.traction).toMatchObject({
      totalRegisteredUsers: 99,
      mrrUsd: 5000,
      mrrHistory: [],
    });
  });

  it('returns only the public deck summary when a deck exists', async () => {
    const { user } = await publishedUser();
    await setRaw(user, {
      deck: {
        fileId: 'deck-file-id',
        originalName: 'private.pdf',
        sizeBytes: 1024,
        pageCount: 12,
        storageKey: 'private/deck-key',
        uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
      },
    });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.body.data.startup.deck).toEqual({
      available: true,
      pageCount: 12,
      locked: true,
    });
  });

  it('returns deck null when the startup has no deck', async () => {
    await publishedUser();
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await readPublic(cookie);

    expect(res.body.data.startup.deck).toBeNull();
  });

  it('does not expose a public pitch-deck download route', async () => {
    await publishedUser();
    const { cookie } = await authedUser({ role: 'investor' });

    for (const path of [
      `/api/startups/${SLUG}/deck`,
      `/api/startups/${SLUG}/deck/file`,
    ]) {
      const res = await api().get(path, { headers: { cookie } });

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).not.toBe('application/pdf');
      expect(Buffer.isBuffer(res.body)).toBe(false);
    }
  });

  it('returns a deterministic network signal for the same viewer', async () => {
    const { user } = await publishedUser();
    const raw = await rawStartup(user);
    const { user: viewer, cookie } = await authedUser({ role: 'investor' });

    const first = await readPublic(cookie);
    const second = await readPublic(cookie);
    const expected = getCompatibility(String(viewer._id), raw);

    expect(first.status).toBe(200);
    expect(first.body.data.startup.networkSignals).toEqual(
      second.body.data.startup.networkSignals
    );
    expect(first.body.data.startup.networkSignals).toEqual(expected);
    expect(first.body.data.startup.networkSignals.score).toBeGreaterThanOrEqual(
      70
    );
    expect(first.body.data.startup.networkSignals.score).toBeLessThanOrEqual(
      99
    );
    expect(['Strong match', 'Good match', 'Potential match']).toContain(
      first.body.data.startup.networkSignals.label
    );
  });

  it('returns networkSignals null when the owner views their own startup', async () => {
    const { cookie } = await publishedUser();

    const res = await readPublic(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.startup.isOwner).toBe(true);
    expect(res.body.data.startup.networkSignals).toBeNull();
  });

  it('sets domainVerified false after the website host changes', async () => {
    const { cookie } = await publishedUser();
    const { cookie: viewerCookie } = await authedUser({ role: 'investor' });

    await patchProfile(cookie, {
      website: { websiteUrl: 'https://www.apex.ai' },
    });
    await startVerification(cookie);
    const checked = await checkVerification(cookie);
    expect(checked.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });

    const verified = await readPublic(viewerCookie);
    expect(verified.body.data.startup.website.domainVerified).toBe(true);

    await patchProfile(cookie, {
      website: { websiteUrl: 'https://other.example.com' },
    });

    const changed = await readPublic(viewerCookie);
    expect(changed.body.data.startup.website.websiteUrl).toBe(
      'https://other.example.com'
    );
    expect(changed.body.data.startup.website.domainVerified).toBe(false);
  });
});

describe('preview/public parity', () => {
  it('is deep-equal except for the parity-rule keys', async () => {
    const { cookie } = await publishedUser();
    const png = pngBuffer(64);
    const uploaded = await uploadRequest({
      url: '/api/startups/me/logo',
      cookie,
      buffer: png,
      filename: 'logo.png',
    });
    expect(uploaded.status).toBe(201);
    const fileId = uploaded.body.data.startup.logo.fileId;

    const previewRes = await preview(cookie);
    const { cookie: viewerCookie } = await authedUser({ role: 'investor' });
    const publicRes = await readPublic(viewerCookie);

    expect(previewRes.status).toBe(200);
    expect(publicRes.status).toBe(200);

    const previewView = previewRes.body.data.preview;
    const publicView = publicRes.body.data.startup;

    expect(stripParityKeys(previewView)).toEqual(stripParityKeys(publicView));
    expect(previewView.slug).toBe(publicView.slug);
    expect(previewView.publishedAt).toBe(publicView.publishedAt);
    expect(previewView.isOwner).toBe(true);
    expect(publicView.isOwner).toBe(false);
    expect(previewView.networkSignals).toBeNull();
    expect(publicView.networkSignals).not.toBeNull();
    expect(previewView.logoUrl).toBe(
      `/api/startups/me/logo?v=${fileId}`
    );
    expect(publicView.logoUrl).toBe(
      `/api/startups/${SLUG}/logo?v=${fileId}`
    );
  });
});

describe('public read rate limiting', () => {
  it('returns 429 once the public-read quota is exhausted', async () => {
    await publishedUser();
    const { user, cookie } = await authedUser({ role: 'investor' });

    await RateLimit.create({
      key: `public-read:${sha256(String(user._id))}`,
      count: 300,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const res = await readPublic(cookie);

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});
