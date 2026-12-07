import { beforeEach, describe, expect, it, vi } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { AppError } from '../../src/utils/AppError.js';
import { api } from '../helpers.js';
import {
  authedUser,
  patchProfile,
  startSetup,
} from './phase2.helpers.js';
import {
  checkVerification,
  publishedUser,
  startVerification,
} from './phase5.helpers.js';

const dnsState = vi.hoisted(() => ({
  result: { verified: false },
  beforeResolve: null,
  error: null,
}));

vi.mock('../../src/services/dnsVerify.js', async (importOriginal) => {
  const actual = await importOriginal();

  return {
    ...actual,
    checkChallengeWithTimeout: vi.fn(async () => {
      if (dnsState.beforeResolve) await dnsState.beforeResolve();
      if (dnsState.error) throw dnsState.error;
      return dnsState.result;
    }),
  };
});

const URL_A = 'https://www.apex.ai/one';
const URL_A_PATH = 'https://www.apex.ai/two';
const URL_B = 'https://other.example.com/one';

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

async function pendingChallenge(cookie, url = URL_A) {
  await patchProfile(cookie, { website: { websiteUrl: url } });
  const res = await startVerification(cookie);

  expect(res.status).toBe(200);
  return res.body.data.startup.profile.website.domainVerification;
}

async function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

