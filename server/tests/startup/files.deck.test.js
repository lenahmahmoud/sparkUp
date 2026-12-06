import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import Startup from '../../src/models/Startup.js';
import { env } from '../../src/config/env.js';
import { api } from '../helpers.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import {
  emptyMultipartRequest,
  listStored,
  makeEncryptedPdf,
  makePdf,
  storedExists,
  storedPath,
  uploadRequest,
} from './files.helpers.js';

const DECK_URL = '/api/startups/me/deck';
const DECK_FILE_URL = '/api/startups/me/deck/file';

async function startedUser() {
  const authed = await authedUser();
  await startSetup(authed.cookie);
  return authed;
}

function rawStartup(user) {
  return Startup.findOne({ ownerId: user._id }).lean();
}

describe('Phase 3 deck upload', () => {
  it('requires an existing startup and never auto-creates one', async () => {
    const { cookie } = await authedUser();
    const pdf = await makePdf(1);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
    expect(await Startup.countDocuments()).toBe(0);
  });

  it('uploads a valid PDF and stores the backend page count', async () => {
    const { user, cookie } = await startedUser();
    const pdf = await makePdf(3);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const { deck } = res.body.data.startup;
    expect(deck.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect(deck.originalName).toBe('pitch.pdf');
    expect(deck.sizeBytes).toBe(pdf.length);
    expect(deck.pageCount).toBe(3);
    expect(deck).not.toHaveProperty('storageKey');
    expect(JSON.stringify(res.body)).not.toContain('storageKey');

    const raw = await rawStartup(user);
    expect(raw.deck.pageCount).toBe(3);
    expect(raw.deck.sizeBytes).toBe(pdf.length);
    expect(raw.deck.storageKey).toMatch(/^deck\/[0-9a-f-]{36}\.pdf$/);
    expect(await storedExists(raw.deck.storageKey)).toBe(true);

    const relative = path.relative(env.UPLOAD_DIR, storedPath(raw.deck.storageKey));
    expect(relative.startsWith('..')).toBe(false);
    expect(path.isAbsolute(relative)).toBe(false);
  });

  it('rejects plain text renamed to .pdf', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: Buffer.from('this is plain text, definitely not a PDF'),
      filename: 'fake.pdf',
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('FILE_TYPE_INVALID');
  });

  it('rejects a PDF header followed by garbage', async () => {
    const { cookie } = await startedUser();
    const garbage = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.from('this body cannot be parsed as a real PDF document'),
    ]);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: garbage,
      filename: 'broken.pdf',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PDF_UNREADABLE');
    expect(res.body.error.message).toBe('Upload an unprotected PDF.');
  });

  it('rejects password-protected PDFs', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: makeEncryptedPdf(),
      filename: 'locked.pdf',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PDF_UNREADABLE');
  });

  it('rejects PDFs with more than 100 pages', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(101);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'huge.pdf',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PDF_UNREADABLE');
  });

  it('rejects a 26 MB upload with 413', async () => {
    const { cookie } = await startedUser();

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: Buffer.alloc(26 * 1024 * 1024, 0x20),
      filename: 'huge.pdf',
    });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('returns FILE_REQUIRED when no file part is present', async () => {
    const { cookie } = await startedUser();

    const res = await emptyMultipartRequest({ url: DECK_URL, cookie });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FILE_REQUIRED');
  });

  it('rejects a wrong file field name', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(1);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'pitch.pdf',
      field: 'deck',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects extra text fields', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(1);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'pitch.pdf',
      extraFields: [['note', 'hello']],
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns FILE_REQUIRED for a JSON request body without crashing', async () => {
    const { cookie } = await startedUser();

    const res = await api().post(
      DECK_URL,
      { not: 'a multipart upload' },
      { headers: { cookie } }
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FILE_REQUIRED');
  });

  it('preserves an Arabic filename in originalName', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(1);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'عرض.pdf',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.deck.originalName).toBe('عرض.pdf');
  });

  it('normalizes a traversal filename to its basename', async () => {
    const { user, cookie } = await startedUser();
    const pdf = await makePdf(1);

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: '../../etc/passwd.pdf',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.deck.originalName).toBe('passwd.pdf');

    const raw = await rawStartup(user);
    expect(raw.deck.storageKey).toMatch(/^deck\/[0-9a-f-]{36}\.pdf$/);
    expect(raw.deck.storageKey).not.toContain('passwd');
  });

  it('removes the previous stored deck when replacing', async () => {
    const { user, cookie } = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'first.pdf',
    });
    const first = await rawStartup(user);

    const second = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(2),
      filename: 'second.pdf',
    });

    expect(second.status).toBe(201);
    const after = await rawStartup(user);

    expect(after.deck.storageKey).not.toBe(first.deck.storageKey);
    expect(await storedExists(first.deck.storageKey)).toBe(false);
    expect(await storedExists(after.deck.storageKey)).toBe(true);
  });

  it('removes the new file when the database write fails', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(1);

    const beforeFiles = await listStored('deck');
    const spy = vi
      .spyOn(Startup, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('db down'));

    try {
      const res = await uploadRequest({
        url: DECK_URL,
        cookie,
        buffer: pdf,
        filename: 'pitch.pdf',
      });

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
    } finally {
      spy.mockRestore();
    }

    const afterFiles = await listStored('deck');
    expect(afterFiles.length).toBe(beforeFiles.length);
  });

  it('moves processing back to upload after an upload', async () => {
    const { user, cookie } = await startedUser();
    await Startup.updateOne(
      { ownerId: user._id },
      { $set: { 'setup.currentStep': 'processing' } }
    );

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.setup.currentStep).toBe('upload');
  });

  it('allows a published startup to replace its deck', async () => {
    const { user, cookie } = await startedUser();
    await Startup.updateOne(
      { ownerId: user._id },
      {
        $set: {
          status: 'published',
          slug: 'apex-ai',
          publishedAt: new Date(),
        },
      }
    );

    const res = await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.startup.status).toBe('published');
  });
});

