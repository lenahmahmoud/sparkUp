import { describe, expect, it, vi } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { api } from '../helpers.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import {
  listStored,
  pngBuffer,
  storedExists,
  svgBuffer,
  uploadRequest,
  webpBuffer,
} from './files.helpers.js';

const LOGO_URL = '/api/startups/me/logo';

const SAFE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';

const UNSAFE_SVGS = [
  ['onload shorthand', '<svg/onload=alert(1)>'],
  ['numeric entity', '<svg><text>&#x41;</text></svg>'],
  ['DOCTYPE', '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"><svg></svg>'],
  ['ENTITY', '<?xml version="1.0"?><!ENTITY xxe SYSTEM "file:///etc/passwd"><svg></svg>'],
  ['script', '<svg><script>alert(1)</script></svg>'],
  ['onload attribute', '<svg onload="alert(1)"></svg>'],
  ['external href', '<svg><image href="https://evil.example/logo.png"/></svg>'],
  ['foreignObject', '<svg><foreignObject></foreignObject></svg>'],
];

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

describe('Phase 3 logo upload', () => {
  it('requires an existing startup', async () => {
    const { cookie } = await authedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
    expect(await Startup.countDocuments()).toBe(0);
  });

  it('accepts a PNG and stores image/png metadata', async () => {
    const { user, cookie } = await startedUser();
    const png = pngBuffer();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: png,
      filename: 'logo.png',
    });

    expect(res.status).toBe(201);
    const { logo } = res.body.data.startup;
    expect(logo.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logo.mimeType).toBe('image/png');
    expect(logo.sizeBytes).toBe(png.length);
    expect(logo).not.toHaveProperty('storageKey');
    expect(JSON.stringify(res.body)).not.toContain('storageKey');

    const raw = await rawStartup(user);
    expect(raw.logo.mimeType).toBe('image/png');
    expect(raw.logo.originalName).toBe('logo.png');
    expect(raw.logo.storageKey).toMatch(/^logo\/[0-9a-f-]{36}\.png$/);
    expect(await storedExists(raw.logo.storageKey)).toBe(true);
  });

  it('accepts a WebP and stores image/webp metadata', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: webpBuffer(),
      filename: 'logo.webp',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.logo.mimeType).toBe('image/webp');
  });

  it('accepts a safe SVG and stores image/svg+xml metadata', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: svgBuffer(SAFE_SVG),
      filename: 'logo.svg',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.logo.mimeType).toBe('image/svg+xml');
  });

  it.each(UNSAFE_SVGS)('rejects unsafe SVG: %s', async (_name, svg) => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: svgBuffer(svg),
      filename: 'logo.svg',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LOGO_SVG_UNSAFE');
    expect(res.body.error.message).toBe('Export a plain SVG.');
  });

  it('rejects a GIF with FILE_TYPE_INVALID', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: Buffer.concat([
        Buffer.from('GIF89a', 'latin1'),
        Buffer.alloc(32, 1),
      ]),
      filename: 'logo.gif',
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('FILE_TYPE_INVALID');
  });

  it('rejects a 3 MB logo with 413', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: Buffer.alloc(3 * 1024 * 1024, 1),
      filename: 'logo.png',
    });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('derives the MIME type from bytes, not the client header', async () => {
    const { user, cookie } = await startedUser();

    const res = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'fake.svg',
      contentType: 'image/svg+xml',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.logo.mimeType).toBe('image/png');

    const raw = await rawStartup(user);
    expect(raw.logo.mimeType).toBe('image/png');
    expect(raw.logo.storageKey).toMatch(/\.png$/);
  });

  it('removes the previous stored logo when replacing', async () => {
    const { user, cookie } = await startedUser();

    await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'first.png',
    });
    const first = await rawStartup(user);

    const second = await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: webpBuffer(),
      filename: 'second.webp',
    });

    expect(second.status).toBe(201);
    const after = await rawStartup(user);

    expect(after.logo.storageKey).not.toBe(first.logo.storageKey);
    expect(await storedExists(first.logo.storageKey)).toBe(false);
    expect(await storedExists(after.logo.storageKey)).toBe(true);
  });

  it('removes the new file when the database write fails', async () => {
    const { cookie } = await startedUser();
    const beforeFiles = await listStored('logo');
    const spy = vi
      .spyOn(Startup, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('db down'));

    try {
      const res = await uploadRequest({
        url: LOGO_URL,
        cookie,
        buffer: pngBuffer(),
        filename: 'logo.png',
      });

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
    } finally {
      spy.mockRestore();
    }

    const afterFiles = await listStored('logo');
    expect(afterFiles.length).toBe(beforeFiles.length);
  });
});

describe('Phase 3 logo delete', () => {
  it('deletes the logo and its stored file', async () => {
    const { user, cookie } = await startedUser();

    await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });
    const withLogo = await rawStartup(user);
    const storageKey = withLogo.logo.storageKey;

    const res = await api().delete(LOGO_URL, undefined, {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.logo).toBeNull();
    expect((await rawStartup(user)).logo).toBeNull();
    expect(await storedExists(storageKey)).toBe(false);
  });

  it('is idempotent', async () => {
    const { cookie } = await startedUser();

    await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });

    const first = await api().delete(LOGO_URL, undefined, {
      headers: { cookie },
    });
    const second = await api().delete(LOGO_URL, undefined, {
      headers: { cookie },
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.startup.logo).toBeNull();
    expect(second.body.data.startup.revision).toBe(
      first.body.data.startup.revision
    );
  });

  it('deletes an absent logo without error', async () => {
    const { cookie } = await startedUser();

    const res = await api().delete(LOGO_URL, undefined, {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.logo).toBeNull();
  });
});

describe('Phase 3 logo GET', () => {
  it('returns the actual bytes with safe headers', async () => {
    const { cookie } = await startedUser();
    const png = pngBuffer(128);

    await uploadRequest({
      url: LOGO_URL,
      cookie,
      buffer: png,
      filename: 'logo.png',
    });

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(png)).toBe(true);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
    expect(res.headers['cross-origin-resource-policy']).toBe('same-site');
  });

  it('returns LOGO_NOT_FOUND when no logo exists', async () => {
    const { cookie } = await startedUser();

    const res = await api().get(LOGO_URL, { headers: { cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOGO_NOT_FOUND');
  });

  it('does not let another entrepreneur read the logo', async () => {
    const owner = await startedUser();
    const other = await startedUser();

    await uploadRequest({
      url: LOGO_URL,
      cookie: owner.cookie,
      buffer: pngBuffer(),
      filename: 'logo.png',
    });

    const res = await api().get(LOGO_URL, { headers: { cookie: other.cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOGO_NOT_FOUND');
  });

  it('returns 401 without a session', async () => {
    const res = await api().get(LOGO_URL);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});
