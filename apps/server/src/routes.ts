/** Every HTTP endpoint. Handlers check access, call a service, and shape the response. */
import {
  credentialsSchema,
  featuresSchema,
  fileSchema,
  memberSchema,
  pathSchema,
  projectNameSchema,
  projectSchema,
  registerSchema,
  roleSchema,
  runSchema,
  userSchema,
  versionFileSchema,
  versionSchema,
  type User,
} from '@codesync/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { SESSION_SECONDS, type AuthService } from './auth/service.ts';
import type { Config } from './config.ts';
import { GitHubRepo } from './github/client.ts';
import { forbidden, unauthorized } from './lib/errors.ts';
import { EXAMPLE_FILES, EXAMPLE_NAME } from './projects/example.ts';
import type { ProjectService } from './projects/service.ts';
import type { RunService } from './runs/service.ts';

export const SESSION_COOKIE = 'codesync_session';

export interface Services {
  config: Config;
  auth: AuthService;
  projects: ProjectService;
  runs: RunService;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

const projectParams = z.object({ projectId: z.uuid() });
const fileParams = projectParams.extend({ fileId: z.uuid() });
const versionParams = projectParams.extend({ versionId: z.uuid() });
const memberParams = projectParams.extend({ userId: z.uuid() });
const none = z.null().describe('No content');

const repoName = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/, 'Enter a valid GitHub name');
const gitRef = z.string().regex(/^(?!\/|.*\.\.)[A-Za-z0-9._/-]{1,200}$/, 'Enter a valid branch');
const repository = z.object({
  owner: repoName,
  repo: repoName,
  branch: gitRef,
  token: z.string().max(300).optional().describe('Used for this request only, never stored'),
});

