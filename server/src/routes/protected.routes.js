import { Router } from 'express';
import { getMe } from '../controllers/me.controller.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import startupRoutes from './startup.routes.js';
import startupPublicRoutes from './startupPublic.routes.js';
import investorRoutes from './investor.routes.js';
import investorPublicRoutes from './investorPublic.routes.js';

const router = Router();

router.use(requireAuth);

// Deny by default: mount every new feature router inside this router.
// Hiding pages in React is not security.
router.get('/me', getMe);

// Owner routes first so "me" is never interpreted as a public slug.
router.use('/startups', startupRoutes);
router.use('/startups', startupPublicRoutes);

// Investor owner routes first so "me" is never interpreted as a public slug.
router.use('/investors/me', investorRoutes);
router.use('/investors', investorPublicRoutes);

export default router;
