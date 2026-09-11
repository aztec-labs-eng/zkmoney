# Isolated v4 source

This adapter executes inside wallet commit `972bd9b1c5f6dd9da3240d1d3d7c10143e3e8815`, with its own Oxide submodule at `a1294664791d86a3b5b3e9a9da30e4140908cbfd` and Aztec `4.3.0`. The destination remains on the stack's single `7289520966f026140e1c56158142658b1de7522d` pin and Aztec `5.2.0`. These are separate module graphs and proof artifacts; this does not introduce a second destination pin.

`frozenRuntime.mjs` registers the source account and sender address book in a source PXE, enumerates actual unspent notes, and calls the source Oxide refund builder and Pool encoder. It rejects source transaction submission. The browser host defaults to the source SDK's browser PXE and attested remote signer; the Node fixture injects that same source SDK's Node PXE and registered local test signer. Only public DTOs cross the process boundary. Sender discovery data must come from the source wallet: restoring the account key alone does not reconstruct v4 incoming tags.

The standalone source test passed through real note discovery, refund proof generation, the source Pool and deployed refund verifier, and payout/spent-nullifier assertions. Its local rollup uses Aztec's test proof settlement. The source portal is deliberately frozen as an inter-version fixture; this does not justify freezing a live same-rollup source.

## Preparation

Create a detached worktree at the wallet commit above and initialize its own Oxide and nested Nitro submodules. Install dependencies independently with `pnpm i`. Do not symlink artifacts, dependencies, or source directories from the destination. The source SDK needs `@oxide/refund-proof` as a workspace dependency; its test runner is already part of the historical workspace. Install the source `@aztec/aztec@4.3.0` CLI through pnpm and the matching official Aztec toolchain.

Compile the source contracts with its existing `pnpm build-contracts -e circuits` script, then run `aztec compile --silence-warnings` through pnpm in its `vendor/oxide/noir-projects/frozen_notes_refund` directory. Run `pnpm build` in the source SDK. The unrelated historical zkJWT/App Attest circuits are excluded; the frozen-note refund artifact must be compiled, never replaced by the old build script's empty fallback. Frozen-deposit and unprocessed-deposit refund artifacts are not covered by this adapter or its validation.

From the destination SDK, install only the wallet-owned adapter/test source into the already built source checkout:

```sh
pnpm exec node source-generations/v4/install-fixture.mjs /path/to/v4-checkout
```

With the source node at `localhost:8081`, destination node at `localhost:8080`, and shared local Anvil at `localhost:8545`, run from the destination SDK:

```sh
METADATA_MIGRATION_E2E=1 MIGRATION_V4_CHECKOUT=/path/to/v4-checkout pnpm exec vitest run test/migration/metadataSettlement.live.test.ts
```

The test starts a source fixture process, then creates the destination with the source's actual underlying token. The process channel carries requests to the wallet's source proof runtime; it is not a relayer channel. The destination relayer learns both instructions exclusively from L2 broadcasts. The fixture uses an unfunded source subsidy manager and explicit processor tips; profitability is checked by the real operation executor submission path.

The complete inter-rollup run passed in 317.06s: first refund, funded metadata sweep, NamePortal attestation, registered subscription, receipt, remaining refund through an ordinary DepositSIPA, and another sponsored transaction. It restarts the destination relayer and recreates the wallet controller. The source process remains alive throughout; this is not source-process restart coverage.

The same settlement test also has a live same-rollup source mode. Build the destination token, ClaimFPC, and broadcaster artifacts with the root `pnpm build-contracts` script, then run `pnpm build:test` in `packages/backend/oxide-relayer` to build the test signer in the relayer's isolated upstream workspace. Run `METADATA_MIGRATION_E2E=1 METADATA_LIVE_SOURCE=1 pnpm exec vitest run test/migration/metadataSettlement.live.test.ts` from the destination SDK. Do not set `MIGRATION_V4_CHECKOUT` for this mode; it deploys a second live portal on the destination rollup and uses normal withdrawals without freezing it.

The live-source case passed in 399.35s, including first and remaining withdrawals through the real Oxide withdrawal processor, both deposit sweeps, registered subscription, receipt, and a further sponsored transaction. Both source and destination remain live throughout.

## Browser boundary still unresolved

The experimental `worker.mjs` / `vite.config.mjs` build does not currently pass. The pinned source Oxide imports `Poseidon2Sponge` and `SpongeBlob` from the `@aztec/blob-lib` root in `oxide-lib/src/types.ts` and `oxide-client/src/produce_ancestor_effects_hints.ts`; that root eagerly imports a native KZG addon. Aztec already exposes the relevant implementation via `@aztec/blob-lib/types`. Fixing those imports upstream is the first required step, followed by a complete browser build to identify any additional server imports. No local dependency patch, KZG shim, or copied Aztec implementation is added here. This source runtime is not yet wired into the browser wallet, and a passing Node fixture must not be reported as browser migration coverage.

`upstream-browser-imports.patch` is a reviewable proposal against the historical source Oxide commit, not an applied build patch. Neither the installer nor the fixture applies it. An upstream source compatibility release would need to retain the original Aztec version and circuit/verifier artifacts; the destination pin must remain unchanged.
