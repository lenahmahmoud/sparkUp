import 'dotenv/config';
import { z } from 'zod';

const isOrigin = (value) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
};

const hasSparkupDatabase = (value) => {
  try {
    return new URL(value).pathname === '/sparkup';
  } catch {
    return false;
  }
};

const positiveInteger = z.coerce.number().int().positive();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    CLIENT_URL: z
      .string()
      .refine(isOrigin, {
        message: 'must be a valid origin without path, query, hash, or trailing slash',
      }),
    MONGODB_URI: z
      .string()
      .min(1)
      .startsWith('mongodb')
      .refine(hasSparkupDatabase, {
        message: 'must include the /sparkup database path',
      }),
    GOOGLE_CLIENT_ID: z.string().trim().min(1),
    EMAIL_TRANSPORT: z.enum(['smtp', 'memory']).default('smtp'),
    GMAIL_USER: z.string().min(1).optional(),
    GMAIL_APP_PASSWORD: z.string().length(16).optional(),
    UPLOAD_DIR: z.string().trim().min(1).default('./uploads'),
    AI_PITCHDECK_PROVIDER: z.enum(['mock', 'http']).default('mock'),
    AI_BASE_URL: z.string().trim().default(''),
    MOCK_AI_DURATION_MS: positiveInteger.default(12000),
    MOCK_AI_SCENARIO: z.enum(['normal', 'slow', 'fail', 'empty']).default('normal'),
    AI_JOB_TIMEOUT_MS: positiveInteger.default(120000),
    MATCHING_PROVIDER: z.enum(['mock']).default('mock'),
    DNS_VERIFY_MODE: z.enum(['real', 'mock']).default('real'),
  })
  .superRefine((value, ctx) => {
    if (value.EMAIL_TRANSPORT === 'memory' && value.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_TRANSPORT'],
        message: 'memory is only allowed when NODE_ENV=test',
      });
    }

    if (value.EMAIL_TRANSPORT === 'smtp') {
      if (!value.GMAIL_USER) {
        ctx.addIssue({
          code: 'custom',
          path: ['GMAIL_USER'],
          message: 'required when EMAIL_TRANSPORT=smtp',
        });
      }

      if (!value.GMAIL_APP_PASSWORD) {
        ctx.addIssue({
          code: 'custom',
          path: ['GMAIL_APP_PASSWORD'],
          message: 'required when EMAIL_TRANSPORT=smtp',
        });
      }
    }

    if (value.NODE_ENV === 'production') {
      if (value.AI_PITCHDECK_PROVIDER === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_PITCHDECK_PROVIDER'],
          message: 'mock is not allowed in production',
        });
      }

      if (value.MATCHING_PROVIDER === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['MATCHING_PROVIDER'],
          message: 'mock is not allowed in production',
        });
      }

      if (value.DNS_VERIFY_MODE === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['DNS_VERIFY_MODE'],
          message: 'mock is not allowed in production',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`Invalid environment variables: ${names.join(', ')}`);
}

const runtimeValue = (key) => process.env[key] ?? parsed.data[key];

const runtimePositiveInt = (key) => {
  const value = Number(runtimeValue(key));
  return Number.isInteger(value) && value > 0 ? value : parsed.data[key];
};

const runtimeEnum = (key, allowed) => {
  const value = runtimeValue(key);
  return allowed.includes(value) ? value : parsed.data[key];
};

export const env = Object.freeze({
  ...parsed.data,

  // Runtime getters: mock scenario/duration/timeout may change between
  // requests (tests switch them) without a restart. Values are still
  // validated at boot; these getters only re-read the current process.env.
  get AI_PITCHDECK_PROVIDER() {
    return runtimeEnum('AI_PITCHDECK_PROVIDER', ['mock', 'http']);
  },
  get MOCK_AI_SCENARIO() {
    return runtimeEnum('MOCK_AI_SCENARIO', ['normal', 'slow', 'fail', 'empty']);
  },
  get MOCK_AI_DURATION_MS() {
    return runtimePositiveInt('MOCK_AI_DURATION_MS');
  },
  get AI_JOB_TIMEOUT_MS() {
    return runtimePositiveInt('AI_JOB_TIMEOUT_MS');
  },
  get DNS_VERIFY_MODE() {
    return runtimeEnum('DNS_VERIFY_MODE', ['real', 'mock']);
  },
});
