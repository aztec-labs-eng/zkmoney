# zk.money Wallet

The monorepo of zk.money, an Aztec privacy wallet: the web wallet, its backend and its contracts. `@aztec-labs/*` is pinned to `6.0.0`. The pin can move ahead of the vendored Oxide pin: the wallet builds Oxide's TypeScript against this repo's lockfile, and Oxide builds the deployed enclave from its own. The [internal docs index](./internal-docs/README.md) lists the system docs.

The wallet trusts what [trust assumptions](./internal-docs/conventions/trust-assumptions.md) lists. A bug or security report that needs one of them to fail is out of scope: cite its ID when you triage it.

zk.money is a privacy product. What a change makes public follows [the privacy invariants](./internal-docs/conventions/privacy.md), and a leak blocks the merge.

## Workflow

Implement a change however you like. CI and a hook check what leaves your machine, and a repo skill meets each check:

- **Review.** `gh pr create` needs a `start-review` of the branch at or below its head. Its threads land in the Local Review extension, and `address-review` acts on the triaged ones.
- **Linear.** The PR title names one sub-issue that no other PR names. The sub-issue has an umbrella parent and a diagram. `linear-issues` writes them.
- **PR.** A draft on `main` or in the `gh stack` of its siblings' PRs, with a human assignee and at most 800 changed lines unless labeled `large-pr`. The title is `type(scope): subject (ZKM-n)`. The body has Motivation, Approach and Changes, a diagram, and at most 400 words. `create-pr` opens it with the `ci-draft` label, which the engineer's request covers.
- **Greptile.** A PR merges at Greptile 5/5 with no open thread. `finish-pr` takes it there.

Wallet code (`web-wallet`, `wallet-features`, `front-core`, `passkey-web`) follows [the wallet architecture and coding guidelines](./internal-docs/conventions/wallet-architecture.md). They own the engine, the features, errors and tests, and win over any other document. A refactor task also follows [the refactor preamble](./internal-docs/proposals/web-wallet-refactor-preamble.md).

## Don't copy oxide/aztec logic to work around a boundary

Never copy, port, inline or patch `@oxide/*` or `@aztec/*` logic to get around an API, artifact, runtime or build boundary. Add a seam upstream, land it, repin, and use it through its public subpath. An exception needs an upstream fix to be impractical, and all of: a rationale in `internal-docs/`, an upstream issue or PR where one applies, a parity or drift test, and a named owner and removal condition.

## Bootstrap a worktree

A new checkout has no `vendor/oxide` submodule, no `node_modules` and no contract artifacts. Run `pnpm bootstrap` once before the first build or test. Start it as a background task and wait for its completion notice, not a `pgrep` loop. It builds `build:web-deps`, or the root target you pass, such as `pnpm bootstrap build:sdk`. Do not copy artifacts from another worktree.

## Tests

