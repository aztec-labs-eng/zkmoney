#!/usr/bin/env bash
# Runs a package's Postgres suite against a disposable Postgres, as one CI3 compose project
# (scripts/postgres-suite/docker-compose.yml): CI3's run_compose_test starts the database, runs the package script
# beside it with TEST_DATABASE_URL set, and tears both down. The suite runs no docker; only this script does, as the
# v5 suite's runner starts its network.
#   scripts/postgres-suite.sh <package> <package script> <database>
# A package's own scripts/run_test.sh calls it, so the listed command stays scripts/run_test.sh <package> <script>.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
source scripts/stand-ins-only.sh
drop_stand_ins
[ $# -eq 3 ] || { echo "usage: $(basename "$0") <package> <package script> <database>" >&2; exit 1; }
export PACKAGE=$1 SCRIPT=$2 PG_DATABASE=$3 REPO_ROOT=$root
HOST_UID=$(id -u) HOST_GID=$(id -g)
export HOST_UID HOST_GID
# A loopback port free now, on the host's network the project shares.
PG_PORT=${PG_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')}
export PG_PORT
# run_compose_test takes retry from ci3/.
export PATH=$root/ci3:$PATH
exec run_compose_test "pg_${PACKAGE##*/}_${SCRIPT//:/_}_$PG_PORT" suite "$root/scripts/postgres-suite"
