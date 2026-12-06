import { afterEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import AnalysisJob from '../../src/models/AnalysisJob.js';
import Startup from '../../src/models/Startup.js';
import { connectDB } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { sanitizeAiResult } from '../../src/startup/fields.js';
import { updateWithRevision } from '../../src/utils/revisionUpdate.js';
import {
  analyzer,
  getProvider,
  providerName,
} from '../../src/services/ai/pitchDeckAnalyzer.js';
import { buildMockResult } from '../../src/services/ai/mockResult.js';
import {
  mockState,
  stagesForProgress,
} from '../../src/services/ai/mockTimeline.js';

const BASE = new Date('2031-01-01T00:00:00.000Z').getTime();
const DURATION = 12000;

afterEach(() => {
  delete process.env.AI_PITCHDECK_PROVIDER;
  delete process.env.MOCK_AI_SCENARIO;
  delete process.env.MOCK_AI_DURATION_MS;
  delete process.env.AI_JOB_TIMEOUT_MS;
});

describe('Phase 4 mock timeline', () => {
  it('starts queued at elapsed zero', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE,
      durationMs: DURATION,
      scenario: 'normal',
      timeoutMs: 120000,
    });

    expect(state.status).toBe('queued');
    expect(state.progress).toBe(0);
    // The reference implementation marks the first stage active at 0%.
    expect(state.stages.map((stage) => stage.status)).toEqual([
      'active',
      'pending',
      'pending',
      'pending',
    ]);
  });

  it('progresses and reports [done, done, active, pending] at 50%', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE + DURATION / 2,
      durationMs: DURATION,
      scenario: 'normal',
      timeoutMs: 120000,
    });

    expect(state.status).toBe('processing');
    expect(state.progress).toBe(50);
    expect(state.stages.map((stage) => stage.status)).toEqual([
      'done',
      'done',
      'active',
      'pending',
    ]);
  });

  it('completes at the duration with every stage done', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE + DURATION,
      durationMs: DURATION,
      scenario: 'normal',
      timeoutMs: 120000,
    });

    expect(state.status).toBe('completed');
    expect(state.progress).toBe(100);
    expect(state.stages.map((stage) => stage.status)).toEqual([
      'done',
      'done',
      'done',
      'done',
    ]);
  });

  it('makes the slow scenario four times longer', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE + DURATION * 2,
      durationMs: DURATION,
      scenario: 'slow',
      timeoutMs: 120000,
    });

    expect(state.status).toBe('processing');
    expect(state.progress).toBe(50);
  });

  it('fails the fail scenario at 50%', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE + DURATION / 2,
      durationMs: DURATION,
      scenario: 'fail',
      timeoutMs: 120000,
    });

    expect(state.status).toBe('failed');
    expect(state.progress).toBe(50);
    expect(state.error).toEqual({
      code: 'AI_SERVICE_UNAVAILABLE',
      message: 'Mock failure',
    });
  });

  it('checks the timeout before the fail scenario', () => {
    const state = mockState({
      startedAt: BASE,
      now: BASE + 6000,
      durationMs: DURATION,
      scenario: 'fail',
      timeoutMs: 5000,
    });

    expect(state.status).toBe('failed');
    expect(state.error.code).toBe('AI_TIMEOUT');
  });

  it('produces four ordered stages from a progress value', () => {
    const stages = stagesForProgress(75);

    expect(stages.map((stage) => stage.key)).toEqual([
      'reading',
      'extracting_basics',
      'organizing_market',
      'preparing_fields',
    ]);
    expect(stages.map((stage) => stage.status)).toEqual([
      'done',
      'done',
      'done',
      'active',
    ]);
  });
});

