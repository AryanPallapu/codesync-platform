'use client';

import { ProjectList } from '@/components/project-list';
import { RequireUser } from '@/components/require-user';

export default function Home() {
  return <RequireUser>{(user) => <ProjectList user={user} />}</RequireUser>;
}
