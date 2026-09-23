# zk.money Wallet

Aztec-based privacy wallet monorepo — mobile (primary), backend, and smart contracts. Aztec SDK
version: `v5.2.0` (mirrors the vendored oxide pin exactly).

System documentation lives under [docs/](./docs/README.md) — start with the index there.

## Workflow rule: don't copy oxide/aztec logic to work around a boundary

Do not copy, port, inline, or locally patch implementation logic from `@oxide/*` or `@aztec/*` to work around an API, artifact, runtime, or build boundary. Treat the need as an upstream design defect: add a structural or platform-neutral seam upstream, land it, repin the dependency, and consume it through its public subpath.

Existing exceptions (the mobile JSI forks under `packages/mobile/{aztec,noir}/**`) are not precedent for new ones. A new exception is allowed only when an upstream fix is genuinely impractical — e.g. a React Native platform fork with no upstream equivalent to land into — and requires all of:

- an explicit rationale recorded in `docs/`;
- an upstream issue or PR, where one applies;
- a parity or drift test that fails when the copy and upstream diverge;
- a named ownership/removal condition — who owns closing the gap, and what closes it.

## Workflow rule: always open PRs as drafts

Always raise pull requests as drafts (`gh pr create --draft`).

If you want to see CI feedback before the PR is ready for review, ask the user whether you may apply the `ci-draft` label. Apply it only after the user explicitly agrees (`gh pr edit --add-label ci-draft`).

## Workflow rule: package graph and CI ownership

The root pnpm manifests are the authority for non-mobile dependency and CI selection. Do not add product-package groups or source-domain routing rules to `scripts/ci-plan.mjs`; ordinary package relationships belong in `package.json`, and environment-suite relationships belong in graph-only `@obsidion/ci-*` packages. See `docs/conventions/package-graph.md` for the complete model and planner behaviour contract.

When adding or changing a non-mobile package:

- add it to `pnpm-workspace.yaml` and give it a unique package name;
- declare every workspace dependency, including build-only and test-only dependencies;
- keep `build`, `test`, and `typecheck` package-local — they must not invoke another package;
- give the canonical `test` script a sandbox-free meaning, or omit it rather than installing a misleading placeholder;
- add environment relationships through an `@obsidion/ci-*` graph-owner package;
- depend on `@obsidion/oxide-build` when consuming compiled `@oxide/*` output;
- add a root `build:<target>` command only when humans need a clean-checkout entry point;
- run `pnpm graph:check` and the appropriate root build closure.

When adding or moving tests:

- sandbox-free tests must be collected automatically by the owning package's canonical `test` through a directory or filename convention, never by adding an individual path to an allowlist;
- in the SDK every `*.test.ts` is a unit test; a test that needs the sandbox opts in with `.sandbox.test.ts` and runs through `pnpm test:sandbox`, and the canonical suite rejects any non-loopback network call;
- sandbox, live-network, native, and environment-backed tests require distinct tasks or suites and must not enter the canonical package test accidentally;
- tests live with the package owning the behaviour; a cross-package integration test belongs to the higher-level consumer and declares the lower package as a development dependency;
- a test that needs Docker, a sandbox, credentials, or network access must run in the matching environment suite and fail clearly when that selected environment is unavailable.

Changes under `.github/**` run the repository invariants only and never widen package or suite selection; CODEOWNERS review protects that tree. Edit `scripts/ci-plan.mjs` only for a repository-global input, a structural file outside a package mapped to its real package owner, an independently managed external system such as mobile/Terraform/Electron, or the stable mapping from a graph-owned CI capability to its workflow. Unknown inputs must continue to fail open. Any planner semantic change must update `docs/conventions/package-graph.md`, run representative local plans, and include the observed plans in the PR description; a plan JSON contract change must also increment its schema version.

## Style

**US spelling everywhere** — product copy, documentation, comments and identifiers alike. Write
"finalize", "authorize", "normalize", "color", "behavior", "center", "fulfillment", not the British
forms. The wallet's rendered copy is already US; the docs were the drift. ("cancelled" with two
l's is the one accepted exception, because the codebase's identifiers and analytics event names
are built on it.)

**"Funds", not "money", for anything the product acts on.** Buttons, sheet titles and status copy
say "Deposit funds", "Request funds", "Send or request funds". "Money" is reserved for the brand
`zk.money` and for marketing voice, where it is the warmer word — the campaign's "Your money,
private by default" is deliberate and stays.

Markdown in this repo is NOT hard-wrapped at 80 chars — paragraphs are single long lines and the
editor handles soft-wrap. Preserve that style on edits.

## Tech Stack

| Layer                | Tech                     | Version            |
| -------------------- | ------------------------ | ------------------ |
| Package Manager      | pnpm                     | 9.14.4             |
| Node.js              | required                 | >= 20.10.0         |
| TypeScript           | strict, ES2022           | 5.7.3              |
| Backend              | Express.js               | 4.21.2             |
| Mobile               | React Native + Expo      | 0.83.6 / ~55.0.26  |
| L2 Contracts         | Noir (Aztec)             | —                  |
| L1 Contracts         | Vendored Oxide Solidity | vendor pin         |
| Testing              | Vitest                   | —                  |
| iOS minimum          | iOS 18.4                 | Xcode 26.2+        |
| Rust (mobile native) | required for JSI modules | 1.89.0             |

