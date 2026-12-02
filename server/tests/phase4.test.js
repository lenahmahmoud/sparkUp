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
import app from '../src/index.js';
import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import { sha256 } from '../src/utils/crypto.js';
import { hashPassword } from '../src/services/password.service.js';
import { LIMITS, consume } from '../src/services/rateLimit.service.js';
import { clearOutbox, outbox } from '../src/services/email.service.js';

const CLIENT_URL = 'http://localhost:5173';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD = 'StrongPass1';

let passwordHash;
let counter = 0;

const uniqueEmail = (prefix = 'user') =>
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

const maxAgeSeconds = (cookie) => {
  const match = cookie?.match(/Max-Age=(\d+)/i);
  return match ? Number(match[1]) : null;
};

const makeUser = async ({
  verified = true,
  withPassword = true,
  email = uniqueEmail('phase4'),
  googleId,
  role = 'entrepreneur',
} = {}) => {
  const data = {
    fullName: 'Phase Four User',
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

const login = (client, email, password = PASSWORD, rememberMe) =>
  post(client, '/api/auth/login', { email, password, rememberMe });

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  clearOutbox();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 4 protected routes', () => {
  it('returns 401 UNAUTHENTICATED for an anonymous /api/me request', async () => {
    const res = await get(request(app), '/api/me');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 403 EMAIL_NOT_VERIFIED for a pending session on /api/me', async () => {
    const agent = request.agent(app);
    const user = await makeUser({ verified: false });

    const loginRes = await login(agent, user.email);
    expect(loginRes.status).toBe(403);

    const res = await get(agent, '/api/me');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('treats unknown protected paths as 401 anonymous and 404 when authenticated', async () => {
    const anonymous = await get(request(app), '/api/community');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHENTICATED');

    const agent = request.agent(app);
    const user = await makeUser();
    const loginRes = await login(agent, user.email);
    expect(loginRes.status).toBe(200);

    const authenticated = await get(agent, '/api/community');
    expect(authenticated.status).toBe(404);
    expect(authenticated.body.error.code).toBe('NOT_FOUND');
  });

  it('returns 404 NOT_FOUND for unknown auth paths', async () => {
    const res = await get(request(app), '/api/auth/nope');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('Phase 4 login', () => {
  it('logs in with rememberMe and creates a 30 day full session', async () => {
    const agent = request.agent(app);
    const user = await makeUser();

    const res = await login(agent, user.email, PASSWORD, true);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      status: 'authenticated',
      user: {
        id: String(user._id),
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        emailVerified: true,
        createdAt: expect.any(String),
      },
    });

    const cookie = sessionCookie(res);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    expect(cookie).not.toContain('Domain=');
    expect(maxAgeSeconds(cookie)).toBe(30 * 24 * 60 * 60);

    const session = await Session.findOne({ userId: user._id });
    expect(session.type).toBe('full');
    expect(session.rememberMe).toBe(true);
    expect(session.tokenHash).toBe(sha256(cookieValue(cookie)));
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      29 * DAY_MS
    );
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      30 * DAY_MS
    );

    const me = await get(agent, '/api/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user).toEqual(res.body.data.user);
  });

  it('logs in without rememberMe and creates a 1 day session cookie', async () => {
    const user = await makeUser();

    const res = await login(request(app), user.email, PASSWORD, false);

    expect(res.status).toBe(200);

    const cookie = sessionCookie(res);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    expect(cookie).not.toContain('Domain=');
    expect(maxAgeSeconds(cookie)).toBeNull();
    expect(cookie).not.toMatch(/Expires=/i);

    const session = await Session.findOne({ userId: user._id });
    expect(session.type).toBe('full');
    expect(session.rememberMe).toBe(false);
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000
    );
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      DAY_MS
    );
  });

  it('normalizes email case and surrounding spaces', async () => {
    const user = await makeUser({ email: uniqueEmail('case') });

    const res = await login(request(app), `  ${user.email.toUpperCase()}  `);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
  });

  it('returns identical 401 responses for a wrong password and an unknown email', async () => {
    const user = await makeUser();

    const wrongPassword = await login(request(app), user.email, 'WrongPass1');
    const unknownEmail = await login(
      request(app),
      uniqueEmail('missing'),
      'WrongPass1'
    );

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: 'Incorrect email or password.',
    });
  });

  it('rejects a Google-only account with the same 401', async () => {
    const user = await makeUser({
      withPassword: false,
      googleId: `google-id-${Date.now()}-${++counter}`,
    });

    const res = await login(request(app), user.email, PASSWORD);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.error.message).toBe('Incorrect email or password.');
    expect(JSON.stringify(res.body)).not.toContain(user.googleId);
  });

  it('returns 403 with a pending cookie for an unverified login and allows resend', async () => {
    const agent = request.agent(app);
    const user = await makeUser({ verified: false });

    const res = await login(agent, user.email, PASSWORD, true);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(res.body.error.details.email).toBe(user.email);
    expect(outbox).toHaveLength(0);

    const cookie = sessionCookie(res);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    expect(cookie).not.toContain('Domain=');
    expect(maxAgeSeconds(cookie)).toBeNull();

    const session = await Session.findOne({ userId: user._id });
    expect(session.type).toBe('pending');
    expect(session.rememberMe).toBe(false);
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000
    );
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      DAY_MS
    );

    const me = await get(agent, '/api/me');
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const resend = await post(agent, '/api/auth/resend-verification', {});
    expect(resend.status).toBe(200);
    expect(resend.body.data.emailSent).toBe(true);
    expect(outbox).toHaveLength(1);

    const wrongPassword = await login(agent, user.email, 'WrongPass1');
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('logs out, rejects the old cookie, and allows logout without a cookie', async () => {
    const agent = request.agent(app);
    const user = await makeUser();

    const loginRes = await login(agent, user.email);
    expect(loginRes.status).toBe(200);
    const rawCookie = cookieValue(sessionCookie(loginRes));

    const logoutRes = await post(agent, '/api/auth/logout', {});
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.data).toEqual({});
    expect(sessionCookie(logoutRes)).toMatch(/^su_session=;/);
    expect(await Session.countDocuments({ userId: user._id })).toBe(0);

    const agentMe = await get(agent, '/api/me');
    expect(agentMe.status).toBe(401);

    const oldCookie = await request(app)
      .get('/api/me')
      .set('origin', CLIENT_URL)
      .set('Cookie', `su_session=${rawCookie}`);
    expect(oldCookie.status).toBe(401);
    expect(oldCookie.body.error.code).toBe('UNAUTHENTICATED');

    const anonymousLogout = await post(
      request(app),
      '/api/auth/logout',
      {}
    );
    expect(anonymousLogout.status).toBe(200);
    expect(anonymousLogout.body.data).toEqual({});
  });

  it('rejects a session whose database expiry is in the past', async () => {
    const agent = request.agent(app);
    const user = await makeUser();

    const loginRes = await login(agent, user.email);
    expect(loginRes.status).toBe(200);

    await Session.updateOne(
      { userId: user._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const res = await get(agent, '/api/me');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 429 with Retry-After on the 11th failed login attempt', async () => {
    const user = await makeUser();

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await login(request(app), user.email, 'WrongPass1');
      expect(res.status).toBe(401);
    }

    const blocked = await login(request(app), user.email, 'WrongPass1');

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(blocked.body.error.details.retryAfterSeconds).toBeGreaterThanOrEqual(
      1
    );
  });

  it('resets the failed-login counter after a successful login', async () => {
    const user = await makeUser();

    for (let attempt = 1; attempt <= 9; attempt += 1) {
      const res = await login(request(app), user.email, 'WrongPass1');
      expect(res.status).toBe(401);
    }

    const success = await login(request(app), user.email);
    expect(success.status).toBe(200);

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await login(request(app), user.email, 'WrongPass1');
      expect(res.status).toBe(401);
    }
  });

  it('enforces the login-ip limit with the configured values', async () => {
    const ip = '198.51.100.77';
    const { limit, windowSeconds } = LIMITS['login-ip'];

    for (let attempt = 1; attempt <= limit; attempt += 1) {
      await consume('login-ip', ip, limit, windowSeconds);
    }

    let blocked;
    try {
      await consume('login-ip', ip, limit, windowSeconds);
    } catch (error) {
      blocked = error;
    }

    expect(blocked).toMatchObject({
      status: 429,
      code: 'TOO_MANY_REQUESTS',
    });
    expect(blocked.details.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('deletes the incoming session before creating a new login session', async () => {
    const agent = request.agent(app);
    const user = await makeUser();

    const first = await login(agent, user.email);
    expect(first.status).toBe(200);
    const oldRaw = cookieValue(sessionCookie(first));

    const second = await login(agent, user.email);
    expect(second.status).toBe(200);
    const newRaw = cookieValue(sessionCookie(second));

    expect(newRaw).not.toBe(oldRaw);
    expect(await Session.countDocuments({ userId: user._id })).toBe(1);
    expect(
      await Session.countDocuments({ tokenHash: sha256(oldRaw) })
    ).toBe(0);
    expect(
      await Session.countDocuments({ tokenHash: sha256(newRaw) })
    ).toBe(1);
  });

  it('never exposes passwordHash, googleId or the password', async () => {
    const spies = ['log', 'info', 'warn', 'error'].map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {})
    );
    const user = await makeUser({
      googleId: `google-id-${Date.now()}-${++counter}`,
    });

    const success = await login(request(app), user.email, PASSWORD, true);
    expect(success.status).toBe(200);

    const failure = await login(request(app), user.email, 'WrongPass1');
    expect(failure.status).toBe(401);

    const cookie = sessionCookie(success);
    for (const surface of [
      JSON.stringify(success.body),
      JSON.stringify(failure.body),
      cookie,
    ]) {
      expect(surface).not.toContain(user.passwordHash);
      expect(surface).not.toContain(user.googleId);
      expect(surface).not.toContain(PASSWORD);
    }

    const logged = spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) =>
        args
          .map((value) =>
            typeof value === 'string' ? value : JSON.stringify(value)
          )
          .join(' ')
      )
      .join(' ');

    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain(user.passwordHash);
  });
});
