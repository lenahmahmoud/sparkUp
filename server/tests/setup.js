import { afterAll, beforeAll, beforeEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mongo = await MongoMemoryServer.create();
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'sparkup-uploads-'));

process.env.MONGODB_URI = mongo.getUri('sparkup');
process.env.UPLOAD_DIR = uploadDir;

delete globalThis.__sparkupDb;

const { connectDB } = await import('../src/config/db.js');

beforeAll(async () => {
  await connectDB();
});

beforeEach(async () => {
  const { collections } = mongoose.connection;
  await Promise.all(
    Object.values(collections).map((collection) => collection.deleteMany({}))
  );
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  await rm(uploadDir, { recursive: true, force: true });
});
