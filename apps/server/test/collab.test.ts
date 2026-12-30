/** Real sockets against two server instances that share PostgreSQL and Redis. */
import { CloseCode, Frame, type Project, type ProjectFile } from '@codesync/shared';
import * as encoding from 'lib0/encoding';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { App } from '../src/app.ts';
import { setText } from '../src/projects/service.ts';
import { openSocket, Person, socketUrl, startApp, until } from './helpers.ts';

let first: App;
let second: App;
let owner: Person;
let guest: Person;
let project: Project;
let file: ProjectFile;

beforeAll(async () => {
  [first, second] = await Promise.all([startApp(), startApp()]);
  owner = await Person.register(first, 'Owner');
  guest = await Person.register(first, 'Guest');
});
beforeEach(async () => {
  project = await owner.createProject();
  file = await owner.createFile(project.id, 'main.py');
});
afterEach(() => {
  for (const person of [owner, guest]) person.clients.splice(0).forEach((c) => c.destroy());
});
afterAll(() => Promise.all([first.http.close(), second.http.close()]));

const textOf = (doc: Y.Doc) => doc.getText(file.id).toJSON();

describe('editing together', () => {
  it('merges simultaneous edits to the same text', async () => {
    await owner.invite(project.id, guest, 'editor');
    const a = await owner.join(project.id);
    const b = await guest.join(project.id);
    a.doc.getText(file.id).insert(0, 'base');
    await until(() => textOf(b.doc) === 'base');

    a.doc.getText(file.id).insert(0, 'AAA ');
    b.doc.getText(file.id).insert(4, ' BBB');
    await until(() => textOf(a.doc) === 'AAA base BBB' && textOf(b.doc) === 'AAA base BBB');
  });

  it('works across server instances', async () => {
    const a = await owner.join(project.id);
    a.doc.getText(file.id).insert(0, 'not saved yet');
    // Joining the second instance right away has to include that edit.
    const other = owner.on(second);
    const b = await other.join(project.id);
    await until(() => textOf(b.doc) === 'not saved yet');
    b.doc.getText(file.id).insert(0, '> ');
    await until(() => textOf(a.doc) === '> not saved yet');
    b.client.destroy();
  });

  it('converges after a burst of edits from ten clients on both instances', async () => {
    const people = Array.from({ length: 10 }, (_, i) => (i % 2 ? owner : owner.on(second)));
    const rooms = await Promise.all(people.map((p) => p.join(project.id)));
    for (let round = 0; round < 20; round += 1) {
      rooms.forEach(({ doc }, i) => {
        const text = doc.getText(file.id);
        text.insert(Math.floor(Math.random() * (text.length + 1)), String(i));
      });
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await until(() => {
      const texts = new Set(rooms.map(({ doc }) => textOf(doc)));
      return texts.size === 1 && [...texts][0]!.length === 200;
    });
    rooms.forEach(({ client }) => client.destroy());
  });

  it('keeps edits after everybody has left', async () => {
    const a = await owner.join(project.id);
    a.doc.getText(file.id).insert(0, 'keep me');
    await new Promise((resolve) => setTimeout(resolve, 50));
    a.client.destroy();
    await until(() => first.hub.stats.rooms === 0);
    const b = await owner.on(second).join(project.id);
    expect(textOf(b.doc)).toBe('keep me');
    b.client.destroy();
  });

  it('uploads edits made while disconnected', async () => {
    const sockets: WebSocket[] = [];
    const a: Awaited<ReturnType<Person['join']>> = await owner.join(project.id, {
      open: (url: string): WebSocket => {
        const socket: WebSocket = openSocket(url, owner.token);
        sockets.push(socket);
        return socket;
      },
    });
    const b = await owner.join(project.id);
    sockets[0]!.close(3000);
    await until(() => a.client.status === 'offline');
    a.doc.getText(file.id).insert(0, 'offline work');
    await until(() => textOf(b.doc) === 'offline work');
    expect(sockets).toHaveLength(2);
  });
});

describe('access', () => {
  it('ignores edits from viewers, who still see changes', async () => {
    await owner.invite(project.id, guest, 'viewer');
    const a = await owner.join(project.id);
    const b = await guest.join(project.id);
    b.doc.getText(file.id).insert(0, 'sneaky');
    a.doc.getText(file.id).insert(0, 'fine');
    await until(() => textOf(b.doc).includes('fine'));
    expect(textOf(a.doc)).toBe('fine');
    expect(await first.projects.contents(project.id)).toEqual([
      { path: 'main.py', content: 'fine' },
    ]);
  });

  it.each<[string, number, () => string]>([
    ['somebody without access', CloseCode.Forbidden, () => guest.token],
    ['an invalid session', CloseCode.Unauthorized, () => 'nonsense'],
  ])('turns away %s', async (_who, code, token) => {
    const socket = openSocket(socketUrl(first, project.id), token());
    const closed = await new Promise<number>((resolve) => {
      socket.onclose = (event) => resolve(event.code);
    });
    expect(closed).toBe(code);
  });

  it('refuses sockets opened by another website', async () => {
    const socket = openSocket(socketUrl(first, project.id), owner.token, 'https://evil.example');
    const failed = await new Promise<boolean>((resolve) => {
      socket.onopen = () => resolve(false);
      socket.onerror = () => resolve(true);
    });
    expect(failed).toBe(true);
  });

  it('applies a role change to open sockets on every instance', async () => {
    await owner.invite(project.id, guest, 'editor');
    const statuses: string[] = [];
    const b = await guest
      .on(second)
      .join(project.id, { onStatus: (status) => statuses.push(status) });
    await owner.call('PATCH', `/api/projects/${project.id}/members/${guest.user.id}`, {
      role: 'viewer',
    });
    await until(() => statuses.filter((s) => s === 'synced').length === 2);
    b.doc.getText(file.id).insert(0, 'demoted');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await first.projects.contents(project.id))[0]?.content).toBe('');

    await owner.call('DELETE', `/api/projects/${project.id}/members/${guest.user.id}`);
    await until(() => b.client.status === 'closed');
  });

  it('closes a socket that sends garbage, without disturbing others', async () => {
    const a = await owner.join(project.id);
    const socket = openSocket(socketUrl(first, project.id), owner.token);
    const closed = new Promise<number>((resolve) => {
      socket.onclose = (event) => resolve(event.code);
    });
    await new Promise((resolve) => (socket.onopen = resolve));
    socket.send(new Uint8Array([0, 2, 5, 9, 9]));
    expect(await closed).toBe(1003);
    expect(a.client.status).toBe('synced');
  });
});

