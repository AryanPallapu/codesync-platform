'use client';

import type { Project, User } from '@codesync/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { queries } from '@/lib/queries';
import { RepositoryFields } from './github-dialog';
import { Dialog, Field, Problem, ThemeToggle, Wordmark } from './ui';

const ROLE_TEXT = { owner: 'You own this', editor: 'You can edit', viewer: 'You can view' };
const dates = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectList({ user }: { user: User }) {
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null);
  const projects = useQuery(queries.projects);
  const cache = useQueryClient();
  const signOut = useMutation({
    mutationFn: () => api('POST', '/auth/logout'),
    onSuccess: () => {
      cache.clear();
      window.location.assign('/');
    },
  });

  return (
    <>
      <header className="flex items-center gap-2 border-b border-line px-4 py-2 sm:px-8">
        <Wordmark />
        <span className="ml-auto truncate text-muted">{user.name}</span>
        <ThemeToggle />
        <button className="button" onClick={() => signOut.mutate()}>
          Sign out
        </button>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-8">
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <h1 className="mr-auto text-3xl font-extrabold tracking-tight">Projects</h1>
          <button className="button" onClick={() => setDialog('import')}>
            Import from GitHub
          </button>
          <button className="button button-primary" onClick={() => setDialog('new')}>
            New project
          </button>
        </div>
        <Problem error={projects.error} />
        {projects.data?.length === 0 && (
          <p className="border-t border-line py-6 text-muted">
            Nothing here yet. Create a project, or ask a teammate for an invitation link.
          </p>
        )}
        <ul className="divide-y divide-line border-y border-line empty:border-0">
          {projects.data?.map((project) => (
            <li key={project.id}>
              <Link
                href={`/p/${project.id}`}
                className="flex flex-wrap items-baseline gap-x-6 px-2 py-4 hover:bg-panel"
              >
                <span className="mr-auto text-lg font-semibold">{project.name}</span>
                <span className="text-muted">{ROLE_TEXT[project.role]}</span>
                <time dateTime={project.updatedAt} className="text-muted sm:w-48 sm:text-right">
                  {dates.format(new Date(project.updatedAt))}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      </main>
      {dialog === 'new' && <NewProject onClose={() => setDialog(null)} />}
      {dialog === 'import' && <ImportProject onClose={() => setDialog(null)} />}
    </>
  );
}

function NewProject({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const create = useMutation({
    mutationFn: (form: FormData) => api<Project>('POST', '/projects', Object.fromEntries(form)),
    onSuccess: ({ id }) => router.push(`/p/${id}`),
  });
  return (
    <Dialog title="New project" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(new FormData(event.currentTarget));
        }}
      >
        <Field label="Name" name="name" required maxLength={80} autoFocus />
        <Problem error={create.error} />
        <button className="button button-primary" disabled={create.isPending}>
          Create project
        </button>
      </form>
    </Dialog>
  );
}

function ImportProject({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [result, setResult] = useState<{ project: Project; skipped: number } | null>(null);
  const load = useMutation({
    mutationFn: (body: object) =>
      api<{ project: Project; skipped: number }>('POST', '/github/import', body),
    onSuccess: (data) => {
      if (data.skipped === 0) router.push(`/p/${data.project.id}`);
      else setResult(data);
    },
  });
  return (
    <Dialog title="Import from GitHub" onClose={onClose}>
      {result ? (
        <div className="space-y-4">
          <p>
            Imported. {result.skipped} {result.skipped === 1 ? 'file was' : 'files were'} left out
            because of being binary, too large, or having an unsupported name.
          </p>
          <Link className="button button-primary" href={`/p/${result.project.id}`}>
            Open project
          </Link>
        </div>
      ) : (
        <RepositoryFields
          action="Import"
          tokenHint="Only for private repositories. Used once, never stored."
          pending={load.isPending}
          error={load.error}
          onSubmit={(body) => load.mutate(body)}
        />
      )}
    </Dialog>
  );
}
