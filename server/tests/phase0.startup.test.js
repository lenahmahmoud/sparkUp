import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import app from '../src/index.js';
import { connectDB } from '../src/config/db.js';
import { errorHandler } from '../src/middlewares/errorHandler.js';
import AnalysisJob from '../src/models/AnalysisJob.js';
import Startup from '../src/models/Startup.js';
import User from '../src/models/User.js';
import { createSession } from '../src/services/session.service.js';
import { AppError } from '../src/utils/AppError.js';
import { now, setNow } from '../src/utils/clock.js';
import { updateWithRevision } from '../src/utils/revisionUpdate.js';
import {
  JOB_ERROR_CODES,
  STARTUP_ERROR_DEFINITIONS,
  startupError,
} from '../src/utils/startupErrors.js';
import { api, CLIENT_URL } from './helpers.js';

const execFileAsync = promisify(execFile);
const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ABSENT_ENV_FILE = resolve(SERVER_ROOT, 'tests', 'phase2-absent.env');

let counter = 0;

const uniqueEmail = (prefix = 'phase0') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

async function createUser(role = 'entrepreneur') {
  return User.create({
    fullName: 'Phase Zero User',
    email: uniqueEmail(role),
    role,
    emailVerifiedAt: new Date(),
    termsAcceptedAt: new Date(),
    termsVersion: '1.0',
  });
}

async function authHeaderFor(user) {
  const cookies = [];
  const res = {
    cookie: (name, value, options) => cookies.push({ name, value, options }),
    clearCookie: () => {},
  };

  await createSession({ cookies: {} }, res, user._id, { type: 'full' });

  return `su_session=${cookies[0].value}`;
}

async function authedUser(role) {
  const user = await createUser(role);
  return { user, cookie: await authHeaderFor(user) };
}

function makeErrorApp(factory) {
  const errorApp = express();
  errorApp.post('/boom', (req, res, next) => next(factory()));
  errorApp.use(errorHandler);
  return errorApp;
}

const ENV_IMPORT_SCRIPT = `
try {
  await import('./src/config/env.js');
  console.log('ENV_OK');
} catch (error) {
  console.log('ENV_ERROR:' + error.message);
  process.exitCode = 1;
}
`;

const BOOT_SCRIPT = `
try {
  const { default: bootApp } = await import('./src/index.js');
  if (!bootApp) throw new Error('app not exported');
  console.log('BOOT_OK');
} catch (error) {
  console.log('BOOT_ERROR:' + error.message);
  process.exitCode = 1;
}
`;

async function runEnvironment(overrides = {}, script = ENV_IMPORT_SCRIPT) {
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
    'UPLOAD_DIR',
    'AI_PITCHDECK_PROVIDER',
    'AI_BASE_URL',
    'MOCK_AI_DURATION_MS',
    'MOCK_AI_SCENARIO',
    'AI_JOB_TIMEOUT_MS',
    'MATCHING_PROVIDER',
    'DNS_VERIFY_MODE',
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
      ['--input-type=module', '-e', script],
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
}

afterEach(() => {
  setNow(null);
});

describe('Phase 0 clock helper', () => {
  it('exposes settable and resettable now()', () => {
    const fixed = new Date('2031-02-03T04:05:06.000Z');

    setNow(() => fixed);
    expect(now()).toBe(fixed);

    setNow(null);
    expect(now()).toBeInstanceOf(Date);
  });

  it('rejects a non-function clock override', () => {
    expect(() => setNow('not-a-function')).toThrow(TypeError);
  });
});

describe('Phase 0 startup error codes', () => {
  it('defines every required HTTP code with the expected status', () => {
    const expected = {
      STARTUP_NOT_FOUND: 404,
      STARTUP_PUBLISHED: 409,
      STARTUP_NOT_PUBLISHED: 409,
      STARTUP_CONFLICT: 409,
      INVALID_STEP_TRANSITION: 409,
      PROFILE_INCOMPLETE: 422,
      DECK_REQUIRED: 409,
      FILE_REQUIRED: 400,
      FILE_TOO_LARGE: 413,
      FILE_TYPE_INVALID: 415,
      PDF_UNREADABLE: 422,
      LOGO_SVG_UNSAFE: 422,
      DECK_NOT_FOUND: 404,
      LOGO_NOT_FOUND: 404,
      VERIFICATION_NOT_PENDING: 409,
      ANALYSIS_NOT_FOUND: 404,
      ANALYSIS_NOT_READY: 409,
      ANALYSIS_STALE: 409,
      DOMAIN_NOT_SET: 409,
      DNS_LOOKUP_FAILED: 502,
      AI_SERVICE_UNAVAILABLE: 503,
    };

    for (const [code, status] of Object.entries(expected)) {
      expect(STARTUP_ERROR_DEFINITIONS[code]?.status).toBe(status);
    }

    expect(JOB_ERROR_CODES).toEqual(['AI_TIMEOUT', 'AI_BAD_RESULT']);
  });

  it('creates AppError instances and rejects unknown codes', () => {
    const error = startupError('STARTUP_NOT_FOUND');

    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(404);
    expect(error.code).toBe('STARTUP_NOT_FOUND');
    expect(() => startupError('NOT_A_CODE')).toThrow('Unknown startup error code');
  });
});

