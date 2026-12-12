import Investor from '../models/Investor.model.js';
import User from '../models/User.js';
import { ok } from '../utils/respond.js';
import { investorError } from '../utils/investorErrors.js';
import { toPublicView } from '../investor/serializers.js';

// Phase 6: validate the raw param before Mongoose applies its lowercase setter.
// Invalid, uppercase, or over-long slugs must look exactly like an unknown slug.
const PUBLIC_SLUG_PATTERN = /^[a-z0-9-]{1,40}$/;

export async function getPublicInvestor(req, res) {
  const { slug } = req.params;
  if (!PUBLIC_SLUG_PATTERN.test(slug ?? '')) {
    throw investorError('INVESTOR_NOT_FOUND');
  }

  const doc = await Investor.findOne({ slug, status: 'published' });
  if (!doc) {
    throw investorError('INVESTOR_NOT_FOUND');
  }

  const viewerId = req.user?._id ? String(req.user._id) : null;
  const isOwner = viewerId && String(doc.ownerId) === viewerId;
  if (!doc.discoverable && !isOwner) {
    throw investorError('INVESTOR_NOT_FOUND');
  }

  const ownerUser = await User.findById(doc.ownerId).select('fullName');
  const view = toPublicView(doc, { viewerId, preview: false, ownerUser });

  return ok(res, { investor: view });
}