- While you iterate, run only the test files you touch, such as `pnpm exec vitest run test/a.test.ts`. `packages/core` uses `node --test`. SDK sandbox tests run through `pnpm test:sandbox <path>`.
- Run the package's full `pnpm test` once, at the end. Write its output to a log and grep the log for `FAIL|Test Files|Tests `.
- If a failure may predate your change, rerun only that file without your change.
- A CI test that fails and then passes with no change is a flake. Add a `.test_patterns.yml` retry entry, as [flaky tests](./internal-docs/conventions/test-all.md#flaky-tests) describes. The PR that fixes the flake removes the entry.
- The [write-tests](.claude/skills/write-tests/SKILL.md) skill says what a test asserts and where it lives.

## Package graph

[The root pnpm manifests](./internal-docs/conventions/package-graph.md) own the package graph. A package is listed in `pnpm-workspace.yaml` under a unique name and declares every workspace dependency, build-only and test-only ones included. Its `build`, `test` and `typecheck` stay package-local. Its `test` is sandbox-free and collects tests by a directory or filename convention, never an allowlist. Sandbox, network and credential-backed tests run in their own suite. A package that uses compiled `@oxide/*` output depends on `@obsidion/oxide-build`. Run `pnpm graph:check` after a change.

## Package layering

The chain is core → contracts → sdk → front-core → wallet-features → web-wallet, and a package imports only from packages below it. Put code in the deepest package that fits:

```
shared type, constant or dependency-free primitive     → core
validates or fetches an Oxide deployment manifest      → core/oxide
parses, fetches or maps a config profile               → config-client
browser passkey policy or a WebAuthn ceremony          → passkey-web
Noir, contract codegen or the artifact loader          → contracts
calls contract.methods.X() or models on-chain types    → sdk
Store, Service, Query, Coordinator, Runtime, HTTP client → front-core
opens the PXE store or wallet database over OPFS       → front-core/opfs
browser Noir prover                                    → front-core/noir
Selector, screen flow, Task, copy, formatting, use*.ts → wallet-features
browser-only adapters or wallet UI                     → web-wallet
deploys or funds L2 contracts as an operator           → tooling/l2-contracts-deployer
stands up or stands in for the local sandbox           → tooling/sandbox-env
```

Calling an Aztec node is not contract interaction and does not justify sdk. `config-client` and `passkey-web` sit beside the chain on `core`, and contracts, sdk and front-core never import them. Tests live in the package that owns the code.

## Packages

All under `packages/`:

- The chain and its two leaves, above.
- `service-runtime`: backend boot-time secrets and retries. `metrics-policy`: analytics target stamping and audit.
- `oxide-build`: the build-only adapter for the vendored Oxide workspace.
- `l1-contracts`: zk.money's L1 Solidity and the TypeScript that deploys and calls it.
- `app-client`: the app half of Oxide's client.
- `watcher-lib`, `resolver-lib`, `resolver-proof`, `migration-lib`: libraries of the relayer, the resolver and the migration tests.
- `generation-v5`: the bundle that reads and refunds a frozen Aztec v5 deployment.
- `design-system`: `@obsidion/web-ds`, with Storybook. `lint-config`: lint rules and `tsconfig.strict.json`.
- `e2e-harness`: the shared-sandbox E2E harness. `app-e2e`: the app E2E suites moved from Oxide.
- `backend/`: `account-service`, `config-service`, `l1-observer`, `oxide-relayer`, `resolver-service`, `zkmoney-api`.
- `tooling/`: `ci-exporter`, `deployctl`, `l1-deployer`, `l1-sim`, `l2-contracts-deployer`, `local-review-vscode`, `package-graph`, `sandbox-env`.
- `cli/xmtp-bot`: a development counterparty over XMTP.
- `web-wallet-desktop`: the Electron launcher, outside the pnpm workspace.
- `auth-web`, `docs` (docs.zk.money and download.zk.money), `marketing-web`: static sites.

## Commands

Use `pnpm`, never `npm`. From a clean checkout, build through a root target, not raw `tsc`.

```shell
pnpm build:<target>         # core, contracts, sdk, front-core, web-deps, backend, tooling, packages
pnpm build-contracts        # compile the Noir contracts and generate their TS artifacts
pnpm sandbox:up [--wallet]  # the local stack, and the web wallet on :5173
pnpm sandbox:down [--wipe]  # stop it; --wipe drops its state
cd packages/<pkg> && pnpm typecheck && pnpm test
```

`typecheck`, `test` and the dev server read workspace packages from source, except `@obsidion/contracts`, which needs `pnpm build:contracts`. After you change more than 3 files across backend services, run `pnpm build:backend`. The [`run`](.claude/skills/run/SKILL.md) skill runs the local stack and the web wallet.

## Style

- User docs in `packages/docs/content` follow only [the docs writing guidelines](packages/docs/WRITING.md). The rules below do not apply to them.
- US spelling everywhere else, in copy, comments, identifiers and internal docs. "cancelled" is the one exception.
- In the wallet's own copy (buttons, sheet titles, status text), "funds", not "money", for anything the product acts on. "Money" is for the `zk.money` brand and marketing voice.
- Markdown is not hard-wrapped: a paragraph is one line.
- Prettier: double quotes, no semicolons, trailing commas, 2-space indent, 100-column lines. Every package extends `@obsidion/lint-config/tsconfig.strict.json`.

## Code comments

Write terse comments in simple words. A doc comment says what a thing is for and why it exists. Keep long comments for subtle ideas, and state each idea once.

Describe the system as it is now, for a reader who never saw the earlier code: no "used to", "switched from" or "for now". Every identifier a comment names must exist, so fix the comments when you rename or remove one. Delete a comment that only restates the code.
