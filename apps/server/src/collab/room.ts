import { CloseCode, Frame, hasRole, type Role, type RoomEvent, type User } from '@codesync/shared';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { Relay, type Bus, type RelayType, type RoomListener } from './bus.ts';

/** Past this, a room stops accepting edits rather than exhausting the server. */
export const MAX_DOC_BYTES = 8 * 1024 * 1024;
const PEER_REPLY_TIMEOUT_MS = 500;

/** The parts of a WebSocket that a room uses. */
export interface Socket {
  send(data: Uint8Array): void;
  close(code: number, reason?: string): void;
}

export interface Connection {
  socket: Socket;
  user: User;
  role: Role;
  awarenessIds: Set<number>;
}

interface AwarenessChange {
  added: number[];
  updated: number[];
  removed: number[];
}

/** One project's live document on this instance, and everyone connected to it here. */
export class Room implements RoomListener {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly connections = new Set<Connection>();
  /** Incremented on every change, so that persistence can tell when it is behind. */
  revision = 0;

  private bytes = 0;
  private pendingReplies = 0;
  private settle: (() => void) | null = null;

  constructor(
    readonly projectId: string,
    private readonly bus: Bus,
    private readonly onChange: () => void,
  ) {
    this.awareness.setLocalState(null);
    this.doc.on('update', this.handleUpdate);
    this.awareness.on('update', this.handleAwareness);
  }

  /** Load saved state, then catch up with instances that hold newer, unsaved edits. */
  async open(saved: Uint8Array | null): Promise<void> {
    const peers = await this.bus.join(this.projectId, this);
    if (saved) {
      Y.applyUpdate(this.doc, saved, 'storage');
      this.bytes = saved.byteLength;
    }
    if (peers === 0) return;
    await new Promise<void>((resolve) => {
      this.pendingReplies = peers;
      const timer = setTimeout(resolve, PEER_REPLY_TIMEOUT_MS);
      this.settle = () => {
        clearTimeout(timer);
        resolve();
      };
      void this.bus.relay(this.projectId, Relay.StateRequest, Y.encodeStateVector(this.doc));
    });
  }

  async close(): Promise<void> {
    await this.bus.leave(this.projectId, this);
    this.awareness.destroy();
    this.doc.destroy();
  }

  connect(connection: Connection): void {
    this.connections.add(connection);
    const sync = frame(Frame.Sync);
    syncProtocol.writeSyncStep1(sync, this.doc);
    connection.socket.send(encoding.toUint8Array(sync));
    const present = [...this.awareness.getStates().keys()];
    if (present.length > 0) connection.socket.send(this.awarenessFrame(present));
  }

  disconnect(connection: Connection): void {
    this.connections.delete(connection);
    awarenessProtocol.removeAwarenessStates(this.awareness, [...connection.awarenessIds], null);
  }