export function registerRoutes(root: FastifyInstance, services: Services): void {
  const { config, auth, projects, runs } = services;
  const app = root.withTypeProvider<ZodTypeProvider>();

  const signIn = async (reply: FastifyReply, user: User) => {
    const token = await auth.startSession(user.id);
    void reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.WEB_ORIGIN.startsWith('https:'),
      path: '/',
      maxAge: SESSION_SECONDS,
    });
    return user;
  };

  const authLimit = {
    rateLimit: { max: config.AUTH_ATTEMPTS_PER_MINUTE, timeWindow: '1 minute' },
  };

  // --- Accounts ---

  app.get(
    '/api/features',
    { schema: { tags: ['auth'], response: { 200: featuresSchema } } },
    async () => ({
      codeExecution: config.CODE_EXECUTION === 'on',
      guests: config.GUEST_ACCOUNTS === 'on',
    }),
  );

  if (config.GUEST_ACCOUNTS === 'on') {
    app.post(
      '/api/auth/guest',
      { config: authLimit, schema: { tags: ['auth'], response: { 201: userSchema } } },
      async (_request, reply) => {
        const user = await auth.createGuest();
        await projects.create(user.id, EXAMPLE_NAME, EXAMPLE_FILES);
        return reply.code(201).send(await signIn(reply, user));
      },
    );
  }

  app.post(
    '/api/auth/register',
    {
      config: authLimit,
      schema: { tags: ['auth'], body: registerSchema, response: { 201: userSchema } },
    },
    async (request, reply) => {
      const user = await auth.register(request.body);
      return reply.code(201).send(await signIn(reply, user));
    },
  );

  app.post(
    '/api/auth/login',
    {
      config: authLimit,
      schema: { tags: ['auth'], body: credentialsSchema, response: { 200: userSchema } },
    },
    async ({ body }, reply) => signIn(reply, await auth.authenticate(body.email, body.password)),
  );

  app.post(
    '/api/auth/logout',
    { schema: { tags: ['auth'], response: { 204: none } } },
    async (request, reply) => {
      await auth.endSession(request.cookies[SESSION_COOKIE]);
      return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send(null);
    },
  );

  app.get(
    '/api/auth/me',
    { schema: { tags: ['auth'], response: { 200: userSchema } } },
    async (request) => currentUser(request),
  );

  // --- Projects ---

  app.get(
    '/api/projects',
    { schema: { tags: ['projects'], response: { 200: z.array(projectSchema) } } },
    async (request) => projects.list(currentUser(request).id),
  );

  app.post(
    '/api/projects',
    {
      schema: {
        tags: ['projects'],
        body: z.object({ name: projectNameSchema }),
        response: { 201: projectSchema },
      },
    },
    async (request, reply) => {
      const { id } = currentUser(request);
      return reply.code(201).send(await projects.create(id, request.body.name));
    },
  );

  app.get(
    '/api/projects/:projectId',
    { schema: { tags: ['projects'], params: projectParams, response: { 200: projectSchema } } },
    async (request) => {
      const { projectId } = request.params;
      return projects.get(
        projectId,
        await projects.requireRole(currentUser(request).id, projectId, 'viewer'),
      );
    },
  );

  app.patch(
    '/api/projects/:projectId',
    {
      schema: {
        tags: ['projects'],
        params: projectParams,
        body: z.object({ name: projectNameSchema }),
        response: { 204: none },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'owner');
      await projects.rename(projectId, request.body.name);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/api/projects/:projectId',
    { schema: { tags: ['projects'], params: projectParams, response: { 204: none } } },
    async (request, reply) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'owner');
      await projects.remove(projectId);
      return reply.code(204).send(null);
    },
  );

  // --- Files. Their text travels over the WebSocket, not through these. ---

  app.get(
    '/api/projects/:projectId/files',
    { schema: { tags: ['files'], params: projectParams, response: { 200: z.array(fileSchema) } } },
    async (request) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'viewer');
      return projects.files(projectId);
    },
  );

  app.post(
    '/api/projects/:projectId/files',
    {
      schema: {
        tags: ['files'],
        params: projectParams,
        body: z.object({ path: pathSchema }),
        response: { 201: fileSchema },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'editor');
      return reply.code(201).send(await projects.createFile(projectId, request.body.path));
    },
  );

  app.patch(
    '/api/projects/:projectId/files/:fileId',
    {
      schema: {
        tags: ['files'],
        params: fileParams,
        body: z.object({ path: pathSchema }),
        response: { 204: none },
      },
    },
    async (request, reply) => {
      const { projectId, fileId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'editor');
      await projects.renameFile(projectId, fileId, request.body.path);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/api/projects/:projectId/files/:fileId',
    { schema: { tags: ['files'], params: fileParams, response: { 204: none } } },
    async (request, reply) => {
      const { projectId, fileId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'editor');
      await projects.deleteFile(projectId, fileId);
      return reply.code(204).send(null);
    },
  );

  // --- People ---

  app.get(
    '/api/projects/:projectId/members',
    {
      schema: { tags: ['people'], params: projectParams, response: { 200: z.array(memberSchema) } },
    },
    async (request) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'viewer');
      return projects.members(projectId);
    },
  );

  app.patch(
    '/api/projects/:projectId/members/:userId',
    {
      schema: {
        tags: ['people'],
        params: memberParams,
        body: z.object({ role: roleSchema }),
        response: { 204: none },
      },
    },
    async (request, reply) => {
      const { projectId, userId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'owner');
      await projects.setRole(projectId, userId, request.body.role);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/api/projects/:projectId/members/:userId',
    { schema: { tags: ['people'], params: memberParams, response: { 204: none } } },
    async (request, reply) => {
      const { projectId, userId } = request.params;
      const me = currentUser(request).id;
      // Anyone may leave; only owners may remove others.
      await projects.requireRole(me, projectId, userId === me ? 'viewer' : 'owner');
      await projects.removeMember(projectId, userId);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/api/projects/:projectId/invites',
    {
      schema: {
        tags: ['people'],
        params: projectParams,
        body: z.object({ role: roleSchema.exclude(['owner']) }),
        response: { 201: z.object({ token: z.string() }) },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'owner');
      const token = await projects.createInvite(projectId, request.body.role);
      return reply.code(201).send({ token });
    },
  );

  app.post(
    '/api/invites/accept',
    {
      schema: {
        tags: ['people'],
        body: z.object({ token: z.string().max(100) }),
        response: { 200: z.object({ projectId: z.uuid() }) },
      },
    },
    async (request) => {
      const { id } = currentUser(request);
      return { projectId: await projects.acceptInvite(id, request.body.token) };
    },
  );

  // --- History ---

  app.get(
    '/api/projects/:projectId/versions',
    {
      schema: {
        tags: ['history'],
        params: projectParams,
        response: { 200: z.array(versionSchema) },
      },
    },
    async (request) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'viewer');
      return projects.versions(projectId);
    },
  );

  app.post(
    '/api/projects/:projectId/versions',
    {
      schema: {
        tags: ['history'],
        params: projectParams,
        body: z.object({ message: z.string().trim().min(1, 'Describe this version').max(200) }),
        response: { 201: z.object({ id: z.uuid() }) },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      const { id } = currentUser(request);
      await projects.requireRole(id, projectId, 'editor');
      const versionId = await projects.saveVersion(projectId, id, request.body.message);
      return reply.code(201).send({ id: versionId });
    },
  );

  app.get(
    '/api/projects/:projectId/versions/:versionId/files',
    {
      schema: {
        tags: ['history'],
        params: versionParams,
        response: { 200: z.array(versionFileSchema) },
      },
    },
    async (request) => {
      const { projectId, versionId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'viewer');
      return projects.versionFiles(projectId, versionId);
    },
  );

  app.post(
    '/api/projects/:projectId/versions/:versionId/restore',
    { schema: { tags: ['history'], params: versionParams, response: { 204: none } } },
    async (request, reply) => {
      const { projectId, versionId } = request.params;
      const { id } = currentUser(request);
      await projects.requireRole(id, projectId, 'editor');
      await projects.restoreVersion(projectId, versionId, id);
      return reply.code(204).send(null);
    },
  );

  // --- Running code ---

  app.get(
    '/api/projects/:projectId/runs',
    { schema: { tags: ['runs'], params: projectParams, response: { 200: z.array(runSchema) } } },
    async (request) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'viewer');
      return runs.recent(projectId);
    },
  );

  app.post(
    '/api/projects/:projectId/runs',
    {
      config: {
        rateLimit: {
          max: config.RUNS_PER_MINUTE,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
        },
      },
      schema: {
        tags: ['runs'],
        params: projectParams,
        body: z.object({ fileId: z.uuid(), stdin: z.string().max(10_000).default('') }),
        response: { 202: runSchema },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      const user = currentUser(request);
      await projects.requireRole(user.id, projectId, 'editor');
      if (config.CODE_EXECUTION === 'off') throw forbidden('Running code is turned off here');
      const { fileId, stdin } = request.body;
      return reply.code(202).send(await runs.start(projectId, user, fileId, stdin));
    },
  );

  // --- GitHub ---

  app.post(
    '/api/github/import',
    {
      schema: {
        tags: ['github'],
        body: repository,
        response: { 201: z.object({ project: projectSchema, skipped: z.number() }) },
      },
    },
    async (request, reply) => {
      const user = currentUser(request);
      const { owner, repo, branch, token } = request.body;
      const github = new GitHubRepo(config.GITHUB_API_URL, owner, repo, token);
      const { files, skipped } = await github.read(branch);
      const project = await projects.create(user.id, repo.slice(0, 80), files);
      return reply.code(201).send({ project, skipped });
    },
  );

  app.post(
    '/api/projects/:projectId/github/push',
    {
      schema: {
        tags: ['github'],
        params: projectParams,
        body: repository.extend({
          token: z.string().min(1, 'Enter a token').max(300),
          message: z.string().trim().min(1, 'Enter a commit message').max(500),
        }),
        response: { 200: z.object({ url: z.string() }) },
      },
    },
    async (request) => {
      const { projectId } = request.params;
      await projects.requireRole(currentUser(request).id, projectId, 'editor');
      const { owner, repo, branch, token, message } = request.body;
      const github = new GitHubRepo(config.GITHUB_API_URL, owner, repo, token);
      return { url: await github.commit(branch, message, await projects.contents(projectId)) };
    },
  );
}

function currentUser(request: FastifyRequest): User {
  if (!request.user) throw unauthorized();
  return request.user;
}
