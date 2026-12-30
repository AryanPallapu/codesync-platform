import type { Project, ProjectFile, User } from '@codesync/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { Person, request, startApp } from './helpers.ts';

let demo: App;
let normal: App;

beforeAll(async () => {
  demo = await startApp({ CODE_EXECUTION: 'off', GUEST_ACCOUNTS: 'on' });
  normal = await startApp();
});
afterAll(() => Promise.all([demo.http.close(), normal.http.close()]));

it('has neither switched on by accident', async () => {
  const features = await request(normal, 'GET', '/api/features');
  expect(features.body).toEqual({ codeExecution: true, guests: false });
  expect((await request(normal, 'POST', '/api/auth/guest')).status).toBe(404);
});

it('gives each guest a project of their own', async () => {
  const visits = await Promise.all(
    [1, 2].map(() => request<User>(demo, 'POST', '/api/auth/guest')),
  );
  const [first, second] = visits.map((v) => new Person(demo, v.body, v.cookie!));
  expect(first!.user.id).not.toBe(second!.user.id);

  const [project] = (await first!.call<Project[]>('GET', '/api/projects')).body;
  expect(project).toMatchObject({ name: 'Stock checker', role: 'owner' });
  expect((await second!.call('GET', `/api/projects/${project!.id}`)).status).toBe(404);
  const contents = await demo.projects.contents(project!.id);
  expect(contents.find((f) => f.path === 'main.py')?.content).toContain('low_stock');
});

it('refuses to run code when that is switched off', async () => {
  const visit = await request<User>(demo, 'POST', '/api/auth/guest');
  const guest = new Person(demo, visit.body, visit.cookie!);
  const [project] = (await guest.call<Project[]>('GET', '/api/projects')).body;
  const url = `/api/projects/${project!.id}`;
  const [file] = (await guest.call<ProjectFile[]>('GET', `${url}/files`)).body;
  const reply = await guest.call('POST', `${url}/runs`, { fileId: file!.id });
  expect(reply).toMatchObject({
    status: 403,
    body: { message: 'Running code is turned off here' },
  });
  expect((await guest.call('GET', `${url}/runs`)).body).toEqual([]);
});
