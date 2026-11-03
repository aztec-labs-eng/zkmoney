---
title: Running every test at once
---

# Running every test at once

`scripts/test-all.sh` runs every test in the repository on one machine, all at once: one process
per test file, as many at a time as the machine has cores. Each test brings its own environment,
in its own process, so tests share no sandbox, chain, port or database, and nothing waits for
anything else to start.

```sh
scripts/test-all.sh               # build (./bootstrap.sh, make build), then every test
scripts/test-all.sh sdk e2e       # only the commands containing one of these words
```

## In CI

The `CI3` workflow (`.github/workflows/ci3.yml`) runs the same commands through
[CI3](https://github.com/aztec-labs-eng/ci3), a submodule at `ci3/`, on one EC2 spot instance in
CI3's devbox image. `.github/ci3.sh` skips a tree that already passed, then `ci.sh fast` starts the
instance, which runs `./bootstrap.sh ci-fast`: the `Makefile`'s build and CI3's test engine at once.

| Target | Builds | Cached by |
| --- | --- | --- |
| `deps` | `vendor/oxide` (with `OXIDE_SUBMODULE_PAT`, through `CI3_PASS_ENV`), `node_modules`, Playwright's browser | the lockfile |
| `desktop-deps` | the desktop app's own `npm ci` | its lockfile |
| `contracts` | the compiled contracts | `.github/scripts/noir-cache.mjs`'s keys |
| `web-deps` | `pnpm build:web-deps`, the oxide packages included | its closure's sources |
| `app-builds` | the other web apps' production builds: auth-web, desktop-download-web, paylink-web, web-bench, web-faucet; nothing reads them | their sources and `web-deps`' |
| `e2e-runtime` | `@oxide/noir-contracts.js`, the resolver and relayer runtimes | every package but the wallet |
| `e2e-world` | the world snapshot each E2E test restores | every package but the wallet |
| `wallet-dist` | the wallet built against the world | the world's inputs and the wallet |

Each step's output is a CI3 cache entry named by a hash of its inputs (`bootstrap.sh`, never a test
file or a doc); a hit restores it, a miss builds and uploads it. The Aztec toolchain is installed
only to compile what the `contracts` or `e2e-runtime` cache lacks: the zkJWT suites execute the
cached circuit with `noir_js`.

Only the target that owns an output writes it, and nothing after it rebuilds or deletes it. A test
writes nothing another test or step reads: its PXE stores, proofs and reports go to directories of
its own (the light-node configs give each run one under the system's temporary directory).

`unit-tests`, `chain-tests` and `e2e-tests` queue `./bootstrap.sh test_cmds --kind
unit|chain|e2e` (`scripts/test-cmds.sh` behind a hash of the repository) as soon as what they need
is built, and the test engine skips a command that already passed at the same hash. Under `make full`
(`ci-full`), `v5-tests` also queues `--kind v5` once `v5-deps` has fetched its inputs.

Labels: `ci-full` (also every push to `main`), `ci-skip`, `ci-no-fail-fast`, `no-cache`; a draft PR
runs only with `ci-draft`. `.test_patterns.yml` lists tests CI3 skips or retries. The same run on
this machine: `./bootstrap.sh && ./bootstrap.sh test` (`./bootstrap.sh` is `make build`).

## The commands

`scripts/test-cmds.sh` lists every test as a bash command, one per line, each runnable on its own
from the repository root: a package's `scripts/run_test.sh` with a test file or a package script,
such as `packages/sdk/scripts/run_test.sh test/token/token.sandbox.test.ts` or
`packages/core/scripts/run_test.sh typecheck`. Each package's script picks the config a file runs
under and passes any further arguments on; `scripts/run_vitest.sh` holds the flags every vitest file
runs with, and the root `scripts/run_test.sh` the repository's own checks. `test-all.sh` runs them
with GNU parallel, slowest kinds first, and writes each command's output and exit code under
`.test-all/<run>/`.

| Line | Environment |
| --- | --- |
| A unit test file of a vitest package | None: the package's vitest, one worker. |
| An SDK `*.sandbox.test.ts`, a deployer FPC suite or a front-core `test/e2e/*.e2e.ts` suite | Its own light node and L1, in the test process. |
| A front-core `*.l1.test.ts` | Its own [L1 sim](../../packages/tooling/l1-sim). |
| A web wallet E2E test | Its own E2E world in the Playwright worker. |
| A package typecheck, a Postgres suite, a repository check | As the package defines it. |
| The v5 migration suite (`ci-full` and pushes to `main` only) | A local network (`aztec start --local-network`) in a container of its own (CI3's `ISOLATE=1`), with the v5 bundle and Oxide's v5 source runner that the `v5-deps` target fetches. |

Vitest runs with `--experimental.fsModuleCache`, so a source file is transformed once for every
process that imports it, not once per test file, and without its results cache, which every process
would rewrite.

## Each test's own chain

- **The light node** (`packages/sdk/test/lightnode`) is an Aztec node in the test's process: no
  p2p and no sequencer. A transaction is executed and sealed into a block of its own, and the
  PXE takes the kernels' outputs from its simulator instead of proving. Its L1 is an L1 sim
  restored from a snapshot of Aztec's L1 contracts as the local network deploys them
  (`fixtures/aztec-l1.json`). The snapshot holds two such deployments, each with its own registry,
  as two local networks on one anvil: a migration test starts a second light node on the other
  one (`otherRollup`), and the others never see it. The metadata settlement suite's relayer is a
  child process, so that suite's node and L1 also listen on local ports (`LIGHT_NODE_HTTP`).
- **The L1 sim** (`@obsidion/l1-sim`) is an `@ethereumjs/vm` chain behind an EIP-1193 provider or
  a local JSON-RPC URL. It mines each transaction as it arrives and answers anvil's cheat codes.
- **The E2E world** (`packages/tooling/sandbox-env/scripts/e2e-world`) is the sandbox's services
  (enclave, config service, account service on PGlite, resolver, relayer, fixture coordinator)
  around a light node, all in the Playwright worker at placeholder origins (`*.e2e.invalid`).
  The `e2e-world` target generates its snapshot once (its deploys write their files under a
  directory of their own, `SANDBOX_STATE_ROOT`, never over a local sandbox's); each test restores
  it. The worker also serves the wallet `wallet-dist` built, from `dist/`, on a port of its own.

The PXE and kv-store patches these rely on change nothing unless a test sets their switches; see
[Local patches to dependencies](./dependency-patches.md).

## Polls

Every wait on outside state goes through `@obsidion/core/cadence`. In an E2E world each page's
polls wait for the world's signal, sent whenever its chains move, instead of a live network's
interval; on a live network every poll keeps its interval.

## One test on its own

After `./bootstrap.sh` (or the one `make` target a test needs):

```sh
packages/sdk/scripts/run_test.sh test/token/token.sandbox.test.ts
packages/front-core/scripts/run_test.sh test/oxide/sipaRecovery.l1.test.ts
packages/web-wallet/scripts/run_test.sh e2e/payments/send.spec.ts:64 --headed
```
