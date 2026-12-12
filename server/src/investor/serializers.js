import * as C from './constants.js';
import { countryName } from './countries.js';
import {
  computeReadiness,
  isOrgType,
  normalizeProfile,
  requiredIssues,
  sweetSpotUsd,
} from './fields.js';
import { sortInvestments, summarizeInvestments } from './investments.js';
import { getInvestorCompatibility, getInvestorMatchSummary } from '../services/matching/investorMock.js';

function plain(doc) {
  return typeof doc?.toObject === 'function' ? doc.toObject() : doc ?? {};
}

export function getTrackNoPreviousInvestments(profile) {
  return Boolean(profile?.track?.noPreviousInvestments);
}

export function getIdentityClassification(profile) {
  return profile?.identity?.classification ?? null;
}

export function getOrganizationFirmName(profile) {
  return profile?.organization?.firmName ?? null;
}

export function getTicketMinCheckUsd(profile) {
  return profile?.ticket?.minCheckUsd ?? null;
}

export function getTicketMaxCheckUsd(profile) {
  return profile?.ticket?.maxCheckUsd ?? null;
}

export function getDisplayName(profile, user) {
  if (isOrgType(profile)) {
    return profile?.organization?.firmName || user?.fullName || null;
  }
  return user?.fullName || null;
}

function buildDerived(profile) {
  const selectedStages = Array.isArray(profile?.preferences?.stages) ? profile.preferences.stages : [];
  const selectedSectors = Array.isArray(profile?.preferences?.sectors) ? profile.preferences.sectors : [];
  const customSectors = Array.isArray(profile?.preferences?.customSectors) ? profile.preferences.customSectors : [];
  const countries = Array.isArray(profile?.geographic?.countries) ? profile.geographic.countries : [];

  return {
    classificationLabel: C.CLASSIFICATION_LABELS[profile?.identity?.classification] ?? null,
    orgSectionActive: isOrgType(profile) || Boolean(profile?.organization?.firmName),
    sweetSpotUsd: sweetSpotUsd(profile),
    stageLabels: C.STAGES.filter((s) => selectedStages.includes(s)).map((s) => C.STAGE_LABELS[s] ?? s),
    sectorLabels: [
      ...C.SECTOR_KEYS.filter((k) => selectedSectors.includes(k)).map((k) => C.SECTORS[k] ?? k),
      ...customSectors,
    ],
    countries: countries.map((code) => ({ code, name: countryName(code) })),
  };
}

function serializeInvestmentPublic(inv) {
  return {
    id: inv?.id ?? null,
    companyName: inv?.companyName ?? null,
    websiteUrl: inv?.websiteUrl ?? null,
    stage: inv?.stage ?? null,
    investedYear: inv?.investedYear ?? null,
    sectors: Array.isArray(inv?.sectors) ? inv.sectors : [],
    description: inv?.description ?? null,
    roles: Array.isArray(inv?.roles) ? inv.roles : [],
    status: inv?.status ?? null,
    statusNote: inv?.statusNote ?? null,
  };
}

export function loadOwnerView(doc, user) {
  const source = plain(doc);
  const profile = normalizeProfile(source.profile ?? {});
  const investments = sortInvestments(Array.isArray(source.investments) ? source.investments : []);
  const trackRecord = summarizeInvestments(investments);
  const requiredMissing = requiredIssues(profile);
  const readinessBase = computeReadiness({
    profile,
    investmentsCount: investments.length,
  });
  const currentStep = source.setup?.currentStep ?? 'overview';
  const furthestStep = source.setup?.furthestStep ?? 'overview';
  const published = source.status === 'published';
  const discoverable = source.discoverable !== false;
  const matchSummary = getInvestorMatchSummary({
    investorId: source._id ? String(source._id) : '',
    discoverable,
  });
  const slug = source.slug ?? null;

  return {
    id: source._id ? String(source._id) : null,
    status: source.status ?? 'draft',
    slug,
    publishedAt: source.publishedAt ?? null,
    publicPath: slug ? `/investor/${slug}` : null,
    discoverable,
    setup: {
      currentStep,
      stepNumber: C.STEP_NUMBER[currentStep] ?? null,
      furthestStep,
      furthestStepNumber: C.STEP_NUMBER[furthestStep] ?? null,
      lastSavedAt: source.setup?.lastSavedAt ?? null,
    },
    account: {
      fullName: user?.fullName ?? null,
    },
    profile,
    investments,
    trackRecord,
    derived: buildDerived(profile),
    readiness: {
      percent: readinessBase.percent,
      missing: readinessBase.missing,
      essentialComplete: requiredMissing.length === 0,
    },
    requiredMissing,
    matching: published
      ? {
          dealflowActive: Boolean(discoverable),
          matchedStartupsCount: matchSummary.matchedStartupsCount,
          source: 'mock',
        }
      : null,
    revision: source.revision ?? 0,
    createdAt: source.createdAt ?? null,
    updatedAt: source.updatedAt ?? null,
  };
}

