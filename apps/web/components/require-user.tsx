'use client';

import type { User } from '@codesync/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { queries } from '@/lib/queries';
import { SignIn } from './sign-in';
import { Problem } from './ui';

/** Shows the sign-in page in place until there is a user, so links keep working. */
export function RequireUser({
  notice,
  children,
}: {
  notice?: string;
  children: (user: User) => ReactNode;
}) {
  const me = useQuery(queries.me);
  if (me.isPending) return null;
  if (me.isError) {
    return (
      <main className="p-10">
        <Problem error={me.error} />
      </main>
    );
  }
  return me.data ? children(me.data) : <SignIn notice={notice} />;
}
