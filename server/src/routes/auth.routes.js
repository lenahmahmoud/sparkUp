import { Router } from 'express';
import { AppError } from '../utils/AppError.js';
import { getSession } from '../controllers/session.controller.js';
import { login, logout } from '../controllers/login.controller.js';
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
  loginSchema,
  registerSchema,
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

router.use((req, res, next) =>
  next(new AppError(404, 'NOT_FOUND', 'Route not found'))
);

export default router;
