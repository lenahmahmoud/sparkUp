import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import Investor from '../models/Investor.model.js';
import { AppError } from '../utils/AppError.js';
import { now } from '../utils/clock.js';
import { ok } from '../utils/respond.js';
import { investorError } from '../utils/investorErrors.js';
import { updateWithRevision } from '../utils/investorRevisionUpdate.js';
import { LIMITS, STEP_NUMBER } from '../investor/constants.js';
import {
  crossIssues,
  isOrgType,
  issuesBeforeStep,
  normalizeProfile,
  patchSchema,
  planPatch,
  requiredIssues,
} from '../investor/fields.js';
import { findDuplicate, makeInvestmentSchema } from '../investor/investments.js';
import { generateInvestorSlug } from '../investor/slug.js';
import { getDisplayName, loadOwnerView, toPublicView } from '../investor/serializers.js';
import { getInsights, getInvestorMatchSummary } from '../services/matching/investorMock.js';
import { sweetSpotUsd } from '../investor/fields.js';
import { env } from '../config/env.js';
import { CLASSIFICATION_LABELS, SECTOR_KEYS, SECTORS, STAGE_LABELS, STAGES } from '../investor/constants.js';

const STEP_VALUES = /** @type {const} */ (['overview', 'ticket', 'preferences', 'geographic', 'investments', 'links', 'review']);
const stepBodySchema = z.object({ step: z.string() }).strict();

function parseStepBody(body) {
  const result = stepBodySchema.safeParse(body ?? {});
  if (!result.success) {
    const fields = {};
    for (const issue of result.error.issues) {
      const field = issue.path.join('.') || 'body';
      if (!(field in fields)) fields[field] = issue.message;
    }
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
  }
  const { step } = result.data;
  if (step === 'published' || !STEP_VALUES.includes(step)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', {
      fields: { step: 'Invalid step' },
    });
  }
  return { step };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertInvestmentId(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw investorError('INVESTMENT_NOT_FOUND');
  }
  return id;
}

function parseInvestmentBody(body) {
  const schema = makeInvestmentSchema(now().getUTCFullYear());
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const fields = {};
    for (const issue of result.error.issues) {
      const field = issue.path.join('.') || 'body';
      if (!(field in fields)) fields[field] = issue.message;
    }
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
  }
  return result.data;
}

function profileIncomplete(missing) {
  const fields = {};
  for (const m of missing) {
    if (!(m.key in fields)) fields[m.key] = m.message ?? 'Required';
  }
  return new AppError(422, 'PROFILE_INCOMPLETE', 'Profile is incomplete', { missing, fields });
}

async function loadOwned(ownerId) {
  return Investor.findOne({ ownerId });
}

export async function getMyInvestor(req, res) {
  const doc = await loadOwned(req.user._id);
  return ok(res, { investor: doc ? loadOwnerView(doc, req.user) : null });
}

