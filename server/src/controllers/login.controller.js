import User from '../models/User.js';
import { fakeVerify, verifyPassword } from '../services/password.service.js';
import { LIMITS, consume, resetLimit } from '../services/rateLimit.service.js';
import {
  createSession,
  destroyCurrentSession,
} from '../services/session.service.js';
import { AppError } from '../utils/AppError.js';
import { getClientIp } from '../utils/clientIp.js';
import { ok } from '../utils/respond.js';
import { serializeUser } from '../utils/serializeUser.js';

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');

async function consumeLimit(action, rawKey) {
  const { limit, windowSeconds } = LIMITS[action];
  return consume(action, rawKey, limit, windowSeconds);
}

export async function login(req, res) {
  const { email, password, rememberMe } = req.body;
  const ip = getClientIp(req);
  const loginKey = `${email}|${ip}`;

  await consumeLimit('login-ip', ip);
  await consumeLimit('login', loginKey);

  const user = await User.findOne({ email }).select('+passwordHash');

  if (!user || !user.passwordHash) {
    await fakeVerify(password);
    throw invalidCredentials();
  }

  const passwordMatches = await verifyPassword(user.passwordHash, password);

  if (!passwordMatches) {
    throw invalidCredentials();
  }

  await resetLimit('login', loginKey);

  if (!user.emailVerifiedAt) {
    await createSession(req, res, user._id, { type: 'pending', rememberMe });
    throw new AppError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Email is not verified',
      { email: user.email }
    );
  }

  await createSession(req, res, user._id, { type: 'full', rememberMe });

  return ok(res, {
    status: 'authenticated',
    user: serializeUser(user),
  });
}

export async function logout(req, res) {
  await destroyCurrentSession(req, res);
  return ok(res, {});
}
