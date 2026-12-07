import AnalysisJob from '../models/AnalysisJob.js';
import { AI_STAGE_DEFS, STEP_NUMBER } from './constants.js';
import {
  AI_FIELD_KEYS,
  computeCompletion,
  missingRequired,
  normalizeProfile,
  reviewCounts,
} from './fields.js';
import { getCompatibility } from '../services/matching/index.js';

const JOB_STATUSES = new Set([
  'queued',
  'processing',
  'completed',
  'failed',
  'cancelled',
]);
const STAGE_STATUSES = new Set(['pending', 'active', 'done']);

function plainFieldMeta(rawMeta) {
  if (!rawMeta) return {};

  if (rawMeta instanceof Map) {
    return Object.fromEntries(rawMeta.entries());
  }

  return Object.fromEntries(Object.entries(rawMeta));
}

function plainDocument(doc) {
  return typeof doc?.toObject === 'function' ? doc.toObject() : doc ?? {};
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
    url: logo.fileId
      ? `/api/startups/me/logo?v=${logo.fileId}`
      : null,
  };
}

function stageFallbackStatus(index, progress) {
  const count = AI_STAGE_DEFS.length;
  const low = (index * 100) / count;
  const high = ((index + 1) * 100) / count;

  if (progress >= 100 || progress >= high) return 'done';
  if (progress >= low) return 'active';
  return 'pending';
}

export function toJobView(job) {
  if (!job) return null;

  const source = plainDocument(job);
  const status = JOB_STATUSES.has(source.status)
    ? source.status
    : 'processing';
  const progress = Number.isFinite(source.progress)
    ? Math.max(0, Math.min(100, Math.round(source.progress)))
    : 0;
  const suppliedStages = Array.isArray(source.stages) ? source.stages : [];
  const stages = AI_STAGE_DEFS.map((definition, index) => {
    const supplied = suppliedStages.find(
      (stage) => stage?.key === definition.key
    );
    const stageStatus = STAGE_STATUSES.has(supplied?.status)
      ? supplied.status
      : stageFallbackStatus(index, progress);

    return {
      key: definition.key,
      label: definition.label,
      status: progress >= 100 ? 'done' : stageStatus,
    };
  });

  return {
    id: source._id ? String(source._id) : null,
    status,
    progress,
    stages,
    startedAt: source.startedAt ?? null,
    finishedAt: source.finishedAt ?? null,
    error: source.error
      ? { code: source.error.code, message: source.error.message }
      : null,
    summary: status === 'completed' ? buildJobSummary(source.result) : null,
    applied: Boolean(source.appliedAt),
  };
}

/**
 * Mock normal: 22 extracted / 1 missing / 1 flagged.
 * Mock empty:  0 extracted / 22 missing / 0 flagged.
 * 'seekingInvestment' is not part of the missing denominator.
 */
function buildJobSummary(result) {
  const accepted =
    result?.accepted && typeof result.accepted === 'object'
      ? result.accepted
      : {};
  const acceptedKeys = Object.keys(accepted);
  const countedKeys = AI_FIELD_KEYS.filter(
    (key) => key !== 'seekingInvestment'
  );
  const acceptedCounted = countedKeys.filter((key) =>
    Object.hasOwn(accepted, key)
  ).length;

  return {
    fieldsExtracted: acceptedKeys.length,
    fieldsMissing: countedKeys.length - acceptedCounted,
    fieldsFlagged: acceptedKeys.filter((key) => accepted[key]?.flag).length,
    slideCount: result?.meta?.slideCount ?? null,
    parser: result?.meta?.parser ?? null,
  };
}

/**
 * The single owner-view serializer. It loads the latest AnalysisJob for the
 * current deck so every owner response has the same `analysis` contract.
 */
