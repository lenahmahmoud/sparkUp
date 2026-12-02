import { OAuth2Client } from 'google-auth-library';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const client = new OAuth2Client();

const MAX_NAME_LENGTH = 80;
const MAX_EMAIL_LENGTH = 254;

const invalidCredential = () =>
  new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google credential is invalid');

function cleanFullName(name, email) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  let fullName = trimmed.slice(0, MAX_NAME_LENGTH);

  if (fullName.length < 2) {
    fullName = email.split('@')[0].slice(0, MAX_NAME_LENGTH);
  }

  if (fullName.length < 2) {
    fullName = 'SparkUp User';
  }

  return fullName;
}

export async function verifyGoogleCredential(credential) {
  let ticket;

  try {
    ticket = await client.verifyIdToken({
      idToken: credential,
      audience: env.GOOGLE_CLIENT_ID,
    });
  } catch (error) {
    if (
      typeof error?.message === 'string' &&
      error.message.startsWith('Failed to retrieve verification certificates:')
    ) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
    }

    throw invalidCredential();
  }

  const payload = ticket?.getPayload?.();

  if (!payload || typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw invalidCredential();
  }

  if (
    typeof payload.email !== 'string' ||
    payload.email.trim().length === 0
  ) {
    throw invalidCredential();
  }

  if (payload.email_verified !== true) {
    throw invalidCredential();
  }

  const email = payload.email.trim().toLowerCase();

  if (email.length > MAX_EMAIL_LENGTH) {
    throw invalidCredential();
  }

  return {
    googleId: payload.sub,
    email,
    fullName: cleanFullName(payload.name, email),
    authoritative: email.endsWith('@gmail.com') || Boolean(payload.hd),
  };
}
