#!/bin/bash
# Run every part of the demo. If one stops, so does the container, and the host restarts it.
set -euo pipefail

# Render provides the public address, which is the only origin the server accepts.
export WEB_ORIGIN="${WEB_ORIGIN:-${RENDER_EXTERNAL_URL:-http://localhost:${PORT:-8080}}}"
# Behind the host's proxies all visitors share one address, and so these limits.
export AUTH_ATTEMPTS_PER_MINUTE=60 REQUESTS_PER_MINUTE=3000

postgres -D "$PGDATA" &
redis-server --port 6379 --bind 127.0.0.1 --save "" --maxmemory 25mb --maxmemory-policy noeviction --loglevel warning &
until pg_isready -q -h /tmp; do sleep 0.2; done

PORT=4000 node --max-old-space-size=128 server/apps/server/dist/index.js &
HOSTNAME=127.0.0.1 PORT=3000 node --max-old-space-size=96 apps/web/server.js &

answers() { node -e "fetch('$1').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"; }
until answers http://127.0.0.1:4000/ready; do sleep 1; done
until answers http://127.0.0.1:3000/; do sleep 1; done

# Last, so that the host sends visitors only once everything works.
caddy run --config demo/Caddyfile &

wait -n
exit 1
