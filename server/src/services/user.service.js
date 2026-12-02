import AuthToken from '../models/AuthToken.js';
import Session from '../models/Session.js';
import User from '../models/User.js';

export const STALE_PENDING_MS = 24 * 60 * 60 * 1000;

async function deleteRelatedAuthState(userId) {
  await Promise.all([
    Session.deleteMany({ userId }),
    AuthToken.deleteMany({ userId }),
  ]);
}

export async function deleteUnverifiedUser(userId) {
  const result = await User.deleteOne({ _id: userId, emailVerifiedAt: null });

  if (result.deletedCount === 0) return false;

  await deleteRelatedAuthState(userId);
  return true;
}

export async function releaseEmailIfStale(email) {
  const normalized = String(email).trim().toLowerCase();
  const cutoff = new Date(Date.now() - STALE_PENDING_MS);

  const user = await User.findOneAndDelete({
    email: normalized,
    emailVerifiedAt: null,
    pendingSince: { $lt: cutoff },
  });

  if (!user) return false;

  await deleteRelatedAuthState(user._id);
  return true;
}
