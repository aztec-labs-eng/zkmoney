# zk.money Wallet

Aztec-based privacy wallet monorepo — web wallet, backend, and smart contracts. Aztec SDK
version: `@aztec-labs/*` `6.0.0` (mirrors the vendored oxide pin exactly). The mobile app (`packages/mobile`) is an Expo app that hosts the wallet engine in a hidden web view; see [the mobile app](./docs/mobile/README.md). The earlier native iOS app lives in git history.

System documentation lives under [docs/](./docs/README.md) — start with the index there.

What the wallet trusts rather than defends against is in [trust assumptions](./docs/conventions/trust-assumptions.md). A bug or security report that needs one to fail is out of scope; cite its ID when triaging.

## Workflow rule: keep CloudFront Functions small

CloudFront Functions (`iac/**/function/`) are lightweight edge functions with a strict size limit. Keep them to request routing and headers; business logic belongs elsewhere.

## Workflow rule: don't copy oxide/aztec logic to work around a boundary

Do not copy, port, inline, or locally patch implementation logic from `@oxide/*` or `@aztec/*` to work around an API, artifact, runtime, or build boundary. Treat the need as an upstream design defect: add a structural or platform-neutral seam upstream, land it, repin the dependency, and consume it through its public subpath.

A new exception is allowed only when an upstream fix is genuinely impractical — e.g. a platform fork with no upstream equivalent to land into — and requires all of:

- an explicit rationale recorded in `docs/`;
- an upstream issue or PR, where one applies;
- a parity or drift test that fails when the copy and upstream diverge;
- a named ownership/removal condition — who owns closing the gap, and what closes it.

## Workflow rule: always open PRs as drafts

Always raise pull requests as drafts (`gh pr create --draft`).

If you want to see CI feedback before the PR is ready for review, ask the user whether you may apply the `ci-draft` label. Apply it only after the user explicitly agrees (`gh pr edit --add-label ci-draft`).

## Workflow rule: package graph

The root pnpm manifests are the authority for the package graph; package relationships belong in `package.json`. See `docs/conventions/package-graph.md` for the complete model.

When adding or changing a package:

- add it to `pnpm-workspace.yaml` and give it a unique package name;
- declare every workspace dependency, including build-only and test-only dependencies;
- keep `build`, `test`, and `typecheck` package-local — they must not invoke another package;
- give the canonical `test` script a sandbox-free meaning, or omit it rather than installing a misleading placeholder;
- depend on `@obsidion/oxide-build` when consuming compiled `@oxide/*` output;
- add a root `build:<target>` command only when humans need a clean-checkout entry point;
- run `pnpm graph:check` and the appropriate root build closure.

When adding or moving tests, follow [write-tests](.claude/skills/write-tests/SKILL.md) for what a test asserts, and:

- sandbox-free tests must be collected automatically by the owning package's canonical `test` through a directory or filename convention, never by adding an individual path to an allowlist;
- in the SDK every `*.test.ts` is a unit test; a test that needs the sandbox opts in with `.sandbox.test.ts` and runs through `pnpm test:sandbox`, and the canonical suite rejects any non-loopback network call;
- sandbox, live-network, native, and environment-backed tests require distinct tasks or suites and must not enter the canonical package test accidentally;
- tests live with the package owning the behaviour; a cross-package integration test belongs to the higher-level consumer and declares the lower package as a development dependency;
- a test that needs Docker, a sandbox, credentials, or network access must run in the matching environment suite and fail clearly when that selected environment is unavailable.

## Workflow rule: wallet code follows the wallet guidelines

Before changing code in `web-wallet`, `wallet-features`, `front-core` or `passkey-web`, read [the wallet architecture and coding guidelines](./docs/conventions/wallet-architecture.md). They are the reference for its **Stores**, **Services**, **Queries**, **Tasks**, errors, tests and layout, and they win over any other document. A refactor slice also follows the [preamble](./docs/proposals/web-wallet-refactor-preamble.md)'s process.

## Workflow rule: public wallet export

The public root `package.json` is generated from the private root manifest by `public-export/build.mjs`. `public-export/manifest.json` selects the public scripts and approved wallet and Oxide package closures. When changing a selected package, root build script, Oxide pin, or public deliverable root, run a fresh export, check public-only paths against public `main`, and review the generated diff. Keep genuinely public-owned files in the overlay. Confirm any required edits to the overlay, manifest, or workflow with the user. Do not make autonomous decisions about edits to the overlay or its build mechanism.

## Workflow rule: bootstrap a fresh worktree with `pnpm bootstrap`

