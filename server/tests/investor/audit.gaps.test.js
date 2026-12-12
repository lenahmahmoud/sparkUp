import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';

async function startMe(cookie) { return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } }); }
async function patchProfile(cookie, body) { return api().patch('/api/investors/me/profile', body, { headers: { cookie } }); }
async function putStep(cookie, step) { return api().put('/api/investors/me/setup/step', { step }, { headers: { cookie } }); }
async function getMe(cookie) { return api().get('/api/investors/me', { headers: { cookie } }); }

const COMPLETE_ANGEL = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['pre_seed', 'seed'], sectors: ['fintech', 'ai_ml'], customSectors: ['FoodTech'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

describe('Audit gap coverage', () => {
  it('PATCH rejects mass assignment and $/dotted keys', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const cases = [
      { status: 'published' },
      { slug: 'x' },
      { investments: [] },
      { revision: 99 },
      { ownerId: 'x' },
      { fullName: 'x' },
      { identity: { classification: { $ne: null } } },
      { 'profile.identity.location': 'x' },
      { identity: { '$bad': 'x' } },
    ];

    for (const body of cases) {
      const res = await patchProfile(cookie, body);
      expect(res.status).toBe(422);
    }
  });

  it('PROFILE_INCOMPLETE details contain both missing and fields', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const res = await putStep(cookie, 'ticket');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(Array.isArray(res.body.error.details.missing)).toBe(true);
    expect(res.body.error.details.missing[0]).toMatchObject({ key: 'identity.classification', step: 'overview' });
    expect(res.body.error.details.fields['identity.classification']).toBeTruthy();
    expect(res.body.error.details.fields['identity.location']).toBeTruthy();
  });

  it('derived stageLabels/sectorLabels follow registry order then custom in saved order', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    await patchProfile(cookie, {
      preferences: {
        stages: ['series_a', 'idea', 'seed'], // out of registry order
        sectors: ['saas', 'ai_ml'], // out of registry order
        customSectors: ['Zeta', 'Alpha'],
      },
    });
    const me = await getMe(cookie);
    const inv = me.body.data.investor;
    expect(inv.derived.stageLabels).toEqual(['Idea', 'Seed', 'Series A']);
    expect(inv.derived.sectorLabels).toEqual(['AI & Machine Learning', 'SaaS', 'Zeta', 'Alpha']);
  });

  it('RATE_LIMITED 429 is reachable for an investor action', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    let last = null;
    // investor-action limit is 120/900s; start consumed 1, loop until limited
    for (let i = 0; i < 130; i++) {
      last = await api().post('/api/investors/me/setup/start', {}, { headers: { cookie } });
      if (last.status === 429) break;
    }
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED');
  });
});
