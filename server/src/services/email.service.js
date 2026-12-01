import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import {
  passwordChangedEmailTemplate,
  passwordResetEmailTemplate,
  verificationEmailTemplate,
} from '../emails/templates.js';

export const outbox = [];

let nextSendFails = false;
let cachedTransport = null;
let cachedTransportKind = null;

export function clearOutbox() {
  outbox.length = 0;
}

export function failNextSend() {
  nextSendFails = true;
}

function createMemoryTransport() {
  return {
    async sendMail(message) {
      if (nextSendFails) {
        nextSendFails = false;
        throw new Error('Simulated email delivery failure');
      }

      outbox.push(message);
      return { messageId: `memory-${outbox.length}` };
    },
  };
}

function createSmtpTransport() {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: env.GMAIL_USER,
      pass: env.GMAIL_APP_PASSWORD,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
}

function getTransport() {
  if (env.EMAIL_TRANSPORT === 'memory') {
    if (env.NODE_ENV !== 'test') {
      throw new Error('Memory email transport is only allowed when NODE_ENV=test');
    }

    if (cachedTransportKind !== 'memory') {
      cachedTransport = createMemoryTransport();
      cachedTransportKind = 'memory';
    }

    return cachedTransport;
  }

  if (cachedTransportKind !== 'smtp') {
    cachedTransport = createSmtpTransport();
    cachedTransportKind = 'smtp';
  }

  return cachedTransport;
}

function getFromAddress() {
  const address = env.EMAIL_TRANSPORT === 'memory' ? 'test@example.com' : env.GMAIL_USER;

  return `"SparkUp" <${address}>`;
}

async function sendEmail(message) {
  await getTransport().sendMail(message);
}

export async function sendVerificationEmail({ to, fullName, token }) {
  const { subject, html, text } = verificationEmailTemplate({ fullName, token });

  await sendEmail({
    from: getFromAddress(),
    to,
    subject,
    html,
    text,
  });
}

export async function sendPasswordResetEmail({ to, fullName, token }) {
  const { subject, html, text } = passwordResetEmailTemplate({ fullName, token });

  await sendEmail({
    from: getFromAddress(),
    to,
    subject,
    html,
    text,
  });
}

export async function sendPasswordChangedEmail({ to, fullName }) {
  const { subject, html, text } = passwordChangedEmailTemplate({ fullName });

  await sendEmail({
    from: getFromAddress(),
    to,
    subject,
    html,
    text,
  });
}
