import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/db/migrate.ts', 'src/db/seed.ts'],
  format: 'esm',
  target: 'node22',
  clean: true,
  sourcemap: true,
  // The shared package is TypeScript source, so it has to be bundled.
  noExternal: ['@codesync/shared'],
});