describe('presence', () => {
  const presence = (person: Person) => ({
    user: { id: person.user.id, name: person.user.name, color: '#000000' },
    fileId: file.id,
  });
  const names = (states: Map<number, { [key: string]: unknown }>) =>
    [...states.values()].map((s) => (s.user as { name: string } | undefined)?.name).sort();

  it('shows who is here, across instances, and notices when they leave', async () => {
    await owner.invite(project.id, guest, 'viewer');
    const a = await owner.join(project.id);
    const b = await guest.on(second).join(project.id);
    a.client.awareness.setLocalState(presence(owner));
    b.client.awareness.setLocalState(presence(guest));
    const both = ['Guest', 'Owner'];
    await until(() => String(names(a.client.awareness.getStates())) === String(both));
    await until(() => String(names(b.client.awareness.getStates())) === String(both));
    b.client.destroy();
    await until(() => a.client.awareness.getStates().size === 1);
  });

  it('does not let anyone pose as somebody else', async () => {
    await owner.invite(project.id, guest, 'editor');
    const a = await owner.join(project.id);
    const b = await guest.join(project.id);
    b.client.awareness.setLocalState(presence(owner));
    b.doc.getText(file.id).insert(0, 'marker');
    await until(() => textOf(a.doc) === 'marker');
    expect([...a.client.awareness.getStates().keys()]).toEqual([a.doc.clientID]);
  });
});

describe('events', () => {
  it('announces file changes on every instance', async () => {
    const a = await owner.on(second).join(project.id);
    await owner.createFile(project.id, 'other.py');
    await until(() => a.events.some((e) => e.type === 'files'));
    a.client.destroy();
  });
});

describe('setText', () => {
  it.each([
    ['', 'abc'],
    ['abc', ''],
    ['hello world', 'hello brave world'],
    ['aaa', 'aa'],
    ['abcabc', 'abc'],
    ['x', 'y'],
  ])('turns %j into %j', (from, to) => {
    const text = new Y.Doc().getText('t');
    text.insert(0, from);
    setText(text, to);
    expect(text.toJSON()).toBe(to);
  });

  it('leaves unchanged text alone, so cursors do not jump', () => {
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, 'one two three');
    const cursor = Y.createRelativePositionFromTypeIndex(text, 8);
    setText(text, 'zero one two three');
    expect(Y.createAbsolutePositionFromRelativePosition(cursor, doc)?.index).toBe(13);
  });
});

it('frame types are single bytes', () => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.Event);
  expect(encoding.toUint8Array(encoder)).toHaveLength(1);
});
