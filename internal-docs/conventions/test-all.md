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

## Goals

What every change to the build or the tests holds to. A change that breaks one says so, and why.

- **CI3 runs CI.** The `Makefile` alone describes the build: each output has one target, cached by a hash
  of its inputs, and no later step rebuilds or deletes it. CI3's test engine runs each test as soon as
  what it needs is built. GitHub Actions only starts CI3, deploys and releases.
- **A pull request runs `ci-fast`, with no infrastructure.** No docker, no sandbox, no anvil, no shared
  database and no network: every test runs in its own process, against environments in that process,
  so any number run at once and none can disturb another.
- **In-process stand-ins replace the infrastructure.** The light node stands in for the Aztec local
  network and the L1 sim for anvil, each built from Aztec's and ethereumjs's own code where it can be,
  so a test exercises the real stores, receipts and contracts.
- **Tests never sleep.** Every wait on outside state goes through the page's pace
  (`@obsidion/core/cadence`), which a test world wakes when its chains change (see Polls). A fixed
  sleep in a test is a bug.
- **Tests start from a snapshot.** Building a world once and restoring it before each test is what
  makes the suite fast. The aim is one snapshot, built only when its inputs change, that initialises
  every test's state.
- **A real network is the exception.** A test that needs one (today the v5 migration suite and the app e2e
  suites moved from Oxide) runs in a container of its own and only under `ci-full`. Every test runner sources
  `scripts/stand-ins-only.sh`, whose `anvil`, `aztec` and `docker` refuse to run and say why.
- **A browser test runs in a container with only loopback.** The web wallet's Playwright tests run
  under CI3's `ISOLATE=1` on every run, though they need no network. Chromium aborts its in-flight requests with
  `ERR_NETWORK_CHANGED` whenever a network interface appears or goes on the host, as another test's
  Docker network does, and its flags cannot turn that off. A container of its own hides the host's
  interfaces from the browser. The test inside is unchanged: everything it needs is still in its process.
- **A test keeps what explains its failure in `$TEST_ARTIFACTS_DIR`.** CI3 gives each test that directory and
  publishes what it holds afterwards, with a link in the test's log. A browser test's Playwright output goes there
  (`packages/web-wallet/scripts/run_test.sh`), so a failed test's screenshots and page snapshot are one click away.
- **No test reaches the internet.** A browser test's every request beyond its world and the wallet's origin is
  answered by `packages/web-wallet/e2e/support/outside.ts`, one entry per host: bb.js's CRS from the local cache
  (`localCrs.ts`, a port of aztec-packages#25767), and a stand-in answer for every other service the wallet calls.
  A request to an unlisted host fails the test, naming the URL.
- **`ci-full` runs on the `ci-full` label and on every push to the default branch.**
- **Tests share no state.** A test writes only to memory or to a temporary directory of its own: never
  a tracked file, a build output or another test's input. Fixtures are part of the build (a target
  that owns and caches them) or made on the fly in that test's own space.
- **Every test runs, in CI.** A test in the repository runs in CI, or it goes: nothing hides behind a
  flag or an unlisted script. The deliberate exceptions name themselves (manual QA in `*.qa.ts`, the
  testnet suites, which belong to a nightly). A command that cannot list its tests fails the run; it
  never queues nothing in silence.
- **Timeouts are alarms.** A short timeout a test hits means something is slow or stuck: find out why
  before raising it. A test's time is its own, so shared setup (a module graph, a world) loads in
  `beforeAll`, not inside the first test.
- **Passing logs are clean.** A panic, a swallowed error or a recurring warning in a passing run is a
  bug in the test or the code, fixed where it starts, not filtered.
- **Test seams are inert in production.** Code that tests reach into (cadence's test world,
  env-named state directories) behaves exactly as before unless a test sets it, and a change to test
  infrastructure changes no production behaviour.
- **The same commands everywhere.** `scripts/test-all.sh` here and `./ci.sh fast|full` on an instance
  run the commands CI3 runs, so a CI failure reproduces on a developer's machine.
- **The light model is checked against the real thing.** Under `ci-full`, light suites also run
  unchanged against a real local network, so the light node and L1 sim cannot drift from Aztec's
  behaviour unnoticed (planned).
- **Under 5 minutes.** A pull request's build and tests should finish in under 5 minutes, a little
  more under `ci-full`. Any test over a minute is questioned: CI3 lists those over 3 minutes
  (`SLOW_TEST_SECONDS`), but a minute is the line to look into.

