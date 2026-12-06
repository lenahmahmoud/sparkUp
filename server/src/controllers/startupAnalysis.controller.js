import mongoose from 'mongoose';
import { env } from '../config/env.js';
import AnalysisJob from '../models/AnalysisJob.js';
import Startup from '../models/Startup.js';
import { analyzer } from '../services/ai/pitchDeckAnalyzer.js';
import {
  cancelActiveJob,
  pollAndPersist,
  safeJobError,
} from '../services/analysisJob.service.js';
import { storage } from '../services/storage/index.js';
import { AI_STAGE_DEFS } from '../startup/constants.js';
import { normalizeProfile, planApply } from '../startup/fields.js';
import { loadOwnerView, toJobView } from '../startup/serializers.js';
import { now } from '../utils/clock.js';
import { ok } from '../utils/respond.js';
import { updateWithRevision } from '../utils/revisionUpdate.js';
import { startupError } from '../utils/startupErrors.js';

async function loadOwnedStartup(ownerId) {
  const startup = await Startup.findOne({ ownerId });

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  return startup;
}

function assertDraft(startup) {
  if (startup.status === 'published') {
    throw startupError('STARTUP_PUBLISHED');
  }
}

function pendingStages() {
  return AI_STAGE_DEFS.map((definition) => ({
    key: definition.key,
    label: definition.label,
    status: 'pending',
  }));
}

async function failJob(jobId, error) {
  await AnalysisJob.updateOne(
    { _id: jobId },
    {
      $set: {
        status: 'failed',
        active: false,
        finishedAt: now(),
        error: safeJobError(error),
      },
    }
  );
}

async function respondWithExistingJob(res, req, startup, job, status = 200) {
  const latestStartup = (await Startup.findById(startup._id)) ?? startup;

  return ok(
    res,
    {
      startup: await loadOwnerView(latestStartup, req.user),
      analysis: toJobView(job),
    },
    status
  );
}

export async function startAnalysis(req, res) {
  const startup = await loadOwnedStartup(req.user._id);
  assertDraft(startup);

  if (!startup.deck?.fileId) {
    throw startupError('DECK_REQUIRED');
  }

  const step = startup.setup?.currentStep ?? 'upload';

  if (step !== 'upload' && step !== 'processing') {
    throw startupError('INVALID_STEP_TRANSITION', undefined, {
      from: step,
      to: 'processing',
    });
  }

  const deckFileId = startup.deck.fileId;

  // Lazy poll/timeout first so a never-polled stale job cannot block forever.
  let active = await AnalysisJob.findOne({
    startupId: startup._id,
    active: true,
  }).sort({ createdAt: -1 });

  if (active) {
    active = await pollAndPersist(active);

    if (active?.active && active.deckFileId === deckFileId) {
      return respondWithExistingJob(res, req, startup, active, 200);
    }

    if (active?.active) {
      await cancelActiveJob(startup._id, { moveStep: false });
    }
  }

  const job = new AnalysisJob({
    startupId: startup._id,
    ownerId: req.user._id,
    active: true,
    status: 'queued',
    provider: env.AI_PITCHDECK_PROVIDER,
    providerJobId: null,
    deckFileId,
    deckPageCount: startup.deck.pageCount ?? null,
    startedAt: now(),
    progress: 0,
    stages: pendingStages(),
  });

  try {
    await job.save();
  } catch (error) {
    if (error?.code !== 11000) throw error;

    // Lost the race: another request created the active job.
    const existing = await AnalysisJob.findOne({
      startupId: startup._id,
      active: true,
    }).sort({ createdAt: -1 });

    if (existing && existing.deckFileId === deckFileId) {
      return respondWithExistingJob(res, req, startup, existing, 200);
    }

    if (existing) {
      await cancelActiveJob(startup._id, { moveStep: false });
    }

    try {
      await job.save();
    } catch (retryError) {
      if (retryError?.code === 11000) {
        const raced = await AnalysisJob.findOne({
          startupId: startup._id,
          active: true,
        }).sort({ createdAt: -1 });

        if (raced && raced.deckFileId === deckFileId) {
          return respondWithExistingJob(res, req, startup, raced, 200);
        }
      }

      throw retryError;
    }
  }

  // Re-read after the insert: the deck may have been replaced meanwhile.
  const fresh = await Startup.findById(startup._id);

  if (!fresh || fresh.deck?.fileId !== deckFileId) {
    await cancelActiveJob(startup._id, { moveStep: false });
    throw startupError('STARTUP_CONFLICT');
  }

  let buffer;

  try {
    buffer = await storage.read(fresh.deck.storageKey);
  } catch (error) {
    await failJob(job._id, error);
    throw startupError('AI_SERVICE_UNAVAILABLE');
  }

  let submitted;

  try {
    submitted = await analyzer.submit({
      jobId: job._id,
      deck: {
        buffer,
        fileName: fresh.deck.originalName ?? null,
        pageCount: fresh.deck.pageCount ?? null,
      },
      startedAt: job.startedAt,
    });
  } catch (error) {
    await failJob(job._id, error);
    throw error;
  }

  const providerJobId = submitted?.providerJobId ?? null;

  let updated;

  try {
    updated = await updateWithRevision(
      startup._id,
      (id) => Startup.findById(id),
      (current) => {
        if (current.status === 'published') {
          throw startupError('STARTUP_PUBLISHED');
        }

        if (current.deck?.fileId !== deckFileId) {
          throw startupError('STARTUP_CONFLICT');
        }

        const currentStep = current.setup?.currentStep ?? 'upload';

        if (currentStep !== 'upload' && currentStep !== 'processing') {
          throw startupError('INVALID_STEP_TRANSITION', undefined, {
            from: currentStep,
            to: 'processing',
          });
        }

        return {
          $set: {
            'setup.currentStep': 'processing',
            'setup.aiSkipped': false,
            'setup.lastSavedAt': now(),
          },
        };
      }
    );
  } catch (error) {
    const failedJob = await AnalysisJob.findById(job._id);
    if (failedJob) await analyzer.cancel({ job: failedJob });
    await failJob(job._id, error);
    throw error;
  }

  await AnalysisJob.updateOne(
    { _id: job._id, active: true },
    { $set: { providerJobId } }
  );

  const finishedJob = await AnalysisJob.findById(job._id);

  return ok(
    res,
    {
      startup: await loadOwnerView(updated, req.user),
      analysis: toJobView(finishedJob),
    },
    202
  );
}

