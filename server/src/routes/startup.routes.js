import express, { Router } from 'express';
import {
  checkWebsiteVerification,
  confirmProfileFields,
  getConfirmation,
  getMyStartup,
  getPreview,
  patchMyProfile,
  publishStartup,
  skipAi,
  startSetup,
  startWebsiteVerification,
  updateSetupStep,
} from '../controllers/startupOwner.controller.js';
import {
  deleteDeck,
  deleteLogo,
  downloadDeck,
  getMyLogo,
  uploadDeck,
  uploadLogo,
} from '../controllers/startupFiles.controller.js';
import {
  applyAnalysis,
  cancelAnalysis,
  getCurrentAnalysis,
  startAnalysis,
} from '../controllers/startupAnalysis.controller.js';
import { requireRole } from '../middlewares/requireRole.js';
import { startupRateLimit } from '../middlewares/startupOwnerRateLimit.js';
import { uploadSingle } from '../middlewares/uploadSingle.js';

const DECK_MAX_BYTES = 25 * 1024 * 1024;
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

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

meRouter.post(
  '/analysis',
  startupRateLimit('analysis-start'),
  startAnalysis
);

meRouter.get(
  '/analysis/current',
  startupRateLimit('analysis-poll'),
  getCurrentAnalysis
);

meRouter.post(
  '/analysis/cancel',
  startupRateLimit('profile-action'),
  cancelAnalysis
);

meRouter.post(
  '/analysis/:jobId/apply',
  startupRateLimit('profile-action'),
  applyAnalysis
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

meRouter.post(
  '/website/verification/start',
  startupRateLimit('profile-action'),
  startWebsiteVerification
);

meRouter.post(
  '/website/verification/check',
  startupRateLimit('dns-check'),
  checkWebsiteVerification
);

meRouter.get('/preview', startupRateLimit('public-read'), getPreview);

meRouter.post('/publish', startupRateLimit('publish'), publishStartup);

meRouter.get(
  '/confirmation',
  startupRateLimit('public-read'),
  getConfirmation
);

meRouter.post(
  '/deck',
  startupRateLimit('deck-upload'),
  uploadSingle(DECK_MAX_BYTES),
  uploadDeck
);

meRouter.delete(
  '/deck',
  startupRateLimit('profile-action'),
  deleteDeck
);

meRouter.get(
  '/deck/file',
  startupRateLimit('public-read'),
  downloadDeck
);

meRouter.post(
  '/logo',
  startupRateLimit('logo-upload'),
  uploadSingle(LOGO_MAX_BYTES),
  uploadLogo
);

meRouter.delete(
  '/logo',
  startupRateLimit('profile-action'),
  deleteLogo
);

meRouter.get('/logo', startupRateLimit('public-read'), getMyLogo);

const router = Router();

// Owner router only, mounted before the public /:slug router.
router.use('/me', meRouter);

export default router;
