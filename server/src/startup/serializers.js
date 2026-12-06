import { STEP_NUMBER } from './constants.js';
import {
  normalizeProfile,
  computeCompletion,
  missingRequired,
  reviewCounts,
} from './fields.js';

function plainFieldMeta(rawMeta) {
  if (!rawMeta) return {};

  if (rawMeta instanceof Map) {
    return Object.fromEntries(rawMeta.entries());
  }

  return Object.fromEntries(Object.entries(rawMeta));
}

function serializeDeck(deck) {
  if (!deck) return null;

  return {
    fileId: deck.fileId ?? null,
    originalName: deck.originalName ?? null,
    sizeBytes: deck.sizeBytes ?? null,
    pageCount: deck.pageCount ?? null,
    uploadedAt: deck.uploadedAt ?? null,
  };
}

function serializeLogo(logo) {
  if (!logo) return null;

  return {
    fileId: logo.fileId ?? null,
    mimeType: logo.mimeType ?? null,
    sizeBytes: logo.sizeBytes ?? null,
    uploadedAt: logo.uploadedAt ?? null,
    // Storage and public logo URLs belong to a later phase.
    url: null,
  };
}

/**
 * The single owner-view serializer. Keep this synchronous for Phase 2; a Phase 4
 * analysis loader can be added around it without changing the owner contract.
 */
export function loadOwnerView(startupDoc, user) {
  const source =
    typeof startupDoc?.toObject === 'function' ? startupDoc.toObject() : startupDoc ?? {};

  const step = source.setup?.currentStep ?? source.setupStep ?? 'upload';
  const profile = normalizeProfile(source.profile ?? {});
  const fieldMeta = plainFieldMeta(source.fieldMeta);
  const slug = source.slug ?? null;

  return {
    id: source._id ? String(source._id) : null,
    status: source.status ?? 'draft',
    slug,
    publishedAt: source.publishedAt ?? null,
    publicPath: slug ? `/startups/${slug}` : null,
    setup: {
      currentStep: step,
      stepNumber: STEP_NUMBER[step] ?? null,
      aiSkipped: source.setup?.aiSkipped ?? false,
      lastSavedAt: source.setup?.lastSavedAt ?? null,
    },
    profile,
    fieldMeta,
    review: {
      ...reviewCounts(fieldMeta),
      lastAnalysis: null,
    },
    deck: serializeDeck(source.deck),
    logo: serializeLogo(source.logo),
    completion: computeCompletion({
      profile,
      hasLogo: Boolean(source.logo),
      hasDeck: Boolean(source.deck),
    }),
    requiredMissing: missingRequired(profile),
    analysis: null,
    ownerDisplay: {
      fullName: user?.fullName ?? null,
      founderTitle: profile.company?.founderTitle ?? null,
    },
    revision: source.revision ?? 0,
    createdAt: source.createdAt ?? null,
    updatedAt: source.updatedAt ?? null,
  };
}
