import { Router } from 'express';
import authRoutes from './auth.routes.js';
import protectedRoutes from './protected.routes.js';
import { loadSession } from '../middlewares/loadSession.js';

const router = Router();

router.use(loadSession);
router.use('/auth', authRoutes);
router.use(protectedRoutes);

export default router;