describe('Phase 4 mock result', () => {
  it('normal scenario sanitizes to 22 accepted, 1 missing, 1 flagged', () => {
    const result = sanitizeAiResult(
      buildMockResult({ scenario: 'normal', slideCount: 18 })
    );
    const acceptedKeys = Object.keys(result.accepted);
    const missing = acceptedKeys.includes('targetGeography');

    expect(acceptedKeys).toHaveLength(22);
    expect(missing).toBe(false);
    expect(result.accepted.marketSizeSummary.flag).toEqual({
      type: 'needs_review',
      note: 'The deck gives two different market sizes on slides 7 and 9. Please check.',
    });
    expect(result.meta.slideCount).toBe(18);
  });

  it('empty scenario sanitizes to zero accepted fields', () => {
    const result = sanitizeAiResult(buildMockResult({ scenario: 'empty' }));

    expect(Object.keys(result.accepted)).toHaveLength(0);
    expect(result.rejected).toEqual([]);
  });
});

describe('Phase 4 provider selection', () => {
  it('selects the mock provider by default', () => {
    expect(providerName()).toBe('mock');
    expect(getProvider()).toBeTruthy();
  });

  it('selects the HTTP stub at runtime and translates every failure to 503', async () => {
    process.env.AI_PITCHDECK_PROVIDER = 'http';

    expect(providerName()).toBe('http');

    await expect(analyzer.submit({})).rejects.toMatchObject({
      status: 503,
      code: 'AI_SERVICE_UNAVAILABLE',
    });
    await expect(analyzer.poll({})).rejects.toMatchObject({
      status: 503,
      code: 'AI_SERVICE_UNAVAILABLE',
    });
    // The public cancel boundary swallows provider cancellation failures.
    await expect(analyzer.cancel({})).resolves.toBeUndefined();
  });

  it('reads scenario and duration getters at use time', () => {
    process.env.MOCK_AI_SCENARIO = 'empty';
    process.env.MOCK_AI_DURATION_MS = '5';

    expect(env.MOCK_AI_SCENARIO).toBe('empty');
    expect(env.MOCK_AI_DURATION_MS).toBe(5);

    process.env.MOCK_AI_SCENARIO = 'not-a-scenario';
    expect(env.MOCK_AI_SCENARIO).toBe('normal');
  });
});

describe('Phase 4 AnalysisJob model', () => {
  it('creates the lookup and unique partial active indexes', async () => {
    await connectDB();

    const indexes = await AnalysisJob.collection.indexes();
    const lookup = indexes.find(
      (index) =>
        index.key?.startupId === 1 && index.key?.createdAt === -1
    );
    const active = indexes.find(
      (index) =>
        index.unique === true &&
        index.key?.startupId === 1 &&
        Object.keys(index.key).length === 1 &&
        index.partialFilterExpression?.active === true
    );

    expect(lookup).toBeTruthy();
    expect(active).toBeTruthy();
    expect(active.name).toBe('uniq_active_startup');
  });

  it('allows only one active job per startup', async () => {
    const startupId = new mongoose.Types.ObjectId();
    const ownerId = new mongoose.Types.ObjectId();

    await AnalysisJob.create({ startupId, ownerId, active: true });

    await expect(
      AnalysisJob.create({ startupId, ownerId, active: true })
    ).rejects.toMatchObject({ code: 11000 });

    await AnalysisJob.create({ startupId, ownerId, active: false });
    await AnalysisJob.create({ startupId, ownerId, active: false });
  });
});

describe('Phase 4 revision plan filter', () => {
  it('supports a buildFn plan with an extra filter', async () => {
    const startup = await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
    });

    const updated = await updateWithRevision(
      startup._id,
      (id) => Startup.findById(id),
      () => ({
        filter: { status: 'draft' },
        update: { $set: { 'setup.currentStep': 'review' } },
      })
    );

    expect(updated.setup.currentStep).toBe('review');
  });

  it('throws STARTUP_CONFLICT when the plan filter never matches', async () => {
    const startup = await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
    });

    await expect(
      updateWithRevision(
        startup._id,
        (id) => Startup.findById(id),
        () => ({
          filter: { status: 'published' },
          update: { $set: { 'setup.currentStep': 'review' } },
        })
      )
    ).rejects.toMatchObject({ code: 'STARTUP_CONFLICT' });
  });
});
