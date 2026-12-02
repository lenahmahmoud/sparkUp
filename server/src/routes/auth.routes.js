import { Router } from 'express';
import { AppError } from '../utils/AppError.js';
import { getSession } from '../controllers/session.controller.js';
import {
  google,
  googleComplete,
  googleLink,
} from '../controllers/google.controller.js';
import { login, logout } from '../controllers/login.controller.js';
import {
  forgotPassword,
  resetPassword,
  validateResetToken,
} from '../controllers/passwordReset.controller.js';
import { register } from '../controllers/register.controller.js';
import {
  changeEmail,
  resendVerification,
  verifyEmail,
} from '../controllers/verification.controller.js';
import { requirePending } from '../middlewares/requirePending.js';
import { validate } from '../middlewares/validate.js';
import {
  changeEmailSchema,
  forgotSchema,
  googleCompleteSchema,
  googleLinkSchema,
  googleSchema,
  loginSchema,
  registerSchema,
  resetSchema,
  tokenSchema,
} from '../validators/auth.schemas.js';

const router = Router();

router.get('/session', getSession);
router.post('/register', validate(registerSchema), register);
router.post('/login', validate(loginSchema), login);
router.post('/logout', logout);
router.post('/verify-email', validate(tokenSchema), verifyEmail);
router.post('/resend-verification', requirePending, resendVerification);
router.post('/change-email', requirePending, validate(changeEmailSchema), changeEmail);
router.post('/forgot-password', validate(forgotSchema), forgotPassword);
router.post('/reset-password/validate', validate(tokenSchema), validateResetToken);
router.post('/reset-password', validate(resetSchema), resetPassword);
router.post('/google', validate(googleSchema), google);
router.post('/google/complete', validate(googleCompleteSchema), googleComplete);
router.post('/google/link', validate(googleLinkSchema), googleLink);

router.use((req, res, next) =>
  next(new AppError(404, 'NOT_FOUND', 'Route not found'))
);

export default router;
