import {
  MAX_PROJECT_CHARS,
  RUN_QUEUE,
  runnableLanguage,
  type Run,
  type RunJob,
  type User,
} from '@codesync/shared';
import type { Queue } from 'bullmq';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { Hub } from '../collab/hub.ts';
import type { Db } from '../db/client.ts';
import { runs, users } from '../db/schema.ts';
import { badRequest, HttpError, notFound } from '../lib/errors.ts';
import type { ProjectService } from '../projects/service.ts';

const RUNS_SHOWN = 20;
const MAX_ACTIVE_PER_USER = 2;

export class RunService {
  constructor(
    private readonly db: Db,
    private readonly queue: Queue<RunJob>,
    private readonly projects: ProjectService,
    private readonly hub: Hub,
  ) {}

  async start(projectId: string, user: User, fileId: string, stdin: string): Promise<Run> {
    const file = (await this.projects.files(projectId)).find((f) => f.id === fileId);
    if (!file) throw notFound('File');
    const language = runnableLanguage(file.path);
    if (!language) throw badRequest('Only .py, .js and .java files can be run');

    const [active] = await this.db
      .select({ n: count() })
      .from(runs)
      .where(and(eq(runs.userId, user.id), inArray(runs.status, ['queued', 'running'])));
    if ((active?.n ?? 0) >= MAX_ACTIVE_PER_USER) {
      throw new HttpError(429, 'Wait for your current runs to finish');
    }

    const files = await this.projects.contents(projectId);
    if (files.reduce((sum, f) => sum + f.content.length, 0) > MAX_PROJECT_CHARS) {
      throw badRequest('This project is too large to run');
    }

    const [row] = await this.db
      .insert(runs)
      .values({ projectId, userId: user.id, language, entryPath: file.path })
      .returning();
    const run = toRun(row!, user.name);
    await this.hub.emit(projectId, { type: 'run', run });
    try {
      const job = { runId: run.id, projectId, language, entryPath: file.path, stdin, files };
      await this.queue.add(RUN_QUEUE, job, { jobId: run.id });
    } catch (error) {
      // Without this the row would stay "queued" and count against the user's limit.
      await this.db.update(runs).set({ status: 'error' }).where(eq(runs.id, run.id));
      throw error;
    }
    return run;
  }

  async recent(projectId: string): Promise<Run[]> {
    const rows = await this.db
      .select({ run: runs, author: users.name })
      .from(runs)
      .leftJoin(users, eq(users.id, runs.userId))
      .where(eq(runs.projectId, projectId))
      .orderBy(desc(runs.createdAt))
      .limit(RUNS_SHOWN);
    return rows.map(({ run, author }) => toRun(run, author ?? 'Deleted account'));
  }
}

function toRun(row: typeof runs.$inferSelect, author: string): Run {
  const { id, entryPath, language, status, exitCode, stdout, stderr, truncated, durationMs } = row;
  return {
    id,
    entryPath,
    language,
    author,
    status,
    exitCode,
    stdout,
    stderr,
    truncated,
    durationMs,
    createdAt: row.createdAt.toISOString(),
  };
}
