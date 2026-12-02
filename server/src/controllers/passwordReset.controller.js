import User from '../models/User.js';
import {
  consumeToken,
  createToken,
  deleteUserTokens,
  findToken,
} from '../services/authToken.service.js';
import {
  sendPasswordChangedEmail,
  sendPasswordResetEmail,
} from '../services/email.service.js';
import { hashPassword, verifyPassword } from '../services/password.service.js';
import { LIMITS, consume } from '../services/rateLimit.service.js';
import {
  clearSessionCookie,
  destroyAllSessions,
} from '../services/session.service.js';
import { AppError } from '../utils/AppError.js';
import { runInBackground } from '../utils/background.js';
import { getClientIp } from '../utils/clientIp.js';
import { ok } from '../utils/respond.js';

const FORGOT_MESSAGE =
  'If an account exists for this email, we sent a reset link.';

const invalidToken = () =>
  new AppError(400, 'TOKEN_INVALID_OR_EXPIRED', 'Token is invalid or expired');

async function consumeLimit(action, rawKey) {
  const { limit, windowSeconds } = LIMITS[action];
  return consume(action, rawKey, limit, windowSeconds);
}

async function findResetUser(token) {
  if (!token?.userId) return null;

  return User.findOne({ _id: token.userId, email: token.email }).select(
    '+passwordHash'
  );
}

export async function forgotPassword(req, res) {
  const { email } = req.body;
  const ip = getClientIp(req);

  await consumeLimit('forgot-ip', ip);
  await consumeLimit('forgot-cooldown', email);
  await consumeLimit('forgot-hour', email);

  runInBackground(
    (async () => {
      const user = await User.findOne({ email });

      if (!user) return;

      const token = await createToken('reset_password', {
        userId: user._id,
        email: user.email,
        fullName: user.fullName,
      });

      await sendPasswordResetEmail({
        to: user.email,
        fullName: user.fullName,
        token,
      });
    })()
  );

  return ok(res, { message: FORGOT_MESSAGE });
}

export async function validateResetToken(req, res) {
  await consumeLimit('reset-ip', getClientIp(req));

  const token = await findToken('reset_password', req.body.token);
  const user = await findResetUser(token);

  if (!user) {
    throw invalidToken();
  }

  return ok(res, { valid: true });
}

export async function resetPassword(req, res) {
  const { token: rawToken, password } = req.body;

  await consumeLimit('reset-ip', getClientIp(req));

  const token = await findToken('reset_password', rawToken);
  const user = await findResetUser(token);

  if (!user) {
    throw invalidToken();
  }

  if (user.passwordHash && (await verifyPassword(user.passwordHash, password))) {
    throw new AppError(
      400,
      'SAME_PASSWORD',
      'New password must be different from the current password'
    );
  }

  const passwordHash = await hashPassword(password);
  const consumed = await consumeToken('reset_password', rawToken);

  if (!consumed) {
    throw invalidToken();
  }

  const updated = await User.updateOne(
    { _id: consumed.userId, email: consumed.email },
    { $set: { passwordHash } }
  );

  if (!updated || updated.matchedCount === 0) {
    throw invalidToken();
  }

  await User.updateOne(
    {
      _id: consumed.userId,
      email: consumed.email,
      emailVerifiedAt: null,
    },
    { $set: { emailVerifiedAt: new Date() } }
  );

  const currentUserId = req.auth?.session?.userId;
  const clearCurrentCookie = Boolean(currentUserId)
    && String(currentUserId) === String(consumed.userId);

  await destroyAllSessions(consumed.userId);
  await deleteUserTokens(consumed.userId);

  if (clearCurrentCookie) {
    clearSessionCookie(res);
  }

  try {
    await sendPasswordChangedEmail({
      to: user.email,
      fullName: user.fullName,
    });
  } catch (error) {
    console.error(
      `[email] password changed send failed: ${error?.name ?? 'Error'}`
    );
  }

  return ok(res, { passwordReset: true });
}
