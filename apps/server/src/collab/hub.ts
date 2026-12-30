import type { RoomEvent } from '@codesync/shared';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import * as Y from 'yjs';
import type { Db } from '../db/client.ts';
import { projects } from '../db/schema.ts';
import { Relay, type Bus } from './bus.ts';
import { Room, type Connection } from './room.ts';

const SAVE_DELAY_MS = 1000;
const SAVE_MAX_DELAY_MS = 5000;

interface Entry {
  room: Room;
  ready: Promise<void>;
  /** Connections and server-side operations in progress. */
  users: number;
  savedRevision: number;
  timer: NodeJS.Timeout | null;
  dirtySince: number | null;
}

/** Opens rooms on demand, saves them, and closes them when nobody needs them. */
export class Hub {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly db: Db,
    private readonly bus: Bus,
    private readonly log: FastifyBaseLogger,
  ) {}

  get stats(): { rooms: number; connections: number } {
    let connections = 0;
    for (const { room } of this.entries.values()) connections += room.connections.size;
    return { rooms: this.entries.size, connections };
  }

  async connect(projectId: string, connection: Connection): Promise<Room> {
    const entry = await this.acquire(projectId);
    entry.room.connect(connection);
    return entry.room;
  }

  async disconnect(room: Room, connection: Connection): Promise<void> {
    room.disconnect(connection);
    await this.release(room.projectId);
  }

  /** Run something against the live document, and save before returning. */
  async withRoom<T>(projectId: string, use: (room: Room) => T): Promise<T> {
    const entry = await this.acquire(projectId);
    try {
      let result!: T;
      entry.room.doc.transact(() => {
        result = use(entry.room);
      }, 'server');
      await this.save(entry);
      return result;
    } finally {
      await this.release(projectId);
    }
  }

  emit(projectId: string, event: RoomEvent): Promise<void> {
    return this.bus.emit(projectId, event);
  }

  /** Drop a person's sockets on every instance. */
  async disconnectUser(projectId: string, userId: string): Promise<void> {
    this.entries.get(projectId)?.room.disconnectUser(userId);
    await this.bus.relay(projectId, Relay.Disconnect, new TextEncoder().encode(userId));
  }

  /** Save everything. Called on shutdown. */
  async close(): Promise<void> {
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await this.save(entry);
        await entry.room.close();
      }),
    );
    this.entries.clear();
  }

  private async acquire(projectId: string): Promise<Entry> {
    let entry = this.entries.get(projectId);
    if (!entry) {
      const room = new Room(projectId, this.bus, () => this.scheduleSave(projectId));
      entry = {
        room,
        ready: this.load(room),
        users: 0,
        savedRevision: 0,
        timer: null,
        dirtySince: null,
      };
      this.entries.set(projectId, entry);
    }
    entry.users += 1;
    try {
      await entry.ready;
      return entry;
    } catch (error) {
      if (this.entries.get(projectId) === entry) this.entries.delete(projectId);
      throw error;
    }
  }

  private async load(room: Room): Promise<void> {
    const [row] = await this.db
      .select({ state: projects.docState })
      .from(projects)
      .where(eq(projects.id, room.projectId));
    await room.open(row?.state ?? null);
  }

  private async release(projectId: string): Promise<void> {
    const entry = this.entries.get(projectId);
    if (!entry) return;
    entry.users -= 1;
    if (entry.users > 0) return;
    await this.save(entry);
    // Somebody may have joined while that was running.
    if (entry.users > 0 || this.entries.get(projectId) !== entry) return;
    this.entries.delete(projectId);
    await entry.room.close();
  }

  /** Save a second after the last edit, but at least every five during steady typing. */
  private scheduleSave(projectId: string): void {
    const entry = this.entries.get(projectId);
    if (!entry) return;
    const now = Date.now();
    entry.dirtySince ??= now;
    if (entry.timer) clearTimeout(entry.timer);
    const delay = Math.min(SAVE_DELAY_MS, entry.dirtySince + SAVE_MAX_DELAY_MS - now);
    entry.timer = setTimeout(
      () => {
        this.save(entry).catch((error: unknown) => {
          this.log.error({ err: error, projectId }, 'saving a document failed, will retry');
          this.scheduleSave(projectId);
        });
      },
      Math.max(0, delay),
    );
  }

  private async save(entry: Entry): Promise<void> {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.dirtySince = null;
    const { room } = entry;
    const revision = room.revision;
    if (revision === entry.savedRevision) return;
    const state = Y.encodeStateAsUpdate(room.doc);

    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ state: projects.docState })
        .from(projects)
        .where(eq(projects.id, room.projectId))
        .for('update');
      if (!row) return; // The project was deleted.
      // Merge instead of overwriting: another instance may have saved edits
      // that have not reached this one yet.
      const merged = row.state ? Y.mergeUpdates([row.state, state]) : state;
      await tx
        .update(projects)
        .set({ docState: Buffer.from(merged), updatedAt: new Date() })
        .where(eq(projects.id, room.projectId));
    });
    entry.savedRevision = Math.max(entry.savedRevision, revision);
  }
}
