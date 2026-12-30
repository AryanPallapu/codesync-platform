import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.string().default('info'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  /** Set to "runsc" where gVisor is installed, for a stronger boundary than plain Docker. */
  SANDBOX_RUNTIME: z.string().optional(),
  SANDBOX_TIMEOUT_MS: z.coerce.number().default(10_000),
  SANDBOX_MEMORY_MB: z.coerce.number().default(256),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
