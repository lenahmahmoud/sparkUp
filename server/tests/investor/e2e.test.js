import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/index.js';
import { clearOutbox, outbox } from '../../src/services/email.service.js';
import { CLIENT_URL, api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';

const PASSWORD = 'StrongPass1';
const CURRENT_YEAR = new Date().getUTCFullYear();
const CROSS_OWNER_INVESTMENT_ID = '11111111-1111-4111-8111-111111111111';

const INVESTMENT_ONE = {
  companyName: 'PulseMetrics AI',
  websiteUrl: 'https://pulsemetrics.example.com',
  stage: 'seed',
  investedYear: CURRENT_YEAR - 1,
  sectors: ['B2B SaaS', 'FinTech'],
  description: 'Seed investment',
  roles: ['angel', 'follow_on_participant'],
  status: 'active',
  statusNote: null,
};

const INVESTMENT_TWO = {
  companyName: 'Northwind Cloud',
  stage: 'series_a',
  investedYear: CURRENT_YEAR - 2,
  sectors: ['SaaS'],
  status: 'exited',
  statusNote: 'Series A',
};

const ANGEL_PROFILE = Object.freeze({
  identity: {
    classification: 'angel',
    location: 'Cairo',
    professionalTitle: 'Angel Investor',
    bio: 'Early-stage operator and angel investor.',
  },
  ticket: {
    minCheckUsd: 25000,
    maxCheckUsd: 100000,
    followOnInvestments: true,
    annualDeploymentTarget: '3-5',
  },
  preferences: {
    stages: ['mvp', 'pre_seed', 'seed'],
    sectors: ['ai_ml', 'fintech', 'saas', 'cybersecurity', 'developer_tools'],
    keywords: ['b2b', 'logistics'],
  },
  geographic: {
    scope: 'global',
    countries: ['US', 'CA', 'GB', 'EU'],
  },
  links: {
    linkedinUrl: 'https://www.linkedin.com/in/e2e-angel',
    personalWebsiteUrl: 'https://angel.example.com',
    xUrl: 'https://x.com/e2eangel',
  },
  track: { noPreviousInvestments: false },
});

let counter = 0;

const uniqueEmail = (prefix = 'investor-e2e') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

const sessionCookie = (res) =>
  (res.headers['set-cookie'] ?? [])
    .filter((cookie) => cookie.startsWith('su_session='))
    .at(-1) ?? null;

const cookieValue = (res) => {
  const cookie = sessionCookie(res);
  return cookie ? cookie.split(';')[0] : null;
};

const tokenFromMessage = (message) => {
  const match = message?.text?.match(/#token=([^\s]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

const authed = (cookie) => ({ headers: { cookie } });

async function registerUser({
  fullName,
  role = 'investor',
  verify = true,
} = {}) {
  clearOutbox();

  const agent = request.agent(app);
  const email = uniqueEmail(role);

  const registered = await agent
    .post('/api/auth/register')
    .set('origin', CLIENT_URL)
    .set('content-type', 'application/json')
    .send({
      fullName,
      email,
      password: PASSWORD,
      role,
      acceptTerms: true,
    });

  expect(registered.status).toBe(201);
  expect(registered.body.data.status).toBe('pending_verification');
  expect(registered.body.data.emailSent).toBe(true);

  const pendingCookie = cookieValue(registered);
  expect(pendingCookie).toBeTruthy();

  const token = tokenFromMessage(outbox.at(-1));
  expect(token).toBeTruthy();

  if (!verify) {
    return {
      agent,
      email,
      pendingCookie,
      user: registered.body.data.user,
    };
  }

  const verified = await agent
    .post('/api/auth/verify-email')
    .set('origin', CLIENT_URL)
    .set('content-type', 'application/json')
    .send({ token });

  expect(verified.status).toBe(200);
  expect(verified.body.data.loggedIn).toBe(true);
  expect(verified.body.data.user.emailVerified).toBe(true);

  const cookie = cookieValue(verified);
  expect(cookie).toBeTruthy();

  return {
    agent,
    email,
    cookie,
    user: verified.body.data.user,
  };
}

async function startSetup(cookie) {
  const res = await api().post('/api/investors/me/setup/start', {}, authed(cookie));
  expect(res.status).toBe(201);
  return res.body.data.investor;
}

async function patchProfile(cookie, body) {
  const res = await api().patch('/api/investors/me/profile', body, authed(cookie));
  expect(res.status).toBe(200);
  return res.body.data.investor;
}

async function moveStep(cookie, step) {
  const res = await api().put('/api/investors/me/setup/step', { step }, authed(cookie));
  expect(res.status).toBe(200);
  return res.body.data.investor;
}

async function addInvestment(cookie, body) {
  const res = await api().post('/api/investors/me/investments', body, authed(cookie));
  expect(res.status).toBe(201);
  return res.body.data.investmentId;
}

async function getMe(cookie) {
  const res = await api().get('/api/investors/me', authed(cookie));
  expect(res.status).toBe(200);
  return res.body.data.investor;
}

async function getPreview(cookie) {
  const res = await api().get('/api/investors/me/preview', authed(cookie));
  expect(res.status).toBe(200);
  return res.body.data;
}

async function publish(cookie) {
  const res = await api().post('/api/investors/me/publish', { consent: true }, authed(cookie));
  expect(res.status).toBe(201);
  return res.body.data.investor;
}

async function completeAngelWizard(cookie, { noPreviousInvestments = false } = {}) {
  await patchProfile(cookie, {
    ...ANGEL_PROFILE,
    track: { noPreviousInvestments },
  });

  for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
    await moveStep(cookie, step);
  }
}

const publicView = async (slug, cookie) => {
  const res = await api().get(`/api/investors/${slug}`, authed(cookie));
  return res;
};

const expectNoPrivateInvestorData = (view, ownerEmail) => {
  const serialized = JSON.stringify(view);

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
  ]) {
    expect(serialized).not.toContain(forbidden);
  }

  expect(serialized).not.toContain(ownerEmail);
};

