import { describe, expect, it } from 'vitest';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';

async function startMe(cookie) { return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } }); }
async function patchProfile(cookie, body) { return api().patch('/api/investors/me/profile', body, { headers: { cookie } }); }
async function putStep(cookie, step) { return api().put('/api/investors/me/setup/step', { step }, { headers: { cookie } }); }

const COMPLETE_ANGEL = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['pre_seed', 'seed'], sectors: ['ai_ml', 'fintech'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

describe('Phase 5 - public view safety', () => {
  it('public view never contains forbidden fields', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Safe Owner' });
    await startMe(owner.cookie);
    await patchProfile(owner.cookie, COMPLETE_ANGEL);
    for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) await putStep(owner.cookie, step);
    await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie: owner.cookie } });

    const other = await authedUser({ role: 'entrepreneur', fullName: 'Viewer' });
    const res = await api().get('/api/investors/safe-owner', { headers: { cookie: other.cookie } });
    expect(res.status).toBe(200);
    const v = res.body.data.investor;
    const json = JSON.stringify(v);
    for (const forbidden of ['ownerId','email','consentAcceptedAt','revision','"setup"','"discoverable"','fastTrackEligible','"readiness"','requiredMissing']) {
      expect(json).not.toContain(forbidden);
    }
    expect(v.networkSignals).toBeTruthy();
    expect(v.isOwner).toBe(false);
  });
});