describe('Phase 0 revision updates', () => {
  it('increments revision and returns the fresh document', async () => {
    const startup = await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
    });

    const updated = await updateWithRevision(
      startup._id,
      (id) => Startup.findById(id),
      () => ({ $set: { setupStep: 'review' } })
    );

    expect(updated.setupStep).toBe('review');
    expect(updated.revision).toBe(1);

    const reloaded = await Startup.findById(startup._id);
    expect(reloaded.revision).toBe(1);
    expect(reloaded.setupStep).toBe('review');
  });

  it('retries with the latest document and succeeds', async () => {
    const startup = await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
    });

    let loads = 0;

    const updated = await updateWithRevision(
      startup._id,
      async (id) => {
        loads += 1;

        if (loads === 1) {
          return { _id: startup._id, revision: 99 };
        }

        return Startup.findById(id);
      },
      () => ({ setupStep: 'complete' })
    );

    expect(loads).toBe(2);
    expect(updated.revision).toBe(1);
    expect(updated.setupStep).toBe('complete');
  });

  it('throws STARTUP_CONFLICT after three unsuccessful attempts', async () => {
    const startup = await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
      revision: 5,
    });

    await expect(
      updateWithRevision(
        startup._id,
        async () => ({ _id: startup._id, revision: 4 }),
        () => ({ $set: { setupStep: 'review' } })
      )
    ).rejects.toMatchObject({ status: 409, code: 'STARTUP_CONFLICT' });
  });

  it('throws STARTUP_NOT_FOUND when the startup is missing', async () => {
    await expect(
      updateWithRevision(
        new mongoose.Types.ObjectId(),
        async () => null,
        () => ({ $set: { setupStep: 'review' } })
      )
    ).rejects.toMatchObject({ status: 404, code: 'STARTUP_NOT_FOUND' });
  });
});

