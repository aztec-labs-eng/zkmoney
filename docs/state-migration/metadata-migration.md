---
title: Metadata Migration
---

# Metadata migration

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's record to the destination's metadata registry and moves the account's funds off the retired source portal. The destination must publish `updateMetadataSIPAImplementation`, an optional manifest field, from a factory that serves it.

sdk owns contract interaction, front-core owns the durable flow and its persistence, and web-wallet supplies browser signing, storage, locking and the migration dialog.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key and resolver operator. It never reads the old record, so the destination may hold an older record or none. The update commits to the destination record's current state and to the live registry, controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet prepares again.

## Source proof systems

The destination pin does not select a source refund proof system. Each frozen source must retain its own pinned toolchain and artifacts, with recorded provenance. Source artifacts and dependencies must never resolve through destination `vendor/oxide`, and generated files or dependency directories must not be shared between worktrees with symlinks. A browser source adapter must consume an isolated source runtime through an explicit interface.

## Validation

## Consent

The registered account authorizes the update with a signature its contract verifies (ERC-1271) before the plan is saved. An account with no installed passkey signs with the wallet's bootstrap key. Otherwise one of its installed passkeys signs, and a cancelled or unavailable passkey never falls back to the bootstrap key.

## Bootstrap transaction

The first destination transaction is sponsored by the destination's ClaimFPC, through the account's registered rail or, failing that, its one-time NameClaim rail. An identity that already spent its NameClaim allowance on that FPC is refused; a metadata update does not renew it. The transaction carries the source's first refund when there is one, the SIPA's notification to the account, and the SIPA's deploy-and-sweep operation, which the relayer runs through the destination's deposit subsidy once the SIPA holds funds. Preparing checks every binding and signature and sends nothing.

## Durable flow

The migration is a saved state machine that takes at most one transaction step per pass: publish the bootstrap, fund the SIPA, wait for the deposit and the registration attestation, activate recurring sponsorship, then recover the remaining source funds. Each transaction hash is saved before submission and chain state is reconciled on every pass, so a restart never resends a transaction whose outcome is unknown. A plan that was never submitted is prepared again after a stale-state error. After publication, a changed destination registry or controller stops the flow before funding or sponsorship activation. A migration starts only from the user's action and runs under a per-account cross-tab lock. Running a completed migration again picks up funds that reached the source after it.

## Sources

Live sources use sponsored withdrawals that settle into the source's plain withdrawal executor; the exit pays `WITHDRAW_RELAYER_TIP` and the source portal's funding cut. Frozen sources supply a generation-bound `FrozenMigrationRuntime`; the source adapter selects a sufficient batch within that runtime's note limit and retains the exact selection for a retry. Remaining batches publish a refund operation and an ordinary DepositSIPA through recurring sponsorship. Completion requires source refund evidence and destination message/receipt evidence. The included `FrozenNotesMigrationRuntime` supports the pinned Aztec 5.2.0 proof generation: Oxide's `buildRefundFrozenNotesPortalCalldata` pays the SIPA through the source's plain withdrawal executor, and the account's passkey authorizes the refund. The runtime refuses a refund circuit left as a build stub; `pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles the real ones. In the browser a frozen migration also needs the source deployment's enclave, which co-signs each refund, and a WebAuthn account. An older runtime must execute independently and implement the same public-data interface.

The browser's historic-deployment discovery covers same-rollup deployments. On a frozen portal the residual probe counts the notes still refundable, since a refund pays on L1 and leaves the L2 notes in place. Inter-rollup browser runtime integration and historical-release compatibility are follow-up work.

A frozen source portal is rejected.

## Detection

When the pinned deployment publishes `updateMetadataSIPAImplementation`, the wallet moves every source through this flow; otherwise it keeps the intra-rollup migration. At boot it probes each retired deployment on the active rollup for residual funds and offers to continue an unfinished saved migration. With no retired deployment, an account whose destination record is outdated is offered an externally funded migration.

## Limits

The wallet encodes only the current record schema, so a destination registry with another layout is not supported. Settlement is tested on Aztec 5.2.0 only; cross-version and historical-release compatibility is tracked in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

Run the settlement test with `METADATA_LIVE_SOURCE=1`. It deploys a second live portal on the same Aztec 5.2.0 rollup, funds the source with 50 tokens, and selects source sponsorship by reading the real ClaimFPC subscription. The wallet broadcasts the metadata SIPA, performs a sponsored source withdrawal into the source's plain withdrawal executor, and the relayer releases it to that SIPA. After metadata settlement and registered subscription, it withdraws the remainder through an ordinary DepositSIPA. The final balance is the 50 tokens less each recorded exit fee, the metadata fee and the ordinary deposit fee. The source portal is asserted live before and after the flow; the fixture never freezes it. The case passed in 178s.

## Same-rollup frozen-source settlement

Run the settlement test with `METADATA_FROZEN_SOURCE=1`, after `pnpm --filter @obsidion/oxide-build build:refund-circuits`. It deploys the live-source portal, turns its 50 tokens into two private notes with a self-transfer, waits until their block is proven (`waitForProvenBlock` in `@obsidion/e2e-harness`), and freezes the portal as its owner. The bootstrap carries a real frozen-notes refund of the larger note, and `recoverRemaining` refunds the other into an ordinary DepositSIPA. The relayer and the wallet restart after publication, after the refund executes and after subscription, and each wallet restart rebuilds the source, service and controller from storage. The final balance is the 50 tokens less one relayer tip per refund, the metadata fee and an ordinary deposit fee per remainder; every refunded nullifier is spent on L1, and nothing refundable remains. The case passed in 206s.

## Compatibility follow-up

Real cross-Aztec and historical-release compatibility testing is tracked separately in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing). Real settlement tests use Aztec 5.2.0. Future-rollup mocks can establish wallet routing, authorization, sequencing, and recovery behavior, but cannot establish compatibility with a future protocol or proof system. Frozen-deposit and unprocessed-deposit refunds, two-rollup settlement, paylink escrows, production relayer economics, and hardware WebAuthn are outside the settlement coverage described here.

`pnpm test:e2e:metadata-bootstrap` and `pnpm test:e2e:metadata-settlement` in `packages/front-core` run against `aztec start --local-network` and Oxide's relayer, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. `metadataSettlement.e2e.ts` describes the settlement modes.
