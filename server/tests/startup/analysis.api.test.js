import { afterEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import AnalysisJob from '../../src/models/AnalysisJob.js';
import Startup from '../../src/models/Startup.js';
import { setNow } from '../../src/utils/clock.js';
import { api } from '../helpers.js';
import { authedUser, patchProfile, skipAi, startSetup } from './phase2.helpers.js';
import { makePdf, uploadRequest } from './files.helpers.js';
import {
  ANALYSIS_URL,
  applyAnalysis,
  cancelAnalysis,
  clearMockEnv,
  getCurrent,
  setMockEnv,
  startAnalysis,
  uploadDeck,
} from './analysis.helpers.js';

const BASE = new Date('2031-03-01T00:00:00.000Z');
const DURATION = 1000;

const at = (offset) => () => new Date(BASE.getTime() + offset);

async function newUserWithDeck({ pageCount = 3 } = {}) {
  const authed = await authedUser();
  await startSetup(authed.cookie);

  const uploaded = await uploadDeck(authed.cookie, pageCount);

  expect(uploaded.status).toBe(201);

  return { ...authed, deck: uploaded.body.data.startup.deck };
}

function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id });
}

function latestJob(startupId) {
  return AnalysisJob.findOne({ startupId }).sort({ createdAt: -1 });
}

afterEach(() => {
  setNow(null);
  clearMockEnv();
  vi.restoreAllMocks();
});

describe('Phase 4 analysis access control', () => {
  it('returns 401 without a session', async () => {
    const calls = [
      api().post(ANALYSIS_URL, {}),
      api().get('/api/startups/me/analysis/current'),
      api().post('/api/startups/me/analysis/cancel', {}),
      api().post(`${ANALYSIS_URL}/${new mongoose.Types.ObjectId()}/apply`, {}),
    ];

    for (const res of await Promise.all(calls)) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
  });

  it('returns 403 for an investor session', async () => {
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await getCurrent(cookie);
    expect(res.status).toBe(403);
  });
});

describe('Phase 4 POST /analysis start', () => {
  it('requires an existing startup', async () => {
    const { cookie } = await authedUser();

    const res = await startAnalysis(cookie);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('requires a deck', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await startAnalysis(cookie);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DECK_REQUIRED');
  });

  it('creates one active job and moves the step to processing', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie, deck } = await newUserWithDeck({ pageCount: 3 });

    const res = await startAnalysis(cookie);

    expect(res.status).toBe(202);
    expect(res.body.success).toBe(true);
    expect(res.body.data.analysis.status).toBe('queued');
    expect(res.body.data.analysis.progress).toBe(0);
    expect(res.body.data.startup.setup.currentStep).toBe('processing');

    const job = await latestJob(res.body.data.startup.id);
    expect(job.status).toBe('queued');
    expect(job.active).toBe(true);
    expect(job.provider).toBe('mock');
    expect(job.providerJobId).toMatch(/^mock-/);
    expect(job.deckFileId).toBe(deck.fileId);
    expect(job.deckPageCount).toBe(3);
    expect(job.startedAt.getTime()).toBe(BASE.getTime());

    expect(await AnalysisJob.countDocuments({ active: true })).toBe(1);
  });

  it('is idempotent for the same deck while a job is active', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();

    const first = await startAnalysis(cookie);
    const second = await startAnalysis(cookie);

    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(second.body.data.analysis.id).toBe(first.body.data.analysis.id);
    expect(await AnalysisJob.countDocuments({ active: true })).toBe(1);
  });

  it('keeps exactly one active job under 20 parallel starts', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user } = await newUserWithDeck();

    const { startAnalysis: controller } = await import(
      '../../src/controllers/startupAnalysis.controller.js'
    );
    const startup = await rawStartup(user);

    const fakeResponse = () => {
      const res = {
        statusCode: 200,
        body: null,
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          this.body = payload;
          return this;
        },
      };
      return res;
    };

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        controller(
          { user: { _id: user._id }, params: {}, body: {} },
          fakeResponse()
        ).catch((error) => error)
      )
    );

    for (const response of responses) {
      expect(response).not.toBeInstanceOf(Error);
      expect([200, 202]).toContain(response.statusCode);
    }

    expect(await AnalysisJob.countDocuments({ active: true })).toBe(1);
    expect(
      await AnalysisJob.countDocuments({ startupId: startup._id })
    ).toBe(1);
  });

  it('does not block a new start behind a never-polled timed-out job', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION, timeoutMs: 120000 });

    const { user, cookie } = await newUserWithDeck();
    const startup = await rawStartup(user);

    const stale = await AnalysisJob.create({
      startupId: startup._id,
      ownerId: user._id,
      active: true,
      status: 'processing',
      provider: 'mock',
      providerJobId: 'mock-stale',
      deckFileId: startup.deck.fileId,
      deckPageCount: startup.deck.pageCount,
      startedAt: new Date(BASE.getTime() - 200000),
      progress: 40,
      stages: [],
    });

    const res = await startAnalysis(cookie);

    expect(res.status).toBe(202);
    expect(res.body.data.analysis.id).not.toBe(String(stale._id));
    expect(await AnalysisJob.countDocuments({ active: true })).toBe(1);

    const refreshed = await AnalysisJob.findById(stale._id);
    expect(refreshed.status).toBe('failed');
    expect(refreshed.active).toBe(false);
    expect(refreshed.error.code).toBe('AI_TIMEOUT');
  });

  it('never returns a job for a deck replaced between read and insert', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie } = await newUserWithDeck();
    const startup = await rawStartup(user);

    const originalFindById = Startup.findById.bind(Startup);
    let calls = 0;

    vi.spyOn(Startup, 'findById').mockImplementation(async (...args) => {
      calls += 1;

      if (calls === 1) {
        await Startup.collection.updateOne(
          { _id: startup._id },
          { $set: { 'deck.fileId': 'replaced-deck-id' } }
        );
      }

      return originalFindById(...args);
    });

    const res = await startAnalysis(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STARTUP_CONFLICT');
    expect(
      await AnalysisJob.countDocuments({
        startupId: startup._id,
        active: true,
      })
    ).toBe(0);
  });
});

