import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';
import Investor from '../../src/models/Investor.model.js';

async function startMe(cookie) {
  return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } });
}
async function getMe(cookie) {
  return api().get('/api/investors/me', { headers: { cookie } });
}
async function putStep(cookie, step) {
  return api().put('/api/investors/me/setup/step', { step }, { headers: { cookie } });
}
async function patchProfile(cookie, body) {
  return api().patch('/api/investors/me/profile', body, { headers: { cookie } });
}

const FULL_ANGEL_PROFILE = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['seed'], sectors: ['fintech'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

describe('Phase 2 - investor draft/profile/steps', () => {
  it('requires auth and investor role', async () => {
    const noAuth = await api().get('/api/investors/me');
    expect(noAuth.status).toBe(401);

    const { cookie: entCookie } = await authedUser({ role: 'entrepreneur' });
    expect((await getMe(entCookie)).status).toBe(403);

    const { cookie: devCookie } = await authedUser({ role: 'technical' });
    expect((await getMe(devCookie)).status).toBe(403);

    const { cookie: invCookie } = await authedUser({ role: 'investor', emailVerified: false });
    // unverified investor blocked by existing auth rules
    const res = await getMe(invCookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('GET before start returns null; start is idempotent and returns 201 then 200', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    const before = await getMe(cookie);
    expect(before.status).toBe(200);
    expect(before.body.data.investor).toBeNull();

    const first = await startMe(cookie);
    expect(first.status).toBe(201);
    expect(first.body.data.investor.setup.currentStep).toBe('overview');

    const second = await startMe(cookie);
    expect(second.status).toBe(200);
    expect(second.body.data.investor.id).toBe(first.body.data.investor.id);
  });

  it('20 parallel starts create exactly one document', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    const results = await Promise.all(Array.from({ length: 20 }, () => startMe(cookie)));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const count = await Investor.countDocuments({ ownerId: user._id });
    expect(count).toBe(1);
  });

  it('a second investor never sees or changes the first ones data', async () => {
    const a = await authedUser({ role: 'investor', fullName: 'Investor A' });
    const b = await authedUser({ role: 'investor', fullName: 'Investor B' });
    await startMe(a.cookie);
    await patchProfile(a.cookie, { identity: { location: 'Cairo' } });

    const bMe = await startMe(b.cookie);
    expect(bMe.body.data.investor.profile.identity.location).toBeNull();
    expect((await getMe(a.cookie)).body.data.investor.profile.identity.location).toBe('Cairo');
  });

  it('brand-new investor serializes to the exact A15.1 key set', async () => {
    const { cookie, user } = await authedUser({ role: 'investor', fullName: 'A15 Investor' });
    const res = await startMe(cookie);
    const inv = res.body.data.investor;

    expect(Object.keys(inv).sort()).toEqual([
      'account','createdAt','derived','discoverable','id','investments','matching','profile','publicPath',
      'publishedAt','readiness','requiredMissing','revision','setup','slug','status','trackRecord','updatedAt'
    ].sort());
    expect(Object.keys(inv.setup).sort()).toEqual(['currentStep','furthestStep','furthestStepNumber','lastSavedAt','stepNumber'].sort());
    expect(inv.publicPath).toBeNull();
    expect(inv.setup.furthestStepNumber).toBe(1);
    expect(Object.keys(inv.derived).sort()).toEqual(['classificationLabel','countries','orgSectionActive','sectorLabels','stageLabels','sweetSpotUsd'].sort());
    expect(Object.keys(inv.account).sort()).toEqual(['fullName']);
    expect(inv.account.fullName).toBe('A15 Investor');
    expect(inv.ownerId).toBeUndefined();
    expect(inv.__v).toBeUndefined();
    expect(inv.consentAcceptedAt).toBeUndefined();
    expect(inv.matching).toBeNull();
    expect(inv.status).toBe('draft');
    expect(inv.discoverable).toBe(true);
    expect(inv.setup.currentStep).toBe('overview');
    expect(inv.setup.furthestStep).toBe('overview');
    expect(inv.setup.stepNumber).toBe(1);
    expect(inv.profile.ticket.currency).toBe('USD');
    expect(inv.investments).toEqual([]);
    expect(inv.trackRecord).toEqual({ count: 0, exits: 0, fastTrackEligible: false });
  });

  it('step forward is blocked by required fields and then allowed after patch', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const blocked = await putStep(cookie, 'ticket');
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('PROFILE_INCOMPLETE');
    const keys = blocked.body.error.details.missing.map((m) => m.key);
    expect(keys).toEqual(['identity.classification', 'identity.location']);
    expect((await getMe(cookie)).body.data.investor.setup.currentStep).toBe('overview');

    await patchProfile(cookie, { identity: { classification: 'angel', location: 'Cairo' } });
    const okStep = await putStep(cookie, 'ticket');
    expect(okStep.status).toBe(200);
    expect(okStep.body.data.investor.setup.currentStep).toBe('ticket');
  });

  it('step skipping is rejected, backwards is always allowed, furthest remembers progress', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    await patchProfile(cookie, FULL_ANGEL_PROFILE);

    const skip = await putStep(cookie, 'geographic');
    expect(skip.status).toBe(409);
    expect(skip.body.error.code).toBe('INVALID_STEP_TRANSITION');

    // walk forward to review
    for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
      const r = await putStep(cookie, step);
      expect(r.status).toBe(200);
    }
    expect((await getMe(cookie)).body.data.investor.setup.furthestStep).toBe('review');

    // backwards always 200
    const back = await putStep(cookie, 'overview');
    expect(back.status).toBe(200);
    expect(back.body.data.investor.setup.currentStep).toBe('overview');

    // jump back to ticket then forward to preferences works (validated) and review works again
    await putStep(cookie, 'ticket');
    const toPref = await putStep(cookie, 'preferences');
    expect(toPref.status).toBe(200);
    const toReview = await putStep(cookie, 'review');
    expect(toReview.status).toBe(200);
  });

  it('step validation edge cases', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const publishedStep = await putStep(cookie, 'published');
    expect(publishedStep.status).toBe(422);

    const same = await putStep(cookie, 'overview');
    expect(same.status).toBe(200);

    // vc_firm cannot reach review until companyWebsiteUrl etc. are filled
    const { cookie: vcCookie } = await authedUser({ role: 'investor' });
    await startMe(vcCookie);
    await patchProfile(vcCookie, {
      identity: { classification: 'vc_firm', location: 'Cairo' },
      ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
      preferences: { stages: ['seed'], sectors: ['fintech'] },
      geographic: { scope: 'global' },
      organization: { firmName: 'Acme VC', representativeTitle: 'Partner' },
      links: { companyWebsiteUrl: null },
      track: { noPreviousInvestments: true },
    });
    for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links']) {
      expect((await putStep(vcCookie, step)).status).toBe(200);
    }
    const toReview = await putStep(vcCookie, 'review');
    expect(toReview.status).toBe(422);
    expect(toReview.body.error.code).toBe('PROFILE_INCOMPLETE');
    const missingKeys = toReview.body.error.details.missing.map((m) => m.key);
    expect(missingKeys).toContain('links.companyWebsiteUrl');

    // same-step no-op on invalid profile: create a fresh investor with invalid state seeded
    const { cookie: badCookie, user: badUser } = await authedUser({ role: 'investor' });
    await startMe(badCookie);
    await Investor.collection.updateOne(
      { ownerId: badUser._id },
      { $set: { 'profile.ticket.minCheckUsd': 50000, 'profile.ticket.maxCheckUsd': 25000 } }
    );
    const sameOnInvalid = await putStep(badCookie, 'overview');
    expect(sameOnInvalid.status).toBe(200);
  });

  it('cross-field ticket validation is enforced (seeded invalid state)', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    // Seed an otherwise-complete-for-overview profile but with an invalid cross-field range.
    // A PATCH can never create this state, so seed directly.
    await Investor.collection.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.identity.classification': 'angel',
          'profile.identity.location': 'Cairo',
          'profile.ticket.minCheckUsd': 50000,
          'profile.ticket.maxCheckUsd': 25000,
        },
      }
    );
    const res = await putStep(cookie, 'ticket');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields['ticket.maxCheckUsd']).toBeTruthy();

    // PATCH of ONLY minCheckUsd above the stored max -> 422 VALIDATION_ERROR ticket.maxCheckUsd
    await Investor.collection.updateOne(
      { ownerId: user._id },
      { $set: { 'profile.ticket.minCheckUsd': 1000, 'profile.ticket.maxCheckUsd': 2000 } }
    );
    const badPatch = await patchProfile(cookie, { ticket: { minCheckUsd: 5000 } });
    expect(badPatch.status).toBe(422);
    expect(badPatch.body.error.code).toBe('VALIDATION_ERROR');
    expect(badPatch.body.error.details.fields['ticket.maxCheckUsd']).toBeTruthy();
  });

  it('PATCH sets/clears values, rejects unknown keys, no-op does not bump revision, revision bumps on effective write', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const before = (await getMe(cookie)).body.data.investor;

    const p1 = await patchProfile(cookie, { identity: { location: 'Cairo' } });
    expect(p1.status).toBe(200);
    expect(p1.body.data.investor.profile.identity.location).toBe('Cairo');
    expect(p1.body.data.investor.revision).toBe(before.revision + 1);

    const noOp = await patchProfile(cookie, { identity: { location: 'Cairo' } });
    expect(noOp.status).toBe(200);
    expect(noOp.body.data.investor.revision).toBe(p1.body.data.investor.revision);

    const cleared = await patchProfile(cookie, { identity: { location: null } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.investor.profile.identity.location).toBeNull();

    const unknown = await patchProfile(cookie, { identity: { nope: 'x' } });
    expect(unknown.status).toBe(422);
  });

  it('PATCH enforces investment conflict and country code validation', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    // seed an investment directly (Phase 3 will add endpoints)
    await Investor.collection.updateOne(
      { ownerId: user._id },
      { $set: { investments: [{ companyName: 'Acme', stage: 'seed', investedYear: 2024, sectors: ['fintech'], roles: [], status: 'active', description: null, websiteUrl: null, statusNote: null }] } }
    );

    const conflict = await patchProfile(cookie, { track: { noPreviousInvestments: true } });
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe('VALIDATION_ERROR');
    expect(conflict.body.error.details.fields['track.noPreviousInvestments']).toBeTruthy();

    const badCountry = await patchProfile(cookie, { geographic: { countries: ['XX'] } });
    expect(badCountry.status).toBe(422);
    const msg = JSON.stringify(badCountry.body.error.details);
    expect(msg).toContain('geographic.countries');
  });

  it('two parallel PATCHes of different fields both persist', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const [a, b] = await Promise.all([
      patchProfile(cookie, { identity: { location: 'Cairo' } }),
      patchProfile(cookie, { identity: { professionalTitle: 'Angel' } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 200]);
    const inv = (await getMe(cookie)).body.data.investor;
    expect(inv.profile.identity.location).toBe('Cairo');
    expect(inv.profile.identity.professionalTitle).toBe('Angel');
  });

  it('PATCH body > 10kb returns existing body-limit response', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const big = 'a'.repeat(11 * 1024);
    const res = await patchProfile(cookie, { identity: { bio: big } });
    // body limit is hit by parser (413) or schema (422) depending; but global 10kb parser should reject
    expect([413, 422]).toContain(res.status);
    if (res.status === 413) {
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    }
  });

  it('insights returns exact shape and is deterministic; sweetSpotUsd null before min/max set', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const before = await api().get('/api/investors/me/insights', { headers: { cookie } });
    expect(before.status).toBe(200);
    const insights = before.body.data.insights;
    expect(insights.source).toBe('mock');
    expect(insights.ticket.medianCheckUsd).toBe(50000);
    expect(insights.ticket.sweetSpotUsd).toBeNull();
    expect(typeof insights.ticket.activeDealsMatching).toBe('number');
    expect(typeof insights.preferences.upcomingAllocations).toBe('number');
    expect(typeof insights.preferences.compatibilityPercent).toBe('number');
    expect(insights.geographic).toEqual({ globalPipelinePercent: 78, qualifiedDeals: 3420, corridors: 38 });

    await patchProfile(cookie, { ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 } });
    const after = await api().get('/api/investors/me/insights', { headers: { cookie } });
    expect(after.body.data.insights.ticket.sweetSpotUsd).toBe(50000);

    const after2 = await api().get('/api/investors/me/insights', { headers: { cookie } });
    expect(after2.body.data.insights).toEqual(after.body.data.insights);
  });

  it('DB indexes exist (unique ownerId, sparse unique slug)', async () => {
    const indexes = await Investor.collection.indexes();
    const owner = indexes.find((i) => i.key && i.key.ownerId === 1);
    const slug = indexes.find((i) => i.key && i.key.slug === 1);
    expect(owner?.unique).toBe(true);
    expect(slug?.unique).toBe(true);
    expect(slug?.sparse).toBe(true);
  });
});