## Commands

### Root

```shell
pnpm i                     # Install all dependencies
pnpm build                 # Build backend (alias for build:backend)
pnpm graph:check           # Verify declared edges, cycles, local task boundaries, and Oxide adapter reachability
pnpm build:sdk             # Build the SDK dependency closure in topological order
pnpm build:front-core      # Build the front-core dependency closure in topological order
pnpm build:web-deps        # Build the shared browser dependencies without building the web-wallet bundle
pnpm build:backend         # Build every backend workspace package and its dependency closure
pnpm build:tooling         # Typecheck the L2 contract deployer and sandbox-env with their dependency closure
pnpm build:non-mobile      # Build every root-workspace package (the nested mobile workspace is excluded)
pnpm bump                  # Update Aztec SDK versions + rebuild contracts
pnpm build-contracts       # Compile Noir contracts and generate TS artifacts
pnpm codegen               # Re-run codegen alone
```

### Mobile (primary focus)

```shell
cd packages/mobile
pnpm setup                 # Full automated setup (deps + CRS + native + TS + pods) ~15-25min first run
pnpm build:native          # Build JSI modules (bb-rn.js, acvm_rn_js, noirc_abi_rn) ~10-20min first
pnpm build:crs             # Download BN254 + Grumpkin CRS files (~71MB)
pnpm build:pods            # Install CocoaPods

cd wallet-mobile
pnpm build:all             # Build chain: root closures (config-client + front-core via `pnpm build:mobile-deps`
                           # at the repo root) → bb-rn.js → foundation → RN stack → react-native-keys.
                           # build:core / build:sdk / build:config-client delegate to the root closure
                           # commands; build:core targets @obsidion/front-core, NOT @obsidion/core.
pnpm start --reset-cache   # Start Metro dev server (Debug mode only)
pnpm ios                   # Run on iOS device
npx expo run:ios --device  # Alternative: build + install via Expo CLI
```

### Per-package

```shell
cd packages/core && pnpm build                 # Build dependency-free shared foundations (fast; no upstream)
pnpm build:contracts                            # From a clean checkout: build core → contracts
cd packages/contracts && pnpm test             # Contract tests (Vitest)
pnpm build:sdk                                  # From a clean checkout: build the complete SDK closure
cd packages/sdk && pnpm test                   # SDK sandbox-free unit tests
cd packages/sdk && pnpm test:sandbox <path> # Selected SDK integration tests (needs a sandbox)
cd packages/front-core && pnpm test            # Front-core tests (Vitest)
cd packages/front-core && pnpm test:anvil      # L1 recovery tests against a local anvil (needs Foundry)
cd packages/backend/account-service && pnpm test:pg   # Store + route tests on a throwaway Docker Postgres
pnpm build:backend                              # Aggregate build/typecheck across all backend services
cd packages/tooling/l2-contracts-deployer && pnpm test:fpc   # FPC deploy-helper integration tests (needs a running sandbox)
```

> **NOTE**: Always use the root `pnpm build:<target>` commands from a clean checkout (not raw `tsc` or `npx tsc`). Package-local `build`, `test`, and `typecheck` scripts are deliberately atomic so pnpm and CI can schedule/cache them; they assume declared dependency outputs already exist.
>
> **TYPECHECK RULE**: Run `pnpm build:backend` from the repository root if you modified more than 3 files across backend server services. This typechecks the full declared closure and every backend workspace package.

### Backend services

Always use `pnpm` (not `npm`) for all package operations in this project.

```shell
cd packages/backend/config-service && pnpm start    # Config profiles + sandbox oxide manifest (localhost:8083)
cd packages/tooling/sandbox-env/oxide-relayer && pnpm start   # SANDBOX-ONLY runner for oxide's upstream relayer at the vendor pin (production SIPA sweeping + withdrawal finalization is oxide-hosted). Sweeps SIPA deposits AND finalizes zero-tip L2->L1 withdrawals via the Atlatl Pool under --allow-unprofitable (relayer EOA absorbs the gas; the relayer reads the pinned entry's deposit/withdrawal SubsidyManagers itself — both unfunded). Reads OXIDE_ENV_REGISTRY_URL and OXIDE_PORTAL from .env.sandbox (no defaults; fails loudly without them); `pnpm start:dry` never signs. NOT a pnpm workspace member — see its run.sh.
```

For local testnet wiring of all services together, see
`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh`.

### Sandbox

```shell
aztec start --local-network
```

