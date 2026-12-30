import type {
  Features,
  Member,
  Project,
  ProjectFile,
  Run,
  User,
  Version,
  VersionFile,
} from '@codesync/shared';
import { queryOptions } from '@tanstack/react-query';
import { api, ApiError } from './api';

/** Everything under a project shares its prefix, so it can be refreshed together. */
export const keys = {
  me: ['me'] as const,
  projects: ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  files: (id: string) => ['project', id, 'files'] as const,
  members: (id: string) => ['project', id, 'members'] as const,
  versions: (id: string) => ['project', id, 'versions'] as const,
  runs: (id: string) => ['project', id, 'runs'] as const,
};

export const queries = {
  /** Null when signed out, which is not an error. */
  me: queryOptions({
    queryKey: keys.me,
    staleTime: Infinity,
    queryFn: () =>
      api<User>('GET', '/auth/me').catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
  }),
  features: queryOptions({
    queryKey: ['features'],
    staleTime: Infinity,
    queryFn: () => api<Features>('GET', '/features'),
  }),
  projects: queryOptions({
    queryKey: keys.projects,
    queryFn: () => api<Project[]>('GET', '/projects'),
  }),
  project: (id: string) =>
    queryOptions({
      queryKey: [...keys.project(id), 'detail'],
      queryFn: () => api<Project>('GET', `/projects/${id}`),
    }),
  files: (id: string) =>
    queryOptions({
      queryKey: keys.files(id),
      queryFn: () => api<ProjectFile[]>('GET', `/projects/${id}/files`),
    }),
  members: (id: string) =>
    queryOptions({
      queryKey: keys.members(id),
      queryFn: () => api<Member[]>('GET', `/projects/${id}/members`),
    }),
  versions: (id: string) =>
    queryOptions({
      queryKey: keys.versions(id),
      queryFn: () => api<Version[]>('GET', `/projects/${id}/versions`),
    }),
  versionFiles: (id: string, versionId: string) =>
    queryOptions({
      queryKey: ['version', versionId],
      staleTime: Infinity, // Versions never change.
      queryFn: () => api<VersionFile[]>('GET', `/projects/${id}/versions/${versionId}/files`),
    }),
  runs: (id: string) =>
    queryOptions({
      queryKey: keys.runs(id),
      queryFn: () => api<Run[]>('GET', `/projects/${id}/runs`),
    }),
};
