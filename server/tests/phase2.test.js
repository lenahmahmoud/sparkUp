import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  passwordChangedEmailTemplate,
  passwordResetEmailTemplate,
  verificationEmailTemplate,
} from '../src/emails/templates.js';
import {
  clearOutbox,
  failNextSend,
  outbox,
  sendPasswordChangedEmail,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from '../src/services/email.service.js';
import {
  formatSendError,
  main as runTestEmail,
  sendTestEmail,
} from '../scripts/test-email.js';

const CLIENT_URL = 'http://localhost:5173';

const verificationArgs = {
  to: 'user@example.com',
  fullName: 'Ada',
  token: 'verify-token',
};

const resetArgs = {
  to: 'user@example.com',
  fullName: 'Ada',
  token: 'reset-token',
};

const changedArgs = {
  to: 'user@example.com',
  fullName: 'Ada',
};

describe('Phase 2 email templates', () => {
  it('uses the exact subject for each email', () => {
    expect(verificationEmailTemplate(verificationArgs).subject).toBe(
      'Verify your SparkUp email'
    );
    expect(passwordResetEmailTemplate(resetArgs).subject).toBe(
      'Reset your SparkUp password'
    );
    expect(passwordChangedEmailTemplate(changedArgs).subject).toBe(
      'Your SparkUp password was changed'
    );
  });

  it('returns non-empty HTML and text for all three emails', () => {
    const templates = [
      verificationEmailTemplate(verificationArgs),
      passwordResetEmailTemplate(resetArgs),
      passwordChangedEmailTemplate(changedArgs),
    ];

    for (const template of templates) {
      expect(typeof template.html).toBe('string');
      expect(typeof template.text).toBe('string');
      expect(template.html.length).toBeGreaterThan(0);
      expect(template.text.length).toBeGreaterThan(0);
    }
  });

  it('HTML-escapes all five special characters in fullName', () => {
    const fullName = 'A&B <C> "D" \'E\'';
    const escaped = 'A&amp;B &lt;C&gt; &quot;D&quot; &#39;E&#39;';
    const templates = [
      verificationEmailTemplate({ fullName, token: 'abc123' }),
      passwordResetEmailTemplate({ fullName, token: 'abc123' }),
      passwordChangedEmailTemplate({ fullName }),
    ];

    for (const template of templates) {
      expect(template.html).toContain(escaped);
      expect(template.html).not.toContain('<C>');
      expect(template.html).not.toContain('"D"');
      expect(template.html).not.toContain("'E'");
    }
  });

  it('builds the verification link with a fragment and both link forms', () => {
    const url = `${CLIENT_URL}/verify-email/confirm#token=abc123`;
    const { html, text } = verificationEmailTemplate({
      fullName: 'Ada',
      token: 'abc123',
    });

    expect(html.split(url).length - 1).toBeGreaterThanOrEqual(2);
    expect(html).toContain(`href="${url}"`);
    expect(text).toContain(url);
    expect(html).not.toContain('?token=');
    expect(text).not.toContain('?token=');
  });

  it('builds the reset link with a fragment and both link forms', () => {
    const url = `${CLIENT_URL}/reset-password#token=reset123`;
    const { html, text } = passwordResetEmailTemplate({
      fullName: 'Ada',
      token: 'reset123',
    });

    expect(html.split(url).length - 1).toBeGreaterThanOrEqual(2);
    expect(html).toContain(`href="${url}"`);
    expect(text).toContain(url);
    expect(html).not.toContain('?token=');
    expect(text).not.toContain('?token=');
  });

  it('URL-encodes tokens in verification and reset links', () => {
    const rawToken = 'a b/c?d&e=f';
    const encodedToken = encodeURIComponent(rawToken);
    const verification = verificationEmailTemplate({
      fullName: 'Ada',
      token: rawToken,
    });
    const reset = passwordResetEmailTemplate({
      fullName: 'Ada',
      token: rawToken,
    });

    expect(verification.html).toContain(`#token=${encodedToken}`);
    expect(verification.text).toContain(`#token=${encodedToken}`);
    expect(reset.html).toContain(`#token=${encodedToken}`);
    expect(reset.text).toContain(`#token=${encodedToken}`);
  });

  it('states the verification expiry and the account-creation warning', () => {
    const { html, text } = verificationEmailTemplate(verificationArgs);

    for (const content of [html, text]) {
      expect(content).toContain('expires in 24 hours');
      expect(content).toContain(
        'If you did not create this account, do NOT click the button; ignore this email.'
      );
    }
  });

  it('states the reset expiry and the not-requested warning', () => {
    const { html, text } = passwordResetEmailTemplate(resetArgs);

    for (const content of [html, text]) {
      expect(content).toContain('expires in 1 hour');
      expect(content).toContain(
        'If you did not request a password reset, you can safely ignore this email.'
      );
    }
  });

  it('includes the password-changed security warning and Forgot password link', () => {
    const { html, text } = passwordChangedEmailTemplate(changedArgs);

    for (const content of [html, text]) {
      expect(content).toContain(
        'If it was not you, use Forgot password immediately.'
      );
      expect(content).toContain(`${CLIENT_URL}/forgot-password`);
    }
  });
});

describe('Phase 2 email service memory transport', () => {
  beforeEach(() => {
    clearOutbox();
  });

  it('sends the verification email with the correct message fields', async () => {
    await sendVerificationEmail(verificationArgs);

    const expected = verificationEmailTemplate(verificationArgs);

    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toEqual({
      from: '"SparkUp" <test@example.com>',
      to: 'user@example.com',
      subject: 'Verify your SparkUp email',
      html: expected.html,
      text: expected.text,
    });
  });

  it('sends the password reset email with the correct message fields', async () => {
    await sendPasswordResetEmail(resetArgs);

    const expected = passwordResetEmailTemplate(resetArgs);

    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toEqual({
      from: '"SparkUp" <test@example.com>',
      to: 'user@example.com',
      subject: 'Reset your SparkUp password',
      html: expected.html,
      text: expected.text,
    });
  });

  it('sends the password changed email with the correct message fields', async () => {
    await sendPasswordChangedEmail(changedArgs);

    const expected = passwordChangedEmailTemplate(changedArgs);

    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toEqual({
      from: '"SparkUp" <test@example.com>',
      to: 'user@example.com',
      subject: 'Your SparkUp password was changed',
      html: expected.html,
      text: expected.text,
    });
  });

  it('clearOutbox removes every stored message', async () => {
    await sendPasswordChangedEmail(changedArgs);
    expect(outbox).toHaveLength(1);

    clearOutbox();

    expect(outbox).toHaveLength(0);
  });

  it.each([
    ['verification', () => sendVerificationEmail(verificationArgs)],
    ['password reset', () => sendPasswordResetEmail(resetArgs)],
    ['password changed', () => sendPasswordChangedEmail(changedArgs)],
  ])('rejects and stores nothing when the %s send fails', async (_name, send) => {
    failNextSend();

    await expect(send()).rejects.toThrow('Simulated email delivery failure');
    expect(outbox).toHaveLength(0);
  });

  it('applies a simulated failure to only the next send', async () => {
    failNextSend();

    await expect(sendVerificationEmail(verificationArgs)).rejects.toThrow(
      'Simulated email delivery failure'
    );

    await sendVerificationEmail(verificationArgs);

    expect(outbox).toHaveLength(1);
  });
});

describe('Phase 2 test-email script', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fakeTransport = () => ({
    sendMail: vi.fn().mockResolvedValue({ messageId: 'fake-message-id' }),
  });

  it('sends one plain test message and prints only success', async () => {
    const transport = fakeTransport();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const code = await runTestEmail(
      ['node', 'scripts/test-email.js', 'recipient@example.com'],
      transport
    );

    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith('Test email sent successfully.');
    expect(error).not.toHaveBeenCalled();
    expect(transport.sendMail).toHaveBeenCalledTimes(1);

    const message = transport.sendMail.mock.calls[0][0];
    expect(message.to).toBe('recipient@example.com');
    expect(message.subject).toBe('SparkUp test email');
    expect(message.from).toContain('SparkUp');
    expect(typeof message.text).toBe('string');
    expect(message.text.length).toBeGreaterThan(0);
  });

  it('prints a safe failure code and never reports success when sending fails', async () => {
    const secret = 'super-secret-app-password';
    const transport = {
      sendMail: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error(`login failed with ${secret}`), {
            code: 'EAUTH',
          })
        ),
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const code = await runTestEmail(
      ['node', 'scripts/test-email.js', 'recipient@example.com'],
      transport
    );

    expect(code).toBe(1);
    expect(log).not.toHaveBeenCalled();

    const output = error.mock.calls.flat().join(' ');
    expect(output).toContain('EAUTH');
    expect(output).toContain('Authentication failed');
    expect(output).not.toContain(secret);
    expect(output).not.toContain('login failed');
  });

  it('requires a recipient before attempting a send', async () => {
    const transport = fakeTransport();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const code = await runTestEmail(['node', 'scripts/test-email.js'], transport);

    expect(code).toBe(1);
    expect(error).toHaveBeenCalled();
    expect(transport.sendMail).not.toHaveBeenCalled();
  });

  it('formats unknown failures without exposing the original message', () => {
    const formatted = formatSendError(
      new Error('password=super-secret-app-password')
    );

    expect(formatted).toContain('EMAIL_SEND_FAILED');
    expect(formatted).not.toContain('super-secret-app-password');
  });

  it('does not send anything when sendTestEmail is given a fake transport', async () => {
    const transport = fakeTransport();

    await sendTestEmail('recipient@example.com', transport);

    expect(transport.sendMail).toHaveBeenCalledTimes(1);
  });
});