A new checkout or worktree has no `vendor/oxide` submodule, no `node_modules`, and no compiled contract artifacts, so a plain `pnpm i` followed by any `pnpm build:*` fails. Run `pnpm bootstrap` once before the first build or test. Start it as a background task and read code while it runs, then wait for the task's completion notice. Do not wait with a `pgrep` or `ps` loop: its pattern also matches the loop's own command line, so the loop never ends. It checks out the submodule before installing, puts Foundry and the pinned Aztec toolchain (`~/.aztec/versions/<pin>`) on `PATH`, reuses compiled contract artifacts and Oxide forge output from `~/.cache/obsidion-wallet` when their sources match, fails when the regenerated contract bindings differ from the commit, and runs `build:web-deps`. Pass other root targets to build those instead, for example `pnpm bootstrap build:sdk`. The web deploys prepare through the same script: `OXIDE_REFUND_CIRCUITS=required` requires Oxide's pinned refund circuits, and `REQUIRE_SOURCE_GENERATIONS=true` also puts the v5 bundle in place (it needs `GH_TOKEN`). The Oxide periphery workflows do not: they install the deployer's scope and run `pnpm build:l1-deployer`. Do not copy artifacts from a sibling worktree; they may come from other sources.

## Workflow rule: run the narrow tests first and the full suite once

Several agents share one host, and a package's full suite uses every core: the web-wallet suite takes about 2 minutes alone and 5 to 7 minutes under load.

- While you iterate, run only the test files your change touches, through the package's own runner. For a Vitest package: `pnpm exec vitest run test/a.test.ts test/b.test.tsx`. `packages/core` uses `node --test`, and SDK sandbox tests run through `pnpm test:sandbox <path>`.
- Run the package's full `pnpm test` once, after the narrow tests pass.
- Write the full run's output to a log file and read the log: `LOG=<scratch dir>/test.log; pnpm test > "$LOG" 2>&1; echo rc=$?`, then `grep -E "FAIL|Test Files|Tests " "$LOG"`. Do not rerun a suite to see other lines of its output.
- If a failure may predate your change, rerun only the failing files with your change reverted. Do not rerun the full suite for that.

## Workflow rule: give a flaky test a retry entry

A CI test that fails and then passes with no change, or fails for a reason unrelated to the change, is a flake. Do not rerun CI until it passes. Add a `.test_patterns.yml` retry entry for it, with the fields and the Linear link that [flaky tests](./docs/conventions/test-all.md#flaky-tests) lists. When the PR merges, LabsBox starts a session that fixes the flake and removes the entry.

A PR that fixes a flake's cause also removes the flake's `.test_patterns.yml` entry. If the entry also covers a failure that the PR does not fix, narrow the entry instead. If the fix cannot be confirmed in that PR, keep the entry and update the removal condition in its comment.

## Style

**US spelling everywhere** — product copy, documentation, comments and identifiers alike. Write
"finalize", "authorize", "normalize", "color", "behavior", "center", "fulfillment", not the British
forms. The wallet's rendered copy is already US; the docs were the drift. ("cancelled" with two
l's is the one accepted exception, because the codebase's identifiers and analytics event names
are built on it.)

**"Funds", not "money", for anything the product acts on.** Buttons, sheet titles and status copy
say "Deposit funds", "Request funds", "Send or request funds". "Money" is reserved for the brand
`zk.money` and for marketing voice, where it is the warmer word — the marketing site's "Your money,
private by default" is deliberate and stays.

Markdown in this repo is NOT hard-wrapped at 80 chars — paragraphs are single long lines and the
editor handles soft-wrap. Preserve that style on edits.

## Tech Stack

| Layer                | Tech                     | Version            |
| -------------------- | ------------------------ | ------------------ |
| Package Manager      | pnpm                     | 9.14.4             |
| Node.js              | required                 | `.nvmrc`           |
| TypeScript           | strict, ES2022           | 5.7.3              |
| Backend              | Express.js               | 4.21.2             |
| L2 Contracts         | Noir (Aztec)             | —                  |
| L1 Contracts         | Vendored Oxide Solidity | vendor pin         |
| Testing              | Vitest                   | —                  |

## Commands

### Root

```shell
pnpm i                     # Install all dependencies
pnpm build                 # Build backend (alias for build:backend)
pnpm graph:check           # Verify declared edges, cycles, local task boundaries, and Oxide adapter reachability
pnpm build:sdk             # Build the SDK dependency closure in topological order
pnpm build:front-core      # Build the front-core dependency closure in topological order
pnpm build:web-deps        # Build the shared browser dependencies without building the web-wallet bundle (includes the front-core closure; do not also run build:front-core)
pnpm build:backend         # Build every backend workspace package and its dependency closure
pnpm build:tooling         # Build the L2 deployer and sandbox tooling with their dependencies
pnpm build:packages        # Build every workspace package
pnpm bump                  # Update Aztec SDK versions + rebuild contracts
pnpm build-contracts       # Compile Noir contracts and generate TS artifacts
ENABLE_NIX=1 pnpm build-contracts  # The same, compiling the contracts with Nix in Docker; setting NIMBUS_CACHE adds that Nimbus cache; development machines only (docs/conventions/noir-nix-build.md)
pnpm codegen               # Re-run codegen alone
```

