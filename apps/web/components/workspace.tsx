'use client';

import { hasRole, runnableLanguage, type Run, type User } from '@codesync/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, FolderTree, History, Play, Upload, Users } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { keys, queries } from '@/lib/queries';
import { mergeRun } from '@/lib/runs';
import { useRoom, type Room } from '@/lib/use-room';
import { Editor } from './editor';
import { FilePanel } from './file-panel';
import { PushDialog } from './github-dialog';
import { HistoryDialog } from './history-dialog';
import { RunPanel } from './run-panel';
import { ShareDialog } from './share-dialog';
import { Avatar, Problem, ThemeToggle } from './ui';

type DialogName = 'history' | 'github' | 'share';

export function Workspace({ projectId, user }: { projectId: string; user: User }) {
  const project = useQuery(queries.project(projectId));
  const files = useQuery(queries.files(projectId));
  const runs = useQuery(queries.runs(projectId));
  const features = useQuery(queries.features);
  const room = useRoom(projectId, user);
  const cache = useQueryClient();

  const [picked, setPicked] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const [stdin, setStdin] = useState('');

  // Falls back to the first file, also when somebody deletes the one being viewed.
  const file = files.data?.find((f) => f.id === picked) ?? files.data?.[0] ?? null;
  const fileId = file?.id ?? null;
  const canEdit = !!project.data && hasRole(project.data.role, 'editor');
  const runningOff = features.data?.codeExecution === false;
  const canRun = canEdit && !runningOff && !!file && runnableLanguage(file.path) !== null;

  const openFile = room?.openFile;
  useEffect(() => openFile?.(fileId), [openFile, fileId]);

  const { mutate: startRun, ...run } = useMutation({
    mutationFn: () => api<Run>('POST', `/projects/${projectId}/runs`, { fileId, stdin }),
    onSuccess: (started) =>
      cache.setQueryData<Run[]>(keys.runs(projectId), (list) => mergeRun(list, started)),
  });
  const onRun = useCallback(() => {
    if (canRun) startRun();
  }, [canRun, startRun]);

  if (project.isError) {
    return (
      <main className="mx-auto max-w-md space-y-4 px-6 py-24">
        <h1 className="text-3xl font-extrabold tracking-tight">This project is not available</h1>
        <p className="text-muted">
          It may have been deleted, or you may not have access. Its owner can send you a link.
        </p>
        <Link className="button" href="/">
          Go to your projects
        </Link>
      </main>
    );
  }
  if (!project.data || !room) return null;

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_1fr]">
      <header className="flex min-h-13 items-center gap-1 border-b border-line px-2">
        <Link className="icon-button" href="/" aria-label="Back to projects" title="Projects">
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <h1 className="mr-2 min-w-0 truncate text-lg font-bold">{project.data.name}</h1>
        <People people={room.people} />
        <div className="ml-auto flex items-center gap-1">
          <ToolbarButton label="History" icon={History} onClick={() => setDialog('history')} />
          {canEdit && (
            <ToolbarButton
              label="Push to GitHub"
              icon={Upload}
              onClick={() => setDialog('github')}
            />
          )}
          <ToolbarButton label="Share" icon={Users} onClick={() => setDialog('share')} />
          <ThemeToggle />
        </div>
      </header>

      <ConnectionNotice room={room} />

      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] max-md:grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[15rem_minmax(0,1fr)]">
        <aside
          className={`min-h-0 border-line bg-panel md:block md:border-r ${showFiles ? 'max-md:max-h-56 max-md:border-b' : 'max-md:hidden'}`}
        >
          <FilePanel
            projectId={projectId}
            files={files.data ?? []}
            people={room.people}
            selected={fileId}
            canEdit={canEdit}
            onSelect={(id) => {
              setPicked(id);
              setShowFiles(false);
            }}
          />
        </aside>
        <main className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] max-md:row-start-2 grid-rows-[auto_minmax(0,3fr)_minmax(9rem,2fr)]">
          <div className="flex min-h-12 items-center gap-2 border-b border-line px-2 md:pl-4">
            <button
              className="icon-button md:hidden"
              aria-label="Show files"
              aria-expanded={showFiles}
              onClick={() => setShowFiles(!showFiles)}
            >
              <FolderTree className="size-5" aria-hidden />
            </button>
            <span className="min-w-0 truncate" data-testid="open-file">
              {file?.path}
            </span>
            {!canEdit && <span className="shrink-0 text-muted">View only</span>}
            {canEdit && (
              <button
                className="button button-primary ml-auto"
                disabled={!canRun || run.isPending}
                title={
                  runningOff
                    ? 'Running code is turned off in this demo'
                    : canRun
                      ? 'Run (Ctrl or Cmd + Enter)'
                      : 'Open a .py, .js or .java file to run it'
                }
                onClick={onRun}
              >
                <Play className="size-4 fill-current" aria-hidden />
                Run
              </button>
            )}
          </div>
          <div className="min-h-0">
            {file ? (
              <Editor
                key={file.id}
                room={room}
                fileId={file.id}
                path={file.path}
                readOnly={!canEdit || room.status === 'closed'}
                onRun={onRun}
              />
            ) : (
              <p className="p-6 text-muted">
                {files.isPending ? 'Loading files…' : 'Open or create a file to start.'}
              </p>
            )}
          </div>
          <div className="min-h-0 border-t border-line">
            <RunPanel
              runningOff={runningOff}
              runs={runs.data ?? []}
              error={run.error ?? runs.error}
              stdin={stdin}
              canEdit={canEdit}
              onStdin={setStdin}
            />
          </div>
        </main>
      </div>

      {dialog === 'history' && (
        <HistoryDialog
          projectId={projectId}
          room={room}
          files={files.data ?? []}
          canEdit={canEdit}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'github' && <PushDialog projectId={projectId} onClose={() => setDialog(null)} />}
      {dialog === 'share' && (
        <ShareDialog
          projectId={projectId}
          user={user}
          isOwner={project.data.role === 'owner'}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function ToolbarButton({
  label,
  icon: Icon,
  onClick,
}: {
  label: string;
  icon: typeof History;
  onClick: () => void;
}) {
  return (
    <button
      className="button max-lg:border-0 max-lg:bg-transparent max-lg:px-2"
      title={label}
      onClick={onClick}
    >
      <Icon className="size-4.5" aria-hidden />
      <span className="max-lg:sr-only">{label}</span>
    </button>
  );
}

/** One avatar per person, however many tabs they have open. */
function People({ people }: { people: Room['people'] }) {
  const unique = [...new Map(people.map(({ user }) => [user.id, user])).values()];
  const shown = unique.slice(0, 5);
  return (
    <ul aria-label="People here now" className="flex shrink-0 items-center -space-x-1.5">
      {shown.map((person) => (
        <li key={person.id}>
          <Avatar name={person.name} color={person.color} />
          <span className="sr-only">{person.name}</span>
        </li>
      ))}
      {unique.length > shown.length && (
        <li className="pl-3 text-sm text-muted">{unique.length - shown.length} more</li>
      )}
    </ul>
  );
}

function ConnectionNotice({ room }: { room: Room }) {
  if (room.status === 'closed') {
    return (
      <div className="border-b border-line bg-panel px-4 py-2">
        <Problem error={new Error(room.closedBecause ?? '')} />
      </div>
    );
  }
  if (room.status === 'offline') {
    return (
      <p role="status" className="border-b border-line bg-panel px-4 py-2">
        Reconnecting. You can keep typing, and your changes will be sent when the connection is
        back.
      </p>
    );
  }
  return <div />;
}
