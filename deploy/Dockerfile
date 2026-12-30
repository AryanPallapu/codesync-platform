FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/client/package.json packages/client/
COPY apps/server/package.json apps/server/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Production dependencies only, one tree per service.
FROM build AS server-deps
RUN rm -rf node_modules && npm ci --omit=dev --no-audit --no-fund -w @codesync/server

FROM build AS worker-deps
RUN rm -rf node_modules && npm ci --omit=dev --no-audit --no-fund -w @codesync/worker

FROM node:22-slim AS base
ENV NODE_ENV=production
WORKDIR /app

FROM base AS server
COPY --from=server-deps /app/node_modules node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/server/drizzle apps/server/drizzle
WORKDIR /app/apps/server
USER node
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s \
  CMD ["node", "-e", "fetch('http://localhost:4000/ready').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]

FROM base AS worker
COPY --from=worker-deps /app/node_modules node_modules
COPY --from=build /app/apps/worker/package.json apps/worker/
COPY --from=build /app/apps/worker/dist apps/worker/dist
WORKDIR /app/apps/worker
CMD ["node", "dist/index.js"]

FROM base AS web
ENV HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s \
  CMD ["node", "-e", "fetch('http://localhost:3000/').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]

# The hosted demo: everything but the worker in one container, for hosts that offer a
# single small one. Last, because Render builds the final stage. The database is created
# at build time and starts afresh whenever the container does.
FROM base AS demo
RUN apt-get update && apt-get install -y --no-install-recommends postgresql redis-server \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s /usr/lib/postgresql/*/bin/* /usr/local/bin/
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/local/bin/caddy
COPY --from=web /app ./
COPY --from=server /app/node_modules server/node_modules
COPY --from=server /app/apps/server server/apps/server
COPY deploy/demo ./demo
USER node
ENV PGDATA=/home/node/pgdata \
  DATABASE_URL=postgresql://node@localhost/codesync?host=/tmp \
  REDIS_URL=redis://127.0.0.1:6379 \
  CODE_EXECUTION=off \
  GUEST_ACCOUNTS=on \
  TRUSTED_PROXIES=0 \
  LOG_LEVEL=warn
RUN initdb --auth=trust >/dev/null \
  && printf "listen_addresses = ''\nunix_socket_directories = '/tmp'\nshared_buffers = 16MB\nmax_connections = 30\nfsync = off\n" >> "$PGDATA/postgresql.conf" \
  && pg_ctl -w start >/dev/null \
  && createdb -h /tmp codesync \
  && node server/apps/server/dist/db/migrate.js \
  && pg_ctl -w -m fast stop
EXPOSE 8080
CMD ["demo/start.sh"]
