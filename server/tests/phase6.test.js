import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import request from 'supertest';
import { OAuth2Client } from 'google-auth-library';
import app from '../src/index.js';
import AuthToken from '../src/models/AuthToken.js';
import RateLimit from '../src/models/RateLimit.js';
import Session from '../src/models/Session.js';
import User from '../src/models/User.js';
import {
  consumeToken,
  createToken,
  findToken,
} from '../src/services/authToken.service.js';
import { clearOutbox, outbox } from '../src/services/email.service.js';
import { verifyGoogleCredential } from '../src/services/google.service.js';
import {
  fakeVerify,
  hashPassword,
} from '../src/services/password.service.js';
import { LIMITS } from '../src/services/rateLimit.service.js';
import { randomToken, sha256 } from '../src/utils/crypto.js';

vi.mock('../src/services/password.service.js', async (importOriginal) => {
  const actual = await importOriginal();

  return {
    ...actual,
    fakeVerify: vi.fn(actual.fakeVerify),
  };
});

const execFileAsync = promisify(execFile);
const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ABSENT_ENV_FILE = resolve(SERVER_ROOT, 'tests', 'phase6-absent.env');

const CLIENT_URL = 'http://localhost:5173';
const GOOGLE_CLIENT_ID = 'test-client-id';
const PASSWORD = 'StrongPass1';
const DAY_MS = 24 * 60 * 60 * 1000;
const REMEMBERED_SECONDS = 30 * 24 * 60 * 60;

const ENV_IMPORT_SCRIPT = `
try {
  await import('./src/config/env.js');
  console.log('ENV_OK');
} catch (error) {
  console.log('ENV_ERROR:' + error.message);
  process.exitCode = 1;
}
`;

let passwordHash;
let counter = 0;
let verifySpy;

const uniqueEmail = (domain = 'example.com') =>
  `phase6-${Date.now()}-${++counter}@${domain}`;

const withCsrf = (req) =>
  req.set('origin', CLIENT_URL).set('content-type', 'application/json');

const post = (client, url, body = {}) => withCsrf(client.post(url)).send(body);

const sessionCookie = (res) =>
  (res.headers['set-cookie'] ?? []).find((cookie) =>
    cookie.startsWith('su_session=')
  ) ?? null;

const cookieValue = (cookie) => {
  if (!cookie) return null;
  return cookie.split(';')[0].split('=')[1];
};

const maxAgeSeconds = (cookie) => {
  const match = cookie?.match(/Max-Age=(\d+)/i);
  return match ? Number(match[1]) : null;
};

const googlePayload = (overrides = {}) => ({
  sub: `google-${Date.now()}-${++counter}`,
  email: uniqueEmail('gmail.com'),
  email_verified: true,
  name: 'Google User',
  ...overrides,
});

const mockGoogle = (payload) => {
  verifySpy.mockResolvedValue({
    getPayload: () => payload,
  });
};

