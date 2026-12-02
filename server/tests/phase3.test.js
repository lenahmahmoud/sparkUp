import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/index.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import AuthToken from '../src/models/AuthToken.js';
import { sha256 } from '../src/utils/crypto.js';
import { fakeVerify, hashPassword, verifyPassword } from '../src/services/password.service.js';
import {
  consumeToken,
  createToken,
  deleteUserTokens,
  findToken,
} from '../src/services/authToken.service.js';
import { createSession } from '../src/services/session.service.js';
import {
  deleteUnverifiedUser,
  releaseEmailIfStale,
} from '../src/services/user.service.js';
import { clearOutbox, failNextSend, outbox } from '../src/services/email.service.js';

const CLIENT_URL = 'http://localhost:5173';
const DAY_MS = 24 * 60 * 60 * 1000;

let counter = 0;

const uniqueEmail = (prefix = 'user') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

const withCsrf = (req) =>
  req.set('origin', CLIENT_URL).set('content-type', 'application/json');

const post = (client, url, body = {}) => withCsrf(client.post(url)).send(body);
const get = (client, url) => client.get(url).set('origin', CLIENT_URL);

const registerBody = (overrides = {}) => ({
  fullName: 'Ada Lovelace',
  email: uniqueEmail('ada'),
  password: 'StrongPass1',
  role: 'entrepreneur',
  acceptTerms: true,
  ...overrides,
});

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

const lastToken = () => tokenFromMessage(outbox[outbox.length - 1]);

const register = async (client = request(app), overrides = {}) => {
  const body = registerBody(overrides);
  const res = await post(client, '/api/auth/register', body);
  return { res, body };
};

const makeVerifiedUser = async (overrides = {}) =>
  User.create({
    fullName: 'Existing User',
    email: uniqueEmail('existing'),
    role: 'technical',
    termsAcceptedAt: new Date(),
    termsVersion: '1.0',
    emailVerifiedAt: new Date(),
    ...overrides,
  });

beforeEach(() => {
  clearOutbox();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 3 password service', () => {
  it('hashes with Argon2id and verifies only the right password', async () => {
    const hash = await hashPassword('StrongPass1');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(hash, 'StrongPass1')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'WrongPass1')).resolves.toBe(false);
    await expect(verifyPassword('not-a-hash', 'StrongPass1')).resolves.toBe(false);
  });

  it('fakeVerify consumes verification work but always resolves false', async () => {
    await expect(fakeVerify('whatever')).resolves.toBe(false);
    await expect(fakeVerify('whatever')).resolves.toBe(false);
  });
});

describe('Phase 3 session service', () => {
  it('stores only hashes and applies the required cookie lifetimes', async () => {
    const userId = new mongoose.Types.ObjectId();
    const cookies = [];
    const res = {
      cookie: (name, value, options) => cookies.push({ name, value, options }),
      clearCookie: vi.fn(),
    };

    const full = await createSession({ cookies: {} }, res, userId, {
      type: 'full',
      rememberMe: true,
    });

    expect(cookies[0].name).toBe('su_session');
    expect(cookies[0].options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: false,
      maxAge: 30 * DAY_MS,
    });
    expect(cookies[0].options).not.toHaveProperty('domain');
    expect(full.tokenHash).toBe(sha256(cookies[0].value));
    expect(full.tokenHash).not.toBe(cookies[0].value);
    expect(full.rememberMe).toBe(true);
    expect(full.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * DAY_MS);

    cookies.length = 0;

    const remembered = await createSession({ cookies: {} }, res, userId, {
      type: 'full',
    });
    expect(cookies[0].options.maxAge).toBeUndefined();
    expect(remembered.rememberMe).toBe(false);
    expect(remembered.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DAY_MS);
    expect(remembered.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);

    cookies.length = 0;

    const pending = await createSession({ cookies: {} }, res, userId, {
      type: 'pending',
    });
    expect(cookies[0].options.maxAge).toBeUndefined();
    expect(pending.type).toBe('pending');
    expect(pending.rememberMe).toBe(false);
    expect(pending.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DAY_MS);
    expect(pending.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
  });

  it('deletes the incoming cookie session before creating a new one', async () => {
    const userId = new mongoose.Types.ObjectId();
    const cookies = [];
    const res = {
      cookie: (name, value, options) => cookies.push({ name, value, options }),
      clearCookie: vi.fn(),
    };

    await createSession({ cookies: {} }, res, userId, { type: 'pending' });
    const firstRaw = cookies[0].value;

    expect(await Session.countDocuments({ tokenHash: sha256(firstRaw) })).toBe(1);

    await createSession({ cookies: { su_session: firstRaw } }, res, userId, {
      type: 'pending',
    });

    expect(await Session.countDocuments({ tokenHash: sha256(firstRaw) })).toBe(0);
    expect(await Session.countDocuments()).toBe(1);
  });
});

