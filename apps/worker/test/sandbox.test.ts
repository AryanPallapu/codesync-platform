/** Runs real, hostile programs in real containers. Needs Docker. */
import Docker from 'dockerode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Language } from '@codesync/shared';
import { Sandbox } from '../src/sandbox.ts';

const docker = new Docker();
const sandbox = new Sandbox(docker, { timeoutMs: 3000, memoryMb: 256 });

const run = (language: Language, entryPath: string, content: string, stdin = '') =>
  sandbox.run({ language, entryPath, stdin, files: [{ path: entryPath, content }] });
const python = (content: string, stdin?: string) => run('python', 'main.py', content, stdin);

beforeAll(() => sandbox.prepare(), 300_000);

afterAll(async () => {
  const left = await docker.listContainers({ all: true, filters: { label: ['codesync.sandbox'] } });
  expect(left).toEqual([]);
});

describe('languages', () => {
  it('runs Python with input and imports from the project', async () => {
    const result = await sandbox.run({
      language: 'python',
      entryPath: 'app/main.py',
      stdin: 'line one\nline two\n',
      files: [
        { path: 'app/main.py', content: 'import sys, helper\nprint(helper.up(sys.stdin.read()))' },
        { path: 'app/helper.py', content: 'def up(s): return s.upper()' },
      ],
    });
    expect(result).toMatchObject({ status: 'succeeded', exitCode: 0, stderr: '' });
    expect(result.stdout).toBe('LINE ONE\nLINE TWO\n\n');
  });

  it('runs JavaScript', async () => {
    const code = "console.log(require('fs').readFileSync(0, 'utf8').length)";
    expect(await run('javascript', 'main.js', code, 'four')).toMatchObject({
      status: 'succeeded',
      stdout: '4\n',
    });
  });

  it('compiles Java across files and packages', async () => {
    const result = await sandbox.run({
      language: 'java',
      entryPath: 'shop/Main.java',
      stdin: '',
      files: [
        {
          path: 'shop/Main.java',
          content:
            'package shop;\npublic class Main { public static void main(String[] a) { System.out.println(Price.of(2)); } }',
        },
        {
          path: 'shop/Price.java',
          content: 'package shop;\nclass Price { static int of(int n) { return n * 5; } }',
        },
      ],
    });
    expect(result).toMatchObject({ status: 'succeeded', stdout: '10\n' });
  });

  it('reports compile errors', async () => {
    const result = await run('java', 'Main.java', 'class Main { int x = "text"; }');
    expect(result).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(result.stderr).toContain('incompatible types');
  });

  it('reports the exit code and traceback of a failing program', async () => {
    const result = await python('import sys\nprint("before")\nsys.exit(7)');
    expect(result).toMatchObject({ status: 'failed', exitCode: 7, stdout: 'before\n' });
  });
});

describe('limits', () => {
  it('stops an infinite loop and keeps its output', async () => {
    const result = await python('print("started", flush=True)\nwhile True: pass');
    expect(result).toMatchObject({ status: 'timed_out', exitCode: null, stdout: 'started\n' });
  });

  it('stops a program that takes too much memory', async () => {
    const result = await python('x = []\nwhile True: x.append(bytearray(10_000_000))');
    expect(result.status).toBe('out_of_memory');
  });

  it('caps output', async () => {
    const result = await python('import sys\nfor _ in range(200): sys.stdout.write("x" * 10_000)');
    expect(result.truncated).toBe(true);
    expect(result.stdout).toHaveLength(64 * 1024);
  });

  it('contains a fork bomb', async () => {
    const result = await python(
      'import os\nn = 0\ntry:\n  while True:\n    if os.fork() == 0:\n      import time; time.sleep(30)\n    n += 1\nexcept OSError:\n  print("blocked", n < 64, flush=True)\nos._exit(0)',
    );
    expect(result.stdout).toContain('blocked True');
  });

  it('limits temporary disk space', async () => {
    const result = await python('open("/tmp/big", "wb").write(b"x" * 100_000_000)');
    expect(result.stderr).toContain('No space left on device');
  });
});

describe('isolation', () => {
  it('has no network', async () => {
    const result = await python(
      'import socket\nprint([n for _, n in socket.if_nameindex()])\nsocket.create_connection(("1.1.1.1", 53), 2)',
    );
    expect(result.status).toBe('failed');
    expect(result.stdout).toBe("['lo']\n");
    expect(result.stderr).toContain('Network');
  });

  it('is unprivileged, on a read-only system, without the Docker socket or our secrets', async () => {
    const result = await python(
      [
        'import os',
        'print(os.getuid())',
        'print([l for l in open("/proc/self/status") if l.startswith(("CapEff", "NoNewPrivs"))])',
        'print(os.path.exists("/var/run/docker.sock"))',
        'print(any("DATABASE" in k or "REDIS" in k for k in os.environ))',
        'try: open("/etc/x", "w")',
        'except OSError as e: print(e.strerror)',
      ].join('\n'),
    );
    expect(result.stdout.trim().split('\n')).toEqual([
      '65534',
      "['CapEff:\\t0000000000000000\\n', 'NoNewPrivs:\\t1\\n']",
      'False',
      'False',
      'Read-only file system',
    ]);
  });

  it('leaves nothing behind for the next run', async () => {
    await python('open("/tmp/secret", "w").write("x"); open("/work/secret", "w").write("x")');
    const result = await python('import os\nprint(os.listdir("/tmp"), os.listdir("/work"))');
    expect(result.stdout).toBe("[] ['main.py']\n");
  });
});