export async function loadOwnerView(startupDoc, user) {
  const source = plainDocument(startupDoc);
  const step = source.setup?.currentStep ?? source.setupStep ?? 'upload';
  const profile = normalizeProfile(source.profile ?? {});
  const fieldMeta = plainFieldMeta(source.fieldMeta);
  const slug = source.slug ?? null;
  const deckFileId = source.deck?.fileId ?? null;

  let analysis = null;

  if (source._id && deckFileId) {
    const latestJob = await AnalysisJob.findOne({
      startupId: source._id,
      deckFileId,
    }).sort({ createdAt: -1 });

    analysis = toJobView(latestJob);
  }

  const storedLastAnalysis = source.lastAnalysis;
  const lastAnalysis =
    storedLastAnalysis &&
    deckFileId &&
    storedLastAnalysis.deckFileId === deckFileId
      ? {
          jobId: storedLastAnalysis.jobId
            ? String(storedLastAnalysis.jobId)
            : null,
          slideCount: storedLastAnalysis.slideCount ?? null,
          parser: storedLastAnalysis.parser ?? null,
          appliedAt: storedLastAnalysis.appliedAt ?? null,
        }
      : null;

  return {
    id: source._id ? String(source._id) : null,
    status: source.status ?? 'draft',
    slug,
    publishedAt: source.publishedAt ?? null,
    publicPath: slug ? `/startup/${slug}` : null,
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
      lastAnalysis,
    },
    deck: serializeDeck(source.deck),
    logo: serializeLogo(source.logo),
    completion: computeCompletion({
      profile,
      hasLogo: Boolean(source.logo),
      hasDeck: Boolean(source.deck),
    }),
    requiredMissing: missingRequired(profile),
    analysis,
    ownerDisplay: {
      name: user?.fullName ?? null,
      title: profile.company?.founderTitle ?? null,
    },
    revision: source.revision ?? 0,
    createdAt: source.createdAt ?? null,
    updatedAt: source.updatedAt ?? null,
  };
}

function hostOfUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function buildLogoUrl(source, { preview }) {
  const logo = source?.logo;
  if (!logo?.fileId) return null;
  if (preview || source?.status !== 'published' || !source?.slug) {
    return `/api/startups/me/logo?v=${logo.fileId}`;
  }
  return `/api/startups/${source.slug}/logo?v=${logo.fileId}`;
}

function normalizeLinks(profile) {
  const links = profile?.links ?? {};
  return {
    linkedinUrl: links.linkedinUrl ?? null,
    xUrl: links.xUrl ?? null,
    githubUrl: links.githubUrl ?? null,
  };
}

function normalizeMarket(profile) {
  const m = profile?.market ?? {};
  return {
    targetAudience: m.targetAudience ?? null,
    targetGeography: m.targetGeography ?? null,
    marketSizeSummary: m.marketSizeSummary ?? null,
    revenueModel: Array.isArray(m.revenueModel) ? m.revenueModel : [],
    tam: m.tam ?? null,
    sam: m.sam ?? null,
    som: m.som ?? null,
    marketSource: m.marketSource ?? null,
    icp: m.icp ?? null,
  };
}

function normalizeBusinessModel(profile) {
  const b = profile?.businessModel ?? {};
  return {
    pricingModels: Array.isArray(b.pricingModels) ? b.pricingModels : [],
    summary: b.summary ?? null,
    avgContractValueUsd: b.avgContractValueUsd ?? null,
    grossMarginPercent: b.grossMarginPercent ?? null,
    cacPaybackMonths: b.cacPaybackMonths ?? null,
    ltvCacRatio: b.ltvCacRatio ?? null,
    contractTerms: b.contractTerms ?? null,
  };
}

function normalizeTraction(profile) {
  if (profile?.basics?.stage !== 'launched') return null;
  const t = profile?.traction ?? {};
  return {
    totalRegisteredUsers: t.totalRegisteredUsers ?? null,
    monthlyActiveUsers: t.monthlyActiveUsers ?? null,
    mrrUsd: t.mrrUsd ?? null,
    momGrowthPercent: t.momGrowthPercent ?? null,
    enterprisePilots: t.enterprisePilots ?? null,
    pilotsNote: t.pilotsNote ?? null,
    netRetentionPercent: t.netRetentionPercent ?? null,
    retentionNote: t.retentionNote ?? null,
    mrrHistory: Array.isArray(t.mrrHistory) ? t.mrrHistory : [],
  };
}

