import { Writable } from 'node:stream';

/** Keeps the start of a stream and discards the rest, however much is written. */
class CappedBuffer extends Writable {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly limit: number) {
    super();
  }

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    const room = this.limit - this.size;
    if (chunk.length > room) this.truncated = true;
    if (room > 0) {
      this.chunks.push(chunk.subarray(0, room));
      this.size += Math.min(chunk.length, room);
    }
    done();
  }

  /** NUL is dropped because PostgreSQL text columns cannot store it. */
  override toString(): string {
    return Buffer.concat(this.chunks).toString('utf8').replaceAll('\0', '');
  }
}

export class OutputCollector {
  readonly stdout: CappedBuffer;
  readonly stderr: CappedBuffer;

  constructor(limit: number) {
    this.stdout = new CappedBuffer(limit);
    this.stderr = new CappedBuffer(limit);
  }

  get truncated(): boolean {
    return this.stdout.truncated || this.stderr.truncated;
  }

  /** Wait for output still in flight after the process has exited. */
  async finished(stream: NodeJS.ReadableStream, timeoutMs = 1000): Promise<void> {
    if (!stream.readable) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      stream.once('end', done);
      stream.once('close', done);
    });
  }
}
