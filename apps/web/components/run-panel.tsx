'use client';

import type { Run, RunStatus } from '@codesync/shared';
import { useState } from 'react';
import { Problem } from './ui';

const STATUS: Record<RunStatus, { text: string; tone: string }> = {
  queued: { text: 'Waiting to start', tone: 'text-muted' },
  running: { text: 'Running', tone: 'text-muted' },
  succeeded: { text: 'Finished', tone: 'text-good' },
  failed: { text: 'Failed', tone: 'text-bad' },
  timed_out: { text: 'Stopped after running too long', tone: 'text-bad' },
  out_of_memory: { text: 'Stopped for using too much memory', tone: 'text-bad' },
  error: { text: 'Could not run', tone: 'text-bad' },
};

/** Results everyone in the room can see, and the input for the next run. */
export function RunPanel({
  runs,
  error,
  stdin,
  canEdit,
  runningOff,
  onStdin,
}: {
  runs: Run[];
  error: unknown;
  stdin: string;
  canEdit: boolean;
  runningOff: boolean;
  onStdin: (value: string) => void;
}) {
  const [picked, setPicked] = useState<{ id: string; newest?: string } | null>(null);
  const newest = runs[0];
  // Show an older run only until a new one starts.
  const run = (picked?.newest === newest?.id && runs.find((r) => r.id === picked?.id)) || newest;

  if (runningOff) {
    return (
      <section aria-label="Results" className="h-full space-y-2 overflow-auto bg-panel px-4 py-3">
        <p className="font-semibold">Running code is turned off in this demo</p>
        <p className="max-w-[70ch] text-muted">
          Each run needs its own locked-down container, which this free server cannot provide.{' '}
          <a
            className="font-semibold text-action underline"
            href="https://github.com/AryanPallapu/codesync-platform#readme"
            target="_blank"
            rel="noreferrer"
          >
            See it working on GitHub
          </a>
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Results" className="grid h-full min-h-0 grid-rows-[1fr_auto] bg-panel">
      <div className="min-h-0 overflow-auto px-4 py-3" aria-live="polite">
        <Problem error={error} />
        {run ? (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className={`font-semibold ${STATUS[run.status].tone}`} data-testid="run-status">
                {STATUS[run.status].text}
              </span>
              <span className="text-muted">
                {run.entryPath}, run by {run.author}
                {run.durationMs !== null && ` in ${(run.durationMs / 1000).toFixed(1)} s`}
                {run.status === 'failed' && run.exitCode !== null && ` (exit code ${run.exitCode})`}
              </span>
              {runs.length > 1 && (
                <select
                  aria-label="Show another run"
                  className="ml-auto max-w-52 rounded border border-line bg-page px-2 py-1 text-sm"
                  value={run.id}
                  onChange={(e) => setPicked({ id: e.target.value, newest: newest?.id })}
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {new Date(r.createdAt).toLocaleTimeString()} {r.entryPath}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <pre
              data-testid="run-output"
              className="font-mono text-sm/6 break-words whitespace-pre-wrap"
            >
              {run.stdout}
              {run.stderr && <span className="text-bad">{run.stderr}</span>}
            </pre>
            {run.truncated && (
              <p className="text-muted">Only the first 64 KB of output is shown.</p>
            )}
            {run.status === 'succeeded' && !run.stdout && !run.stderr && (
              <p className="text-muted">It printed nothing.</p>
            )}
          </>
        ) : (
          !error && (
            <p className="text-muted">
              {canEdit
                ? 'Run a .py, .js or .java file and everyone here sees the result.'
                : 'Results appear here when somebody runs a file.'}
            </p>
          )
        )}
      </div>
      {canEdit && (
        <label className="flex items-start gap-3 border-t border-line px-4 py-2">
          <span className="pt-1 font-semibold">Input</span>
          <textarea
            className="min-h-8 flex-1 resize-y rounded border border-line bg-page px-2 py-1 font-mono text-sm"
            rows={1}
            maxLength={10_000}
            placeholder="Text the program reads from standard input"
            value={stdin}
            onChange={(e) => onStdin(e.target.value)}
          />
        </label>
      )}
    </section>
  );
}
