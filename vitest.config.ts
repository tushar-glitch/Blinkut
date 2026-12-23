import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./packages/service-kit/src/vitest-global-setup.ts'],
    hookTimeout: 120_000,
  },
});
