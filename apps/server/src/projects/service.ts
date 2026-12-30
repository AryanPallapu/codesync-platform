import {
  hasRole,
  MAX_FILE_CHARS,
  MAX_FILES,
  MAX_PROJECT_CHARS,
  pathsConflict,
  type Member,
  type Project,
  type ProjectFile,
  type Role,
  type Version,
  type VersionFile,
} from '@codesync/shared';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import type * as Y from 'yjs';
import type { Hub } from '../collab/hub.ts';
import type { Db, Queryable } from '../db/client.ts';
import { files, invites, members, projects, users, versionFiles, versions } from '../db/schema.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { hashToken, newToken } from '../lib/tokens.ts';

const INVITE_DAYS = 7;
const VERSIONS_SHOWN = 100;

/** Projects, their files, members and history. */
export class ProjectService {
  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
  ) {}

  // --- Access ---

  async roleOf(userId: string, projectId: string): Promise<Role | null> {
    const [row] = await this.db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.projectId, projectId), eq(members.userId, userId)));
    return row?.role ?? null;
  }

  /** Non-members get "not found", so that project ids cannot be probed. */
  async requireRole(userId: string, projectId: string, required: Role): Promise<Role> {
    const role = await this.roleOf(userId, projectId);
    if (!role) throw notFound('Project');
    if (!hasRole(role, required)) throw forbidden();
    return role;
  }

  // --- Projects ---

  async list(userId: string): Promise<Project[]> {
    const rows = await this.db
      .select({
        id: projects.id,
        name: projects.name,
        role: members.role,
        updatedAt: projects.updatedAt,
      })
      .from(members)
      .innerJoin(projects, eq(projects.id, members.projectId))
      .where(eq(members.userId, userId))
      .orderBy(desc(projects.updatedAt));
    return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
  }

  async create(userId: string, name: string, initial: VersionFile[] = []): Promise<Project> {
    checkFileSet(initial);
    const project = await this.db.transaction(async (tx) => {
      const [created] = await tx.insert(projects).values({ name }).returning();
      await tx.insert(members).values({ projectId: created!.id, userId, role: 'owner' });
      return created!;
    });
    if (initial.length > 0) await this.replaceFiles(project.id, initial);
    const { id, updatedAt } = project;
    return { id, name, role: 'owner', updatedAt: updatedAt.toISOString() };
  }

  async get(projectId: string, role: Role): Promise<Project> {
    const [row] = await this.db.select().from(projects).where(eq(projects.id, projectId));
    if (!row) throw notFound('Project');
    return { id: row.id, name: row.name, role, updatedAt: row.updatedAt.toISOString() };
  }

  async rename(projectId: string, name: string): Promise<void> {
    await this.db.update(projects).set({ name }).where(eq(projects.id, projectId));
  }

  async remove(projectId: string): Promise<void> {
    const people = await this.members(projectId);
    await this.db.delete(projects).where(eq(projects.id, projectId));
    await Promise.all(people.map((p) => this.hub.disconnectUser(projectId, p.userId)));
  }

  // --- Files ---

  async files(projectId: string, db: Queryable = this.db): Promise<ProjectFile[]> {
    return db
      .select({ id: files.id, path: files.path })
      .from(files)
      .where(eq(files.projectId, projectId))
      .orderBy(asc(files.path));
  }

  /** Paths with their current text, including edits that are not saved yet. */
  async contents(projectId: string): Promise<VersionFile[]> {
    const list = await this.files(projectId);
    return this.hub.withRoom(projectId, (room) =>
      list.map(({ id, path }) => ({ path, content: room.text(id).toJSON() })),
    );
  }

  async createFile(projectId: string, path: string): Promise<ProjectFile> {
    const file = await this.locked(projectId, async (tx) => {
      const existing = await this.files(projectId, tx);
      if (existing.length >= MAX_FILES) throw badRequest(`A project can hold ${MAX_FILES} files`);
      checkPathFree(path, existing);
      const [row] = await tx.insert(files).values({ projectId, path }).returning();
      return { id: row!.id, path };
    });
    await this.hub.emit(projectId, { type: 'files' });
    return file;
  }

  async renameFile(projectId: string, fileId: string, path: string): Promise<void> {
    await this.locked(projectId, async (tx) => {
      const existing = await this.files(projectId, tx);
      if (!existing.some((f) => f.id === fileId)) throw notFound('File');
      checkPathFree(
        path,
        existing.filter((f) => f.id !== fileId),
      );
      await tx.update(files).set({ path }).where(eq(files.id, fileId));
    });
    await this.hub.emit(projectId, { type: 'files' });
  }

  async deleteFile(projectId: string, fileId: string): Promise<void> {
    const deleted = await this.db
      .delete(files)
      .where(and(eq(files.id, fileId), eq(files.projectId, projectId)))
      .returning({ id: files.id });
    if (deleted.length === 0) throw notFound('File');
    await this.hub.withRoom(projectId, (room) => setText(room.text(fileId), ''));
    await this.hub.emit(projectId, { type: 'files' });
  }

  /** Make the project contain exactly these files. Files that keep their path keep their id. */
  async replaceFiles(projectId: string, wanted: VersionFile[]): Promise<void> {
    checkFileSet(wanted);
    const { ids, removed } = await this.locked(projectId, async (tx) => {
      const byPath = new Map((await this.files(projectId, tx)).map((f) => [f.path, f.id]));
      const kept = new Set(wanted.map((f) => f.path));
      const removed = [...byPath].filter(([path]) => !kept.has(path)).map(([, id]) => id);
      for (const id of removed) await tx.delete(files).where(eq(files.id, id));
      for (const { path } of wanted) {
        if (byPath.has(path)) continue;
        const [row] = await tx.insert(files).values({ projectId, path }).returning();
        byPath.set(path, row!.id);
      }
      return { ids: byPath, removed };
    });
    await this.hub.withRoom(projectId, (room) => {
      for (const id of removed) setText(room.text(id), '');
      // Editors count a line break as one character, so stored text must too.
      for (const { path, content } of wanted) {
        setText(room.text(ids.get(path)!), content.replace(/\r\n?/g, '\n'));
      }
    });
    await this.hub.emit(projectId, { type: 'files' });
  }

  // --- Versions ---

  async versions(projectId: string): Promise<Version[]> {
    const rows = await this.db
      .select({
        id: versions.id,
        message: versions.message,
        author: users.name,
        createdAt: versions.createdAt,
      })
      .from(versions)
      .leftJoin(users, eq(users.id, versions.authorId))
      .where(eq(versions.projectId, projectId))
      .orderBy(desc(versions.createdAt))
      .limit(VERSIONS_SHOWN);
    return rows.map((row) => ({
      ...row,
      author: row.author ?? 'Deleted account',
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async versionFiles(projectId: string, versionId: string): Promise<VersionFile[]> {
    const [version] = await this.db
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.id, versionId), eq(versions.projectId, projectId)));
    if (!version) throw notFound('Version');
    return this.db
      .select({ path: versionFiles.path, content: versionFiles.content })
      .from(versionFiles)
      .where(eq(versionFiles.versionId, versionId))
      .orderBy(asc(versionFiles.path));
  }

  async saveVersion(projectId: string, authorId: string, message: string): Promise<string> {
    const contents = await this.contents(projectId);
    const id = await this.db.transaction(async (tx) => {
      const [version] = await tx
        .insert(versions)
        .values({ projectId, authorId, message })
        .returning({ id: versions.id });
      if (contents.length > 0) {
        await tx
          .insert(versionFiles)
          .values(contents.map((f) => ({ ...f, versionId: version!.id })));
      }
      return version!.id;
    });
    await this.hub.emit(projectId, { type: 'versions' });
    return id;
  }

  /** Saves the current state first, so that restoring can itself be undone. */
  async restoreVersion(projectId: string, versionId: string, userId: string): Promise<void> {
    const wanted = await this.versionFiles(projectId, versionId);
    await this.saveVersion(projectId, userId, 'Before restoring an earlier version');
    await this.replaceFiles(projectId, wanted);
  }

  // --- People ---

  async members(projectId: string): Promise<Member[]> {
    return this.db
      .select({ userId: users.id, name: users.name, role: members.role })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.projectId, projectId))
      .orderBy(desc(members.role), asc(users.name));
  }

  async createInvite(projectId: string, role: Role): Promise<string> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
    await this.db
      .insert(invites)
      .values({ tokenHash: hashToken(token), projectId, role, expiresAt });
    return token;
  }

  /** Joining again never changes the role somebody already has. */
  async acceptInvite(userId: string, token: string): Promise<string> {
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(and(eq(invites.tokenHash, hashToken(token)), gt(invites.expiresAt, new Date())));
    if (!invite) throw notFound('Invitation');
    const { projectId, role } = invite;
    await this.db.insert(members).values({ projectId, userId, role }).onConflictDoNothing();
    await this.hub.emit(projectId, { type: 'members' });
    return projectId;
  }

  async setRole(projectId: string, userId: string, role: Role): Promise<void> {
    await this.changeMember(projectId, userId, role);
  }

  async removeMember(projectId: string, userId: string): Promise<void> {
    await this.changeMember(projectId, userId, null);
  }

  private async changeMember(projectId: string, userId: string, role: Role | null): Promise<void> {
    await this.locked(projectId, async (tx) => {
      const everyone = await tx.select().from(members).where(eq(members.projectId, projectId));
      const target = everyone.find((m) => m.userId === userId);
      if (!target) throw notFound('Member');
      const owners = everyone.filter((m) => m.role === 'owner').length;
      if (target.role === 'owner' && role !== 'owner' && owners === 1) {
        throw conflict('A project needs at least one owner');
      }
      const isTarget = and(eq(members.projectId, projectId), eq(members.userId, userId));
      if (role) await tx.update(members).set({ role }).where(isTarget);
      else await tx.delete(members).where(isTarget);
    });
    // Their open sockets still carry the old role. Clients with access reconnect.
    await this.hub.disconnectUser(projectId, userId);
    await this.hub.emit(projectId, { type: 'members' });
  }

  /** Serialise changes to a project's files or members, which are checked as a set. */
  private locked<T>(projectId: string, work: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from projects where id = ${projectId} for update`);
      return work(tx);
    });
  }
}

function checkPathFree(path: string, existing: { path: string }[]): void {
  const clash = existing.find((f) => pathsConflict(f.path, path));
  if (clash) throw conflict(`This clashes with the existing file "${clash.path}"`);
}

function checkFileSet(wanted: VersionFile[]): void {
  if (wanted.length > MAX_FILES) throw badRequest(`A project can hold ${MAX_FILES} files`);
  const total = wanted.reduce((sum, f) => sum + f.content.length, 0);
  if (total > MAX_PROJECT_CHARS || wanted.some((f) => f.content.length > MAX_FILE_CHARS)) {
    throw badRequest('These files are too large for a project');
  }
  wanted.forEach((file, i) => checkPathFree(file.path, wanted.slice(0, i)));
}

/** Change only what differs, so that cursors elsewhere in the file stay put. */
export function setText(text: Y.Text, next: string): void {
  const current = text.toJSON();
  if (current === next) return;
  const shortest = Math.min(current.length, next.length);
  let start = 0;
  while (start < shortest && current[start] === next[start]) start += 1;
  let end = 0;
  while (end < shortest - start && current.at(-1 - end) === next.at(-1 - end)) end += 1;
  text.delete(start, current.length - start - end);
  text.insert(start, next.slice(start, next.length - end));
}
