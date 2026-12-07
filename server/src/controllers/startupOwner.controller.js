import Startup from '../models/Startup.js';
import { env } from '../config/env.js';
import {
  checkChallengeWithTimeout,
  startChallenge,
} from '../services/dnsVerify.js';
import { getStartupMatchSummary } from '../services/matching/index.js';
import { generateUniqueSlug } from '../startup/slug.js';
import { NO_UPDATE, updateWithRevision } from '../utils/revisionUpdate.js';
import { AppError } from '../utils/AppError.js';
import { now } from '../utils/clock.js';
import { ok } from '../utils/respond.js';
import { startupError } from '../utils/startupErrors.js';
import { loadOwnerView, toPublicView } from '../startup/serializers.js';
import {
  computeCompletion,
  emptyVerification,
  hostOf,
  missingRequired,
  normalizeProfile,
} from '../startup/fields.js';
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

export async function startWebsiteVerification(req, res) {
  const updated = await updateOwnedStartup(req.user._id, (current) => {
    const profile = normalizeProfile(current.profile ?? {});
    const websiteUrl = profile.website?.websiteUrl ?? null;

    if (!websiteUrl) throw startupError('DOMAIN_NOT_SET');

    const host = hostOf(websiteUrl);
    if (!host) throw startupError('DOMAIN_NOT_SET');

    const verification =
      profile.website?.domainVerification ?? emptyVerification();

    if (verification.status === 'verified' && verification.host === host) {
      return NO_UPDATE;
    }

    if (
      verification.status === 'pending' &&
      verification.host === host &&
      verification.recordHost &&
      verification.recordValue
    ) {
      return NO_UPDATE;
    }

    const challenge = startChallenge(websiteUrl);

    return {
      $set: {
        'profile.website.domainVerification': {
          status: 'pending',
          host: challenge.host,
          recordHost: challenge.recordHost,
          recordValue: challenge.recordValue,
          checkedAt: null,
          verifiedAt: null,
        },
        'setup.lastSavedAt': now(),
      },
    };
  });

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function checkWebsiteVerification(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (!startup) throw startupError('STARTUP_NOT_FOUND');

  const profile = normalizeProfile(startup.profile ?? {});
  const websiteUrl = profile.website?.websiteUrl ?? null;
  const host = hostOf(websiteUrl);
  const verification =
    profile.website?.domainVerification ?? emptyVerification();

  if (
    verification.status === 'verified' &&
    host &&
    verification.host === host
  ) {
    return ok(res, {
      startup: await loadOwnerView(startup, req.user),
      verification: { status: 'verified', found: true },
    });
  }

  if (verification.status !== 'pending') {
    throw startupError('VERIFICATION_NOT_PENDING');
  }

  if (
    !websiteUrl ||
    !host ||
    verification.host !== host ||
    !verification.recordHost ||
    !verification.recordValue
  ) {
    const resetFilter = { _id: startup._id };
    if (verification.recordValue) {
      resetFilter['profile.website.domainVerification.recordValue'] =
        verification.recordValue;
    }

    await Startup.updateOne(resetFilter, {
      $set: { 'profile.website.domainVerification': emptyVerification() },
      $inc: { revision: 1 },
    });

    throw startupError('DOMAIN_NOT_SET');
  }

  const checkedAt = now();
  const result = await checkChallengeWithTimeout({
    recordHost: verification.recordHost,
    recordValue: verification.recordValue,
  });
  const found = Boolean(result?.verified);
  const set = {
    'profile.website.domainVerification.status': found ? 'verified' : 'pending',
    'profile.website.domainVerification.checkedAt': checkedAt,
  };

  if (found) {
    set['profile.website.domainVerification.verifiedAt'] = checkedAt;
  }

  await Startup.updateOne(
    {
      _id: startup._id,
      'profile.website.domainVerification.recordValue': verification.recordValue,
      'profile.website.websiteUrl': websiteUrl,
    },
    { $set: set, $inc: { revision: 1 } }
  );

  const latest = await Startup.findById(startup._id);

  if (!latest) throw startupError('STARTUP_NOT_FOUND');

  const latestProfile = normalizeProfile(latest.profile ?? {});
  const latestVerification =
    latestProfile.website?.domainVerification ?? emptyVerification();
  const latestHost = hostOf(latestProfile.website?.websiteUrl ?? null);
  const status =
    latestVerification.status === 'verified' &&
    latestHost &&
    latestVerification.host === latestHost
      ? 'verified'
      : latestVerification.status;

  return ok(res, {
    startup: await loadOwnerView(latest, req.user),
    verification: { status, found: status === 'verified' },
  });
}

export async function getPreview(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (!startup) throw startupError('STARTUP_NOT_FOUND');

  const profile = normalizeProfile(startup.profile ?? {});

  return ok(res, {
    preview: toPublicView(startup, {
      viewerId: req.user._id,
      preview: true,
    }),
    requiredMissing: missingRequired(profile),
  });
}

export async function publishStartup(req, res) {
  const existing = await loadOwnedStartup(req.user._id);

  if (!existing) throw startupError('STARTUP_NOT_FOUND');

  if (existing.status === 'published') {
    return ok(res, { startup: await loadOwnerView(existing, req.user) });
  }

  let publishedByThisRequest = false;

  for (let slugAttempt = 0; slugAttempt < 5; slugAttempt += 1) {
    publishedByThisRequest = false;

    try {
      const updated = await updateWithRevision(
        existing._id,
        (id) => Startup.findById(id),
        async (current) => {
          if (current.status === 'published') {
            publishedByThisRequest = false;
            return NO_UPDATE;
          }

          const from = current.setup?.currentStep ?? 'upload';

          if (from !== 'preview') {
            throw startupError('INVALID_STEP_TRANSITION', undefined, {
              from,
              to: 'confirmation',
            });
          }

          const profile = normalizeProfile(current.profile ?? {});
          assertProfileReady(profile);

          const slug = await generateUniqueSlug(
            profile.basics?.name,
            async (candidate) =>
              Boolean(await Startup.exists({ slug: candidate }))
          );
          const savedAt = now();

          publishedByThisRequest = true;

          return {
            filter: { status: 'draft' },
            update: {
              $set: {
                status: 'published',
                slug,
                publishedAt: savedAt,
                'setup.currentStep': 'confirmation',
                'setup.lastSavedAt': savedAt,
              },
            },
          };
        }
      );

      const status =
        publishedByThisRequest && updated.status === 'published' ? 201 : 200;

      return ok(res, { startup: await loadOwnerView(updated, req.user) }, status);
    } catch (error) {
      if (error?.code === 11000) {
        continue;
      }

      if (error?.code === 'STARTUP_CONFLICT') {
        const latest = await Startup.findById(existing._id);

        if (latest?.status === 'published') {
          return ok(res, { startup: await loadOwnerView(latest, req.user) });
        }
      }

      throw error;
    }
  }

  throw new AppError(500, 'INTERNAL_ERROR', 'Internal server error');
}

export async function getConfirmation(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (!startup) throw startupError('STARTUP_NOT_FOUND');

  if (startup.status !== 'published') {
    throw startupError('STARTUP_NOT_PUBLISHED');
  }

  const profile = normalizeProfile(startup.profile ?? {});
  const completion = computeCompletion({
    profile,
    hasLogo: Boolean(startup.logo),
    hasDeck: Boolean(startup.deck),
  });
  const slug = startup.slug;

  return ok(res, {
    confirmation: {
      name: profile.basics?.name ?? '',
      slug,
      publicPath: `/startup/${slug}`,
      publicUrl: `${env.CLIENT_URL}/startup/${slug}`,
      publishedAt: startup.publishedAt
        ? new Date(startup.publishedAt).toISOString()
        : null,
      profileCompletion: completion,
      matching: getStartupMatchSummary(startup, completion.percent),
    },
  });
}
