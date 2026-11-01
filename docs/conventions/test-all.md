---
title: Running every test at once
---

# Running every test at once

`scripts/test-all.sh` runs every test in the repository on one machine, all at once: one process
per test file, as many at a time as the machine has cores. Each test brings its own environment,
in its own process, so tests share no sandbox, chain, port or database, and nothing waits for
anything else to start.

```sh
pnpm install && pnpm build:sdk && pnpm build:web-deps
scripts/test-all.sh               # every test
scripts/test-all.sh sdk e2e       # only the commands containing one of these words
```

The `Test All` workflow (`.github/workflows/ci-test-all.yml`) does the same on one 128-vCPU
Gantry runner.

## The commands

`scripts/test-cmds.sh` lists every test as a bash command, one per line, each runnable on its own
from the repository root. `test-all.sh` runs them with GNU parallel, slowest kinds first, and
writes each command's output and exit code under `.test-all/<run>/`.

| Line | Environment |
| --- | --- |
| A unit test file of a vitest package | None: `vitest run <file>` in the package, one worker. |
| An SDK `*.sandbox.test.ts` or a deployer FPC suite | Its own light node and L1, in the test process. |
| A front-core `*.l1.test.ts` | Its own [L1 sim](../../packages/tooling/l1-sim). |
| A web wallet E2E test | Its own E2E world in the Playwright worker. |
| A package typecheck, a Postgres suite, a repository check | As the package defines it. |

Vitest runs with `--experimental.fsModuleCache`, so a source file is transformed once for every
process that imports it, not once per test file.

## Each test's own chain

- **The light node** (`packages/sdk/test/lightnode`) is an Aztec node in the test's process: no
  p2p and no sequencer. A transaction is executed and sealed into a block of its own, and the
  PXE takes the kernels' outputs from its simulator instead of proving. Its L1 is an L1 sim
  restored from a snapshot of Aztec's L1 contracts as the local network deploys them.
- **The L1 sim** (`@obsidion/l1-sim`) is an `@ethereumjs/vm` chain behind an EIP-1193 provider or
  a local JSON-RPC URL. It mines each transaction as it arrives and answers anvil's cheat codes.
- **The E2E world** (`packages/tooling/sandbox-env/scripts/e2e-world`) is the sandbox's services
  (enclave, config service, account service on PGlite, resolver, relayer, fixture coordinator)
  around a light node, all in the Playwright worker at placeholder origins (`*.e2e.invalid`).
  `scripts/e2e-light.sh --prepare` generates its snapshot once; each test restores it. The worker
  also serves the built wallet from `dist/` on a port of its own.

The PXE and kv-store patches these rely on change nothing unless a test sets their switches; see
[Local patches to dependencies](./dependency-patches.md).

## Polls

Every wait on outside state goes through `@obsidion/core/cadence`. In an E2E world each page's
polls wait for the world's signal, sent whenever its chains move, instead of a live network's
interval; on a live network every poll keeps its interval.

## One test on its own

```sh
cd packages/sdk && vitest run -c vitest.lightnode.config.ts test/token/token.sandbox.test.ts
cd packages/front-core && pnpm test:l1
cd packages/web-wallet && scripts/e2e-light.sh e2e/payments/send.spec.ts:64
```
