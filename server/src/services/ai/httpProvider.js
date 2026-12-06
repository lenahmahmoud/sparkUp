import { AppError } from '../../utils/AppError.js';

const unavailable = () =>
  new AppError(
    503,
    'AI_SERVICE_UNAVAILABLE',
    'AI service is not configured'
  );

export async function submit() {
  throw unavailable();
}

export async function poll() {
  throw unavailable();
}

export async function cancel() {
  throw unavailable();
}
