import mongoose from 'mongoose';
import dns from "node:dns"; dns.setServers(["8.8.8.8", "1.1.1.1"]);
import { env } from './env.js';
import User from '../models/User.js';
import Session from '../models/Session.js';
import AuthToken from '../models/AuthToken.js';
import RateLimit from '../models/RateLimit.js';
import Startup from '../models/Startup.js';
import AnalysisJob from '../models/AnalysisJob.js';
import Investor from '../models/Investor.model.js';

const MODELS = [User, Session, AuthToken, RateLimit, Startup, AnalysisJob, Investor];

export function connectDB() {
  if (globalThis.__sparkupDb) return globalThis.__sparkupDb;

  const attempt = mongoose
    .connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000,
      bufferCommands: false,
      autoIndex: false,
      maxIdleTimeMS: 5000,
    })
    .then(() => Promise.all(MODELS.map((Model) => Model.createIndexes())))
    .then(() => undefined);

  const guarded = attempt.catch((error) => {
    if (globalThis.__sparkupDb === guarded) {
      delete globalThis.__sparkupDb;
    }
    throw error;
  });

  globalThis.__sparkupDb = guarded;

  return guarded;
}