describe('Phase 4 GET /analysis/current', () => {
  it('returns null before any job exists', async () => {
    const { cookie } = await newUserWithDeck();

    const res = await getCurrent(cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.analysis).toBeNull();
  });

  it('returns null for a new deck after the old job was for another deck', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    await startAnalysis(cookie);

    await uploadDeck(cookie, 2);

    const res = await getCurrent(cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.analysis).toBeNull();
  });

  it('reports progress then completes with the 22/1/1 summary', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie } = await newUserWithDeck({ pageCount: 4 });
    const start = await startAnalysis(cookie);
    expect(start.status).toBe(202);

    setNow(at(DURATION / 2));
    const midway = await getCurrent(cookie);
    expect(midway.status).toBe(200);
    expect(midway.body.data.analysis.status).toBe('processing');
    expect(midway.body.data.analysis.progress).toBe(50);

    setNow(at(DURATION));
    const done = await getCurrent(cookie);

    expect(done.status).toBe(200);
    expect(done.body.data.analysis.status).toBe('completed');
    expect(done.body.data.analysis.progress).toBe(100);
    expect(done.body.data.analysis.summary).toEqual({
      fieldsExtracted: 22,
      fieldsMissing: 1,
      fieldsFlagged: 1,
      slideCount: 4,
      parser: 'Vision Parser v2.4 (mock)',
    });

    const startup = await rawStartup(user);
    expect(startup.setup.currentStep).toBe('processing');
    // The analysis alone never writes profile values; only apply does.
    expect(startup.profile?.basics?.name ?? null).toBeNull();
    expect(startup.lastAnalysis ?? null).toBeNull();
  });

  it('persists one completed record when two polls finish together', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    await startAnalysis(cookie);

    setNow(at(DURATION));

    const [first, second] = await Promise.all([
      getCurrent(cookie),
      getCurrent(cookie),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.data.analysis.status).toBe('completed');
    expect(second.body.data.analysis.status).toBe('completed');
    expect(
      await AnalysisJob.countDocuments({ status: 'completed' })
    ).toBe(1);
  });

  it('fails with AI_SERVICE_UNAVAILABLE in the fail scenario and allows a retry', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'fail', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    const first = await startAnalysis(cookie);
    expect(first.status).toBe(202);

    setNow(at(DURATION / 2));
    const failed = await getCurrent(cookie);

    expect(failed.body.data.analysis.status).toBe('failed');
    expect(failed.body.data.analysis.error).toEqual({
      code: 'AI_SERVICE_UNAVAILABLE',
      message: 'AI service is unavailable',
    });

    setNow(at(DURATION / 2));
    const retry = await startAnalysis(cookie);
    expect(retry.status).toBe(202);
    expect(retry.body.data.analysis.id).not.toBe(
      first.body.data.analysis.id
    );
    expect(await AnalysisJob.countDocuments({ active: true })).toBe(1);
  });

  it('times out with AI_TIMEOUT and releases the active flag', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION, timeoutMs: 100 });

    const { cookie } = await newUserWithDeck();
    const first = await startAnalysis(cookie);
    expect(first.status).toBe(202);

    setNow(at(500));
    const timedOut = await getCurrent(cookie);

    expect(timedOut.body.data.analysis.status).toBe('failed');
    expect(timedOut.body.data.analysis.error).toEqual({
      code: 'AI_TIMEOUT',
      message: 'Analysis timed out',
    });

    setNow(at(600));
    const retry = await startAnalysis(cookie);
    expect(retry.status).toBe(202);

    const job = await AnalysisJob.findById(first.body.data.analysis.id);
    expect(job.active).toBe(false);
  });

  it('enforces the analysis-poll rate limit', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const statuses = [];

    for (let index = 0; index < 121; index += 1) {
      const res = await getCurrent(cookie);
      statuses.push(res.status);
    }

    expect(statuses[0]).toBe(200);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    expect(statuses[statuses.length - 1]).toBe(429);
  });
});