export async function getCurrentAnalysis(req, res) {
  const startup = await loadOwnedStartup(req.user._id);
  assertDraft(startup);

  if (!startup.deck?.fileId) {
    return ok(res, { analysis: null });
  }

  let job = await AnalysisJob.findOne({
    startupId: startup._id,
    deckFileId: startup.deck.fileId,
  }).sort({ createdAt: -1 });

  if (!job) {
    return ok(res, { analysis: null });
  }

  if (job.active) {
    job = await pollAndPersist(job);
  }

  return ok(res, { analysis: toJobView(job) });
}

export async function cancelAnalysis(req, res) {
  const startup = await loadOwnedStartup(req.user._id);
  assertDraft(startup);

  await cancelActiveJob(startup._id, { moveStep: true });

  const updated = await Startup.findById(startup._id);

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function applyAnalysis(req, res) {
  const { jobId } = req.params;

  if (!mongoose.isValidObjectId(jobId)) {
    throw startupError('ANALYSIS_NOT_FOUND');
  }

  const startup = await loadOwnedStartup(req.user._id);
  assertDraft(startup);

  const job = await AnalysisJob.findOne({
    _id: jobId,
    startupId: startup._id,
    ownerId: req.user._id,
  });

  if (!job) {
    throw startupError('ANALYSIS_NOT_FOUND');
  }

  // Idempotent first: this exact job already produced the current state.
  if (
    job.appliedAt &&
    String(startup.lastAnalysis?.jobId ?? '') === String(job._id)
  ) {
    return ok(res, { startup: await loadOwnerView(startup, req.user) });
  }

  if (job.status !== 'completed') {
    throw startupError('ANALYSIS_NOT_READY');
  }

  if (job.deckFileId !== startup.deck?.fileId) {
    throw startupError('ANALYSIS_STALE');
  }

  if ((startup.setup?.currentStep ?? 'upload') !== 'processing') {
    throw startupError('INVALID_STEP_TRANSITION');
  }

  const latest = await AnalysisJob.findOne({
    startupId: startup._id,
  }).sort({ createdAt: -1 });

  if (!latest || String(latest._id) !== String(job._id)) {
    throw startupError('ANALYSIS_STALE');
  }

  const appliedAt = now();

  const updated = await updateWithRevision(
    startup._id,
    (id) => Startup.findById(id),
    (current) => {
      if (current.status === 'published') {
        throw startupError('STARTUP_PUBLISHED');
      }

      if (current.deck?.fileId !== job.deckFileId) {
        throw startupError('ANALYSIS_STALE');
      }

      if ((current.setup?.currentStep ?? 'upload') !== 'processing') {
        throw startupError('INVALID_STEP_TRANSITION');
      }

      const profile = normalizeProfile(current.profile ?? {});
      const { set } = planApply(
        profile,
        current.fieldMeta ?? {},
        job.result?.accepted ?? {}
      );

      return {
        filter: { status: 'draft' },
        update: {
          $set: {
            ...set,
            'setup.currentStep': 'review',
            'setup.lastSavedAt': appliedAt,
            lastAnalysis: {
              jobId: job._id,
              deckFileId: job.deckFileId,
              slideCount: job.result?.meta?.slideCount ?? null,
              parser: job.result?.meta?.parser ?? null,
              appliedAt,
            },
          },
        },
      };
    }
  );

  await AnalysisJob.updateOne(
    { _id: job._id, appliedAt: null },
    { $set: { appliedAt } }
  );

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}
