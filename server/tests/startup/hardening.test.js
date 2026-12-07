import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs/promises';
import path from 'node:path';
import app from '../../src/index.js';
import Startup from '../../src/models/Startup.js';
import { env } from '../../src/config/env.js';
import { startChallenge, checkChallenge } from '../../src/services/dnsVerify.js';
import { AppError } from '../../src/utils/AppError.js';
import { api, CLIENT_URL } from '../helpers.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  patchProfile,
  startSetup,
} from './phase2.helpers.js';
import {
  confirmation,
  moveStep,
  preview,
  publish,
  checkVerification,
  startVerification,
} from './phase5.helpers.js';
import { makePdf, pngBuffer, uploadRequest } from './files.helpers.js';
import { uploadDeck, startAnalysis, getCurrent, applyAnalysis, cancelAnalysis, clearMockEnv, setMockEnv } from './analysis.helpers.js';

async function ownerSetup() {
  const owner = await authedUser();
  await startSetup(owner.cookie);
  return owner;
}

async function publishedDraftOwner() {
  const owner = await ownerSetup();
  await patchProfile(owner.cookie, REQUIRED_PROFILE);
  await api().post('/api/startups/me/setup/skip-ai', {}, { headers: { cookie: owner.cookie } });
  await moveStep(owner.cookie, 'complete');
  await moveStep(owner.cookie, 'preview');
  const pub = await publish(owner.cookie);
  expect(pub.status).toBe(201);
  return owner;
}

afterEach(() => {
  clearMockEnv();
  vi.restoreAllMocks();
});

