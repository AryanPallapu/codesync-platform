import { randomBytes } from 'node:crypto';
import { eventChannel, roomEventSchema, type RoomEvent } from '@codesync/shared';
import type { Redis } from 'ioredis';

/** Messages between server instances that have the same room open. */
export const Relay = {
  Update: 0,
  Awareness: 1,
  /** "I just opened this room; here is my state vector." */
  StateRequest: 2,
  StateReply: 3,
  /** Payload is a user id whose sockets must be closed. */
  Disconnect: 4,
} as const;
export type RelayType = (typeof Relay)[keyof typeof Relay];

export interface RoomListener {
  onRelay(type: RelayType, payload: Uint8Array): void;
  onEvent(event: RoomEvent): void;
}

const ID_BYTES = 8;
const relayChannel = (projectId: string) => `codesync:relay:${projectId}`;

/** Redis pub/sub, one listener per open room. */
export class Bus {
  private readonly instance = randomBytes(ID_BYTES);
  private readonly listeners = new Map<string, RoomListener>();

  constructor(
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) {
    subscriber.on('messageBuffer', (channel: Buffer, message: Buffer) => {
      this.receive(channel.toString(), message);
    });
  }

  /** Resolves to the number of other instances with this room open. */
  async join(projectId: string, listener: RoomListener): Promise<number> {
    const relay = relayChannel(projectId);
    const events = eventChannel(projectId);
    this.listeners.set(relay, listener).set(events, listener);
    await this.subscriber.subscribe(relay, events);
    const [, count] = (await this.publisher.pubsub('NUMSUB', relay)) as [string, number];
    return Math.max(0, Number(count) - 1);
  }

  async leave(projectId: string, listener: RoomListener): Promise<void> {
    const channels = [relayChannel(projectId), eventChannel(projectId)];
    // A new room for the same project may already have taken over.
    if (this.listeners.get(channels[0]!) !== listener) return;
    for (const channel of channels) this.listeners.delete(channel);
    await this.subscriber.unsubscribe(...channels);
  }

  async relay(projectId: string, type: RelayType, payload: Uint8Array): Promise<void> {
    const message = Buffer.concat([this.instance, Buffer.of(type), payload]);
    await this.publisher.publish(relayChannel(projectId), message);
  }

  /** Reaches every instance, this one included. */
  async emit(projectId: string, event: RoomEvent): Promise<void> {
    await this.publisher.publish(eventChannel(projectId), JSON.stringify(event));
  }

  private receive(channel: string, message: Buffer): void {
    const listener = this.listeners.get(channel);
    if (!listener) return;
    if (channel.startsWith('codesync:events:')) {
      const event = roomEventSchema.safeParse(JSON.parse(message.toString()));
      if (event.success) listener.onEvent(event.data);
      return;
    }
    if (message.subarray(0, ID_BYTES).equals(this.instance)) return;
    listener.onRelay(message[ID_BYTES] as RelayType, message.subarray(ID_BYTES + 1));
  }
}
