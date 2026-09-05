---
title: Sourcing the deposit fee store from the SIPA implementation
---

# Sourcing the deposit fee store from the SIPA implementation

## The claim

Every fee the wallet quotes, gates on, or persists is read from `tuple.depositFeeStore` — the
manifest — and never from the implementation the SIPA actually delegates to. The implementation
bakes its fee store in as a constructor immutable, so it, not the manifest, is what the sweep
charges against.

This is the wallet's version of a finding the relayer audit raised against
`ResolverOperator.depositFeeStore`. It is deliberately **not** fixed in the SIPA-args rework: it
reaches four packages including mobile, which is a different blast radius from an address-derivation
change.

## Why it is smaller than the relayer's version

`bless` requires an implementation's fee store to equal its pool's, and reverts otherwise. The
deploy that blesses an implementation is the same run that publishes the manifest, so pool,
implementation and manifest agree at deploy time by construction. There is no independently settable
value left to diverge.

What remains is a **stale manifest**: a client holding an older manifest than the deployment it
transacts against prices off an address that is no longer the implementation's. That is a real but
narrow window, and it fails toward a wrong fee rather than a wrong address.

## What the wallet does not have

The resolver-operator record is clean. `SipaResolverOperatorRecord.oxidePortal` and
`.depositFeeStore` are read in exactly one place — the equality filter in
`selectManifestResolverOperator` (`packages/sdk/src/services/sipaResolverDiscovery.ts`) that matches
a record against the manifest tuple. Every consumer of a selected record uses only `owner`,
`l2Address`, `url` and `resolverPublicKey`. Nothing in the wallet prices off a resolver record.

That filter is also a partial guard: a manifest whose fee store diverged from the recorded one fails
operator selection closed rather than mispricing. It validates the record against the manifest,
though, not the manifest against the implementation, so it does not cover the case above.

## The sites

All read `tuple.depositFeeStore` and use it where the implementation's immutable is the real
authority.

| Site                                                      | What the value decides                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------- |
| `front-core/src/oxide/sipaClaims.ts`                      | sweepable-vs-recoverable phase, and the `fee` stamped on the record |
| `front-core/src/oxide/oxideRegistrationDeps.ts`           | the registration funding floor                                      |
| `web-wallet/src/features/deposit/sipaGateway.ts`          | the quote shown to the user, and the pre-send hard gate             |
| `web-wallet/src/features/deposit/loadDepositFacts.ts`     | the deposit screen's stated fee                                     |
| `web-wallet/src/features/deposit/sipaSweep.ts`            | whether a self-sweep is built and submitted at all                  |
| `web-wallet/src/features/onboarding/registrationTerms.ts` | the registration deposit skim                                       |
| `web-wallet/src/features/requests/accountlessRequest.ts`  | the amount encoded in an EIP-681 transfer URI                       |
| `sdk/src/services/IntraRollupMigrationService.ts`         | the migration fee floor                                             |
| `mobile/wallet-mobile/src/hooks/useReceiveFromEth.ts`     | fee floor, display, send gate                                       |
| `mobile/wallet-mobile/src/hooks/useSIPADepositFlow.ts`    | fee floor, display, send gate, funding poll                         |

`accountlessRequest.ts` is the sharpest: it prices a real transfer amount someone else will send.

## The one place to change it

All ten funnel through `readSipaFundingStatus` and `readDepositFee` in
`packages/sdk/src/services/sipaClaim.ts`. Both take `depositFeeStore` as a caller-supplied argument
and never derive it. Deriving it there — from the implementation the caller already resolves for the
address — removes every caller's chance to supply a different one, the same way
`deriveRefundableSipaSources` takes its rollup version through the implementation callback rather
than letting the caller pick.

The implementation is already resolved next to most of these reads: `sipaClaims.ts` calls
`readDepositSIPAImplementation(…, BigInt(tuple.rollupVersion))` a few lines above the fee read it
does not derive.