describe('Phase 8 hardening - route protection', () => {
  it('rejects unauthenticated requests to protected startup routes with 401', async () => {
    const jobId = 'job-123';
    const slug = 'apex-ai';

    const cases = [
      ['get', '/api/startups/me'],
      ['post', '/api/startups/me/setup/start'],
      ['put', '/api/startups/me/setup/step'],
      ['post', '/api/startups/me/setup/skip-ai'],
      ['post', '/api/startups/me/analysis'],
      ['get', '/api/startups/me/analysis/current'],
      ['post', '/api/startups/me/analysis/cancel'],
      ['post', `/api/startups/me/analysis/${jobId}/apply`],
      ['patch', '/api/startups/me/profile'],
      ['post', '/api/startups/me/profile/confirm'],
      ['post', '/api/startups/me/website/verification/start'],
      ['post', '/api/startups/me/website/verification/check'],
      ['get', '/api/startups/me/preview'],
      ['post', '/api/startups/me/publish'],
      ['get', '/api/startups/me/confirmation'],
      ['delete', '/api/startups/me/deck'],
      ['get', '/api/startups/me/deck/file'],
      ['delete', '/api/startups/me/logo'],
      ['get', '/api/startups/me/logo'],
      ['get', `/api/startups/${slug}`],
      ['get', `/api/startups/${slug}/logo`],
    ];

    for (const [method, url] of cases) {
      let req = request(app)[method](url).set('origin', CLIENT_URL);
      if (['post', 'put', 'patch', 'delete'].includes(method)) {
        req = req.set('content-type', 'application/json').send({});
      }
      const res = await req;
      expect(res.status, `method=${method} url=${url}`).toBe(401);
      expect(res.body.error?.code).toBe('UNAUTHENTICATED');
    }
  });

  it('rejects unauthenticated multipart uploads with 401', async () => {
    const deck = await uploadRequest({
      url: '/api/startups/me/deck',
      cookie: null,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });
    expect(deck.status).toBe(401);
    expect(deck.body.error.code).toBe('UNAUTHENTICATED');

    const logo = await uploadRequest({
      url: '/api/startups/me/logo',
      cookie: null,
      buffer: pngBuffer(),
      filename: 'logo.png',
      contentType: 'image/png',
    });
    expect(logo.status).toBe(401);
    expect(logo.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('keeps public startup routes accessible to any verified role but not entrepreneur-only', async () => {
    const owner = await publishedDraftOwner();
    const raw = await Startup.findOne({ ownerId: owner.user._id }).lean();

    for (const role of ['entrepreneur', 'investor', 'technical']) {
      const viewer = await authedUser({ role });
      const res = await api().get(`/api/startups/${raw.slug}`, {
        headers: { cookie: viewer.cookie },
      });
      expect(res.status, `role=${role}`).toBe(200);
      expect(res.body.data.startup.slug).toBe(raw.slug);
    }
  });
});

describe('Phase 8 hardening - ownership and ID control', () => {
  it('ignores client-supplied owner/startup IDs and only mutates the authenticated owner startup', async () => {
    const a = await ownerSetup();
    const b = await ownerSetup();

    await patchProfile(a.cookie, { basics: { name: 'Owner A' } });
    await patchProfile(b.cookie, { basics: { name: 'Owner B' } });

    const beforeA = await Startup.findOne({ ownerId: a.user._id }).lean();
    const beforeB = await Startup.findOne({ ownerId: b.user._id }).lean();

    const res = await patchProfile(a.cookie, {
      basics: { oneLineDescription: 'Only A changes' },
      ownerId: String(b.user._id),
      startupId: String(beforeB._id),
      id: String(beforeB._id),
    });

    expect(res.status).toBe(422);

    const afterA = await Startup.findOne({ ownerId: a.user._id }).lean();
    const afterB = await Startup.findOne({ ownerId: b.user._id }).lean();

    expect(afterA.profile?.basics?.oneLineDescription ?? null).toBeNull();
    expect(afterA.ownerId.toString()).toBe(beforeA.ownerId.toString());
    expect(afterB.profile.basics.name).toBe('Owner B');
    expect(afterB.ownerId.toString()).toBe(beforeB.ownerId.toString());
    expect(afterB.revision).toBe(beforeB.revision);
  });

  it('does not expose another owner private deck/logo through owner endpoints', async () => {
    const a = await ownerSetup();
    const b = await ownerSetup();
    await uploadRequest({ url: '/api/startups/me/deck', cookie: a.cookie, buffer: await makePdf(1), filename: 'a.pdf' });
    await uploadRequest({ url: '/api/startups/me/logo', cookie: a.cookie, buffer: pngBuffer(), filename: 'a.png', contentType: 'image/png' });

    // B has a startup but no deck/logo; owner endpoints resolve by authenticated owner only.
    const deck = await api().get('/api/startups/me/deck/file', { headers: { cookie: b.cookie } });
    expect(deck.status).toBe(404);
    expect(deck.body.error.code).toBe('DECK_NOT_FOUND');

    const logo = await api().get('/api/startups/me/logo', { headers: { cookie: b.cookie } });
    expect(logo.status).toBe(404);
    expect(logo.body.error.code).toBe('LOGO_NOT_FOUND');

    // B cannot read A's bytes by guessing; there is no ID-based download endpoint.
    const aRaw = await Startup.findOne({ ownerId: a.user._id }).lean();
    const bView = await api().get('/api/startups/me', { headers: { cookie: b.cookie } });
    expect(bView.status).toBe(200);
    expect(bView.body.data.startup.id).not.toBe(String(aRaw._id));
    expect(bView.body.data.startup.deck).toBeNull();
    expect(aRaw.deck.storageKey).toBeTruthy();
  });
});

describe('Phase 8 hardening - mass assignment and NoSQL injection', () => {
  it('rejects forbidden/profile-protected fields and leaves stored startup unchanged', async () => {
    const owner = await ownerSetup();
    const before = await Startup.findOne({ ownerId: owner.user._id }).lean();

    const bodies = [
      { status: 'published' },
      { slug: 'hijacked' },
      { deck: { fileId: 'x' } },
      { logo: { fileId: 'x' } },
      { revision: 999 },
      { ownerId: '507f1f77bcf86cd799439011' },
      { profile: { basics: { name: 'x' } } },
      { setup: { currentStep: 'confirmation' } },
    ];

    for (const body of bodies) {
      const res = await patchProfile(owner.cookie, body);
      expect(res.status, `body=${JSON.stringify(body)}`).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    const after = await Startup.findOne({ ownerId: owner.user._id }).lean();
    expect(after.status).toBe(before.status);
    expect(after.slug).toBe(before.slug);
    expect(after.revision).toBe(before.revision);
    expect(after.ownerId.toString()).toBe(before.ownerId.toString());
    expect(after.deck).toEqual(before.deck);
    expect(after.logo).toEqual(before.logo);
  });

  it('rejects NoSQL operator injection payloads', async () => {
    const owner = await ownerSetup();

    const bodies = [
      { basics: { name: { $ne: null } } },
      { basics: { name: { $gt: '' } } },
      { $set: { 'basics.name': 'x' } },
      { 'basics.name': 'flat dotted key' },
      { basics: { 'name.$ne': 'x' } },
    ];

    for (const body of bodies) {
      const res = await api().patch('/api/startups/me/profile', body, {
        headers: { cookie: owner.cookie },
      });
      expect(res.status, `body=${JSON.stringify(body)}`).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    const raw = await Startup.findOne({ ownerId: owner.user._id }).lean();
    expect(raw.profile?.basics?.name ?? null).toBeNull();
  });
});

describe('Phase 8 hardening - error and logging safety', () => {
  it('returns safe error envelope without stack or raw internal details', async () => {
    const owner = await ownerSetup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.spyOn(Startup, 'findOne').mockImplementationOnce(() => {
      throw Object.assign(new Error('mongodb://user:secret@host/db'), {
        code: 'SOME_INTERNAL',
      });
    });

    const res = await api().get('/api/startups/me', {
      headers: { cookie: owner.cookie },
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect(JSON.stringify(res.body)).not.toContain('mongodb://');
    expect(JSON.stringify(res.body)).not.toContain('stack');

    const logged = spy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('[error]');
    expect(logged).not.toContain('secret');
    expect(logged).not.toContain('mongodb://');
    expect(logged).not.toContain('/api/startups/me/profile');
  });

  it('does not log request bodies for validation errors', async () => {
    const owner = await ownerSetup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await patchProfile(owner.cookie, {
      basics: { name: { $ne: 'LEAK_THIS_VALUE' } },
    });

    expect(res.status).toBe(422);
    const logged = spy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).not.toContain('LEAK_THIS_VALUE');
  });
});

describe('Phase 8 hardening - uploads and storage', () => {
  it('stores uploads outside static serving and does not expose express.static', async () => {
    const createAppSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/createApp.js'),
      'utf8'
    );
    expect(createAppSource).not.toContain('express.static');

    const root = path.resolve(env.UPLOAD_DIR);
    const publicDir = path.resolve(process.cwd(), 'public');
    const srcDir = path.resolve(process.cwd(), 'src');
    expect(root.startsWith(publicDir)).toBe(false);
    expect(root.startsWith(srcDir)).toBe(false);
  });

  it('keeps deck bytes owner-only and unavailable through public routes', async () => {
    const owner = await ownerSetup();
    await uploadDeck(owner.cookie, 1);

    const other = await authedUser();
    const foreign = await api().get('/api/startups/me/deck/file', {
      headers: { cookie: other.cookie },
    });
    expect(foreign.status).toBe(404);
    // No startup exists for this owner; ownership is session-derived.
    expect(foreign.body.error.code).toBe('STARTUP_NOT_FOUND');

    const published = await publishedDraftOwner();
    const raw = await Startup.findOne({ ownerId: published.user._id }).lean();
    // published by helper has no deck
    expect(raw.deck).toBeNull();
  });
});

describe('Phase 8 hardening - public data privacy', () => {
  it('public view omits private/internal fields', async () => {
    const owner = await publishedDraftOwner();
    const raw = await Startup.findOne({ ownerId: owner.user._id }).lean();
    const viewer = await authedUser({ role: 'investor' });

    const res = await api().get(`/api/startups/${raw.slug}`, {
      headers: { cookie: viewer.cookie },
    });
    expect(res.status).toBe(200);
    const view = res.body.data.startup;
    const serialized = JSON.stringify(view);

    for (const forbidden of [
      'ownerId',
      'fieldMeta',
      'revision',
      'setup',
      'analysis',
      'lastAnalysis',
      'storageKey',
      'recordValue',
      'recordHost',
      'ownerDisplay',
      'requiredMissing',
      'email',
      'passwordHash',
      'providerJobId',
    ]) {
      expect(serialized).not.toContain(forbidden);
      expect(view).not.toHaveProperty(forbidden);
    }

    expect(view).not.toHaveProperty('_id');
    expect(view).not.toHaveProperty('id');
  });
});

describe('Phase 8 hardening - URL and plain-text safety', () => {
  it('rejects unsafe URL schemes and accepts safe https URLs', async () => {
    const owner = await ownerSetup();

    const bad = [
      { website: { websiteUrl: 'javascript:alert(1)' } },
      { website: { websiteUrl: 'file:///etc/passwd' } },
      { website: { productDemoUrl: 'data:text/html,<script>alert(1)</script>' } },
      { links: { linkedinUrl: 'ftp://linkedin.com/company/x' } },
      { links: { xUrl: 'http://localhost:3000/x' } },
      { links: { githubUrl: 'https://127.0.0.1/repo' } },
    ];

    for (const body of bad) {
      const res = await patchProfile(owner.cookie, body);
      expect(res.status, `body=${JSON.stringify(body)}`).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    const ok = await patchProfile(owner.cookie, {
      website: { websiteUrl: 'https://example.com/path?q=1' },
      links: { linkedinUrl: 'https://www.linkedin.com/company/apex' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.startup.profile.website.websiteUrl).toBe(
      'https://example.com/path?q=1'
    );
  });

  it('stores user text as plain text without transforming HTML-like input', async () => {
    const owner = await ownerSetup();
    const payload = '<img src=x onerror=alert(1)> <b>bold</b>';

    const res = await patchProfile(owner.cookie, {
      basics: { oneLineDescription: payload },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.profile.basics.oneLineDescription).toBe(payload);

    const raw = await Startup.findOne({ ownerId: owner.user._id }).lean();
    expect(raw.profile.basics.oneLineDescription).toBe(payload);
  });
});

describe('Phase 8 hardening - DNS verification SSRF boundaries', () => {
  it('uses DNS TXT lookup only for the derived _sparkup-verify host', async () => {
    const previous = process.env.DNS_VERIFY_MODE;
    process.env.DNS_VERIFY_MODE = 'real';
    try {
      const resolver = vi.fn().mockResolvedValue([['sparkup-site-verification=abc']]);
      const result = await checkChallenge(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=abc',
        },
        resolver
      );

      expect(result).toEqual({ verified: true });
      expect(resolver).toHaveBeenCalledTimes(1);
      expect(resolver).toHaveBeenCalledWith('_sparkup-verify.example.com');
    } finally {
      if (previous === undefined) delete process.env.DNS_VERIFY_MODE;
      else process.env.DNS_VERIFY_MODE = previous;
    }
  });

  it('does not perform HTTP fetches during DNS verification', async () => {
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    try {
      const resolver = vi.fn().mockResolvedValue([]);
      await checkChallenge(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=abc',
        },
        resolver
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('derives challenge host only from a normalized website URL hostname', () => {
    const challenge = startChallenge('https://Sub.Example.COM/path');
    expect(challenge.host).toBe('sub.example.com');
    expect(challenge.recordHost).toBe('_sparkup-verify.sub.example.com');
    expect(challenge.recordValue).toMatch(/^sparkup-site-verification=/);
  });

  it('rejects internal/local URL targets before verification can be started', async () => {
    const owner = await ownerSetup();

    for (const websiteUrl of [
      'http://localhost',
      'https://127.0.0.1',
      'https://10.0.0.1',
      'http://169.254.169.254',
      'https://[::1]',
    ]) {
      const patch = await patchProfile(owner.cookie, { website: { websiteUrl } });
      expect(patch.status, websiteUrl).toBe(422);
    }

    const start = await startVerification(owner.cookie);
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('DOMAIN_NOT_SET');
  });
});
