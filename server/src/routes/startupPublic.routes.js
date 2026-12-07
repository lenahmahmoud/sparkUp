import { Router } from 'express';
import {
  getPublicStartup,
  getPublicStartupLogo,
} from '../controllers/startup.controller.js';
import { startupRateLimit } from '../middlewares/startupOwnerRateLimit.js';

const router = Router();

// Public reads are open to any verified logged-in user. The limiter keys on the
// authenticated viewer so a single account cannot scrape every profile.
router.get('/:slug/logo', startupRateLimit('public-read'), getPublicStartupLogo);
router.get('/:slug', startupRateLimit('public-read'), getPublicStartup);

export default router;
