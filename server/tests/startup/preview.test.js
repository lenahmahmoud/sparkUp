import { describe, expect, it } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { toPublicView } from '../../src/startup/serializers.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import { preview, publishedUser } from './phase5.helpers.js';

const PARITY_KEYS = [
  'slug',
  'publishedAt',
  'isOwner',
  'logoUrl',
  'networkSignals',
];

function withoutParityKeys(view) {
  const copy = structuredClone(view);
  for (const key of PARITY_KEYS) delete copy[key];
  return copy;
}

async function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

describe('GET /api/startups/me/preview', () => {
  it('previews an incomplete draft with requiredMissing', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await preview(cookie);

    expect(res.status).toBe(200);
    const { preview: view, requiredMissing } = res.body.data;

    expect(view.slug).toBeNull();
    expect(view.publishedAt).toBeNull();
    expect(view.isOwner).toBe(true);
    expect(view.networkSignals).toBeNull();
    expect(view.name).toBeNull();
    expect(Array.isArray(requiredMissing)).toBe(true);
    expect(requiredMissing).toHaveLength(7);
    expect(requiredMissing).toContainEqual({ key: 'name', group: 'basics' });
  });

  it('does not require the mandatory fields to be present', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await preview(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.preview).toBeTruthy();
    expect(res.body.data.requiredMissing.length).toBeGreaterThan(0);
  });

  it('is the exact toPublicView output for an owner preview of a draft', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    const res = await preview(cookie);
    const raw = await rawStartup(user);
    const expected = toPublicView(raw, {
      viewerId: user._id,
      preview: true,
    });

    expect(res.body.data.preview).toEqual(expected);
  });

  it('uses the owner logo route in preview', async () => {
    const { user, cookie } = await authedUser();
    await startSetup(cookie);

    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          'profile.basics.name': 'Apex AI',
          logo: {
            fileId: 'logo-file-id',
            mimeType: 'image/png',
            storageKey: 'private/logo-key',
            uploadedAt: new Date('2031-01-01T00:00:00.000Z'),
          },
        },
      }
    );

    const res = await preview(cookie);

    expect(res.body.data.preview.logoUrl).toBe(
      '/api/startups/me/logo?v=logo-file-id'
    );
  });

  it('never leaks owner-private data in the preview', async () => {
    const { cookie } = await authedUser();
    await startSetup(cookie);

    const res = await preview(cookie);
    const body = JSON.stringify(res.body);

    expect(body).not.toContain('ownerId');
    expect(body).not.toContain('fieldMeta');
    expect(body).not.toContain('storageKey');
    expect(body).not.toContain('"revision"');
    expect(body).not.toContain('"setup"');
    expect(body).not.toContain('domainVerification');
    expect(body).not.toContain('founderTitle');
  });

  it('matches the public view for the same data except the parity-rule keys', async () => {
    const { user, cookie } = await publishedUser();
    const viewer = await authedUser({ role: 'investor' });

    const res = await preview(cookie);
    expect(res.status).toBe(200);

    const raw = await rawStartup(user);
    const publicView = toPublicView(raw, { viewerId: viewer.user._id });
    const previewView = res.body.data.preview;

    expect(withoutParityKeys(previewView)).toEqual(
      withoutParityKeys(publicView)
    );

    expect(previewView.slug).toBe(publicView.slug);
    expect(previewView.publishedAt).toBe(
      new Date(publicView.publishedAt).toISOString()
    );
    expect(previewView.isOwner).toBe(true);
    expect(publicView.isOwner).toBe(false);
    expect(previewView.networkSignals).toBeNull();
    expect(publicView.networkSignals).toMatchObject({ source: 'mock' });
  });

  it('previews a published startup with its permanent slug', async () => {
    const { cookie, published } = await publishedUser();

    const res = await preview(cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.preview.slug).toBe(
      published.body.data.startup.slug
    );
    expect(res.body.data.preview.publishedAt).toBe(
      published.body.data.startup.publishedAt
    );
    expect(res.body.data.preview.isOwner).toBe(true);
  });
});
