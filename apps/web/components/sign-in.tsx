'use client';

import type { User } from '@codesync/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { keys, queries as fetches } from '@/lib/queries';
import { Demo } from './demo';
import { Field, Problem, ThemeToggle, Wordmark } from './ui';

export function SignIn({ notice }: { notice?: string }) {
  const [creating, setCreating] = useState(false);
  const queries = useQueryClient();
  const submit = useMutation({
    mutationFn: (form: FormData) =>
      api<User>('POST', creating ? '/auth/register' : '/auth/login', Object.fromEntries(form)),
    onSuccess: (user) => queries.setQueryData(keys.me, user),
  });

  const features = useQuery(fetches.features);
  const visit = useMutation({
    mutationFn: () => api<User>('POST', '/auth/guest'),
    onSuccess: (user) => queries.setQueryData(keys.me, user),
  });

  return (
    <div className="grid min-h-dvh lg:grid-cols-[3fr_2fr]">
      <section className="flex flex-col justify-between gap-10 bg-panel p-6 sm:p-10 lg:p-14">
        <Wordmark />
        <div>
          <h1 className="max-w-[16ch] text-[clamp(2rem,4.6vw,3.6rem)] leading-[1.05] font-extrabold tracking-tight">
            Same file, same time
          </h1>
          <p className="mt-4 max-w-[46ch] text-lg text-muted">
            Open a project, share a link, and write Python, JavaScript or Java together. Run it, and
            everyone sees the result.
          </p>
        </div>
        <Demo />
      </section>

      <section className="flex flex-col p-6 sm:p-10">
        <div className="self-end">
          <ThemeToggle />
        </div>
        <div className="m-auto w-full max-w-sm py-8">
          {features.data?.guests && (
            <div className="mb-8 space-y-3 border-b border-line pb-8">
              <h2 className="text-2xl font-bold">Try it now</h2>
              <p className="text-muted">
                {notice
                  ? 'You have been invited to a project. No account needed.'
                  : 'No account needed. To see two people at once, share the project and open the link in a private window.'}
              </p>
              <Problem error={visit.error} />
              <button
                type="button"
                className="button button-primary min-h-11 w-full"
                disabled={visit.isPending}
                onClick={() => visit.mutate()}
              >
                Continue as a guest
              </button>
              <p className="text-sm text-muted">
                This is a demo: accounts and projects are deleted whenever it restarts.
              </p>
            </div>
          )}
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit.mutate(new FormData(event.currentTarget));
            }}
          >
            <h2 className="text-2xl font-bold">{creating ? 'Create an account' : 'Sign in'}</h2>
            {notice && !features.data?.guests && <p className="text-muted">{notice}</p>}
            {creating && (
              <Field label="Name" name="name" autoComplete="name" required maxLength={60} />
            )}
            <Field label="Email" name="email" type="email" autoComplete="email" required />
            <Field
              label="Password"
              name="password"
              type="password"
              required
              minLength={creating ? 10 : undefined}
              autoComplete={creating ? 'new-password' : 'current-password'}
              hint={creating ? 'At least 10 characters' : undefined}
            />
            <Problem error={submit.error} />
            <button
              className={`button min-h-11 w-full ${features.data?.guests ? '' : 'button-primary'}`}
              disabled={submit.isPending}
            >
              {creating ? 'Create account' : 'Sign in'}
            </button>
            <p className="text-muted">
              {creating ? 'Already have an account?' : 'New here?'}{' '}
              <button
                type="button"
                className="font-semibold text-action underline underline-offset-4"
                onClick={() => {
                  setCreating(!creating);
                  submit.reset();
                }}
              >
                {creating ? 'Sign in' : 'Create an account'}
              </button>
            </p>
          </form>
        </div>
      </section>
    </div>
  );
}
