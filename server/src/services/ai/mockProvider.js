import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { now } from '../../utils/clock.js';
import { buildMockResult } from './mockResult.js';
import { mockState } from './mockTimeline.js';

export async function submit() {
  return { providerJobId: `mock-${randomUUID()}` };
}

export async function poll({ job }) {
  // Read scenario/duration at poll time (env getters), never at boot.
  const scenario = env.MOCK_AI_SCENARIO;
  const state = mockState({
    startedAt: job.startedAt,
    now: now(),
    durationMs: env.MOCK_AI_DURATION_MS,
    scenario,
    timeoutMs: env.AI_JOB_TIMEOUT_MS,
  });

  if (state.status === 'completed') {
    return {
      ...state,
      result: buildMockResult({
        scenario,
        slideCount: job.deckPageCount,
      }),
    };
  }

  return state;
}

export async function cancel() {
  // Stateless mock: nothing to cancel.
}