describe('Phase 3 deck delete', () => {
  it('deletes the deck, its file, and leaves profile fields untouched', async () => {
    const { user, cookie } = await startedUser();
    await api().patch(
      '/api/startups/me/profile',
      { company: { location: 'Cairo' } },
      { headers: { cookie } }
    );

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(2),
      filename: 'pitch.pdf',
    });
    const withDeck = await rawStartup(user);
    const storageKey = withDeck.deck.storageKey;

    const res = await api().delete(DECK_URL, undefined, { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.deck).toBeNull();
    expect(res.body.data.startup.profile.company.location).toBe('Cairo');

    const after = await rawStartup(user);
    expect(after.deck).toBeNull();
    expect(after.profile.company.location).toBe('Cairo');
    expect(await storedExists(storageKey)).toBe(false);
  });

  it('is idempotent and does not increment revision twice', async () => {
    const { cookie } = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    const first = await api().delete(DECK_URL, undefined, {
      headers: { cookie },
    });
    const second = await api().delete(DECK_URL, undefined, {
      headers: { cookie },
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.startup.deck).toBeNull();
    expect(second.body.data.startup.revision).toBe(
      first.body.data.startup.revision
    );
    expect(second.body.data.startup.setup.lastSavedAt).toBe(
      first.body.data.startup.setup.lastSavedAt
    );
  });

  it('moves processing back to upload after deletion', async () => {
    const { user, cookie } = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });
    await Startup.updateOne(
      { ownerId: user._id },
      { $set: { 'setup.currentStep': 'processing' } }
    );

    const res = await api().delete(DECK_URL, undefined, {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.setup.currentStep).toBe('upload');
  });

  it('deletes an absent deck without error', async () => {
    const { cookie } = await startedUser();

    const res = await api().delete(DECK_URL, undefined, {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup.deck).toBeNull();
  });
});

describe('Phase 3 deck download', () => {
  it('returns the actual bytes with private, attachment headers', async () => {
    const { cookie } = await startedUser();
    const pdf = await makePdf(2);

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: pdf,
      filename: 'عرض.pdf',
    });

    const res = await api().get(DECK_FILE_URL, { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(pdf)).toBe(true);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename\*=UTF-8''/
    );
    expect(res.headers['content-disposition']).toContain(
      '%D8%B9%D8%B1%D8%B6.pdf'
    );
  });

  it('supports inline preview with ?inline=1', async () => {
    const { cookie } = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    const res = await api().get(`${DECK_FILE_URL}?inline=1`, {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^inline; filename\*=UTF-8''/);
  });

  it('returns DECK_NOT_FOUND when no deck exists', async () => {
    const { cookie } = await startedUser();

    const res = await api().get(DECK_FILE_URL, { headers: { cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DECK_NOT_FOUND');
  });

  it('returns DECK_NOT_FOUND after the deck is deleted', async () => {
    const { cookie } = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });
    await api().delete(DECK_URL, undefined, { headers: { cookie } });

    const res = await api().get(DECK_FILE_URL, { headers: { cookie } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DECK_NOT_FOUND');
  });

  it('does not let another entrepreneur download the deck', async () => {
    const owner = await startedUser();
    const other = await startedUser();

    await uploadRequest({
      url: DECK_URL,
      cookie: owner.cookie,
      buffer: await makePdf(1),
      filename: 'pitch.pdf',
    });

    const res = await api().get(DECK_FILE_URL, {
      headers: { cookie: other.cookie },
    });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DECK_NOT_FOUND');
  });

  it('returns 401 without a session', async () => {
    const res = await api().get(DECK_FILE_URL);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});
