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
      UPLOAD_DIR: './uploads',
      AI_PITCHDECK_PROVIDER: 'mock',
      AI_BASE_URL: '',
      MOCK_AI_DURATION_MS: '12000',
      MOCK_AI_SCENARIO: 'normal',
      AI_JOB_TIMEOUT_MS: '120000',
      MATCHING_PROVIDER: 'mock',
      DNS_VERIFY_MODE: 'mock',
    },
  },
});
