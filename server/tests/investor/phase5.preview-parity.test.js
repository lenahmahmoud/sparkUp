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

describe('Phase 5 - preview/public parity', () => {
  it('preview deep-equals public view for same published data except parity keys', async () => {
    const { cookie } = await authedUser({ role: 'investor', fullName: 'Parity User' });
    await startMe(cookie);
    await patchProfile(cookie, COMPLETE_ANGEL);
    for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
      await putStep(cookie, step);
    }
    await api().post('/api/investors/me/publish', { consent: true }, { headers: { cookie } });

    const previewRes = await api().get('/api/investors/me/preview', { headers: { cookie } });
    expect(previewRes.status).toBe(200);
    const preview = previewRes.body.data.preview;

    const pubRes = await api().get('/api/investors/parity-user', { headers: { cookie } });
    expect(pubRes.status).toBe(200);
    const pub = pubRes.body.data.investor;

    // same except slug/publishedAt/isOwner/networkSignals
    expect(preview.slug).toBe('parity-user');
    expect(pub.slug).toBe('parity-user');
    expect(preview.isOwner).toBe(true);
    expect(pub.isOwner).toBe(true); // owner viewing own public profile
    expect(preview.networkSignals).toBeNull();
    expect(pub.networkSignals).toBeNull();

    const normalize = (v) => {
      const copy = structuredClone(v);
      // parity rule allows these to differ in general; for this case slug/publishedAt same, isOwner/networkSignals same
      return copy;
    };
    expect(normalize(preview)).toEqual(normalize(pub));
  });
});
