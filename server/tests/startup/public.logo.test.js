import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { api } from '../helpers.js';
import { authedUser } from './phase2.helpers.js';
import { publishedUser } from './phase5.helpers.js';
import { pngBuffer, uploadRequest } from './files.helpers.js';

const SLUG = 'apex-ai';
const LOGO_URL = `/api/startups/${SLUG}/logo`;

async function publishedWithLogo() {
  const published = await publishedUser();
  const png = pngBuffer(96);
  const upload = await uploadRequest({
    url: '/api/startups/me/logo',
    cookie: published.cookie,
    buffer: png,
    filename: 'logo.png',
  });

  expect(upload.status).toBe(201);

  return {
    ...published,
    png,
    fileId: upload.body.data.startup.logo.fileId,
  };
}

describe('GET /api/startups/:slug/logo', () => {
  it('serves the stored bytes with safe headers to another logged-in user', async () => {
    const { png } = await publishedWithLogo();
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(png)).toBe(true);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
    expect(res.headers['cross-origin-resource-policy']).toBe('same-site');
  });

  it('exposes a logoUrl that points at the public logo route', async () => {
    const { cookie, fileId } = await publishedWithLogo();
    const { cookie: viewerCookie } = await authedUser({ role: 'investor' });

    const profile = await api().get(`/api/startups/${SLUG}`, {
      headers: { cookie: viewerCookie },
    });

    expect(profile.status).toBe(200);
    expect(profile.body.data.startup.logoUrl).toBe(
      `${LOGO_URL}?v=${fileId}`
    );
    expect(profile.body.data.startup.isOwner).toBe(false);
  });

  it('returns 404 for a draft startup even when a logo exists', async () => {
    const { user, fileId } = await publishedWithLogo();
    await Startup.updateOne({ ownerId: user._id }, { $set: { status: 'draft' } });
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain(fileId);
  });

  it('returns 404 when the published startup has no logo', async () => {
    await publishedUser();
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOGO_NOT_FOUND');
  });

  it('returns 404 for an unknown or invalid slug', async () => {
    const { cookie } = await authedUser({ role: 'investor' });

    const unknown = await api().get('/api/startups/nope/logo', {
      headers: { cookie },
    });
    const invalid = await api().get('/api/startups/Apex-AI/logo', {
      headers: { cookie },
    });

    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('STARTUP_NOT_FOUND');
    expect(invalid.status).toBe(404);
    expect(invalid.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('returns 401 without a session', async () => {
    await publishedWithLogo();

    const res = await api().get(LOGO_URL);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('does not leak the storage key in the logo response', async () => {
    const { png } = await publishedWithLogo();
    const { cookie } = await authedUser({ role: 'investor' });

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body.equals(png)).toBe(true);
    expect(JSON.stringify(res.headers)).not.toContain('logo/');
    expect(JSON.stringify(res.headers)).not.toContain('storageKey');
  });
});
