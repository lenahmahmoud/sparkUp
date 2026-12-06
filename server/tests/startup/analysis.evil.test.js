import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AnalysisJob from '../../src/models/AnalysisJob.js';
import { setNow } from '../../src/utils/clock.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import {
  applyAnalysis,
  clearMockEnv,
  getCurrent,
  setMockEnv,
  startAnalysis,
  uploadDeck,
} from './analysis.helpers.js';

/**
 * A deliberately hostile stand-in for the AI provider. It proves that the
 * capture boundary (sanitizeAiResult) neutralizes anything untrusted before
 * it is stored or applied to a profile.
 */
const state = vi.hoisted(() => ({
  pollResult: { status: 'queued', progress: 0, stages: [] },
  throwPoll: false,
}));

vi.mock('../../src/services/ai/pitchDeckAnalyzer.js', () => ({
  analyzer: {
    async submit() {
      return { providerJobId: 'evil-provider-job' };
    },
    async poll() {
      if (state.throwPoll) throw new Error('provider exploded');
      return state.pollResult;
    },
    async cancel() {
      throw new Error('cancel also exploded');
    },
  },
  getProvider() {
    return {};
  },
  providerName() {
    return 'mock';
  },
}));

const BASE = new Date('2031-04-01T00:00:00.000Z');
const DURATION = 1000;

async function newUserWithDeck() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  const uploaded = await uploadDeck(authed.cookie, 2);
  expect(uploaded.status).toBe(201);
  return authed;
}

beforeEach(() => {
  state.throwPoll = false;
  state.pollResult = { status: 'queued', progress: 0, stages: [] };
  setNow(() => BASE);
  setMockEnv({ scenario: 'normal', durationMs: DURATION });
});

afterEach(() => {
  setNow(null);
  clearMockEnv();
  vi.restoreAllMocks();
});

describe('Phase 4 untrusted provider output', () => {
  it('sanitizes evil keys, bad values and control characters at the boundary', async () => {
    state.pollResult = {
      status: 'completed',
      progress: 100,
      stages: [
        { key: 'reading', label: 'Reading', status: 'done' },
        { key: 'not_a_stage', label: 'Evil', status: 'done' },
      ],
      result: {
        meta: { slideCount: 12, parser: 'Evil Parser' },
        fields: {
          name: { value: 'Evil\u0000Name', sourceRef: 'R'.repeat(300) },
          oneLineDescription: {
            value: 'Line one\nline two',
            sourceRef: 'Slide 2',
          },
          category: { value: 'SaaS' },
          stage: { value: 'not-a-stage' },
          evilField: { value: 'the payload' },
          revenueModel: 'not-an-object',
        },
      },
    };

    const { cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);
    expect(start.status).toBe(202);

    const current = await getCurrent(cookie);
    expect(current.status).toBe(200);
    expect(current.body.data.analysis.status).toBe('completed');

    const job = await AnalysisJob.findById(start.body.data.analysis.id);
    const { accepted, rejected, meta } = job.result;

    expect(Object.keys(accepted).sort()).toEqual([
      'category',
      'name',
      'oneLineDescription',
    ]);
    expect(accepted.name.value).toBe('Evil Name');
    expect(accepted.name.sourceRef).toHaveLength(120);
    expect(rejected).toEqual(
      expect.arrayContaining([
        { key: 'evilField', reason: 'unknown_field' },
        { key: 'stage', reason: 'invalid_value' },
        { key: 'revenueModel', reason: 'bad_entry' },
      ])
    );
    expect(meta).toEqual({ slideCount: 12, parser: 'Evil Parser' });

    // Raw AI output is never stored; only the sanitized contract is kept.
    expect(job.result).not.toHaveProperty('fields');
    expect(job.result.accepted).not.toHaveProperty('evilField');
    expect(job.result.accepted).not.toHaveProperty('stage');

    const applied = await applyAnalysis(
      cookie,
      start.body.data.analysis.id
    );

    expect(applied.status).toBe(200);

    const { profile, fieldMeta } = applied.body.data.startup;
    expect(profile.basics.name).toBe('Evil Name');
    expect(profile.basics.category).toBe('SaaS');
    expect(profile.basics.stage).toBeNull();
    expect(profile.basics).not.toHaveProperty('evilField');
    expect(fieldMeta).not.toHaveProperty('evilField');
    expect(fieldMeta.stage.state).toBe('missing');
  });

  it('does not fail the job when the provider throws while polling', async () => {
    const { cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);
    expect(start.status).toBe(202);

    state.throwPoll = true;

    const stillRunning = await getCurrent(cookie);
    expect(stillRunning.status).toBe(200);
    expect(stillRunning.body.data.analysis.status).toBe('queued');
    expect(stillRunning.body.data.analysis.error).toBeNull();
    expect(
      await AnalysisJob.countDocuments({ active: true })
    ).toBe(1);

    state.throwPoll = false;
    state.pollResult = {
      status: 'completed',
      progress: 100,
      stages: [],
      result: {
        meta: { slideCount: 2, parser: 'Evil Parser' },
        fields: { name: { value: 'Recovered' } },
      },
    };

    const completed = await getCurrent(cookie);
    expect(completed.body.data.analysis.status).toBe('completed');
    expect(
      await AnalysisJob.countDocuments({ active: true })
    ).toBe(0);

    const job = await AnalysisJob.findById(start.body.data.analysis.id);
    expect(job.result.accepted.name.value).toBe('Recovered');
  });
});