### Per-package

```shell
cd packages/core && pnpm build                 # Build dependency-free shared foundations (fast; no upstream)
pnpm build:contracts                            # From a clean checkout: build core → contracts
pnpm --filter @obsidion/contracts pin:contracts <pkg>  # Re-pin a Noir package's committed artifact (deployed ones get a new class id; docs/conventions/pinned-contracts.md)
pnpm --filter @obsidion/oxide-build build:refund-circuits  # Extract Oxide's pinned refund circuits; fails without the pins (frozen-source refunds)
cd packages/contracts && pnpm test             # Contract tests (Vitest)
pnpm build:sdk                                  # From a clean checkout: build the complete SDK closure
cd packages/sdk && pnpm test                   # SDK sandbox-free unit tests
cd packages/sdk && pnpm test:sandbox <path> # Selected SDK integration tests (needs a sandbox)
cd packages/front-core && pnpm test            # Front-core tests (Vitest)
cd packages/front-core && pnpm test:l1         # L1 recovery tests, each on an in-process L1 sim
cd packages/backend/account-service && pnpm test:pg   # Store + route tests on a throwaway Docker Postgres
pnpm build:backend                              # Aggregate build/typecheck across all backend services
cd packages/web-wallet && pnpm typecheck        # Incremental; about 10s after the first run
cd packages/web-wallet && pnpm ui:capture --path A --path B --viewport 402x879,1280x832   # Screenshot every state and size in one run (each run costs ~20s to start)
cd packages/tooling/l2-contracts-deployer && pnpm test:fpc   # FPC deploy-helper integration tests (needs a running sandbox)
pnpm --filter @obsidion/mobile-prover build:xcframework v6   # The mobile app's native prover, as dist/ZkmProverV6.xcframework (Apple silicon Mac with Xcode; no pnpm install needed)
pnpm --filter @obsidion/mobile-prover test:parity v6         # Parity test: prove on this Mac, verify with bb 6.0.0
pnpm --filter @obsidion/mobile-prover build:android v6       # The native prover for Android, as dist/android/<abi>/libzkm_prover_v6.so (Linux x86_64; no pnpm install needed)
pnpm --filter @obsidion/mobile-prover test:parity v6 --android  # Parity test on Linux, and checks of the built Android libraries
```

