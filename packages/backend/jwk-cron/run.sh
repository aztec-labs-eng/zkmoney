#!/bin/bash
set -e

# Build sdk
cd ../../sdk && pnpm build
cd ../backend/jwk-cron

# Start Postgres (docker-compose) and wait for it to accept connections
docker-compose up -d postgres

echo "Waiting for Postgres on localhost:5433..."
for i in {1..60}; do
  if docker-compose exec -T postgres pg_isready -U postgres -d email_registry >/dev/null 2>&1; then
    echo "Postgres is ready."
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "Postgres failed to become ready within 60s" >&2
    exit 1
  fi
  sleep 1
done

# Install dependencies and run one sync
bun install
ONE_SHOT=true bun start