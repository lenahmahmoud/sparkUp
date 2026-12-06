import Startup from '../models/Startup.js';
import { ok } from '../utils/respond.js';
import { serializePublicStartup } from '../utils/serializePublicStartup.js';
import { startupError } from '../utils/startupErrors.js';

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
  const startup = await Startup.findOne({
    slug: req.params.slug,
    status: 'published',
  }).lean();

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  return ok(res, { startup: serializePublicStartup(startup) });
}

export async function getPublicStartupLogo(req, res) {
  const startup = await Startup.findOne({
    slug: req.params.slug,
    status: 'published',
  }).lean();

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  if (!startup.logo) {
    throw startupError('LOGO_NOT_FOUND');
  }

  // The storage service is added in a later phase. Until then the public logo
  // endpoint cannot stream bytes and reports the asset as unavailable.
  throw startupError('LOGO_NOT_FOUND');
}
