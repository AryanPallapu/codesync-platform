import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: [
        'apps/server/src/**',
        'apps/worker/src/**',
        'packages/shared/src/**',
        'apps/web/lib/**',
      ],
      // Process entry points, exercised by the end-to-end tests instead.
      exclude: ['apps/*/src/index.ts', '**/seed.ts', '**/migrate.ts'],
      thresholds: { statements: 75 },
      reporter: ['text', 'json-summary', 'html'],
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/*/test/**/*.test.ts', 'apps/web/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'server',
          include: ['apps/server/test/**/*.test.ts'],
          globalSetup: ['apps/server/test/global-setup.ts'],
          testTimeout: 20_000,
          fileParallelism: false,
        },
      },
      {
        test: {
          name: 'worker',
          globalSetup: ['apps/server/test/global-setup.ts'],
          include: ['apps/worker/test/**/*.test.ts'],
          testTimeout: 60_000,
        },
      },
    ],
  },
});
