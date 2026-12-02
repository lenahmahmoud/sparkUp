import User, { TERMS_VERSION } from '../models/User.js';
import {
  consumeToken,
  createToken,
  findToken,
} from '../services/authToken.service.js';
import { verifyGoogleCredential } from '../services/google.service.js';
import { fakeVerify, verifyPassword } from '../services/password.service.js';
import { LIMITS, consume, resetLimit } from '../services/rateLimit.service.js';
import { createSession } from '../services/session.service.js';
import {
  deleteUnverifiedUser,
  releaseEmailIfStale,
} from '../services/user.service.js';
import { AppError } from '../utils/AppError.js';
import { getClientIp } from '../utils/clientIp.js';
import { ok } from '../utils/respond.js';
import { serializeUser } from '../utils/serializeUser.js';

const invalidToken = () =>
  new AppError(400, 'TOKEN_INVALID_OR_EXPIRED', 'Token is invalid or expired');

const googleConflict = () =>
  new AppError(
    409,
    'GOOGLE_ACCOUNT_CONFLICT',
    'This Google account is already linked to another account'
  );

const pendingVerification = () =>
  new AppError(
    409,
    'ACCOUNT_PENDING_VERIFICATION',
    'Verify via the email we sent, or use Forgot password.'
  );

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');

const isDuplicateKey = (error) => error?.code === 11000;

async function consumeLimit(action, rawKey) {
  const { limit, windowSeconds } = LIMITS[action];
  return consume(action, rawKey, limit, windowSeconds);
}

async function authenticate(req, res, user, rememberMe) {
  await createSession(req, res, user._id, { type: 'full', rememberMe });

  return ok(res, {
    status: 'authenticated',
    user: serializeUser(user),
  });
}

// Sets googleId only while the field is absent. Resolves concurrent linking
// without ever overwriting a different Google account.
async function linkGoogleId(userId, googleId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const result = await User.updateOne(
        { _id: userId, googleId: { $exists: false } },
        { $set: { googleId } }
      );

      if (result.matchedCount === 1) return 'linked';
    } catch (error) {
      if (isDuplicateKey(error)) return 'conflict';
      throw error;
    }

    const current = await User.findById(userId).select('googleId');

    if (!current) return 'missing';
    if (current.googleId === googleId) return 'already';
    if (current.googleId) return 'conflict';
  }

  return 'conflict';
}

async function resolveExistingAccount(
  user,
  identity,
  rememberMe,
  req,
  res
) {
  if (user.googleId) {
    if (user.googleId === identity.googleId) {
      return {
        response: await authenticate(req, res, user, rememberMe),
      };
    }

    throw googleConflict();
  }

  if (!user.emailVerifiedAt) {
    if (!identity.authoritative) {
      throw pendingVerification();
    }

    const deleted = await deleteUnverifiedUser(user._id);

    if (deleted) return { continueSignup: true };

    // The account became verified while we were deleting it. Reload and
    // re-evaluate the existing-account cases instead of overwriting it.
    return { retry: true };
  }

  if (identity.authoritative) {
    const result = await linkGoogleId(user._id, identity.googleId);

    if (result === 'conflict') throw googleConflict();
    if (result === 'missing') return { continueSignup: true };

    const updated = await User.findById(user._id);

    if (!updated) return { continueSignup: true };

    return {
      response: await authenticate(req, res, updated, rememberMe),
    };
  }

  const linkToken = await createToken('google_link', {
    userId: user._id,
    email: user.email,
    googleId: identity.googleId,
  });

  return {
    response: ok(res, {
      status: 'link_required',
      linkToken,
      email: user.email,
    }),
  };
}

export async function google(req, res) {
  const { credential, rememberMe } = req.body;

  await consumeLimit('google-ip', getClientIp(req));

  const identity = await verifyGoogleCredential(credential);

  const byGoogleId = await User.findOne({ googleId: identity.googleId });

  if (byGoogleId) {
    return authenticate(req, res, byGoogleId, rememberMe);
  }

  let existing = await User.findOne({ email: identity.email });

  for (let attempt = 0; existing && attempt < 4; attempt += 1) {
    const resolution = await resolveExistingAccount(
      existing,
      identity,
      rememberMe,
      req,
      res
    );

    if (resolution.response) return resolution.response;
    if (resolution.continueSignup) {
      existing = null;
      break;
    }

    existing = await User.findOne({ email: identity.email });
  }

  if (existing) {
    throw googleConflict();
  }

  const signupToken = await createToken('google_signup', {
    email: identity.email,
    googleId: identity.googleId,
    fullName: identity.fullName,
  });

  return ok(res, {
    status: 'onboarding_required',
    signupToken,
    profile: {
      fullName: identity.fullName,
      email: identity.email,
    },
  });
}

export async function googleComplete(req, res) {
  const { signupToken, role, rememberMe } = req.body;

  await consumeLimit('google-ip', getClientIp(req));

  const token = await consumeToken('google_signup', signupToken);

  if (!token?.email || !token.googleId || !token.fullName) {
    throw invalidToken();
  }

  await releaseEmailIfStale(token.email);

  let user;

  try {
    user = await User.create({
      fullName: token.fullName,
      email: token.email,
      googleId: token.googleId,
      role,
      emailVerifiedAt: new Date(),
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

  await createSession(req, res, user._id, { type: 'full', rememberMe });

  return ok(
    res,
    {
      status: 'authenticated',
      user: serializeUser(user),
    },
    201
  );
}

export async function googleLink(req, res) {
  const { linkToken, password, rememberMe } = req.body;
  const ip = getClientIp(req);

  await consumeLimit('google-ip', ip);

  const token = await findToken('google_link', linkToken);

  if (!token?.userId || !token.googleId) {
    throw invalidToken();
  }

  await consumeLimit('google-link', String(token.userId));

  const user = await User.findById(token.userId).select('+passwordHash');

  if (!user || user.email !== token.email) {
    throw invalidToken();
  }

  if (typeof password !== 'string' || password.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Validation failed', {
      fields: { password: 'Password is required' },
    });
  }

  if (!user.passwordHash) {
    await fakeVerify(password);
    throw invalidCredentials();
  }

  const passwordMatches = await verifyPassword(user.passwordHash, password);

  if (!passwordMatches) {
    throw invalidCredentials();
  }

  const consumed = await consumeToken('google_link', linkToken);

  if (!consumed) {
    throw invalidToken();
  }

  if (user.googleId && user.googleId !== consumed.googleId) {
    throw googleConflict();
  }

  if (!user.googleId) {
    const result = await linkGoogleId(consumed.userId, consumed.googleId);

    if (result === 'conflict' || result === 'missing') {
      throw googleConflict();
    }
  }

  const updated = await User.findById(consumed.userId);

  if (!updated) {
    throw invalidToken();
  }

  await resetLimit('google-link', String(consumed.userId));

  return authenticate(req, res, updated, rememberMe);
}
