import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** The only origin allowed to make state-changing requests or open sockets. */
  WEB_ORIGIN: z.url(),
  /**
   * Reverse proxies in front of the server. Forwarded client addresses are believed only
   * for that many hops; trusting more would let anyone dodge the rate limits.
   */
  TRUSTED_PROXIES: z.coerce.number().int().min(0).default(0),
  /** Turn off where there is no worker, such as on a host without Docker. */
  CODE_EXECUTION: z.enum(['on', 'off']).default('on'),
  /** Let visitors in without an account, each with an example project. For public demos. */
  GUEST_ACCOUNTS: z.enum(['on', 'off']).default('off'),
  LOG_LEVEL: z.string().default('info'),
  /** Overridden by tests, which use a local stand-in. */
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  REQUESTS_PER_MINUTE: z.coerce.number().default(600),
  RUNS_PER_MINUTE: z.coerce.number().default(20),
  AUTH_ATTEMPTS_PER_MINUTE: z.coerce.number().default(10),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
