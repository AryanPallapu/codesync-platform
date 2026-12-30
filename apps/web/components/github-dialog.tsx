'use client';

import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { parseRepository } from '@/lib/repository';
import { Dialog, Field, Problem } from './ui';

/** Repository, branch and token, shared by import and push. */
export function RepositoryFields({
  action,
  tokenHint,
  tokenRequired = false,
  pending,
  error,
  onSubmit,
  children,
}: {
  action: string;
  tokenHint: string;
  tokenRequired?: boolean;
  pending: boolean;
  error: unknown;
  onSubmit: (body: object) => void;
  children?: ReactNode;
}) {
  const [invalid, setInvalid] = useState<Error | null>(null);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { repository, token, ...rest } = Object.fromEntries(
          new FormData(event.currentTarget),
        ) as Record<string, string>;
        const parsed = parseRepository(repository ?? '');
        setInvalid(parsed ? null : new Error('Enter a repository as owner/name'));
        if (parsed) onSubmit({ ...rest, ...parsed, ...(token ? { token } : {}) });
      }}
    >
      <Field
        label="Repository"
        name="repository"
        placeholder="owner/name"
        required
        autoFocus
        autoComplete="off"
      />
      <Field label="Branch" name="branch" defaultValue="main" required />
      {children}
      <Field
        label="Access token"
        name="token"
        type="password"
        autoComplete="off"
        required={tokenRequired}
        hint={tokenHint}
      />
      <Problem error={invalid ?? error} />
      <button className="button button-primary" disabled={pending}>
        {action}
      </button>
    </form>
  );
}

export function PushDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const push = useMutation({
    mutationFn: (body: object) =>
      api<{ url: string }>('POST', `/projects/${projectId}/github/push`, body),
  });
  return (
    <Dialog title="Push to GitHub" onClose={onClose}>
      {push.data ? (
        <p>
          Pushed.{' '}
          <a
            className="font-semibold text-action underline"
            href={push.data.url}
            target="_blank"
            rel="noreferrer"
          >
            View the commit
          </a>
        </p>
      ) : (
        <>
          <p className="mb-4 text-muted">
            Adds one commit with every file in this project. Other files in the repository are left
            alone.
          </p>
          <RepositoryFields
            action="Push"
            tokenRequired
            tokenHint="Needs write access to the repository's contents. Used once, never stored."
            pending={push.isPending}
            error={push.error}
            onSubmit={(body) => push.mutate(body)}
          >
            <Field label="Commit message" name="message" required maxLength={500} />
          </RepositoryFields>
        </>
      )}
    </Dialog>
  );
}
