# Funded metadata migration

`updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for the destination portal and intent 3.

`prepareMetadataUpdate` in sdk encodes the destination's `UserRecord` from the wallet's destination address, stealth public key, and resolver operator. It never reads or converts the old metadata record. The current destination controller supplies the expected state hash, including zero for an absent record. The wallet binds the live metadata registry, controller, destination rollup, NamePortal, FPC recipient, deposit commitment, and recovery commitment before asking for consent. Registry and state changes during signing or before submission require preparation again.

`signMetadataConsent` in front-core signs the digest produced by Oxide's `metadataUpdateDigest` followed by `oxideAccountPersonalSignDigest`. It reads the registered account's installed keys. Bootstrap signing is available only while that account has no installed passkey and the wallet's bootstrap key matches its owner. Passkey signing matches both public-key coordinates, uses the installed key's index, and delegates the assertion to the platform. Cancellation and unavailable passkeys never fall back to bootstrap. This is a metadata consent signature, not a UserOperation.

Preparing quotes the funded SIPA's deployed `depositFee` plus the destination portal's `FPC_FUNDING_CUT` (`quotedDepositFee`) rather than assuming a default. Settlement requires funding above that fee. The funded SIPA and public metadata update execute in one L1 transaction and are publicly linkable. Preparing the adapter does not consume FPC sponsorship or submit a transaction.

## Validation

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation.

`prepareMigrationBootstrap` prepares one ClaimFPC transaction with an optional source refund operation, the metadata SIPA's event, and its deploy-and-sweep operation through the destination's deposit subsidy. It verifies that the recipient, metadata address, deposit secret and FPC agree, that the deposit subsidy would deploy the same SIPA, and checks the identity's on-chain subscription nullifier before using the bootstrap rail. An already subscribed account may use its registered rail instead. Preparing never submits a transaction.

Run `pnpm test:e2e:metadata-bootstrap` from `packages/front-core` against `aztec start --local-network`, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. The fixture registers OxideAccount identities the way Oxide's own migration fixture does, verifies bootstrap/passkey metadata consent through ERC-1271, and submits the real ClaimFPC batch. Oxide's relayer, started through `runRelayer` in its own runtime, discovers both broadcast operations through the node and retains them across a restart in SQLite. The wallet never seeds that store or sends a payload to the relayer.

| L1 consent | Metadata bytes / tier | Refund calldata bytes / tier | Top-level calls | DA gas | L2 gas |
| --- | --- | --- | --- | --- | --- |
| Bootstrap | 932 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |
| Installed passkey | 1,316 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |

These local sandbox measurements fit the ClaimFPC caps of 16,000 DA and 2,250,000 L2 gas. The refund calldata carries representative proof-sized bytes; it is not an executable source refund proof. The fixture deploys its own ClaimFPC with the open (`BY_ANY`) policy that production rails use, so the batch is bounded by those gas caps, not by a list of calls. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.
