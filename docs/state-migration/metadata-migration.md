# Funded metadata migration

This stack targets `packages/web-wallet`; mobile integration is outside its scope. Shared migration orchestration and persistence belong in `@obsidion/front-core`, contract interaction belongs in `@obsidion/sdk`, and browser signing, storage wiring, and UI belong in `web-wallet`. These existing libraries provide the required boundaries without a separate library extraction.

The metadata migration integration pins the destination Oxide dependency to `7289520966f026140e1c56158142658b1de7522d`. All changes in the wallet stack consume this one pin. `updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for intent 3.

`prepareMetadataUpdate` in sdk encodes the destination's `UserRecord` from the wallet's destination address, stealth public key, and resolver operator. It never reads or converts the old metadata record. The current destination controller supplies the expected state hash, including zero for an absent record. The wallet binds the live metadata registry, controller, destination rollup, NamePortal, FPC recipient, deposit commitment, and recovery address before asking for consent. Registry and state changes during signing or before submission require preparation again.

`signMetadataConsent` in front-core signs the digest produced by Oxide's `metadataUpdateDigest` followed by `oxideAccountPersonalSignDigest`. It reads the registered account's installed keys. Bootstrap signing is available only while that account has no installed passkey and the wallet's bootstrap key matches its owner. Passkey signing matches both public-key coordinates, uses the installed key's index, and delegates the assertion to the platform. Cancellation and unavailable passkeys never fall back to bootstrap. This is a metadata consent signature, not a UserOperation.

The funded SIPA charges its deployed `depositFee`; preparing reads that immutable rather than assuming the default 0.5 DAI. Settlement requires funding above the fee and a positive deposit. The funded SIPA and public metadata update execute in one L1 transaction and are publicly linkable. Preparing the adapter does not consume FPC sponsorship or submit a transaction.

## Source proof systems

The destination pin does not select a source refund proof system. Each frozen source must retain its own pinned toolchain and artifacts, with recorded provenance. Source artifacts and dependencies must never resolve through destination `vendor/oxide`, and generated files or dependency directories must not be shared between worktrees with symlinks. The existing mobile generation runtime is outside this stack; a browser source adapter must consume an isolated source runtime through an explicit interface.

`MigrationService.emitExitL1Operation` requires an explicit source Pool ABI generation. `current` uses Oxide's public `encodeProcessWithdrawalsOperation`; `legacy-floors` retains the existing four-argument encoder for deployed historic Pools. This choice describes deployed bytecode, independently of whether a source rollup is live or frozen. Refund requests must be built in the source toolchain and retain the source portal, Pool, token, subsidy manager, verifier, and proof artifacts.

## Validation

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation.

`prepareMigrationBootstrap` prepares one ClaimFPC transaction with optional account setup, a source refund operation, and the metadata SIPA broadcast. It verifies that the recipient, metadata address, deposit secret and FPC agree, checks the identity's on-chain subscription nullifier before using the bootstrap rail, and rejects batches above four top-level calls. An already subscribed account may use its registered rail instead. Preparing never submits a transaction.

Run `METADATA_MIGRATION_E2E=1 pnpm exec vitest run test/migration/metadataBootstrap.live.test.ts` from `packages/sdk` against a local v5.2.0 sandbox, after `pnpm build-contracts -c claim_fpc`, `pnpm build-contracts -c sipa_broadcaster`, `pnpm build-contracts -c oxide_token_contract`, and the backend oxide-relayer runner's `pnpm build`. The token JSON must be rebuilt from the pin even when the checked-in generated TypeScript is unchanged. The fixture registers actual OxideAccount identities, verifies bootstrap/passkey metadata consent through ERC-1271, and submits the real ClaimFPC batch. Oxide's SIPASyncer and L1OperationSyncer discover both broadcasts through the node and retain them across a process restart in SQLite. The wallet never seeds that store or sends a payload to the worker.

| L1 consent | Metadata bytes / tier | Refund calldata bytes / tier | Top-level calls | DA gas | L2 gas |
| --- | --- | --- | --- | --- | --- |
| Bootstrap | 768 / large | 9,508 / 16K | 3 | 2,752 | 824,217 |
| Installed passkey | 1,152 / large | 9,508 / 16K | 3 | 2,752 | 824,217 |

These local sandbox measurements fit the deployed policy's 16,000 DA / 2,000,000 L2 gas caps. The refund calldata in this measurement fixture carries representative proof-sized bytes; it is not an executable source refund proof. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.

## Durable browser flow

`MetadataMigrationService` owns contract reads and transaction construction in the SDK. `MetadataMigrationController` and `runMetadataMigration` in front-core persist the signed plan and each transaction hash before RPC submission, reconcile actual chain state on resume, and pause after the current step. The browser supplies account-scoped storage, a cross-tab lock, active-passkey signing, and the migration dialog. An unknown transaction is retained without a fresh broadcast; an unpublished stale plan can be prepared again. A changed destination registry or controller stops funding and sponsorship activation.

Live sources use sponsored withdrawals. Frozen sources supply a generation-bound `FrozenMigrationRuntime`; the source adapter selects a sufficient batch within that runtime's note limit and retains the exact selection for a retry. It simulates the encoded operation against the deployed source Pool and verifier before consuming destination sponsorship, and rechecks selected notes even when a proof is cached. Remaining batches publish a refund operation and an ordinary DepositSIPA through recurring sponsorship. Completion requires source refund evidence and destination message/receipt evidence. The included `FrozenNotesMigrationRuntime` supports the pinned Aztec 5.2.0 proof generation; older runtimes execute independently through the same public-data interface.

The browser's historic-deployment discovery still covers same-rollup deployments. The isolated v4 runtime has passed the inter-rollup Node fixture below, but its browser build encounters native KZG imports in historical Oxide. It is not yet wired into the web wallet. See the [source-generation adapter and upstream import proposal](../../packages/sdk/source-generations/v4/README.md) for provenance, reproduction, and the unresolved browser boundary. No dependency implementation is copied or locally patched to bypass it.

The zero-old-funds settlement test runs the actual wallet transaction, ClaimFPC, independently running Oxide relayer, SIPA sweep, message wait, registered subscription, deposit receipt, and a further sponsored transaction. It restarts both the relayer and wallet controller. Its external principal is test-minted, and its local gas policy reflects Anvil's near-zero base fee; it does not establish production economics or frozen-source settlement.

## Incompatible registry settlement coverage

`metadataSettlement.live.test.ts` also replaces the shared destination metadata registry with an empty current-schema instance, retaining the NameRegistry owner and name. Its legacy case first points NameRegistry at Oxide's `IncompatibleLegacyMetadata` Solidity fixture, which stores arbitrary compressed-key bytes and cannot answer the current controller's state-hash read. Governance then installs the destination registry; the wallet derives the new record without decoding or modifying those legacy bytes. The fixture reads the upstream test artifact from `vendor/oxide/l1-contracts/out/MetadataUpdate.t.sol/IncompatibleLegacyMetadata.json`, generated by the pinned Solidity build.

Compatible, absent-record, and legacy-layout external-funding cases passed through real settlement (226.91s total). The legacy-layout case also passed with an installed passkey and a different destination address, stealth key, and resolver operator (111.38s). Passkey consent uses a valid P-256 WebAuthn fixture; this is not a hardware authenticator test.

## Inter-rollup frozen-note settlement

The isolated source fixture uses wallet commit `972bd9b1c5f6dd9da3240d1d3d7c10143e3e8815`, its historical Oxide pin `a1294664791d86a3b5b3e9a9da30e4140908cbfd`, and Aztec 4.3.0. It has its own dependency installation, official compiler, source PXE, and compiled frozen-note refund artifact. The destination remains Aztec 5.2.0 at the stack's single Oxide pin. The two local rollups share an Anvil chain and underlying test token.

The complete inter-rollup case passed in 317.06s, including setup. A cold source PXE rediscovers two notes totaling 50 tokens after restoring the sender address book. After the source portal is frozen, no transaction is submitted to the old L2: its runtime generates the refund proofs, and the destination ClaimFPC transaction publishes both signed instructions. The real Oxide discovery and execution workers release the first source batch to UpdateMetadataSIPA, perform the metadata update and deposit, and deliver the NamePortal attestation. The wallet activates recurring sponsorship, receives the first deposit, then broadcasts and settles the remaining refund through an ordinary DepositSIPA. The final destination balance is 48.85 tokens: 50 less two 0.2 source tips, the deployed 0.5 metadata fee, and the deployed 0.25 ordinary deposit fee. The test also executes a subsequent sponsored transaction.

This case uses a genuinely incompatible legacy registry layout and a changed destination address, key, and resolver. It restarts the relayer and recreates the wallet controller at settlement boundaries. Source batch persistence is tested separately; the source fixture process is not restarted during settlement. The source's local rollup uses test proof settlement, while the frozen-note refund proof is verified by the deployed source verifier. Frozen-deposit refunds, paylink escrows, production relayer economics, and inter-version browser execution are not covered.

## Same-rollup live-source settlement

Run the settlement test with `METADATA_MIGRATION_E2E=1 METADATA_LIVE_SOURCE=1`, after building the pinned token artifact and running `pnpm build:test` in the sandbox oxide-relayer runner. The latter builds the registered test signer in the relayer's own dependency installation. Do not set `MIGRATION_V4_CHECKOUT` in this mode.

The live-source case passed in 399.35s, including setup. It creates two portals on the same Aztec 5.2.0 rollup, funds the source with 50 tokens, and selects source sponsorship by reading the real ClaimFPC subscription. The wallet broadcasts the metadata SIPA, performs a sponsored source withdrawal, and the real Oxide withdrawal processor pays that SIPA. After metadata settlement and registered subscription, it withdraws the remainder through an ordinary DepositSIPA and verifies the same 48.85-token final receipt plus another sponsored transaction. The source portal is asserted live before and after the complete flow; the fixture never freezes it. The relayer and controller are restarted during the flow.

## v5 → v6 nightly validation

The settlement harness is ready to reuse for a v5 source and a v6 destination, but that pair is not yet a runnable full migration. The v6 fast Inbox replaces the v5 `getRoot(checkpoint)` accessor with rolling-hash buckets (`getBucket` and `getCurrentBucketSeq`). Oxide's refund portal still relies on the removed root check, so compiling it against the v6 L1 artifacts requires an upstream refund-verification design. The wallet keeps this boundary explicit and does not add a local legacy-Inbox shim or weaken the refund check. Once Oxide publishes that v6-compatible portal, add a v5 source-generation fixture and run the existing settlement cases against the v6 destination; the source proof artifacts must remain in the v5 checkout.
