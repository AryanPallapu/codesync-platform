import {
  eventChannel,
  runJobSchema,
  type RoomEvent,
  type Run,
  type RunStatus,
} from '@codesync/shared';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { Sandbox, SandboxResult } from './sandbox.ts';

type Outcome = Omit<SandboxResult, 'status'> & { status: RunStatus };

/** Takes a job from queued to finished, telling everyone in the room at each step. */
export class RunProcessor {
  constructor(
    private readonly sandbox: Sandbox,
    private readonly pool: pg.Pool,
    private readonly redis: Redis,
    private readonly log: Logger,
  ) {}

  async process(data: unknown): Promise<void> {
    const job = runJobSchema.parse(data);
    const log = this.log.child({ runId: job.runId, language: job.language });
    await this.update(job.runId, job.projectId, { status: 'running' });

    let outcome: Outcome;
    try {
      outcome = await this.sandbox.run(job);
    } catch (error) {
      // Our failure, not the program's. The detail goes to the log, not to users.
      log.error({ err: error }, 'sandbox failed');
      outcome = {
        status: 'error',
        exitCode: null,
        stdout: '',
        stderr: 'The code could not be run because of a problem on the server. Try again.',
        truncated: false,
        durationMs: 0,
      };
    }
    await this.update(job.runId, job.projectId, outcome);
    log.info({ status: outcome.status, durationMs: outcome.durationMs }, 'run finished');
  }

  private async update(
    runId: string,
    projectId: string,
    change: { status: RunStatus } & Partial<Outcome>,
  ): Promise<void> {
    const { rows } = await this.pool.query<Omit<Run, 'createdAt'> & { createdAt: Date }>(
      `update runs set
         status = $2,
         exit_code = $3,
         stdout = $4,
         stderr = $5,
         truncated = $6,
         duration_ms = $7
       where id = $1
       returning id, entry_path as "entryPath", language, status, exit_code as "exitCode",
         stdout, stderr, truncated, duration_ms as "durationMs", created_at as "createdAt",
         coalesce((select name from users where users.id = runs.user_id), 'Deleted account')
           as author`,
      [
        runId,
        change.status,
        change.exitCode ?? null,
        change.stdout ?? '',
        change.stderr ?? '',
        change.truncated ?? false,
        change.durationMs ?? null,
      ],
    );
    const row = rows[0];
    if (!row) return; // The project was deleted while the job was waiting.
    const event: RoomEvent = {
      type: 'run',
      run: { ...row, createdAt: row.createdAt.toISOString() },
    };
    await this.redis.publish(eventChannel(projectId), JSON.stringify(event));
  }
}
