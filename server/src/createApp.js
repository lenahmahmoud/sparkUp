import helmet from 'helmet';
import express from 'express';
import cookieParser from 'cookie-parser';
import healthRoutes from './routes/health.routes.js';
import apiRoutes from './routes/index.js';
import { noStore } from './middlewares/noStore.js';
import { csrfGuard } from './middlewares/csrfGuard.js';
import { dbReady } from './middlewares/dbReady.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { AppError } from './utils/AppError.js';

const PROFILE_PATCH_PATH = '/api/startups/me/profile';
const defaultJsonParser = express.json({ limit: '10kb' });

export function createApp(app) {
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(noStore);
  app.use((req, res, next) => {
    // The profile PATCH route installs its own 100 KB parser.
    // Skip the global 10 KB parser for that exact path only.
    if (req.method === 'PATCH' && req.path === PROFILE_PATCH_PATH) {
      return next();
    }

    return defaultJsonParser(req, res, next);
  });
  app.use(cookieParser());

  app.use('/api/health', healthRoutes);
  app.use('/api', csrfGuard, dbReady, apiRoutes);

  app.use((req, res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));

  app.use(errorHandler);

  return app;
}