describe('Investor Phase 7 end-to-end flow', () => {
  it('runs the complete investor workflow and all guide scenarios', async () => {
    // 1. Register + verify an investor, restore the session, then start setup.
    const owner = await registerUser({ fullName: 'E2E Angel', role: 'investor' });

    const restoredSession = await owner.agent.get('/api/auth/session');
    expect(restoredSession.status).toBe(200);
    expect(restoredSession.body.data.status).toBe('authenticated');
    expect(restoredSession.body.data.user.email).toBe(owner.email);
    expect(restoredSession.body.data.user.role).toBe('investor');

    const beforeSetup = await getMe(owner.cookie);
    expect(beforeSetup).toBeNull();

    const started = await startSetup(owner.cookie);
    expect(started.status).toBe('draft');
    expect(started.setup.currentStep).toBe('overview');
    expect(started.account.fullName).toBe('E2E Angel');

    // 2. Walk the wizard through every section and the mock insights.
    await patchProfile(owner.cookie, {
      identity: ANGEL_PROFILE.identity,
    });
    await moveStep(owner.cookie, 'ticket');

    await patchProfile(owner.cookie, {
      ticket: ANGEL_PROFILE.ticket,
    });

    const insightsRes = await api().get('/api/investors/me/insights', authed(owner.cookie));
    expect(insightsRes.status).toBe(200);
    const insights = insightsRes.body.data.insights;
    expect(insights.source).toBe('mock');
    expect(insights.ticket.medianCheckUsd).toBe(50000);
    expect(insights.ticket.activeDealsMatching).toBeGreaterThanOrEqual(40);
    expect(insights.ticket.activeDealsMatching).toBeLessThanOrEqual(189);
    expect(insights.ticket.sweetSpotUsd).toBe(50000);
    expect(insights.preferences.upcomingAllocations).toBeGreaterThanOrEqual(5);
    expect(insights.preferences.upcomingAllocations).toBeLessThanOrEqual(24);
    expect(insights.preferences.compatibilityPercent).toBeGreaterThanOrEqual(80);
    expect(insights.preferences.compatibilityPercent).toBeLessThanOrEqual(99);
    expect(insights.geographic).toEqual({
      globalPipelinePercent: 78,
      qualifiedDeals: 3420,
      corridors: 38,
    });

    await moveStep(owner.cookie, 'preferences');
    await patchProfile(owner.cookie, {
      preferences: ANGEL_PROFILE.preferences,
    });

    await moveStep(owner.cookie, 'geographic');
    await patchProfile(owner.cookie, {
      geographic: ANGEL_PROFILE.geographic,
    });

    await moveStep(owner.cookie, 'investments');
    const firstInvestmentId = await addInvestment(owner.cookie, INVESTMENT_ONE);
    await addInvestment(owner.cookie, INVESTMENT_TWO);
    expect(firstInvestmentId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );

    await moveStep(owner.cookie, 'links');
    await patchProfile(owner.cookie, { links: ANGEL_PROFILE.links });
    await moveStep(owner.cookie, 'review');

    // 3. Preview, consent validation, publish, and confirmation.
    const preview = await getPreview(owner.cookie);
    expect(preview.preview.slug).toBeNull();
    expect(preview.preview.isOwner).toBe(true);
    expect(preview.preview.networkSignals).toBeNull();
    expect(preview.requiredMissing).toEqual([]);

    const noConsent = await api().post('/api/investors/me/publish', {}, authed(owner.cookie));
    expect(noConsent.status).toBe(422);
    expect(noConsent.body.error.code).toBe('CONSENT_REQUIRED');

    const published = await publish(owner.cookie);
    expect(published.slug).toBe('e2e-angel');
    expect(published.status).toBe('published');
    expect(published.setup.currentStep).toBe('published');

    const confirmationRes = await api().get(
      '/api/investors/me/confirmation',
      authed(owner.cookie)
    );
    expect(confirmationRes.status).toBe(200);
    const confirmation = confirmationRes.body.data.confirmation;
    expect(confirmation.slug).toBe('e2e-angel');
    expect(confirmation.publicPath).toBe('/investor/e2e-angel');
    expect(confirmation.publicUrl).toBe(`${CLIENT_URL}/investor/e2e-angel`);
    expect(confirmation.classificationLabel).toBe('Angel Investor');
    expect(confirmation.summary).toEqual({
      currency: 'USD',
      minCheckUsd: 25000,
      maxCheckUsd: 100000,
      stageLabels: ['MVP', 'Pre-Seed', 'Seed'],
      sectorLabels: ['AI & Machine Learning', 'FinTech', 'SaaS'],
    });
    expect(confirmation.matching.source).toBe('mock');
    expect(confirmation.matching.dealflowActive).toBe(true);

    // 4. Entrepreneur, developer, and owner can all read the published profile.
    const entrepreneur = await authedUser({
      role: 'entrepreneur',
      fullName: 'E2E Entrepreneur',
    });
    const developer = await authedUser({
      role: 'technical',
      fullName: 'E2E Developer',
    });

    const entrepreneurRes = await publicView(published.slug, entrepreneur.cookie);
    expect(entrepreneurRes.status).toBe(200);
    const entrepreneurView = entrepreneurRes.body.data.investor;
    expect(entrepreneurView.isOwner).toBe(false);
    expect(entrepreneurView.fullName).toBe('E2E Angel');
    expect(entrepreneurView.displayName).toBe('E2E Angel');
    expect(entrepreneurView.networkSignals).toBeTruthy();
    expect(entrepreneurView.networkSignals.source).toBe('mock');
    expect(entrepreneurView.investments.map((item) => item.companyName)).toEqual([
      'PulseMetrics AI',
      'Northwind Cloud',
    ]);
    expectNoPrivateInvestorData(entrepreneurView, owner.email);

    const developerRes = await publicView(published.slug, developer.cookie);
    expect(developerRes.status).toBe(200);
    expect(developerRes.body.data.investor.isOwner).toBe(false);
    expect(developerRes.body.data.investor.networkSignals).toBeTruthy();

    const ownerPublicRes = await publicView(published.slug, owner.cookie);
    expect(ownerPublicRes.status).toBe(200);
    expect(ownerPublicRes.body.data.investor.isOwner).toBe(true);
    expect(ownerPublicRes.body.data.investor.networkSignals).toBeNull();

    // 5. Visibility off hides the profile from others but keeps owner access.
    const hidden = await api().patch(
      '/api/investors/me/visibility',
      { discoverable: false },
      authed(owner.cookie)
    );
    expect(hidden.status).toBe(200);
    expect(hidden.body.data.investor.discoverable).toBe(false);

    const hiddenPublic = await publicView(published.slug, entrepreneur.cookie);
    expect(hiddenPublic.status).toBe(404);
    expect(hiddenPublic.body.error.code).toBe('INVESTOR_NOT_FOUND');

    const hiddenOwner = await publicView(published.slug, owner.cookie);
    expect(hiddenOwner.status).toBe(200);
    expect(hiddenOwner.body.data.investor.isOwner).toBe(true);
    expect(hiddenOwner.body.data.investor.networkSignals).toBeNull();

    const hiddenOwnerMe = await getMe(owner.cookie);
    expect(hiddenOwnerMe.matching).toEqual({
      dealflowActive: false,
      matchedStartupsCount: 0,
      source: 'mock',
    });

    const visibleAgain = await api().patch(
      '/api/investors/me/visibility',
      { discoverable: true },
      authed(owner.cookie)
    );
    expect(visibleAgain.status).toBe(200);
    expect(visibleAgain.body.data.investor.discoverable).toBe(true);
    expect((await publicView(published.slug, entrepreneur.cookie)).status).toBe(200);

    // 6. vc_firm cannot leave overview/links without its organization fields.
    const vc = await authedUser({ role: 'investor', fullName: 'E2E VC' });
    await startSetup(vc.cookie);
    await patchProfile(vc.cookie, {
      identity: {
        classification: 'vc_firm',
        location: 'Cairo',
        professionalTitle: 'Managing Partner',
        bio: 'Institutional investor.',
      },
    });

    const overviewBlocked = await api().put(
      '/api/investors/me/setup/step',
      { step: 'ticket' },
      authed(vc.cookie)
    );
    expect(overviewBlocked.status).toBe(422);
    expect(overviewBlocked.body.error.code).toBe('PROFILE_INCOMPLETE');
    const overviewMissing = overviewBlocked.body.error.details.missing.map(
      (item) => item.key
    );
    expect(overviewMissing).toContain('organization.firmName');
    expect(overviewMissing).toContain('organization.representativeTitle');
    expect(overviewMissing).not.toContain('links.companyWebsiteUrl');

    await patchProfile(vc.cookie, {
      organization: {
        firmName: 'E2E Capital',
        representativeName: 'VC Person',
        representativeTitle: 'Partner',
        bio: 'Early-stage fund.',
      },
    });

    await moveStep(vc.cookie, 'ticket');
    await patchProfile(vc.cookie, {
      ticket: {
        currency: 'USD',
        minCheckUsd: 25000,
        maxCheckUsd: 100000,
        followOnInvestments: true,
        annualDeploymentTarget: '3-5',
      },
    });

    await moveStep(vc.cookie, 'preferences');
    await patchProfile(vc.cookie, {
      preferences: {
        stages: ['seed', 'series_a'],
        sectors: ['fintech', 'saas'],
        keywords: ['fintech'],
      },
    });

    await moveStep(vc.cookie, 'geographic');
    await patchProfile(vc.cookie, {
      geographic: { scope: 'regional', countries: ['US', 'CA'] },
    });

    await moveStep(vc.cookie, 'investments');
    await patchProfile(vc.cookie, {
      track: { noPreviousInvestments: true },
    });
    await moveStep(vc.cookie, 'links');

    const linksBlocked = await api().put(
      '/api/investors/me/setup/step',
      { step: 'review' },
      authed(vc.cookie)
    );
    expect(linksBlocked.status).toBe(422);
    expect(linksBlocked.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(
      linksBlocked.body.error.details.missing.map((item) => item.key)
    ).toContain('links.companyWebsiteUrl');

    await patchProfile(vc.cookie, {
      links: { companyWebsiteUrl: 'https://e2e-capital.example.com' },
    });
    await moveStep(vc.cookie, 'review');

    const vcPreview = await getPreview(vc.cookie);
    expect(vcPreview.requiredMissing).toEqual([]);
    expect(vcPreview.preview.organization).toEqual({
      firmName: 'E2E Capital',
      representativeName: 'VC Person',
      representativeTitle: 'Partner',
      bio: 'Early-stage fund.',
    });

    const vcPublished = await publish(vc.cookie);
    expect(vcPublished.slug).toBe('e2e-capital');
    expect(vcPublished.publicPath).toBe('/investor/e2e-capital');

    // 7. A second investor with the same name gets a -2 slug and cannot
    //    read or mutate the first investor's owner data.
    const duplicate = await authedUser({
      role: 'investor',
      fullName: 'E2E Angel',
    });
    await startSetup(duplicate.cookie);
    await completeAngelWizard(duplicate.cookie, { noPreviousInvestments: true });

    const duplicatePublished = await publish(duplicate.cookie);
    expect(duplicatePublished.slug).toBe('e2e-angel-2');

    const firstMe = await getMe(owner.cookie);
    const duplicateMe = await getMe(duplicate.cookie);
    expect(duplicateMe.id).not.toBe(firstMe.id);
    expect(duplicateMe.slug).toBe('e2e-angel-2');
    expect(duplicateMe.profile.identity.location).toBe('Cairo');

    const crossOwnerUpdate = await api().put(
      `/api/investors/me/investments/${firstInvestmentId}`,
      INVESTMENT_ONE,
      authed(duplicate.cookie)
    );
    expect(crossOwnerUpdate.status).toBe(404);
    expect(crossOwnerUpdate.body.error.code).toBe('INVESTMENT_NOT_FOUND');

    const crossOwnerDelete = await api().delete(
      `/api/investors/me/investments/${firstInvestmentId}`,
      {},
      authed(duplicate.cookie)
    );
    expect(crossOwnerDelete.status).toBe(404);
    expect(crossOwnerDelete.body.error.code).toBe('INVESTMENT_NOT_FOUND');

    await patchProfile(duplicate.cookie, {
      identity: { location: 'Alexandria' },
    });
    expect((await getMe(duplicate.cookie)).profile.identity.location).toBe(
      'Alexandria'
    );
    expect((await getMe(owner.cookie)).profile.identity.location).toBe('Cairo');

    // 8. The skip path publishes with no investments; adding one afterwards
    //    clears noPreviousInvestments.
    const skipper = await authedUser({
      role: 'investor',
      fullName: 'E2E Skipper',
    });
    await startSetup(skipper.cookie);
    await completeAngelWizard(skipper.cookie, { noPreviousInvestments: true });

    const skipPreview = await getPreview(skipper.cookie);
    expect(skipPreview.requiredMissing).toEqual([]);
    expect(skipPreview.preview.trackRecord).toEqual({
      count: 0,
      exits: 0,
      noPreviousInvestments: true,
    });

    const skippedPublished = await publish(skipper.cookie);
    expect(skippedPublished.slug).toBe('e2e-skipper');

    await addInvestment(skipper.cookie, INVESTMENT_ONE);
    const skipperMe = await getMe(skipper.cookie);
    expect(skipperMe.profile.track.noPreviousInvestments).toBe(false);
    expect(skipperMe.investments).toHaveLength(1);
    expect(skipperMe.trackRecord).toMatchObject({ count: 1, exits: 0 });

    // 9. An unverified investor gets 403 EMAIL_NOT_VERIFIED on every route.
    const unverified = await registerUser({
      fullName: 'E2E Unverified',
      role: 'investor',
      verify: false,
    });

    const unverifiedCalls = [
      ['get', '/api/investors/me'],
      ['post', '/api/investors/me/setup/start', {}],
      ['put', '/api/investors/me/setup/step', { step: 'ticket' }],
      [
        'patch',
        '/api/investors/me/profile',
        { identity: { location: 'Cairo' } },
      ],
      ['get', '/api/investors/me/insights'],
      ['post', '/api/investors/me/investments', INVESTMENT_ONE],
      [
        'put',
        `/api/investors/me/investments/${CROSS_OWNER_INVESTMENT_ID}`,
        INVESTMENT_ONE,
      ],
      [
        'delete',
        `/api/investors/me/investments/${CROSS_OWNER_INVESTMENT_ID}`,
        {},
      ],
      ['get', '/api/investors/me/preview'],
      ['post', '/api/investors/me/publish', { consent: true }],
      ['get', '/api/investors/me/confirmation'],
      [
        'patch',
        '/api/investors/me/visibility',
        { discoverable: false },
      ],
      ['get', `/api/investors/${published.slug}`],
    ];

    for (const [method, path, body] of unverifiedCalls) {
      const res =
        method === 'get'
          ? await api().get(path, authed(unverified.pendingCookie))
          : await api()[method](path, body ?? {}, authed(unverified.pendingCookie));

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    }
  });
});