describe('Phase 4 POST /analysis/cancel', () => {
  it('cancels the active job, returns to upload, and is idempotent', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);

    const cancelled = await cancelAnalysis(cookie);

    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.startup.setup.currentStep).toBe('upload');

    const job = await AnalysisJob.findById(start.body.data.analysis.id);
    expect(job.status).toBe('cancelled');
    expect(job.active).toBe(false);
    expect(job.finishedAt).toBeTruthy();

    const again = await cancelAnalysis(cookie);
    expect(again.status).toBe(200);
    expect(again.body.data.startup.setup.currentStep).toBe('upload');

    const retry = await startAnalysis(cookie);
    expect(retry.status).toBe(202);
    expect(retry.body.data.analysis.id).not.toBe(
      start.body.data.analysis.id
    );

    const startup = await rawStartup(user);
    expect(startup.setup.currentStep).toBe('processing');
  });

  it('lets a failed job return to upload and then skip AI (no dead end)', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'fail', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    await startAnalysis(cookie);

    setNow(at(DURATION / 2));
    const failed = await getCurrent(cookie);
    expect(failed.body.data.analysis.status).toBe('failed');

    const cancelled = await cancelAnalysis(cookie);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.startup.setup.currentStep).toBe('upload');

    const skipped = await skipAi(cookie);
    expect(skipped.status).toBe(200);
    expect(skipped.body.data.startup.setup.currentStep).toBe('review');
  });
});

