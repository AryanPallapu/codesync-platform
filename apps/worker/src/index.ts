import { RUN_QUEUE } from '@codesync/shared';
import { Worker } from 'bullmq';
import Docker from 'dockerode';
import { Redis } from 'ioredis';
import pg from 'pg';
import { pino } from 'pino';
import { loadConfig } from './config.ts';
import { RunProcessor } from './processor.ts';
import { Sandbox } from './sandbox.ts';

const SWEEP_INTERVAL_MS = 60_000;

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 5 });
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
pool.on('error', (error) => log.error({ err: error }, 'postgres'));
redis.on('error', (error) => log.error({ err: error }, 'redis'));

const sandbox = new Sandbox(new Docker(), {
  timeoutMs: config.SANDBOX_TIMEOUT_MS,
  memoryMb: config.SANDBOX_MEMORY_MB,
  runtime: config.SANDBOX_RUNTIME,
});
await sandbox.prepare();

const processor = new RunProcessor(sandbox, pool, redis, log);
const worker = new Worker(RUN_QUEUE, (job) => processor.process(job.data), {
  connection: redis.duplicate(),
  concurrency: config.WORKER_CONCURRENCY,
});
worker.on('error', (error) => log.error({ err: error }, 'worker'));
worker.on('failed', (job, error) => log.error({ err: error, runId: job?.id }, 'job failed'));

const sweep = () =>
  sandbox.sweep().then(
    (removed) => removed > 0 && log.warn({ removed }, 'removed stale sandboxes'),
    (error: unknown) => log.error({ err: error }, 'sweep failed'),
  );
await sweep();
const sweeper = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
log.info({ concurrency: config.WORKER_CONCURRENCY }, 'worker ready');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(sweeper);
    // Lets runs in progress finish first.
    worker
      .close()
      .then(() => Promise.all([pool.end(), redis.quit()]))
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  });
}
