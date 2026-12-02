import { Router } from 'express';
import authRoutes from './auth.routes.js';
import { loadSession } from '../middlewares/loadSession.js';

const router = Router();

router.use(loadSession);
router.use('/auth', authRoutes);

export default router;
