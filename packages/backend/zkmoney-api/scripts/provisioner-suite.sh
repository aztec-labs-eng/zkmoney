#!/usr/bin/env bash
# The reader provisioner's suites (test:provisioner), which need a psql client and a server with a trusted socket. CI3
# runs them under ci-full in an isolated container with network (ISOLATE=1), as the host's user: this fetches Ubuntu's
# Postgres 16 server and client from the image's apt lists, unpacks them without installing, starts a disposable server
# and runs the suites against it. It changes nothing outside a temporary directory.
#
# The server's logins: its socket trusts every role, as the provisioner's administrator and ingest roles log in in the
# tests; loopback TCP asks for a SCRAM password, which the reader logins go through.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
pg=$work/root/usr/lib/postgresql/16/bin
trap '"$pg/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -r "$work"' EXIT

# The release pocket's versions, which stay in the archive; the image's lists name them.
(cd "$work" &&
  apt-get download postgresql-16/noble postgresql-client-16/noble libpq5/noble libnss-wrapper/noble >/dev/null)
for deb in "$work"/*.deb; do dpkg-deb -x "$deb" "$work/root"; done
export PATH=$pg:$PATH
export LD_LIBRARY_PATH=$work/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
# The container's user has no passwd entry, which initdb and postgres look up: nss_wrapper gives them one, as the
# official Postgres image does for a user it was not built with.
if ! getent passwd "$(id -u)" >/dev/null; then
  echo "postgres:x:$(id -u):$(id -g):postgres:$work:/bin/false" > "$work/passwd"
  echo "postgres:x:$(id -g):" > "$work/group"
  export LD_PRELOAD=$work/root/usr/lib/x86_64-linux-gnu/libnss_wrapper.so
  export NSS_WRAPPER_PASSWD=$work/passwd NSS_WRAPPER_GROUP=$work/group
fi

port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
socket=$work/socket
mkdir "$socket"
initdb -D "$work/data" -U postgres --auth-local=trust --auth-host=scram-sha-256 --pwfile=<(echo postgres) >/dev/null
pg_ctl -D "$work/data" -l "$work/postgres.log" -w -o "-c listen_addresses=127.0.0.1 -p $port -k $socket" start \
  >/dev/null
createdb -h "$socket" -p "$port" -U postgres zkmoney_api_test

export TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:$port/zkmoney_api_test
export ZKMONEY_API_TEST_PGSOCKET=$socket ZKMONEY_API_TEST_PGLOG=$work/postgres.log
pnpm run test:provisioner
