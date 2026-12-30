/** Against a local stand-in that behaves like the parts of GitHub's Git Data API we use. */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Project } from '@codesync/shared';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { Person, startApp } from './helpers.ts';

const TOKEN = 'github_pat_test';
const sha = (value: unknown) => createHash('sha1').update(JSON.stringify(value)).digest('hex');

let files: Map<string, Buffer>;
let commits: { message: string; authorization?: string }[];
let server: Server;
let app: App;
let person: Person;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      const [status, body] = handle(
        `${request.method} ${request.url}`,
        raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        request.headers.authorization,
      );
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  app = await startApp({ GITHUB_API_URL: `http://127.0.0.1:${port}` });
  person = await Person.register(app);
});
beforeEach(() => {
  commits = [];
  files = new Map([
    ['main.py', Buffer.from('print("hé")\r\n')],
    ['logo.png', Buffer.from([0x89, 0x50, 0, 0])],
    ['weird:name.txt', Buffer.from('x')],
  ]);
});
afterAll(async () => {
  await app.http.close();
  server.close();
});

let pending = new Map<string, Buffer>();

function handle(
  call: string,
  body: Record<string, unknown>,
  authorization?: string,
): [number, unknown] {
  const base = '/repos/octo/demo/git';
  if (!call.includes(base)) return [404, {}];
  if (!call.startsWith('GET') && authorization !== `Bearer ${TOKEN}`) return [401, {}];
  if (call === `GET ${base}/trees/main?recursive=1`) {
    const tree = [...files].map(([path, data]) => ({
      path,
      type: 'blob',
      sha: sha(path),
      size: data.length,
    }));
    return [200, { tree }];
  }
  if (call.startsWith(`GET ${base}/blobs/`)) {
    const data = [...files].find(([path]) => call.endsWith(sha(path)))![1];
    return [200, { content: data.toString('base64'), encoding: 'base64' }];
  }
  if (call === `GET ${base}/ref/heads/main`) return [200, { object: { sha: 'head' } }];
  if (call === `GET ${base}/commits/head`) {
    return [200, { sha: 'head', tree: { sha: sha([...files]) } }];
  }
  if (call === `POST ${base}/trees`) {
    pending = new Map(files);
    for (const entry of body.tree as { path: string; content: string }[]) {
      pending.set(entry.path, Buffer.from(entry.content));
    }
    return [201, { sha: sha([...pending]) }];
  }
  if (call === `POST ${base}/commits`) {
    commits.push({ message: body.message as string, authorization });
    return [201, { sha: 'new', html_url: 'https://github.com/octo/demo/commit/new' }];
  }
  if (call === `PATCH ${base}/refs/heads/main`) {
    files = pending;
    return [200, {}];
  }
  return [404, {}];
}

const target = { owner: 'octo', repo: 'demo', branch: 'main' };

it('imports text files and reports what was left out', async () => {
  const reply = await person.call<{ project: Project; skipped: number }>(
    'POST',
    '/api/github/import',
    target,
  );
  expect(reply.status).toBe(201);
  expect(reply.body).toMatchObject({ skipped: 2, project: { name: 'demo', role: 'owner' } });
  expect(await app.projects.contents(reply.body.project.id)).toEqual([
    { path: 'main.py', content: 'print("hé")\n' },
  ]);
});

it('pushes one commit and leaves other files in the repository alone', async () => {
  const project = await app.projects.create(person.user.id, 'P', [
    { path: 'main.py', content: 'print(2)\n' },
    { path: 'lib/new.py', content: 'x = 1\n' },
  ]);
  const push = (token: string) =>
    person.call<{ url?: string; message?: string }>(
      'POST',
      `/api/projects/${project.id}/github/push`,
      { ...target, token, message: 'From CodeSync' },
    );

  expect(await push('wrong')).toMatchObject({
    status: 400,
    body: { message: 'GitHub did not accept that token' },
  });
  expect(commits).toEqual([]);

  expect((await push(TOKEN)).body.url).toContain('/commit/new');
  expect(commits).toEqual([{ message: 'From CodeSync', authorization: `Bearer ${TOKEN}` }]);
  expect(files.get('main.py')?.toString()).toBe('print(2)\n');
  expect(files.get('lib/new.py')?.toString()).toBe('x = 1\n');
  expect(files.has('logo.png')).toBe(true);

  // Pushing again changes nothing, so it should not add an empty commit.
  expect((await push(TOKEN)).status).toBe(400);
  expect(commits).toHaveLength(1);
});

it('explains a repository that cannot be found', async () => {
  const reply = await person.call('POST', '/api/github/import', { ...target, repo: 'missing' });
  expect(reply).toMatchObject({ status: 400 });
});

it('refuses names that would change the request path', async () => {
  for (const change of [{ owner: '../..' }, { repo: 'a/b' }, { branch: '../main' }]) {
    const reply = await person.call('POST', '/api/github/import', { ...target, ...change });
    expect(reply.status).toBe(400);
  }
});
