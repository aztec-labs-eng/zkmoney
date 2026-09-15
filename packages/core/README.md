# @obsidion/core

Leaf-level workspace package for shared types and runtime constants used across the obsidion monorepo.

## What belongs here

Pure type aliases, enums, and runtime constants with no dependencies
beyond `@aztec/*` types available only while developing the package. If a symbol
imports anything else (a workspace package, viem, lodash, anything
runtime from `@aztec/*`), it belongs one layer up — see the root
`CLAUDE.md` "Package Layering" section for the full layered ruleset.
The "Adding a new symbol" section below is the practical guide for
deciding whether something is leaf-eligible.

## Why

Other obsidion packages (`@obsidion/contracts`, `@obsidion/sdk`, `@obsidion/front-core`) include heavy artifact JSON, `@aztec/pxe` runtime entry points, and Noir circuit data through their barrel exports. Backend services that only need a handful of primitives (`Network`, `ContractName`, `FPCPaymentType`, `L1_CHAIN_ID`, registry URLs, transaction-result types, …) used to either pay the full artifact-build cost at typecheck time or build CI workarounds around it.

`@obsidion/core` is the leaf those services depend on instead. It is artifact-free, has zero workspace dependencies, and references `@aztec/*` only through `import type` (declared as `devDependencies`, so they do not enter a consumer's production dependency tree). A backend package whose only `@obsidion/*` usage is types/constants can drop `@obsidion/sdk` and `@obsidion/contracts` from its `dependencies` and depend solely on `@obsidion/core`.

## Subpath exports

Two named exports — there is intentionally **no** root `.` export. Pick the right axis at the import site:

```ts
import { Network, ContractName, BaseTransactionResult, AUTH_TYPE } from "@obsidion/core/types"
import { Network, FPCPaymentType, DEFAULT_CONTRACTS, L1_CHAIN_ID, DEFAULT_DECIMALS } from "@obsidion/core/constants"
```

- `./types` — type aliases, interfaces, enum *type* identities (transaction result types, `ContractName`, `IContractServiceStorage`, paylink commitment types, etc.).
- `./constants` — runtime values: enum *runtime* objects (`Network`, `FPCPaymentType`, `AUTH_TYPE`, the seven cross-cutting domain enums), plain literals (`DEFAULT_CONTRACTS`, decimals, chain IDs), `process.env`-derived URLs, and pure helpers (`getFPCContractName`).

Enums appear under both subpaths from a single declaration: the runtime form lives in `./constants`, the type identity is re-exported from `./types`.

## Invariants

These are load-bearing — the CI guardrail at `scripts/verify-core-isolation.mjs` enforces them on every push:

1. **No transitive imports of contract artifacts.** Resolution from `dist/types/index.js` and `dist/constants/index.js` must never reach `@obsidion/contracts/dist/`, `@obsidion/sdk/dist/`, or `@aztec/*/dest/`.
2. **`@aztec/*` references are type-only.** Compiled output strips them. They are `devDependencies` used to typecheck this package, not dependencies imposed on consumers.
3. **`process.env` reads stay verbatim.** The `process.env.X || "fallback"` evaluation timing is what mobile env-bridging in `wallet-mobile/src/config.ts` depends on — do not memoize, lazy-getter, or convert to a getter property. The `_env()` helper guards `typeof process` for browser/worker contexts that lack a polyfill, but the eager-at-module-load semantics are preserved.

## Build

```sh
pnpm --filter @obsidion/core build
```

`tsc -b` only. Single-second build on a cold cache.

## Adding a new symbol

- **Cross-cutting?** (Used by 2+ packages outside SDK/contracts.) Add it here. Decide whether it's a type (`./types`), a runtime value (`./constants`), or both (mirror across the subpaths from a single declaration like `Network`).
- **Single-package consumer?** Keep it where it's used. Promotion to core is a one-way door — don't pre-emptively elevate.
- **Carries `@aztec/*` runtime?** Don't add to core. Find a different home in SDK or contracts.

## Origin

This package was introduced by the refactor documented in [`docs/plans/2026-04-27-001-refactor-shared-core-package-plan.md`](../../docs/plans/2026-04-27-001-refactor-shared-core-package-plan.md) and the upstream brainstorm [`docs/brainstorms/2026-04-27-shared-types-package-requirements.md`](../../docs/brainstorms/2026-04-27-shared-types-package-requirements.md). The brainstorm's CI Baseline section captures pre- and post-refactor measurements; the targeted Sender Discovery CI win was 4m38s → 1m27s (−69%).