describe('Phase 4 POST /analysis/:jobId/apply', () => {
  async function completedAnalysis(options = {}) {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const user = await newUserWithDeck(options);
    const start = await startAnalysis(user.cookie);
    expect(start.status).toBe(202);

    setNow(at(DURATION));
    const current = await getCurrent(user.cookie);
    expect(current.body.data.analysis.status).toBe('completed');

    return { ...user, jobId: start.body.data.analysis.id };
  }

  it('rejects a job that is not completed', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);

    const res = await applyAnalysis(cookie, start.body.data.analysis.id);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ANALYSIS_NOT_READY');
  });

  it('rejects a non-ObjectId and a missing job', async () => {
    const { cookie } = await newUserWithDeck();

    const garbage = await applyAnalysis(cookie, 'not-an-object-id');
    expect(garbage.status).toBe(404);
    expect(garbage.body.error.code).toBe('ANALYSIS_NOT_FOUND');

    const missing = await applyAnalysis(
      cookie,
      new mongoose.Types.ObjectId().toString()
    );
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('ANALYSIS_NOT_FOUND');
  });

  it('applies the result, fills fields and sets lastAnalysis', async () => {
    const { user, cookie, jobId } = await completedAnalysis({ pageCount: 5 });

    const res = await applyAnalysis(cookie, jobId);

    expect(res.status).toBe(200);

    const startup = res.body.data.startup;
    expect(startup.setup.currentStep).toBe('review');
    expect(startup.profile.basics.name).toBe('Apex AI');
    expect(startup.profile.basics.stage).toBe('launched');
    expect(startup.profile.market.tam.amountUsd).toBe(12000000000);
    expect(startup.fieldMeta.name).toEqual({
      state: 'ai_extracted',
      source: 'ai',
      note: null,
      sourceRef: 'Slide 1',
    });
    expect(startup.fieldMeta.marketSizeSummary.state).toBe('needs_review');
    expect(startup.fieldMeta.targetGeography).toEqual({
      state: 'missing',
      source: 'ai',
      note: null,
      sourceRef: null,
    });
    expect(startup.review.lastAnalysis).toEqual({
      jobId,
      slideCount: 5,
      parser: 'Vision Parser v2.4 (mock)',
      appliedAt: new Date(BASE.getTime() + DURATION).toISOString(),
    });

    const raw = await rawStartup(user);
    expect(raw.lastAnalysis.jobId.toString()).toBe(jobId);
    // 1 = deck upload, 2 = start analysis, 3 = apply.
    expect(raw.revision).toBe(3);

    const job = await AnalysisJob.findById(jobId);
    expect(job.appliedAt).toBeTruthy();
  });

  it('is idempotent when applied twice', async () => {
    const { cookie, jobId } = await completedAnalysis();

    const first = await applyAnalysis(cookie, jobId);
    const second = await applyAnalysis(cookie, jobId);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.startup.profile).toEqual(
      first.body.data.startup.profile
    );
    expect(second.body.data.startup.fieldMeta).toEqual(
      first.body.data.startup.fieldMeta
    );
    expect(second.body.data.startup.revision).toBe(
      first.body.data.startup.revision
    );
  });

  it('never overwrites a field the user edited first', async () => {
    const { cookie, jobId } = await completedAnalysis();

    const patched = await patchProfile(cookie, {
      basics: { name: 'Mine' },
    });
    expect(patched.status).toBe(200);

    const res = await applyAnalysis(cookie, jobId);
    expect(res.status).toBe(200);

    expect(res.body.data.startup.profile.basics.name).toBe('Mine');
    expect(res.body.data.startup.fieldMeta.name.source).toBe('user');
    expect(res.body.data.startup.profile.basics.category).toBe(
      'Enterprise SaaS'
    );
  });

  it('rejects a stale analysis after the deck is replaced', async () => {
    const { cookie, jobId } = await completedAnalysis();

    const replaced = await uploadDeck(cookie, 2);
    expect(replaced.status).toBe(201);

    const res = await applyAnalysis(cookie, jobId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ANALYSIS_STALE');
  });

  it('rejects an analysis when the step is not processing', async () => {
    const { user, cookie, jobId } = await completedAnalysis();

    await Startup.updateOne(
      { ownerId: user._id },
      { $set: { 'setup.currentStep': 'review' } }
    );

    const res = await applyAnalysis(cookie, jobId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STEP_TRANSITION');
  });

  it('rejects an older job that is not the latest', async () => {
    const { cookie, jobId } = await completedAnalysis();

    const newer = await startAnalysis(cookie);
    expect(newer.status).toBe(202);
    expect(newer.body.data.analysis.id).not.toBe(jobId);

    const res = await applyAnalysis(cookie, jobId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ANALYSIS_STALE');
  });

  it("rejects another user's job", async () => {
    const { jobId } = await completedAnalysis();
    const other = await newUserWithDeck();

    const res = await applyAnalysis(other.cookie, jobId);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ANALYSIS_NOT_FOUND');
  });

  it('retries a revision conflict and succeeds', async () => {
    const { cookie, jobId } = await completedAnalysis();

    const original = Startup.findOneAndUpdate.bind(Startup);
    let attempts = 0;

    vi.spyOn(Startup, 'findOneAndUpdate').mockImplementation(async (...args) => {
      attempts += 1;
      if (attempts === 1) return null;
      return original(...args);
    });

    const res = await applyAnalysis(cookie, jobId);

    expect(res.status).toBe(200);
    expect(attempts).toBe(2);
    expect(res.body.data.startup.setup.currentStep).toBe('review');
  });

  it('gives up with STARTUP_CONFLICT after three revision conflicts', async () => {
    const { cookie, jobId } = await completedAnalysis();

    vi.spyOn(Startup, 'findOneAndUpdate').mockResolvedValue(null);

    const res = await applyAnalysis(cookie, jobId);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STARTUP_CONFLICT');
  });

  it('marks every AI field missing for the empty scenario', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'empty', durationMs: DURATION });

    const { cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);

    setNow(at(DURATION));
    const done = await getCurrent(cookie);
    expect(done.body.data.analysis.summary).toEqual({
      fieldsExtracted: 0,
      fieldsMissing: 22,
      fieldsFlagged: 0,
      slideCount: 3,
      parser: 'Vision Parser v2.4 (mock)',
    });

    const applied = await applyAnalysis(cookie, start.body.data.analysis.id);
    expect(applied.status).toBe(200);
    expect(applied.body.data.startup.review.aiExtractedCount).toBe(0);
    expect(applied.body.data.startup.review.missingCount).toBe(22);
    expect(applied.body.data.startup.review.needsReviewCount).toBe(0);
  });
});

