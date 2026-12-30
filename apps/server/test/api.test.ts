import type { Member, ProjectFile, Role, Version, VersionFile } from '@codesync/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { ORIGIN, PASSWORD, Person, request, startApp } from './helpers.ts';

let app: App;
let owner: Person;

beforeAll(async () => {
  app = await startApp();
  owner = await Person.register(app, 'Owner');
});
afterAll(() => app.http.close());

const MISSING = '00000000-0000-4000-8000-000000000000';

describe('accounts', () => {
  it('signs in with the right password only, whatever the case of the email', async () => {
    const { email } = owner.user;
    const good = await request(app, 'POST', '/api/auth/login', {
      body: { email: email.toUpperCase(), password: PASSWORD },
    });
    expect(good.status).toBe(200);
    expect(good.cookie).toBeTruthy();

    const wrong = { email, password: 'wrong' };
    const unknown = { email: 'nobody@example.com', password: 'wrong' };
    const replies = await Promise.all(
      [wrong, unknown].map((body) => request(app, 'POST', '/api/auth/login', { body })),
    );
    expect(replies.map((r) => r.status)).toEqual([401, 401]);
    // The same message, so that it does not reveal which emails have accounts.
    expect(replies[0]!.body).toEqual(replies[1]!.body);
  });

  it('refuses a second account with the same email', async () => {
    const body = { name: 'X', email: owner.user.email.toUpperCase(), password: PASSWORD };
    expect((await request(app, 'POST', '/api/auth/register', { body })).status).toBe(409);
  });

  it('never returns the password hash and explains invalid input', async () => {
    const me = await owner.call('GET', '/api/auth/me');
    expect(Object.keys(me.body as object).sort()).toEqual(['email', 'id', 'name']);
    const body = { name: 'X', email: 'x@example.com', password: 'short' };
    const reply = await request<{ message: string }>(app, 'POST', '/api/auth/register', { body });
    expect(reply).toMatchObject({ status: 400, body: { message: 'Use at least 10 characters' } });
  });

  it('ends the session on the server when signing out', async () => {
    const person = await Person.register(app);
    expect((await person.call('POST', '/api/auth/logout')).status).toBe(204);
    expect((await person.call('GET', '/api/auth/me')).status).toBe(401);
  });

  it('refuses changes from another origin', async () => {
    const options = { body: { name: 'X' }, token: owner.token, origin: 'https://evil.example' };
    expect((await request(app, 'POST', '/api/projects', options)).status).toBe(403);
  });

  it('limits sign-in attempts, even with a forged client address', async () => {
    const strict = await startApp({ AUTH_ATTEMPTS_PER_MINUTE: '3' });
    // Unique per test run, because the counters live in Redis for a minute.
    const address = `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 256)).join('.')}`;
    const codes: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const reply = await strict.http.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: ORIGIN, 'x-forwarded-for': `203.0.113.${i}` },
        payload: { email: 'a@example.com', password: 'x' },
        remoteAddress: address,
      });
      codes.push(reply.statusCode);
    }
    await strict.http.close();
    expect(codes).toEqual([401, 401, 401, 429]);
  });
});