describe('Phase 0 environment validation', () => {
  it('boots with the new environment variables', async () => {
    const result = await runEnvironment();

    expect(result.code).toBe(0);
    expect(result.output).toContain('ENV_OK');
  });

  it('boots the application module with the new environment variables', async () => {
    const result = await runEnvironment({}, BOOT_SCRIPT);

    expect(result.code).toBe(0);
    expect(result.output).toContain('BOOT_OK');
  });

  it('rejects an invalid AI_PITCHDECK_PROVIDER', async () => {
    const result = await runEnvironment({ AI_PITCHDECK_PROVIDER: 'real' });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('AI_PITCHDECK_PROVIDER');
  });

  it('rejects non-positive mock durations', async () => {
    const result = await runEnvironment({ MOCK_AI_DURATION_MS: '0' });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('MOCK_AI_DURATION_MS');
  });

  it('rejects mock modes in production', async () => {
    const result = await runEnvironment({
      NODE_ENV: 'production',
      EMAIL_TRANSPORT: 'smtp',
      GMAIL_USER: 'sender@example.com',
      GMAIL_APP_PASSWORD: '0123456789abcdef',
      AI_PITCHDECK_PROVIDER: 'mock',
      MATCHING_PROVIDER: 'mock',
      DNS_VERIFY_MODE: 'mock',
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('AI_PITCHDECK_PROVIDER');
    expect(result.output).toContain('MATCHING_PROVIDER');
    expect(result.output).toContain('DNS_VERIFY_MODE');
  });
});

describe('Phase 0 Multer error handling', () => {
  it('maps LIMIT_FILE_SIZE to 413 FILE_TOO_LARGE', async () => {
    const res = await request(
      makeErrorApp(() => new multer.MulterError('LIMIT_FILE_SIZE'))
    ).post('/boom');

    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('maps LIMIT_UNEXPECTED_FILE to 422 VALIDATION_ERROR', async () => {
    const res = await request(
      makeErrorApp(() => new multer.MulterError('LIMIT_UNEXPECTED_FILE'))
    ).post('/boom');

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBe(
      "Send the file in the field named 'file'"
    );
  });

  it('maps other Multer limits to 422 VALIDATION_ERROR', async () => {
    for (const code of [
      'LIMIT_FIELD_COUNT',
      'LIMIT_PART_COUNT',
      'LIMIT_FIELD_KEY',
      'LIMIT_FIELD_VALUE',
      'LIMIT_FILE_COUNT',
    ]) {
      const res = await request(
        makeErrorApp(() => new multer.MulterError(code))
      ).post('/boom');

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('Phase 0 CSRF multipart support', () => {
  it('lets multipart reach the deck route with a correct Origin', async () => {
    const res = await request(app)
      .post('/api/startups/me/deck')
      .set('origin', CLIENT_URL)
      .field('file', Buffer.from('not-a-real-pdf'), 'deck.pdf');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('lets multipart reach the logo route with a correct Origin', async () => {
    const res = await request(app)
      .post('/api/startups/me/logo')
      .set('origin', CLIENT_URL)
      .field('file', Buffer.from('not-a-real-image'), 'logo.png');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 403 CSRF_BLOCKED for a wrong Origin on a multipart upload', async () => {
    const res = await request(app)
      .post('/api/startups/me/deck')
      .set('origin', 'http://evil.example.com')
      .field('file', Buffer.from('x'), 'deck.pdf');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_BLOCKED');
  });

  it('returns 403 CSRF_BLOCKED for a wrong Origin on other Startup routes', async () => {
    const res = await request(app)
      .post('/api/startups/me/profile/confirm')
      .set('origin', 'http://evil.example.com')
      .field('file', Buffer.from('x'), 'file.txt');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_BLOCKED');
  });

  it('keeps BAD_ORIGIN for existing routes', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('origin', 'http://evil.example.com')
      .send({ email: 'a@example.com', password: 'x' });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BAD_ORIGIN');
  });

  it('rejects multipart on the profile confirm route', async () => {
    const res = await request(app)
      .post('/api/startups/me/profile/confirm')
      .set('origin', CLIENT_URL)
      .field('file', Buffer.from('x'), 'file.txt');

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('keeps multipart rejected on the Auth login route', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('origin', CLIENT_URL)
      .field('email', 'a@example.com');

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('keeps bodyless DELETE requests subject to the existing JSON rule', async () => {
    const rejected = await request(app)
      .delete('/api/startups/me/deck')
      .set('origin', CLIENT_URL);

    expect(rejected.status).toBe(415);

    const accepted = await request(app)
      .delete('/api/startups/me/deck')
      .set('origin', CLIENT_URL)
      .set('content-type', 'application/json');

    expect(accepted.status).toBe(401);
    expect(accepted.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('Phase 0 JSON body limits', () => {
  it('keeps the 10 KB limit on Auth routes', async () => {
    const res = await api().post('/api/auth/register', {
      blob: 'x'.repeat(20 * 1024),
    });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('accepts a 20 KB body on the profile PATCH route', async () => {
    const { cookie } = await authedUser('entrepreneur');

    const res = await api().patch(
      '/api/startups/me/profile',
      { blob: 'x'.repeat(20 * 1024) },
      { headers: { cookie } }
    );

    // The 100 KB route parser accepted the body; the Phase 2 handler then
    // reports that this entrepreneur has no startup yet.
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('STARTUP_NOT_FOUND');
  });

  it('rejects a 101 KB body on the profile PATCH route', async () => {
    const { cookie } = await authedUser('entrepreneur');

    const res = await api().patch(
      '/api/startups/me/profile',
      { blob: 'x'.repeat(101 * 1024) },
      { headers: { cookie } }
    );

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('Phase 0 startup access control', () => {
  it('returns 401 without a session', async () => {
    const res = await api().get('/api/startups/me');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 403 for an authenticated non-entrepreneur', async () => {
    const { cookie } = await authedUser('technical');

    const res = await api().get('/api/startups/me', { headers: { cookie } });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('returns 200 with a null startup for an entrepreneur without a profile', async () => {
    const { cookie } = await authedUser('entrepreneur');

    const res = await api().get('/api/startups/me', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { startup: null } });
  });

  it('requires authentication for public profiles', async () => {
    const res = await api().get('/api/startups/orbit-lab');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('lets an investor read a published public profile', async () => {
    const owner = await createUser('entrepreneur');
    await Startup.create({
      ownerId: owner._id,
      status: 'published',
      slug: 'orbit-lab',
      setupStep: 'confirmation',
      publishedAt: new Date('2031-01-01T00:00:00.000Z'),
      profile: {
        basics: {
          name: 'Orbit Lab',
          oneLineDescription: 'Satellite data for farmers',
          category: 'SpaceTech',
          stage: 'seed',
        },
      },
      deck: {
        storageKey: 'private/deck-key',
        originalName: 'private.pdf',
        sizeBytes: 1234,
      },
      logo: {
        fileId: 'logo-file-id',
        mimeType: 'image/png',
        storageKey: 'private/logo-key',
        originalName: 'private.png',
        sizeBytes: 100,
      },
    });

    const { cookie } = await authedUser('investor');

    const res = await api().get('/api/startups/orbit-lab', {
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.startup).toMatchObject({
      slug: 'orbit-lab',
      isOwner: false,
      name: 'Orbit Lab',
      oneLineDescription: 'Satellite data for farmers',
      category: 'SpaceTech',
      targetMarket: null,
      stage: 'seed',
      logoUrl: '/api/startups/orbit-lab/logo?v=logo-file-id',
      website: {
        websiteUrl: null,
        productDemoUrl: null,
        domainVerified: false,
      },
      traction: null,
      deck: { available: true, locked: true },
    });

    const startup = res.body.data.startup;
    expect(startup).not.toHaveProperty('status');
    expect(startup).not.toHaveProperty('ownerId');

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('ownerId');
    expect(body).not.toContain('storageKey');
    expect(body).not.toContain('private/deck-key');
    expect(body).not.toContain('private/logo-key');
    expect(body).not.toContain('private.pdf');
    expect(body).not.toContain('private.png');
  });

  it('returns STARTUP_NOT_FOUND for unknown or draft slugs', async () => {
    const owner = await createUser('entrepreneur');
    await Startup.create({
      ownerId: owner._id,
      status: 'draft',
      slug: 'draft-startup',
    });

    const { cookie } = await authedUser('technical');

    const missing = await api().get('/api/startups/does-not-exist', {
      headers: { cookie },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('STARTUP_NOT_FOUND');

    const draft = await api().get('/api/startups/draft-startup', {
      headers: { cookie },
    });
    expect(draft.status).toBe(404);
    expect(draft.body.error.code).toBe('STARTUP_NOT_FOUND');
  });
});

describe('Phase 0 database indexes and cleanup', () => {
  it('creates the Startup owner and slug indexes', async () => {
    await connectDB();

    const indexes = await Startup.collection.indexes();
    const ownerIndex = indexes.find((index) => index.key?.ownerId === 1);
    const slugIndex = indexes.find((index) => index.key?.slug === 1);

    expect(ownerIndex?.unique).toBe(true);
    expect(slugIndex?.unique).toBe(true);
    expect(slugIndex?.sparse).toBe(true);
  });

  it('creates the AnalysisJob lookup indexes', async () => {
    await connectDB();

    const indexes = await AnalysisJob.collection.indexes();

    expect(indexes.find((index) => index.key?.startupId === 1)).toBeTruthy();
    expect(indexes.find((index) => index.key?.ownerId === 1)).toBeTruthy();
  });

  it('enforces one Startup per owner and unique non-null slugs', async () => {
    const owner = new mongoose.Types.ObjectId();

    await Startup.create({ ownerId: owner });

    await expect(Startup.create({ ownerId: owner })).rejects.toMatchObject({
      code: 11000,
    });

    await Startup.create({
      ownerId: new mongoose.Types.ObjectId(),
      slug: 'same-slug',
    });

    await expect(
      Startup.create({
        ownerId: new mongoose.Types.ObjectId(),
        slug: 'same-slug',
      })
    ).rejects.toMatchObject({ code: 11000 });

    await Startup.create({ ownerId: new mongoose.Types.ObjectId() });
    await Startup.create({ ownerId: new mongoose.Types.ObjectId() });
  });

  it('cleans Startup and AnalysisJob collections between tests', async () => {
    expect(await Startup.countDocuments()).toBe(0);
    expect(await AnalysisJob.countDocuments()).toBe(0);
  });
});
