import Startup from '../models/Startup.js';
import { toPublicView } from '../startup/serializers.js';
import { sendLogo } from '../utils/sendLogo.js';
import { ok } from '../utils/respond.js';
import { startupError } from '../utils/startupErrors.js';

// Slugs are lowercase [a-z0-9-], 1-40 chars. Anything else is treated as an
// unknown slug (404) so the public route never reveals slug rules.
const PUBLIC_SLUG_PATTERN = /^[a-z0-9-]{1,40}$/;

function serializeOwnStartupSummary(startup) {
  return {
    id: String(startup._id),
    status: startup.status,
    setupStep: startup.setupStep,
    slug: startup.slug ?? null,
    revision: startup.revision ?? 0,
  };
}

export async function getMyStartup(req, res) {
  const startup = await Startup.findOne({ ownerId: req.user._id }).lean();

  return ok(res, {
    startup: startup ? serializeOwnStartupSummary(startup) : null,
  });
}

// Temporary Phase 0 parser probe. The real profile update is implemented in a
// later phase; this keeps the 100 KB route-level parser testable now.
export async function patchMyProfile(req, res) {
  return ok(res, { startup: null });
}

export async function getPublicStartup(req, res) {
  const { slug } = req.params;

  if (!PUBLIC_SLUG_PATTERN.test(slug)) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  const startup = await Startup.findOne({
    slug,
    status: 'published',
  }).lean();

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  return ok(res, {
    startup: toPublicView(startup, { viewerId: req.user._id }),
  });
}

export async function getPublicStartupLogo(req, res) {
  const { slug } = req.params;

  if (!PUBLIC_SLUG_PATTERN.test(slug)) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  const startup = await Startup.findOne({
    slug,
    status: 'published',
  }).lean();

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  if (!startup.logo) {
    throw startupError('LOGO_NOT_FOUND');
  }

  return sendLogo(res, startup.logo);
}