describe('Phase 3 auth token service', () => {
  it('stores only hashes, replaces earlier tokens, and deletes by user', async () => {
    const userId = new mongoose.Types.ObjectId();
    const first = await createToken('verify_email', {
      userId,
      email: 'token@example.com',
      fullName: 'Token User',
    });
    const stored = await AuthToken.findOne({ userId, type: 'verify_email' });

    expect(stored.tokenHash).toBe(sha256(first));
    expect(stored.tokenHash).not.toBe(first);
    expect(stored.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000
    );

    const second = await createToken('verify_email', {
      userId,
      email: 'token@example.com',
      fullName: 'Token User',
    });

    expect(await findToken('verify_email', first)).toBeNull();
    expect((await findToken('verify_email', second)).tokenHash).toBe(
      sha256(second)
    );

    await deleteUserTokens(userId, 'verify_email');
    expect(await AuthToken.countDocuments({ userId })).toBe(0);
  });

  it('checks expiry when reading and consuming', async () => {
    const userId = new mongoose.Types.ObjectId();
    const raw = await createToken('reset_password', {
      userId,
      email: 'reset@example.com',
    });

    expect((await findToken('reset_password', raw)).expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 60 * 60 * 1000
    );

    await AuthToken.updateOne(
      { tokenHash: sha256(raw) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    expect(await findToken('reset_password', raw)).toBeNull();
    expect(await consumeToken('reset_password', raw)).toBeNull();
    expect(await AuthToken.countDocuments({ tokenHash: sha256(raw) })).toBe(1);

    const consumed = await createToken('reset_password', {
      userId,
      email: 'reset@example.com',
    });
    expect((await consumeToken('reset_password', consumed)).tokenHash).toBe(
      sha256(consumed)
    );
    expect(await consumeToken('reset_password', consumed)).toBeNull();
  });

  it('deduplicates google_signup tokens by googleId with a 10 minute lifetime', async () => {
    const first = await createToken('google_signup', {
      email: 'google-one@example.com',
      googleId: 'google-id-1',
      fullName: 'Google One',
    });

    const stored = await AuthToken.findOne({ googleId: 'google-id-1' });
    expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      10 * 60 * 1000
    );

    const second = await createToken('google_signup', {
      email: 'google-two@example.com',
      googleId: 'google-id-1',
      fullName: 'Google Two',
    });

    expect(await findToken('google_signup', first)).toBeNull();
    expect(await AuthToken.countDocuments({ googleId: 'google-id-1' })).toBe(1);
    expect((await findToken('google_signup', second)).email).toBe(
      'google-two@example.com'
    );
  });
});

describe('Phase 3 user service', () => {
  it('deletes an unverified user and its auth state, but not a verified user', async () => {
    const unverified = await User.create({
      fullName: 'Pending User',
      email: uniqueEmail('pending-delete'),
      role: 'entrepreneur',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
    });
    await Session.create({
      userId: unverified._id,
      tokenHash: sha256('delete-session'),
      type: 'pending',
      expiresAt: new Date(Date.now() + DAY_MS),
    });
    await AuthToken.create({
      type: 'verify_email',
      tokenHash: sha256('delete-token'),
      userId: unverified._id,
      email: unverified.email,
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    await expect(deleteUnverifiedUser(unverified._id)).resolves.toBe(true);
    expect(await User.findById(unverified._id)).toBeNull();
    expect(await Session.countDocuments({ userId: unverified._id })).toBe(0);
    expect(await AuthToken.countDocuments({ userId: unverified._id })).toBe(0);

    const verified = await makeVerifiedUser();
    await Session.create({
      userId: verified._id,
      tokenHash: sha256('keep-session'),
      type: 'full',
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    await expect(deleteUnverifiedUser(verified._id)).resolves.toBe(false);
    expect(await User.findById(verified._id)).toBeTruthy();
    expect(await Session.countDocuments({ userId: verified._id })).toBe(1);
  });

  it('releases only stale unverified email addresses', async () => {
    const stale = await User.create({
      fullName: 'Stale Address',
      email: uniqueEmail('stale-release'),
      role: 'investor',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
      pendingSince: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    const fresh = await User.create({
      fullName: 'Fresh Address',
      email: uniqueEmail('fresh-release'),
      role: 'investor',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
      pendingSince: new Date(),
    });

    await expect(releaseEmailIfStale(stale.email)).resolves.toBe(true);
    await expect(releaseEmailIfStale(fresh.email)).resolves.toBe(false);
    expect(await User.findById(stale._id)).toBeNull();
    expect(await User.findById(fresh._id)).toBeTruthy();
  });
});

describe('Phase 3 register', () => {
  it('registers, sets a pending cookie, and stores only hashed secrets', async () => {
    const client = request(app);
    const { res, body } = await register(client);
    const user = await User.findOne({ email: body.email }).select('+passwordHash');

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending_verification');
    expect(res.body.data.emailSent).toBe(true);
    expect(res.body.data.user).toEqual({
      id: String(user._id),
      fullName: body.fullName,
      email: body.email,
      role: 'entrepreneur',
      emailVerified: false,
      createdAt: expect.any(String),
    });
    expect(res.body.data.user).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain(user.passwordHash);

    const cookie = sessionCookie(res);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    expect(cookie).not.toContain('Domain=');
    expect(cookie.toLowerCase()).not.toContain('max-age');

    const rawCookie = cookieValue(cookie);
    const session = await Session.findOne({ userId: user._id });
    expect(session.type).toBe('pending');
    expect(session.rememberMe).toBe(false);
    expect(session.tokenHash).toBe(sha256(rawCookie));
    expect(session.tokenHash).not.toBe(rawCookie);
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000
    );

    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(user.passwordHash, body.password)).resolves.toBe(
      true
    );

    const rawToken = lastToken();
    expect(rawToken).toBeTruthy();
    const authToken = await AuthToken.findOne({
      userId: user._id,
      type: 'verify_email',
    });
    expect(authToken.tokenHash).toBe(sha256(rawToken));
    expect(authToken.tokenHash).not.toBe(rawToken);
    expect(JSON.stringify(authToken.toObject())).not.toContain(rawToken);
  });

  it.each([
    ['too short', 'Ab1'],
    ['without lowercase', 'ALLUPPERCASE1'],
    ['without uppercase', 'alllowercase1'],
    ['without a digit', 'NoDigitsHere'],
  ])('rejects a weak password (%s)', async (_label, password) => {
    const { res } = await register(request(app), { password });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.password).toEqual(expect.any(String));
    expect(await User.countDocuments()).toBe(0);
  });

  it('rejects an unknown role', async () => {
    const { res } = await register(request(app), { role: 'admin' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.role).toEqual(expect.any(String));
  });

  it('requires acceptTerms to be literally true', async () => {
    for (const acceptTerms of [false, 'true', 1, undefined]) {
      const { res } = await register(request(app), { acceptTerms });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.fields.acceptTerms).toEqual(expect.any(String));
    }
  });

  it('strips unknown fields such as emailVerifiedAt', async () => {
    const { res, body } = await register(request(app), {
      emailVerifiedAt: new Date().toISOString(),
      googleId: 'attacker-google-id',
      termsVersion: '9.9',
      passwordHash: 'attacker-hash',
    });

    expect(res.status).toBe(201);
    const user = await User.findOne({ email: body.email });
    expect(user.emailVerifiedAt).toBeNull();
    expect(user.googleId).toBeUndefined();
    expect(user.termsVersion).toBe('1.0');
    expect(user.passwordHash).not.toBe('attacker-hash');
  });

  it('rejects duplicate email addresses regardless of case', async () => {
    const email = uniqueEmail('duplicate');

    const first = await register(request(app), { email });
    const second = await register(request(app), { email: email.toUpperCase() });

    expect(first.res.status).toBe(201);
    expect(second.res.status).toBe(409);
    expect(second.res.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(await User.countDocuments({ email })).toBe(1);
  });

  it('allows re-registering a stale unverified email', async () => {
    const email = uniqueEmail('stale');
    const stale = await User.create({
      fullName: 'Stale User',
      email,
      role: 'investor',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
      pendingSince: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    await Session.create({
      userId: stale._id,
      tokenHash: sha256('stale-session-cookie'),
      type: 'pending',
      expiresAt: new Date(Date.now() + DAY_MS),
    });
    await AuthToken.create({
      type: 'verify_email',
      tokenHash: sha256('stale-verify-token'),
      userId: stale._id,
      email,
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    const { res, body } = await register(request(app), { email });

    expect(res.status).toBe(201);
    const user = await User.findOne({ email });
    expect(String(user._id)).not.toBe(String(stale._id));
    expect(await Session.countDocuments({ userId: stale._id })).toBe(0);
    expect(await AuthToken.countDocuments({ userId: stale._id })).toBe(0);
    expect(body.email).toBe(email);
  });

  it('blocks a fresh unverified email', async () => {
    const email = uniqueEmail('fresh');
    await User.create({
      fullName: 'Fresh User',
      email,
      role: 'technical',
      termsAcceptedAt: new Date(),
      termsVersion: '1.0',
      pendingSince: new Date(),
    });

    const { res } = await register(request(app), { email });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('keeps the account and returns emailSent false when sending fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    failNextSend();

    const { res, body } = await register(request(app));
    const user = await User.findOne({ email: body.email });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending_verification');
    expect(res.body.data.emailSent).toBe(false);
    expect(outbox).toHaveLength(0);
    expect(user).toBeTruthy();
    expect(await Session.countDocuments({ userId: user._id })).toBe(1);
    expect(
      await AuthToken.countDocuments({ userId: user._id, type: 'verify_email' })
    ).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(body.email);
  });
});

describe('Phase 3 session endpoint', () => {
  it('reports anonymous, pending_verification and authenticated', async () => {
    const anonymous = await get(request(app), '/api/auth/session');
    expect(anonymous.status).toBe(200);
    expect(anonymous.body.data).toEqual({ status: 'anonymous', user: null });

    const agent = request.agent(app);
    const { body } = await register(agent);

    const pending = await get(agent, '/api/auth/session');
    expect(pending.status).toBe(200);
    expect(pending.body.data.status).toBe('pending_verification');
    expect(pending.body.data.user.email).toBe(body.email);
    expect(pending.body.data.user.emailVerified).toBe(false);

    const token = lastToken();
    await post(agent, '/api/auth/verify-email', { token });

    const authenticated = await get(agent, '/api/auth/session');
    expect(authenticated.status).toBe(200);
    expect(authenticated.body.data.status).toBe('authenticated');
    expect(authenticated.body.data.user.email).toBe(body.email);
    expect(authenticated.body.data.user.emailVerified).toBe(true);
  });

  it('clears a stale session cookie and stays anonymous', async () => {
    const agent = request.agent(app);
    const { res: registered } = await register(agent);
    const rawCookie = cookieValue(sessionCookie(registered));

    await Session.updateOne(
      { tokenHash: sha256(rawCookie) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const res = await get(agent, '/api/auth/session');
    const cleared = sessionCookie(res);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ status: 'anonymous', user: null });
    expect(cleared).toMatch(/^su_session=;/);
    expect(cleared).toContain('HttpOnly');
    expect(cleared).toContain('SameSite=Lax');
    expect(cleared).toContain('Path=/');
    expect(cleared).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(cleared).not.toContain('Domain=');
  });

  it('returns 404 NOT_FOUND for unknown auth routes', async () => {
    const res = await get(request(app), '/api/auth/unknown-route');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('Phase 3 verify email', () => {
  it('verifies in the same browser and promotes the pending session', async () => {
    const agent = request.agent(app);
    const { res: registered, body } = await register(agent);
    const user = await User.findOne({ email: body.email });
    const pendingRaw = cookieValue(sessionCookie(registered));
    const token = lastToken();

    const res = await post(agent, '/api/auth/verify-email', { token });

    expect(res.status).toBe(200);
    expect(res.body.data.loggedIn).toBe(true);
    expect(res.body.data.user.emailVerified).toBe(true);
    expect(res.body.data.user).not.toHaveProperty('passwordHash');

    const fullCookie = sessionCookie(res);
    expect(fullCookie).toContain('HttpOnly');
    expect(fullCookie).toContain('SameSite=Lax');
    expect(fullCookie).toContain('Path=/');
    expect(fullCookie).not.toContain('Secure');
    expect(fullCookie.toLowerCase()).not.toContain('max-age');

    const sessions = await Session.find({ userId: user._id });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].type).toBe('full');
    expect(sessions[0].rememberMe).toBe(false);
    expect(sessions[0].tokenHash).toBe(sha256(cookieValue(fullCookie)));
    expect(
      await Session.countDocuments({ tokenHash: sha256(pendingRaw) })
    ).toBe(0);
    expect(
      await AuthToken.countDocuments({ userId: user._id, type: 'verify_email' })
    ).toBe(0);

    const refreshed = await User.findById(user._id);
    expect(refreshed.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('verifies in another browser without creating or changing a session', async () => {
    const browserA = request.agent(app);
    const { body } = await register(browserA);
    const user = await User.findOne({ email: body.email });
    const token = lastToken();

    const res = await post(request(app), '/api/auth/verify-email', { token });

    expect(res.status).toBe(200);
    expect(res.body.data.loggedIn).toBe(false);
    expect(sessionCookie(res)).toBeNull();
    expect(await Session.countDocuments({ userId: user._id })).toBe(0);

    const refreshed = await User.findById(user._id);
    expect(refreshed.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('rejects reused, expired, random and malformed tokens', async () => {
    const agent = request.agent(app);
    await register(agent);
    const token = lastToken();

    await post(agent, '/api/auth/verify-email', { token });
    const reused = await post(agent, '/api/auth/verify-email', { token });
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const second = await register(request(app));
    const expiredToken = lastToken();
    await AuthToken.updateOne(
      { tokenHash: sha256(expiredToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const expired = await post(request(app), '/api/auth/verify-email', {
      token: expiredToken,
    });
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const random = await post(request(app), '/api/auth/verify-email', {
      token: 'A'.repeat(43),
    });
    expect(random.status).toBe(400);
    expect(random.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const malformed = await post(request(app), '/api/auth/verify-email', {
      token: 'short',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
    expect(malformed.body.error.details.fields.token).toEqual(expect.any(String));

    expect(second.res.status).toBe(201);
  });
});

describe('Phase 3 resend verification', () => {
  it('replaces the old link, enforces the cooldown, and keeps the new link valid', async () => {
    const agent = request.agent(app);
    await register(agent);
    const firstToken = lastToken();

    const resent = await post(agent, '/api/auth/resend-verification', {});
    expect(resent.status).toBe(200);
    expect(resent.body.data.emailSent).toBe(true);

    const secondToken = lastToken();
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);

    const oldLink = await post(agent, '/api/auth/verify-email', {
      token: firstToken,
    });
    expect(oldLink.status).toBe(400);
    expect(oldLink.body.error.code).toBe('TOKEN_INVALID_OR_EXPIRED');

    const cooldown = await post(agent, '/api/auth/resend-verification', {});
    expect(cooldown.status).toBe(429);
    expect(cooldown.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(cooldown.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    const verified = await post(agent, '/api/auth/verify-email', {
      token: secondToken,
    });
    expect(verified.status).toBe(200);
    expect(verified.body.data.loggedIn).toBe(true);
  });

  it('returns 502 EMAIL_SEND_FAILED when the resend cannot be sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const agent = request.agent(app);
    await register(agent);
    failNextSend();

    const res = await post(agent, '/api/auth/resend-verification', {});

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('EMAIL_SEND_FAILED');
  });

  it('returns 401 without a session and 409 for a verified user', async () => {
    const anonymous = await post(request(app), '/api/auth/resend-verification', {});
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHENTICATED');

    const agent = request.agent(app);
    await register(agent);
    const token = lastToken();
    await post(agent, '/api/auth/verify-email', { token });

    const res = await post(agent, '/api/auth/resend-verification', {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_VERIFIED');
  });

  it('returns 401 when the session is not a pending session', async () => {
    const { body } = await register(request(app));
    const user = await User.findOne({ email: body.email });
    const raw = 'B'.repeat(43);

    await Session.create({
      userId: user._id,
      tokenHash: sha256(raw),
      type: 'full',
      rememberMe: false,
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    const res = await withCsrf(
      request(app)
        .post('/api/auth/resend-verification')
        .set('Cookie', `su_session=${raw}`)
    ).send({});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('Phase 3 change email', () => {
  it('changes the address, keeps the current session, and invalidates the old link', async () => {
    const agent = request.agent(app);
    const { res: registered, body } = await register(agent);
    const user = await User.findOne({ email: body.email });
    const currentRaw = cookieValue(sessionCookie(registered));
    const oldToken = lastToken();
    const otherRaw = 'C'.repeat(43);

    await Session.create({
      userId: user._id,
      tokenHash: sha256(otherRaw),
      type: 'pending',
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    const newEmail = uniqueEmail('changed');
    const res = await post(agent, '/api/auth/change-email', { email: newEmail });

    expect(res.status).toBe(200);
    expect(res.body.data.emailSent).toBe(true);
    expect(res.body.data.user.email).toBe(newEmail);
    expect(res.body.data.user.emailVerified).toBe(false);
    expect(res.body.data.user).not.toHaveProperty('passwordHash');

    expect(await Session.countDocuments({ tokenHash: sha256(otherRaw) })).toBe(0);
    expect(
      await Session.countDocuments({ tokenHash: sha256(currentRaw) })
    ).toBe(1);

    const newToken = lastToken();
    expect(newToken).not.toBe(oldToken);
    expect(
      await AuthToken.countDocuments({ tokenHash: sha256(oldToken) })
    ).toBe(0);

    const oldLink = await post(agent, '/api/auth/verify-email', {
      token: oldToken,
    });
    expect(oldLink.status).toBe(400);

    const newLink = await post(agent, '/api/auth/verify-email', {
      token: newToken,
    });
    expect(newLink.status).toBe(200);

    const updated = await User.findById(user._id);
    expect(updated.email).toBe(newEmail);
    expect(updated.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('rejects the same address case-insensitively', async () => {
    const agent = request.agent(app);
    const { body } = await register(agent);

    const res = await post(agent, '/api/auth/change-email', {
      email: body.email.toUpperCase(),
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SAME_EMAIL');
  });

  it('rejects an address already registered to another account', async () => {
    const agent = request.agent(app);
    await register(agent);
    const existing = await makeVerifiedUser();

    const res = await post(agent, '/api/auth/change-email', {
      email: existing.email,
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('returns 409 ALREADY_VERIFIED when the conditional update matches nothing', async () => {
    const agent = request.agent(app);
    await register(agent);
    vi.spyOn(User, 'updateOne').mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });

    const res = await post(agent, '/api/auth/change-email', {
      email: uniqueEmail('raced'),
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_VERIFIED');
  });

  it('keeps the new address when sending the new link fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const agent = request.agent(app);
    const { body } = await register(agent);
    const newEmail = uniqueEmail('failed-send');
    failNextSend();

    const res = await post(agent, '/api/auth/change-email', { email: newEmail });

    expect(res.status).toBe(200);
    expect(res.body.data.emailSent).toBe(false);
    expect(res.body.data.user.email).toBe(newEmail);
    expect(await User.countDocuments({ email: newEmail })).toBe(1);
  });

  it('enforces the change-email limit', async () => {
    const agent = request.agent(app);
    await register(agent);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const res = await post(agent, '/api/auth/change-email', {
        email: uniqueEmail(`limit-${attempt}`),
      });
      expect(res.status).toBe(200);
    }

    const blocked = await post(agent, '/api/auth/change-email', {
      email: uniqueEmail('limit-blocked'),
    });

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('returns 401 without a pending session', async () => {
    const anonymous = await post(request(app), '/api/auth/change-email', {
      email: uniqueEmail('anonymous'),
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 401 when the session is not pending', async () => {
    const { body } = await register(request(app));
    const user = await User.findOne({ email: body.email });
    const raw = 'D'.repeat(43);

    await Session.create({
      userId: user._id,
      tokenHash: sha256(raw),
      type: 'full',
      rememberMe: false,
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    const res = await withCsrf(
      request(app)
        .post('/api/auth/change-email')
        .set('Cookie', `su_session=${raw}`)
    ).send({ email: uniqueEmail('not-pending') });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect((await User.findById(user._id)).email).toBe(user.email);
  });
});