const makeUser = async ({
  verified = true,
  withPassword = true,
  email = uniqueEmail(),
  googleId,
  role = 'entrepreneur',
  fullName = 'Phase Six User',
} = {}) => {
  const data = {
    fullName,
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

const createPendingState = async (user) => {
  await Session.create({
    userId: user._id,
    tokenHash: sha256(randomToken()),
    type: 'pending',
    expiresAt: new Date(Date.now() + DAY_MS),
  });

  await AuthToken.create({
    type: 'verify_email',
    tokenHash: sha256(randomToken()),
    userId: user._id,
    email: user.email,
    expiresAt: new Date(Date.now() + DAY_MS),
  });
};

const createSignupToken = (email, googleId, fullName = 'Signup User') =>
  createToken('google_signup', { email, googleId, fullName });

const createLinkState = async ({
  email = uniqueEmail('company.com'),
  withPassword = true,
  googleId,
  tokenGoogleId = `google-link-${Date.now()}-${++counter}`,
  fullName = 'Link User',
} = {}) => {
  const user = await makeUser({ email, withPassword, googleId, fullName });
  const raw = await createToken('google_link', {
    userId: user._id,
    email: user.email,
    googleId: tokenGoogleId,
  });

  return { user, raw, tokenGoogleId };
};

const forceIpLimit = async () => {
  const record = await RateLimit.findOne({ key: /^google-ip:/ });

  if (!record) {
    throw new Error('google-ip rate-limit record was not created');
  }

  await RateLimit.updateOne(
    { _id: record._id },
    { $set: { count: LIMITS['google-ip'].limit } }
  );
};

const forceLinkLimit = async (userId) => {
  await RateLimit.updateOne(
    { key: `google-link:${sha256(String(userId))}` },
    {
      $set: {
        count: LIMITS['google-link'].limit,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
    },
    { upsert: true }
  );
};

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  vi.clearAllMocks();
  clearOutbox();
  verifySpy = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken');
});

afterEach(() => {
  verifySpy?.mockRestore();
  verifySpy = null;
});

describe('Phase 6 Google verification service', () => {
  it('verifies a credential and returns the normalized identity', async () => {
    mockGoogle({
      sub: 'google-1',
      email: '  Ada@Example.COM ',
      email_verified: true,
      name: '  Ada Lovelace  ',
    });

    const result = await verifyGoogleCredential('credential-value');

    expect(verifySpy).toHaveBeenCalledWith({
      idToken: 'credential-value',
      audience: GOOGLE_CLIENT_ID,
    });
    expect(result).toEqual({
      googleId: 'google-1',
      email: 'ada@example.com',
      fullName: 'Ada Lovelace',
      authoritative: false,
    });
  });

  it('rejects a payload without a subject', async () => {
    mockGoogle({
      email: 'user@example.com',
      email_verified: true,
      name: 'User',
    });

    await expect(verifyGoogleCredential('credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('rejects a payload without an email', async () => {
    mockGoogle({
      sub: 'google-2',
      email_verified: true,
      name: 'User',
    });

    await expect(verifyGoogleCredential('credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('rejects a payload whose email is not verified by Google', async () => {
    mockGoogle({
      sub: 'google-3',
      email: 'user@example.com',
      email_verified: false,
      name: 'User',
    });

    await expect(verifyGoogleCredential('credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('maps any other verification failure to 401 GOOGLE_TOKEN_INVALID', async () => {
    verifySpy.mockRejectedValue(new Error('Invalid ID token'));

    await expect(verifyGoogleCredential('credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('maps expired and wrong-audience credentials to 401 GOOGLE_TOKEN_INVALID', async () => {
    verifySpy.mockRejectedValueOnce(new Error('Token used too late'));

    await expect(verifyGoogleCredential('expired-credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });

    verifySpy.mockRejectedValueOnce(
      new Error('Wrong recipient, payload audience != requiredAudience')
    );

    await expect(verifyGoogleCredential('wrong-audience-credential')).rejects.toMatchObject({
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('maps certificate retrieval failures to 503 SERVICE_UNAVAILABLE', async () => {
    verifySpy.mockRejectedValue(
      new Error('Failed to retrieve verification certificates: network down')
    );

    await expect(verifyGoogleCredential('credential')).rejects.toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('marks Gmail addresses as authoritative', async () => {
    mockGoogle({
      sub: 'google-4',
      email: 'Person@Gmail.com',
      email_verified: true,
      name: 'Person',
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.email).toBe('person@gmail.com');
    expect(result.authoritative).toBe(true);
  });

  it('marks hosted-domain addresses as authoritative when hd is present', async () => {
    mockGoogle({
      sub: 'google-5',
      email: 'person@company.com',
      email_verified: true,
      name: 'Person',
      hd: 'company.com',
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.authoritative).toBe(true);
  });

  it('marks other addresses as non-authoritative', async () => {
    mockGoogle({
      sub: 'google-6',
      email: 'person@company.com',
      email_verified: true,
      name: 'Person',
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.authoritative).toBe(false);
  });

  it('trims and limits the Google name to 80 characters', async () => {
    mockGoogle({
      sub: 'google-7',
      email: 'person@example.com',
      email_verified: true,
      name: `  ${'x'.repeat(100)}  `,
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.fullName).toBe('x'.repeat(80));
  });

  it('falls back to the email local part when the name is too short', async () => {
    mockGoogle({
      sub: 'google-8',
      email: 'ab@example.com',
      email_verified: true,
      name: ' ',
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.fullName).toBe('ab');
  });

  it('falls back to SparkUp User when both name and local part are too short', async () => {
    mockGoogle({
      sub: 'google-9',
      email: 'a@example.com',
      email_verified: true,
      name: 'A',
    });

    const result = await verifyGoogleCredential('credential');

    expect(result.fullName).toBe('SparkUp User');
  });

  it('never logs the raw credential', async () => {
    const sentinel = 'sentinel-credential-must-not-be-logged';
    const spies = ['log', 'error', 'warn', 'info'].map((method) =>
      vi.spyOn(console, method)
    );

    try {
      mockGoogle({
        sub: 'google-10',
        email: 'person@example.com',
        email_verified: true,
        name: 'Person',
      });

      await verifyGoogleCredential(sentinel);

      verifySpy.mockRejectedValue(new Error('Invalid ID token'));

      await expect(verifyGoogleCredential(sentinel)).rejects.toBeTruthy();

      const output = spies
        .flatMap((spy) => spy.mock.calls.flat())
        .map((value) => String(value))
        .join(' ');

      expect(output).not.toContain(sentinel);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('Phase 6 POST /api/auth/google', () => {
  it('authenticates an existing googleId user and keeps the stored SparkUp email', async () => {
    await makeUser({ email: 'stored@example.com', googleId: 'google-existing' });

    mockGoogle({
      sub: 'google-existing',
      email: 'different@gmail.com',
      email_verified: true,
      name: 'Different Email',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
      rememberMe: true,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('authenticated');
    expect(res.body.data.user.email).toBe('stored@example.com');
    expect(sessionCookie(res)).toBeTruthy();
    expect(maxAgeSeconds(sessionCookie(res))).toBe(REMEMBERED_SECONDS);
    expect(await User.countDocuments()).toBe(1);
  });

  it('returns GOOGLE_ACCOUNT_CONFLICT when the email belongs to a different Google ID', async () => {
    const user = await makeUser({
      email: 'alice@gmail.com',
      googleId: 'google-other',
    });

    mockGoogle({
      sub: 'google-new',
      email: 'alice@gmail.com',
      email_verified: true,
      name: 'Alice',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('GOOGLE_ACCOUNT_CONFLICT');

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBe('google-other');
  });

  it('removes an unverified authoritative account and continues as a new Google signup', async () => {
    const user = await makeUser({
      verified: false,
      email: 'pending@gmail.com',
    });
    await createPendingState(user);

    mockGoogle({
      sub: 'google-replace',
      email: 'pending@gmail.com',
      email_verified: true,
      name: 'Pending Person',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('onboarding_required');
    expect(res.body.data.signupToken).toEqual(expect.any(String));
    expect(res.body.data.profile).toEqual({
      fullName: 'Pending Person',
      email: 'pending@gmail.com',
    });

    expect(await User.findById(user._id)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(0);
    expect(await AuthToken.countDocuments({ userId: user._id })).toBe(0);

    const token = await AuthToken.findOne({
      type: 'google_signup',
      googleId: 'google-replace',
    });
    expect(token.tokenHash).toBe(sha256(res.body.data.signupToken));
  });

  it('refuses an unverified non-authoritative account', async () => {
    const user = await makeUser({
      verified: false,
      email: 'pending@company.com',
    });

    mockGoogle({
      sub: 'google-pending',
      email: 'pending@company.com',
      email_verified: true,
      name: 'Pending Person',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_PENDING_VERIFICATION');
    expect(res.body.error.message).toBe(
      'Verify via the email we sent, or use Forgot password.'
    );
    expect(await User.findById(user._id)).not.toBeNull();
  });

  it('links a verified authoritative account and keeps its password', async () => {
    const user = await makeUser({ email: 'verified@gmail.com' });
    const before = await User.findById(user._id).select('+passwordHash');

    mockGoogle({
      sub: 'google-link-authoritative',
      email: 'verified@gmail.com',
      email_verified: true,
      name: 'Verified Person',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('authenticated');
    expect(sessionCookie(res)).toBeTruthy();

    const after = await User.findById(user._id).select('+passwordHash');
    expect(after.googleId).toBe('google-link-authoritative');
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(await User.countDocuments({ email: 'verified@gmail.com' })).toBe(1);
  });

  it('requires a password link for a verified non-authoritative account', async () => {
    const user = await makeUser({ email: 'verified@company.com' });

    mockGoogle({
      sub: 'google-link-required',
      email: 'verified@company.com',
      email_verified: true,
      name: 'Verified Person',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('link_required');
    expect(res.body.data.email).toBe('verified@company.com');
    expect(sessionCookie(res)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(0);

    const token = await AuthToken.findOne({
      type: 'google_link',
      userId: user._id,
    });

    expect(token.tokenHash).toBe(sha256(res.body.data.linkToken));
    expect(token.email).toBe('verified@company.com');
    expect(token.googleId).toBe('google-link-required');
  });

  it('creates no user for a new Google account and returns an onboarding token', async () => {
    mockGoogle({
      sub: 'google-brand-new',
      email: '  New.User@Gmail.com ',
      email_verified: true,
      name: '  New User  ',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('onboarding_required');
    expect(res.body.data.profile).toEqual({
      fullName: 'New User',
      email: 'new.user@gmail.com',
    });
    expect(await User.countDocuments()).toBe(0);

    const token = await AuthToken.findOne({
      type: 'google_signup',
      googleId: 'google-brand-new',
    });

    expect(token.tokenHash).toBe(sha256(res.body.data.signupToken));
    expect(token.userId).toBeUndefined();
    expect(token.email).toBe('new.user@gmail.com');
    expect(token.fullName).toBe('New User');
  });

  it('resolves concurrent authoritative linking without creating duplicates', async () => {
    const user = await makeUser({ email: 'race@gmail.com' });

    mockGoogle({
      sub: 'google-race',
      email: 'race@gmail.com',
      email_verified: true,
      name: 'Race Person',
    });

    const [first, second] = await Promise.all([
      post(request(app), '/api/auth/google', { credential: 'valid-credential' }),
      post(request(app), '/api/auth/google', { credential: 'valid-credential' }),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBe('google-race');
    expect(await User.countDocuments({ email: 'race@gmail.com' })).toBe(1);
  });

  it('returns GOOGLE_ACCOUNT_CONFLICT on a duplicate-key auto-link race', async () => {
    const user = await makeUser({ email: 'duplicate-race@gmail.com' });

    mockGoogle({
      sub: 'google-duplicate-race',
      email: 'duplicate-race@gmail.com',
      email_verified: true,
      name: 'Duplicate Race',
    });

    const updateSpy = vi
      .spyOn(User, 'updateOne')
      .mockRejectedValueOnce({ code: 11000 });

    let res;

    try {
      res = await post(request(app), '/api/auth/google', {
        credential: 'valid-credential',
      });
    } finally {
      updateSpy.mockRestore();
    }

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('GOOGLE_ACCOUNT_CONFLICT');

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });
});

describe('Phase 6 POST /api/auth/google/complete', () => {
  it('creates a verified Google-only account, session, and no verification email', async () => {
    const agent = request.agent(app);

    mockGoogle({
      sub: 'google-complete',
      email: 'complete@gmail.com',
      email_verified: true,
      name: 'Complete User',
    });

    const start = await post(agent, '/api/auth/google', {
      credential: 'valid-credential',
      rememberMe: true,
    });

    expect(start.body.data.status).toBe('onboarding_required');

    const res = await post(agent, '/api/auth/google/complete', {
      signupToken: start.body.data.signupToken,
      role: 'technical',
      acceptTerms: true,
      rememberMe: true,
    });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('authenticated');
    expect(res.body.data.user.email).toBe('complete@gmail.com');
    expect(sessionCookie(res)).toBeTruthy();
    expect(maxAgeSeconds(sessionCookie(res))).toBe(REMEMBERED_SECONDS);

    const user = await User.findById(res.body.data.user.id).select(
      '+passwordHash'
    );

    expect(user.googleId).toBe('google-complete');
    expect(user.role).toBe('technical');
    expect(user.emailVerifiedAt).toBeInstanceOf(Date);
    expect(user.termsAcceptedAt).toBeInstanceOf(Date);
    expect(user.termsVersion).toBe('1.0');
    expect(user.passwordHash).toBeUndefined();
    expect(outbox).toHaveLength(0);
  });

  it('rejects an invalid signup token', async () => {
    const res = await post(request(app), '/api/auth/google/complete', {
      signupToken: 'x'.repeat(30),
      role: 'entrepreneur',
      acceptTerms: true,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
  });

  it('rejects an expired signup token', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-expired');

    await AuthToken.updateOne(
      { tokenHash: sha256(raw) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const res = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: true,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
    expect(await User.findOne({ email })).toBeNull();
  });

  it('rejects a reused signup token', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-reused');

    const first = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: true,
    });
    expect(first.status).toBe(201);

    const second = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: true,
    });

    expect(second.status).toBe(400);
    expect(second.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
    expect(await User.countDocuments({ email })).toBe(1);
  });

  it('keeps a valid signup token usable when role validation fails', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-missing-role');

    const bad = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      acceptTerms: true,
    });

    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    expect(bad.body.error.details.fields.role).toBeDefined();
    expect(await findToken('google_signup', raw)).not.toBeNull();

    const good = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'investor',
      acceptTerms: true,
    });

    expect(good.status).toBe(201);
    expect(await User.countDocuments({ email })).toBe(1);
  });

  it('rejects an invalid role without consuming the signup token', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-invalid-role');

    const res = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'admin',
      acceptTerms: true,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.role).toBeDefined();
    expect(await findToken('google_signup', raw)).not.toBeNull();
  });

  it('rejects unaccepted terms without consuming the signup token', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-terms');

    const res = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: false,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.acceptTerms).toBeDefined();
    expect(await findToken('google_signup', raw)).not.toBeNull();
  });

  it('returns EMAIL_ALREADY_REGISTERED for a duplicate email', async () => {
    const email = uniqueEmail('gmail.com');
    await makeUser({ email });
    const raw = await createSignupToken(email, 'google-duplicate');

    const res = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: true,
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(await User.countDocuments({ email })).toBe(1);
  });

  it('applies the shared google-ip rate limit', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-ip-limit');

    const first = await post(request(app), '/api/auth/google/complete', {
      signupToken: 'x'.repeat(30),
      role: 'entrepreneur',
      acceptTerms: true,
    });
    expect(first.status).toBe(400);

    await forceIpLimit();

    const blocked = await post(request(app), '/api/auth/google/complete', {
      signupToken: raw,
      role: 'entrepreneur',
      acceptTerms: true,
    });

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(await findToken('google_signup', raw)).not.toBeNull();
    expect(await User.findOne({ email })).toBeNull();
  });

  it('consumes a signup token atomically', async () => {
    const email = uniqueEmail('gmail.com');
    const raw = await createSignupToken(email, 'google-atomic');

    const [first, second] = await Promise.all([
      post(request(app), '/api/auth/google/complete', {
        signupToken: raw,
        role: 'entrepreneur',
        acceptTerms: true,
      }),
      post(request(app), '/api/auth/google/complete', {
        signupToken: raw,
        role: 'entrepreneur',
        acceptTerms: true,
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 400]);
    expect(await User.countDocuments({ email })).toBe(1);
  });
});

describe('Phase 6 POST /api/auth/google/link', () => {
  it('links a Google ID with the correct password and resets the link limit', async () => {
    const { user, raw, tokenGoogleId } = await createLinkState();
    const before = await User.findById(user._id).select('+passwordHash');

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
      rememberMe: true,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('authenticated');
    expect(sessionCookie(res)).toBeTruthy();
    expect(maxAgeSeconds(sessionCookie(res))).toBe(REMEMBERED_SECONDS);

    const after = await User.findById(user._id).select('+passwordHash');
    expect(after.googleId).toBe(tokenGoogleId);
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(await findToken('google_link', raw)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(1);

    const limit = await RateLimit.findOne({
      key: `google-link:${sha256(String(user._id))}`,
    });
    expect(limit).toBeNull();
  });

  it('rejects a wrong password and keeps the link token usable', async () => {
    const { user, raw } = await createLinkState();

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: 'WrongPass1',
    });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('allows a retry with the correct password after a wrong password', async () => {
    const { user, raw, tokenGoogleId } = await createLinkState();

    const wrong = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: 'WrongPass1',
    });
    expect(wrong.status).toBe(401);

    const right = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });
    expect(right.status).toBe(200);

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBe(tokenGoogleId);
  });

  it('rejects a missing password without consuming the link token', async () => {
    const { user, raw } = await createLinkState();

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.password).toBeDefined();
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('rejects an expired link token', async () => {
    const { user, raw } = await createLinkState();

    await AuthToken.updateOne(
      { tokenHash: sha256(raw) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('rejects a reused link token', async () => {
    const { raw } = await createLinkState();

    const first = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });
    expect(first.status).toBe(200);

    const second = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(second.status).toBe(400);
    expect(second.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
  });

  it('rejects a link when the user email no longer matches the token', async () => {
    const { user, raw } = await createLinkState();

    await User.updateOne(
      { _id: user._id },
      { $set: { email: uniqueEmail('changed.com') } }
    );

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('returns GOOGLE_ACCOUNT_CONFLICT when the user already has another Google ID', async () => {
    const { user, raw } = await createLinkState({
      googleId: 'google-already-linked',
      tokenGoogleId: 'google-new-link',
    });

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('GOOGLE_ACCOUNT_CONFLICT');
    expect(await findToken('google_link', raw)).toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBe('google-already-linked');
  });

  it('uses fakeVerify and returns the same 401 for a Google-only account', async () => {
    const { user, raw } = await createLinkState({ withPassword: false });

    const res = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(fakeVerify).toHaveBeenCalledTimes(1);
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('applies the shared google-ip rate limit', async () => {
    const { user, raw } = await createLinkState();

    const first = await post(request(app), '/api/auth/google/link', {
      linkToken: 'x'.repeat(30),
      password: PASSWORD,
    });
    expect(first.status).toBe(400);

    await forceIpLimit();

    const blocked = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('applies the per-user google-link rate limit', async () => {
    const { user, raw } = await createLinkState();

    const wrong = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: 'WrongPass1',
    });
    expect(wrong.status).toBe(401);

    await forceLinkLimit(user._id);

    const blocked = await post(request(app), '/api/auth/google/link', {
      linkToken: raw,
      password: PASSWORD,
    });

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(await findToken('google_link', raw)).not.toBeNull();

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBeUndefined();
  });

  it('consumes the link token atomically under concurrent attempts', async () => {
    const { user, raw, tokenGoogleId } = await createLinkState();

    const [first, second] = await Promise.all([
      post(request(app), '/api/auth/google/link', {
        linkToken: raw,
        password: PASSWORD,
      }),
      post(request(app), '/api/auth/google/link', {
        linkToken: raw,
        password: PASSWORD,
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 400]);

    const fresh = await User.findById(user._id);
    expect(fresh.googleId).toBe(tokenGoogleId);
    expect(await findToken('google_link', raw)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(1);
  });
});

describe('Phase 6 token and model security', () => {
  it('stores only the hash of a google_signup token', async () => {
    mockGoogle({
      sub: 'google-token-security',
      email: 'security@gmail.com',
      email_verified: true,
      name: 'Security User',
    });

    const res = await post(request(app), '/api/auth/google', {
      credential: 'valid-credential',
    });

    const raw = res.body.data.signupToken;
    const stored = await AuthToken.findOne({
      type: 'google_signup',
      googleId: 'google-token-security',
    });

    expect(stored.tokenHash).toBe(sha256(raw));
    expect(stored.tokenHash).not.toBe(raw);
    expect(stored.userId).toBeUndefined();
  });

  it('stores only the hash of a google_link token', async () => {
    const { user, raw } = await createLinkState({
      email: 'linksafety@company.com',
    });

    const stored = await AuthToken.findOne({
      type: 'google_link',
      userId: user._id,
    });

    expect(stored.tokenHash).toBe(sha256(raw));
    expect(stored.tokenHash).not.toBe(raw);
    expect(stored.googleId).toBeTruthy();
  });

  it('enforces token expiration for read and consume helpers', async () => {
    const user = await makeUser();
    const raw = await createToken('google_link', {
      userId: user._id,
      email: user.email,
      googleId: 'google-expiry',
    });

    await AuthToken.updateOne(
      { tokenHash: sha256(raw) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    expect(await findToken('google_link', raw)).toBeNull();
    expect(await consumeToken('google_link', raw)).toBeNull();
  });

  it('keeps googleId absent (not null) for normal password accounts', async () => {
    const user = await makeUser();
    const raw = await User.collection.findOne({ _id: user._id });

    expect(raw).not.toHaveProperty('googleId');
  });

  it('allows Google-only accounts without a password hash', async () => {
    const user = await makeUser({ withPassword: false, googleId: 'google-only' });
    const stored = await User.findById(user._id).select('+passwordHash');

    expect(stored.googleId).toBe('google-only');
    expect(stored.passwordHash).toBeUndefined();
  });

  it('enforces the partial unique index on googleId', async () => {
    await makeUser({ email: uniqueEmail(), withPassword: false });
    await makeUser({ email: uniqueEmail(), withPassword: false });

    expect(await User.countDocuments()).toBe(2);

    await makeUser({ email: uniqueEmail(), googleId: 'google-unique' });

    await expect(
      makeUser({ email: uniqueEmail(), googleId: 'google-unique' })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('keeps normal password accounts working', async () => {
    const user = await makeUser();

    const res = await post(request(app), '/api/auth/login', {
      email: user.email,
      password: PASSWORD,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('authenticated');
  });

  it('keeps existing token types working', async () => {
    const user = await makeUser();
    const raw = await createToken('verify_email', {
      userId: user._id,
      email: user.email,
      fullName: user.fullName,
    });

    expect(await findToken('verify_email', raw)).not.toBeNull();
    expect(await consumeToken('verify_email', raw)).not.toBeNull();
    expect(await findToken('verify_email', raw)).toBeNull();
  });
});

describe('Phase 6 environment validation', () => {
  const runEnvironment = async (overrides = {}) => {
    const env = { ...process.env };

    for (const key of [
      'NODE_ENV',
      'CLIENT_URL',
      'MONGODB_URI',
      'GOOGLE_CLIENT_ID',
      'EMAIL_TRANSPORT',
      'GMAIL_USER',
      'GMAIL_APP_PASSWORD',
      'DOTENV_CONFIG_PATH',
    ]) {
      delete env[key];
    }

    Object.assign(
      env,
      {
        NODE_ENV: 'test',
        CLIENT_URL: 'http://localhost:5173',
        MONGODB_URI: 'mongodb://localhost:27017/sparkup',
        GOOGLE_CLIENT_ID: 'test-client-id',
        EMAIL_TRANSPORT: 'memory',
        DOTENV_CONFIG_PATH: ABSENT_ENV_FILE,
      },
      overrides
    );

    for (const [key, value] of Object.entries(env)) {
      if (value === undefined || value === null) delete env[key];
    }

    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        ['--input-type=module', '-e', ENV_IMPORT_SCRIPT],
        {
          cwd: SERVER_ROOT,
          env,
          timeout: 30000,
          windowsHide: true,
        }
      );

      return { code: 0, output: `${stdout}${stderr}` };
    } catch (error) {
      return {
        code: typeof error.code === 'number' ? error.code : 1,
        output: `${error.stdout ?? ''}${error.stderr ?? ''}`,
      };
    }
  };

  it('requires GOOGLE_CLIENT_ID and names only the variable', async () => {
    const result = await runEnvironment({ GOOGLE_CLIENT_ID: undefined });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('Invalid environment variables:');
    expect(result.output).toContain('GOOGLE_CLIENT_ID');
  });

  it('rejects an empty GOOGLE_CLIENT_ID', async () => {
    const result = await runEnvironment({ GOOGLE_CLIENT_ID: '' });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('GOOGLE_CLIENT_ID');
    expect(result.output).not.toContain('ENV_OK');
  });
});

describe('Phase 6 real Google verification', () => {
  it('rejects a real invalid credential with 401, or 503 if certificates are unreachable', async () => {
    verifySpy.mockRestore();
    verifySpy = null;

    const res = await post(request(app), '/api/auth/google', {
      credential: 'not-a-real-token',
    });

    expect([401, 503]).toContain(res.status);

    if (res.status === 401) {
      expect(res.body.error.code).toBe('GOOGLE_TOKEN_INVALID');
    } else {
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    }
  });
});
