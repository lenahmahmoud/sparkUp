import { describe, expect, it } from 'vitest';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';

async function startMe(cookie) { return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } }); }
async function patchProfile(cookie, body) { return api().patch('/api/investors/me/profile', body, { headers: { cookie } }); }
async function putStep(cookie, step) { return api().put('/api/investors/me/setup/step', { step }, { headers: { cookie } }); }
async function getMe(cookie) { return api().get('/api/investors/me', { headers: { cookie } }); }

const COMPLETE_ANGEL = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['pre_seed', 'seed'], sectors: ['ai_ml', 'fintech', 'saas', 'healthtech'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

async function makeReviewReady(cookie, profile = COMPLETE_ANGEL) {
  await startMe(cookie);
  await patchProfile(cookie, profile);
  for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
    const r = await putStep(cookie, step);
    if (r.status !== 200) throw new Error(`step ${step} failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
}

describe('Phase 5 - preview/publish/confirmation/visibility', () => {
  it('preview returns public view shape and requiredMissing; draft has null slug/publishedAt, isOwner true, networkSignals null', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Preview User' });
    await startMe(cookie);

    const res = await api().get('/api/investors/me/preview', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.body.data.preview.slug).toBeNull();
    expect(res.body.data.preview.publishedAt).toBeNull();
    expect(res.body.data.preview.isOwner).toBe(true);
    expect(res.body.data.preview.networkSignals).toBeNull();
    expect(Array.isArray(res.body.data.requiredMissing)).toBe(true);
    expect(res.body.data.requiredMissing.length).toBeGreaterThan(0);
  });

  it('publish enforces step/required/consent and succeeds', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'David Chen' });
    await startMe(cookie);

    const wrongStep = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });
    expect(wrongStep.status).toBe(409);
    expect(wrongStep.body.error.code).toBe('INVALID_STEP_TRANSITION');

    await patchProfile(cookie, COMPLETE_ANGEL);
    // move to review
    for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
      await putStep(cookie, step);
    }

    const noBody = await api().post('/api/investors/me/publish', undefined, { headers: { cookie } });
    expect(noBody.status).toBe(422);
    expect(noBody.body.error.code).toBe('CONSENT_REQUIRED');

    const noConsent = await api().post('/api/investors/me/publish', {}, { headers: { cookie } });
    expect(noConsent.status).toBe(422);
    expect(noConsent.body.error.code).toBe('CONSENT_REQUIRED');

    const falseConsent = await api().post('/api/investors/me/publish', { consent: false }, { headers: { cookie } });
    expect(falseConsent.status).toBe(422);
    expect(falseConsent.body.error.code).toBe('CONSENT_REQUIRED');

    const badConsent = await api().post('/api/investors/me/publish', { consent: 'yes' }, { headers: { cookie } });
    expect(badConsent.status).toBe(422);
    expect(badConsent.body.error.code).toBe('VALIDATION_ERROR');

    const extraKey = await api().post('/api/investors/me/publish', { consent: true, extra: 1 }, { headers: { cookie } });
    expect(extraKey.status).toBe(422);
    expect(extraKey.body.error.code).toBe('VALIDATION_ERROR');

    const okRes = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });
    expect(okRes.status).toBe(201);
    expect(okRes.body.data.investor.status).toBe('published');
    expect(okRes.body.data.investor.slug).toBe('david-chen');
    expect(okRes.body.data.investor.setup.currentStep).toBe('published');

    const second = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });
    expect(second.status).toBe(200);
    expect(second.body.data.investor.slug).toBe('david-chen');
  });

  it('publish missing required returns PROFILE_INCOMPLETE with step-bearing keys', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Missing User' });
    await startMe(cookie);
    // force to review by seeding state directly (avoid step gating) - not needed; easier to seed
    // actually easier: create valid then clear a required field while draft at overview by using direct db? no.
    // Simpler: make review-ready then unpublish is impossible; so test on another user by getting to review but missing a field via direct seed.
    const { cookie: c2, user: user2 } = await authedUser({ role: 'investor', fullName: 'Missing Two' });
    await startMe(c2);
    await patchProfile(c2, { identity: { classification: 'angel', location: 'Cairo' }, ticket: { minCheckUsd: 1, maxCheckUsd: 2 }, preferences: { stages: ['seed'], sectors: ['fintech'] }, geographic: { scope: 'global' }, track: { noPreviousInvestments: true } });
    for (const step of ['ticket','preferences','geographic','investments','links','review']) await putStep(c2, step);
    // now clear required field
    const { default: Investor } = await import('../../src/models/Investor.model.js');
    await Investor.collection.updateOne({ ownerId: user2._id }, { $set: { 'profile.identity.location': null } });
    const res = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: c2 } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(res.body.error.details.missing.some((m) => m.key === 'identity.location' && m.step === 'overview')).toBe(true);
  });

  it('parallel publishes produce one slug and no error', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Race Publish' });
    await makeReviewReady(cookie);
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } })
    ));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const slugs = new Set(results.map((r) => r.body.data.investor.slug));
    expect(slugs.size).toBe(1);
  });

  it('slug collision, org uses firmName, arabic fallback, rename keeps slug', async () => {
    const a = await authedUser({ role: 'investor', fullName: 'David Chen' });
    await makeReviewReady(a.cookie);
    const ra = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: a.cookie } });
    expect(ra.body.data.investor.slug).toBe('david-chen');

    const b = await authedUser({ role: 'investor', fullName: 'David Chen' });
    await makeReviewReady(b.cookie);
    const rb = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: b.cookie } });
    expect(rb.body.data.investor.slug).toBe('david-chen-2');

    const ar = await authedUser({ role: 'investor', fullName: 'محمد' });
    await makeReviewReady(ar.cookie);
    const rar = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: ar.cookie } });
    expect(rar.body.data.investor.slug).toBe('investor');

    const org = await authedUser({ role: 'investor', fullName: 'Rep Person' });
    await startMe(org.cookie);
    await patchProfile(org.cookie, {
      identity: { classification: 'vc_firm', location: 'Cairo' },
      organization: { firmName: 'Acme Capital', representativeTitle: 'Partner' },
      ticket: { minCheckUsd: 1000, maxCheckUsd: 2000 },
      preferences: { stages: ['seed'], sectors: ['fintech'] },
      geographic: { scope: 'global' },
      links: { companyWebsiteUrl: 'https://acme.example.com' },
      track: { noPreviousInvestments: true },
    });
    for (const step of ['ticket','preferences','geographic','investments','links','review']) await putStep(org.cookie, step);
    const orgRes = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: org.cookie } });
    expect(orgRes.body.data.investor.slug).toBe('acme-capital');

    // rename after publish keeps slug
    await patchProfile(org.cookie, { organization: { firmName: 'New Name Capital' } });
    const me = await getMe(org.cookie);
    expect(me.body.data.investor.slug).toBe('acme-capital');
  });

  it('after publish: step blocked, patch works, clearing required fails, investments still work', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Post Publish' });
    await makeReviewReady(cookie);
    await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });

    const step = await putStep(cookie, 'review');
    expect(step.status).toBe(409);
    expect(step.body.error.code).toBe('INVESTOR_PUBLISHED');

    const patch = await patchProfile(cookie, { identity: { bio: 'Hello' } });
    expect(patch.status).toBe(200);

    const bad = await patchProfile(cookie, { identity: { location: null } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('PROFILE_INCOMPLETE');

    const inv = await api().post('/api/investors/me/investments', {
      companyName: 'Post Pub Co', stage: 'seed', investedYear: new Date().getUTCFullYear() - 1, sectors: ['fintech']
    }, { headers: { cookie } });
    expect(inv.status).toBe(201);
  });

  it('confirmation and visibility behavior', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Confirm User' });
    await makeReviewReady(cookie);

    const draftConf = await api().get('/api/investors/me/confirmation', { headers: { cookie } });
    expect(draftConf.status).toBe(409);
    expect(draftConf.body.error.code).toBe('INVESTOR_NOT_PUBLISHED');

    const pub = await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });
    expect(pub.status).toBe(201);

    const conf = await api().get('/api/investors/me/confirmation', { headers: { cookie } });
    expect(conf.status).toBe(200);
    const c = conf.body.data.confirmation;
    expect(c.displayName).toBe('Confirm User');
    expect(c.slug).toBe('confirm-user');
    expect(c.publicPath).toBe('/investor/confirm-user');
    expect(c.publicUrl).toBe('http://localhost:5173/investor/confirm-user');
    expect(c.summary.currency).toBe('USD');
    expect(c.summary.minCheckUsd).toBe(25000);
    expect(c.summary.maxCheckUsd).toBe(100000);
    expect(c.summary.stageLabels).toEqual(['Pre-Seed', 'Seed']);
    expect(c.summary.sectorLabels).toEqual(['AI & Machine Learning', 'FinTech', 'SaaS']);
    expect(c.matching.dealflowActive).toBe(true);
    expect(typeof c.matching.matchedStartupsCount).toBe('number');
    expect(c.matching.source).toBe('mock');

    const conf2 = await api().get('/api/investors/me/confirmation', { headers: { cookie } });
    expect(conf2.body.data.confirmation.matching.matchedStartupsCount).toBe(c.matching.matchedStartupsCount);

    // visibility
    const { cookie: entCookie } = await authedUser({ role: 'entrepreneur' });
    const publicBefore = await api().get('/api/investors/confirm-user', { headers: { cookie: entCookie } });
    expect(publicBefore.status).toBe(200);

    const off = await api().patch('/api/investors/me/visibility', { discoverable: false }, { headers: { cookie } });
    expect(off.status).toBe(200);
    expect(off.body.data.investor.matching.dealflowActive).toBe(false);
    expect(off.body.data.investor.matching.matchedStartupsCount).toBe(0);

    const publicOff = await api().get('/api/investors/confirm-user', { headers: { cookie: entCookie } });
    expect(publicOff.status).toBe(404);
    const ownerStillSees = await api().get('/api/investors/confirm-user', { headers: { cookie } });
    expect(ownerStillSees.status).toBe(200);

    const offAgain = await api().patch('/api/investors/me/visibility', { discoverable: false }, { headers: { cookie } });
    expect(offAgain.status).toBe(200);

    const on = await api().patch('/api/investors/me/visibility', { discoverable: true }, { headers: { cookie } });
    expect(on.status).toBe(200);
    expect(on.body.data.investor.matching.dealflowActive).toBe(true);
  });

  it('visibility toggle draft -> 409', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Draft Vis' });
    await startMe(cookie);
    const res = await api().patch('/api/investors/me/visibility', { discoverable: false }, { headers: { cookie } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVESTOR_NOT_PUBLISHED');
  });
});
