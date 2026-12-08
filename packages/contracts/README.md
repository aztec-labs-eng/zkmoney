# @zkmoney/contracts

## What belongs here

Noir contract artifacts, codegen output, and the TS service layer that
loads compiled artifacts into PXE. Specifically:

- The `.nr` source under `contracts/` and the codegen pipeline that
  produces TS artifacts from it.
- `ContractService` and `ServiceContractBase` — the artifact loader
  and the base class every per-contract service inherits from.
- The transformed-injectable artifact format produced by
  `scripts/transform-artifact.cjs` and the loader on the consumer side.
- Backward-compat re-exports of `@zkmoney/core` types/constants so
  consumers that pull them from `@zkmoney/contracts` keep working.
- The offline paylink codegen under `scripts/` (see below).

This package depends only on `@zkmoney/core` (its leaf). It never
depends on sdk / front-core / web-wallet.

What does NOT belong here:

- Anything that calls `contract.methods.X()` against a deployed instance
  → `@zkmoney/sdk`. Per-contract services like `PaylinkService`,
  `TokenService`, `OidcKeyRegistryService` extend
  `ServiceContractBase` (defined here) but live in sdk because they
  drive contract methods, not artifact loading.
- Storage classes and HTTP services → `@zkmoney/front-core`.
- Business logic that doesn't load artifacts → `@zkmoney/front-core`
  when it is one of the engine's building blocks, and
  `@zkmoney/wallet-features` when it combines them, however many
  features use it.
- Browser-only runtime adapters → `web-wallet/src/`.
- Pure type aliases or runtime-free constants used by 2+ packages →
  `@zkmoney/core` (the leaf).

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.

## Paylink recompilation (`pnpm recompile:paylinks`)

Run it when the paylink Noir source or the zkJWT circuit changes. It re-pins zkJWT and both paylink contracts (email, direct) with `pin:contracts`, refreshes `ZKJWT_VKEY_HASH` in `@zkmoney/core/constants` (and the committed vk) from the new circuit, and prints the paylinks' class ids. No registry, wallet, PXE, or node connection is needed. The canonical package test runs Check D against the committed verification key and both core pins.