export function toPublicView(doc, { viewerId = null, preview = false, ownerUser = null } = {}) {
  const source = plain(doc);
  const profile = normalizeProfile(source.profile ?? {});
  const investments = sortInvestments(Array.isArray(source.investments) ? source.investments : []).map(serializeInvestmentPublic);
  const trackRecord = summarizeInvestments(Array.isArray(source.investments) ? source.investments : []);
  const isOwner = Boolean(preview || (viewerId && source.ownerId && String(viewerId) === String(source.ownerId)));
  const investorId = source._id ? String(source._id) : '';
  const ownerFullName = ownerUser?.fullName ?? null;

  return {
    slug: source.slug ?? null,
    isOwner,
    publishedAt: source.publishedAt ?? null,
    displayName: getDisplayName(profile, ownerUser),
    fullName: ownerFullName,
    classification: profile.identity.classification ?? null,
    classificationLabel: C.CLASSIFICATION_LABELS[profile.identity.classification] ?? null,
    professionalTitle: profile.identity.professionalTitle ?? null,
    location: profile.identity.location ?? null,
    bio: profile.identity.bio ?? null,
    organization: (isOrgType(profile) || Boolean(profile?.organization?.firmName))
      ? {
          firmName: profile.organization.firmName ?? null,
          representativeName: profile.organization.representativeName ?? null,
          representativeTitle: profile.organization.representativeTitle ?? null,
          bio: profile.organization.bio ?? null,
        }
      : null,
    ticket: {
      currency: profile.ticket.currency ?? 'USD',
      minCheckUsd: profile.ticket.minCheckUsd ?? null,
      maxCheckUsd: profile.ticket.maxCheckUsd ?? null,
      sweetSpotUsd: sweetSpotUsd(profile),
      followOnInvestments: Boolean(profile.ticket.followOnInvestments),
      annualDeploymentTarget: profile.ticket.annualDeploymentTarget ?? null,
    },
    preferences: {
      stages: (profile.preferences.stages || []).map((key) => ({ key, label: C.STAGE_LABELS[key] ?? key })),
      sectors: [
        ...(profile.preferences.sectors || []).map((key) => ({ key, label: C.SECTORS[key] ?? key })),
        ...(profile.preferences.customSectors || []).map((label) => ({ key: null, label })),
      ],
      keywords: profile.preferences.keywords || [],
    },
    geographic: {
      scope: profile.geographic.scope ?? null,
      scopeLabel: C.SCOPE_LABELS[profile.geographic.scope] ?? null,
      countries: (profile.geographic.countries || []).map((code) => ({ code, name: countryName(code) })),
    },
    links: {
      linkedinUrl: profile.links.linkedinUrl ?? null,
      personalWebsiteUrl: profile.links.personalWebsiteUrl ?? null,
      companyWebsiteUrl: profile.links.companyWebsiteUrl ?? null,
      xUrl: profile.links.xUrl ?? null,
    },
    investments,
    trackRecord: {
      count: trackRecord.count,
      exits: trackRecord.exits,
      noPreviousInvestments: Boolean(profile.track.noPreviousInvestments),
    },
    networkSignals:
      preview || isOwner
        ? null
        : getInvestorCompatibility(String(viewerId ?? ''), investorId),
  };
}

// kept for Phase 0 compatibility
export function serializeInvestorOwner(investor) {
  if (!investor) return null;
  return loadOwnerView(investor, null);
}

export function serializeInvestorPublic(investor) {
  if (!investor) return null;
  return { slug: investor.slug ?? null };
}
