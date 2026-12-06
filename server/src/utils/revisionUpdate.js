import Startup from '../models/Startup.js';
import { startupError } from './startupErrors.js';

const MAX_ATTEMPTS = 3;

// Additive no-op signal. Existing callers keep returning update objects, so their
// behavior is unchanged. New callers can return NO_UPDATE to ask for a read-only
// result when validation shows there is nothing to write.
export const NO_UPDATE = Symbol('NO_UPDATE');

function normalizeUpdate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('buildFn must return an update object');
  }

  const keys = Object.keys(input);
  const hasOperators = keys.some((key) => key.startsWith('$'));

  if (!hasOperators) {
    return { $set: { ...input } };
  }

  const update = { ...input };
  const plain = {};

  for (const key of keys) {
    if (!key.startsWith('$')) {
      plain[key] = update[key];
      delete update[key];
    }
  }

  if (Object.keys(plain).length > 0) {
    update.$set = { ...(update.$set ?? {}), ...plain };
  }

  return update;
}

export async function updateWithRevision(startupId, loadFn, buildFn) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const current = await loadFn(startupId);

    if (!current) {
      throw startupError('STARTUP_NOT_FOUND');
    }

    const revision = current.revision ?? 0;
    const built = await buildFn(current);

    if (built === NO_UPDATE) {
      return current;
    }

    const update = normalizeUpdate(built);

    if (
      update.$set?.revision !== undefined ||
      update.$inc?.revision !== undefined ||
      update.$unset?.revision !== undefined
    ) {
      throw new Error('buildFn must not modify revision');
    }

    update.$inc = { ...(update.$inc ?? {}), revision: 1 };

    const updated = await Startup.findOneAndUpdate(
      { _id: startupId, revision },
      update,
      { returnDocument: 'after', runValidators: true }
    );

    if (updated) {
      return updated;
    }
  }

  throw startupError('STARTUP_CONFLICT');
}
