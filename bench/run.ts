/**
 * Load-tests a running stack through its public address; writes reports/benchmark.json.
 *
 *   npm run bench
 *
 * The stack must be started with raised limits: see "Benchmarks" in the README.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { RoomClient } from '@codesync/client';
import type { Language, Project, ProjectFile, Run } from '@codesync/shared';
import { WebSocket } from 'ws';
import * as Y from 'yjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const ROOM_SIZE = 5;
const KEYS_PER_SECOND = 4;
const STAGE_SECONDS = 15;
const STAGES = (process.env.STAGES ?? '50,100,250,500,1000').split(',').map(Number);
/** Beyond this, collaborators start to notice the delay. */
const TARGET_P95_MS = 100;

let cookie = '';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function api<T>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { origin: BASE, cookie, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  cookie ||= response.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  return (await response.json()) as T;
}

function summarise(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) =>
    round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? NaN);
  return { samples: sorted.length, p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99) };
}
const round = (value: number) => Math.round(value * 10) / 10;

async function createRoom(): Promise<{ projectId: string; fileId: string }> {
  const project = await api<Project>('POST', '/projects', { name: 'Benchmark' });
  const file = await api<ProjectFile>('POST', `/projects/${project.id}/files`, { path: 'main.py' });
  return { projectId: project.id, fileId: file.id };
}

interface Participant {
  client: RoomClient;
  text: Y.Text;
}

function join(room: { projectId: string; fileId: string }, onLatency: (ms: number) => void) {
  const doc = new Y.Doc();
  const text = doc.getText(room.fileId);
  // Each edit carries the time it was typed. Everyone runs in this process, so it is one clock.
  text.observe((event) => {
    if (event.transaction.local) return;
    for (const { insert } of event.delta) {
      if (typeof insert !== 'string') continue;
      for (const sent of insert.split('|').filter(Boolean)) {
        onLatency(performance.now() - Number(sent));
      }
    }
  });
  const client = new RoomClient({
    url: `${BASE.replace(/^http/, 'ws')}/ws/projects/${room.projectId}`,
    doc,
    open: (url) => new WebSocket(url, { origin: BASE, headers: { cookie } }) as never,
  });
  return { client, text };
}

/** Rooms of five where one person types steadily and the rest receive every keystroke. */
async function syncStage(connections: number) {
  const rooms: { projectId: string; fileId: string }[] = [];
  for (let i = 0; i < connections / ROOM_SIZE; i += 1) rooms.push(await createRoom());

  let measuring = false;
  let latencies: number[] = [];
  const participants: Participant[][] = [];
  for (const room of rooms) {
    participants.push(
      Array.from({ length: ROOM_SIZE }, () => join(room, (ms) => measuring && latencies.push(ms))),
    );
    await sleep(10);
  }
  const everyone = participants.flat();
  const deadline = Date.now() + 30_000;
  while (everyone.some(({ client }) => client.status !== 'synced')) {
    if (Date.now() > deadline) break;
    await sleep(50);
  }
  const connected = everyone.filter(({ client }) => client.status === 'synced').length;

  let typed = 0;
  const timers: NodeJS.Timeout[] = [];
  for (const [writer] of participants) {
    // Staggered, so that rooms do not all type in the same instant.
    await sleep(1000 / KEYS_PER_SECOND / rooms.length);
    timers.push(
      setInterval(() => {
        if (measuring) typed += 1;
        writer!.text.insert(0, `${performance.now()}|`);
      }, 1000 / KEYS_PER_SECOND),
    );
  }
  await sleep(2000);
  measuring = true;
  await sleep(STAGE_SECONDS * 1000);
  timers.forEach(clearInterval);
  await sleep(1500);
  measuring = false;

  const expected = typed * (ROOM_SIZE - 1);
  everyone.forEach(({ client }) => client.destroy());
  await sleep(1500);
  const result = {
    connections,
    connected,
    rooms: rooms.length,
    editsPerSecond: round(typed / STAGE_SECONDS),
    deliveriesPerSecond: round(latencies.length / STAGE_SECONDS),
    delivered: round((100 * Math.min(latencies.length, expected)) / expected),
    ...summarise(latencies),
  };
  latencies = [];
  return result;
}

