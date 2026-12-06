import { env } from '../config/env.js';
import AnalysisJob from '../models/AnalysisJob.js';
import Startup from '../models/Startup.js';
import { AI_STAGE_DEFS } from '../startup/constants.js';
import { sanitizeAiResult } from '../startup/fields.js';
import { now } from '../utils/clock.js';
import { analyzer } from './ai/pitchDeckAnalyzer.js';
import { stagesForProgress } from './ai/mockTimeline.js';

const ALLOWED_JOB_ERRORS = Object.freeze({
  AI_TIMEOUT: 'Analysis timed out',
  AI_SERVICE_UNAVAILABLE: 'AI service is unavailable',
  AI_BAD_RESULT: 'AI returned an invalid result',
});

const STAGE_STATUSES = new Set(['pending', 'active', 'done']);
const RUNNING_STATUSES = new Set(['queued', 'processing']);

const clampProgress = (value, fallback = 0) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(100, Math.round(number)));
};

/** Never expose raw provider error text. */
export function safeJobError(error) {
  const code = Object.hasOwn(ALLOWED_JOB_ERRORS, error?.code)
    ? error.code
    : 'AI_SERVICE_UNAVAILABLE';

  return { code, message: ALLOWED_JOB_ERRORS[code] };
}

/**
 * Keep our four contract stages and their order. Provider-supplied keys,
 * labels, extra stages and unknown statuses are ignored.
 */
export function normalizeStages(rawStages, progress) {
  const list = Array.isArray(rawStages) ? rawStages : [];
  const byKey = new Map(
    list
      .filter((stage) => stage && typeof stage === 'object')
      .map((stage) => [stage.key, stage])
  );
  const fallback = stagesForProgress(progress);

  return AI_STAGE_DEFS.map((definition, index) => {
    const supplied = byKey.get(definition.key);
    const status = STAGE_STATUSES.has(supplied?.status)
      ? supplied.status
      : fallback[index].status;

    return { key: definition.key, label: definition.label, status };
  });
}

/**
 * Lazy poll with a conditional write so two simultaneous polls cannot both
 * finish the job. Provider failures while polling never fail the job; only
 * the timeout (or an explicit provider failure) ends it.
 */
export async function pollAndPersist(job) {
  if (!job || !job.active) return job;

  const startedAt = job.startedAt ? new Date(job.startedAt).getTime() : NaN;
  const elapsed = Number.isFinite(startedAt) ? now().getTime() - startedAt : 0;
  const timeoutMs = env.AI_JOB_TIMEOUT_MS;

  if (Number.isFinite(elapsed) && elapsed > timeoutMs) {
    await analyzer.cancel({ job });

    const failed = await AnalysisJob.findOneAndUpdate(
      { _id: job._id, active: true },
      {
        $set: {
          status: 'failed',
          active: false,
          progress: clampProgress(job.progress, 0),
          stages: normalizeStages(job.stages, clampProgress(job.progress, 0)),
          finishedAt: now(),
          error: { code: 'AI_TIMEOUT', message: 'Analysis timed out' },
        },
      },
      { returnDocument: 'after' }
    );

    return failed ?? AnalysisJob.findById(job._id);
  }

  // Submit is still in flight: keep the last stored state.
  if (!job.providerJobId) return job;

  let state;

  try {
    state = await analyzer.poll({ job });
  } catch {
    // Provider outage while polling must not fail the job.
    return job;
  }

  if (!state || typeof state !== 'object') return job;

  const progress = clampProgress(state.progress, job.progress ?? 0);
  const status = RUNNING_STATUSES.has(state.status) ? state.status : null;

  if (status) {
    const nextStatus =
      job.status === 'processing' || status === 'processing'
        ? 'processing'
        : 'queued';
    const stages = normalizeStages(state.stages, progress);

    const updated = await AnalysisJob.findOneAndUpdate(
      { _id: job._id, active: true },
      { $set: { status: nextStatus, progress, stages } },
      { returnDocument: 'after' }
    );

    return updated ?? AnalysisJob.findById(job._id);
  }

  if (state.status === 'completed') {
    const result = sanitizeAiResult(state.result);

    const updated = await AnalysisJob.findOneAndUpdate(
      { _id: job._id, active: true },
      {
        $set: {
          status: 'completed',
          active: false,
          progress: 100,
          stages: normalizeStages(state.stages, 100),
          result,
          finishedAt: now(),
          error: null,
        },
      },
      { returnDocument: 'after' }
    );

    return updated ?? AnalysisJob.findById(job._id);
  }

  if (state.status === 'failed') {
    const updated = await AnalysisJob.findOneAndUpdate(
      { _id: job._id, active: true },
      {
        $set: {
          status: 'failed',
          active: false,
          progress,
          stages: normalizeStages(state.stages, progress),
          finishedAt: now(),
          error: safeJobError(state.error),
        },
      },
      { returnDocument: 'after' }
    );

    return updated ?? AnalysisJob.findById(job._id);
  }

  // Unknown status: keep the last stored state.
  return job;
}

/**
 * Cancel the active job for a startup. Used by the cancel endpoint and by
 * deck replace/delete. Optionally moves setup.currentStep 'processing' back
 * to 'upload' (always safe and idempotent).
 */
export async function cancelActiveJob(startupId, { moveStep = true } = {}) {
  const job = await AnalysisJob.findOneAndUpdate(
    { startupId, active: true },
    {
      $set: {
        status: 'cancelled',
        active: false,
        finishedAt: now(),
      },
    },
    { returnDocument: 'after', sort: { createdAt: -1 } }
  );

  if (job) {
    await analyzer.cancel({ job });
  }

  if (moveStep) {
    await Startup.updateOne(
      {
        _id: startupId,
        status: 'draft',
        'setup.currentStep': 'processing',
      },
      {
        $set: {
          'setup.currentStep': 'upload',
          'setup.lastSavedAt': now(),
        },
      }
    );
  }

  return job;
}

export { clampProgress };