\*typically it takes 30-45 seconds until it becomes available.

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
  config-client/     — Config-profile contract (@obsidion/config-client): schema + fetch/resolve client + toContractServiceConfig. Depends on core and zod only. Taken by composition roots and backend services; NEVER by contracts/sdk/front-core. See "Where the config-client leaf sits" below.
  service-runtime/   — Backend boot-time runtime (@obsidion/service-runtime): SSM secrets, FPC password assertion, and retry helper. Node-only; imported by backend deploy and service packages through explicit subpaths.
  metrics-policy/    — Shared web metrics build/deployment policy (@obsidion/metrics-policy): target stamping, artifact checks, and environment-separation audit. Tooling-only; not the metrics API.
  passkey-web/       — Browser passkey policy + WebAuthn ceremony (@obsidion/passkey-web): posture, route and slot rules, the gates, refusals and copy, the ceremony drivers, an Aztec-free MSK derivation. Depends on core and @noble/curves only. Taken by web-wallet; launch-campaign-web may take it; NEVER sdk/front-core/mobile. See "Where the passkey-web leaf sits" below.
  contracts/         — Noir contracts + TS service layer (published as @obsidion/contracts). Re-exports types/constants from @obsidion/core for backward compatibility.
  oxide-build/       — Private build-only adapter that prepares the supported subset of the vendored Oxide workspace. It is a graph node, not a runtime library.
  sdk/               — Wallet SDK on top of contracts (published as @obsidion/sdk). Re-exports from contracts (and therefore core) for backward compatibility.
  front-core/        — Shared front-end library (published as @obsidion/front-core)
  design-system/     - Web design system (@obsidion/web-ds): React components + CSS tokens + Storybook (source of truth for /design-sync; stories colocated in src/components/)
  backend/           — Production backend services; the root package (@obsidion/backend) holds only the shared image recipe (Dockerfile.service, images.json)
    account-service/  — L1 ERC-4337 onboarding operator (gasless tag claim)
    config-service/   — Host for the @obsidion/config-client leaf: the profile documents plus serve/validate/publish CLIs. Imports the leaf like any other consumer.
    oidc-jwk-cron/    — Scheduled OIDC JWK/AUD updater; no HTTP service
    zkmoney-api/      — Receives analytics events and user-submitted error reports
  tooling/           — Operator and developer tooling (see "Where the tooling packages sit" below)
    l2-contracts-deployer/ — @obsidion/l2-contracts-deployer: deploys, seeds and funds the Obsidion L2 contract graph on every network, plus the FPC deploy helpers
    sandbox-env/      — @obsidion/sandbox-env: local sandbox bring-up — the Oxide L1 stack, funding, generated manifest and .env.sandbox files — and the sandbox-only stand-ins for Oxide-hosted services
      mock-oxide-tee/   — Mock Oxide TEE and proxy
      oxide-relayer/    — SIPA deposit sweeper + L2->L1 withdrawal finalizer (production is oxide-hosted; out-of-tree; run.sh; not a pnpm workspace member)
      resolver-service/ — Oxide CCIP deposit-address resolver and SIPA watcher
  proving-progress/  — Standalone proving-progress event emitter (consumed by SDK + mobile UI)
  e2e-harness/       — Shared-sandbox E2E harness (@obsidion/e2e-harness): suite manifest, fixture coordinator, suite client, provider-neutral runner. Dev dependency of sdk and web-wallet tests; the sandbox capability owners depend on it.
  mobile/            — React Native app (NESTED monorepo, see below)
  web-bench/         — Web benchmarking tool
  web-wallet/        — Browser wallet (React + Vite): full PXE in the browser over OPFS-sqlite, passkey-PRF auth
  web-wallet-desktop/ — Electron launcher running the built web wallet locally
  paylink-web/       — Static paylink landing page (paylink.zk.money / paylink.test.zk.money); serves the iOS apple-app-site-association for universal links

scripts/
  build_contracts.sh    — Compile Noir contracts (supports -contract/-exclude filters)
  codegen.sh            — Generate TS from compiled contracts
  update_versions.sh    — Update Aztec SDK versions across repo
  transform-artifact.js — Convert codegen output to injectable artifact format

docs/
  bridge/            — L1->L2 token bridge architecture (CEX-style, EIP-7702)
  mobile/            — Mobile build/setup guides + forked-package internals (hub: docs/mobile/README.md)
  paylink/           — Payment link specs (direct/email flavors)
  state-migration/   — Mobile migration integration design
