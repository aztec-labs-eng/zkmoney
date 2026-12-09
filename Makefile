# The CI3 build graph, as aztec-node's: bootstrap.sh's build and build_and_test call it, each target runs one
# bootstrap.sh function with its output prefixed and denoised, and the build logic stays in bootstrap.sh. Each build
# step restores its output from CI3's cache by a hash of its inputs, or builds it.
#
# "-tests" targets don't run tests: they append their test commands to /tmp/test_cmds, which CI3's test engine runs
# as they arrive, so each kind starts as soon as what it needs is built.
#
#   make fast    everything a pull request's CI runs
#   make full    that, the v5 migration suite and the app e2e suites (the ci-full label, and every push to main)
#   make build   every build step, no tests queued
#
# The graph. Keep this diagram in step with the targets below whenever you change one:
#
#   deps ─┬─ oxide-build ─┬─ web-deps ─┬─ unit-tests (also waits for desktop-deps)
#         │               │            ├─ app-builds
#         │               │            └─ v5-deps (its runner fetch imports the workspace packages' dists)
#         ├─ contracts ───┴─ e2e-runtime ─┬─ chain-tests (also waits for web-deps)
#         │                               ├─ e2e-world (also waits for web-deps) ── wallet-dist ── e2e-tests
#         │                               ├─ app-deps (also waits for web-deps) ── app-tests (full only; also waits for v5-deps)
#         │                               └─ v5-tests (full only; also waits for web-deps and v5-deps)
#         └─ desktop-deps
#
#   toolchain (beside deps) ── contracts, oxide-build
#
# oxide-build (the vendored oxide packages, rebuilt only when the pin moves) and contracts are what e2e-runtime builds
# from, so it never waits on the workspace's own builds (web-deps).
#
# Each output has one target, and only that target writes it: a later step or a test reads what the targets before it
# built and never rebuilds or deletes it.
#
# The Aztec toolchain is a target on a full run, ahead of every step that runs forge: its installer's foundryup refuses
# to replace a forge that is running, and fails the step that called it. contracts and oxide-build wait for it, and
# every other step and test waits for one of them. A fast run skips it; contracts installs it only to compile what its
# cache lacks.

SHELL := /bin/bash
.DEFAULT_GOAL := fast

export DENOISE := 1

ROOT := $(shell git rev-parse --show-toplevel)

# A shell command with prefixed, coloured output (ci3/color_prefix picks the colour from the label).
# Usage: $(call run_command,label,command)
define run_command
	@cd $(ROOT) && $(ROOT)/ci3/color_prefix $(1) "$(2)"
endef

# A bootstrap.sh function, denoised: dots while it runs, its whole output if it fails.
# Usage: $(call build,label,function)
define build
	$(call run_command,$(1),$(ROOT)/ci3/denoise './bootstrap.sh $(2)')
endef

# A kind of test command, through CI3's filter (skips from .test_patterns.yml, tests already passed at this hash),
# appended atomically to /tmp/test_cmds for the running test engine. Under pipefail: a listing that fails fails the
# target, never queues nothing in silence.
# Usage: $(call test,label,kind)
define test
	$(call run_command,$(1),set -o pipefail && export MAKEFILE_TARGET=$(1) && ./bootstrap.sh test_cmds --kind $(2) | \
	  $(ROOT)/ci3/filter_test_cmds | $(ROOT)/ci3/atomic_append /tmp/test_cmds)
endef

#==============================================================================
# BOOTSTRAP TARGETS
#==============================================================================

fast: unit-tests chain-tests e2e-tests app-builds

full: fast v5-tests app-tests

build: oxide-build web-deps desktop-deps e2e-runtime e2e-world wallet-dist app-builds

#==============================================================================
# BUILD STEPS
#==============================================================================

# vendor/oxide, node_modules, the Terraform pin, Playwright's browser and the vitest module cache check.
deps:
	$(call build,$@,deps)

# The desktop app's own npm install.
desktop-deps: deps
	$(call build,$@,desktop_deps)

# The Aztec toolchain, on a full run (v5-deps and app-deps need it), before anything runs forge.
toolchain:
	$(call build,$@,toolchain_step)

contracts: deps toolchain
	$(call build,$@,contracts)

# The web wallet's dependency closure, pnpm build:web-deps.
oxide-build: deps toolchain
	$(call build,$@,oxide_build)

web-deps: contracts oxide-build
	$(call build,$@,web_deps)

# The other web apps' production builds: auth-web, docs, and marketing-web.
app-builds: web-deps
	$(call build,$@,app_builds)

# @oxide/noir-contracts.js and the resolver's and relayer's runtime copies.
e2e-runtime: contracts oxide-build
	$(call build,$@,e2e_runtime)

# The snapshot every E2E test restores.
e2e-world: web-deps e2e-runtime
	$(call build,$@,e2e_world)

# The web wallet built against the world's placeholder profile.
wallet-dist: e2e-world
	$(call build,$@,wallet_dist)

# The v5 migration suite's v5 bundle and Oxide's pinned v5 source runner, fetched with the tokens its container lacks.
# Its runner fetch runs under plain tsx, which reads @obsidion/migration-lib and @obsidion/l1-contracts from dist.
v5-deps: web-deps
	$(call build,$@,v5_deps)

# The app e2e suites' anvil (the Aztec toolchain's), Oxide's bridge e2e harness, which reads @oxide/noir-contracts.js,
# and aztec-relay's relayer for the relay suites, which reads the @aztec-relay/relay-lib that web-deps builds.
app-deps: e2e-runtime web-deps
	$(call build,$@,app_deps)

#==============================================================================
# TESTS
#==============================================================================

# Unit test files, typechecks, the Postgres suites and the repository checks.
unit-tests: web-deps desktop-deps
	$(call test,$@,unit)

# The suites on a light node or an L1 sim; the metadata settlement suite starts the relayer runtime.
chain-tests: web-deps e2e-runtime
	$(call test,$@,chain)

# The web wallet E2E tests and sandbox-env's sandbox suites, each in its own world.
e2e-tests: wallet-dist
	$(call test,$@,e2e)

# The v5 migration suite, on a local network in a container of its own.
v5-tests: web-deps e2e-runtime v5-deps
	$(call test,$@,v5)

# The app e2e suites moved from Oxide, each on its own anvil and Aztec node in a container of its own. The inter-rollup
# migration suite reads Oxide's pinned v5 source runner that v5-deps fetches.
app-tests: web-deps app-deps v5-deps
	$(call test,$@,app)

.PHONY: fast full build deps toolchain desktop-deps contracts oxide-build web-deps app-builds e2e-runtime e2e-world \
	wallet-dist v5-deps app-deps \
	unit-tests chain-tests e2e-tests v5-tests app-tests
