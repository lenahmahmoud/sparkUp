import User from '../../src/models/User.js';
import { createSession } from '../../src/services/session.service.js';
import { api } from '../helpers.js';

let counter = 0;

export const uniqueEmail = (prefix = 'phase2') =>
  `${prefix}-${Date.now()}-${++counter}@example.com`;

export async function createUser({
  role = 'entrepreneur',
  emailVerified = true,
  fullName = 'Phase Two User',
} = {}) {
  return User.create({
    fullName,
    email: uniqueEmail(role),
    role,
    emailVerifiedAt: emailVerified ? new Date() : null,
    termsAcceptedAt: new Date(),
    termsVersion: '1.0',
  });
}

export async function cookieFor(user) {
  const cookies = [];
  const res = {
    cookie: (name, value, options) => cookies.push({ name, value, options }),
    clearCookie: () => {},
  };

  await createSession({ cookies: {} }, res, user._id, { type: 'full' });

  return `su_session=${cookies[0].value}`;
}

export async function authedUser(options = {}) {
  const user = await createUser(options);
  return { user, cookie: await cookieFor(user) };
}

export const REQUIRED_PROFILE = Object.freeze({
  basics: {
    name: 'Apex AI',
    oneLineDescription: 'AI for logistics',
    category: 'Technology',
    stage: 'idea',
  },
  problemSolution: {
    problemStatement: 'Logistics teams lack real-time visibility.',
    proposedSolution: 'An AI platform that predicts delays before they happen.',
  },
  market: {
    targetAudience: 'Logistics managers',
  },
});

export const requiredPatch = () => structuredClone(REQUIRED_PROFILE);

export async function startSetup(cookie) {
  return api().post('/api/startups/me/setup/start', undefined, {
    headers: { cookie },
  });
}

export async function skipAi(cookie) {
  return api().post('/api/startups/me/setup/skip-ai', {}, {
    headers: { cookie },
  });
}

export async function patchProfile(cookie, body) {
  return api().patch('/api/startups/me/profile', body, {
    headers: { cookie },
  });
}

export async function moveToReview(cookie) {
  await startSetup(cookie);
  return skipAi(cookie);
}

export async function fillRequiredProfile(cookie) {
  return patchProfile(cookie, REQUIRED_PROFILE);
}

export async function createReviewReadyStartup(cookie) {
  await startSetup(cookie);
  await fillRequiredProfile(cookie);
  return skipAi(cookie);
}
