import { z } from 'zod';

const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[a-z]/, 'Password must contain a lowercase letter')
  .regex(/[A-Z]/, 'Password must contain an uppercase letter')
  .regex(/[0-9]/, 'Password must contain a digit');

const loginPasswordSchema = z
  .string()
  .min(1, 'Password is required')
  .max(128, 'Password must be at most 128 characters');

const roleSchema = z.enum(['entrepreneur', 'technical', 'investor']);

const acceptTermsSchema = z.literal(true);

const oneTimeTokenSchema = z
  .string()
  .min(20, 'Token must be at least 20 characters')
  .max(200, 'Token must be at most 200 characters');

export const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(80, 'Full name must be at most 80 characters'),
  email: emailSchema,
  password: passwordSchema,
  role: roleSchema,
  acceptTerms: acceptTermsSchema,
});

export const tokenSchema = z.object({
  token: oneTimeTokenSchema,
});

export const forgotSchema = z.object({
  email: emailSchema,
});

export const resetSchema = z
  .object({
    token: oneTimeTokenSchema,
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.confirmPassword === value.password, {
    message: "Passwords don't match. Please check again.",
    path: ['confirmPassword'],
  });

export const changeEmailSchema = z.object({
  email: emailSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: loginPasswordSchema,
  rememberMe: z.boolean().default(false),
});

export const googleSchema = z.object({
  credential: z
    .string()
    .min(1, 'Credential is required')
    .max(5000, 'Credential must be at most 5000 characters'),
  rememberMe: z.boolean().default(false),
});

export const googleCompleteSchema = z.object({
  signupToken: oneTimeTokenSchema,
  role: roleSchema,
  acceptTerms: acceptTermsSchema,
  rememberMe: z.boolean().default(false),
});

export const googleLinkSchema = z.object({
  linkToken: oneTimeTokenSchema,
  password: loginPasswordSchema,
  rememberMe: z.boolean().default(false),
});
