import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  transpilePackages: ['@codesync/shared', '@codesync/client'],
  poweredByHeader: false,
  // Development only: behind the gateway, /api never reaches Next.js.
  rewrites: async () => [
    { source: '/api/:path*', destination: 'http://localhost:4000/api/:path*' },
  ],
};

export default config;
