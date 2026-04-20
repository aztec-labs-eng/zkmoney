# xmtp-registry — minimal container image.
#
# The service is TypeScript + tsx at runtime (no tsc build step), so we just
# install deps, copy the source, and point the entrypoint at the migration
# runner + the server. All module deps are published to npm, no workspace
# packages required — the container is self-contained.
#
# Build from the xmtp-registry directory:
#   docker compose up -d --build
#
# Or directly:
#   docker build -t obsidion/xmtp-registry .

FROM node:20-alpine

WORKDIR /app

# Install dependencies first so Docker can cache this layer independently
# of source changes. tsx is a runtime dep (see package.json), so no separate
# TypeScript install is needed.
COPY package.json ./
RUN npm install --omit=optional

# Copy the rest of the service
COPY . .

EXPOSE 5060

# Run migrations then start the server. Migrations are idempotent (runner
# skips already-applied SQL via the "already exists" short-circuit in
# src/db/migrate.ts), so restarts are safe.
CMD ["sh", "-c", "npx tsx src/db/migrate.ts && npx tsx app.ts"]
