import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/index.js';
import AuthToken from '../src/models/AuthToken.js';
import RateLimit from '../src/models/RateLimit.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';
import { createToken } from '../src/services/authToken.service.js';
import {
  clearOutbox,
  failNextSend,
  outbox,
} from '../src/services/email.service.js';
import {
  hashPassword,
  verifyPassword,
} from '../src/services/password.service.js';
import { flushBackground } from '../src/utils/background.js';
import { sha256 } from '../src/utils/crypto.js';

const CLIENT_URL = 'http://localhost:5173';
const PASSWORD = 'StrongPass1';
const NEW_PASSWORD = 'NewStrong2';

let passwordHash;
let counter = 0;

const uniqueEmail = (prefix = 'phase5') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

const withCsrf = (req) =>
  req.set('origin', CLIENT_URL).set('content-type', 'application/json');

const post = (client, url, body = {}) => withCsrf(client.post(url)).send(body);
const get = (client, url) => client.get(url).set('origin', CLIENT_URL);

const sessionCookie = (res) =>
  (res.headers['set-cookie'] ?? []).find((cookie) =>
    cookie.startsWith('su_session=')
  ) ?? null;

const cookieValue = (cookie) => {
  if (!cookie) return null;
  return cookie.split(';')[0].split('=')[1];
};

const tokenFromMessage = (message) => {
  const match = message.text.match(/#token=([^\s]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

const lastResetToken = () => tokenFromMessage(outbox[outbox.length - 1]);

const makeUser = async ({
  verified = true,
  withPassword = true,
  email = uniqueEmail(),
  googleId,
  role = 'entrepreneur',
} = {}) => {
  const data = {
    fullName: 'Phase Five User',
    email,
    role,
    termsAcceptedAt: new Date(),
    termsVersion: '1.0',
  };

  if (verified) data.emailVerifiedAt = new Date();
  if (withPassword) data.passwordHash = passwordHash;
  if (googleId) data.googleId = googleId;

  return User.create(data);
};

const issueResetToken = (user) =>
  createToken('reset_password', {
    userId: user._id,
    email: user.email,
    fullName: user.fullName,
  });

const forgot = (client, email) =>
  post(client, '/api/auth/forgot-password', { email });

const validateReset = (client, token) =>
  post(client, '/api/auth/reset-password/validate', { token });

const reset = (
  client,
  token,
  password = NEW_PASSWORD,
  confirmPassword = password
) =>
  post(client, '/api/auth/reset-password', {
    token,
    password,
    confirmPassword,
  });

const login = (client, email, password = PASSWORD) =>
  post(client, '/api/auth/login', { email, password });

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  clearOutbox();
});

afterEach(async () => {
  await flushBackground();
  vi.restoreAllMocks();
});

