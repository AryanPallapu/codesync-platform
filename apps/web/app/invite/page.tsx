'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RequireUser } from '@/components/require-user';
import { Problem, Wordmark } from '@/components/ui';
import { api } from '@/lib/api';

export default function InvitePage() {
  return (
    <RequireUser notice="You have been invited to a project. Sign in or create an account to join.">
      {() => <Accept />}
    </RequireUser>
  );
}

function Accept() {
  const router = useRouter();
  const accept = useMutation({
    // The token is in the fragment, which browsers do not send to servers or in referrers.
    mutationFn: () =>
      api<{ projectId: string }>('POST', '/invites/accept', {
        token: window.location.hash.slice(1),
      }),
    onSuccess: ({ projectId }) => router.replace(`/p/${projectId}`),
  });
  return (
    <main className="mx-auto max-w-md space-y-5 px-6 py-24">
      <Wordmark />
      <h1 className="text-3xl font-extrabold tracking-tight">You have been invited</h1>
      <p className="text-muted">Join to open the project and see who else is there.</p>
      <Problem error={accept.error} />
      {accept.isError ? (
        <p>
          The link may have expired. Ask for a new one, or go to{' '}
          <Link className="font-semibold text-action underline" href="/">
            your projects
          </Link>
          .
        </p>
      ) : (
        <button
          className="button button-primary min-h-11"
          disabled={accept.isPending || accept.isSuccess}
          onClick={() => accept.mutate()}
        >
          Join project
        </button>
      )}
    </main>
  );
}
