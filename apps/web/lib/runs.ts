import type { Run } from '@codesync/shared';

/** Newest first. Events can arrive out of order, so a finished run never goes back. */
export function mergeRun(runs: Run[] = [], incoming: Run): Run[] {
  const existing = runs.find((run) => run.id === incoming.id);
  if (!existing) return [incoming, ...runs];
  if (rank(incoming) < rank(existing)) return runs;
  return runs.map((run) => (run.id === incoming.id ? incoming : run));
}

const rank = ({ status }: Run) => (status === 'queued' ? 0 : status === 'running' ? 1 : 2);
