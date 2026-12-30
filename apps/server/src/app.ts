import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { RUN_QUEUE, type RunJob } from '@codesync/shared';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { Redis } from 'ioredis';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import { AuthService } from './auth/service.ts';
import { Bus } from './collab/bus.ts';
import { Hub } from './collab/hub.ts';
import { attachSockets } from './collab/socket.ts';
import type { Config } from './config.ts';
import { connect } from './db/client.ts';
import { forbidden, HttpError } from './lib/errors.ts';
import { ProjectService } from './projects/service.ts';
import { registerRoutes, SESSION_COOKIE, type Services } from './routes.ts';
import { RunService } from './runs/service.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface App extends Services {
  http: FastifyInstance;
  hub: Hub;
}

/** Wire everything together. Closing `http` releases every resource opened here. */
export async function createApp(config: Config): Promise<App> {
  const http = Fastify({
    trustProxy: (_address, hop) => hop < config.TRUSTED_PROXIES,
    logger:
      config.NODE_ENV === 'test'
        ? false
        : { level: config.LOG_LEVEL, redact: ['req.headers.cookie', 'req.headers.authorization'] },
  });

  const { db, pool } = connect(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL);
  const subscriber = redis.duplicate();
  const queueRedis = redis.duplicate({ maxRetriesPerRequest: null });
  for (const connection of [redis, subscriber, queueRedis]) {
    connection.on('error', (error) => http.log.error({ err: error }, 'redis'));
  }
  pool.on('error', (error) => http.log.error({ err: error }, 'postgres'));

  const queue = new Queue<RunJob>(RUN_QUEUE, {
    connection: queueRedis,
    // Jobs carry source code, so do not let finished ones pile up in Redis.
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { age: 3600 } },
  });
  const hub = new Hub(db, new Bus(redis, subscriber), http.log);
  const auth = new AuthService(db);
  const projects = new ProjectService(db, hub);
  const runs = new RunService(db, queue, projects, hub);
  const services: Services = { config, auth, projects, runs };

  http.setValidatorCompiler(validatorCompiler);
  http.setSerializerCompiler(serializerCompiler);
  handleErrors(http);

  await http.register(helmet, { contentSecurityPolicy: false });
  await http.register(cookie);
  await http.register(rateLimit, {
    global: true,
    max: config.REQUESTS_PER_MINUTE,
    timeWindow: '1 minute',
    redis,
    hook: 'preHandler',
    // An outage of the limiter should not take the whole API down with it.
    skipOnError: true,
  });
  await http.register(swagger, {
    openapi: { info: { title: 'CodeSync API', version: '1.0.0' } },
    transform: jsonSchemaTransform,
  });
  await http.register(swaggerUi, { routePrefix: '/api/docs' });

  http.decorateRequest('user', null);
  http.addHook('onRequest', async (request) => {
    // With SameSite=Lax cookies this is a second, independent barrier against CSRF.
    if (!SAFE_METHODS.has(request.method) && request.headers.origin !== config.WEB_ORIGIN) {
      throw forbidden('Cross-origin requests are not allowed');
    }
    request.user = await auth.userForSession(request.cookies[SESSION_COOKIE]);
  });

  addOperations(http, hub, async () => {
    await Promise.all([db.execute(sql`select 1`), redis.ping()]);
  });
  registerRoutes(http, services);

  const closeSockets = attachSockets(http.server, {
    auth,
    projects,
    hub,
    log: http.log,
    origin: config.WEB_ORIGIN,
    sessionToken: (request) => http.parseCookie(request.headers.cookie ?? '')[SESSION_COOKIE],
  });
  http.addHook('preClose', async () => closeSockets());
  http.addHook('onClose', async () => {
    await hub.close();
    await queue.close();
    for (const connection of [redis, subscriber, queueRedis]) connection.disconnect();
    await pool.end();
  });

  return { http, hub, ...services };
}

function handleErrors(http: FastifyInstance): void {
  http.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const [first] = error.validation;
      return reply.code(400).send({ message: first?.message ?? 'Invalid request' });
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ message: error.message });
    }
    const status = error.statusCode ?? 500;
    if (status === 429) {
      return reply.code(429).send({ message: 'Too many requests. Wait a minute and try again' });
    }
    if (status < 500) return reply.code(status).send({ message: error.message });
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ message: 'Something went wrong. Try again' });
  });
  http.setNotFoundHandler((_request, reply) => reply.code(404).send({ message: 'Not found' }));
}

function addOperations(http: FastifyInstance, hub: Hub, ping: () => Promise<void>): void {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const latency = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Request latency',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  new Gauge({
    name: 'collab_connections',
    help: 'Open collaboration sockets',
    registers: [registry],
    collect() {
      this.set(hub.stats.connections);
    },
  });
  new Gauge({
    name: 'collab_rooms',
    help: 'Rooms held in memory',
    registers: [registry],
    collect() {
      this.set(hub.stats.rooms);
    },
  });
  http.addHook('onResponse', async (request, reply) => {
    latency
      .labels(request.method, request.routeOptions.url ?? 'unmatched', String(reply.statusCode))
      .observe(reply.elapsedTime / 1000);
  });

  // Outside /api, so the gateway does not expose them.
  const hidden = { schema: { hide: true } };
  http.get('/health', hidden, async () => ({ status: 'ok' }));
  http.get('/ready', hidden, async (request, reply) => {
    try {
      await ping();
      return { status: 'ready' };
    } catch (error) {
      request.log.error({ err: error }, 'not ready');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
  http.get('/metrics', hidden, async (_request, reply) => {
    return reply.type(registry.contentType).send(await registry.metrics());
  });
}
