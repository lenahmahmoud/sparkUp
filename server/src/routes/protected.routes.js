import { Router } from 'express';
import { getMe } from '../controllers/me.controller.js';
import { requireAuth } from '../middlewares/requireAuth.js';

const router = Router();

router.use(requireAuth);

// Deny by default: mount every new feature router inside this router.
// Hiding pages in React is not security.
router.get('/me', getMe);

export default router;