describe('Phase 4 published startups are locked', () => {
  async function publishedUser() {
    const user = await newUserWithDeck();
    await Startup.updateOne(
      { ownerId: user.user._id },
      { $set: { status: 'published', publishedAt: new Date() } }
    );
    return user;
  }

  it('rejects start, cancel and apply with STARTUP_PUBLISHED', async () => {
    const { cookie } = await publishedUser();
    const jobId = new mongoose.Types.ObjectId().toString();

    const start = await startAnalysis(cookie);
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('STARTUP_PUBLISHED');

    const cancel = await cancelAnalysis(cookie);
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('STARTUP_PUBLISHED');

    const apply = await applyAnalysis(cookie, jobId);
    expect(apply.status).toBe(409);
    expect(apply.body.error.code).toBe('STARTUP_PUBLISHED');
  });
});

describe('Phase 4 deck changes cancel a running job', () => {
  it('cancels the active job and returns to upload when the deck is replaced', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);

    const replaced = await uploadDeck(cookie, 2);
    expect(replaced.status).toBe(201);
    expect(replaced.body.data.startup.setup.currentStep).toBe('upload');

    const job = await AnalysisJob.findById(start.body.data.analysis.id);
    expect(job.status).toBe('cancelled');
    expect(job.active).toBe(false);

    const startup = await rawStartup(user);
    expect(startup.setup.currentStep).toBe('upload');
    expect(startup.deck.pageCount).toBe(2);
  });

  it('cancels the active job and returns to upload when the deck is deleted', async () => {
    setNow(at(0));
    setMockEnv({ scenario: 'normal', durationMs: DURATION });

    const { user, cookie } = await newUserWithDeck();
    const start = await startAnalysis(cookie);

    const deleted = await api().delete('/api/startups/me/deck', undefined, {
      headers: { cookie },
    });

    expect(deleted.status).toBe(200);
    expect(deleted.body.data.startup.deck).toBeNull();
    expect(deleted.body.data.startup.setup.currentStep).toBe('upload');

    const job = await AnalysisJob.findById(start.body.data.analysis.id);
    expect(job.status).toBe('cancelled');
    expect(job.active).toBe(false);

    const startup = await rawStartup(user);
    expect(startup.setup.currentStep).toBe('upload');
  });
});
