import { z } from 'zod';
import { AppError } from '../utils/AppError.js';
import { startupError } from '../utils/startupErrors.js';
import {
  FIELD_INDEX,
  AI_FIELD_KEYS,
  normalizeProfile,
  patchSchema,
  planPatch,
  crossFieldIssues,
  missingRequired,
  isFilled,
} from './fields.js';

export const WRITABLE_STEPS = Object.freeze(['upload', 'review', 'complete', 'preview']);

export const STEP_TRANSITIONS = Object.freeze({
  upload: Object.freeze(['review']),
  review: Object.freeze(['upload', 'complete']),
  complete: Object.freeze(['review', 'preview']),
  preview: Object.freeze(['complete', 'review']),
});

export const stepSchema = z
  .object({
    step: z.enum(WRITABLE_STEPS),
  })
  .strict();

export const confirmSchema = z
  .object({
    fields: z
      .array(z.string().min(1))
      .min(1)
      .max(30)
      .superRefine((keys, ctx) => {
        const seen = new Set();

        keys.forEach((key, index) => {
          if (seen.has(key)) {
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: 'Duplicate field',
            });
            return;
          }

          seen.add(key);

          if (!Object.hasOwn(FIELD_INDEX, key)) {
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: 'Unknown field',
            });
            return;
          }

          if (!FIELD_INDEX[key].ai) {
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: 'Field is not AI-trackable',
            });
          }
        });
      }),
  })
  .strict();

export function zodFieldErrors(error) {
  const fields = {};

  for (const issue of error.issues) {
    const field = issue.path.join('.') || 'body';
    if (!(field in fields)) fields[field] = issue.message;
  }

  return fields;
}

export function validationError(error) {
  return new AppError(422, 'VALIDATION_ERROR', 'Validation failed', {
    fields: zodFieldErrors(error),
  });
}

export function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});

  if (!result.success) {
    throw validationError(result.error);
  }

  return result.data;
}

export function requiredFieldErrors(missing) {
  return Object.fromEntries(
    missing.map((item) => [`${item.group}.${item.key}`, 'Required'])
  );
}

export function assertProfileReady(profile) {
  const missing = missingRequired(profile);

  if (missing.length > 0) {
    throw startupError('PROFILE_INCOMPLETE', undefined, {
      missing,
      fields: requiredFieldErrors(missing),
    });
  }

  const issues = crossFieldIssues(profile);

  if (issues.length > 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', {
      fields: Object.fromEntries(issues.map((issue) => [issue.key, issue.message])),
    });
  }
}

/** Apply a Mongo dotted path to a plain object. Arrays/objects are replaced whole. */
export function applyDotted(target, path, value) {
  const parts = path.split('.');
  let cursor = target;

  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    const next = cursor[part];

    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      cursor[part] = {};
    }

    cursor = cursor[part];
  }

  cursor[parts[parts.length - 1]] = structuredClone(value);
  return target;
}

/**
 * Validate a PATCH body against the latest document and build the dotted update.
 * Returns { set, touched, merged }. Throws AppError 422 on invalid input.
 */
export function planProfileUpdate(current, body) {
  const parsed = parseBody(patchSchema, body);
  const profile = normalizeProfile(current.profile ?? {});
  const { set, touched } = planPatch(parsed, profile);

  if (touched.length === 0) {
    return { set, touched, merged: profile };
  }

  const merged = structuredClone(profile);

  for (const [path, value] of Object.entries(set)) {
    if (path.startsWith('profile.')) {
      applyDotted(merged, path.slice('profile.'.length), value);
    }
  }

  const issues = crossFieldIssues(merged);

  if (issues.length > 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', {
      fields: Object.fromEntries(issues.map((issue) => [issue.key, issue.message])),
    });
  }

  if (current.status === 'published') {
    const missing = missingRequired(merged);

    if (missing.length > 0) {
      throw startupError('PROFILE_INCOMPLETE', undefined, {
        missing,
        fields: requiredFieldErrors(missing),
      });
    }
  }

  return { set, touched, merged };
}

/** Build the confirmation update, or return null when every key is already confirmed. */
export function planConfirm(current, keys) {
  const profile = normalizeProfile(current.profile ?? {});
  const meta = current.fieldMeta ?? {};
  const emptyFields = {};

  for (const key of keys) {
    if (!isFilled(profile[FIELD_INDEX[key].group][key])) {
      emptyFields[key] = 'Field is empty';
    }
  }

  if (Object.keys(emptyFields).length > 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Validation failed', {
      fields: emptyFields,
    });
  }

  const set = {};

  for (const key of keys) {
    const previous = meta[key];
    if (previous?.state === 'confirmed') continue;

    set[`fieldMeta.${key}`] = {
      state: 'confirmed',
      source: 'user',
      note: null,
      sourceRef: previous?.sourceRef ?? null,
    };
  }

  return Object.keys(set).length > 0 ? set : null;
}
