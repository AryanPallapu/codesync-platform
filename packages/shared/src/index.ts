/** Contracts shared by the server, the worker and the web app. */
import { z } from 'zod';

// --- Roles ---------------------------------------------------------------

export const ROLES = ['viewer', 'editor', 'owner'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export function hasRole(actual: Role, required: Role): boolean {
  return ROLES.indexOf(actual) >= ROLES.indexOf(required);
}

// --- Languages -----------------------------------------------------------

export const LANGUAGES = ['python', 'javascript', 'java'] as const;
export const languageSchema = z.enum(LANGUAGES);
export type Language = z.infer<typeof languageSchema>;

const RUNNABLE: Record<string, Language> = { py: 'python', js: 'javascript', java: 'java' };

/** The language a file can be executed as, or null when it cannot be run. */
export function runnableLanguage(path: string): Language | null {
  return RUNNABLE[path.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

// --- Files ---------------------------------------------------------------

export const MAX_FILES = 100;
export const MAX_FILE_CHARS = 200_000;
/** Everything sent to a sandbox, or imported, must fit in this. */
export const MAX_PROJECT_CHARS = 500_000;

const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._ -]+$/;

/** A relative path that is safe to write inside a sandbox and to push to GitHub. */
export const pathSchema = z
  .string()
  .trim()
  .min(1, 'Enter a file name')
  .max(200, 'That path is too long')
  .refine((path) => path.split('/').every((part) => SEGMENT.test(part) && part === part.trim()), {
    message: 'Use letters, numbers, dots, dashes, underscores and spaces, with / between folders',
  })
  .refine((path) => path.split('/')[0]?.toLowerCase() !== '.git', { message: '.git is reserved' });

/** True when one path would need the other to be a folder, such as "a" and "a/b.py". */
export function pathsConflict(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

// --- API payloads --------------------------------------------------------

export const credentialsSchema = z.object({
  email: z.email('Enter a valid email address').max(254).toLowerCase(),
  password: z.string().min(1, 'Enter your password').max(200),
});

export const registerSchema = credentialsSchema.extend({
  name: z.string().trim().min(1, 'Enter your name').max(60),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
});

/** What this installation offers. */
export const featuresSchema = z.object({ codeExecution: z.boolean(), guests: z.boolean() });
export type Features = z.infer<typeof featuresSchema>;

export const userSchema = z.object({ id: z.uuid(), email: z.string(), name: z.string() });
export type User = z.infer<typeof userSchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: roleSchema,
  updatedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectNameSchema = z.string().trim().min(1, 'Enter a name').max(80);

export const fileSchema = z.object({ id: z.uuid(), path: z.string() });
export type ProjectFile = z.infer<typeof fileSchema>;

export const memberSchema = z.object({ userId: z.uuid(), name: z.string(), role: roleSchema });
export type Member = z.infer<typeof memberSchema>;

export const versionSchema = z.object({
  id: z.uuid(),
  message: z.string(),
  author: z.string(),
  createdAt: z.iso.datetime(),
});
export type Version = z.infer<typeof versionSchema>;

export const versionFileSchema = z.object({ path: z.string(), content: z.string() });
export type VersionFile = z.infer<typeof versionFileSchema>;

// --- Code execution ------------------------------------------------------

export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  'out_of_memory',
  'error',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const runSchema = z.object({
  id: z.uuid(),
  entryPath: z.string(),
  language: languageSchema,
  author: z.string(),
  status: runStatusSchema,
  exitCode: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
});
export type Run = z.infer<typeof runSchema>;

export const RUN_QUEUE = 'code-runs';

export const runJobSchema = z.object({
  runId: z.uuid(),
  projectId: z.uuid(),
  language: languageSchema,
  entryPath: pathSchema,
  stdin: z.string(),
  files: z.array(versionFileSchema),
});
export type RunJob = z.infer<typeof runJobSchema>;

// --- Real-time protocol --------------------------------------------------

/** First byte of every binary WebSocket frame. */
export const Frame = { Sync: 0, Awareness: 1, Event: 2 } as const;

/** Tells clients which server state changed. Carries no data beyond that, except for runs. */
export const roomEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('files') }),
  z.object({ type: z.literal('members') }),
  z.object({ type: z.literal('versions') }),
  z.object({ type: z.literal('run'), run: runSchema }),
]);
export type RoomEvent = z.infer<typeof roomEventSchema>;

/** Redis channel for the events above. */
export const eventChannel = (projectId: string): string => `codesync:events:${projectId}`;

/** WebSocket close codes used by rooms. */
export const CloseCode = {
  Unauthorized: 4401,
  Forbidden: 4403,
  /** The person's role changed: reconnect to get the new one. */
  AccessChanged: 4409,
  TooLarge: 4413,
} as const;

/** What each participant publishes about themselves. */
export interface Presence {
  user: { id: string; name: string; color: string };
  fileId: string | null;
}

export const PRESENCE_COLORS = [
  '#e4572e',
  '#2e86ab',
  '#8f5bd6',
  '#2a9d6f',
  '#d19a00',
  '#d6457f',
  '#5a78e0',
  '#0f8b8d',
] as const;

/** The same person gets the same colour everywhere. */
export function presenceColor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length] ?? PRESENCE_COLORS[0];
}
