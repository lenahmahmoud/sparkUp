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
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`Invalid environment variables: ${names.join(', ')}`);
}

export const env = Object.freeze({ ...parsed.data });
