import AuthToken from '../models/AuthToken.js';
import { randomToken, sha256 } from '../utils/crypto.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export const TOKEN_TYPES = Object.freeze([
  'verify_email',
  'reset_password',
  'google_signup',
  'google_link',
]);

const TOKEN_LIFETIMES_MS = Object.freeze({
  verify_email: 24 * HOUR_MS,
  reset_password: HOUR_MS,
  google_signup: 10 * MINUTE_MS,
  google_link: 10 * MINUTE_MS,
});

function lifetimeFor(type) {
  const lifetime = TOKEN_LIFETIMES_MS[type];

  if (!lifetime) {
    throw new Error(`Unsupported auth token type: ${type}`);
  }

  return lifetime;
}

export async function createToken(
  type,
  { userId, email, googleId, fullName } = {}
) {
  const lifetime = lifetimeFor(type);

  if (type === 'google_signup') {
    if (!googleId) {
      throw new Error('googleId is required for google_signup tokens');
    }

    await AuthToken.deleteMany({ type, googleId });
  } else if (userId) {
    await AuthToken.deleteMany({ userId, type });
  }

  const raw = randomToken();

  await AuthToken.create({
    type,
    tokenHash: sha256(raw),
    userId: userId ?? undefined,
    email,
    googleId: googleId || undefined,
    fullName: fullName || undefined,
    expiresAt: new Date(Date.now() + lifetime),
  });

  return raw;
}

export async function findToken(type, raw) {
  if (!raw) return null;

  return AuthToken.findOne({
    tokenHash: sha256(raw),
    type,
    expiresAt: { $gt: new Date() },
  });
}

export async function consumeToken(type, raw) {
  if (!raw) return null;

  return AuthToken.findOneAndDelete({
    tokenHash: sha256(raw),
    type,
    expiresAt: { $gt: new Date() },
  });
}

export async function deleteUserTokens(userId, type) {
  const query = { userId };

  if (type) query.type = type;

  await AuthToken.deleteMany(query);
}
