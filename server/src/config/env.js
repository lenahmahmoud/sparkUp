import 'dotenv/config';
import { z } from 'zod';

const isOrigin = (value) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
};

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().min(1).max(65535),
  CLIENT_URL: z
    .string()
    .refine(isOrigin, {
      message: 'must be a valid origin without path, query, hash, or trailing slash',
    }),
  MONGODB_URI: z.string().min(1).startsWith('mongodb'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`Invalid environment variables: ${names.join(', ')}`);
}

export const env = Object.freeze({ ...parsed.data });