```

## Package Layering

This monorepo enforces a strict dependency layering. Pick the right package for new code by what
_kind_ of code it is, not by who happens to import it first. The rules below are load-bearing — past
merges that put the wrong thing in the wrong package cost real time to undo.

### The six layers

Listed bottom-up; each layer may import from any layer below it, never from a layer above. The
numbering is a strict ordering — `core` is the deepest, `wallet-mobile` is the shallowest, and the
dependency arrows only point downward.

**1. `@obsidion/core`** — The dependency-free leaf. Shared types and constants live under `./types` and `./constants`; narrowly scoped platform-neutral domain foundations live under explicit subpaths such as `./oxide`; there is no root export. It has zero workspace or runtime dependencies and pulls `@aztec/*` only through type-only `devDependencies`. This is the lever that lets backend code share manifest validation/acquisition and other foundations without building contract artifacts or taking the frontend graph. Do not turn it into a generic helper bucket: code belongs here only when it is cross-layer, platform-neutral, dependency-free, and cohesive with a named core subpath.

**2. `@obsidion/contracts`** — Noir contract artifacts, contract codegen output, and the TS service
layer that loads compiled artifacts into PXE. If it touches a `.nr` file, a generated artifact, or
the runtime that wires those into a service base class (`ContractService`, `ServiceContractBase`,
etc.), it lives here. Re-exports types and constants from `@obsidion/core` for backward
compatibility. Depends on `core` only; never on sdk / front-core / wallet-mobile.

**3. `@obsidion/sdk`** — Direct contract interaction. Anything that calls
`contract.methods.doFunc()`, models types around on-chain values, drives account-contract
interaction, or deploys contracts. **Calling an Aztec NODE (`createAztecNodeClient` +
`node.getBlockNumber()`) IS NOT contract interaction and does NOT by itself justify sdk placement.**
The distinction is: do you call a contract method, or do you query the node RPC? Only the former
earns you sdk. Depends on contracts (and therefore core).

**4. `@obsidion/front-core`** — Persistence (storage classes, `IStorageAdapter`), non-contract
business logic, HTTP services (relayer, gateway), in-memory aggregators, pure data transforms,
domain services that don't call contracts, and React contexts/hooks built on those. Anything you'd
want to share with a hypothetical web build of the wallet belongs here. Depends on sdk for on-chain
types and a few utility entry points; never originates a contract method call of its own.

**5. `wallet-mobile/src/`** — React Native, Expo, JSI, SwiftUI bridge prop builders, and any other
iOS-only / native-only glue. The `wallet-mobile/src/platform/` subtree specifically holds the mobile
runtime adapters (AsyncStorage, App Attest, secure keys, native fee providers); the rest of `src/`
is React/TS app surface that composes front-core services with platform adapters and the SwiftUI
views in `modules/native-ui/`. Top of the stack — nothing imports from here.

### Where the config-client leaf sits

`@obsidion/config-client` is **beside** the chain above, not a rung in it: it sits directly on
`core` (plus zod) and nothing in the chain imports it. Contracts, sdk, and front-core must stay
ignorant of the profile vocabulary — `ContractService` takes a plain `ContractServiceConfig`
snapshot that `@obsidion/core/types` declares, and the leaf's `toContractServiceConfig` is the one
place profile keys are translated into it. Consumers are composition roots and backend services:
the thing that owns `main()` acquires config and hands it down.

This is **not** precedent for putting general HTTP clients outside `front-core`. The config leaf is where it is because `contracts` must not depend on the profile vocabulary, while `@obsidion/core/oxide` is the narrower dependency-free exception that acquires the same manifest its validator owns across frontend and backend layers. Other wallet HTTP clients still belong in `front-core` (gotcha #3).

### Where the passkey-web leaf sits

`@obsidion/passkey-web` is the second leaf beside the chain: it sits on `core` (the salt, the
provider ids, the field modulus, `PrfSlot`) plus `@noble/curves`, and nothing in the chain imports
it. It holds the browser passkey policy the web fronts run — device posture, the route and slot
rules, the backup, PRF and provider gates, the typed refusals and their copy, the two ceremony
drivers, the WebAuthn wrapper, and an Aztec-free MSK derivation pinned to sdk's `Fr` derivation by
shared vectors. It is a leaf because a web front without the Aztec stack (the launch campaign)
cannot take sdk (sdk compiles the contract artifacts into whatever builds it) and because
`front-core` sits above sdk.

**May import it:** `web-wallet` (which composes it), `launch-campaign-web`, any later web front.
**Must not import it:** sdk, front-core, and mobile (whose Metro graph would carry it through
`front-core-mobile`). The wallet keeps its anchors, identity map, key cache, hand-off material and
screens; only the rules and the ceremony live in the leaf. A change that relaxes a rule there
reaches every front that composes it, the funded wallet among them.

### Where the tooling packages sit

`packages/tooling/*` sit above sdk, beside the backend services, and nothing in the chain imports them. `@obsidion/l2-contracts-deployer` is operator code: it deploys and calls the L2 contracts, but with L1 keys, secrets and resume state that do not belong in the client-bundled sdk, so the FPC deploy helpers live there too. It reads every network's inputs from env and never reaches into sandbox files. `@obsidion/sandbox-env` owns the local sandbox and depends on the deployer, never the other way round; its `deploy:contracts` supplies the sandbox's inputs to the deployer.

### Decision tree

```
new code is a shared type/constant, or a dependency-free,
  platform-neutral primitive cohesive with a core subpath  → core
new code parses, fetches, or maps a config profile          → config-client
validates or fetches an Oxide deployment manifest           → core/oxide
browser passkey policy or a WebAuthn ceremony shared by
  the web fronts                                            → passkey-web
new code touches .nr / Noir / contract codegen / artifact loader
  (ContractService, ServiceContractBase)                    → contracts
calls contract.methods.X() or models on-chain types         → sdk
persists state, talks to an HTTP backend, or transforms
  data without contract calls                               → front-core
imports react-native, expo*, @obsidion/aztec-react-native-*,
  CryptoKit, JSI bindings, or mounts SwiftUI views          → wallet-mobile
deploys or funds L2 contracts as an operator                → tooling/l2-contracts-deployer
stands up, funds, or stands in for the local sandbox        → tooling/sandbox-env
```

If two rules match, prefer the deepest one — the shallower layers can import from the deeper ones,
never the reverse.

### Examples

**Belongs in `core`:**

- `Network` enum, `L1_CHAIN_ID`, `QueueStatus`, `NETWORK_STORAGE_KEY` and friends — small,
  runtime-free constants and enums imported by every other package.
- DTO type aliases that don't carry behavior (e.g. shared shape types that contracts, sdk,
  front-core, and wallet-mobile all need to agree on).
- Oxide manifest validation, pinned-entry policy and acquisition under `./oxide`: dependency-free,
  platform-neutral domain behavior shared by frontend and backend layers.
- Anything that, if it landed here by mistake, would force core to pull a workspace dependency
  (`@obsidion/contracts`, anything @aztec/\* via runtime dependencies instead of type-only devDependencies, viem,
  lodash, etc.) — that's the signal it doesn't belong in core, it belongs one layer up.

**Belongs in `contracts`:**

- The `.nr` source under `contracts/` and the codegen pipeline that produces TS artifacts from it.
- `ContractService` / `ServiceContractBase` and the artifact-loading runtime that wires compiled
  artifacts into PXE.
- The transformed-injectable artifact format (the `transform-artifact.js` output shape and the
  loader on the consumer side).
- Re-exports of `@obsidion/core` types/constants for backward compat with consumers that pull them
  from `@obsidion/contracts`.

**Belongs in `front-core`:**

- `SIPADepositStore` — persists SIPA deposit records via `IStorageAdapter`. No contract calls.
- `NetworkStorage` — persists the active L2 network (sandbox / testnet / mainnet). Calls
  `createAztecNodeClient` against the configured node to validate the URL via RPC, but that's node
  RPC, not contract interaction — it stays in front-core.
- `WithdrawalTrackingService` — drives a withdrawal record through its phases by watching chain
  (node RPC plus an injected sdk finalization reader), patching storage, firing listeners. Node RPC,
  not contract interaction — it stays in front-core.
- `BridgeActivityFeed` — in-memory aggregator merging the SIPA-deposit and withdrawal stores into a
  unified subscribe-able list. Pure orchestration over storage.

**Belongs in `sdk`:**

- `ObsidionAccountEntrypoint` — drives `entrypoint_contract.methods.execute` for tx submission.
  Direct contract interaction.
- `PaylinkService` / `TokenService` / `OidcKeyRegistryService` — call contract methods on their
  respective deployed contracts. (`ContractService` itself lives in `@obsidion/contracts` because it
  loads artifacts; sdk only re-exports it.)

**Belongs in `wallet-mobile`:**

- `AsyncStorageAdapter` — `IStorageAdapter` impl backed by RN
  `@react-native-async-storage/async-storage`. The adapter interface is in front-core; the
  mobile-specific implementation isn't.
- `MobileContractServiceStorage` — uses `expo-secure-store`. Mobile-only by import.
- `App Attest` flow — CryptoKit + JSI app-attest bindings.
- Anything under `modules/native-ui/` — SwiftUI screens hosted via Expo Modules.

### Common gotchas

1. **"Calling a node ≠ contract interaction."** A pile of code that reads `node.getBlockNumber()` or
   hits the gateway HTTP endpoint and then runs business logic is front-core, not sdk. Only contract
   method calls justify sdk placement.

2. **A storage class belongs where the data lives, not where the consumer lives.** All current
   storage classes live in front-core. Most are pure-DTO persistence; `NetworkStorage` additionally
   calls `createAztecNodeClient` to validate a node URL via RPC, which is fine under gotcha #1 —
   node RPC is not contract interaction.

3. **HTTP services are front-core.** Relayer, gateway clients, etc. are pure HTTP wrappers. They
   don't call contracts. (See "Pending follow-ups" below for SDK-side HTTP clients that pre-date
   this rule and haven't migrated yet.)

4. **A React hook is colocated with its source of truth.** A hook over `front-core` storage lives in
   front-core. A hook over a mobile-only adapter lives in `wallet-mobile/src/`.

5. **Tests live in the package that owns the code under test**, not in the consumer. When code moves
   layers, its tests move with it.

6. **The `wallet-mobile` workspace is nested.** Adding a workspace dep that needs `link:` requires
   editing `packages/mobile/wallet-mobile/package.json`, not the root one. See `pnpm.overrides` in
   `packages/mobile/package.json` for how `@aztec/*` and several `@obsidion/*` packages are remapped
   to mobile-fork wrappers at install time.

### Pending follow-ups

The rules above describe the _target_ layering. A handful of pieces pre-date the rules and haven't
migrated yet — they're called out here so new code doesn't follow them as precedent:

- **`DepositAddressService` and `fees/dateUtils.ts` in `wallet-mobile/src/platform/`** —
  `DepositAddressService` is a pure HTTP client to the ENS gateway, and `dateUtils` is a pure-TS
  leaf helper. Both could move to `@obsidion/front-core`. They're left in the mobile workspace for
  now because their callers all live there and the move would balloon scope on the next refactor.

When adding new code, follow the rules — don't follow these exceptions.

## Mobile Architecture (packages/mobile/)

> **For mobile build/setup and forked-package internals**, see the mobile docs hub at
> `docs/mobile/README.md` (moved here from `packages/mobile/docs/`).

The mobile app is a **separate nested pnpm workspace** with its own lock file. It runs a full PXE
on-device with native ZK proving.

### Core challenge: WASM elimination

Aztec relies on WASM (bb.js, acvm, noirc_abi) which doesn't work in React Native. Solution: replace
WASM with **native Rust via JSI** (zero-copy, no serialization overhead).

### Mobile workspace structure

```
packages/mobile/
  aztec/                          # Aztec package forks
    bb-rn.js/                     # Replaces @aztec/bb.js (JSI -> Rust -> C++ Barretenberg)
    foundation/                   # Fork of @aztec/foundation (40+ crypto subpath exports)

  noir/                           # Noir native JSI modules
    acvm_rn_js/                   # Replaces @aztec/noir-acvm_js (WASM -> Rust JSI)
    noirc_abi_rn/                 # Replaces @aztec/noir-noirc_abi (WASM -> Rust JSI)

  obsidion/                       # Standalone + wrapper packages
    aztec-react-native-prover/    # Implements PrivateKernelProver interface
    aztec-react-native-simulator/ # ACVMRNSimulator for circuit simulation
    aztec-sqlite-store/           # Implements AztecAsyncKVStore via op-sqlite (replaces LMDB)
    react-native-keys/            # Secure master key storage via JSI
    front-core-mobile/            # Wrapper: re-exports @obsidion/front-core with mobile @aztec deps
    sdk-mobile/                   # Wrapper: re-exports @obsidion/sdk with mobile @aztec deps
    l1-contracts-mobile/          # Wrapper: re-exports @oxide/l1-contracts with mobile @aztec deps

  wallet-mobile/                  # The React Native Expo app
    app/                          # Expo Router pages (tabs: home, activity)
    modules/native-ui/            # SwiftUI native screens via Expo Modules
      ios/Bridge/                  # Module + ExpoView wrappers (no business logic)
      ios/Screens/                 # SwiftUI ContentViews + their colocated ViewModels,
                                   # grouped by feature section (Home, Activity, Profile,
                                   #  Onboarding, Payments, Deposits, Withdrawals,
                                   #  Settings, Wallets)
      ios/Components/              # Shared SwiftUI widgets, grouped by kind
                                   # (Rows, NavBars, Modal, Numpad, Transactions,
                                   #  Effects, Buttons); TabBar lives under NavBars/
      ios/Theme/                   # AppTheme, fonts, typography, button styles
      ios/Shapes/                  # Icon shapes
      ios/Models/                  # Pure-data structs shared across screens
      ios/Assets.xcassets/         # Image assets
      ios/Fonts/                   # Bundled TTF fonts (Inter, Sen)
      index.ts                    # TS exports for all native views
      expo-module.config.json     # Module registration
    PreviewApp/                   # Standalone SwiftUI iOS app for fast Xcode Previews.
                                   # Folder-references modules/native-ui/ios/{Screens,
                                   #  Components,Theme,Shapes,Models}; zero RN/Expo/JSI
                                   #  deps. See PreviewApp/README.md.
    Package.swift (native-ui)     # NativeUIKit: SPM overlay over the SAME ios/ sources
                                   #  (minus Bridge/); resources via Bundle.module.
                                   #  See modules/native-ui/README.md.
    StorybookApp/                 # StorybookKit catalogue app (iOS 17+, swift-storybook
                                   #  2.9.1, -all_load); auto-collects the 230 named
                                   #  previews from NativeUIKit. ruby generate.rb.
    src/                          # Hooks, backend adapters, config, polyfills
    ios/                          # Xcode project + CRS files

  # (mobile docs moved to repo-root docs/mobile/ — hub: docs/mobile/README.md)
  scripts/download-crs.sh         # Downloads CRS via Rust binary
```

### How PXE initialization works

```typescript
// wallet-mobile/app/_layout.tsx (v5 path, abbreviated)
const { simulator, prover } = await getGenerationToolchain(manifestCanonicalVersion())
const genPrefix = generationStorePrefix(manifestCanonicalVersion(), currentNetwork.name)
const store = await createStore("pxe_data", { dataDirectory: genPrefix }, storeLogger)
const pendingTxStore = PendingTxStore.get(encryptedAdapter)
await initializePXE({ prover, store, simulator, pendingTxStore })
```

### SwiftUI native UI architecture

The UI uses **SwiftUI screens hosted via Expo Modules**, not React Native components. Each screen
follows a 5-file pattern:

1. **Module** (`ios/Bridge/Native[Name]Module.swift`) — defines props + events.
2. **ExpoView** (`ios/Bridge/Native[Name]ExpoView.swift`) — instantiates the VM, hosts the SwiftUI
   view in a `UIHostingController`, wires `EventDispatcher`s to closures. **Does not define the
   ViewModel** — see #3.
3. **ViewModel** (`ios/Screens/[Section]/[Name]/[Name]ViewModel.swift`) — `ObservableObject` with
   `@Published` props for state pushed from React (and any pure SwiftUI helper structs the screen
   needs, like `WalletItem`). **Must live alongside the ContentView, not inside the ExpoView file**,
   and must NOT import `ExpoModulesCore` — colocation is what lets the standalone PreviewApp (below)
   compile the screen for Xcode Previews.
4. **ContentView** (`ios/Screens/[Section]/[Name]/[Name]ContentView.swift`) — the SwiftUI view.
   Sections with a single screen (Home, Activity, Profile, Withdrawals) collapse the inner folder,
   so ContentView + ViewModel live directly at `ios/Screens/[Section]/`. End the file with one or
   more `#Preview { ... }` blocks. For views taking `@Binding`s, wrap previews in a private
   `*PreviewHost: View` helper with `@State` (examples in `Components/Numpad/NumpadView.swift`,
   `Screens/Activity/ActivityView.swift`).
5. **TS export** (`index.ts`) — `requireNativeViewManager` + TypeScript interface.

Screens are layered with `StyleSheet.absoluteFill` in the tab pages (`app/(tabs)/index.tsx`),
toggled via `visible` prop + `pointerEvents`. Navigation state is managed in React, rendering in
SwiftUI.

**Payment flow:** Home → New Payment (modal) → Contact Payment History (chat bubbles) → Send Amount
→ Confirm Send → Proving → Success → Home

**Test account mode:** `IS_TEST_ACCOUNT = true` in `src/config.ts` swaps WebAuthn for ECDSA K256
signing, enabling automated UI testing without biometric prompts.

### Standalone Preview App (for iterating on SwiftUI views)

`modules/native-ui/PreviewApp/` is a tiny iOS app that hosts Xcode SwiftUI Previews for every view
under `modules/native-ui/ios/{Screens,Components,Theme,Shapes,Models}/`. It folder- references those
sources — edits live in the same on-disk files used by the production `NativeUI` pod — but links
**zero** React Native / Expo / JSI machinery. Previews load in seconds instead of the preview helper
crashing in a respawn loop, which is what happens when previewing from `walletmobile.xcworkspace`
(the preview process tries to initialize the full RN runtime and crashes before painting). `Bridge/`
is excluded because it imports `ExpoModulesCore`.

Iterate on a SwiftUI view:

```sh
cd packages/mobile/wallet-mobile/modules/native-ui/PreviewApp
open PreviewApp.xcodeproj
# In Xcode: pick a Simulator destination (e.g. iPhone 16 Pro), open any
# *.swift file under ../ios/{Screens,Components,Theme,Shapes,Models}/,
# show the canvas (⌥⌘↩), hit Resume (⌥⌘P).
```

Regenerate the project after adding new `.swift` files anywhere under the vendored folders:

```sh
ruby generate.rb
```

See `PreviewApp/README.md` for more, including `migrate_viewmodels.rb` — the one-shot helper that
originally split the ViewModels out of `Bridge/*ExpoView.swift`. If you ever land a new screen with
its VM still inside the ExpoView file, run the migration helper (or hand-split the VM into a sibling
`*ViewModel.swift` file in the screen folder) — the convention from #3 above is enforced socially,
not by tooling.

### Rendering previews from Claude Code (Xcode MCP)

If the user has registered `xcrun mcpbridge` (ships with Xcode 26+) as a Claude Code MCP server, you
can drive Xcode directly to render a SwiftUI Preview canvas and inspect the PNG — useful for
iterating on UI without asking the user to switch to Xcode and screenshot the canvas. See
`PreviewApp/README.md` for the one-time `claude mcp add ...` setup.

Tools the bridge exposes: `XcodeListWindows`, `BuildProject`, `RenderPreview`, `XcodeRead`,
`XcodeWrite`, `XcodeGrep`, `XcodeGlob`, `XcodeListNavigatorIssues`, `XcodeRefreshCodeIssuesInFile`,
`RunAllTests`, `RunSomeTests`, `GetTestList`, `GetBuildLog`, `DocumentationSearch`,
`ExecuteSnippet`, and the file-mutation pair `XcodeUpdate` / `XcodeRM` / `XcodeMV` / `XcodeMakeDir`.
The render workflow is the most useful one:

1. `mcp__xcode__XcodeListWindows` → get the `tabIdentifier` for the open `PreviewApp.xcodeproj`
   workspace (typically `windowtab1`).
2. `mcp__xcode__BuildProject` once per cold session to warm the build cache (~15-20s for the
   ~130-source preview app; subsequent `RenderPreview` calls are fast).
3. `mcp__xcode__RenderPreview` with:
   - `tabIdentifier` from step 1
   - `sourceFilePath` in **Xcode-organizational form**, not the on-disk path — for a vendored screen
     that's `PreviewApp/NativeUI/Screens/<File>.swift` (note Screens collapses subfolders in the
     Xcode tree); for files we author (PreviewAppMain.swift etc.) it's
     `PreviewApp/Sources/<File>.swift`
   - `previewDefinitionIndexInFile` is the zero-based index of the `#Preview` macro in the file
     (default 0; use 1, 2, … for files with multiple named previews)
4. The tool returns a path to a PNG under `/var/folders/.../RenderPreview_result_*.png`. Read it
   with the built-in `Read` tool — the snapshot renders inline in the conversation.

Xcode must be running with `PreviewApp.xcodeproj` open _before_ the Claude Code session starts — the
bridge auto-detects the running Xcode process and exits with an error if none is found. If multiple
Xcode instances are open, set `MCP_XCODE_PID` in the environment to pin to a specific one.

### Why packages are forked vs standalone

| Package        | Fork? | Reason                                                                              |
| -------------- | ----- | ----------------------------------------------------------------------------------- |
| foundation     | Yes   | Not injectable, sync/async mismatch                                                 |
| bb.js          | Yes   | Uses WASM, not injectable                                                           |
| pxe            | No    | Used straight from upstream npm; proving-progress emits live in injected components |
| simulator      | Yes   | Not injectable                                                                      |
| prover         | No    | Implements PrivateKernelProver interface                                            |
| kv-store       | No    | Implements AztecAsyncKVStore interface                                              |
| noir-acvm_js   | Yes   | Uses WASM                                                                           |
| noir-noirc_abi | Yes   | Uses WASM                                                                           |

### pnpm.overrides (in mobile/package.json)

Forces all `@aztec/*` imports to resolve to mobile forks at install time. Also overrides
`@obsidion/front-core` → `front-core-mobile`, `@obsidion/sdk` → `sdk-mobile`, and
`@oxide/l1-contracts` → `l1-contracts-mobile`. `@obsidion/proving-progress` is consumed via `link:`
directly from the root-workspace package (no env-specific deps, so a wrapper isn't needed).
`@obsidion/core` and `@obsidion/contracts` are NOT overridden — they have no mobile-specific runtime
and resolve through hoisting from the root workspace. `@obsidion/core/types` and
`@obsidion/core/constants` are additionally aliased to source files in `metro.config.js` and
`metroResolvers/index.js` so Metro doesn't fall through to compiled `dist/` paths.

### Metro config key points

- Aliases: react/react-native/expo pinned to single instances (expo via a resolution post-filter —
  bb-rn-tester's expo 54 otherwise leaks in through pnpm's hidden hoist and its web-only HMR client
  breaks native dev builds), @obsidion packages -> mobile wrappers
- Polyfills: assert, buffer, process, path, tty, os
- Mocks: fs, net, crypto, util, child_process, async_hooks, module
- blockList: excludes backend/, example-app/, wallet-web/ and dist/node_modules of shared packages
- Package exports: enabled with conditions ["react-native", "browser", "require"]
- Symlinks: enabled (required for pnpm)

### iOS build notes

- Platform: iOS 18.4+ (ARM64 device + simulator; floor set by WebAuthn-PRF reliability: PRF is
  absent below 18 and divergent on 18.0-18.3)
- Android: not yet implemented
- C++20 required (React Native New Architecture + Fabric)
- CRS files (bn254.local, grumpkin.local) must be manually added to Xcode project
- Use Release mode for proving performance; Debug mode for hot reload
- Native module builds output XCFrameworks
- New Expo Modules must be registered in `modules/native-ui/expo-module.config.json`

### Path aliases (wallet-mobile/tsconfig.json)

- `@/*` -> `./src/*`
- `@/assets/*` -> `./assets/*`
- `@/components/*` -> `./src/components/*`
- `@/utils/*` -> `./src/utils/*`
- `@/constants/*` -> `./src/constants/*`

## Code Style

- **Prettier**: double quotes, no semicolons, trailing commas (all), 2-space indent, 100 char width,
  LF line endings
- **TypeScript**: strict mode, ES2022 target, ESNext modules, bundler resolution
- React and React-DOM pinned to 19.1.0 via pnpm overrides

## Key Concepts

- **Aztec PXE** — Private Execution Environment. Runs on-device (mobile) or as server (web). Handles
  private tx execution and proving.
- **WebAuthn / Passkeys** — Used for secure key storage and authentication. Set
  `VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE=true` in dev to skip popups.
- **ZkPassport** — Privacy and identity verification features.
- **Viem** — Ethereum interaction via custom Aztec fork (`@aztec/viem`).
- **JSI** — React Native's JavaScript Interface for zero-copy native calls. All crypto runs through
  JSI on mobile.
- **CRS** — Cryptographic Reference Strings (BN254 + Grumpkin). Bundled with iOS app to avoid
  runtime download.
- **Injectable artifacts** — Noir contract artifacts transformed to be parameter-based (not
  hardcoded JSON imports).

## Troubleshooting (mobile)

- **"Library not loaded: @rpath/BBRN.framework"** — Run `pnpm build:native` in packages/mobile/
- **"No such module 'bb_rn'"** — Run `pod install` from wallet-mobile/ios/
- **"CRS file not found"** — Add bn254.local and grumpkin.local to Xcode project (Build Phases ->
  Copy Bundle Resources)
- **Slow proving (>30s)** — Verify Release mode in Xcode scheme and native modules built in release
- **PXE init fails** — Rebuild TS packages: `pnpm build:all` from wallet-mobile/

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

Line width: 120 characters (printWidth: 120 in .prettierrc.json). Wrap comments and code at 120,
not 80.