export async function startSetup(req, res) {
  const ownerId = req.user._id;
  let result;
  try {
    result = await Investor.findOneAndUpdate(
      { ownerId },
      {
        $setOnInsert: {
          ownerId,
          status: 'draft',
          discoverable: true,
          setup: {
            currentStep: 'overview',
            furthestStep: 'overview',
            lastSavedAt: now(),
          },
          profile: {},
          investments: [],
          consentAcceptedAt: null,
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
    const existing = await loadOwned(ownerId);
    if (!existing) throw error;
    return ok(res, { investor: loadOwnerView(existing, req.user) }, 200);
  }

  const doc = result?.value ?? result;
  if (!doc) {
    const existing = await loadOwned(ownerId);
    if (!existing) throw investorError('INVESTOR_NOT_FOUND');
    return ok(res, { investor: loadOwnerView(existing, req.user) }, 200);
  }

  const created = result?.lastErrorObject
    ? result.lastErrorObject.updatedExisting === false
    : false;

  return ok(res, { investor: loadOwnerView(doc, req.user) }, created ? 201 : 200);
}

export async function updateSetupStep(req, res) {
  const { step: target } = parseStepBody(req.body);
  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      if (current.status === 'published') {
        throw investorError('INVESTOR_PUBLISHED');
      }

      const currentStep = current.setup?.currentStep ?? 'overview';
      const furthestStep = current.setup?.furthestStep ?? 'overview';
      const targetN = STEP_NUMBER[target];
      const currentN = STEP_NUMBER[currentStep];
      const furthestN = STEP_NUMBER[furthestStep];

      if (target === currentStep) {
        return { skip: true };
      }

      // Forward move
      if (targetN > currentN) {
        if (targetN > furthestN + 1) {
          throw new AppError(409, 'INVALID_STEP_TRANSITION', 'Invalid setup step transition', {
            from: currentStep,
            to: target,
          });
        }

        const profile = normalizeProfile(current.profile ?? {});
        const investmentsCount = Array.isArray(current.investments) ? current.investments.length : 0;
        const missing = issuesBeforeStep(profile, target);
        const crosses = crossIssues(profile, investmentsCount);

        if (missing.length > 0) {
          throw profileIncomplete(missing);
        }
        if (crosses.length > 0) {
          const fields = {};
          for (const issue of crosses) {
            if (!(issue.key in fields)) fields[issue.key] = issue.message;
          }
          throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
        }

        const nextFurthest = targetN > furthestN ? target : furthestStep;
        return {
          update: {
            $set: {
              'setup.currentStep': target,
              'setup.furthestStep': nextFurthest,
              'setup.lastSavedAt': now(),
            },
          },
        };
      }

      // Backward move: always allowed, never validates, does not lower furthest.
      return {
        update: {
          $set: {
            'setup.currentStep': target,
            'setup.lastSavedAt': now(),
          },
        },
      };
    }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user) });
}

export async function patchMyProfile(req, res) {
  // Strict validation via patchSchema (same shape as registry expects).
  const parsed = patchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const fields = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path.join('.') || 'body';
      if (!(field in fields)) fields[field] = issue.message;
    }
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
  }

  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      if (current.status === 'published') {
        // Will be refined in later phases; for now published edits follow same validation rules.
      }

      const profile = normalizeProfile(current.profile ?? {});
      const { set, touched } = planPatch(parsed.data, profile);
      if (touched.length === 0) {
        return { skip: true };
      }

      // Apply changes to a merged view for cross/required validation.
      const merged = normalizeProfile(current.profile ?? {});
      for (const [group, groupFields] of Object.entries(parsed.data)) {
        for (const [key, value] of Object.entries(groupFields || {})) {
          if (value === undefined) continue;
          merged[group][key] = value;
        }
      }

      const investmentsCount = Array.isArray(current.investments) ? current.investments.length : 0;
      const crosses = crossIssues(merged, investmentsCount);
      if (crosses.length > 0) {
        const fields = {};
        for (const issue of crosses) {
          if (!(issue.key in fields)) fields[issue.key] = issue.message;
        }
        throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
      }

      if (current.status === 'published') {
        const missing = requiredIssues(merged);
        if (missing.length > 0) {
          throw profileIncomplete(missing);
        }
      }

      return {
        update: {
          $set: {
            ...set,
            'setup.lastSavedAt': now(),
          },
        },
      };
    }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user) });
}

export async function getMyInsights(req, res) {
  const doc = await loadOwned(req.user._id);
  if (!doc) throw investorError('INVESTOR_NOT_FOUND');

  const profile = normalizeProfile(doc.profile ?? {});
  const insights = getInsights({
    investorId: String(doc._id),
    sweetSpotUsd: sweetSpotUsd(profile),
  });

  return ok(res, { insights });
}

export async function addInvestment(req, res) {
  const data = parseInvestmentBody(req.body);
  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  let createdInvestmentId = null;

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      const list = Array.isArray(current.investments) ? current.investments : [];
      if (list.length >= LIMITS.MAX_INVESTMENTS) {
        throw investorError('INVESTMENT_LIMIT_REACHED');
      }
      const dup = findDuplicate(list, data);
      if (dup) {
        throw investorError('INVESTMENT_DUPLICATE', undefined, { investmentId: dup.id });
      }

      const item = {
        id: randomUUID(),
        ...data,
        createdAt: now(),
      };
      createdInvestmentId = item.id;

      return {
        update: {
          $set: {
            investments: [...list, item],
            'profile.track.noPreviousInvestments': false,
            'setup.lastSavedAt': now(),
          },
        },
      };
    },
    { maxTries: 25, jitterMs: 20 }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user), investmentId: createdInvestmentId }, 201);
}