async function ownerView(cookie) {
  const res = await api().get('/api/startups/me', { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.body.data.startup;
}

beforeEach(() => {
  dnsState.result = { verified: false };
  dnsState.beforeResolve = null;
  dnsState.error = null;
});

describe('website verification start', () => {
  it('returns DOMAIN_NOT_SET when no website is stored', async () => {
    const { cookie } = await startedUser();

    const res = await startVerification(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DOMAIN_NOT_SET');
  });

  it('creates a pending challenge with the expected record host and token', async () => {
    const { cookie } = await startedUser();
    await patchProfile(cookie, { website: { websiteUrl: URL_A } });

    const res = await startVerification(cookie);

    expect(res.status).toBe(200);
    const verification =
      res.body.data.startup.profile.website.domainVerification;

    expect(verification.status).toBe('pending');
    expect(verification.host).toBe('www.apex.ai');
    expect(verification.recordHost).toBe('_sparkup-verify.www.apex.ai');
    expect(verification.recordValue).toMatch(
      /^sparkup-site-verification=[a-f0-9]{32}$/
    );
    expect(verification.checkedAt).toBeNull();
    expect(verification.verifiedAt).toBeNull();
  });

  it('reuses a pending challenge for the same host without a new token', async () => {
    const { cookie } = await startedUser();
    const first = await pendingChallenge(cookie);
    const before = await ownerView(cookie);

    const res = await startVerification(cookie);
    const second = res.body.data.startup.profile.website.domainVerification;

    expect(res.status).toBe(200);
    expect(second.recordValue).toBe(first.recordValue);
    expect(res.body.data.startup.revision).toBe(before.revision);
  });

  it('does not replace an already verified challenge for the same host', async () => {
    const { cookie } = await startedUser();
    const first = await pendingChallenge(cookie);
    dnsState.result = { verified: true };

    const checked = await checkVerification(cookie);
    expect(checked.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });

    const res = await startVerification(cookie);
    const verification =
      res.body.data.startup.profile.website.domainVerification;

    expect(res.status).toBe(200);
    expect(verification.status).toBe('verified');
    expect(verification.recordValue).toBe(first.recordValue);
  });
});

describe('website verification check', () => {
  it('returns VERIFICATION_NOT_PENDING when nothing was started', async () => {
    const { cookie } = await startedUser();
    await patchProfile(cookie, { website: { websiteUrl: URL_A } });

    const res = await checkVerification(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VERIFICATION_NOT_PENDING');
  });

  it('keeps the challenge pending when the TXT record is missing', async () => {
    const { cookie } = await startedUser();
    const challenge = await pendingChallenge(cookie);

    const res = await checkVerification(cookie);
    const verification =
      res.body.data.startup.profile.website.domainVerification;

    expect(res.status).toBe(200);
    expect(res.body.data.verification).toEqual({
      status: 'pending',
      found: false,
    });
    expect(verification.status).toBe('pending');
    expect(verification.recordValue).toBe(challenge.recordValue);
    expect(verification.checkedAt).toBeTruthy();
    expect(verification.verifiedAt).toBeNull();
  });

  it('marks the challenge verified when the exact TXT record exists', async () => {
    const { cookie } = await startedUser();
    const challenge = await pendingChallenge(cookie);
    dnsState.result = { verified: true };

    const res = await checkVerification(cookie);
    const verification =
      res.body.data.startup.profile.website.domainVerification;

    expect(res.status).toBe(200);
    expect(res.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });
    expect(verification.status).toBe('verified');
    expect(verification.verifiedAt).toBeTruthy();
    expect(verification.recordValue).toBe(challenge.recordValue);
  });

  it('returns the stored verified state without a second DNS lookup', async () => {
    const { cookie } = await startedUser();
    await pendingChallenge(cookie);
    dnsState.result = { verified: true };
    await checkVerification(cookie);

    dnsState.result = { verified: false };
    const res = await checkVerification(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });
  });

  it('resets a pending challenge when the stored host no longer matches', async () => {
    const { user, cookie } = await startedUser();
    await pendingChallenge(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      { $set: { 'profile.website.websiteUrl': URL_B } }
    );

    const res = await checkVerification(cookie);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DOMAIN_NOT_SET');

    const verification = (await rawStartup(user)).profile.website
      .domainVerification;
    expect(verification.status).toBe('unverified');
    expect(verification.recordValue).toBeNull();
  });

  it('never lets a stale lookup mark a changed host as verified', async () => {
    const { user, cookie } = await startedUser();
    await pendingChallenge(cookie);

    dnsState.result = { verified: true };
    dnsState.beforeResolve = async () => {
      await patchProfile(cookie, { website: { websiteUrl: URL_B } });
    };

    const res = await checkVerification(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.verification).toEqual({
      status: 'unverified',
      found: false,
    });

    const verification = (await rawStartup(user)).profile.website
      .domainVerification;
    expect(verification.status).toBe('unverified');
  });

  it('maps a DNS timeout/failure to DNS_LOOKUP_FAILED', async () => {
    const { cookie } = await startedUser();
    await pendingChallenge(cookie);

    dnsState.error = new AppError(
      502,
      'DNS_LOOKUP_FAILED',
      'DNS lookup failed'
    );

    const res = await checkVerification(cookie);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DNS_LOOKUP_FAILED');
  });

  it('enforces the dns-check rate limit', async () => {
    const { cookie } = await startedUser();
    await pendingChallenge(cookie);

    for (let index = 0; index < 10; index += 1) {
      const res = await checkVerification(cookie);
      expect(res.status).toBe(200);
    }

    const blocked = await checkVerification(cookie);

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('website verification on profile updates', () => {
  it('resets verification when the host changes', async () => {
    const { cookie } = await startedUser();
    await pendingChallenge(cookie);
    dnsState.result = { verified: true };
    await checkVerification(cookie);

    const res = await patchProfile(cookie, {
      website: { websiteUrl: URL_B },
    });

    expect(res.status).toBe(200);
    expect(
      res.body.data.startup.profile.website.domainVerification.status
    ).toBe('unverified');
    expect(res.body.data.startup.profile.website.domainVerification.host).toBeNull();
  });

  it('preserves verification for a path-only change on the same host', async () => {
    const { cookie } = await startedUser();
    await pendingChallenge(cookie);
    dnsState.result = { verified: true };
    const checked = await checkVerification(cookie);
    const verifiedAt =
      checked.body.data.startup.profile.website.domainVerification.verifiedAt;

    const res = await patchProfile(cookie, {
      website: { websiteUrl: URL_A_PATH },
    });
    const verification =
      res.body.data.startup.profile.website.domainVerification;

    expect(res.status).toBe(200);
    expect(verification.status).toBe('verified');
    expect(verification.host).toBe('www.apex.ai');
    expect(verification.verifiedAt).toBe(verifiedAt);
    expect(res.body.data.startup.profile.website.websiteUrl).toBe(URL_A_PATH);
  });

  it('allows verification to continue after publishing', async () => {
    const { cookie } = await publishedUser();

    const patch = await patchProfile(cookie, {
      website: { websiteUrl: URL_A },
    });
    expect(patch.status).toBe(200);

    const started = await startVerification(cookie);
    expect(started.status).toBe(200);
    expect(
      started.body.data.startup.profile.website.domainVerification.status
    ).toBe('pending');

    dnsState.result = { verified: true };
    const checked = await checkVerification(cookie);

    expect(checked.status).toBe(200);
    expect(checked.body.data.verification).toEqual({
      status: 'verified',
      found: true,
    });
  });
});
