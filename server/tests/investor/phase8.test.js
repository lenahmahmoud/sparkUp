import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { api } from '../helpers.js';
import { authedUser } from '../startup/phase2.helpers.js';
import Investor from '../../src/models/Investor.model.js';

const VALID_INVESTMENT_ID = '00000000-0000-4000-8000-000000000000';

// Every investor owner route plus the public profile route. Keep this list in
// sync with src/routes/investor.routes.js and src/routes/investorPublic.routes.js.
const OWNER_ROUTES = [
  ['get', '/api/investors/me'],
  ['post', '/api/investors/me/setup/start'],
  ['put', '/api/investors/me/setup/step'],
  ['patch', '/api/investors/me/profile'],
  ['get', '/api/investors/me/insights'],
  ['get', '/api/investors/me/preview'],
  ['post', '/api/investors/me/publish'],
  ['get', '/api/investors/me/confirmation'],
  ['patch', '/api/investors/me/visibility'],
  ['post', '/api/investors/me/investments'],
  ['put', `/api/investors/me/investments/${VALID_INVESTMENT_ID}`],
  ['delete', `/api/investors/me/investments/${VALID_INVESTMENT_ID}`],
];

const PUBLIC_ROUTE = ['get', '/api/investors/example-slug'];

async function call(method, url, { cookie, body } = {}) {
  const options = cookie ? { headers: { cookie } } : {};
  if (method === 'get') return api().get(url, options);
  return api()[method](url, body ?? {}, options);
}

const startMe = (cookie) => call('post', '/api/investors/me/setup/start', { cookie });
const getMe = (cookie) => call('get', '/api/investors/me', { cookie });
const patchProfile = (cookie, body) => call('patch', '/api/investors/me/profile', { cookie, body });
const putStep = (cookie, step) => call('put', '/api/investors/me/setup/step', { cookie, body: { step } });
const addInvestment = (cookie, body) => call('post', '/api/investors/me/investments', { cookie, body });

const ANGEL_PROFILE = {
  identity: { classification: 'angel', location: 'Cairo' },
  ticket: { minCheckUsd: 25000, maxCheckUsd: 100000 },
  preferences: { stages: ['pre_seed', 'seed'], sectors: ['fintech', 'ai_ml'] },
  geographic: { scope: 'global' },
  links: {},
  track: { noPreviousInvestments: true },
};

function investmentBody(overrides = {}) {
  return {
    companyName: 'Acme Holdings',
    stage: 'seed',
    investedYear: new Date().getUTCFullYear() - 1,
    sectors: ['fintech'],
    ...overrides,
  };
}

async function publishAngel(cookie) {
  await startMe(cookie);
  await patchProfile(cookie, ANGEL_PROFILE);
  for (const step of ['ticket', 'preferences', 'geographic', 'investments', 'links', 'review']) {
    const moved = await putStep(cookie, step);
    expect(moved.status).toBe(200);
  }
  const published = await call('post', '/api/investors/me/publish', { cookie, body: { consent: true } });
  expect(published.status).toBe(201);
  return published.body.data.investor.slug;
}

