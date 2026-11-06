# Sourced by every test runner (scripts/run_test.sh and a package's own): puts stubs for `anvil`, `aztec` (a local
# network) and `docker` first on the PATH, which fail and say why. Tests run on in-process stand-ins (the light node,
# the L1 sim, the E2E world); see docs/conventions/test-all.md#goals.
#
# The exceptions: the Postgres suites set TEST_REAL_POSTGRES=1, which lets them run docker for their database; and
# the one isolated ci-full command that starts a real network (ISOLATE=1) takes the stubs off with drop_stand_ins.
stand_ins_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/stand-ins-only
case ":$PATH:" in
  *":$stand_ins_dir:"*) ;;
  *) export PATH="$stand_ins_dir:$PATH" ;;
esac

drop_stand_ins() {
  PATH=$(tr ':' '\n' <<< "$PATH" | grep -vxF "$stand_ins_dir" | paste -sd:)
  export PATH
}
