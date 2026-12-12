import { Router } from 'express';
import { getPublicInvestor } from '../controllers/investorPublic.controller.js';
import { investorRateLimit } from '../middlewares/investorRateLimit.js';

const router = Router();

// Mounted at /investors (after /investors/me). No role guard: any
// authenticated user may view a published investor profile.
router.get('/:slug', investorRateLimit('investor-read'), getPublicInvestor);

export default router;