describe('roles', () => {
  let projectId: string;
  let fileId: string;
  const people = {} as Record<Role | 'stranger', Person>;

  beforeAll(async () => {
    projectId = (await owner.createProject()).id;
    fileId = (await owner.createFile(projectId, 'main.py')).id;
    people.owner = owner;
    for (const role of ['editor', 'viewer'] as const) {
      people[role] = await Person.register(app, role);
      await owner.invite(projectId, people[role], role);
    }
    people.stranger = await Person.register(app);
  });

  // Status for owner, editor, viewer, and somebody who is not a member.
  it.each([
    ['GET', '', undefined, [200, 200, 200, 404]],
    ['GET', '/files', undefined, [200, 200, 200, 404]],
    ['GET', '/runs', undefined, [200, 200, 200, 404]],
    ['GET', '/versions', undefined, [200, 200, 200, 404]],
    ['GET', '/members', undefined, [200, 200, 200, 404]],
    ['POST', '/versions', { message: 'v' }, [201, 201, 403, 404]],
    ['PATCH', '/files/:file', { path: 'main.py' }, [204, 204, 403, 404]],
    ['PATCH', '', { name: 'New' }, [204, 403, 403, 404]],
    ['POST', '/invites', { role: 'viewer' }, [201, 403, 403, 404]],
    ['POST', '/github/push', { owner: 'a' }, [400, 400, 400, 400]],
  ] as const)('%s /projects/:id%s', async (method, path, body, expected) => {
    const url = `/api/projects/${projectId}${path.replace(':file', fileId)}`;
    const statuses = [];
    for (const who of ['owner', 'editor', 'viewer', 'stranger'] as const) {
      statuses.push((await people[who].call(method, url, body)).status);
    }
    expect(statuses).toEqual(expected);
  });

  it('keeps viewers and strangers from running code, creating files or deleting', async () => {
    const url = `/api/projects/${projectId}`;
    for (const [who, status] of [
      ['viewer', 403],
      ['stranger', 404],
    ] as const) {
      const attempts = await Promise.all([
        people[who].call('POST', `${url}/runs`, { fileId }),
        people[who].call('POST', `${url}/files`, { path: 'x.py' }),
        people[who].call('DELETE', `${url}/files/${fileId}`),
        people[who].call('DELETE', url),
        people[who].call('DELETE', `${url}/members/${owner.user.id}`),
      ]);
      expect(attempts.map((a) => a.status)).toEqual(Array(5).fill(status));
    }
  });

  it('requires signing in', async () => {
    expect((await request(app, 'GET', `/api/projects/${projectId}`)).status).toBe(401);
  });

  it('does not let one project reach the files of another', async () => {
    const other = await people.stranger.createProject();
    const url = `/api/projects/${other.id}/files/${fileId}`;
    expect((await people.stranger.call('DELETE', url)).status).toBe(404);
    expect((await people.stranger.call('PATCH', url, { path: 'stolen.py' })).status).toBe(404);
  });

  it('keeps the current role when an invitation is used by a member', async () => {
    await owner.invite(projectId, people.editor, 'viewer');
    const { body } = await owner.call<Member[]>('GET', `/api/projects/${projectId}/members`);
    expect(body.find((m) => m.userId === people.editor.user.id)?.role).toBe('editor');
    expect(body[0]?.role).toBe('owner');
  });

  it('always keeps an owner', async () => {
    const url = `/api/projects/${projectId}/members/${owner.user.id}`;
    expect((await owner.call('DELETE', url)).status).toBe(409);
    expect((await owner.call('PATCH', url, { role: 'viewer' })).status).toBe(409);
  });

  it('lets a member leave', async () => {
    const url = `/api/projects/${projectId}/members/${people.viewer.user.id}`;
    expect((await people.viewer.call('DELETE', url)).status).toBe(204);
    expect((await people.viewer.call('GET', `/api/projects/${projectId}`)).status).toBe(404);
  });

  it('refuses an unknown invitation', async () => {
    const reply = await people.stranger.call('POST', '/api/invites/accept', { token: 'nope' });
    expect(reply.status).toBe(404);
  });
});

