import Startup from '../models/Startup.js';
import { NO_UPDATE, updateWithRevision } from '../utils/revisionUpdate.js';
import { now } from '../utils/clock.js';
import { ok } from '../utils/respond.js';
import { startupError } from '../utils/startupErrors.js';
import { loadOwnerView } from '../startup/serializers.js';
import { normalizeProfile } from '../startup/fields.js';
import {
  STEP_TRANSITIONS,
  assertProfileReady,
  confirmSchema,
  parseBody,
  planConfirm,
  planProfileUpdate,
  stepSchema,
} from '../startup/phase2.js';

async function loadOwnedStartup(ownerId) {
  return Startup.findOne({ ownerId });
}

async function updateOwnedStartup(ownerId, buildFn) {
  const existing = await loadOwnedStartup(ownerId);

  if (!existing) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  return updateWithRevision(
    existing._id,
    (id) => Startup.findById(id),
    buildFn
  );
}

export async function getMyStartup(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  return ok(res, {
    startup: startup ? await loadOwnerView(startup, req.user) : null,
  });
}

export async function startSetup(req, res) {
  const ownerId = req.user._id;

  let result;

  try {
    result = await Startup.findOneAndUpdate(
      { ownerId },
      {
        $setOnInsert: {
          ownerId,
          status: 'draft',
          setup: {
            currentStep: 'upload',
            aiSkipped: false,
            lastSavedAt: now(),
          },
          fieldMeta: {},
          revision: 0,
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        includeResultMetadata: true,
      }
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;

    const existing = await loadOwnedStartup(ownerId);

    if (!existing) throw error;

    return ok(res, { startup: await loadOwnerView(existing, req.user) });
  }

  const startup = result?.value ?? result;

  if (!startup) {
    // Defensive fallback for a metadata-less driver result.
    const existing = await loadOwnedStartup(ownerId);
    if (!existing) throw startupError('STARTUP_NOT_FOUND');
    return ok(res, { startup: await loadOwnerView(existing, req.user) });
  }

  const created = result?.lastErrorObject
    ? result.lastErrorObject.updatedExisting === false
    : false;

  return ok(
    res,
    { startup: await loadOwnerView(startup, req.user) },
    created ? 201 : 200
  );
}

export async function updateSetupStep(req, res) {
  const { step } = parseBody(stepSchema, req.body);

  const existing = await loadOwnedStartup(req.user._id);

  if (!existing) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  let updated;

  try {
    updated = await updateWithRevision(
      existing._id,
      (id) => Startup.findById(id),
      (current) => {
        if (current.status === 'published') {
          throw startupError('STARTUP_PUBLISHED');
        }

        const from = current.setup?.currentStep ?? 'upload';

        if (from === step) return NO_UPDATE;

        if (!STEP_TRANSITIONS[from]?.includes(step)) {
          throw startupError('INVALID_STEP_TRANSITION', undefined, {
            from,
            to: step,
          });
        }

        if (step === 'complete' || step === 'preview') {
          assertProfileReady(normalizeProfile(current.profile ?? {}));
        }

        return {
          $set: {
            'setup.currentStep': step,
            'setup.lastSavedAt': now(),
          },
        };
      }
    );
  } catch (error) {
    if (error?.code === 'STARTUP_CONFLICT') {
      const latest = await Startup.findById(existing._id);
      const actual = latest?.setup?.currentStep ?? 'upload';

      if (latest && actual !== step) {
        throw startupError('INVALID_STEP_TRANSITION', undefined, {
          from: actual,
          to: step,
        });
      }
    }

    throw error;
  }

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function skipAi(req, res) {
  const updated = await updateOwnedStartup(req.user._id, (current) => {
    if (current.status === 'published') {
      throw startupError('STARTUP_PUBLISHED');
    }

    const from = current.setup?.currentStep ?? 'upload';

    if (from === 'review' && current.setup?.aiSkipped === true) {
      return NO_UPDATE;
    }

    if (from !== 'upload') {
      throw startupError('INVALID_STEP_TRANSITION', undefined, {
        from,
        to: 'review',
      });
    }

    return {
      $set: {
        'setup.aiSkipped': true,
        'setup.currentStep': 'review',
        'setup.lastSavedAt': now(),
      },
    };
  });

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function patchMyProfile(req, res) {
  const updated = await updateOwnedStartup(req.user._id, (current) => {
    const { set, touched } = planProfileUpdate(current, req.body);

    if (touched.length === 0) return NO_UPDATE;

    return {
      $set: {
        ...set,
        'setup.lastSavedAt': now(),
      },
    };
  });

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function confirmProfileFields(req, res) {
  const { fields } = parseBody(confirmSchema, req.body);

  const updated = await updateOwnedStartup(req.user._id, (current) => {
    const set = planConfirm(current, fields);

    if (!set) return NO_UPDATE;

    return {
      $set: {
        ...set,
        'setup.lastSavedAt': now(),
      },
    };
  });

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}