describe('Phase 5 forgot password', () => {
  it('returns the same neutral response and emails only an existing account', async () => {
    const user = await makeUser();
    const unknownEmail = uniqueEmail('missing');

    const known = await forgot(
      request(app),
      `  ${user.email.toUpperCase()}  `
    );
    const unknown = await forgot(request(app), unknownEmail);

    expect(known.status).toBe(200);
    expect(known.body).toEqual({
      success: true,
      data: {
        message: 'If an account exists for this email, we sent a reset link.',
      },
    });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);

    await flushBackground();

    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(user.email);
    expect(outbox[0].subject).toBe('Reset your SparkUp password');

    const token = lastResetToken();
    expect(token).toBeTruthy();
    expect(
      await AuthToken.countDocuments({
        userId: user._id,
        type: 'reset_password',
      })
    ).toBe(1);
    expect(
      await AuthToken.countDocuments({
        email: unknownEmail,
        type: 'reset_password',
      })
    ).toBe(0);
  });

  it('supports unverified accounts', async () => {
    const user = await makeUser({ verified: false });

    const res = await forgot(request(app), user.email);
    expect(res.status).toBe(200);

    await flushBackground();

    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(user.email);
    expect(await validateReset(request(app), lastResetToken())).toMatchObject({
      status: 200,
      body: { success: true, data: { valid: true } },
    });
  });

  it('supports Google-only accounts', async () => {
    const user = await makeUser({
      withPassword: false,
      googleId: `google-only-${Date.now()}-${++counter}`,
    });

    const res = await forgot(request(app), user.email);
    expect(res.status).toBe(200);

    await flushBackground();

    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(user.email);
    expect(await validateReset(request(app), lastResetToken())).toMatchObject({
      status: 200,
      body: { success: true, data: { valid: true } },
    });
  });

  it('enforces the 60-second cooldown for known and unknown emails', async () => {
    const user = await makeUser();
    const unknownEmail = uniqueEmail('cooldown-missing');

    expect((await forgot(request(app), user.email)).status).toBe(200);
    const knownBlocked = await forgot(request(app), user.email);
    expect(knownBlocked.status).toBe(429);
    expect(knownBlocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(knownBlocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    expect((await forgot(request(app), unknownEmail)).status).toBe(200);
    const unknownBlocked = await forgot(request(app), unknownEmail);
    expect(unknownBlocked.status).toBe(429);
    expect(unknownBlocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(unknownBlocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    await flushBackground();
    expect(outbox).toHaveLength(1);
  });

  it('enforces the hourly email limit when the cooldown is cleared', async () => {
    const email = uniqueEmail('hourly');
    const cooldownKey = `forgot-cooldown:${sha256(email)}`;

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await forgot(request(app), email);
      expect(res.status).toBe(200);
      await RateLimit.deleteOne({ key: cooldownKey });
    }

    const blocked = await forgot(request(app), email);

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    await flushBackground();
    expect(outbox).toHaveLength(0);
  });

  it('keeps the neutral response when the background email fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await makeUser();
    failNextSend();

    const res = await forgot(request(app), user.email);

    expect(res.status).toBe(200);
    expect(res.body.data.message).toBe(
      'If an account exists for this email, we sent a reset link.'
    );

    await flushBackground();

    expect(outbox).toHaveLength(0);
    expect(console.error).toHaveBeenCalled();
    expect(
      await AuthToken.countDocuments({
        userId: user._id,
        type: 'reset_password',
      })
    ).toBe(1);
  });
});

describe('Phase 5 reset token validation', () => {
  it('validates a usable token without consuming it', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const res = await validateReset(request(app), token);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ valid: true });
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(1);

    const resetRes = await reset(request(app), token);
    expect(resetRes.status).toBe(200);
  });

  it('rejects invalid, expired, mismatched and missing-user tokens', async () => {
    const user = await makeUser();
    const other = await makeUser();

    const invalid = await validateReset(request(app), 'A'.repeat(43));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const expiredToken = await issueResetToken(user);
    await AuthToken.updateOne(
      { tokenHash: sha256(expiredToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const expired = await validateReset(request(app), expiredToken);
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const mismatchedToken = await createToken('reset_password', {
      userId: user._id,
      email: other.email,
      fullName: user.fullName,
    });
    const mismatched = await validateReset(request(app), mismatchedToken);
    expect(mismatched.status).toBe(400);
    expect(mismatched.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const missingUserToken = await createToken('reset_password', {
      userId: new mongoose.Types.ObjectId(),
      email: user.email,
      fullName: user.fullName,
    });
    const missingUser = await validateReset(request(app), missingUserToken);
    expect(missingUser.status).toBe(400);
    expect(missingUser.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
  });

  it('rejects a malformed token with a validation error', async () => {
    const res = await validateReset(request(app), 'short');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.token).toEqual(expect.any(String));
  });
});

describe('Phase 5 reset password', () => {
  it('rejects a weak password without consuming the token', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const res = await reset(request(app), token, 'weak', 'weak');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.password).toEqual(expect.any(String));
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(1);
    expect(outbox).toHaveLength(0);
  });

  it('rejects a confirmation mismatch with the exact message and keeps the token', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const res = await reset(request(app), token, NEW_PASSWORD, 'DifferentPass2');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.confirmPassword).toBe(
      "Passwords don't match. Please check again."
    );
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(1);
    expect(outbox).toHaveLength(0);
  });

  it('rejects invalid and expired tokens', async () => {
    const user = await makeUser();

    const invalid = await reset(request(app), 'B'.repeat(43));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const expiredToken = await issueResetToken(user);
    await AuthToken.updateOne(
      { tokenHash: sha256(expiredToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const expired = await reset(request(app), expiredToken);
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, PASSWORD)).toBe(true);
  });

  it('rejects a token whose email does not match the user', async () => {
    const user = await makeUser();
    const other = await makeUser();
    const token = await createToken('reset_password', {
      userId: user._id,
      email: other.email,
      fullName: user.fullName,
    });

    const res = await reset(request(app), token);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(1);

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, PASSWORD)).toBe(true);
  });

  it('rejects when the conditional password update matches nothing', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);
    vi.spyOn(User, 'updateOne').mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });

    const res = await reset(request(app), token);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(0);

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, PASSWORD)).toBe(true);
  });

  it('rejects a reused token', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const first = await reset(request(app), token);
    expect(first.status).toBe(200);

    const reused = await reset(request(app), token, 'AnotherPass3');
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(await verifyPassword(stored.passwordHash, 'AnotherPass3')).toBe(false);
  });

  it('returns SAME_PASSWORD and keeps the token usable', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const same = await reset(request(app), token, PASSWORD, PASSWORD);

    expect(same.status).toBe(400);
    expect(same.body.error.code).toBe('SAME_PASSWORD');
    expect(outbox).toHaveLength(0);
    expect(
      await AuthToken.countDocuments({
        tokenHash: sha256(token),
        type: 'reset_password',
      })
    ).toBe(1);

    const changed = await reset(request(app), token);
    expect(changed.status).toBe(200);
  });

  it('changes the password, does not log in, and makes old credentials fail', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const res = await reset(request(app), token);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ passwordReset: true });
    expect(sessionCookie(res)).toBeNull();

    const oldLogin = await login(request(app), user.email, PASSWORD);
    expect(oldLogin.status).toBe(401);
    expect(oldLogin.body.error.code).toBe('INVALID_CREDENTIALS');

    const newLogin = await login(request(app), user.email, NEW_PASSWORD);
    expect(newLogin.status).toBe(200);

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, NEW_PASSWORD)).toBe(true);
  });

  it('invalidates sessions from two independent agents', async () => {
    const user = await makeUser();
    const agentA = request.agent(app);
    const agentB = request.agent(app);

    expect((await login(agentA, user.email)).status).toBe(200);
    expect((await login(agentB, user.email)).status).toBe(200);
    expect(await Session.countDocuments({ userId: user._id })).toBe(2);

    const token = await issueResetToken(user);
    const res = await reset(request(app), token);
    expect(res.status).toBe(200);

    expect(await Session.countDocuments({ userId: user._id })).toBe(0);
    expect((await get(agentA, '/api/me')).status).toBe(401);
    expect((await get(agentB, '/api/me')).status).toBe(401);
  });

  it('clears the current cookie when the session belongs to the reset user', async () => {
    const user = await makeUser();
    const agent = request.agent(app);

    expect((await login(agent, user.email)).status).toBe(200);
    const token = await issueResetToken(user);

    const res = await reset(agent, token);

    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toMatch(/^su_session=;/);
    expect((await get(agent, '/api/me')).status).toBe(401);
  });

  it("does not clear another user's session or cookie", async () => {
    const user = await makeUser();
    const other = await makeUser();
    const otherAgent = request.agent(app);

    expect((await login(otherAgent, other.email)).status).toBe(200);
    const token = await issueResetToken(user);

    const res = await reset(otherAgent, token);

    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(0);
    expect(await Session.countDocuments({ userId: other._id })).toBe(1);
    expect((await get(otherAgent, '/api/me')).status).toBe(200);
  });

  it('deletes all of the user tokens but not another user tokens', async () => {
    const user = await makeUser();
    const other = await makeUser();
    const token = await issueResetToken(user);

    await createToken('verify_email', {
      userId: user._id,
      email: user.email,
      fullName: user.fullName,
    });
    await createToken('google_link', {
      userId: user._id,
      email: user.email,
      googleId: `google-link-${Date.now()}-${++counter}`,
    });
    await createToken('verify_email', {
      userId: other._id,
      email: other.email,
      fullName: other.fullName,
    });

    const res = await reset(request(app), token);
    expect(res.status).toBe(200);

    expect(await AuthToken.countDocuments({ userId: user._id })).toBe(0);
    expect(await AuthToken.countDocuments({ userId: other._id })).toBe(1);
  });

  it('verifies a previously unverified user', async () => {
    const user = await makeUser({ verified: false });
    const token = await issueResetToken(user);

    const res = await reset(request(app), token);
    expect(res.status).toBe(200);

    const updated = await User.findById(user._id);
    expect(updated.emailVerifiedAt).toBeInstanceOf(Date);

    const loginRes = await login(request(app), user.email, NEW_PASSWORD);
    expect(loginRes.status).toBe(200);
  });

  it('lets a Google-only user set a password', async () => {
    const user = await makeUser({
      withPassword: false,
      googleId: `google-reset-${Date.now()}-${++counter}`,
    });
    const token = await issueResetToken(user);

    const res = await reset(request(app), token);
    expect(res.status).toBe(200);

    const updated = await User.findById(user._id).select('+passwordHash');
    expect(updated.passwordHash).toMatch(/^\$argon2id\$/);
    expect(updated.googleId).toBe(user.googleId);

    const loginRes = await login(request(app), user.email, NEW_PASSWORD);
    expect(loginRes.status).toBe(200);
  });

  it('sends the password-changed notification email', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const res = await reset(request(app), token);
    expect(res.status).toBe(200);

    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(user.email);
    expect(outbox[0].subject).toBe('Your SparkUp password was changed');
  });

  it('does not fail an otherwise successful reset when the email fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await makeUser();
    const token = await issueResetToken(user);
    failNextSend();

    const res = await reset(request(app), token);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ passwordReset: true });
    expect(outbox).toHaveLength(0);
    expect(console.error).toHaveBeenCalled();

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, NEW_PASSWORD)).toBe(true);
  });

  it('allows exactly one success for two simultaneous resets with one token', async () => {
    const user = await makeUser();
    const token = await issueResetToken(user);

    const responses = await Promise.all([
      reset(request(app), token),
      reset(request(app), token),
    ]);

    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([200, 400]);

    const failed = responses.find((response) => response.status === 400);
    expect(failed.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const stored = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(stored.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(
      await AuthToken.countDocuments({
        userId: user._id,
        type: 'reset_password',
      })
    ).toBe(0);
    expect(outbox).toHaveLength(1);
  });

  it('completes the full forgot, validate, reset and reuse flow', async () => {
    const user = await makeUser();

    const forgotRes = await forgot(request(app), user.email);
    expect(forgotRes.status).toBe(200);

    await flushBackground();
    const token = lastResetToken();
    expect(token).toBeTruthy();

    const validateRes = await validateReset(request(app), token);
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.data).toEqual({ valid: true });

    const resetRes = await reset(request(app), token);
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.data).toEqual({ passwordReset: true });

    const oldLogin = await login(request(app), user.email, PASSWORD);
    expect(oldLogin.status).toBe(401);

    const newLogin = await login(request(app), user.email, NEW_PASSWORD);
    expect(newLogin.status).toBe(200);

    const reused = await reset(request(app), token, 'AnotherPass3');
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
  });
});
