import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['src/tests/globalSetup.ts'],
    // Integration tests against real Mongo and Redis, files in parallel, and
    // password hashing in many setups: under full load a hook can pass 10 s.
    hookTimeout: 30_000,
    testTimeout: 15_000,
  },
});
