import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { CloseCode } from '@codesync/shared';
import type { FastifyBaseLogger } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AuthService } from '../auth/service.ts';
import type { ProjectService } from '../projects/service.ts';
import type { Hub } from './hub.ts';
import type { Connection, Room } from './room.ts';

const PATH = /^\/ws\/projects\/([0-9a-f-]{36})$/;
const MAX_FRAME_BYTES = 1024 * 1024;
const PING_INTERVAL_MS = 20_000;

interface Dependencies {
  auth: AuthService;
  projects: ProjectService;
  hub: Hub;
  log: FastifyBaseLogger;
  origin: string;
  sessionToken: (request: IncomingMessage) => string | undefined;
}

/** Accept collaboration sockets on the HTTP server. Returns a function that closes them. */
export function attachSockets(server: Server, deps: Dependencies): () => void {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const alive = new WeakSet<WebSocket>();

  const upgrade = (request: IncomingMessage, stream: Duplex, head: Buffer) => {
    const projectId = PATH.exec(request.url ?? '')?.[1];
    // Browsers attach cookies to cross-site sockets, so the origin has to be checked.
    if (!projectId || request.headers.origin !== deps.origin) {
      stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, stream, head, (socket) => {
      alive.add(socket);
      socket.on('pong', () => alive.add(socket));
      serve(socket, request, projectId, deps).catch((error: unknown) => {
        deps.log.error({ err: error, projectId }, 'socket failed');
        socket.close(1011);
      });
    });
  };
  server.on('upgrade', upgrade);

  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.delete(socket)) socket.terminate();
      else socket.ping();
    }
  }, PING_INTERVAL_MS);

  return () => {
    clearInterval(heartbeat);
    server.off('upgrade', upgrade);
    // 1012 is "service restart": clients reconnect, to another instance if there is one.
    for (const socket of sockets.clients) socket.close(1012);
  };
}

async function serve(
  socket: WebSocket,
  request: IncomingMessage,
  projectId: string,
  { auth, projects, hub, log, sessionToken }: Dependencies,
): Promise<void> {
  // Clients may talk before the room has loaded; keep those frames in order.
  const early: Buffer[] = [];
  let handle = (data: Buffer): void => void early.push(data);
  socket.on('message', (data) => handle(data as Buffer));
  socket.on('error', (error) => log.debug({ err: error }, 'socket error'));

  const user = await auth.userForSession(sessionToken(request));
  if (!user) return socket.close(CloseCode.Unauthorized, 'signed out');
  const role = await projects.roleOf(user.id, projectId);
  if (!role) return socket.close(CloseCode.Forbidden, 'no access');

  const connection: Connection = {
    user,
    role,
    awarenessIds: new Set(),
    socket: {
      send: (data) => {
        if (socket.readyState === socket.OPEN) socket.send(data);
      },
      close: (code, reason) => socket.close(code, reason),
    },
  };
  const room: Room = await hub.connect(projectId, connection);
  const leave = () => {
    hub.disconnect(room, connection).catch((error: unknown) => {
      log.error({ err: error, projectId }, 'closing a room failed');
    });
  };
  if (socket.readyState !== socket.OPEN) return leave();
  socket.once('close', leave);

  // Access may have been removed between the check above and joining the room, in
  // which case the disconnect message was sent before we were listening for it.
  if ((await projects.roleOf(user.id, projectId)) !== role) {
    return socket.close(CloseCode.AccessChanged, 'access changed');
  }

  handle = (data) => {
    try {
      room.receive(connection, data);
    } catch (error) {
      log.warn({ err: error, projectId, userId: user.id }, 'malformed frame');
      socket.close(1003);
    }
  };
  for (const data of early) handle(data);
}
