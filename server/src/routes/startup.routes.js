import express, { Router } from 'express';
import {
  confirmProfileFields,
  getMyStartup,
  patchMyProfile,
  skipAi,
  startSetup,
  updateSetupStep,
} from '../controllers/startupOwner.controller.js';
import { requireRole } from '../middlewares/requireRole.js';
import { startupRateLimit } from '../middlewares/startupOwnerRateLimit.js';

const meRouter = Router();

// Role guard and rate limiting apply only to the owner routes.
// They must never be applied to the whole /startups router because public
// profiles are readable by investors, developers, and other entrepreneurs.
meRouter.use(requireRole('entrepreneur'));

meRouter.get('/', startupRateLimit('public-read'), getMyStartup);

meRouter.post(
  '/setup/start',
  startupRateLimit('profile-action'),
  startSetup
);

meRouter.put(
  '/setup/step',
  startupRateLimit('profile-action'),
  updateSetupStep
);

meRouter.post(
  '/setup/skip-ai',
  startupRateLimit('profile-action'),
  skipAi
);

meRouter.patch(
  '/profile',
  startupRateLimit('profile-patch'),
  express.json({ limit: '100kb' }),
  patchMyProfile
);

meRouter.post(
  '/profile/confirm',
  startupRateLimit('profile-patch'),
  confirmProfileFields
);

const router = Router();

// Owner router only, mounted before the public /:slug router.
router.use('/me', meRouter);

export default router;
