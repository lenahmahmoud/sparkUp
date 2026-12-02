import { env } from '../config/env.js';
import Session from '../models/Session.js';
import User from '../models/User.js';
import { randomToken, sha256 } from '../utils/crypto.js';

export const SESSION_COOKIE = 'su_session';

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_SESSION_MS = DAY_MS;
const REMEMBERED_SESSION_MS = 30 * DAY_MS;
const PENDING_SESSION_MS = DAY_MS;

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: env.NODE_ENV === 'production',
  };
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

export async function createSession(req, res, userId, { type, rememberMe = false } = {}) {
  const incoming = req.cookies?.[SESSION_COOKIE];

  if (incoming) {
    await Session.deleteOne({ tokenHash: sha256(incoming) });
  }

  const remembered = type === 'full' && Boolean(rememberMe);
  const lifetime = type === 'full'
    ? remembered
      ? REMEMBERED_SESSION_MS
      : FULL_SESSION_MS
    : PENDING_SESSION_MS;

  const raw = randomToken();
  const session = await Session.create({
    userId,
    tokenHash: sha256(raw),
    type,
    rememberMe: type === 'full' ? remembered : false,
    expiresAt: new Date(Date.now() + lifetime),
  });

  const options = cookieOptions();

  if (remembered) {
    options.maxAge = REMEMBERED_SESSION_MS;
  }

  res.cookie(SESSION_COOKIE, raw, options);

  return session;
}

export async function destroyCurrentSession(req, res) {
  const raw = req.cookies?.[SESSION_COOKIE];

  if (raw) {
    await Session.deleteOne({ tokenHash: sha256(raw) });
  }

  clearSessionCookie(res);
  req.auth = null;
}

export async function destroyAllSessions(userId) {
  await Session.deleteMany({ userId });
}

export async function findSession(rawCookie) {
  if (!rawCookie) return null;

  const session = await Session.findOne({
    tokenHash: sha256(rawCookie),
    expiresAt: { $gt: new Date() },
  });

  if (!session) return null;

  const user = await User.findById(session.userId);
  if (!user) return null;

  return { session, user };
}