export async function updateInvestment(req, res) {
  const investmentId = assertInvestmentId(req.params.investmentId);
  const data = parseInvestmentBody(req.body);
  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      const list = Array.isArray(current.investments) ? current.investments : [];
      const index = list.findIndex((x) => x.id === investmentId);
      if (index === -1) {
        throw investorError('INVESTMENT_NOT_FOUND');
      }

      const dup = findDuplicate(list, data, investmentId);
      if (dup) {
        throw investorError('INVESTMENT_DUPLICATE', undefined, { investmentId: dup.id });
      }

      const prev = list[index];
      const next = {
        ...data,
        id: prev.id,
        createdAt: prev.createdAt ?? now(),
      };
      const nextList = list.slice();
      nextList[index] = next;

      return {
        update: {
          $set: {
            investments: nextList,
            'setup.lastSavedAt': now(),
          },
        },
      };
    },
    { maxTries: 25, jitterMs: 20 }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user) });
}

export async function deleteInvestment(req, res) {
  const investmentId = assertInvestmentId(req.params.investmentId);
  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      const list = Array.isArray(current.investments) ? current.investments : [];
      const index = list.findIndex((x) => x.id === investmentId);
      if (index === -1) {
        throw investorError('INVESTMENT_NOT_FOUND');
      }

      const nextList = list.filter((x) => x.id !== investmentId);
      // If it was the last one, noPreviousInvestments stays false (user decides).

      return {
        update: {
          $set: {
            investments: nextList,
            'setup.lastSavedAt': now(),
          },
        },
      };
    },
    { maxTries: 25, jitterMs: 20 }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user) });
}

export async function getMyPreview(req, res) {
  const doc = await loadOwned(req.user._id);
  if (!doc) throw investorError('INVESTOR_NOT_FOUND');

  const profile = normalizeProfile(doc.profile ?? {});
  const requiredMissing = requiredIssues(profile);
  const preview = toPublicView(doc, { viewerId: req.user._id, preview: true, ownerUser: req.user });

  return ok(res, { preview, requiredMissing });
}

export async function publishMe(req, res) {
  const bodySchema = z.object({ consent: z.boolean().optional() }).strict();
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const fields = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path.join('.') || 'body';
      if (!(field in fields)) fields[field] = issue.message;
    }
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
  }

  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');
  if (existing.status === 'published') {
    return ok(res, { investor: loadOwnerView(existing, req.user) }, 200);
  }
  if (parsed.data.consent !== true) {
    throw investorError('CONSENT_REQUIRED');
  }

  const existingStep = existing.setup?.currentStep ?? 'overview';
  if (existingStep !== 'review') {
    throw new AppError(409, 'INVALID_STEP_TRANSITION', 'Invalid setup step transition', {
      from: existingStep,
      to: 'published',
    });
  }

  let publishedByThisRequest = false;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    publishedByThisRequest = false;
    try {
      const updated = await updateWithRevision(
        Investor,
        existing._id,
        () => Investor.findById(existing._id),
        async (current) => {
          if (current.status === 'published') {
            publishedByThisRequest = false;
            return { skip: true };
          }

          const profile = normalizeProfile(current.profile ?? {});
          const missing = requiredIssues(profile);
          if (missing.length > 0) {
            throw profileIncomplete(missing);
          }
          const crosses = crossIssues(profile, Array.isArray(current.investments) ? current.investments.length : 0);
          if (crosses.length > 0) {
            const fields = {};
            for (const issue of crosses) {
              if (!(issue.key in fields)) fields[issue.key] = issue.message;
            }
            throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
          }

          const name = isOrgType(profile) ? (profile.organization?.firmName || req.user.fullName) : req.user.fullName;
          const slug = await generateInvestorSlug(name, async (s) => Boolean(await Investor.exists({ slug: s })));
          const t = now();

          publishedByThisRequest = true;
          return {
            filter: { status: 'draft' },
            update: {
              $set: {
                status: 'published',
                slug,
                publishedAt: t,
                consentAcceptedAt: t,
                'setup.currentStep': 'published',
                'setup.furthestStep': 'published',
                'setup.lastSavedAt': t,
              },
            },
          };
        },
        { maxTries: 25, jitterMs: 20 }
      );

      const status = publishedByThisRequest && updated.status === 'published' ? 201 : 200;
      return ok(res, { investor: loadOwnerView(updated, req.user) }, status);
    } catch (error) {
      if (error?.code === 11000) {
        continue;
      }
      if (error?.code === 'INVESTOR_CONFLICT') {
        const latest = await Investor.findById(existing._id);
        if (latest?.status === 'published') {
          return ok(res, { investor: loadOwnerView(latest, req.user) }, 200);
        }
      }
      throw error;
    }
  }

  throw new AppError(500, 'INTERNAL_ERROR', 'Internal server error');
}

