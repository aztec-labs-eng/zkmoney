---
title: Metadata Migration
---

# Metadata migration

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's record to the destination's metadata registry and moves the account's funds off the retired source portal. The destination must publish `updateMetadataSIPAImplementation`, an optional manifest field, from a factory that serves it.

sdk owns contract interaction, front-core owns the durable flow and its persistence, and web-wallet supplies browser signing, storage, locking and the migration dialog.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key and resolver operator. It never reads the old record, so the destination may hold an older record or none. The update commits to the destination record's current state and to the live registry, controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet prepares again.

The update executes when its update-metadata SIPA is funded and swept. Funding must exceed the SIPA's deposit fee plus the destination portal's funding cut, and the rest is deposited to the account. The SIPA's deposit and the metadata update execute in one public L1 transaction, so they are linkable.

## Consent

The registered account authorizes the update with a signature its contract verifies (ERC-1271) before the plan is saved. An account with no installed passkey signs with the wallet's bootstrap key. Otherwise one of its installed passkeys signs, and a cancelled or unavailable passkey never falls back to the bootstrap key.

## Bootstrap transaction

The first destination transaction is sponsored by the destination's ClaimFPC, through the account's registered rail or, failing that, its one-time NameClaim rail. An identity that already spent its NameClaim allowance on that FPC is refused; a metadata update does not renew it. The transaction carries the source's first refund when there is one, the SIPA's notification to the account, and the SIPA's deploy-and-sweep operation, which the relayer runs through the destination's deposit subsidy once the SIPA holds funds. Preparing checks every binding and signature and sends nothing.

When the destination record is already current and the account has recurring sponsorship, the wallet publishes no bootstrap and goes straight to recovering the source.

## Durable flow

The migration is a saved state machine that takes at most one transaction step per pass: publish the bootstrap, fund the SIPA, wait for the deposit and the registration attestation, activate recurring sponsorship, then recover the remaining source funds. Each transaction hash is saved before submission and chain state is reconciled on every pass, so a restart never resends a transaction whose outcome is unknown. A plan that was never submitted is prepared again after a stale-state error. After publication, a changed destination registry or controller stops the flow before funding or sponsorship activation. A migration starts only from the user's action and runs under a per-account cross-tab lock. Running a completed migration again picks up funds that reached the source after it.

## Sources

The source funds the SIPA with a first batch, then moves the rest into ordinary DepositSIPAs under recurring sponsorship, one batch at a time. A source portal must escrow the destination's underlying asset; nothing is converted. The migration completes when the destination has received every batch and the source has nothing left.

- **No source funds:** the user funds the SIPA from L1.
- **Live portal:** a sponsored private withdrawal into the SIPA through the source's plain withdrawal executor. Each exit pays the relayer tip and the source portal's funding cut. A live source must share the destination's rollup.
- **Frozen portal:** refunds of the account's frozen notes, proven in the browser, authorized by the account's passkey and co-signed by the source deployment's enclave. Each refund pays only the relayer tip. Proving a batch takes one passkey prompt, repeated if the wallet restarts before publishing it. The first refund rides in the bootstrap transaction, and each later one with its DepositSIPA. A batch takes the largest notes until it covers the funding, within the circuit's note limit, and absorbs the remaining notes when they are too small to refund separately and still fit. The wallet refuses a stub refund circuit (`pnpm --filter @obsidion/oxide-build build:refund-circuits` compiles them) and refunds only from an Aztec 5.2.0 source. Deposits and open paylinks on a frozen portal are not refunded.

## Source proof systems

The included runtime serves the pinned generation. Another source generation must keep its own pinned toolchain and artifacts, with recorded provenance, and run behind `FrozenMigrationRuntime` in its own runtime. Its dependencies and generated files must not resolve through the destination's `vendor/oxide` or be shared between worktrees through symlinks.

## Detection

When the pinned deployment publishes `updateMetadataSIPAImplementation`, the wallet moves every source through this flow; otherwise it keeps the intra-rollup migration. At boot it probes each retired deployment it can reach for residual funds and offers to continue an unfinished saved migration. On a frozen portal it counts what is still refundable, not the token balance, since a refund pays on L1 and leaves the L2 notes in place; an incomplete scan is reported as incomplete, not empty. With no retired deployment, an account whose destination record is outdated is offered an externally funded migration.

## Another rollup

A retired deployment on another rollup is reachable when the active manifest still lists it and a supported version in the active profile names its portal; that version's node is the source node. The wallet opens a second PXE on it, over the store this browser kept for that rollup, and reads and refunds the source there; the destination stays on the active wallet. Only a frozen source migrates across rollups, since a live withdrawal needs the destination's rollup. A deployment on a rollup with no node in the profile is not detected, though its account can still sign in. A source in another generation's profile document is not supported.

## Limits

The wallet encodes only the current record schema, so a destination registry with another layout is not supported. Settlement is tested on Aztec 5.2.0 only; cross-version and historical-release compatibility is tracked in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing).

## Tests

`pnpm test:e2e:metadata-bootstrap` and `pnpm test:e2e:metadata-settlement` in `packages/front-core` run against `aztec start --local-network` and Oxide's relayer, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. `metadataSettlement.e2e.ts` describes the settlement modes.
