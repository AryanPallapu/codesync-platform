import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { RoomClient, type RoomClientOptions } from '@codesync/client';
import type { Project, ProjectFile, Role, RoomEvent, User } from '@codesync/shared';
import { WebSocket as NodeSocket } from 'ws';
import * as Y from 'yjs';
import { createApp, type App } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { SESSION_COOKIE } from '../src/routes.ts';

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://codesync:codesync@localhost:5432/codesync_test';
export const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';

export async function startApp(overrides: Record<string, string> = {}): Promise<App> {
  const app = await createApp(
    loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL,
      REDIS_URL,
      WEB_ORIGIN: ORIGIN,
      RUNS_PER_MINUTE: '1000',
      AUTH_ATTEMPTS_PER_MINUTE: '1000',
      ...overrides,
    }),
  );
  await app.http.listen({ port: 0, host: '127.0.0.1' });
  return app;
}

export interface Reply<T> {
  status: number;
  body: T;
  cookie?: string;
}

/** A signed-in person using the API. */
export class Person {
  readonly clients: RoomClient[] = [];

  constructor(
    readonly app: App,
    readonly user: User,
    readonly token: string,
  ) {}

  static async register(app: App, name = 'Test'): Promise<Person> {
    const email = `${randomUUID()}@example.com`;
    const reply = await request<User>(app, 'POST', '/api/auth/register', {
      body: { name, email, password: PASSWORD },
    });
    return new Person(app, reply.body, reply.cookie!);
  }

  /** The same session, talking to another server instance. */
  on(app: App): Person {
    return new Person(app, this.user, this.token);
  }

  call<T = unknown>(method: Method, url: string, body?: object): Promise<Reply<T>> {
    return request<T>(this.app, method, url, { body, token: this.token });
  }

  async createProject(name = 'Project'): Promise<Project> {
    return (await this.call<Project>('POST', '/api/projects', { name })).body;
  }

  async createFile(projectId: string, path: string): Promise<ProjectFile> {
    return (await this.call<ProjectFile>('POST', `/api/projects/${projectId}/files`, { path }))
      .body;
  }

  async invite(projectId: string, guest: Person, role: Exclude<Role, 'owner'>): Promise<void> {
    const invite = await this.call<{ token: string }>(
      'POST',
      `/api/projects/${projectId}/invites`,
      {
        role,
      },
    );
    await guest.call('POST', '/api/invites/accept', { token: invite.body.token });
  }

  /** Open the project's room and wait for the first sync. */
  async join(
    projectId: string,
    options: Partial<RoomClientOptions> = {},
  ): Promise<{ client: RoomClient; doc: Y.Doc; events: RoomEvent[] }> {
    const doc = new Y.Doc();
    const events: RoomEvent[] = [];
    const client = new RoomClient({
      url: socketUrl(this.app, projectId),
      doc,
      onEvent: (event) => events.push(event),
      open: (url) => openSocket(url, this.token),
      ...options,
    });
    this.clients.push(client);
    await until(() => client.status === 'synced');
    return { client, doc, events };
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export async function request<T>(
  app: App,
  method: Method,
  url: string,
  { body, token, origin = ORIGIN }: { body?: object; token?: string; origin?: string } = {},
): Promise<Reply<T>> {
  const response = await app.http.inject({
    method,
    url,
    headers: { origin },
    cookies: token ? { [SESSION_COOKIE]: token } : {},
    ...(body ? { payload: body } : {}),
  });
  return {
    status: response.statusCode,
    body: response.body && response.statusCode !== 204 ? response.json<T>() : (undefined as T),
    cookie: response.cookies.find((c) => c.name === SESSION_COOKIE)?.value,
  };
}

export const socketUrl = (app: App, projectId: string) =>
  `ws://127.0.0.1:${(app.http.server.address() as AddressInfo).port}/ws/projects/${projectId}`;

export function openSocket(url: string, token: string, origin = ORIGIN): WebSocket {
  const headers = { cookie: `${SESSION_COOKIE}=${token}` };
  return new NodeSocket(url, { origin, headers }) as unknown as WebSocket;
}

export async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${check.toString()}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
