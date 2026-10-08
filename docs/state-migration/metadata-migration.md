# Funded metadata migration

Metadata migration runs in `packages/web-wallet`. Shared migration orchestration and persistence belong in `@obsidion/front-core`, contract interaction belongs in `@obsidion/sdk`, and browser signing, storage wiring, and UI belong in `web-wallet`.

`updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for the destination portal and intent 3.

`prepareMetadataUpdate` in sdk encodes the destination's `UserRecord` from the wallet's destination address, stealth public key, and resolver operator. It never reads or converts the old metadata record. The current destination controller supplies the expected state hash, including zero for an absent record. The wallet binds the live metadata registry, controller, destination rollup, NamePortal, FPC recipient, deposit commitment, and recovery commitment before asking for consent. Registry and state changes during signing or before submission require preparation again.

`signMetadataConsent` in front-core signs the digest produced by Oxide's `metadataUpdateDigest` followed by `oxideAccountPersonalSignDigest`. It reads the registered account's installed keys. Bootstrap signing is available only while that account has no installed passkey and the wallet's bootstrap key matches its owner. Passkey signing matches both public-key coordinates, uses the installed key's index, and delegates the assertion to the platform. Cancellation and unavailable passkeys never fall back to bootstrap. This is a metadata consent signature, not a UserOperation.

Preparing quotes the funded SIPA's deployed `depositFee` plus the destination portal's `FPC_FUNDING_CUT` (`quotedDepositFee`) rather than assuming a default. Settlement requires funding above that fee. The funded SIPA and public metadata update execute in one L1 transaction and are publicly linkable. Preparing the adapter does not consume FPC sponsorship or submit a transaction.

## Source proof systems

The destination pin does not select a source refund proof system. Each frozen source must retain its own pinned toolchain and artifacts, with recorded provenance. Source artifacts and dependencies must never resolve through destination `vendor/oxide`, and generated files or dependency directories must not be shared between worktrees with symlinks. A browser source adapter must consume an isolated source runtime through an explicit interface.

## Validation

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation.

`prepareMigrationBootstrap` prepares one ClaimFPC transaction with an optional source refund operation, the metadata SIPA's event, and its deploy-and-sweep operation through the destination's deposit subsidy. It verifies that the recipient, metadata address, deposit secret and FPC agree, that the deposit subsidy would deploy the same SIPA, and checks the identity's on-chain subscription nullifier before using the bootstrap rail. An already subscribed account may use its registered rail instead. Preparing never submits a transaction.

Run `pnpm test:e2e:metadata-bootstrap` from `packages/front-core` against `aztec start --local-network`, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. The fixture registers OxideAccount identities the way Oxide's own migration fixture does, verifies bootstrap/passkey metadata consent through ERC-1271, and submits the real ClaimFPC batch. Oxide's relayer, started through `runRelayer` in its own runtime, discovers both broadcast operations through the node and retains them across a restart in SQLite. The wallet never seeds that store or sends a payload to the relayer.

| L1 consent | Metadata bytes / tier | Refund calldata bytes / tier | Top-level calls | DA gas | L2 gas |
| --- | --- | --- | --- | --- | --- |
| Bootstrap | 932 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |
| Installed passkey | 1,316 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |

These local sandbox measurements fit the ClaimFPC caps of 16,000 DA and 2,250,000 L2 gas. The refund calldata carries representative proof-sized bytes; it is not an executable source refund proof. The fixture deploys its own ClaimFPC with the open (`BY_ANY`) policy that production rails use, so the batch is bounded by those gas caps, not by a list of calls. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.

## Durable browser flow

`MetadataMigrationService` owns contract reads and transaction construction in the SDK. `MetadataMigrationController` and `runMetadataMigration` in front-core persist the signed plan and each transaction hash before RPC submission, reconcile actual chain state on resume, and pause after the current step. The browser supplies account-scoped storage, a cross-tab lock, active-passkey signing, and the migration dialog. An unknown transaction is retained without a fresh broadcast; an unpublished stale plan can be prepared again. A changed destination registry or controller stops funding and sponsorship activation.

Live sources use sponsored withdrawals that settle into the source's plain withdrawal executor; the exit pays `WITHDRAW_RELAYER_TIP` and the source portal's funding cut. Frozen sources supply a generation-bound `FrozenMigrationRuntime`; the source adapter selects a sufficient batch within that runtime's note limit and retains the exact selection for a retry. Remaining batches publish a refund operation and an ordinary DepositSIPA through recurring sponsorship. Completion requires source refund evidence and destination message/receipt evidence. The included `FrozenNotesMigrationRuntime` supports the pinned Aztec 5.2.0 proof generation: Oxide's `buildRefundFrozenNotesPortalCalldata` pays the SIPA through the source's plain withdrawal executor, and the account's passkey authorizes the refund. The runtime refuses a refund circuit left as a build stub; `pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles the real ones. In the browser a frozen migration also needs the source deployment's enclave, which co-signs each refund, and a WebAuthn account. An older runtime must execute independently and implement the same public-data interface.

