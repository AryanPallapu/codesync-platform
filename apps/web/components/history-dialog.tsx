'use client';

import type { ProjectFile } from '@codesync/shared';
import { DiffEditor, type Monaco } from '@monaco-editor/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { queries } from '@/lib/queries';
import type { Room } from '@/lib/use-room';
import { defineThemes, editorFont, useEditorTheme } from './editor';
import { Dialog, Field, Problem } from './ui';

const dates = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function HistoryDialog({
  projectId,
  room,
  files,
  canEdit,
  onClose,
}: {
  projectId: string;
  room: Room;
  files: ProjectFile[];
  canEdit: boolean;
  onClose: () => void;
}) {
  const versions = useQuery(queries.versions(projectId));
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? versions.data?.[0]?.id ?? null;
  const save = useMutation({
    mutationFn: (message: string) =>
      api<{ id: string }>('POST', `/projects/${projectId}/versions`, { message }),
    onSuccess: ({ id }) => setPicked(id),
  });

  return (
    <Dialog title="Version history" wide onClose={onClose}>
      {canEdit && (
        <form
          className="mb-4 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const message = new FormData(form).get('message') as string;
            save.mutate(message, { onSuccess: () => form.reset() });
          }}
        >
          <div className="min-w-60 flex-1">
            <Field
              label="Save the project as it is now"
              name="message"
              placeholder="What changed?"
              required
              maxLength={200}
            />
          </div>
          <button className="button button-primary min-h-10" disabled={save.isPending}>
            Save version
          </button>
        </form>
      )}
      <Problem error={save.error ?? versions.error} />
      {versions.data?.length === 0 && <p className="text-muted">No versions saved yet.</p>}
      {selected && (
        <div className="grid gap-4 md:grid-cols-[15rem_1fr]">
          <ol className="max-h-40 overflow-y-auto border-line md:max-h-[55dvh] md:border-r md:pr-3">
            {versions.data?.map((version) => (
              <li key={version.id}>
                <button
                  aria-current={version.id === selected}
                  className="w-full rounded px-2 py-2 text-left hover:bg-panel aria-[current=true]:bg-panel"
                  onClick={() => setPicked(version.id)}
                >
                  <span className="block font-semibold">{version.message}</span>
                  <span className="block text-sm text-muted">
                    {version.author}, {dates.format(new Date(version.createdAt))}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <Comparison
            key={selected}
            {...{ projectId, room, files, canEdit }}
            versionId={selected}
            onRestored={onClose}
          />
        </div>
      )}
    </Dialog>
  );
}

function Comparison({
  projectId,
  versionId,
  room,
  files,
  canEdit,
  onRestored,
}: {
  projectId: string;
  versionId: string;
  room: Room;
  files: ProjectFile[];
  canEdit: boolean;
  onRestored: () => void;
}) {
  const theme = useEditorTheme();
  const old = useQuery(queries.versionFiles(projectId, versionId));
  const [picked, setPicked] = useState<string | null>(null);
  const restore = useMutation({
    mutationFn: () => api('POST', `/projects/${projectId}/versions/${versionId}/restore`),
    onSuccess: onRestored,
  });
  if (!old.data) return <Problem error={old.error} />;

  const before = new Map(old.data.map((f) => [f.path, f.content]));
  const now = new Map(files.map((f) => [f.path, room.doc.getText(f.id).toJSON()]));
  const changed = [...new Set([...before.keys(), ...now.keys()])]
    .filter((path) => before.get(path) !== now.get(path))
    .sort();
  const path = picked ?? changed[0];

  if (!path) return <p className="text-muted">The project is identical to this version.</p>;
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Changed file"
          className="min-h-9 rounded border border-line bg-page px-2"
          value={path}
          onChange={(e) => setPicked(e.target.value)}
        >
          {changed.map((p) => (
            <option key={p} value={p}>
              {p}
              {!now.has(p) ? ' (deleted since)' : !before.has(p) ? ' (new since)' : ''}
            </option>
          ))}
        </select>
        <span className="mr-auto text-sm text-muted">
          This version on the left, now on the right
        </span>
        {canEdit && (
          <button className="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
            Restore this version
          </button>
        )}
      </div>
      <Problem error={restore.error} />
      <div className="h-[45dvh] border border-line">
        <DiffEditor
          original={before.get(path) ?? ''}
          modified={now.get(path) ?? ''}
          language={languageOf(path)}
          theme={theme}
          beforeMount={(monaco: Monaco) => defineThemes(monaco)}
          options={{
            readOnly: true,
            fontFamily: editorFont,
            fontSize: 14,
            minimap: { enabled: false },
            automaticLayout: true,
          }}
        />
      </div>
    </div>
  );
}

function languageOf(path: string): string {
  const languages: Record<string, string> = { py: 'python', js: 'javascript', java: 'java' };
  return languages[path.split('.').pop() ?? ''] ?? 'plaintext';
}
