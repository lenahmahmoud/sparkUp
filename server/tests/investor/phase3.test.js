import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';
import Investor from '../../src/models/Investor.model.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function startMe(cookie) {
  return api().post('/api/investors/me/setup/start', {}, { headers: { cookie } });
}
async function getMe(cookie) {
  return api().get('/api/investors/me', { headers: { cookie } });
}
async function addInv(cookie, body) {
  return api().post('/api/investors/me/investments', body, { headers: { cookie } });
}
async function putInv(cookie, id, body) {
  return api().put(`/api/investors/me/investments/${id}`, body, { headers: { cookie } });
}
async function delInv(cookie, id) {
  return api().delete(`/api/investors/me/investments/${id}`, {}, { headers: { cookie } });
}

function minimalInvestment(overrides = {}) {
  const year = new Date().getUTCFullYear() - 1;
  return {
    companyName: 'Acme Co',
    stage: 'seed',
    investedYear: year,
    sectors: ['FinTech'],
    ...overrides,
  };
}

describe('Phase 3 - investor previous investments', () => {
  it('requires auth and investor role', async () => {
    expect((await api().post('/api/investors/me/investments', minimalInvestment())).status).toBe(401);
    const { cookie: ent } = await authedUser({ role: 'entrepreneur' });
    expect((await addInv(ent, minimalInvestment())).status).toBe(403);
    const { cookie: dev } = await authedUser({ role: 'technical' });
    expect((await addInv(dev, minimalInvestment())).status).toBe(403);
  });

  it('adds minimal investment with defaults and exposes it in GET /me', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const res = await addInv(cookie, minimalInvestment());
    expect(res.status).toBe(201);
    expect(res.body.data.investmentId).toMatch(UUID_RE);

    const inv = res.body.data.investor.investments[0];
    expect(inv.id).toBe(res.body.data.investmentId);
    expect(inv.companyName).toBe('Acme Co');
    expect(inv.status).toBe('active');
    expect(inv.roles).toEqual([]);
    expect(inv.description).toBeNull();
    expect(inv.websiteUrl).toBeNull();
    expect(inv.statusNote).toBeNull();
    expect(typeof inv.createdAt).toBe('string');

    const me = await getMe(cookie);
    expect(me.body.data.investor.trackRecord).toEqual({ count: 1, exits: 0, fastTrackEligible: false });
    expect(me.body.data.investor.investments).toHaveLength(1);
  });

  it('adds second investment makes fastTrackEligible true; full body stored exactly', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 2;
    await addInv(cookie, minimalInvestment({ companyName: 'One', investedYear: year }));
    const full = {
      companyName: 'PulseMetrics AI',
      websiteUrl: 'https://pulse.example.com',
      stage: 'series_a',
      investedYear: year + 1,
      sectors: ['B2B SaaS', 'FinTech'],
      description: 'Analytics platform',
      roles: ['angel', 'follow_on_participant'],
      status: 'upround',
      statusNote: 'Series A',
    };
    const res = await addInv(cookie, full);
    expect(res.status).toBe(201);
    const inv = res.body.data.investor.investments.find((x) => x.companyName === 'PulseMetrics AI');
    expect(inv).toMatchObject(full);
    expect(inv.id).toMatch(UUID_RE);
    expect(res.body.data.investor.trackRecord.fastTrackEligible).toBe(true);
  });

  it('add clears noPreviousInvestments when it was true', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    await api().patch('/api/investors/me/profile', { track: { noPreviousInvestments: true } }, { headers: { cookie } });
    const res = await addInv(cookie, minimalInvestment());
    expect(res.status).toBe(201);
    expect(res.body.data.investor.profile.track.noPreviousInvestments).toBe(false);
  });

  it('validates investment bodies (years relative to now)', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const currentYear = new Date().getUTCFullYear();
    const bads = [
      { ...minimalInvestment(), investedYear: currentYear + 1 },
      { ...minimalInvestment(), investedYear: 1989 },
      { ...minimalInvestment(), stage: 'launched' },
      { ...minimalInvestment(), sectors: [] },
      { ...minimalInvestment(), sectors: ['a', 'b', 'c', 'd'] },
      { ...minimalInvestment(), companyName: 'A' },
      { ...minimalInvestment(), extra: 'nope' },
      { ...minimalInvestment(), websiteUrl: 'ftp://x.com' },
      { ...minimalInvestment(), roles: ['boss'] },
      { ...minimalInvestment(), roles: ['angel', 'angel'] },
    ];
    for (const body of bads) {
      const res = await addInv(cookie, body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects duplicates (case/space-insensitive, same year) and allows same name other year', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 1;
    const first = await addInv(cookie, minimalInvestment({ companyName: 'Acme   Labs', investedYear: year }));
    expect(first.status).toBe(201);

    const dup = await addInv(cookie, minimalInvestment({ companyName: '  acme labs ', investedYear: year }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVESTMENT_DUPLICATE');
    expect(dup.body.error.details.investmentId).toBe(first.body.data.investmentId);

    const otherYear = await addInv(cookie, minimalInvestment({ companyName: 'Acme Labs', investedYear: year - 1 }));
    expect(otherYear.status).toBe(201);
  });

  it('enforces 50 max investments', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 1;
    const items = Array.from({ length: 50 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      companyName: `Company ${i}`,
      websiteUrl: null,
      stage: 'seed',
      investedYear: year,
      sectors: ['fintech'],
      description: null,
      roles: [],
      status: 'active',
      statusNote: null,
      createdAt: new Date().toISOString(),
    }));
    await Investor.collection.updateOne({ ownerId: user._id }, { $set: { investments: items } });

    const res = await addInv(cookie, minimalInvestment({ companyName: 'Company 51' }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVESTMENT_LIMIT_REACHED');
  });

  it('PUT replaces fields, keeps id/createdAt; validates id and duplicates; omitted optional reset to defaults', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 2;
    const created = await addInv(cookie, {
      companyName: 'Old',
      websiteUrl: 'https://old.example.com',
      stage: 'seed',
      investedYear: year,
      sectors: ['fintech'],
      description: 'old',
      roles: ['angel'],
      status: 'active',
      statusNote: 'note',
    });
    const id = created.body.data.investmentId;
    const createdAt = created.body.data.investor.investments[0].createdAt;

    const put = await putInv(cookie, id, { companyName: 'New', stage: 'mvp', investedYear: year, sectors: ['saas'] });
    expect(put.status).toBe(200);
    const inv = put.body.data.investor.investments.find((x) => x.id === id);
    expect(inv.companyName).toBe('New');
    expect(inv.stage).toBe('mvp');
    expect(inv.websiteUrl).toBeNull();
    expect(inv.description).toBeNull();
    expect(inv.roles).toEqual([]);
    expect(inv.statusNote).toBeNull();
    expect(inv.id).toBe(id);
    expect(inv.createdAt).toBe(createdAt);

    expect((await putInv(cookie, 'not-a-uuid', minimalInvestment())).status).toBe(404);
    expect((await putInv(cookie, '00000000-0000-4000-8000-000000000000', minimalInvestment())).status).toBe(404);

    // duplicate with another item
    await addInv(cookie, minimalInvestment({ companyName: 'Other', investedYear: year - 1 }));
    const dup = await putInv(cookie, id, { companyName: 'Other', stage: 'seed', investedYear: year - 1, sectors: ['fintech'] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVESTMENT_DUPLICATE');
  });

  it('DELETE removes item, second delete 404, keeps order of others', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 1;
    const ra = await addInv(cookie, minimalInvestment({ companyName: 'Alpha', investedYear: year }));
    const rb = await addInv(cookie, minimalInvestment({ companyName: 'Beta', investedYear: year - 1 }));
    const rc = await addInv(cookie, minimalInvestment({ companyName: 'Gamma', investedYear: year - 2 }));
    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    expect(rc.status).toBe(201);
    const a = ra.body.data.investmentId;
    const b = rb.body.data.investmentId;
    const c = rc.body.data.investmentId;

    const del = await delInv(cookie, b);
    expect(del.status).toBe(200);
    expect(del.body.data.investor.investments.map((x) => x.id)).toEqual([a, c]);

    const again = await delInv(cookie, b);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('INVESTMENT_NOT_FOUND');
  });

  it('exits count and ordering by year desc (ties keep insertion order)', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const y = new Date().getUTCFullYear();
    const a = await addInv(cookie, minimalInvestment({ companyName: 'Older', investedYear: y - 3, status: 'exited' }));
    const b = await addInv(cookie, minimalInvestment({ companyName: 'Newer', investedYear: y - 1, status: 'active' }));
    const c = await addInv(cookie, minimalInvestment({ companyName: 'Tie1', investedYear: y - 2, status: 'exited' }));
    const d = await addInv(cookie, minimalInvestment({ companyName: 'Tie2', investedYear: y - 2, status: 'active' }));
    expect(a.status).toBe(201); expect(b.status).toBe(201); expect(c.status).toBe(201); expect(d.status).toBe(201);

    const me = await getMe(cookie);
    const ids = me.body.data.investor.investments.map((x) => x.companyName);
    expect(ids).toEqual(['Newer', 'Tie1', 'Tie2', 'Older']);
    expect(me.body.data.investor.trackRecord.exits).toBe(2);
  });

  it('10 parallel POSTs of different companies all persist', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const year = new Date().getUTCFullYear() - 1;
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => addInv(cookie, minimalInvestment({ companyName: `P${i}`, investedYear: year })))
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const me = await getMe(cookie);
    expect(me.body.data.investor.investments).toHaveLength(10);
  });

  it('another investor cannot affect someone elses investment id (not found in own doc)', async () => {
    const a = await authedUser({ role: 'investor' });
    const b = await authedUser({ role: 'investor' });
    await startMe(a.cookie);
    await startMe(b.cookie);
    const created = await addInv(a.cookie, minimalInvestment({ companyName: 'Secret' }));
    const id = created.body.data.investmentId;

    const res = await delInv(b.cookie, id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('INVESTMENT_NOT_FOUND');
    expect((await getMe(a.cookie)).body.data.investor.investments).toHaveLength(1);
  });

  it('works after publish and updates readiness/trackRecord', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    // publish is Phase 4; simulate published state directly
    await Investor.collection.updateOne({ ownerId: user._id }, { $set: { status: 'published', slug: 'test-investor' } });
    const res = await addInv(cookie, minimalInvestment());
    expect(res.status).toBe(201);
    expect(res.body.data.investor.status).toBe('published');
    expect(res.body.data.investor.trackRecord.count).toBe(1);
  });
});
