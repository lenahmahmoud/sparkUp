import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const DNS_TIMEOUT_MS = 5000;

export function startChallenge(websiteUrl) {
  const host = new URL(String(websiteUrl)).hostname.toLowerCase();
  const recordHost = `_sparkup-verify.${host}`;
  const recordValue = `sparkup-site-verification=${crypto
    .randomBytes(16)
    .toString('hex')}`;

  return { host, recordHost, recordValue };
}

function isDnsMiss(error) {
  return error?.code === 'ENOTFOUND' || error?.code === 'ENODATA';
}

export async function checkChallenge(
  { recordHost, recordValue },
  resolver = dns.resolveTxt.bind(dns)
) {
  if (env.DNS_VERIFY_MODE === 'mock') {
    return { verified: true };
  }

  let records;

  try {
    records = await resolver(recordHost);
  } catch (error) {
    if (isDnsMiss(error)) {
      return { verified: false };
    }

    throw new AppError(502, 'DNS_LOOKUP_FAILED', 'DNS lookup failed');
  }

  const verified = Array.isArray(records)
    ? records.some((chunks) => {
        const value = Array.isArray(chunks)
          ? chunks.join('')
          : String(chunks ?? '');
        return value === recordValue;
      })
    : false;

  return { verified };
}

export async function checkChallengeWithTimeout(
  challenge,
  resolver,
  timeoutMs = DNS_TIMEOUT_MS
) {
  let timer;

  try {
    return await Promise.race([
      checkChallenge(challenge, resolver),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new AppError(502, 'DNS_LOOKUP_FAILED', 'DNS lookup failed'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeHost(websiteUrl) {
  try {
    return new URL(String(websiteUrl)).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export { DNS_TIMEOUT_MS };
