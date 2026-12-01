import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: vi.fn().mockResolvedValue({ messageId: 'smtp-mock' }),
    })),
  },
}));

const execFileAsync = promisify(execFile);
const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ABSENT_ENV_FILE = resolve(SERVER_ROOT, 'tests', 'phase2-absent.env');
const VALID_APP_PASSWORD = '0123456789abcdef';
const SENTINEL_APP_PASSWORD = 'fedcba9876543210';
const ENV_IMPORT_SCRIPT = `
try {
  await import('./src/config/env.js');
  console.log('ENV_OK');
} catch (error) {
  console.log('ENV_ERROR:' + error.message);
  process.exitCode = 1;
}
`;

async function runEnvironment(overrides = {}) {
  const env = { ...process.env };

  for (const key of [
    'NODE_ENV',
    'CLIENT_URL',
    'MONGODB_URI',
    'EMAIL_TRANSPORT',
    'GMAIL_USER',
    'GMAIL_APP_PASSWORD',
    'DOTENV_CONFIG_PATH',
  ]) {
    delete env[key];
  }

  Object.assign(
    env,
    {
      NODE_ENV: 'test',
      CLIENT_URL: 'http://localhost:5173',
      MONGODB_URI: 'mongodb://localhost:27017/sparkup',
      EMAIL_TRANSPORT: 'smtp',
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
      ['--input-type=module', '-e', ENV_IMPORT_SCRIPT],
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

describe('Phase 2 environment validation', () => {
  it('requires GMAIL_USER in smtp mode and names only the variable', async () => {
    const result = await runEnvironment({
      GMAIL_APP_PASSWORD: SENTINEL_APP_PASSWORD,
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('Invalid environment variables:');
    expect(result.output).toContain('GMAIL_USER');
    expect(result.output).not.toContain('GMAIL_APP_PASSWORD');
    expect(result.output).not.toContain('EMAIL_TRANSPORT');
    expect(result.output).not.toContain(SENTINEL_APP_PASSWORD);
  });

  it('requires GMAIL_APP_PASSWORD in smtp mode and names only the variable', async () => {
    const result = await runEnvironment({
      GMAIL_USER: 'sender@example.com',
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('Invalid environment variables:');
    expect(result.output).toContain('GMAIL_APP_PASSWORD');
    expect(result.output).not.toContain('GMAIL_USER');
    expect(result.output).not.toContain('EMAIL_TRANSPORT');
    expect(result.output).not.toContain('sender@example.com');
  });

  it('rejects an app password that is not 16 characters', async () => {
    const result = await runEnvironment({
      GMAIL_USER: 'sender@example.com',
      GMAIL_APP_PASSWORD: 'too-short-password',
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('GMAIL_APP_PASSWORD');
    expect(result.output).not.toContain('too-short-password');
    expect(result.output).not.toContain('sender@example.com');
  });

  it('works in memory mode during tests without Gmail credentials', async () => {
    const result = await runEnvironment({
      NODE_ENV: 'test',
      EMAIL_TRANSPORT: 'memory',
    });

    expect(result.code).toBe(0);
    expect(result.output).toContain('ENV_OK');
  });

  it('rejects memory mode outside tests', async () => {
    const result = await runEnvironment({
      NODE_ENV: 'development',
      EMAIL_TRANSPORT: 'memory',
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('EMAIL_TRANSPORT');
  });

  it('accepts smtp mode when both Gmail credentials are present', async () => {
    const result = await runEnvironment({
      GMAIL_USER: 'sender@example.com',
      GMAIL_APP_PASSWORD: VALID_APP_PASSWORD,
    });

    expect(result.code).toBe(0);
    expect(result.output).toContain('ENV_OK');
  });

  it('keeps the Phase 1 requirement for MONGODB_URI', async () => {
    const result = await runEnvironment({
      MONGODB_URI: undefined,
      GMAIL_USER: 'sender@example.com',
      GMAIL_APP_PASSWORD: VALID_APP_PASSWORD,
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toContain('MONGODB_URI');
  });
});

describe('Phase 2 test-email script direct execution', () => {
  it('prints usage without attempting a send when no recipient is provided', async () => {
    const env = { ...process.env };

    delete env.GMAIL_USER;
    delete env.GMAIL_APP_PASSWORD;

    Object.assign(env, {
      NODE_ENV: 'test',
      EMAIL_TRANSPORT: 'memory',
      CLIENT_URL: 'http://localhost:5173',
      MONGODB_URI: 'mongodb://placeholder/sparkup',
      DOTENV_CONFIG_PATH: ABSENT_ENV_FILE,
    });

    let failure;

    try {
      await execFileAsync(process.execPath, ['scripts/test-email.js'], {
        cwd: SERVER_ROOT,
        env,
        timeout: 30000,
        windowsHide: true,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeDefined();
    expect(failure.code).toBe(1);

    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`;
    expect(output).toContain('Usage: npm run email:test -- recipient@example.com');
    expect(output).not.toContain('Test email sent successfully.');
  });
});

describe('Phase 2 memory transport safety', () => {
  it('refuses the memory transport outside tests even if env validation is bypassed', async () => {
    vi.resetModules();
    vi.doMock('../src/config/env.js', () => ({
      env: {
        NODE_ENV: 'development',
        EMAIL_TRANSPORT: 'memory',
        CLIENT_URL: 'http://localhost:5173',
        GMAIL_USER: undefined,
        GMAIL_APP_PASSWORD: undefined,
      },
    }));

    try {
      const { sendPasswordChangedEmail } = await import(
        '../src/services/email.service.js'
      );

      await expect(
        sendPasswordChangedEmail({
          to: 'user@example.com',
          fullName: 'Ada',
        })
      ).rejects.toThrow(
        'Memory email transport is only allowed when NODE_ENV=test'
      );
    } finally {
      vi.doUnmock('../src/config/env.js');
      vi.resetModules();
    }
  });
});

describe('Phase 2 SMTP transport configuration', () => {
  it('creates the SMTP transport with the exact Gmail settings and awaits delivery', async () => {
    vi.resetModules();

    const originalEnv = { ...process.env };

    Object.assign(process.env, {
      NODE_ENV: 'test',
      CLIENT_URL: 'http://localhost:5173',
      MONGODB_URI: 'mongodb://placeholder/sparkup',
      EMAIL_TRANSPORT: 'smtp',
      GMAIL_USER: 'sender@example.com',
      GMAIL_APP_PASSWORD: VALID_APP_PASSWORD,
      DOTENV_CONFIG_PATH: ABSENT_ENV_FILE,
    });

    try {
      const nodemailer = (await import('nodemailer')).default;
      nodemailer.createTransport.mockClear();

      const { sendPasswordResetEmail } = await import(
        '../src/services/email.service.js'
      );

      await sendPasswordResetEmail({
        to: 'user@example.com',
        fullName: 'Ada',
        token: 'reset-token',
      });

      expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: {
          user: 'sender@example.com',
          pass: VALID_APP_PASSWORD,
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
      });

      const transport = nodemailer.createTransport.mock.results[0].value;
      expect(transport.sendMail).toHaveBeenCalledTimes(1);

      const message = transport.sendMail.mock.calls[0][0];
      expect(message).toMatchObject({
        from: '"SparkUp" <sender@example.com>',
        to: 'user@example.com',
        subject: 'Reset your SparkUp password',
      });
      expect(message.html).toContain(
        'http://localhost:5173/reset-password#token=reset-token'
      );
      expect(message.text).toContain(
        'http://localhost:5173/reset-password#token=reset-token'
      );
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in originalEnv)) delete process.env[key];
      }
      Object.assign(process.env, originalEnv);
      vi.resetModules();
    }
  });
});
