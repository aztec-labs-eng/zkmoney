# Funded metadata migration

The metadata migration integration pins the destination Oxide dependency to `7289520966f026140e1c56158142658b1de7522d`. All changes in the wallet stack consume this one pin. `updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for intent 3.

`prepareMetadataUpdate` in sdk encodes the destination's `UserRecord` from the wallet's destination address, stealth public key, and resolver operator. It never reads or converts the old metadata record. The current destination controller supplies the expected state hash, including zero for an absent record. The wallet binds the live metadata registry, controller, destination rollup, NamePortal, FPC recipient, deposit commitment, and recovery address before asking for consent. Registry and state changes during signing or before submission require preparation again.

`signMetadataConsent` in front-core signs the digest produced by Oxide's `metadataUpdateDigest` followed by `oxideAccountPersonalSignDigest`. It reads the registered account's installed keys. Bootstrap signing is available only while that account has no installed passkey and the wallet's bootstrap key matches its owner. Passkey signing matches both public-key coordinates, uses the installed key's index, and delegates the assertion to the platform. Cancellation and unavailable passkeys never fall back to bootstrap. This is a metadata consent signature, not a UserOperation.

The funded SIPA charges its deployed `depositFee`; preparing reads that immutable rather than assuming the default 0.5 DAI. Settlement requires funding above the fee and a positive deposit. The funded SIPA and public metadata update execute in one L1 transaction and are publicly linkable. Preparing the adapter does not consume FPC sponsorship or submit a transaction.

## Source proof systems

The destination pin does not select a source refund proof system. The isolated `packages/mobile/generations/v4` snapshot continues to be reproduced from its own pinned source and records that provenance in `SNAPSHOT.json`. Its artifacts and dependencies must never resolve through destination `vendor/oxide`, and generated files or dependency directories must not be shared between worktrees with symlinks.

`MigrationService.emitExitL1Operation` requires an explicit source Pool ABI generation. `current` uses Oxide's public `encodeProcessWithdrawalsOperation`; `legacy-floors` retains the existing four-argument encoder for deployed historic Pools. This choice describes deployed bytecode, independently of whether a source rollup is live or frozen. Refund requests must be built in the source toolchain and retain the source portal, Pool, token, subsidy manager, verifier, and proof artifacts.

## Validation

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation.

`prepareMigrationBootstrap` prepares one ClaimFPC transaction with optional account setup, a source refund operation, and the metadata SIPA broadcast. It verifies that the recipient, metadata address, deposit secret and FPC agree, checks the identity's on-chain subscription nullifier before using the bootstrap rail, and rejects batches above four top-level calls. An already subscribed account may use its registered rail instead. Preparing never submits a transaction.

Run `METADATA_MIGRATION_E2E=1 pnpm exec vitest run test/migration/metadataBootstrap.live.test.ts` from `packages/sdk` against a local v5.2.0 sandbox, after `pnpm build-contracts -c claim_fpc`, `pnpm build-contracts -c sipa_broadcaster`, and the backend oxide-relayer runner's `pnpm build`. The fixture registers actual OxideAccount identities, verifies bootstrap/passkey metadata consent through ERC-1271, and submits the real ClaimFPC batch. Oxide's SIPASyncer and L1OperationSyncer discover both broadcasts through the node and retain them across a process restart in SQLite. The wallet never seeds that store or sends a payload to the worker.

| L1 consent | Metadata bytes / tier | Refund calldata bytes / tier | Top-level calls | DA gas | L2 gas |
| --- | --- | --- | --- | --- | --- |
| Bootstrap | 768 / large | 9,508 / 16K | 3 | 2,752 | 824,217 |
| Installed passkey | 1,152 / large | 9,508 / 16K | 3 | 2,752 | 824,217 |

These local sandbox measurements fit the deployed policy's 16,000 DA / 2,000,000 L2 gas caps. The refund calldata in this measurement fixture carries representative proof-sized bytes; it is not an executable source refund proof. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.
