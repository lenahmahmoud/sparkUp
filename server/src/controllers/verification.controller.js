import Session from '../models/Session.js';
import User from '../models/User.js';
import {
  consumeToken,
  createToken,
  deleteUserTokens,
} from '../services/authToken.service.js';
import { sendVerificationEmail } from '../services/email.service.js';
import { LIMITS, consume } from '../services/rateLimit.service.js';
import { createSession } from '../services/session.service.js';
import { releaseEmailIfStale } from '../services/user.service.js';
import { AppError } from '../utils/AppError.js';
import { ok } from '../utils/respond.js';
import { serializeUser } from '../utils/serializeUser.js';

const invalidToken = () =>
  new AppError(400, 'TOKEN_INVALID_OR_EXPIRED', 'Token is invalid or expired');

const isDuplicateKey = (error) => error?.code === 11000;

async function consumeLimit(action, rawKey) {
  const { limit, windowSeconds } = LIMITS[action];
  return consume(action, rawKey, limit, windowSeconds);
}

async function sendVerification(user, token) {
  try {
    await sendVerificationEmail({
      to: user.email,
      fullName: user.fullName,
      token,
    });
    return true;
  } catch (error) {
    console.error(`[email] verification send failed: ${error?.name ?? 'Error'}`);
    return false;
  }
}

export async function verifyEmail(req, res) {
  const token = await consumeToken('verify_email', req.body.token);

  if (!token?.userId) {
    throw invalidToken();
  }

  await User.updateOne(
    { _id: token.userId, email: token.email, emailVerifiedAt: null },
    { $set: { emailVerifiedAt: new Date() } }
  );

  const user = await User.findOne({
    _id: token.userId,
    email: token.email,
    emailVerifiedAt: { $ne: null },
  });

  if (!user) {
    throw invalidToken();
  }

  const currentIsPending = Boolean(req.auth)
    && req.auth.session.type === 'pending'
    && String(req.auth.session.userId) === String(user._id);
  const rememberMe = currentIsPending
    ? Boolean(req.auth.session.rememberMe)
    : false;

  await Promise.all([
    Session.deleteMany({ userId: user._id, type: 'pending' }),
    deleteUserTokens(user._id, 'verify_email'),
  ]);

  if (currentIsPending) {
    await createSession(req, res, user._id, { type: 'full', rememberMe });

    return ok(res, { loggedIn: true, user: serializeUser(user) });
  }

  return ok(res, { loggedIn: false, user: serializeUser(user) });
}

export async function resendVerification(req, res) {
  const { user } = req.auth;

  await consumeLimit('resend-cooldown', String(user._id));
  await consumeLimit('resend-hour', String(user._id));

  const token = await createToken('verify_email', {
    userId: user._id,
    email: user.email,
    fullName: user.fullName,
  });

  const emailSent = await sendVerification(user, token);

  if (!emailSent) {
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Email could not be sent');
  }

  return ok(res, { emailSent: true });
}

export async function changeEmail(req, res) {
  const { user, session } = req.auth;
  const newEmail = req.body.email;

  if (newEmail === user.email) {
    throw new AppError(400, 'SAME_EMAIL', 'Email is the same');
  }

  await consumeLimit('change-email', String(user._id));
  await consumeLimit('register-email', newEmail);
  await releaseEmailIfStale(newEmail);

  let result;

  try {
    result = await User.updateOne(
      { _id: user._id, emailVerifiedAt: null },
      { $set: { email: newEmail, pendingSince: new Date() } }
    );
  } catch (error) {
    if (isDuplicateKey(error)) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_REGISTERED',
        'Email is already registered'
      );
    }

    throw error;
  }

  if (!result || result.matchedCount === 0) {
    throw new AppError(409, 'ALREADY_VERIFIED', 'Email is already verified');
  }

  await deleteUserTokens(user._id);
  await Session.deleteMany({ userId: user._id, _id: { $ne: session._id } });

  const updated = await User.findById(user._id);

  if (!updated) {
    throw new AppError(409, 'ALREADY_VERIFIED', 'Email is already verified');
  }

  const token = await createToken('verify_email', {
    userId: updated._id,
    email: updated.email,
    fullName: updated.fullName,
  });

  const emailSent = await sendVerification(updated, token);

  return ok(res, { user: serializeUser(updated), emailSent });
}
