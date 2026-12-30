/** Connects a Yjs document to a CodeSync room. Used by the web app, the tests and the benchmark. */
import { CloseCode, Frame, roomEventSchema, type RoomEvent } from '@codesync/shared';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import type * as Y from 'yjs';

/** "offline" keeps retrying; "closed" has given up because retrying cannot help. */
export type ConnectionStatus = 'connecting' | 'synced' | 'offline' | 'closed';

export interface RoomClientOptions {
  url: string;
  doc: Y.Doc;
  onStatus?: (status: ConnectionStatus, closeCode?: number) => void;
  onEvent?: (event: RoomEvent) => void;
  /** Opens the socket. Defaults to the browser's WebSocket. */
  open?: (url: string) => WebSocket;
}

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;
const FINAL_CODES: number[] = [CloseCode.Unauthorized, CloseCode.Forbidden, CloseCode.TooLarge];

export class RoomClient {
  readonly awareness: awarenessProtocol.Awareness;
  status: ConnectionStatus = 'connecting';

  private socket: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private destroyed = false;

  constructor(private readonly options: RoomClientOptions) {
    this.awareness = new awarenessProtocol.Awareness(options.doc);
    this.awareness.on('update', this.sendAwareness);
    options.doc.on('update', this.sendUpdate);
    this.connect();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.retry) clearTimeout(this.retry);
    this.options.doc.off('update', this.sendUpdate);
    // Announces that we left, while the socket is still open.
    this.awareness.destroy();
    this.socket?.close(1000);
  }

  private connect(): void {
    this.setStatus('connecting');
    const open = this.options.open ?? ((url: string) => new WebSocket(url));
    const socket = open(this.options.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      // Ask for what we lack. The server asks us the same, which uploads offline edits.
      this.send(Frame.Sync, (encoder) => syncProtocol.writeSyncStep1(encoder, this.options.doc));
      if (this.awareness.getLocalState()) this.sendAwarenessFor([this.options.doc.clientID]);
    };
    socket.onmessage = ({ data }) => this.receive(new Uint8Array(data as ArrayBuffer));
    // A close event always follows. Without a handler, Node treats the error as fatal.
    socket.onerror = () => {};
    socket.onclose = ({ code }) => this.handleClose(code);
  }

  private receive(data: Uint8Array): void {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === Frame.Sync) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, Frame.Sync);
      const kind = syncProtocol.readSyncMessage(decoder, reply, this.options.doc, this);
      if (encoding.length(reply) > 1) this.socket?.send(encoding.toUint8Array(reply));
      if (kind === syncProtocol.messageYjsSyncStep2) {
        this.failures = 0;
        this.setStatus('synced');
      }
    } else if (type === Frame.Awareness) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, this);
    } else {
      const event = roomEventSchema.safeParse(JSON.parse(decoding.readVarString(decoder)));
      if (event.success) this.options.onEvent?.(event.data);
    }
  }

  private handleClose(code: number): void {
    this.socket = null;
    if (this.destroyed) return;
    const others = [...this.awareness.getStates().keys()].filter(
      (id) => id !== this.options.doc.clientID,
    );
    awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
    if (FINAL_CODES.includes(code)) {
      this.setStatus('closed', code);
      return;
    }
    this.setStatus('offline', code);
    // Spread retries out, so that a restarted server is not hit by everyone at once.
    const ceiling = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** this.failures);
    this.failures += 1;
    this.retry = setTimeout(() => this.connect(), ceiling * (0.5 + Math.random() / 2));
  }

  private readonly sendUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== this) {
      this.send(Frame.Sync, (encoder) => syncProtocol.writeUpdate(encoder, update));
    }
  };

  private readonly sendAwareness = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin !== this) this.sendAwarenessFor([...added, ...updated, ...removed]);
  };

  private sendAwarenessFor(ids: number[]): void {
    // Only ever speak for ourselves; the server drops anything else.
    const own = ids.filter((id) => id === this.options.doc.clientID);
    if (own.length === 0) return;
    const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, own);
    this.send(Frame.Awareness, (encoder) => encoding.writeVarUint8Array(encoder, update));
  }

  private send(type: number, write: (encoder: encoding.Encoder) => void): void {
    // Anything not sent here is recovered by the sync exchange on reconnect.
    if (this.socket?.readyState !== 1) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, type);
    write(encoder);
    this.socket.send(encoding.toUint8Array(encoder));
  }

  private setStatus(status: ConnectionStatus, closeCode?: number): void {
    this.status = status;
    this.options.onStatus?.(status, closeCode);
  }
}
