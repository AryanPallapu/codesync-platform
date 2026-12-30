import type { Run } from '@codesync/shared';
import { describe, expect, it } from 'vitest';
import { parseRepository } from '../lib/repository';
import { mergeRun } from '../lib/runs';

const run = (id: string, status: Run['status']): Run => ({
  id,
  status,
  entryPath: 'main.py',
  language: 'python',
  author: 'A',
  exitCode: null,
  stdout: '',
  stderr: '',
  truncated: false,
  durationMs: null,
  createdAt: '2026-01-01T00:00:00.000Z',
});

describe('mergeRun', () => {
  it('puts new runs first and updates known ones in place', () => {
    const runs = mergeRun(mergeRun(undefined, run('a', 'queued')), run('b', 'queued'));
    expect(runs.map((r) => r.id)).toEqual(['b', 'a']);
    expect(mergeRun(runs, run('a', 'running')).map((r) => r.status)).toEqual(['queued', 'running']);
  });

  it('ignores an event that arrives late', () => {
    const runs = [run('a', 'succeeded')];
    expect(mergeRun(runs, run('a', 'running'))).toBe(runs);
  });
});

describe('parseRepository', () => {
  it.each([
    'octo/demo',
    'https://github.com/octo/demo',
    'github.com/octo/demo.git',
    ' https://www.github.com/octo/demo/ ',
  ])('reads %s', (value) =>
    expect(parseRepository(value)).toEqual({ owner: 'octo', repo: 'demo' }),
  );

  it.each(['', 'demo', 'https://example.com/octo/demo', 'octo/demo/tree/main'])(
    'refuses %j',
    (value) => expect(parseRepository(value)).toBeNull(),
  );
});