> **NOTE**: Always use the root `pnpm build:<target>` commands from a clean checkout (not raw `tsc` or `npx tsc`). Package-local `build`, `test`, and `typecheck` scripts are deliberately atomic so pnpm and CI can schedule/cache them. `build` assumes declared dependency outputs already exist. `typecheck`, `test` and the dev server read workspace libraries from source through the `source` export condition, so they need no dependency build except `@obsidion/contracts`, which exports only `dist` ([source resolution](./docs/conventions/package-graph.md#source-resolution)).
>
> **TYPECHECK RULE**: Run `pnpm build:backend` from the repository root if you modified more than 3 files across backend server services. This typechecks the full declared closure and every backend workspace package.

### Backend services

Always use `pnpm` (not `npm`) for all package operations in this project.

```shell
cd packages/backend/config-service && pnpm start    # Config profiles + sandbox oxide manifest (localhost:8083)
cd packages/tooling/sandbox-env/oxide-relayer && pnpm start     # SANDBOX-ONLY runner for the relayer (@obsidion/oxide-relayer in packages/backend; run `pnpm build:backend` first). Production runs the Oxide periphery's relayers (packages/tooling/l1-deployer). Executes broadcast L1 operations (`l1-operations` mode) — SIPA deposit sweeps AND L2->L1 withdrawal releases through the portal, or through the stablecoin withdrawal subsidy to the portal — under --allow-unprofitable (relayer EOA absorbs the gas; the relayer reads the pinned entry's deposit/withdrawal subsidy contracts itself — all unfunded). Reads OXIDE_ENV_REGISTRY_URL and OXIDE_PORTAL from .env.sandbox (no defaults; fails loudly without them); `pnpm start:dry` never signs and keeps its own state DB, since it records each skipped send as executed. Not a pnpm workspace member: it holds the sandbox's relayer configuration and state.
```

### Sandbox

```shell
pnpm sandbox:up            # Anvil, the Aztec local network, the sandbox contracts and the backend services
pnpm sandbox:up --wallet   # The same, then the web wallet dev server on :5173
pnpm sandbox:down --wipe   # Stop the stack and drop its generated state, for a cold start
```

`sandbox:up` is idempotent: it completes a partly running stack, and it removes anvil's block timestamp interval itself. Plain `sandbox:down` keeps the per-sandbox state for a fast restart. Both write their logs under `/tmp/webwallet-sandbox-logs/`. The [run](.claude/skills/run/SKILL.md) skill brings up the stack and the web wallet together, on this machine or behind a public preview URL.

Check if the sandbox is running:

```shell
curl -s -X POST http://localhost:8080 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

A JSON response with `l1ContractAddresses` confirms it's up.

## Monorepo Structure

```
packages/
  core/              — Dependency-free shared foundations (`./types`, `./constants`, and `./oxide`; no root export). Owns types/constants plus platform-neutral Oxide manifest validation and acquisition. Zero workspace deps; type-only @aztec/* imports backed by devDependencies. Imported across the monorepo; the lever that decouples backend typecheck from contract artifact builds.
  config-client/     — Config-profile contract (@obsidion/config-client): schema + fetch/resolve client + toContractServiceConfig + the wallet fronts' profile policy. Depends on core and zod only. Taken by composition roots and backend services; NEVER by contracts/sdk/front-core. See "Where the config-client leaf sits" below.
  service-runtime/   — Backend boot-time runtime (@obsidion/service-runtime): SSM secrets, FPC password assertion, and retry helper. Node-only; imported by backend deploy and service packages through explicit subpaths.
  metrics-policy/    — Shared web metrics build/deployment policy (@obsidion/metrics-policy): target stamping, artifact checks, and environment-separation audit. Tooling-only; not the metrics API.
  passkey-web/       — Browser passkey policy + WebAuthn ceremony (@obsidion/passkey-web): posture, route and slot rules, the gates, refusals and copy, the ceremony drivers. Depends on core and @noble/curves only. Taken by web-wallet and the mobile app's engine; NEVER sdk/front-core. See "Where the passkey-web leaf sits" below.
  contracts/         — Noir contracts + TS service layer (published as @obsidion/contracts). Re-exports types/constants from @obsidion/core for backward compatibility.
  oxide-build/       — Private build-only adapter that prepares the supported subset of the vendored Oxide workspace. It is a graph node, not a runtime library.
  sdk/               — Wallet SDK on top of contracts (published as @obsidion/sdk). Re-exports from contracts (and therefore core) for backward compatibility.
  wallet-features/   — The features, written once for the web wallet and the mobile app (@obsidion/wallet-features): each feature's screen flows and their state, view Selectors, React hooks, copy and Tasks, and the composition of each Session: whatever combines front-core's building blocks, however many features use it. No views, JSX, DOM or browser globals; takes front-core only through `./headless`, and a hook also through `./react`. Only its hook files (`use*.ts`) import React. Its README holds the `src/flows/` split and why it exists.
  front-core/        — Shared front-end library (published as @obsidion/front-core). Its `./opfs` entry opens the PXE store and the wallet database over OPFS for the browser fronts; `./headless` never reaches it.
  generation-v5/     — The Aztec v5 source generation: a bundle built from the pinned v5 wallet commit, loaded by web-wallet to read and refund a frozen v5 deployment
  mobile-prover/     — The mobile app's native Chonk prover: barretenberg at a pinned commit behind one C function, built as one XCFramework and one Android library per ABI per Aztec major version (@obsidion/mobile-prover; docs/mobile/native-prover.md)
  design/            — The design packages, one folder each
    core/            — The platform-neutral design (@obsidion/design-core): tokens, text styles, icons, fonts, the avatar palette and the component inventory and contracts. No dependencies. Drawn by the mobile app; web-ds keeps its own copy until a convergence PR after launch. See docs/conventions/design-core.md.
    mobile/          — The mobile app's design system (@obsidion/mobile-ds): React Native tokens and components over design-core. A member of packages/mobile's pnpm root, not the monorepo's, so React Native stays out of the root install
    web/             — Web design system (@obsidion/web-ds): React components + CSS tokens + Storybook (source of truth for /design-sync; stories colocated in src/components/)
  backend/           — Production backend services; the root package (@obsidion/backend) holds only the shared image recipes (Dockerfile.service, Dockerfile.oxide-periphery, images.json)
    account-service/  — NameClaim and SignedTerms signer: name claims on Oxide's Registry, the registration fee and minimum deposit
    config-service/   — Host for the @obsidion/config-client leaf: the profile documents plus serve/validate/publish CLIs. Imports the leaf like any other consumer.
    l1-observer/      — Oxide periphery L1 observer: a scheduled Lambda that publishes protocol metrics
    oxide-relayer/    — Oxide periphery relayer: submits broadcast L1 operations, funds FPCs and submits early epoch proofs
    resolver-service/ — Oxide periphery SIPA resolver: the CCIP-read gateway, which proves each resolution with @obsidion/resolver-proof
    zkmoney-api/      — Receives analytics events and user-submitted error reports
  tooling/           — Operator and developer tooling (see "Where the tooling packages sit" below)
    l1-sim/          — @obsidion/l1-sim: an in-process Ethereum L1 for tests, behind an EIP-1193 provider or a local JSON-RPC URL
    l2-contracts-deployer/ — @obsidion/l2-contracts-deployer: deploys, seeds and funds the Obsidion L2 contract graph on every network, plus the FPC deploy helpers
    package-graph/   — @obsidion/package-graph: the package graph check (`pnpm graph:check`)
    sandbox-env/      — @obsidion/sandbox-env: local sandbox bring-up, funding, generated manifest and .env.sandbox files
      mock-oxide-tee/   — Mock Oxide TEE and proxy
      oxide-relayer/    — Sandbox-only executor of broadcast L1 operations (out-of-tree; run.sh; not a pnpm workspace member)
      resolver-service/ — Sandbox-only Oxide CCIP deposit-address resolver and SIPA watcher
  lint-config/       — @obsidion/lint-config: the one ESLint + Prettier criterion for code migrated by the refactor, and `tsconfig.strict.json`, the compiler checks every package extends. Dev dependency of each package with migrated code or a tsconfig.
  e2e-harness/       — Shared-sandbox E2E harness (@obsidion/e2e-harness): suite manifest, fixture coordinator, suite client, provider-neutral runner. Dev dependency of sdk and web-wallet tests.
  web-wallet/        — Browser wallet (React + Vite): full PXE in the browser over OPFS-sqlite, passkey-PRF auth
  web-wallet-desktop/ — Electron launcher running the built web wallet locally
  mobile-engine/     — The wallet page the mobile app hosts (@obsidion/mobile-engine): the PXE over sdk, front-core and wallet-features' `src/engine/`, built with Vite, with a typed bridge to the app and no UI
  mobile/            — Expo app for iOS: React Native screens over a hidden web view that runs mobile-engine's built page. NOT a pnpm workspace member — its own pnpm root and lockfile
  auth-web/          — Static site at auth.zk.money, the production WebAuthn RP origin; serves `.well-known/webauthn` for the related origins
  desktop-download-web/ — Desktop wallet download page (download.zk.money) and product docs (docs.zk.money); React + Vite, static
  marketing-web/     — The zk.money marketing site for the apex host; static HTML and CSS whose calls to action open the web wallet
  web-faucet/        — Internal team faucet: mints test tokens on Sepolia, sends BOLD on mainnet behind Google sign-in
  cli/
    xmtp-bot/        — Node CLI counterparty for development: chats, receives tokens and exchanges payment requests over front-core's inbox pipeline

scripts/
  update_versions.sh    — Update Aztec SDK versions across repo

docs/
  bridge/            — L1->L2 token bridge architecture (CEX-style, EIP-7702)
  paylink/           — Payment link specs (direct/email flavors)
```

## Package Layering

This monorepo enforces a strict dependency layering. Pick the right package for new code by what
_kind_ of code it is, not by who happens to import it first. The rules below are load-bearing — past
merges that put the wrong thing in the wrong package cost real time to undo.

### The six layers

Listed bottom-up; each layer may import from any layer below it, never from a layer above. The
numbering is a strict ordering — `core` is the deepest, `web-wallet` is the shallowest, and the
dependency arrows only point downward.

**1. `@obsidion/core`** — The dependency-free leaf. Shared types and constants live under `./types` and `./constants`; narrowly scoped platform-neutral domain foundations live under explicit subpaths such as `./oxide`; there is no root export. `./errors` is the shared `WalletError`, error codes and helpers. `./cadence` is `Pace`, the per-page object every poll on outside state waits on; it holds no module state. It has zero workspace or runtime dependencies and pulls `@aztec/*` only through type-only `devDependencies`. This is the lever that lets backend code share manifest validation/acquisition and other foundations without building contract artifacts or taking the frontend graph. Do not turn it into a generic helper bucket: code belongs here only when it is cross-layer, platform-neutral, dependency-free, and cohesive with a named core subpath.

**2. `@obsidion/contracts`** — Noir contract artifacts, contract codegen output, and the TS service
layer that loads compiled artifacts into PXE. If it touches a `.nr` file, a generated artifact, or
the runtime that wires those into a service base class (`ContractService`, `ServiceContractBase`,
etc.), it lives here. Re-exports types and constants from `@obsidion/core` for backward
compatibility. Depends on `core` only; never on sdk / front-core / web-wallet.

**3. `@obsidion/sdk`** — Direct contract interaction. Anything that calls
`contract.methods.doFunc()`, models types around on-chain values, drives account-contract
interaction, or deploys contracts. **Calling an Aztec NODE (`createAztecNodeClient` +
`node.getBlockNumber()`) IS NOT contract interaction and does NOT by itself justify sdk placement.**
The distinction is: do you call a contract method, or do you query the node RPC? Only the former
earns you sdk. Depends on contracts (and therefore core).

**4. `@obsidion/front-core`** — The wallet engine: persistence, HTTP services (relayer, gateway)
and domain services, but no copy or display formatting. Depends on sdk for on-chain types and a few
utility entry points; never originates a contract method call of its own. Its engine defines the
building blocks, the **Stores** whose values outlive a screen and their **Transitions**, the
**Services**, **Queries** and **Coordinators**, and the **Runtime**, and follows the
[wallet guidelines](./docs/conventions/wallet-architecture.md#the-engine). Whatever combines them
belongs in wallet-features, however many features use it. Its `./opfs` entry
holds the browser-only code the browser fronts share, the openers of the PXE store and the wallet
database over OPFS; `./headless` never reaches it, so a node front loads no OPFS code.

**5. `@obsidion/wallet-features`** — The features, which the web wallet and the mobile app share: each feature's screen flows and their state, its view **Selectors**, the React hooks its views call, its copy, its **Tasks**, and the composition of each **Session**: whatever combines front-core's building blocks, however many features use it. It sits on front-core, through `./headless` and, in a hook, `./react`, and on sdk. `src/<x>/` holds one feature each, `src/session/` composes each **Session**'s **Tasks** and parts above every feature, and presentation code that several features share, such as `fmt`, sits at the root of `src/`. It is not a second engine: it holds no value that outlives a screen, and the building blocks, the **Stores** whose values outlive a screen and their **Transitions**, the **Services**, **Queries** and **Coordinators**, and the **Runtime**, stay in front-core's `engine/<x>/`. Only its hook files, named `use*.ts`, import `react` and front-core's `./react`; a flow or a **Task** can't. A hook takes the part of the **Session** it reads as its first argument, which the view gets through its own front's `useSession` and passes in, and a hook's rule is a **Selector** it calls. What differs per front reaches the engine through front-core's `WalletPlatform`. It has no views, JSX, DOM or browser globals and no barrels, and a feature's copy file imports nothing. Its features keep web-wallet's feature ranking, and nothing in it imports web-wallet. Each feature moves in from `web-wallet/src/ui/<x>/`. Its flows, their **Tasks** and its hooks sit in `src/flows/`, which the Hermes check skips because the mobile app runs them in its hidden web view: [its README](./packages/wallet-features/README.md) holds that split.

**6. `web-wallet/src/`** — The browser wallet app. Top of the stack — nothing imports from here.
Its folders follow the guidelines' [Repository structure](./docs/conventions/wallet-architecture.md#repository-structure).

### Where the config-client leaf sits

`@obsidion/config-client` is **beside** the chain above, not a rung in it: it sits directly on
`core` (plus zod) and nothing in the chain imports it. Contracts, sdk, and front-core must stay
ignorant of the profile vocabulary — `ContractService` takes a plain `ContractServiceConfig`
snapshot that `@obsidion/core/types` declares, and the leaf's `toContractServiceConfig` is the one
place profile keys are translated into it. Consumers are composition roots and backend services:
the thing that owns `main()` acquires config and hands it down.

This is **not** precedent for putting general HTTP clients outside `front-core`. The config leaf is where it is because `contracts` must not depend on the profile vocabulary, while `@obsidion/core/oxide` is the narrower dependency-free exception that acquires the same manifest its validator owns across frontend and backend layers. Other wallet HTTP clients still belong in `front-core` (gotcha #3).

### Where the passkey-web leaf sits

`@obsidion/passkey-web` is the second leaf beside the chain: it sits on `core` (the salt, the provider ids, `PrfSlot`) plus `@noble/curves`, and nothing in the chain imports it. It holds the browser passkey policy the web wallet runs — device posture, the route and slot rules, the backup, PRF and provider gates, the typed refusals and their copy, the two ceremony drivers and the WebAuthn wrapper. It became a leaf for the launch campaign, a web front without the Aztec stack that could not take sdk (sdk compiles the contract artifacts into whatever builds it) or `front-core`, which sits above sdk. The campaign has closed. `web-wallet` and the mobile app's engine (`packages/mobile-engine`, which lives on the mobile app's branches) both take it now.

Moving its platform-neutral rules into `front-core` is deferred (Gregorio, 26 Nov). Until then, new passkey code still goes to passkey-web.

**May import it:** `web-wallet` and the mobile app's engine.
**Must not import it:** sdk and front-core. The wallet keeps its anchors, identity map, key cache and screens; only the rules and the ceremony live in the leaf. A change that relaxes a rule there reaches the funded wallet.

### Where the tooling packages sit

`packages/tooling/*` sit above sdk, beside the backend services, and nothing in the chain imports them. `@obsidion/l2-contracts-deployer` is operator code: it deploys and calls the L2 contracts, but with L1 keys, secrets and resume state that do not belong in the client-bundled sdk, so the FPC deploy helpers live there too. It reads every network's inputs from env and never reaches into sandbox files. `@obsidion/sandbox-env` owns the local sandbox and depends on the deployer, never the other way round; its `deploy:contracts` supplies the sandbox's inputs to the deployer.

### Where the mobile packages sit

`@obsidion/mobile-engine` is a second front at the top of the stack, beside `web-wallet`: a page that composes sdk, front-core and wallet-features' `src/engine/` flows and Tasks, with no UI, and nothing imports it. It must not import `web-wallet`; code both fronts need moves down to the layer that owns it. `packages/mobile`, the Expo app, is outside the workspace. It takes the page's built `dist`, the types of its bridge (`mobile-engine/src/protocol.ts`) and `mobile-prover`'s built framework. At run time it imports no workspace package but design-core's dependency-free modules, which its design system (`@obsidion/mobile-ds`, `packages/design/mobile`, a member of the app's own pnpm root) imports from source, so no Aztec code runs in React Native. See [the mobile app](./docs/mobile/README.md).

### Decision tree

```
new code is a shared type/constant, or a dependency-free,
  platform-neutral primitive cohesive with a core subpath  → core
new code parses, fetches, or maps a config profile          → config-client
validates or fetches an Oxide deployment manifest           → core/oxide
browser passkey policy or a WebAuthn ceremony               → passkey-web
a design token, glyph, font or component contract shared by
  the web and native fronts                                 → design-core
new code touches .nr / Noir / contract codegen / artifact loader
  (ContractService, ServiceContractBase)                    → contracts
calls contract.methods.X() or models on-chain types         → sdk
an engine building block, such as one that persists
  state or talks to an HTTP backend: a Store and its
  Transitions, a Service, Query or Coordinator, or the
  Runtime; no copy or display formatting                    → front-core
combines the engine's building blocks, however many
  features use it (a view Selector, screen flow or Task),
  or is copy or display formatting                          → wallet-features
a feature's React hook, in a `use*.ts` file                 → wallet-features
opens the PXE store or the wallet database over OPFS        → front-core/opfs
browser-only runtime adapters or wallet UI                  → web-wallet
composes the wallet page the mobile app hosts               → mobile-engine
React Native screens or native iOS code                     → mobile
a React Native component or token of the app's
  design system                                             → design/mobile
deploys or funds L2 contracts as an operator                → tooling/l2-contracts-deployer
stands up, funds, or stands in for the local sandbox        → tooling/sandbox-env
runs an L1 inside a test's own process                     → tooling/l1-sim
```

If two rules match, prefer the deepest one — the shallower layers can import from the deeper ones,
never the reverse.

### Examples

**Belongs in `core`:**

- `Network` enum, `L1_CHAIN_ID`, `QueueStatus` and friends — small,
  runtime-free constants and enums imported by every other package.
- DTO type aliases that don't carry behavior (e.g. shared shape types that contracts, sdk,
  front-core, and web-wallet all need to agree on).
- Oxide manifest validation, pinned-entry policy and acquisition under `./oxide`: dependency-free,
  platform-neutral domain behavior shared by frontend and backend layers.
- Anything that, if it landed here by mistake, would force core to pull a workspace dependency
  (`@obsidion/contracts`, anything @aztec/\* via runtime dependencies instead of type-only devDependencies, viem,
  lodash, etc.) — that's the signal it doesn't belong in core, it belongs one layer up.

**Belongs in `contracts`:**

- The `.nr` source under `contracts/` and the codegen pipeline that produces TS artifacts from it.
- `ContractService` / `ServiceContractBase` and the artifact-loading runtime that wires compiled
  artifacts into PXE.
- The transformed-injectable artifact format (the `transform-artifact.cjs` output shape and the
  loader on the consumer side).
- Re-exports of `@obsidion/core` types/constants for backward compat with consumers that pull them
  from `@obsidion/contracts`.

**Belongs in `front-core`:**

- `createSipaDeposits` — the session's SIPA deposit records on the `Database`, each changed only through `sipaDepositTransition`. No contract calls.
- `createPxeStore` and `openWalletDatabase` — the OPFS-sqlite PXE store and wallet database, behind
  `./opfs`. Browser-only by runtime, but every browser front opens them the same way.

**Belongs in `sdk`:**

- `ObsidionAccountEntrypoint` — drives `entrypoint_contract.methods.execute` for tx submission.
  Direct contract interaction.
- `PaylinkService` / `TokenService` / `OidcKeyRegistryService` — call contract methods on their
  respective deployed contracts. (`ContractService` itself lives in `@obsidion/contracts` because it
  loads artifacts; sdk only re-exports it.)

**Belongs in `web-wallet`:**

- `opfsBackend` — the `DatabaseBackend` over the rollup's OPFS wallet database. The `Database` and
  every store over it are in front-core; the browser backend isn't.

### Common gotchas

1. **"Calling a node ≠ contract interaction."** A pile of code that reads `node.getBlockNumber()` or
   hits the gateway HTTP endpoint and then runs business logic is front-core, not sdk. Only contract
   method calls justify sdk placement.

2. **A store belongs where the data lives, not where the consumer lives.** The **Stores** that
   outlive a screen live in front-core's `engine/`, and the **Session** that owns them builds them.
   A platform implements only `DatabaseBackend`. A hook over a browser-only adapter lives in
   `web-wallet/src/`.

3. **HTTP services are front-core.** Relayer, gateway clients, etc. are pure HTTP wrappers. They
   don't call contracts.

4. **Tests live in the package that owns the code under test**, not in the consumer. When code moves
   layers, its tests move with it.

## Code Style

- **Prettier**: double quotes, no semicolons, trailing commas (all), 2-space indent, 100 char width,
  LF line endings
- **TypeScript**: strict mode, ES2022 target, ESNext modules, bundler resolution. Every package
  extends `@obsidion/lint-config/tsconfig.strict.json` and may not turn its checks off. Lint
  (`@typescript-eslint/no-import-type-side-effects`) sets the form of a type-only import.
- React and React-DOM pinned to 19.2.0 via pnpm overrides

## Key Concepts

- **Aztec PXE** — Private Execution Environment. Runs in the browser in the web wallet. Handles
  private tx execution and proving.
- **WebAuthn / Passkeys** — Used for secure key storage and authentication.
- **ZkPassport** — Privacy and identity verification features.
- **Viem** — Ethereum interaction through upstream `viem`.
- **Injectable artifacts** — Noir contract artifacts transformed to be parameter-based (not
  hardcoded JSON imports).

## Code comments

BE EXTREMELY TERSE IN COMMENTS. DO NOTE EXHAUSTIVELY COMMENT. THE CODE SHOULD GENERALLY DOCUMENT
ITSELF. USE SIMPLE WORDS.

Do not document the same idea in two different places.

Use long code comments only to explain a subtle or difficult idea.

Doc comments should say what the thing is for and why it exists. Skip step-by-step implementation
walkthroughs, formula reproductions, and verbatim restatements of constants.

The "describe the system, not the diff" principle applies to code comments too. A comment is read by
someone who has never seen the prior version of the code — write it as if no prior version existed.

Anti-patterns to avoid when writing or editing comments:

"X used to do Y" / "the old signer hashed it as Z" / "previously this returned …" — refers to
deleted code that a future reader cannot see. "now calls into X instead of Y" / "we switched from X
to Y" / "rather than X, this does Y" — narrates a transition rather than the current behavior.
(Exception: fork-divergence docs that contrast with an upstream that still exists.) "TODO: not
necessary for now" / "for now we skip …" — "for now" hides an unsupported case behind temporal
language. Say what is missing, not what is temporary. References to functions, types, or fields that
no longer exist (e.g. Grumpkin signer, signTokenOperation after a rename) — every named identifier
in a comment is a claim that it exists today. When editing code, check that the surrounding comments
still describe what the code now does. If a comment names something that was renamed or removed, fix
or delete the comment in the same change — stale comments are worse than missing ones.

FOR EACH COMMENT, RUN THIS TEST: if the comment:

only makes sense to someone who remembers the prior implementation provides no additional
information than the immediately surrounding code includes anything that could be construed as fluff
by a stringent reviewer THEN DELETE OR REWRITE IT.

REMEMBER: BE TERSE!

Style

Line width: 100 characters (`printWidth` in `.prettierrc`). Wrap comments and code at 100.