Where the suite falls short today: the Postgres suites (`account-service`'s and `zkmoney-api`'s `test:pg`,
the web wallet's `test:reports`) need a real Postgres beside them, which CI3 starts as a compose project
(`scripts/postgres-suite.sh`) rather than the test, and the metadata settlement suite opens
loopback ports (`LIGHT_NODE_HTTP`) for its relayer's child process. Besides the E2E world's snapshot,
the light node restores a checked-in L1 fixture, and light suites that share a setup snapshot it once
per run.

## In CI

The `CI3` workflow (`.github/workflows/ci3.yml`) runs the same commands through
[CI3](https://github.com/aztec-labs-eng/ci3), a submodule at `ci3/`, on one EC2 spot instance in
CI3's devbox image, of 64 vCPUs or else 96 (`CPUS` in `ci.sh`): a run keeps few of CI3's default 192
busy, as its wall time is the build chain's and its slowest tests'. `.github/ci3.sh` skips a tree that already passed, then `ci.sh fast` starts the
instance, which runs `./bootstrap.sh ci-fast`: the `Makefile`'s build and CI3's test engine at once.

| Target | Builds | Cached by |
| --- | --- | --- |
| `deps` | `vendor/oxide` and `vendor/aztec-relay` (with `OXIDE_SUBMODULE_PAT`, through `CI3_PASS_ENV`), `node_modules`, Playwright's browser | the lockfile |
| `desktop-deps` | the desktop app's own `npm ci` | its lockfile |
| `contracts` | the compiled contracts | `.github/scripts/noir-cache.mjs`'s keys |
| `oxide-build` | the vendored oxide and aztec-relay packages the workspace imports: L1 contracts and ABIs, each package's `dest`, the refund circuits | the `vendor/oxide` and `vendor/aztec-relay` pins, `packages/oxide-build` and `packages/aztec-relay-build` |
| `web-deps` | `pnpm build:web-deps` but `oxide-build`: the workspace packages' dists | its closure's sources |
| `app-builds` | the other web apps' production builds: auth-web, docs, and marketing-web; nothing reads them | their sources and `web-deps`' |
| `e2e-runtime` | `@oxide/noir-contracts.js`, aztec-relay's relayer and its RelayLedger bindings, the resolver and relayer runtimes | `vendor/oxide`, `vendor/aztec-relay`, `packages/contracts`, `packages/aztec-relay-build`, and sandbox-env's prepare script, resolver and relayer |
| `e2e-world` | the world snapshot each E2E test restores | every package but the wallet |
| `wallet-dist` | the wallet built against the world | the world's inputs and the wallet |

Each step's output is a CI3 cache entry named by a hash of its inputs (`bootstrap.sh`, never a test
file or a doc); a hit restores it, a miss builds and uploads it. No step compiles Noir: `contracts`,
`oxide-build` and `e2e-runtime` extract the pinned artifacts ([pinned contracts](pinned-contracts.md)), and the zkJWT
suites execute the pinned circuit with `noir_js`. The Aztec toolchain is installed only for a contract the pins lack
and for the v5 suite's local network.

Only the target that owns an output writes it, and nothing after it rebuilds or deletes it. A test
writes nothing another test or step reads: its PXE stores, proofs and reports go to directories of
its own (the light-node configs give each run one under the system's temporary directory).

`unit-tests`, `chain-tests` and `e2e-tests` queue `./bootstrap.sh test_cmds --kind
unit|chain|e2e` (`scripts/test-cmds.sh` behind a hash of the repository) as soon as what they need
is built, and the test engine skips a command that already passed at the same hash. Under `make full`
(`ci-full`), `v5-tests` also queues `--kind v5` once `v5-deps` has fetched its inputs, and `app-tests` queues
`--kind app` once `app-deps` has installed the toolchain's anvil and built Oxide's e2e harness, and `v5-deps` has
fetched the Oxide source runner that the inter-rollup migration suite pins.

Labels: `ci-full` (also every push to `main`), `ci-skip`, `ci-no-fail-fast`, `no-cache`; a draft PR
runs only with `ci-draft`. `.test_patterns.yml` lists tests CI3 skips or retries. The same run on
this machine: `./bootstrap.sh && ./bootstrap.sh test` (`./bootstrap.sh` is `make build`).

## Flaky tests

A test command that matches a `.test_patterns.yml` entry with `retry: true` runs once more when it
fails, and passing then makes it a flake, which does not fail the build. A command that matches no
such entry fails on its first failure. On `main`, CI3 posts each flake to the entry's `channel` and
tags its `owners`.

When a test flakes, add a retry entry, in the PR where it flaked or in a PR of its own. Give it a
`regex` for the command, an `error_regex` for the failure when you know it, `retry: true`,
`channel: *ci_channel`, and yourself under `owners`. Link the flake's Linear issue in the PR body
with "Part of ZKM-<n>". `.github/workflows/label-flaky-test.yml` labels each PR that adds a retry
entry `flaky-test`, and removes the label when a later push leaves the PR adding none. When that
PR merges, LabsBox starts a session that finds the flake's cause and
opens a draft PR that fixes it and removes the entry. `.github/workflows/ping-deflake.yml` pings a person in
the thread of the session's card in #obsidion-ci.

When a CI3 run on `main` fails, `.github/scripts/file-main-failures.mjs` files each failed test command in
Linear ZKM, from the `ci/<command>` failure statuses that CI3 posts. Each command has one open
issue, found by the command's key at the end of its description, and a later failure adds a comment
to it. A new issue is labeled `test-failure` and assigned to the person responsible for the commit's
PR, who is pinged in #obsidion-ci. That person is the commit's author, else the assignee of an issue the PR links, else whoever merged it, the same chain as the deflake ping. When the command names a test file, the new issue is related to the open ZKM issues
that name the same file, and the ping lists them. `.github/ci-people.json` maps GitHub logins to Slack member ids and Linear users. Add
yourself there to be tagged and assigned. The failed run also starts a LabsBox session, which tells
a flake from a real break. For a flake it opens a retry entry PR, and for a break a fix PR that
says "Fixes ZKM-<n>". When LabsBox opens a PR that fixes an issue,
`.github/workflows/request-fix-review.yml` requests a review from the issue's assignee.

## The commands

`scripts/test-cmds.sh` lists every test as a bash command, one per line, each runnable on its own
from the repository root once any leading `:KEY=VAL:...` is dropped. That prefix is CI3's settings for the
command, such as `ISOLATE=1` and its resources, which `scripts/test-all.sh` drops too. The command is
`scripts/run_test.sh` with a package and a test file or package script,
such as `scripts/run_test.sh packages/sdk test/token/token.sandbox.test.ts` or
`scripts/run_test.sh packages/core typecheck`, or with one of the repository's own checks
(`graph-check`, `debt-check`, `tf-check`, `stand-ins-only`). `debt-check` checks the refactor's
debt rules over what HEAD adds since its merge base with the target branch (CI3's `TARGET_BRANCH`,
else `main`), or since HEAD's parent on that branch. CI3's clone holds one commit, so the check
fetches the branch and deepens both histories until they meet. Its result depends on that branch,
not only on the tree, so its line carries `disabled-cache` and CI3 never serves it from its test
cache. It runs every `scripts/*.test.mjs` first. A file runs under the package's vitest and a script through pnpm, unless the package
has a `scripts/run_test.sh` of its own: the few with needs of their own (a config per kind of file,
a database) do, and pass on what they do not handle.
`scripts/run_vitest.sh` holds the flags every vitest file runs with. `test-all.sh` runs the commands
with GNU parallel, slowest kinds first, and writes each command's output and exit code under
`.test-all/<run>/`.

| Line | Environment |
| --- | --- |
| A unit test file of a vitest package | None: the package's vitest, one worker. |
| An SDK `*.sandbox.test.ts`, a deployer FPC suite or a front-core `test/e2e/*.e2e.ts` suite | Its own light node and L1, in the test process. |
| A front-core `*.l1.test.ts` | Its own [L1 sim](../../packages/tooling/l1-sim). |
| A web wallet E2E test | Its own E2E world in the Playwright worker, in a container with only loopback (CI3's `ISOLATE=1`), so a Docker network appearing on the host cannot make its browser drop requests. |
| A sandbox-env `*.sandbox.test.ts` | Its own E2E world in the test process, which also mines its L2 blocks on a timer. |
| A package typecheck, a repository check | As the package defines it. |
| A Postgres suite (`test:pg`, the web wallet's `test:reports`) | A disposable Postgres 16 beside it, as a CI3 compose project (`scripts/postgres-suite.sh`), on the host's network: a project network's interface would make the E2E tests' browsers drop requests. The suite reads `TEST_DATABASE_URL` and runs no docker. |
| An app e2e suite (`packages/app-e2e`, `ci-full` and pushes to `main` only) | Its own anvil (the Aztec toolchain's) and an in-process Aztec node, as upstream's e2e setup starts them, in a container with only loopback (CI3's `ISOLATE=1`). A suite on the light node (`*.light.test.ts`, `vitest.light.config.ts`) runs instead on its own light node and L1 sim in the test process, as the chain suites do, with no anvil. `app-deps` builds Oxide's bridge e2e harness, which the suites build on, so the package's typecheck runs in this kind too. The inter-rollup migration suite (`src/inter_rollup.migration.ts`) keeps the network (CI3's `NET=1`): its current-code source stages from the checkout and fetches the toolchain's solc and Barretenberg's reference strings when they are not cached, and its pinned older source is the copy of Oxide's private release that `v5-deps` fetches with the token. The resolver gateway's suite (`src/resolver_service.test.ts`) needs a Redis, as its rate limiter is fleet-wide, so it runs beside a disposable Valkey as a CI3 compose project on the host's network, like the Postgres suites (`scripts/valkey-suite.sh`); its container mounts `$HOME`, which holds the toolchain, as an `ISOLATE=1` container does. The relayer's suites that start their own anvil (`packages/backend/oxide-relayer`, `*.anvil.test.ts`) run in this kind too, on the same anvil. |
| The v5 migration suite (`ci-full` and pushes to `main` only) | A local network (`aztec start --local-network`) in a container of its own: a CI3 compose project on the host's network, like the Postgres suites (`packages/front-core/scripts/v5-migration`). It reads the v5 bundle and Oxide's v5 source runner that the `v5-deps` target fetches. |

Vitest runs with `--experimental.fsModuleCache`, so a source file is transformed once for every
process that imports it, not once per test file, and without its results cache, which every process
would rewrite.

## Each test's own chain

- **The light node** (`packages/sdk/test/lightnode`) is an Aztec node in the test's process: no p2p
  and no sequencer. A transaction is executed and sealed into a block of its own. Its PXE runs with
  proving off, so it proves kernelless: the kernels' outputs come from its simulator. Its L1 is an
  L1 sim restored from a snapshot of Aztec's L1 contracts as the local network deploys them
  (`fixtures/aztec-l1.json`). The snapshot holds two such deployments, each with its own registry,
  as two local networks on one anvil: a migration test starts a second light node on the other one
  (`otherRollup`), and the others never see it. The metadata settlement suite's relayer is a child
  process, so that suite's node and L1 also listen on local ports (`LIGHT_NODE_HTTP`).
- **The L1 sim** (`@obsidion/l1-sim`) is an `@ethereumjs/vm` chain behind an EIP-1193 provider or
  a local JSON-RPC URL. It mines each transaction as it arrives, or with automine off pools it for
  the next mine as anvil does, and answers anvil's cheat codes.
- **The E2E world** (`packages/tooling/sandbox-env/scripts/e2e-world`) is the sandbox's services
  (enclave, config service, account service on PGlite, resolver, relayer, fixture coordinator)
  around a light node, all in the test's process at placeholder origins (`*.e2e.invalid`): a
  Playwright worker, or the Vitest worker of a sandbox-env sandbox suite.
  Its L1 starts with the mainnet accounts and slots the forge fork suites recorded
  (`packages/l1-contracts/solidity/test/fixtures/fork`), so the deploy binds mainnet's DAI and Sky
  and deploys the executor with adapters bound to mainnet's contracts, as on a mainnet fork, with no
  RPC. It prices sUSDS at one USDS a share with no yield, so Savings figures land on whole cents.
  `test/fork/repin.sh` records them again. A slot no fork suite reads stays empty in the world,
  so a route the world runs needs a fork suite that runs it too.
  The `e2e-world` target generates its snapshot once (its deploys write their files under a
  directory of their own, `SANDBOX_STATE_ROOT`, never over a local sandbox's); each test restores
  it. A Playwright worker also serves the wallet `wallet-dist` built, from `dist/`, on a port of
  its own.

The PXE and kv-store patches these rely on change nothing unless a test sets their switches; see
[Local patches to dependencies](./dependency-patches.md).

## Polls

Every wait on outside state goes through a `Pace` (`@obsidion/core/cadence`) that the page builds
once and passes to the runtime, the page wallet and each poll. A live page's pace keeps each poll's
interval. An E2E build (`VITE_E2E_WALLET_HOOK`) takes its pace from the test world
(`src/platform/pagePace.ts`): when the world sets its globals, every poll waits for the world's
signal, sent whenever its chains move. With no timer behind them, a signal that comes while a poll
or a task is running is kept, and starts its next run as soon as this one ends. A viem receipt wait
keeps its own timer, which no signal reaches, so it polls at the pace's `foreignMs`, the world's
short interval.

## One test on its own

After `./bootstrap.sh` (or the one `make` target a test needs):

```sh
scripts/run_test.sh packages/sdk test/token/token.sandbox.test.ts
scripts/run_test.sh packages/front-core test/oxide/sipaRecovery.l1.test.ts
scripts/run_test.sh packages/web-wallet e2e/payments/send.spec.ts:64 --headed
scripts/run_test.sh packages/tooling/sandbox-env test/holdings/moves.sandbox.test.ts
```