  /** Handle one binary frame from a client. Throws on malformed input. */
  receive(connection: Connection, data: Uint8Array): void {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === Frame.Sync) this.receiveSync(connection, decoder);
    else if (type === Frame.Awareness) {
      this.receiveAwareness(connection, decoding.readVarUint8Array(decoder));
    } else throw new Error(`Unknown frame type ${type}`);
  }

  text(fileId: string): Y.Text {
    return this.doc.getText(fileId);
  }

  // --- RoomListener ---

  onRelay(type: RelayType, payload: Uint8Array): void {
    switch (type) {
      case Relay.Update:
        Y.applyUpdate(this.doc, payload, this.bus);
        break;
      case Relay.StateReply:
        Y.applyUpdate(this.doc, payload, this.bus);
        this.pendingReplies -= 1;
        if (this.pendingReplies <= 0) this.settle?.();
        break;
      case Relay.StateRequest:
        void this.bus.relay(
          this.projectId,
          Relay.StateReply,
          Y.encodeStateAsUpdate(this.doc, payload),
        );
        if (this.awareness.getStates().size > 0) this.relayAwareness();
        break;
      case Relay.Awareness:
        awarenessProtocol.applyAwarenessUpdate(this.awareness, payload, this.bus);
        break;
      case Relay.Disconnect:
        this.disconnectUser(new TextDecoder().decode(payload));
        break;
    }
  }

  onEvent(event: RoomEvent): void {
    const encoder = frame(Frame.Event);
    encoding.writeVarString(encoder, JSON.stringify(event));
    this.broadcast(encoding.toUint8Array(encoder));
  }

  /** Close a person's sockets here, after their access changed. */
  disconnectUser(userId: string): void {
    for (const { user, socket } of this.connections) {
      if (user.id === userId) socket.close(CloseCode.AccessChanged, 'access changed');
    }
  }

  // --- Internals ---

  private receiveSync(connection: Connection, decoder: decoding.Decoder): void {
    const type = decoding.readVarUint(decoder);
    if (type === syncProtocol.messageYjsSyncStep1) {
      const reply = frame(Frame.Sync);
      syncProtocol.readSyncStep1(decoder, reply, this.doc);
      connection.socket.send(encoding.toUint8Array(reply));
      return;
    }
    // Step 2 and plain updates both carry changes. This is where read-only is enforced:
    // the editor being disabled in a viewer's browser is only a courtesy.
    if (!hasRole(connection.role, 'editor')) return;
    const update = decoding.readVarUint8Array(decoder);
    if (this.bytes + update.byteLength > MAX_DOC_BYTES) {
      connection.socket.close(CloseCode.TooLarge, 'project is too large');
      return;
    }
    Y.applyUpdate(this.doc, update, connection);
  }

  private receiveAwareness(connection: Connection, update: Uint8Array): void {
    // Presence must be the sender's own, or people could impersonate each other.
    if (!presenceBelongsTo(connection, update)) return;
    awarenessProtocol.applyAwarenessUpdate(this.awareness, update, connection);
  }

  private readonly handleUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === 'storage') return;
    this.revision += 1;
    this.bytes += update.byteLength;
    const encoder = frame(Frame.Sync);
    syncProtocol.writeUpdate(encoder, update);
    this.broadcast(encoding.toUint8Array(encoder), origin);
    // The instance where an edit arrived relays and saves it; the others only apply it.
    if (origin === this.bus) return;
    void this.bus.relay(this.projectId, Relay.Update, update);
    this.onChange();
  };

  private readonly handleAwareness = (
    { added, updated, removed }: AwarenessChange,
    origin: unknown,
  ): void => {
    const connection = [...this.connections].find((c) => c === origin);
    for (const id of added) connection?.awarenessIds.add(id);
    const changed = [...added, ...updated, ...removed];
    this.broadcast(this.awarenessFrame(changed));
    if (origin !== this.bus) this.relayAwareness(changed);
  };

  private relayAwareness(ids = [...this.awareness.getStates().keys()]): void {
    const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids);
    void this.bus.relay(this.projectId, Relay.Awareness, update);
  }

  private awarenessFrame(ids: number[]): Uint8Array {
    const encoder = frame(Frame.Awareness);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids),
    );
    return encoding.toUint8Array(encoder);
  }

  private broadcast(message: Uint8Array, except?: unknown): void {
    for (const connection of this.connections) {
      if (connection !== except) connection.socket.send(message);
    }
  }
}

function frame(type: number): encoding.Encoder {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  return encoder;
}

/** Every state in the update must be a removal or name the connected user. */
function presenceBelongsTo(connection: Connection, update: Uint8Array): boolean {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  for (let i = 0; i < count; i += 1) {
    const clientId = decoding.readVarUint(decoder);
    decoding.readVarUint(decoder); // clock
    const state = JSON.parse(decoding.readVarString(decoder)) as {
      user?: { id?: unknown; name?: unknown };
    } | null;
    if (state === null) {
      if (!connection.awarenessIds.has(clientId)) return false;
    } else if (state.user?.id !== connection.user.id || state.user.name !== connection.user.name) {
      return false;
    }
  }
  return true;
}
