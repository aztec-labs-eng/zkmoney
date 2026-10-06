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

## Durable flow

The migration is a saved state machine that takes at most one transaction step per pass: publish the bootstrap, fund the SIPA, wait for the deposit and the registration attestation, activate recurring sponsorship, then recover the remaining source funds. Each transaction hash is saved before submission and chain state is reconciled on every pass, so a restart never resends a transaction whose outcome is unknown. A plan that was never submitted is prepared again after a stale-state error. After publication, a changed destination registry or controller stops the flow before funding or sponsorship activation. A migration starts only from the user's action and runs under a per-account cross-tab lock.

## Sources

Live sources use sponsored withdrawals that settle into the source's plain withdrawal executor; the exit pays `WITHDRAW_RELAYER_TIP` and the source portal's funding cut. Remaining funds leave through an ordinary DepositSIPA under recurring sponsorship. A frozen source portal is rejected: it needs a refund adapter, which this flow does not include.

The browser's historic-deployment discovery covers same-rollup deployments. Inter-rollup browser runtime integration and historical-release compatibility are follow-up work.

## Settlement coverage

`metadataSettlement.e2e.ts` in `packages/front-core` runs the wallet's durable controller against a real ClaimFPC and Oxide's relayer: the bootstrap broadcast, the funded SIPA's deploy-and-sweep through the destination's deposit subsidy and operation executor, the NamePortal attestation, the registered subscription, the destination receipt, and a further sponsored transaction. It restarts the relayer and recreates the controller between publication and funding, and again after subscription. Run `pnpm test:e2e:metadata-settlement` from `packages/front-core` against `aztec start --local-network`, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`.

The externally funded cases mint test principal to the prepared migration address. `compatible` keeps the destination record. `absent` has governance install an empty destination registry first, so the wallet derives the record with no existing state. `absent-passkey` adds an installed passkey and a different destination address, stealth key and resolver operator; its consent uses a valid P-256 WebAuthn fixture, not a hardware authenticator. Each passed in about 51s. The relayer runs its production profit policy against a $1 ETH price stub; this does not establish production economics.

Oxide removed its incompatible legacy-layout registry fixture, and the wallet encodes only the current record schema, so a destination with a different metadata layout is outside this coverage.

## Same-rollup live-source settlement

Run the settlement test with `METADATA_LIVE_SOURCE=1`. It deploys a second live portal on the same Aztec 5.2.0 rollup, funds the source with 50 tokens, and selects source sponsorship by reading the real ClaimFPC subscription. The wallet broadcasts the metadata SIPA, performs a sponsored source withdrawal into the source's plain withdrawal executor, and the relayer releases it to that SIPA. After metadata settlement and registered subscription, it withdraws the remainder through an ordinary DepositSIPA. The final balance is the 50 tokens less each recorded exit fee, the metadata fee and the ordinary deposit fee. The source portal is asserted live before and after the flow; the fixture never freezes it. The case passed in 178s.

## Compatibility follow-up

Real cross-Aztec and historical-release compatibility testing is tracked separately in [ULT-966](https://linear.app/aztec-labs/issue/ULT-966/track-wallet-version-compatibility-testing). Real settlement tests use Aztec 5.2.0. Frozen-note and frozen-deposit refund settlement, paylink escrows, production relayer economics, and hardware WebAuthn are outside the settlement coverage described here.

