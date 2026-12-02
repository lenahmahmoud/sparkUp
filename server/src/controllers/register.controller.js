import User, { TERMS_VERSION } from '../models/User.js';
import { createToken } from '../services/authToken.service.js';
import { sendVerificationEmail } from '../services/email.service.js';
import { hashPassword } from '../services/password.service.js';
import { LIMITS, consume } from '../services/rateLimit.service.js';
import { createSession } from '../services/session.service.js';
import { releaseEmailIfStale } from '../services/user.service.js';
import { AppError } from '../utils/AppError.js';
import { getClientIp } from '../utils/clientIp.js';
import { ok } from '../utils/respond.js';
import { serializeUser } from '../utils/serializeUser.js';

const isDuplicateKey = (error) => error?.code === 11000;

async function consumeLimit(action, rawKey) {
  const { limit, windowSeconds } = LIMITS[action];
  return consume(action, rawKey, limit, windowSeconds);
}

export async function register(req, res) {
  const { fullName, email, password, role } = req.body;

  await consumeLimit('register-ip', getClientIp(req));
  await consumeLimit('register-email', email);
  await releaseEmailIfStale(email);

  const passwordHash = await hashPassword(password);

  let user;

  try {
    user = await User.create({
      fullName,
      email,
      passwordHash,
      role,
      termsAcceptedAt: new Date(),
      termsVersion: TERMS_VERSION,
    });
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

  await createSession(req, res, user._id, { type: 'pending' });

  const token = await createToken('verify_email', {
    userId: user._id,
    email: user.email,
    fullName: user.fullName,
  });

  let emailSent = true;

  try {
    await sendVerificationEmail({
      to: user.email,
      fullName: user.fullName,
      token,
    });
  } catch (error) {
    emailSent = false;
    console.error(`[email] verification send failed: ${error?.name ?? 'Error'}`);
  }

  return ok(
    res,
    {
      status: 'pending_verification',
      user: serializeUser(user),
      emailSent,
    },
    201
  );
}
