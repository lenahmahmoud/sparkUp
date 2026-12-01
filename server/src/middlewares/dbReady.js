import { connectDB } from '../config/db.js';
import { AppError } from '../utils/AppError.js';

export async function dbReady(req, res, next) {
  try {
    await connectDB();
    return next();
  } catch (error) {
    console.error(`[db] ${error?.name ?? 'Error'} while connecting or creating indexes`);
    return next(
      new AppError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable')
    );
  }
}
