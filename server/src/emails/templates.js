import { env } from '../config/env.js';

const HTML_REPLACEMENTS = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => HTML_REPLACEMENTS[character]);

const linkWithToken = (path, token) =>
  `${env.CLIENT_URL}${path}#token=${encodeURIComponent(token)}`;

const BODY_STYLE =
  'margin:0;padding:24px;background:#f5f5f5;font-family:Arial,sans-serif;color:#1f2937;line-height:1.5;';

const CARD_STYLE =
  'max-width:560px;margin:0 auto;background:#ffffff;padding:24px;border-radius:8px;';

const HEADING_STYLE = 'margin:0 0 16px;font-size:24px;line-height:1.25;';

const BUTTON_STYLE =
  'display:inline-block;padding:12px 20px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:6px;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;';

const LINK_STYLE = 'color:#2563eb;word-break:break-all;';

const htmlDocument = (content) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>SparkUp</title>
  </head>
  <body style="${BODY_STYLE}">
    <div style="${CARD_STYLE}">
${content}
    </div>
  </body>
</html>`;

export function verificationEmailTemplate({ fullName, token }) {
  const safeName = escapeHtml(fullName);
  const url = linkWithToken('/verify-email/confirm', token);
  const safeUrl = escapeHtml(url);

  return {
    subject: 'Verify your SparkUp email',
    html: htmlDocument(`      <h1 style="${HEADING_STYLE}">Welcome to SparkUp, ${safeName}</h1>
      <p>Thanks for signing up. Please verify your email address by clicking the button below.</p>
      <p><a href="${safeUrl}" style="${BUTTON_STYLE}">Verify email</a></p>
      <p>This link expires in 24 hours.</p>
      <p>If the button does not work, copy and paste this link into your browser:</p>
      <p><a href="${safeUrl}" style="${LINK_STYLE}">${safeUrl}</a></p>
      <p><strong>If you did not create this account, do NOT click the button; ignore this email.</strong></p>`),
    text: `Hi ${fullName},

Thanks for signing up. Please verify your email address by opening this link:

${url}

This link expires in 24 hours.

If you did not create this account, do NOT click the button; ignore this email.`,
  };
}

export function passwordResetEmailTemplate({ fullName, token }) {
  const safeName = escapeHtml(fullName);
  const url = linkWithToken('/reset-password', token);
  const safeUrl = escapeHtml(url);

  return {
    subject: 'Reset your SparkUp password',
    html: htmlDocument(`      <h1 style="${HEADING_STYLE}">Reset your SparkUp password</h1>
      <p>Hi ${safeName}, we received a request to reset the password for your SparkUp account.</p>
      <p><a href="${safeUrl}" style="${BUTTON_STYLE}">Reset password</a></p>
      <p>This link expires in 1 hour.</p>
      <p>If the button does not work, copy and paste this link into your browser:</p>
      <p><a href="${safeUrl}" style="${LINK_STYLE}">${safeUrl}</a></p>
      <p>If you did not request a password reset, you can safely ignore this email.</p>`),
    text: `Hi ${fullName},

We received a request to reset the password for your SparkUp account. Open this link to choose a new password:

${url}

This link expires in 1 hour.

If you did not request a password reset, you can safely ignore this email.`,
  };
}

export function passwordChangedEmailTemplate({ fullName }) {
  const safeName = escapeHtml(fullName);
  const forgotUrl = `${env.CLIENT_URL}/forgot-password`;
  const safeForgotUrl = escapeHtml(forgotUrl);

  return {
    subject: 'Your SparkUp password was changed',
    html: htmlDocument(`      <h1 style="${HEADING_STYLE}">Your SparkUp password was changed</h1>
      <p>Hi ${safeName}, the password for your SparkUp account was changed.</p>
      <p><strong>If it was not you, use Forgot password immediately.</strong></p>
      <p><a href="${safeForgotUrl}" style="${BUTTON_STYLE}">Forgot password</a></p>
      <p>If the button does not work, copy and paste this link into your browser:</p>
      <p><a href="${safeForgotUrl}" style="${LINK_STYLE}">${safeForgotUrl}</a></p>`),
    text: `Hi ${fullName},

The password for your SparkUp account was changed.

If it was not you, use Forgot password immediately.

${forgotUrl}`,
  };
}
