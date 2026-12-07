import { api } from '../helpers.js';
import {
  REQUIRED_PROFILE,
  authedUser,
  patchProfile,
  skipAi,
  startSetup,
} from './phase2.helpers.js';

export const PREVIEW_URL = '/api/startups/me/preview';
export const PUBLISH_URL = '/api/startups/me/publish';
export const CONFIRMATION_URL = '/api/startups/me/confirmation';
export const VERIFICATION_START_URL =
  '/api/startups/me/website/verification/start';
export const VERIFICATION_CHECK_URL =
  '/api/startups/me/website/verification/check';

export async function moveStep(cookie, step) {
  return api().put(
    '/api/startups/me/setup/step',
    { step },
    { headers: { cookie } }
  );
}

export async function moveToPreview(cookie, profile = REQUIRED_PROFILE) {
  await startSetup(cookie);
  await patchProfile(cookie, profile);
  await skipAi(cookie);
  await moveStep(cookie, 'complete');
  return moveStep(cookie, 'preview');
}

export async function publish(cookie) {
  return api().post(PUBLISH_URL, {}, { headers: { cookie } });
}

export async function preview(cookie) {
  return api().get(PREVIEW_URL, { headers: { cookie } });
}

export async function confirmation(cookie) {
  return api().get(CONFIRMATION_URL, { headers: { cookie } });
}

export async function startVerification(cookie) {
  return api().post(VERIFICATION_START_URL, {}, { headers: { cookie } });
}

export async function checkVerification(cookie) {
  return api().post(VERIFICATION_CHECK_URL, {}, { headers: { cookie } });
}

export async function publishedUser({ profile = REQUIRED_PROFILE } = {}) {
  const authed = await authedUser();
  await moveToPreview(authed.cookie, profile);
  const published = await publish(authed.cookie);

  if (![200, 201].includes(published.status)) {
    throw new Error(
      `Publish failed: ${published.status} ${JSON.stringify(published.body)}`
    );
  }

  return { ...authed, published };
}
