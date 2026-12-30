import { randomUUID } from 'node:crypto';
import { eventChannel, type RoomEvent, type RunJob } from '@codesync/shared';
import { Redis } from 'ioredis';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { RunProcessor } from '../src/processor.ts';
import type { Sandbox, SandboxResult } from '../src/sandbox.ts';
import { DATABASE_URL, REDIS_URL } from '../../server/test/helpers.ts';

let pool: pg.Pool;
let redis: Redis;
let subscriber: Redis;
let job: RunJob;
let events: RoomEvent[];

const processor = (run: () => Promise<SandboxResult>) =>
  new RunProcessor({ run } as unknown as Sandbox, pool, redis, pino({ level: 'silent' }));

beforeAll(() => {
  pool = new pg.Pool({ connectionString: DATABASE_URL });
  redis = new Redis(REDIS_URL);
  subscriber = new Redis(REDIS_URL);
  subscriber.on('message', (_channel, message) => events.push(JSON.parse(message) as RoomEvent));
});
afterAll(async () => {
  redis.disconnect();
  subscriber.disconnect();
  await pool.end();
});
beforeEach(async () => {
  events = [];
  const [projectId, runId] = [randomUUID(), randomUUID()];
  await pool.query('insert into projects (id, name) values ($1, $2)', [projectId, 'P']);
  await pool.query(
    `insert into runs (id, project_id, language, entry_path) values ($1, $2, 'python', 'main.py')`,
    [runId, projectId],
  );
  job = { runId, projectId, language: 'python', entryPath: 'main.py', stdin: '', files: [] };
  await subscriber.subscribe(eventChannel(projectId));
});

const statuses = () => events.map((e) => (e.type === 'run' ? e.run.status : e.type));

it('stores the result and announces each step', async () => {
  const result: SandboxResult = {
    status: 'failed',
    exitCode: 3,
    stdout: 'out',
    stderr: 'err',
    truncated: true,
    durationMs: 12,
  };
  await processor(async () => result).process(job);
  await vi.waitFor(() => expect(statuses()).toEqual(['running', 'failed']));
  expect(events[1]).toMatchObject({ run: { ...result, author: 'Deleted account' } });
  const { rows } = await pool.query('select status, exit_code from runs where id = $1', [
    job.runId,
  ]);
  expect(rows).toEqual([{ status: 'failed', exit_code: 3 }]);
});

it('does not leave a run hanging, or leak details, when the sandbox itself breaks', async () => {
  const broken = processor(() => Promise.reject(new Error('connect /var/run/docker.sock')));
  await broken.process(job);
  await vi.waitFor(() => expect(statuses()).toEqual(['running', 'error']));
  expect(JSON.stringify(events)).not.toContain('docker.sock');
});

it('copes with the project being deleted while the job waited', async () => {
  await pool.query('delete from projects where id = $1', [job.projectId]);
  await expect(
    processor(async () => ({
      status: 'succeeded',
      exitCode: 0,
      stdout: '',
      stderr: '',
      truncated: false,
      durationMs: 1,
    })).process(job),
  ).resolves.toBeUndefined();
  expect(events).toEqual([]);
});

it('refuses a job that does not match the contract', async () => {
  const run = vi.fn();
  await expect(processor(run).process({ ...job, entryPath: '../escape' })).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
