import { AI_STAGE_DEFS } from '../../startup/constants.js';

const asMs = (value) => {
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Pure stage list for a progress percentage. Always four stages, in order. */
export function stagesForProgress(progress) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  const count = AI_STAGE_DEFS.length;

  return AI_STAGE_DEFS.map((definition, index) => {
    const low = (index * 100) / count;
    const high = ((index + 1) * 100) / count;
    const status =
      clamped >= high ? 'done' : clamped >= low ? 'active' : 'pending';

    return {
      key: definition.key,
      label: definition.label,
      status: clamped >= 100 ? 'done' : status,
    };
  });
}

/**
 * Pure: state of a mock job from elapsed time. No timers, serverless-safe.
 * The timeout check comes first, exactly as specified.
 */
export function mockState({
  startedAt,
  now,
  durationMs,
  scenario,
  timeoutMs,
}) {
  const elapsed = Math.max(0, asMs(now) - asMs(startedAt));
  const base = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1;
  const duration = scenario === 'slow' ? base * 4 : base;
  const timeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Infinity;

  if (elapsed >= timeout) {
    const progress = Math.min(99, Math.floor((elapsed / duration) * 100));
    return {
      status: 'failed',
      progress,
      stages: stagesForProgress(progress),
      error: { code: 'AI_TIMEOUT', message: 'Analysis timed out' },
    };
  }

  if (scenario === 'fail' && elapsed >= duration * 0.5) {
    return {
      status: 'failed',
      progress: 50,
      stages: stagesForProgress(50),
      error: { code: 'AI_SERVICE_UNAVAILABLE', message: 'Mock failure' },
    };
  }

  if (elapsed >= duration) {
    return {
      status: 'completed',
      progress: 100,
      stages: stagesForProgress(100),
    };
  }

  const progress = Math.min(99, Math.floor((elapsed / duration) * 100));

  return {
    status: elapsed === 0 ? 'queued' : 'processing',
    progress,
    stages: stagesForProgress(progress),
  };
}
