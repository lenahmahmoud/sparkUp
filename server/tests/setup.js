import { afterAll, beforeAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mongo = await MongoMemoryServer.create();

process.env.MONGODB_URI = mongo.getUri('sparkup');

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
});