describe('files', () => {
  it('creates, renames and deletes, refusing paths that clash', async () => {
    const { id } = await owner.createProject();
    const url = `/api/projects/${id}/files`;
    const file = await owner.createFile(id, 'src/main.py');
    for (const path of ['src/main.py', 'src', 'src/main.py/x']) {
      expect((await owner.call('POST', url, { path })).status, path).toBe(409);
    }
    expect((await owner.call('POST', url, { path: '../x' })).status).toBe(400);

    expect((await owner.call('PATCH', `${url}/${file.id}`, { path: 'app.py' })).status).toBe(204);
    expect((await owner.call<ProjectFile[]>('GET', url)).body).toEqual([
      { id: file.id, path: 'app.py' },
    ]);
    expect((await owner.call('DELETE', `${url}/${file.id}`)).status).toBe(204);
    expect((await owner.call('DELETE', `${url}/${file.id}`)).status).toBe(404);
  });

  it('lets only one of two simultaneous requests take a path', async () => {
    const { id } = await owner.createProject();
    const create = () => owner.call('POST', `/api/projects/${id}/files`, { path: 'a.py' });
    const statuses = (await Promise.all([create(), create()])).map((r) => r.status);
    expect(statuses.sort()).toEqual([201, 409]);
  });
});

describe('version history', () => {
  it('saves unsaved text, and restores files, content and paths', async () => {
    const { id } = await owner.createProject();
    const url = `/api/projects/${id}`;
    const main = await owner.createFile(id, 'main.py');
    const gone = await owner.createFile(id, 'old.py');
    const { doc } = await owner.join(id);
    doc.getText(main.id).insert(0, 'print(1)');
    doc.getText(gone.id).insert(0, 'legacy');
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Taken before the periodic save has run.
    const saved = await owner.call<{ id: string }>('POST', `${url}/versions`, { message: 'One' });
    doc.getText(main.id).insert(8, ' # edited');
    await owner.call('DELETE', `${url}/files/${gone.id}`);
    await owner.createFile(id, 'new.py');

    const restored = await owner.call('POST', `${url}/versions/${saved.body.id}/restore`);
    expect(restored.status).toBe(204);
    const files = (await owner.call<ProjectFile[]>('GET', `${url}/files`)).body;
    expect(files.map((f) => f.path)).toEqual(['main.py', 'old.py']);
    expect(files[0]?.id).toBe(main.id);
    const contents = await app.projects.contents(id);
    expect(contents).toEqual([
      { path: 'main.py', content: 'print(1)' },
      { path: 'old.py', content: 'legacy' },
    ]);

    // The state before restoring was kept as well.
    const versions = (await owner.call<Version[]>('GET', `${url}/versions`)).body;
    expect(versions.map((v) => v.message)).toEqual(['Before restoring an earlier version', 'One']);
    expect(versions[0]?.author).toBe('Owner');
    const before = await owner.call<VersionFile[]>(
      'GET',
      `${url}/versions/${versions[0]!.id}/files`,
    );
    expect(before.body).toContainEqual({ path: 'main.py', content: 'print(1) # edited' });
    owner.clients.forEach((c) => c.destroy());
  });

  it('does not show a version through another project', async () => {
    const [a, b] = [await owner.createProject(), await owner.createProject()];
    const saved = await owner.call<{ id: string }>('POST', `/api/projects/${a.id}/versions`, {
      message: 'A',
    });
    const url = `/api/projects/${b.id}/versions/${saved.body.id}`;
    expect((await owner.call('GET', `${url}/files`)).status).toBe(404);
    expect((await owner.call('POST', `${url}/restore`)).status).toBe(404);
  });
});

describe('operations', () => {
  it('reports readiness and metrics, and serves an API description', async () => {
    expect((await request(app, 'GET', '/ready')).body).toEqual({ status: 'ready' });
    const metrics = await app.http.inject('/metrics');
    expect(metrics.body).toContain('collab_connections');
    const spec = (await app.http.inject('/api/docs/json')).json<{ paths: object }>();
    expect(Object.keys(spec.paths)).toContain('/api/projects/{projectId}/runs');
  });

  it('deletes a project for everyone', async () => {
    const { id } = await owner.createProject();
    expect((await owner.call('DELETE', `/api/projects/${id}`)).status).toBe(204);
    expect((await owner.call('GET', `/api/projects/${id}`)).status).toBe(404);
    expect((await owner.call('GET', `/api/projects/${MISSING}`)).status).toBe(404);
  });
});
