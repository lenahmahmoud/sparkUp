import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/index.js';
import Startup from '../../src/models/Startup.js';
import { clearOutbox, outbox } from '../../src/services/email.service.js';
import { CLIENT_URL, api } from '../helpers.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  patchProfile,
  skipAi,
  startSetup,
} from './phase2.helpers.js';
import {
  checkVerification,
  confirmation,
  moveStep,
  preview,
  publish,
  startVerification,
} from './phase5.helpers.js';
import {
  applyAnalysis,
  clearMockEnv,
  getCurrent,
  setMockEnv,
  startAnalysis,
} from './analysis.helpers.js';
import {
  makePdf,
  pngBuffer,
  uploadRequest,
} from './files.helpers.js';

const PASSWORD = 'StrongPass1';
const PUBLIC_KEYS = [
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

let counter = 0;

const uniqueEmail = (prefix = 'e2e') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

const sessionCookie = (res) =>
  (res.headers['set-cookie'] ?? []).find((cookie) =>
    cookie.startsWith('su_session=')
  ) ?? null;

const cookieValue = (cookie) => (cookie ? cookie.split(';')[0] : null);

const tokenFromMessage = (message) => {
  const match = message.text.match(/#token=([^\s]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

/**
 * Register through the real Auth HTTP endpoints and keep the pending session
 * cookie. There is no shared Auth helper module, so this mirrors the flow used
 * by tests/phase3.test.js while reusing the memory email outbox.
 */
async function registerUser({
  role = 'entrepreneur',
  fullName = 'E2E Founder',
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

  const token = tokenFromMessage(outbox[outbox.length - 1]);
  expect(token).toBeTruthy();

  return {
    agent,
    email,
    token,
    pendingCookie: cookieValue(sessionCookie(registered)),
  };
}

async function registerVerifiedUser(options = {}) {
  const { agent, email, token } = await registerUser(options);

  const verified = await agent
    .post('/api/auth/verify-email')
    .set('origin', CLIENT_URL)
    .set('content-type', 'application/json')
    .send({ token });

  expect(verified.status).toBe(200);
  expect(verified.body.data.loggedIn).toBe(true);
  expect(verified.body.data.user.emailVerified).toBe(true);

  const cookie = cookieValue(sessionCookie(verified));
  expect(cookie).toBeTruthy();

  return {
    agent,
    email,
    cookie,
    user: verified.body.data.user,
  };
}

async function pollUntilTerminal(cookie, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;

  while (Date.now() < deadline) {
    const res = await getCurrent(cookie);
    expect(res.status).toBe(200);
    last = res.body.data.analysis;

    if (last && !['queued', 'processing'].includes(last.status)) {
      return last;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(
    `Analysis did not reach a terminal state: ${JSON.stringify(last)}`
  );
}

function expectNoPrivateData(view, { ownerId, ownerEmail, startup }) {
  const serialized = JSON.stringify(view);

  expect(serialized).not.toContain(String(ownerId));
  expect(serialized).not.toContain(ownerEmail);
  expect(serialized).not.toContain(startup.deck.storageKey);
  expect(serialized).not.toContain(startup.logo.storageKey);
  expect(serialized).not.toContain('fieldMeta');
  expect(serialized).not.toContain('storageKey');
  expect(serialized).not.toContain('ownerId');
  expect(serialized).not.toContain('recordValue');
  expect(serialized).not.toContain('recordHost');

  for (const key of [
    'ownerId',
    'fieldMeta',
    'revision',
    'setup',
    'status',
    'analysis',
    'lastAnalysis',
    'ownerDisplay',
    'requiredMissing',
    'completion',
  ]) {
    expect(view).not.toHaveProperty(key);
  }

  expect(view.deck).not.toHaveProperty('fileId');
  expect(view.deck).not.toHaveProperty('originalName');
  expect(view.deck).not.toHaveProperty('sizeBytes');
  expect(view.deck).not.toHaveProperty('uploadedAt');
}

describe('Phase 7 Startup lifecycle E2E', () => {
  beforeAll(() => {
    // Mock AI duration is read at poll time; keep the lifecycle short but real.
    setMockEnv({ scenario: 'normal', durationMs: 300 });
  });

  afterAll(() => {
    clearMockEnv();
  });

  it('runs the complete lifecycle through HTTP', async () => {
    /* ---------------------------------------------------------------------
     * Scenario 1 — Entrepreneur registration and draft creation
     * ------------------------------------------------------------------ */
    const owner = await registerVerifiedUser({
      role: 'entrepreneur',
      fullName: 'Apex Founder',
    });

    const meBefore = await api().get('/api/startups/me', {
      headers: { cookie: owner.cookie },
    });

    expect(meBefore.status).toBe(200);
    expect(meBefore.body.data.startup).toBeNull();

    /* ---------------------------------------------------------------------
     * Scenario 2 — Create startup, upload files, run AI analysis, apply it
     * ------------------------------------------------------------------ */
    const started = await startSetup(owner.cookie);
    expect(started.status).toBe(201);

    const initial = started.body.data.startup;
    expect(initial.status).toBe('draft');
    expect(initial.setup.currentStep).toBe('upload');
    expect(initial.slug).toBeNull();
    expect(initial.deck).toBeNull();
    expect(initial.logo).toBeNull();

    const deckUpload = await uploadRequest({
      url: '/api/startups/me/deck',
      cookie: owner.cookie,
      buffer: await makePdf(4),
      filename: 'pitch.pdf',
    });

    expect(deckUpload.status).toBe(201);
    const deck = deckUpload.body.data.startup.deck;
    expect(deck.originalName).toBe('pitch.pdf');
    expect(deck.pageCount).toBe(4);
    expect(deck).not.toHaveProperty('storageKey');

    const png = pngBuffer(96);
    const logoUpload = await uploadRequest({
      url: '/api/startups/me/logo',
      cookie: owner.cookie,
      buffer: png,
      filename: 'logo.png',
      contentType: 'image/png',
    });

    expect(logoUpload.status).toBe(201);
    const logo = logoUpload.body.data.startup.logo;
    expect(logo.mimeType).toBe('image/png');
    expect(logo.url).toContain('/api/startups/me/logo?v=');
    const logoFileId = logo.fileId;

    const analysisStart = await startAnalysis(owner.cookie);
    expect(analysisStart.status).toBe(202);
    expect(analysisStart.body.data.startup.setup.currentStep).toBe(
      'processing'
    );

    const jobId = analysisStart.body.data.analysis.id;
    expect(jobId).toBeTruthy();

    const completed = await pollUntilTerminal(owner.cookie);
    expect(completed.status).toBe('completed');
    expect(completed.progress).toBe(100);
    expect(completed.summary).toEqual({
      fieldsExtracted: 22,
      fieldsMissing: 1,
      fieldsFlagged: 1,
      slideCount: 4,
      parser: 'Vision Parser v2.4 (mock)',
    });

    const applied = await applyAnalysis(owner.cookie, jobId);
    expect(applied.status).toBe(200);

    let startup = applied.body.data.startup;
    expect(startup.setup.currentStep).toBe('review');
    expect(startup.profile.basics.name).toBe('Apex AI');
    expect(startup.profile.basics.stage).toBe('launched');
    expect(startup.fieldMeta.targetGeography).toEqual({
      state: 'missing',
      source: 'ai',
      note: null,
      sourceRef: null,
    });
    expect(startup.fieldMeta.marketSizeSummary.state).toBe('needs_review');
    expect(startup.review).toMatchObject({
      aiExtractedCount: 22,
      needsReviewCount: 1,
      missingCount: 1,
    });
    expect(startup.review.lastAnalysis).toMatchObject({
      jobId,
      slideCount: 4,
      parser: 'Vision Parser v2.4 (mock)',
    });

    // The guide calls targetGeography a "missing required field". In the
    // implemented schema it is AI-tracked but optional, so it is the single
    // missing AI field while requiredMissing stays empty.
    expect(startup.requiredMissing).toEqual([]);

    /* ---------------------------------------------------------------------
     * Scenario 3 — Manual edits, confirmation, 422 completion guard
     * ------------------------------------------------------------------ */
    const geography = await patchProfile(owner.cookie, {
      market: { targetGeography: 'United States' },
    });
    expect(geography.status).toBe(200);
    startup = geography.body.data.startup;
    expect(startup.profile.market.targetGeography).toBe('United States');
    expect(startup.fieldMeta.targetGeography).toEqual({
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: null,
    });

    const marketConfirm = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: ['marketSizeSummary'] },
      { headers: { cookie: owner.cookie } }
    );
    expect(marketConfirm.status).toBe(200);
    startup = marketConfirm.body.data.startup;
    expect(startup.profile.market.marketSizeSummary).toBe(
      'Global RegTech market growing fast'
    );
    expect(startup.fieldMeta.marketSizeSummary).toEqual({
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: 'Slide 7',
    });
    expect(startup.review).toMatchObject({
      aiExtractedCount: 21,
      needsReviewCount: 0,
      missingCount: 0,
    });
    expect(startup.completion.missing).not.toContain('targetGeography');

    const cleared = await patchProfile(owner.cookie, {
      basics: { name: null },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.startup.profile.basics.name).toBeNull();
    expect(cleared.body.data.startup.fieldMeta.name).toEqual({
      state: 'missing',
      source: 'user',
      note: null,
      sourceRef: null,
    });

    const incomplete = await moveStep(owner.cookie, 'complete');
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(incomplete.body.error.details.missing).toContainEqual({
      key: 'name',
      group: 'basics',
    });

    const restored = await patchProfile(owner.cookie, {
      basics: { name: 'Apex AI' },
    });
    expect(restored.status).toBe(200);
    expect(restored.body.data.startup.fieldMeta.name).toEqual({
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: null,
    });

    const requiredKeys = [
      'name',
      'oneLineDescription',
      'category',
      'stage',
      'problemStatement',
      'proposedSolution',
      'targetAudience',
    ];
    const requiredConfirm = await api().post(
      '/api/startups/me/profile/confirm',
      { fields: requiredKeys },
      { headers: { cookie: owner.cookie } }
    );
    expect(requiredConfirm.status).toBe(200);
    startup = requiredConfirm.body.data.startup;
    for (const key of requiredKeys) {
      expect(startup.fieldMeta[key].state).toBe('confirmed');
    }
    expect(startup.requiredMissing).toEqual([]);

    const finishComplete = await moveStep(owner.cookie, 'complete');
    expect(finishComplete.status).toBe(200);
    expect(finishComplete.body.data.startup.setup.currentStep).toBe('complete');

    const finishPreview = await moveStep(owner.cookie, 'preview');
    expect(finishPreview.status).toBe(200);
    expect(finishPreview.body.data.startup.setup.currentStep).toBe('preview');

    /* ---------------------------------------------------------------------
     * Scenario 4 — Website verification, preview, publish, confirmation
     * ------------------------------------------------------------------ */
    const website = await patchProfile(owner.cookie, {
      website: { websiteUrl: 'https://apex-ai.example.com' },
    });
    expect(website.status).toBe(200);
    expect(website.body.data.startup.profile.website.websiteUrl).toBe(
      'https://apex-ai.example.com'
    );

    const verificationStart = await startVerification(owner.cookie);
    expect(verificationStart.status).toBe(200);

    const pending =
      verificationStart.body.data.startup.profile.website.domainVerification;
    expect(pending.status).toBe('pending');
    expect(pending.host).toBe('apex-ai.example.com');
    expect(pending.recordHost).toBe('_sparkup-verify.apex-ai.example.com');
    expect(pending.recordValue).toMatch(
      /^sparkup-site-verification=[a-f0-9]{32}$/
    );

    const verificationCheck = await checkVerification(owner.cookie);
    expect(verificationCheck.status).toBe(200);
    expect(verificationCheck.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });

    const verified =
      verificationCheck.body.data.startup.profile.website.domainVerification;
    expect(verified.status).toBe('verified');
    expect(verified.verifiedAt).toBeTruthy();

    const previewRes = await preview(owner.cookie);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.requiredMissing).toEqual([]);

    const previewView = previewRes.body.data.preview;
    expect(previewView.isOwner).toBe(true);
    expect(previewView.networkSignals).toBeNull();
    expect(previewView.slug).toBeNull();
    expect(previewView.publishedAt).toBeNull();
    expect(previewView.name).toBe('Apex AI');
    expect(previewView.stage).toBe('launched');
    expect(previewView.website.domainVerified).toBe(true);
    expect(previewView.traction).not.toBeNull();
    expect(previewView.traction.mrrUsd).toBe(42000);
    expect(previewView.deck).toEqual({
      available: true,
      pageCount: 4,
      locked: true,
    });
    expect(previewView.logoUrl).toBe(
      `/api/startups/me/logo?v=${logoFileId}`
    );

    const publishedRes = await publish(owner.cookie);
    expect(publishedRes.status).toBe(201);

    const published = publishedRes.body.data.startup;
    expect(published.status).toBe('published');
    expect(published.slug).toBe('apex-ai');
    expect(published.setup.currentStep).toBe('confirmation');
    expect(published.publishedAt).toBeTruthy();
    const slug = published.slug;

    const confirmationRes = await confirmation(owner.cookie);
    expect(confirmationRes.status).toBe(200);
    const publicConfirmation = confirmationRes.body.data.confirmation;
    expect(publicConfirmation.name).toBe('Apex AI');
    expect(publicConfirmation.slug).toBe(slug);
    expect(publicConfirmation.publicPath).toBe(`/startup/${slug}`);
    expect(publicConfirmation.publicUrl).toBe(
      `${CLIENT_URL}/startup/${slug}`
    );
    expect(publicConfirmation.publishedAt).toBe(published.publishedAt);
    expect(publicConfirmation.profileCompletion.percent).toBeGreaterThan(0);
    expect(publicConfirmation.profileCompletion.missing).not.toContain('logo');
    expect(publicConfirmation.profileCompletion.missing).not.toContain('deck');
    expect(publicConfirmation.matching).toEqual({
      matchedInvestorsCount: expect.any(Number),
      discoveryTier: expect.stringMatching(/^(Standard|Enhanced|Premium)$/),
      source: 'mock',
    });

    /* ---------------------------------------------------------------------
     * Scenario 5 — Public profile access and privacy for other roles
     * ------------------------------------------------------------------ */
    const investor = await authedUser({
      role: 'investor',
      fullName: 'Ivy Investor',
    });
    const developer = await authedUser({
      role: 'technical',
      fullName: 'Dev Developer',
    });

    const rawStartup = await Startup.findOne({ slug }).lean();
    expect(rawStartup).toBeTruthy();
    expect(rawStartup.ownerId.toString()).toBe(String(owner.user.id));

    const publicUrl = `/api/startups/${slug}`;

    for (const viewer of [investor, developer]) {
      const publicRes = await api().get(publicUrl, {
        headers: { cookie: viewer.cookie },
      });

      expect(publicRes.status).toBe(200);

      const view = publicRes.body.data.startup;
      expect(Object.keys(view).sort()).toEqual([...PUBLIC_KEYS].sort());
      expect(view.isOwner).toBe(false);
      expect(view.slug).toBe(slug);
      expect(view.name).toBe('Apex AI');
      expect(view.stage).toBe('launched');
      expect(view.website).toEqual({
        websiteUrl: 'https://apex-ai.example.com',
        productDemoUrl: null,
        domainVerified: true,
      });
      expect(view.logoUrl).toBe(
        `/api/startups/${slug}/logo?v=${logoFileId}`
      );
      expect(view.deck).toEqual({
        available: true,
        pageCount: 4,
        locked: true,
      });
      expect(view.traction).not.toBeNull();
      expect(view.traction.mrrUsd).toBe(42000);

      expect(view.networkSignals).toMatchObject({
        source: 'mock',
        sharedNetwork: null,
      });
      expect(view.networkSignals.score).toBeGreaterThanOrEqual(70);
      expect(view.networkSignals.score).toBeLessThan(100);
      expect(view.networkSignals.explanation).toContain('Enterprise SaaS');

      const repeated = await api().get(publicUrl, {
        headers: { cookie: viewer.cookie },
      });
      expect(repeated.status).toBe(200);
      expect(repeated.body.data.startup.networkSignals).toEqual(
        view.networkSignals
      );

      expectNoPrivateData(view, {
        ownerId: owner.user.id,
        ownerEmail: owner.email,
        startup: rawStartup,
      });
    }

    for (const unauthenticatedPath of [publicUrl, `${publicUrl}/logo`]) {
      const unauthenticated = await api().get(unauthenticatedPath);
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.body.error.code).toBe('UNAUTHENTICATED');
    }

    for (const deckPath of [
      `/api/startups/${slug}/deck`,
      `/api/startups/${slug}/deck/file`,
    ]) {
      const deckResponse = await api().get(deckPath, {
        headers: { cookie: investor.cookie },
      });

      expect(deckResponse.status).toBe(404);
      expect(deckResponse.body.error.code).toBe('NOT_FOUND');
      expect(Buffer.isBuffer(deckResponse.body)).toBe(false);
    }

    const publicLogo = await api().get(`/api/startups/${slug}/logo`, {
      headers: { cookie: investor.cookie },
    });

    expect(publicLogo.status).toBe(200);
    expect(Buffer.isBuffer(publicLogo.body)).toBe(true);
    expect(publicLogo.body.equals(png)).toBe(true);
    expect(publicLogo.headers['content-type']).toBe('image/png');
    expect(publicLogo.headers['x-content-type-options']).toBe('nosniff');
    expect(publicLogo.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
    expect(publicLogo.headers['cross-origin-resource-policy']).toBe(
      'same-site'
    );

    /* ---------------------------------------------------------------------
     * Scenario 6 — Duplicate slug and ownership isolation
     * ------------------------------------------------------------------ */
    const second = await registerVerifiedUser({
      role: 'entrepreneur',
      fullName: 'Second Founder',
    });

    const secondStart = await startSetup(second.cookie);
    expect(secondStart.status).toBe(201);

    const secondProfile = await patchProfile(second.cookie, REQUIRED_PROFILE);
    expect(secondProfile.status).toBe(200);

    const secondSkip = await skipAi(second.cookie);
    expect(secondSkip.status).toBe(200);

    expect((await moveStep(second.cookie, 'complete')).status).toBe(200);
    expect((await moveStep(second.cookie, 'preview')).status).toBe(200);

    const secondPublish = await publish(second.cookie);
    expect(secondPublish.status).toBe(201);

    const secondStartup = secondPublish.body.data.startup;
    const secondSlug = secondStartup.slug;
    expect(secondSlug).toBe('apex-ai-2');
    expect(secondSlug).not.toBe(slug);

    const secondMe = await api().get('/api/startups/me', {
      headers: { cookie: second.cookie },
    });
    expect(secondMe.status).toBe(200);
    expect(secondMe.body.data.startup.id).toBe(secondStartup.id);
    expect(secondMe.body.data.startup.id).not.toBe(published.id);

    const secondEdit = await patchProfile(second.cookie, {
      market: { targetGeography: 'Canada' },
    });
    expect(secondEdit.status).toBe(200);

    const firstPublic = await api().get(publicUrl, {
      headers: { cookie: investor.cookie },
    });
    expect(firstPublic.status).toBe(200);
    expect(firstPublic.body.data.startup.market.targetGeography).toBe(
      'United States'
    );

    const secondPublic = await api().get(
      `/api/startups/${secondSlug}`,
      { headers: { cookie: investor.cookie } }
    );
    expect(secondPublic.status).toBe(200);
    expect(secondPublic.body.data.startup.market.targetGeography).toBe(
      'Canada'
    );

    const foreignDeck = await api().get('/api/startups/me/deck/file', {
      headers: { cookie: second.cookie },
    });
    expect(foreignDeck.status).toBe(404);
    expect(foreignDeck.body.error.code).toBe('DECK_NOT_FOUND');

    const foreignLogo = await api().get('/api/startups/me/logo', {
      headers: { cookie: second.cookie },
    });
    expect(foreignLogo.status).toBe(404);
    expect(foreignLogo.body.error.code).toBe('LOGO_NOT_FOUND');

    /* ---------------------------------------------------------------------
     * Scenario 7 — Unverified user authorization
     * ------------------------------------------------------------------ */
    const unverified = await registerUser({
      role: 'entrepreneur',
      fullName: 'Unverified Founder',
    });
    expect(unverified.pendingCookie).toBeTruthy();

    const unverifiedHeaders = { cookie: unverified.pendingCookie };

    const unverifiedMe = await api().get('/api/startups/me', {
      headers: unverifiedHeaders,
    });
    expect(unverifiedMe.status).toBe(403);
    expect(unverifiedMe.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const unverifiedStart = await api().post(
      '/api/startups/me/setup/start',
      {},
      { headers: unverifiedHeaders }
    );
    expect(unverifiedStart.status).toBe(403);
    expect(unverifiedStart.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const unverifiedPatch = await api().patch(
      '/api/startups/me/profile',
      { basics: { name: 'Nope' } },
      { headers: unverifiedHeaders }
    );
    expect(unverifiedPatch.status).toBe(403);
    expect(unverifiedPatch.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const unverifiedPublish = await api().post(
      '/api/startups/me/publish',
      {},
      { headers: unverifiedHeaders }
    );
    expect(unverifiedPublish.status).toBe(403);
    expect(unverifiedPublish.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const unverifiedPublic = await api().get(publicUrl, {
      headers: unverifiedHeaders,
    });
    expect(unverifiedPublic.status).toBe(403);
    expect(unverifiedPublic.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    /* ---------------------------------------------------------------------
     * Scenario 8 — Skip AI and complete the profile manually, without a deck
     * ------------------------------------------------------------------ */
    const manual = await registerVerifiedUser({
      role: 'entrepreneur',
      fullName: 'Manual Founder',
    });

    const manualStart = await startSetup(manual.cookie);
    expect(manualStart.status).toBe(201);

    const manualSkip = await skipAi(manual.cookie);
    expect(manualSkip.status).toBe(200);
    expect(manualSkip.body.data.startup.setup.currentStep).toBe('review');
    expect(manualSkip.body.data.startup.setup.aiSkipped).toBe(true);

    // REQUIRED_PROFILE contains the seven always-required keys enforced by the
    // implemented schema (the guide's prose says "six").
    const manualProfile = await patchProfile(
      manual.cookie,
      REQUIRED_PROFILE
    );
    expect(manualProfile.status).toBe(200);
    expect(manualProfile.body.data.startup.requiredMissing).toEqual([]);

    const manualComplete = await moveStep(manual.cookie, 'complete');
    expect(manualComplete.status).toBe(200);

    const manualPreviewStep = await moveStep(manual.cookie, 'preview');
    expect(manualPreviewStep.status).toBe(200);

    const manualPreview = await preview(manual.cookie);
    expect(manualPreview.status).toBe(200);
    expect(manualPreview.body.data.requiredMissing).toEqual([]);
    expect(manualPreview.body.data.preview.deck).toBeNull();
    expect(manualPreview.body.data.preview.logoUrl).toBeNull();
    expect(manualPreview.body.data.preview.traction).toBeNull();
    expect(manualPreview.body.data.preview.stage).toBe('idea');

    const manualPublish = await publish(manual.cookie);
    expect(manualPublish.status).toBe(201);

    const manualStartup = manualPublish.body.data.startup;
    const manualSlug = manualStartup.slug;
    expect(manualSlug).toBe('apex-ai-3');
    expect(manualStartup.deck).toBeNull();
    expect(manualStartup.logo).toBeNull();

    const manualPublic = await api().get(`/api/startups/${manualSlug}`, {
      headers: { cookie: investor.cookie },
    });
    expect(manualPublic.status).toBe(200);
    expect(manualPublic.body.data.startup.deck).toBeNull();
    expect(manualPublic.body.data.startup.logoUrl).toBeNull();
    expect(manualPublic.body.data.startup.traction).toBeNull();
    expect(manualPublic.body.data.startup.networkSignals).not.toBeNull();

    const manualDeckPath = await api().get(
      `/api/startups/${manualSlug}/deck`,
      { headers: { cookie: investor.cookie } }
    );
    expect(manualDeckPath.status).toBe(404);
    expect(manualDeckPath.body.error.code).toBe('NOT_FOUND');
  });
});