async function apiLatency(method: string, path: string, workers: number, requests: number) {
  const samples: number[] = [];
  let left = requests;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (left-- > 0) {
        const sent = performance.now();
        await api(method, path);
        samples.push(performance.now() - sent);
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  return { workers, requestsPerSecond: round(requests / seconds), ...summarise(samples) };
}

const PROGRAMS: Record<Language, { path: string; content: string }> = {
  python: { path: 'main.py', content: 'print("ok")' },
  javascript: { path: 'main.js', content: 'console.log("ok")' },
  java: {
    path: 'Main.java',
    content: 'class Main { public static void main(String[] a) { System.out.println("ok"); } }',
  },
};

/** From pressing Run until the result has reached the room. */
async function execution(language: Language, repeats: number) {
  const { path, content } = PROGRAMS[language];
  const project = await api<Project>('POST', '/projects', { name: 'Benchmark' });
  const file = await api<ProjectFile>('POST', `/projects/${project.id}/files`, { path });
  const doc = new Y.Doc();
  let finished: ((run: Run) => void) | null = null;
  const client = new RoomClient({
    url: `${BASE.replace(/^http/, 'ws')}/ws/projects/${project.id}`,
    doc,
    open: (url) => new WebSocket(url, { origin: BASE, headers: { cookie } }) as never,
    onEvent: (event) => {
      if (event.type === 'run' && !['queued', 'running'].includes(event.run.status)) {
        finished?.(event.run);
      }
    },
  });
  while (client.status !== 'synced') await sleep(20);
  doc.getText(file.id).insert(0, content);
  await sleep(200);

  const samples: number[] = [];
  for (let i = 0; i <= repeats; i += 1) {
    const result = new Promise<Run>((resolve) => (finished = resolve));
    const started = performance.now();
    await api('POST', `/projects/${project.id}/runs`, { fileId: file.id });
    const run = await result;
    if (run.stdout !== 'ok\n') throw new Error(`${language} printed ${JSON.stringify(run)}`);
    if (i > 0) samples.push(performance.now() - started); // The first run warms caches.
  }
  client.destroy();
  return summarise(samples);
}

await api('POST', '/auth/register', {
  name: 'Benchmark',
  email: `${randomUUID()}@example.com`,
  password: randomUUID(),
});

const codeExecution = {} as Record<Language, ReturnType<typeof summarise>>;
for (const language of ['python', 'javascript', 'java'] as const) {
  codeExecution[language] = await execution(language, 20);
  console.log(language, codeExecution[language]);
}

const { projectId } = await createRoom();
const http = {
  'GET /projects/:id': await apiLatency('GET', `/projects/${projectId}`, 10, 1000),
  'GET /projects/:id/files': await apiLatency('GET', `/projects/${projectId}/files`, 10, 1000),
  'GET /projects/:id (one client)': await apiLatency('GET', `/projects/${projectId}`, 1, 300),
};
console.log(http);

const synchronisation = [];
for (const connections of STAGES) {
  const stage = await syncStage(connections);
  console.log(stage);
  synchronisation.push(stage);
}
const passing = synchronisation.filter(
  (s) => s.connected === s.connections && s.delivered === 100 && s.p95Ms <= TARGET_P95_MS,
);

const report = {
  environment: {
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    node: process.version,
    note: 'load generator, gateway, server, database, Redis and sandboxes shared this machine',
  },
  target: `every edit delivered, p95 at most ${TARGET_P95_MS} ms`,
  concurrentUsers: Math.max(0, ...passing.map((s) => s.connections)),
  synchronisation,
  http,
  codeExecution,
};
mkdirSync('reports', { recursive: true });
writeFileSync('reports/benchmark.json', `${JSON.stringify(report, null, 2)}\n`);
console.log('Concurrent users within target:', report.concurrentUsers);
