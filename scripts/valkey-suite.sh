#!/usr/bin/env bash
# Runs a package's test that needs a shared Redis beside a disposable Valkey, as one CI3 compose project
# (scripts/valkey-suite/docker-compose.yml): CI3's run_compose_test starts Valkey, runs the package's
# scripts/run_test.sh <test> beside it with OXIDE_TEST_REDIS_URL set, and tears both down. The suite container mounts
# $HOME, as an ISOLATE=1 container does, so the suite finds the Aztec toolchain where it is installed. The suite runs no
# docker; only this script does.
#   scripts/valkey-suite.sh <package> <test file>
# A package's own scripts/run_test.sh calls it, so the listed command stays scripts/run_test.sh <package> <test file>.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
source scripts/stand-ins-only.sh
drop_stand_ins
[ $# -eq 2 ] || { echo "usage: $(basename "$0") <package> <test file>" >&2; exit 1; }
export PACKAGE=$1 TEST=$2 REPO_ROOT=$root HOST_HOME=$HOME
# The suite's run_test.sh finds the repository through git, and a worktree keeps its git directory outside the checkout.
GIT_COMMON_DIR=$(cd "$(git rev-parse --git-common-dir)" && pwd)
export GIT_COMMON_DIR
HOST_UID=$(id -u) HOST_GID=$(id -g)
export HOST_UID HOST_GID
# A loopback port free now, on the host's network the project shares.
VALKEY_PORT=${VALKEY_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')}
export VALKEY_PORT
# run_compose_test takes retry from ci3/.
export PATH=$root/ci3:$PATH
test_name=${TEST##*/}
exec run_compose_test "valkey_${PACKAGE##*/}_${test_name%%.*}_$VALKEY_PORT" suite "$root/scripts/valkey-suite"
