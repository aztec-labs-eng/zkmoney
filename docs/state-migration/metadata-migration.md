---
title: Metadata Migration
---

Metadata migration runs in `packages/web-wallet`. Shared migration orchestration and persistence belong in `@obsidion/front-core`, contract interaction belongs in `@obsidion/sdk`, and browser signing, storage wiring, and UI belong in `web-wallet`.

`updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for the destination portal and intent 3.

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's record to the destination's metadata registry and moves the account's funds off the retired source portal. The destination must publish `updateMetadataSIPAImplementation`, an optional manifest field, from a factory that serves it.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key and resolver operator. It never reads the old record, so the destination may hold an older record or none. The update commits to the destination record's current state and to the live registry, controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet prepares again.

The update executes when its update-metadata SIPA is funded and swept. Funding must exceed the SIPA's deposit fee plus the destination portal's funding cut, and the rest is deposited to the account. The SIPA's deposit and the metadata update execute in one public L1 transaction, so they are linkable.

## Consent

The registered account authorizes the update with a signature its contract verifies (ERC-1271) before the plan is saved. An account with no installed passkey signs with the wallet's bootstrap key. Otherwise one of its installed passkeys signs, and a cancelled or unavailable passkey never falls back to the bootstrap key.

## Bootstrap transaction

The first destination transaction is sponsored by the destination's ClaimFPC, through the account's registered rail or, failing that, its one-time NameClaim rail. An identity that already spent its NameClaim allowance on that FPC is refused; a metadata update does not renew it. The transaction carries the source's first refund when there is one, the SIPA's notification to the account, and the SIPA's deploy-and-sweep operation, which the relayer runs through the destination's deposit subsidy once the SIPA holds funds. Preparing checks every binding and signature and sends nothing.

These local sandbox measurements fit the ClaimFPC caps of 16,000 DA and 2,250,000 L2 gas. The refund calldata carries representative proof-sized bytes; it is not an executable source refund proof. The fixture deploys its own ClaimFPC with the open (`BY_ANY`) policy that production rails use, so the batch is bounded by those gas caps, not by a list of calls. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.

## Durable browser flow

`MetadataMigrationService` owns contract reads and transaction construction in the SDK. `MetadataMigrationController` and `runMetadataMigration` in front-core persist the signed plan and each transaction hash before RPC submission, reconcile actual chain state on resume, and pause after the current step. The browser supplies account-scoped storage, a cross-tab lock, active-passkey signing, and the migration dialog. An unknown transaction is retained without a fresh broadcast; an unpublished stale plan can be prepared again. A changed destination registry or controller stops funding and sponsorship activation.

Live sources use sponsored withdrawals that settle into the source's plain withdrawal executor; the exit pays `WITHDRAW_RELAYER_TIP` and the source portal's funding cut. Remaining funds leave through an ordinary DepositSIPA under recurring sponsorship. A frozen source portal is rejected: it needs a refund adapter, which this flow does not include.
