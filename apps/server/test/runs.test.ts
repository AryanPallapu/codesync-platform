import { eventChannel, RUN_QUEUE, type Run, type RunJob } from '@codesync/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { Person, REDIS_URL, startApp, until } from './helpers.ts';

let app: App;
let redis: Redis;
let queue: Queue<RunJob>;

beforeAll(async () => {
  app = await startApp();
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue(RUN_QUEUE, { connection: redis });
});
beforeEach(() => queue.obliterate({ force: true }));
afterAll(async () => {
  await queue.close();
  redis.disconnect();
  await app.http.close();
});

it('queues the live text of every file and tells the room', async () => {
  const person = await Person.register(app, 'Runner');
  const project = await person.createProject();
  const main = await person.createFile(project.id, 'main.py');
  await person.createFile(project.id, 'util.py');
  const { doc, events, client } = await person.join(project.id);
  doc.getText(main.id).insert(0, 'print(1)');
  await new Promise((resolve) => setTimeout(resolve, 50));

  const url = `/api/projects/${project.id}/runs`;
  const reply = await person.call<Run>('POST', url, { fileId: main.id, stdin: 'in' });
  expect(reply.status).toBe(202);
  expect(reply.body).toMatchObject({ status: 'queued', language: 'python', author: 'Runner' });

  const [job] = await queue.getJobs(['waiting']);
  expect(job?.data).toMatchObject({
    runId: reply.body.id,
    entryPath: 'main.py',
    stdin: 'in',
    files: [
      { path: 'main.py', content: 'print(1)' },
      { path: 'util.py', content: '' },
    ],
  });
  await until(() => events.some((e) => e.type === 'run' && e.run.status === 'queued'));

  // What a worker publishes reaches everyone in the room.
  const finished: Run = { ...reply.body, status: 'succeeded', stdout: '1\n' };
  await redis.publish(eventChannel(project.id), JSON.stringify({ type: 'run', run: finished }));
  await until(() => events.some((e) => e.type === 'run' && e.run.stdout === '1\n'));
  expect((await person.call<Run[]>('GET', url)).body).toHaveLength(1);
  client.destroy();
});

it('refuses files that cannot be run, and more than two runs at once', async () => {
  const person = await Person.register(app);
  const project = await person.createProject();
  const url = `/api/projects/${project.id}/runs`;
  const notes = await person.createFile(project.id, 'notes.md');
  expect((await person.call('POST', url, { fileId: notes.id })).status).toBe(400);

  const main = await person.createFile(project.id, 'main.js');
  const statuses = [];
  for (let i = 0; i < 3; i += 1) {
    statuses.push((await person.call('POST', url, { fileId: main.id })).status);
  }
  expect(statuses).toEqual([202, 202, 429]);
});
