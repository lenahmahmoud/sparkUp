import { Router } from 'express';
import {
  addInvestment,
  deleteInvestment,
  getMyConfirmation,
  getMyInsights,
  getMyInvestor,
  getMyPreview,
  patchMyProfile,
  patchMyVisibility,
  publishMe,
  startSetup,
  updateInvestment,
  updateSetupStep,
} from '../controllers/investorOwner.controller.js';
import { requireRole } from '../middlewares/requireRole.js';
import { investorRateLimit } from '../middlewares/investorRateLimit.js';

const router = Router();

// Mounted at /investors/me (see protected.routes.js).
// Role guard applies only to owner (/me) routes on this router.
router.use(requireRole('investor'));

router.get('/', investorRateLimit('investor-read'), getMyInvestor);
router.post('/setup/start', investorRateLimit('investor-action'), startSetup);
router.put('/setup/step', investorRateLimit('investor-action'), updateSetupStep);
router.patch('/profile', investorRateLimit('investor-patch'), patchMyProfile);
router.get('/insights', investorRateLimit('investor-read'), getMyInsights);
router.get('/preview', investorRateLimit('investor-read'), getMyPreview);
router.post('/publish', investorRateLimit('investor-publish'), publishMe);
router.get('/confirmation', investorRateLimit('investor-read'), getMyConfirmation);
router.patch('/visibility', investorRateLimit('investor-action'), patchMyVisibility);
router.post('/investments', investorRateLimit('investor-action'), addInvestment);
router.put('/investments/:investmentId', investorRateLimit('investor-action'), updateInvestment);
router.delete('/investments/:investmentId', investorRateLimit('investor-action'), deleteInvestment);

export default router;
