import { pathToFileURL } from 'node:url';
import nodemailer from 'nodemailer';
import { env } from '../src/config/env.js';

const FROM_FALLBACK = 'test@example.com';

export function createSmtpTransport() {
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

export function formatSendError(error) {
  const code =
    typeof error?.code === 'string' && error.code.length > 0
      ? error.code
      : 'EMAIL_SEND_FAILED';

  if (code === 'EAUTH') {
    return 'EAUTH: Authentication failed. Check GMAIL_USER and GMAIL_APP_PASSWORD.';
  }

  return `${code}: The test email could not be sent.`;
}

export async function sendTestEmail(to, transport = createSmtpTransport()) {
  await transport.sendMail({
    from: `"SparkUp" <${env.GMAIL_USER || FROM_FALLBACK}>`,
    to,
    subject: 'SparkUp test email',
    text: 'This is a test email from SparkUp. If you received it, email delivery is configured correctly.',
  });
}

export async function main(argv = process.argv, transport) {
  const to = argv[2];

  if (!to) {
    console.error('Usage: npm run email:test -- recipient@example.com');
    return 1;
  }

  try {
    await sendTestEmail(to, transport);
    console.log('Test email sent successfully.');
    return 0;
  } catch (error) {
    console.error(`Email send failed: ${formatSendError(error)}`);
    return 1;
  }
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  process.exitCode = await main();
}
