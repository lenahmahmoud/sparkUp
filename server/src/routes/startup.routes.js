import { Router } from 'express';
import express from 'express';
import {
  getMyStartup,
  patchMyProfile,
} from '../controllers/startup.controller.js';
import { requireRole } from '../middlewares/requireRole.js';
import { startupOwnerRateLimit } from '../middlewares/startupOwnerRateLimit.js';

const meRouter = Router();

// Role guard and rate limiting apply only to the owner routes.
// They must never be applied to the whole /startups router because public
// profiles are readable by investors, developers, and other entrepreneurs.
meRouter.use(requireRole('entrepreneur'));
meRouter.use(startupOwnerRateLimit);

meRouter.get('/', getMyStartup);
meRouter.patch(
  '/profile',
  express.json({ limit: '100kb' }),
  patchMyProfile
);

const router = Router();

// Owner router only, mounted before the public /:slug router.
router.use('/me', meRouter);

export default router;