The browser's historic-deployment discovery covers same-rollup deployments. On a frozen portal the residual probe counts the notes still refundable, since a refund pays on L1 and leaves the L2 notes in place. Inter-rollup browser runtime integration and historical-release compatibility are follow-up work.

## Settlement coverage

`metadataSettlement.e2e.ts` in `packages/front-core` runs the wallet's durable controller against a real ClaimFPC and Oxide's relayer: the bootstrap broadcast, the funded SIPA's deploy-and-sweep through the destination's deposit subsidy and operation executor, the NamePortal attestation, the registered subscription, the destination receipt, and a further sponsored transaction. It restarts the relayer and recreates the controller between publication and funding, and again after subscription. Run `pnpm test:e2e:metadata-settlement` from `packages/front-core` against `aztec start --local-network`, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`.

The externally funded cases mint test principal to the prepared migration address. `compatible` keeps the destination record. `absent` has governance install an empty destination registry first, so the wallet derives the record with no existing state. `absent-passkey` adds an installed passkey and a different destination address, stealth key and resolver operator; its consent uses a valid P-256 WebAuthn fixture, not a hardware authenticator. Each passed in about 51s. The relayer runs its production profit policy against a $1 ETH price stub; this does not establish production economics.

Oxide removed its incompatible legacy-layout registry fixture, and the wallet encodes only the current record schema, so a destination with a different metadata layout is outside this coverage.

## Same-rollup live-source settlement

Run the settlement test with `METADATA_LIVE_SOURCE=1`. It deploys a second live portal on the same Aztec 5.2.0 rollup, funds the source with 50 tokens, and selects source sponsorship by reading the real ClaimFPC subscription. The wallet broadcasts the metadata SIPA, performs a sponsored source withdrawal into the source's plain withdrawal executor, and the relayer releases it to that SIPA. After metadata settlement and registered subscription, it withdraws the remainder through an ordinary DepositSIPA. The final balance is the 50 tokens less each recorded exit fee, the metadata fee and the ordinary deposit fee. The source portal is asserted live before and after the flow; the fixture never freezes it. The case passed in 178s.

## Same-rollup frozen-source settlement

Run the settlement test with `METADATA_FROZEN_SOURCE=1`, after `pnpm --filter @obsidion/oxide-build build:refund-circuits`. It deploys the live-source portal, turns its 50 tokens into two private notes with a self-transfer, waits until their block is proven (`waitForProvenBlock` in `@obsidion/e2e-harness`), and freezes the portal as its owner. The bootstrap carries a real frozen-notes refund of the larger note, and `recoverRemaining` refunds the other into an ordinary DepositSIPA. The relayer and the wallet restart after publication, after the refund executes and after subscription, and each wallet restart rebuilds the source, service and controller from storage. The final balance is the 50 tokens less one relayer tip per refund, the metadata fee and an ordinary deposit fee per remainder; every refunded nullifier is spent on L1, and nothing refundable remains. The case passed in 206s.

## Compatibility follow-up

Real cross-Aztec and historical-release compatibility testing is tracked separately in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing). Real settlement tests use Aztec 5.2.0. Future-rollup mocks can establish wallet routing, authorization, sequencing, and recovery behavior, but cannot establish compatibility with a future protocol or proof system. Frozen-deposit and unprocessed-deposit refunds, two-rollup settlement, paylink escrows, production relayer economics, and hardware WebAuthn are outside the settlement coverage described here.

