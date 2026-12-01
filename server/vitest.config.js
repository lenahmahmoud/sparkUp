import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 60000,
    setupFiles: ['tests/setup.js'],
    env: {
      NODE_ENV: 'test',
      EMAIL_TRANSPORT: 'memory',
      CLIENT_URL: 'http://localhost:5173',
      GOOGLE_CLIENT_ID: 'test-client-id',
      MONGODB_URI: 'mongodb://placeholder/sparkup',
    },
  },
});