export async function getMyConfirmation(req, res) {
  const doc = await loadOwned(req.user._id);
  if (!doc) throw investorError('INVESTOR_NOT_FOUND');
  if (doc.status !== 'published') throw investorError('INVESTOR_NOT_PUBLISHED');

  const profile = normalizeProfile(doc.profile ?? {});
  const displayName = getDisplayName(profile, req.user);
  const matchSummary = getInvestorMatchSummary({
    investorId: String(doc._id),
    discoverable: doc.discoverable !== false,
  });

  const selectedStages = profile.preferences.stages;
  const stageLabels = STAGES.filter((s) => selectedStages.includes(s)).map((s) => STAGE_LABELS[s] ?? s);
  const selectedSectors = profile.preferences.sectors;
  const presetLabels = SECTOR_KEYS.filter((k) => selectedSectors.includes(k)).map((k) => SECTORS[k] ?? k);
  const sectorLabels = [...presetLabels, ...(profile.preferences.customSectors || [])].slice(0, 3);

  return ok(res, {
    confirmation: {
      displayName,
      classificationLabel: CLASSIFICATION_LABELS[profile.identity.classification] ?? '',
      slug: doc.slug,
      publicPath: `/investor/${doc.slug}`,
      publicUrl: `${env.CLIENT_URL}/investor/${doc.slug}`,
      publishedAt: doc.publishedAt ? new Date(doc.publishedAt).toISOString() : null,
      summary: {
        currency: profile.ticket.currency || 'USD',
        minCheckUsd: profile.ticket.minCheckUsd ?? null,
        maxCheckUsd: profile.ticket.maxCheckUsd ?? null,
        stageLabels,
        sectorLabels,
      },
      matching: {
        dealflowActive: Boolean(doc.discoverable !== false),
        matchedStartupsCount: matchSummary.matchedStartupsCount,
        source: 'mock',
      },
    },
  });
}

export async function patchMyVisibility(req, res) {
  const schema = z.object({ discoverable: z.boolean() }).strict();
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const fields = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path.join('.') || 'body';
      if (!(field in fields)) fields[field] = issue.message;
    }
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', { fields });
  }

  const existing = await loadOwned(req.user._id);
  if (!existing) throw investorError('INVESTOR_NOT_FOUND');

  const updated = await updateWithRevision(
    Investor,
    existing._id,
    () => Investor.findById(existing._id),
    (current) => {
      if (current.status !== 'published') {
        throw investorError('INVESTOR_NOT_PUBLISHED');
      }
      if (current.discoverable === parsed.data.discoverable) {
        return { skip: true };
      }
      return {
        update: {
          $set: {
            discoverable: parsed.data.discoverable,
            'setup.lastSavedAt': now(),
          },
        },
      };
    },
    { maxTries: 25, jitterMs: 20 }
  );

  return ok(res, { investor: loadOwnerView(updated, req.user) });
}


