'use client';

import type { ProjectFile } from '@codesync/shared';
import { useMutation } from '@tanstack/react-query';
import { FilePlus2, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Room } from '@/lib/use-room';
import { Dialog, Field, Problem } from './ui';

type Action = { kind: 'create' } | { kind: 'rename' | 'delete'; file: ProjectFile };

/** Every file, with a coloured mark for each person who has it open. */
export function FilePanel({
  projectId,
  files,
  people,
  selected,
  canEdit,
  onSelect,
}: {
  projectId: string;
  files: ProjectFile[];
  people: Room['people'];
  selected: string | null;
  canEdit: boolean;
  onSelect: (fileId: string) => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  return (
    <nav aria-label="Files" className="flex h-full flex-col">
      <div className="flex min-h-12 items-center justify-between border-b border-line pr-1.5 pl-4">
        <h2 className="font-semibold">Files</h2>
        {canEdit && (
          <button
            className="icon-button"
            aria-label="New file"
            title="New file"
            onClick={() => setAction({ kind: 'create' })}
          >
            <FilePlus2 className="size-5" aria-hidden />
          </button>
        )}
      </div>
      {files.length === 0 && (
        <p className="p-4 text-muted">
          {canEdit ? 'Create a file to start, such as main.py.' : 'There are no files yet.'}
        </p>
      )}
      <ul className="flex-1 overflow-y-auto py-1.5">
        {files.map((file) => {
          const here = people.filter((p) => p.fileId === file.id);
          const current = file.id === selected;
          return (
            <li
              key={file.id}
              className={`group flex items-center border-l-3 pr-1 ${current ? 'border-action bg-raised' : 'border-transparent hover:bg-raised/60'}`}
            >
              <button
                aria-current={current}
                className="flex min-h-9 min-w-0 flex-1 items-center gap-2 pl-3 text-left"
                onClick={() => onSelect(file.id)}
              >
                <FileName path={file.path} />
                <span className="ml-auto flex shrink-0 gap-0.5 pr-1">
                  {here.map(({ clientId, user }) => (
                    <span
                      key={clientId}
                      role="img"
                      aria-label={`${user.name} is here`}
                      title={`${user.name} is here`}
                      className="h-4 w-1 rounded-full"
                      style={{ background: user.color }}
                    />
                  ))}
                </span>
              </button>
              {canEdit && (
                <span
                  className={`${current ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'}`}
                >
                  <button
                    className="p-1.5 text-muted hover:text-text"
                    aria-label={`Rename ${file.path}`}
                    title="Rename"
                    onClick={() => setAction({ kind: 'rename', file })}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </button>
                  <button
                    className="p-1.5 text-muted hover:text-bad"
                    aria-label={`Delete ${file.path}`}
                    title="Delete"
                    onClick={() => setAction({ kind: 'delete', file })}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {action && (
        <FileDialog
          projectId={projectId}
          action={action}
          onClose={() => setAction(null)}
          onCreated={onSelect}
        />
      )}
    </nav>
  );
}

function FileName({ path }: { path: string }) {
  const slash = path.lastIndexOf('/') + 1;
  return (
    <span className="truncate" title={path}>
      <span className="text-muted">{path.slice(0, slash)}</span>
      {path.slice(slash)}
    </span>
  );
}

function FileDialog({
  projectId,
  action,
  onClose,
  onCreated,
}: {
  projectId: string;
  action: Action;
  onClose: () => void;
  onCreated: (fileId: string) => void;
}) {
  const url = `/projects/${projectId}/files`;
  const save = useMutation({
    mutationFn: async (path: string) => {
      if (action.kind === 'create') {
        onCreated((await api<ProjectFile>('POST', url, { path })).id);
      } else if (action.kind === 'rename') {
        await api('PATCH', `${url}/${action.file.id}`, { path });
      } else {
        await api('DELETE', `${url}/${action.file.id}`);
      }
    },
    onSuccess: onClose,
  });

  if (action.kind === 'delete') {
    return (
      <Dialog title={`Delete ${action.file.path}?`} onClose={onClose}>
        <p className="mb-4 text-muted">
          It disappears for everyone. You can get it back only from a saved version.
        </p>
        <Problem error={save.error} />
        <button
          className="button border-bad text-bad"
          disabled={save.isPending}
          onClick={() => save.mutate('')}
        >
          Delete file
        </button>
      </Dialog>
    );
  }
  const creating = action.kind === 'create';
  return (
    <Dialog title={creating ? 'New file' : 'Rename file'} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(new FormData(event.currentTarget).get('path') as string);
        }}
      >
        <Field
          label="Path"
          name="path"
          required
          autoFocus
          autoComplete="off"
          spellCheck={false}
          defaultValue={creating ? '' : action.file.path}
          placeholder="main.py"
          hint="Use / to put it in a folder"
        />
        <Problem error={save.error} />
        <button className="button button-primary" disabled={save.isPending}>
          {creating ? 'Create file' : 'Rename file'}
        </button>
      </form>
    </Dialog>
  );
}
