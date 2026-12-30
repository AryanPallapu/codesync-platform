import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { LANGUAGES, ROLES, RUN_STATUSES } from '@codesync/shared';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const role = pgEnum('role', ROLES);
export const language = pgEnum('language', LANGUAGES);
export const runStatus = pgEnum('run_status', RUN_STATUSES);

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text().notNull(),
    name: text().notNull(),
    passwordHash: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_key').on(sql`lower(${t.email})`)],
);

/** Only a hash of the token is stored, so a leaked table cannot be used to sign in. */
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.userId)],
);

export const projects = pgTable('projects', {
  id: id(),
  name: text().notNull(),
  /** Encoded Yjs document holding the text of every file, keyed by file id. */
  docState: bytea(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

const projectId = () =>
  uuid()
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' });

export const members = pgTable(
  'members',
  {
    projectId: projectId(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: role().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index().on(t.userId)],
);

export const invites = pgTable('invites', {
  tokenHash: text().primaryKey(),
  projectId: projectId(),
  role: role().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
});

export const files = pgTable(
  'files',
  { id: id(), projectId: projectId(), path: text().notNull(), createdAt: createdAt() },
  (t) => [uniqueIndex().on(t.projectId, t.path)],
);

export const versions = pgTable(
  'versions',
  {
    id: id(),
    projectId: projectId(),
    message: text().notNull(),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId, t.createdAt)],
);

export const versionFiles = pgTable(
  'version_files',
  {
    versionId: uuid()
      .notNull()
      .references(() => versions.id, { onDelete: 'cascade' }),
    path: text().notNull(),
    content: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.path] })],
);

export const runs = pgTable(
  'runs',
  {
    id: id(),
    projectId: projectId(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    language: language().notNull(),
    entryPath: text().notNull(),
    status: runStatus().notNull().default('queued'),
    exitCode: integer(),
    stdout: text().notNull().default(''),
    stderr: text().notNull().default(''),
    truncated: boolean().notNull().default(false),
    durationMs: integer(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId, t.createdAt)],
);
