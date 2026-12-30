'use client';

import { use } from 'react';
import { RequireUser } from '@/components/require-user';
import { Workspace } from '@/components/workspace';

export default function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = use(params);
  return <RequireUser>{(user) => <Workspace projectId={projectId} user={user} />}</RequireUser>;
}
