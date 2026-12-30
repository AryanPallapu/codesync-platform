import { randomUUID } from 'node:crypto';
import type { RunJob, RunStatus } from '@codesync/shared';
import type Docker from 'dockerode';
import { RUNNERS } from './languages.ts';
import { OutputCollector } from './output.ts';
import { createTar } from './tar.ts';

export interface SandboxOptions {
  timeoutMs: number;
  memoryMb: number;
  runtime?: string;
}

export interface SandboxResult {
  status: Extract<RunStatus, 'succeeded' | 'failed' | 'timed_out' | 'out_of_memory'>;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}

const LABEL = 'codesync.sandbox';
const MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * The first line of stdin is the project as a base64 tar. A shell `read` consumes exactly
 * that line, so what follows is left for the program. No host folder is ever mounted.
 */
const UNPACK =
  'set -e; read -r archive; echo "$archive" | base64 -d | tar -x -C /work; unset archive; set +e';

/** Runs untrusted code, each time in a new container that is always deleted. */
export class Sandbox {
  constructor(
    private readonly docker: Docker,
    private readonly options: SandboxOptions,
  ) {}

  /** Download missing images, so that the first user does not have to wait for them. */
  async prepare(): Promise<void> {
    for (const { image } of Object.values(RUNNERS)) {
      try {
        await this.docker.getImage(image).inspect();
      } catch {
        const progress = await this.docker.pull(image);
        await new Promise<void>((resolve, reject) => {
          this.docker.modem.followProgress(progress, (error) =>
            error ? reject(error) : resolve(),
          );
        });
      }
    }
  }

  /** Delete containers that a crashed worker left behind and that are past any time limit. */
  async sweep(): Promise<number> {
    const containers = await this.docker.listContainers({ all: true, filters: { label: [LABEL] } });
    const cutoff = Date.now() / 1000 - 120;
    const stale = containers.filter((c) => c.Created < cutoff);
    await Promise.all(
      stale.map((c) =>
        this.docker
          .getContainer(c.Id)
          .remove({ force: true })
          .catch(() => {}),
      ),
    );
    return stale.length;
  }

  async run(
    job: Pick<RunJob, 'language' | 'entryPath' | 'files' | 'stdin'>,
  ): Promise<SandboxResult> {
    const runner = RUNNERS[job.language];
    const container = await this.docker.createContainer(this.describe(job, runner));
    try {
      const stream = await container.attach({
        stream: true,
        stdin: true,
        stdout: true,
        stderr: true,
        hijack: true,
      });
      const output = new OutputCollector(MAX_OUTPUT_BYTES);
      this.docker.modem.demuxStream(stream, output.stdout, output.stderr);
      // A program may exit without reading its input.
      stream.on('error', () => {});

      const started = performance.now();
      await container.start();
      const exited = container.wait() as Promise<{ StatusCode: number }>;
      stream.write(`${createTar(job.files).toString('base64')}\n`);
      stream.end(job.stdin);

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // Fails only if the container has just exited, which is fine.
        container.kill().catch(() => {});
      }, this.options.timeoutMs + runner.startupMs);
      const { StatusCode: exitCode } = await exited.finally(() => clearTimeout(timer));
      const durationMs = Math.round(performance.now() - started);
      await output.finished(stream);

      const { State } = await container.inspect();
      return {
        status: timedOut
          ? 'timed_out'
          : State.OOMKilled
            ? 'out_of_memory'
            : exitCode === 0
              ? 'succeeded'
              : 'failed',
        exitCode: timedOut ? null : exitCode,
        stdout: output.stdout.toString(),
        stderr: output.stderr.toString(),
        truncated: output.truncated,
        durationMs,
      };
    } finally {
      await container.remove({ force: true, v: true });
    }
  }

  private describe(
    job: Pick<RunJob, 'entryPath'>,
    { image, script }: (typeof RUNNERS)[keyof typeof RUNNERS],
  ): Docker.ContainerCreateOptions {
    const memory = this.options.memoryMb * 1024 * 1024;
    return {
      name: `codesync-run-${randomUUID()}`,
      Image: image,
      Labels: { [LABEL]: 'true' },
      Entrypoint: ['/bin/sh', '-c', `${UNPACK}\n${script}`, 'run'],
      Cmd: [job.entryPath],
      WorkingDir: '/work',
      User: '65534:65534', // nobody
      Env: ['HOME=/tmp', 'LANG=C.UTF-8'],
      OpenStdin: true,
      StdinOnce: true,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      NetworkDisabled: true,
      HostConfig: {
        NetworkMode: 'none',
        Memory: memory,
        MemorySwap: memory, // Equal to Memory, which means no swap.
        NanoCpus: 1_000_000_000,
        PidsLimit: 64,
        ReadonlyRootfs: true,
        // Files live in memory, count towards the memory cap, and vanish with the container.
        Tmpfs: {
          '/work': 'rw,nosuid,nodev,size=16m,mode=1777',
          '/tmp': 'rw,nosuid,nodev,size=64m,mode=1777',
        },
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Ulimits: [{ Name: 'nofile', Soft: 256, Hard: 256 }],
        IpcMode: 'none',
        Runtime: this.options.runtime,
        LogConfig: { Type: 'none', Config: {} },
      },
    };
  }
}