describe('Phase 8.1 - route protection and role scoping', () => {
  it('every investor route without a session returns 401', async () => {
    for (const [method, url] of [...OWNER_ROUTES, PUBLIC_ROUTE]) {
      const res = await call(method, url);
      expect(res.status, `${method.toUpperCase()} ${url}`).toBe(401);
      expect(res.body.error.code, `${method.toUpperCase()} ${url}`).toBe('UNAUTHENTICATED');
    }
  });

  it('all owner routes reject entrepreneur and developer roles with 403', async () => {
    for (const role of ['entrepreneur', 'technical']) {
      const { cookie } = await authedUser({ role, fullName: `Phase8 ${role}` });
      for (const [method, url] of OWNER_ROUTES) {
        const res = await call(method, url, { cookie });
        expect(res.status, `${role} ${method.toUpperCase()} ${url}`).toBe(403);
        expect(res.body.error.code, `${role} ${method.toUpperCase()} ${url}`).toBe('FORBIDDEN');
      }
    }
  });

  it('public profile route is not blocked by the investor-only role guard', async () => {
    const owner = await authedUser({ role: 'investor', fullName: 'Phase 8 Public Owner' });
    const slug = await publishAngel(owner.cookie);

    for (const role of ['investor', 'entrepreneur', 'technical']) {
      const { cookie } = await authedUser({ role, fullName: `Phase 8 ${role} Viewer` });
      const res = await call('get', `/api/investors/${slug}`, { cookie });
      expect(res.status, role).toBe(200);
      expect(res.body.data.investor.slug).toBe(slug);
      expect(res.body.data.investor.isOwner).toBe(false);
      expect(res.body.data.investor.networkSignals).toBeTruthy();
    }
  });

  it('investor routers are mounted only inside the protected router and expose no owner/investor id params', async () => {
    const read = (relative) => readFile(path.resolve(process.cwd(), relative), 'utf8');
    const [protectedSrc, ownerSrc, publicSrc] = await Promise.all([
      read('src/routes/protected.routes.js'),
      read('src/routes/investor.routes.js'),
      read('src/routes/investorPublic.routes.js'),
    ]);

    const requireAuthAt = protectedSrc.indexOf('router.use(requireAuth)');
    const ownerMountAt = protectedSrc.indexOf("router.use('/investors/me', investorRoutes)");
    const publicMountAt = protectedSrc.indexOf("router.use('/investors', investorPublicRoutes)");
    expect(requireAuthAt).toBeGreaterThanOrEqual(0);
    expect(ownerMountAt).toBeGreaterThan(requireAuthAt);
    expect(publicMountAt).toBeGreaterThan(requireAuthAt);

    expect(ownerSrc).toContain("router.use(requireRole('investor'))");
    expect(ownerSrc).toContain("'/investments/:investmentId'");
    expect(publicSrc).toContain("'/:slug'");
    for (const src of [ownerSrc, publicSrc]) {
      expect(src).not.toMatch(/:(ownerId|investorId)\b/);
    }
  });
});

