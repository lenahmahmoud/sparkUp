import { api } from '../helpers.js';
import { authedUser, startSetup } from './phase2.helpers.js';
import { makePdf, uploadRequest } from './files.helpers.js';

export const ANALYSIS_URL = '/api/startups/me/analysis';
export const CURRENT_URL = '/api/startups/me/analysis/current';
export const CANCEL_URL = '/api/startups/me/analysis/cancel';

export async function uploadDeck(cookie, pageCount = 2) {
  return uploadRequest({
    url: '/api/startups/me/deck',
    cookie,
    buffer: await makePdf(pageCount),
    filename: 'pitch.pdf',
  });
}

/** A user with a started setup and an uploaded deck, ready for analysis. */
export async function analysisUser({ pageCount = 2 } = {}) {
  const authed = await authedUser();
  await startSetup(authed.cookie);

  const uploaded = await uploadDeck(authed.cookie, pageCount);

  if (uploaded.status !== 201) {
    throw new Error(
      `Deck upload failed: ${uploaded.status} ${JSON.stringify(uploaded.body)}`
    );
  }

  return { ...authed, deck: uploaded.body.data.startup.deck };
}

export const startAnalysis = (cookie) =>
  api().post(ANALYSIS_URL, {}, { headers: { cookie } });

export const getCurrent = (cookie) =>
  api().get(CURRENT_URL, { headers: { cookie } });

export const cancelAnalysis = (cookie) =>
  api().post(CANCEL_URL, {}, { headers: { cookie } });

export const applyAnalysis = (cookie, jobId) =>
  api().post(`${ANALYSIS_URL}/${jobId}/apply`, {}, { headers: { cookie } });

/** Overrides the runtime env getters used by the mock provider. */
export function setMockEnv({
  scenario,
  durationMs,
  timeoutMs,
  provider,
} = {}) {
  if (scenario !== undefined) process.env.MOCK_AI_SCENARIO = scenario;
  if (durationMs !== undefined) {
    process.env.MOCK_AI_DURATION_MS = String(durationMs);
  }
  if (timeoutMs !== undefined) {
    process.env.AI_JOB_TIMEOUT_MS = String(timeoutMs);
  }
  if (provider !== undefined) process.env.AI_PITCHDECK_PROVIDER = provider;
}

export function clearMockEnv() {
  delete process.env.MOCK_AI_SCENARIO;
  delete process.env.MOCK_AI_DURATION_MS;
  delete process.env.AI_JOB_TIMEOUT_MS;
  delete process.env.AI_PITCHDECK_PROVIDER;
}
