import { Router } from 'express';
import {
  getPublicStartup,
  getPublicStartupLogo,
} from '../controllers/startup.controller.js';

const router = Router();

router.get('/:slug/logo', getPublicStartupLogo);
router.get('/:slug', getPublicStartup);

export default router;