describe('Phase 8.1 - owner and investor id isolation', () => {
  it('ignores a client-supplied ownerId and always derives ownership from the session', async () => {
    const a = await authedUser({ role: 'investor', fullName: 'Isolation Owner A' });
    const b = await authedUser({ role: 'investor', fullName: 'Isolation Owner B' });
    await startMe(b.cookie);
    const bBefore = await getMe(b.cookie);
    const bInvestorId = bBefore.body.data.investor.id;

    // A has no document yet. An ownerId query parameter must not create or
    // touch B's document; the upsert still keys off the session user.
    const started = await call(
      'post',
      `/api/investors/me/setup/start?ownerId=${bInvestorId}`,
      { cookie: a.cookie }
    );
    expect(started.status).toBe(201);
    expect(await Investor.countDocuments({ ownerId: a.user._id })).toBe(1);
    expect(await Investor.countDocuments({ ownerId: b.user._id })).toBe(1);

    const patched = await call(
      'patch',
      `/api/investors/me/profile?ownerId=${b.user._id}`,
      { cookie: a.cookie, body: { identity: { location: 'Cairo' } } }
    );
    expect(patched.status).toBe(200);
    expect(patched.body.data.investor.profile.identity.location).toBe('Cairo');

    const bAfter = await getMe(b.cookie);
    expect(bAfter.body.data.investor.profile.identity.location ?? null).toBeNull();

    // ownerId in the body is a protected field, not authority.
    const bodyOwner = await patchProfile(a.cookie, {
      ownerId: 'another-user',
      identity: { location: 'Alexandria' },
    });
    expect(bodyOwner.status).toBe(422);
    expect((await getMe(a.cookie)).body.data.investor.profile.identity.location).toBe('Cairo');
  });

  it('never treats an investor document id as an investment id', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const investorId = (await getMe(cookie)).body.data.investor.id;

    const res = await call('put', `/api/investors/me/investments/${investorId}`, {
      cookie,
      body: investmentBody(),
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('INVESTMENT_NOT_FOUND');
  });
});

describe('Phase 8.1 - mass assignment and NoSQL strictness', () => {
  it('rejects the combined mass-assignment payload and changes nothing', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const before = (await getMe(cookie)).body.data.investor;

    const attempts = [
      {
        status: 'published',
        slug: 'attacker-slug',
        investments: [],
        revision: 999,
        ownerId: 'another-user',
        fullName: 'Changed Name',
      },
      {
        status: 'published',
        slug: 'attacker-slug',
        investments: [],
        revision: 999,
        ownerId: 'another-user',
        identity: { fullName: 'Changed Name' },
      },
      { profile: { identity: { fullName: 'Changed Name' } } },
    ];

    for (const body of attempts) {
      const res = await patchProfile(cookie, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    const after = (await getMe(cookie)).body.data.investor;
    expect(after.status).toBe('draft');
    expect(after.slug).toBeNull();
    expect(after.revision).toBe(before.revision);
    expect(after.investments).toEqual([]);
    expect(after.profile.identity).toEqual(before.profile.identity);

    const raw = await Investor.findOne({ ownerId: user._id }).lean();
    expect(String(raw.ownerId)).toBe(String(user._id));
    expect(raw.investments).toEqual([]);
    expect(raw.revision).toBe(0);
  });

  it('rejects NoSQL operators and $/dotted keys on every investor body path', async () => {
    const { cookie, user } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const patchBodies = [
      { identity: { classification: { $ne: null } } },
      { identity: { location: { $gt: '' } } },
      { identity: { $where: 'this.x' } },
      { 'profile.identity.location': 'x' },
      { identity: { 'location.x': 'x' } },
      { $set: { 'identity.location': 'x' } },
    ];
    for (const body of patchBodies) {
      const res = await patchProfile(cookie, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }

    const investment = await addInvestment(cookie, {
      ...investmentBody(),
      companyName: { $ne: null },
    });
    expect(investment.status).toBe(422);

    const publish = await call('post', '/api/investors/me/publish', {
      cookie,
      body: { consent: { $ne: null } },
    });
    expect(publish.status).toBe(422);

    const visibility = await call('patch', '/api/investors/me/visibility', {
      cookie,
      body: { discoverable: { $ne: null } },
    });
    expect(visibility.status).toBe(422);

    const step = await call('put', '/api/investors/me/setup/step', {
      cookie,
      body: { step: { $ne: null } },
    });
    expect(step.status).toBe(422);

    const raw = await Investor.findOne({ ownerId: user._id }).lean();
    expect(raw.profile?.identity?.location ?? null).toBeNull();
    expect(raw.investments).toEqual([]);
    expect(raw.status).toBe('draft');
  });
});

describe('Phase 8.1 - investment isolation', () => {
  it('only investment endpoints change investments; PATCH cannot and cross-owner writes fail', async () => {
    const a = await authedUser({ role: 'investor', fullName: 'Deal Owner A' });
    const b = await authedUser({ role: 'investor', fullName: 'Deal Owner B' });
    await startMe(a.cookie);
    await startMe(b.cookie);

    const added = await addInvestment(a.cookie, investmentBody());
    expect(added.status).toBe(201);
    const investmentId = added.body.data.investmentId;

    const patchArray = await patchProfile(a.cookie, { investments: [] });
    expect(patchArray.status).toBe(422);
    const patchMixed = await patchProfile(a.cookie, {
      identity: { location: 'Cairo' },
      investments: [],
    });
    expect(patchMixed.status).toBe(422);

    const safePatch = await patchProfile(a.cookie, {
      identity: { professionalTitle: 'Angel Investor' },
    });
    expect(safePatch.status).toBe(200);
    expect(safePatch.body.data.investor.investments.map((x) => x.id)).toEqual([investmentId]);

    const bUpdate = await call('put', `/api/investors/me/investments/${investmentId}`, {
      cookie: b.cookie,
      body: investmentBody({ companyName: 'Hijacked Co' }),
    });
    expect(bUpdate.status).toBe(404);
    expect(bUpdate.body.error.code).toBe('INVESTMENT_NOT_FOUND');

    const bDelete = await call('delete', `/api/investors/me/investments/${investmentId}`, {
      cookie: b.cookie,
    });
    expect(bDelete.status).toBe(404);
    expect(bDelete.body.error.code).toBe('INVESTMENT_NOT_FOUND');

    const aMe = await getMe(a.cookie);
    expect(aMe.body.data.investor.investments).toHaveLength(1);
    expect(aMe.body.data.investor.investments[0].companyName).toBe('Acme Holdings');
  });
});

describe('Phase 8.1 - URL policy and plain-text storage', () => {
  it('accepts only safe http(s) URLs and stores user text unchanged as JSON strings', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);

    const badUrls = [
      'javascript:alert(1)',
      'ftp://example.com/file',
      'data:text/html,<script>alert(1)</script>',
      'https://exa mple.com',
      '//example.com/path',
      'not a url',
    ];
    for (const url of badUrls) {
      const res = await patchProfile(cookie, { links: { personalWebsiteUrl: url } });
      expect(res.status, url).toBe(422);
    }

    const badLinkedIn = await patchProfile(cookie, {
      links: { linkedinUrl: 'https://evil.example/in/x' },
    });
    expect(badLinkedIn.status).toBe(422);

    const bio = '<script>alert("x")</script> plain text';
    const good = await patchProfile(cookie, {
      links: { personalWebsiteUrl: 'https://example.com/a?b=1&c=2' },
      identity: { bio },
    });
    expect(good.status).toBe(200);
    expect(good.body.data.investor.profile.links.personalWebsiteUrl).toBe(
      'https://example.com/a?b=1&c=2'
    );
    expect(good.body.data.investor.profile.identity.bio).toBe(bio);

    const badInvestmentUrl = await addInvestment(cookie, {
      ...investmentBody(),
      websiteUrl: 'javascript:alert(1)',
    });
    expect(badInvestmentUrl.status).toBe(422);
  });

  it('the backend investor modules never build or send HTML', async () => {
    const read = (relative) => readFile(path.resolve(process.cwd(), relative), 'utf8');
    const sources = await Promise.all([
      read('src/controllers/investorOwner.controller.js'),
      read('src/controllers/investorPublic.controller.js'),
      read('src/investor/serializers.js'),
    ]);

    for (const src of sources) {
      expect(src).not.toContain('res.send(');
      expect(src).not.toContain('res.render(');
      expect(src).not.toContain('innerHTML');
      expect(src).not.toContain('res.type(\'html\')');
    }
  });
});

describe('Phase 8.1 - logging and error response safety', () => {
  it('returns a safe 500 envelope and never logs internal details', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const findSpy = vi.spyOn(Investor, 'findOne').mockImplementationOnce(() => {
      throw Object.assign(
        new Error('mongodb://admin:supersecret@db.internal/sparkup'),
        { code: 'SOME_INTERNAL' }
      );
    });

    try {
      const res = await getMe(cookie);
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
      });

      const text = JSON.stringify(res.body);
      expect(text).not.toContain('supersecret');
      expect(text).not.toContain('mongodb://');
      expect(text).not.toContain('stack');

      const logged = errorSpy.mock.calls.map((entry) => entry.join(' ')).join('\n');
      expect(logged).toContain('[error]');
      expect(logged).not.toContain('supersecret');
      expect(logged).not.toContain('mongodb://');
    } finally {
      findSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('does not log request bodies for validation failures', async () => {
    const { cookie } = await authedUser({ role: 'investor' });
    await startMe(cookie);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await patchProfile(cookie, {
        identity: { classification: 'LEAK_THIS_VALUE' },
      });
      expect(res.status).toBe(422);
      const logged = errorSpy.mock.calls.map((entry) => entry.join(' ')).join('\n');
      expect(logged).not.toContain('LEAK_THIS_VALUE');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