function normalizeFunding(profile) {
  const f = profile?.funding ?? {};
  return {
    seekingInvestment: Boolean(f.seekingInvestment),
    amountRequestedUsd: f.amountRequestedUsd ?? null,
    equityOfferedPercent: f.equityOfferedPercent ?? null,
    useOfFunds: f.useOfFunds ?? null,
    roundType: f.roundType ?? null,
    instrument: f.instrument ?? null,
    valuationCapUsd: f.valuationCapUsd ?? null,
    minimumCheckUsd: f.minimumCheckUsd ?? null,
    closingDate: f.closingDate ?? null,
    committedUsd: f.committedUsd ?? null,
    backers: f.backers ?? null,
    previousFunding: f.previousFunding ?? null,
    useOfFundsAllocation: Array.isArray(f.useOfFundsAllocation)
      ? f.useOfFundsAllocation
      : [],
    runwayMonths: f.runwayMonths ?? null,
  };
}

function normalizeTechTeam(profile) {
  const t = profile?.techTeam ?? {};
  return {
    seekingTechTeam: Boolean(t.seekingTechTeam),
    rolesNeeded: Array.isArray(t.rolesNeeded) ? t.rolesNeeded : [],
    collaborationTypes: Array.isArray(t.collaborationTypes)
      ? t.collaborationTypes
      : [],
    compensationType: t.compensationType ?? null,
  };
}

function normalizeCompany(profile) {
  const c = profile?.company ?? {};
  return {
    location: c.location ?? null,
    foundedYear: c.foundedYear ?? null,
    foundedQuarter: c.foundedQuarter ?? null,
    employeesRange: c.employeesRange ?? null,
    legalEntityType: c.legalEntityType ?? null,
    certifications: Array.isArray(c.certifications) ? c.certifications : [],
  };
}

function normalizeLeadership(profile) {
  const l = profile?.leadership ?? {};
  return { members: Array.isArray(l.members) ? l.members : [] };
}

/**
 * Public view whitelist (A15.3). The ONLY serializer for public/profile preview.
 * `preview:true` returns the owner-preview variant.
 */
export function toPublicView(
  startupDoc,
  { viewerId = null, preview = false } = {}
) {
  const source = plainDocument(startupDoc);
  const profile = normalizeProfile(source.profile ?? {});
  const basics = profile.basics ?? {};
  const website = profile.website ?? {};
  const domainVerification = website.domainVerification ?? {};
  const currentHost = hostOfUrl(website.websiteUrl);
  const domainVerified =
    domainVerification.status === 'verified' &&
    Boolean(currentHost) &&
    domainVerification.host === currentHost;
  const ownerId = source.ownerId ? String(source.ownerId) : null;
  const viewer = viewerId ? String(viewerId) : null;
  const isOwner = Boolean(preview || (ownerId && viewer && ownerId === viewer));

  return {
    slug: source.slug ?? null,
    isOwner,
    publishedAt: source.publishedAt ?? null,
    name: basics.name ?? null,
    oneLineDescription: basics.oneLineDescription ?? null,
    category: basics.category ?? null,
    targetMarket: basics.targetMarket ?? null,
    stage: basics.stage ?? null,
    logoUrl: buildLogoUrl(source, { preview }),
    website: {
      websiteUrl: website.websiteUrl ?? null,
      productDemoUrl: website.productDemoUrl ?? null,
      domainVerified,
    },
    links: normalizeLinks(profile),
    problemSolution: {
      problemStatement: profile.problemSolution?.problemStatement ?? null,
      proposedSolution: profile.problemSolution?.proposedSolution ?? null,
      uvp: profile.problemSolution?.uvp ?? null,
      competitiveAdvantage:
        profile.problemSolution?.competitiveAdvantage ?? null,
    },
    market: normalizeMarket(profile),
    businessModel: normalizeBusinessModel(profile),
    traction: normalizeTraction(profile),
    funding: normalizeFunding(profile),
    techTeam: normalizeTechTeam(profile),
    company: normalizeCompany(profile),
    leadership: normalizeLeadership(profile),
    deck: source.deck
      ? {
          available: true,
          pageCount: source.deck.pageCount ?? null,
          locked: true,
        }
      : null,
    networkSignals:
      preview || isOwner ? null : getCompatibility(viewer, source),
  };
}
