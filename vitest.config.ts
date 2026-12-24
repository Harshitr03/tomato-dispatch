import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Test files share one database and one Redis and clear them between tests.
    fileParallelism: false,
    env: {
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgres://tomato:tomato@localhost:5433/tomato_test',
      TEST_REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6380/1',
      LOG_LEVEL: 'silent',
    },
  },
});
