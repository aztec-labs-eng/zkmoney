---
title: Wallet contracts scorecard
---

# Wallet contracts - Scorecard

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Wallet contracts
2. **Owner:** Porco
3. **Backup owner:** Niall
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-28

## Component Description

zk.money's own contract set, as distinct from oxide's.

**On L2** (Noir, `packages/contracts`):

- **`ObsidionAccountAlpha`** and its entrypoint — the account contract that holds spend authority.
- **The paylink escrow family** — the direct and email flavours, the shared note library, and the
  [zkJWT](glossary.md#zkjwt) circuit, which proves the claimer holds a valid Google or Apple login
  token without revealing it.
- **The fee-payment contracts** that sponsor a user's transaction fee: `ObsidionFPC`, `PasswordFPC`,
  `ClaimFPC`, and `sponsorFPC`.
- **`OidcKeyRegistry`** — holds the login-token signing keys that an email paylink claim verifies
  against.
- **The App-Attest verifier circuit** and its pinned
  [verification key](glossary.md#vk-verification-key).

**On L1:** only the contracts we deploy ourselves on mainnet, where oxide ships none —
`OxideAccountFactory` and `OxidePaymaster`.

**The TS calling surface** (`@obsidion/sdk`, with the `core` and `contracts` layers under it) — the
service classes both clients drive these contracts through. Scored here rather than on the client
cards because it is the contracts' client-side interface; the clients score `@obsidion/front-core`
as part of their shipped bundles.

**Out of scope:** oxide's portal, token, pool, account, registry, and resolver contracts. This repo
vendors and pins them, but oxide's cards score them.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - Account entrypoints (`entrypoint_with_intent`, auth-key management) called by both clients,
     through the `@obsidion/sdk` service classes
   - [Paylink](glossary.md#paylink) deposit / claim / refund entrypoints, per flavour
   - FPC fee entrypoints (`fee_entrypoint_private`, `fee_entrypoint_sponsor_zk`, `sponsor_call_zk`)
     and the App-Attest approval path
   - `OidcKeyRegistry.set_issuer_jwks` (operator-only), and the deployer `pnpm run:deploy`

2. **Indirect:**
   - Compiled artifacts and their [class ids](glossary.md#class-id) — the identifier Aztec derives
     from a contract's bytecode — which are baked into both client bundles and hashed into paylink
     notes
   - The `artifactHash` check the deployer enforces against the address registry, which refuses an
     artifact that does not match the recorded hash
   - The on-chain cap of 100 App-Attest approvals per day, which limits the damage if an approval
     issuer is compromised and forges them
   - `ClaimFPC`'s separate cap of 20 sponsored transactions per user per refill window (24h), which
     limits what one eligible account can spend of the sponsorship reserve
   - The zkJWT verification-key hash bound into each paylink deposit

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Onboard and claim a tag
- Send to a tag
- Create and share a paylink
- Claim an email paylink
- Request a payment
- Withdraw to L1
- Pay a fee with no fee juice
- Migrate to a new generation

## Tier

1. **Tier:** 0
2. **Justification:** Paylink escrows hold value until they are claimed. The account contract holds
   spend authority. A soundness bug in a fee-payment contract drains the sponsor. If a compiled
   artifact's class id or verification key drifts from the deployed contract, the best case is a
   revert with no explanation and the worst case is a proof that verifies when it should not.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to dev/staging: manual dispatch, ~1h; to mainnet: no workflow exists
   2. **Status:** RED
   3. **Justification:** `deploy-contracts-{dev,staging}.yml` are dispatch-only. No prod contracts
      workflow exists; a mainnet contract deployment is a script run by hand.
      tracked: [ULT-508](https://linear.app/aztec-labs/issue/ULT-508)
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Contracts are immutable. A bad deploy needs a new version key in the
      address registry, plus a migration of state onto that new version, not a rollback. The
      `artifactHash` check refuses an artifact whose hash differs from the recorded value. That is
      prevention, not recovery. tracked: [ULT-525](https://linear.app/aztec-labs/issue/ULT-525)
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** occasional
   2. **Status:** YELLOW
   3. **Justification:** Each known drift class has a dedicated CI gate: App-Attest verification-key
      drift, the paylink freshness checks A/C/D, and the `OxideToken` / `SIPABroadcaster` class-id
      sentinels. The gates catch drift before merge instead of on-chain.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** `ADMIN_SECRET_KEY` and `FPC_PASSWORD` are in the tier's shared `/common/`
      SSM bundle, with no rotation. The admin key both deploys the contracts and pays for the
      deploys. tracked: [ULT-514](https://linear.app/aztec-labs/issue/ULT-514)
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** unknown — whoever holds the admin key
   2. **Status:** RED
   3. **Justification:** On mainnet, the deploy is a script run by hand. A contract deployment has
      no reviewer gate; a backend roll has one.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** no audit recorded
   2. **Status:** RED
   3. **Justification:** No zk.money-scoped external audit exists in the repo for the account,
      paylink, or FPC circuits — the highest-value soundness surface in the product — nor for the
      `@obsidion/sdk` layer that drives them.
      [Codex PR review](glossary.md#codex-pr-review) is advisory and opt-in. An external reviewer
      has started on the issue backlog. Note: `docs/reviews` is a tracked symlink to
      `../../docs/reviews`, outside the repo and broken on this checkout. Any review record it
      points at is not verifiable here; resolve the link or move the reports into the repo.
      tracked: [ULT-513](https://linear.app/aztec-labs/issue/ULT-513)

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Nothing monitors the fee-payment contracts' balances or sponsorship rate,
      how close the App-Attest daily cap is to saturation, or paylink escrows near their refund
      window. tracked: [ULT-518](https://linear.app/aztec-labs/issue/ULT-518)
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts.
      tracked: [ULT-518](https://linear.app/aztec-labs/issue/ULT-518)
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** partial
   2. **Status:** YELLOW
   3. **Justification:** Contract state is public on-chain, so inspection after the event is
      possible. But nothing maps "a user's tx reverted" to the constraint that failed.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Nobody has measured client-side proving cost for the App-Attest verifier or
      the paylink circuits against the expected peak. Nobody has tested what happens when a
      fee-payment contract's reserve runs out.
      tracked: [ULT-521](https://linear.app/aztec-labs/issue/ULT-521)
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** At mainnet launch (decision 2026-07-28) the runtime fee payers are
      `ClaimFPC` (paylink claims) and `PasswordFPC` (the [JWK](glossary.md#jwk-and-jwks) cron). Each
      reserve is the throughput limit for its journey, and nothing monitors either. General
      sponsored fees are out: the fees service that issued `ObsidionFPC`'s App-Attest approvals is
      removed. tracked: [ULT-518](https://linear.app/aztec-labs/issue/ULT-518)
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** hours
   2. **Status:** YELLOW
   3. **Justification:** Adding funds to a fee-payment contract is a manual operator transaction.
      tracked: [ULT-521](https://linear.app/aztec-labs/issue/ULT-521)

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** fee payment stops, so sends and onboarding stop
   2. **Status:** RED
   3. **Justification:** The mainnet launch intentionally ships without `sponsorFPC` — its
      sponsorship is unconditional, so anyone can drain it, and on mainnet its reserve is real
      money. The user-visible consequence: `recoverSigningKey` is disabled at launch, because its
      recovery transaction pays through `sponsorFPC`'s private fee entrypoint. The initial mainnet
      product has no signing-key recovery.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** All state is on-chain, so no state can be lost. But no drill exists for the
      redeploy-and-repoint path that a stuck or compromised contract would need. Also, the paylink
      artifacts contain a baked token address that a cutover recompile must change.
      tracked: [ULT-525](https://linear.app/aztec-labs/issue/ULT-525)
   4. **Objectives**
      - **Recovery time objective**: hours (deploy a new version key, repoint the registry,
        recompile the paylink family if its baked inputs moved)
      - **Recovery point objective**: none — all state on-chain
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The admin account key; the `ClaimFPC` and `PasswordFPC` reserves, each the
      sole fee payer for its journey at launch; and the paylink class ids, which are baked into the
      compiled artifacts and only change with a recompile and redeploy of the family.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. Aztec rollup - external - when it halts: no sends, claims, or fee payments
2. Ethereum L1 - external - when it fails: the self-deployed factory and paymaster are unreachable,
   so onboarding stops
3. Deployments (address registry + the `artifactHash` gate) - internal - when it publishes wrongly:
   clients resolve the wrong contracts
4. Backend services (email-registry [JWK](glossary.md#jwk-and-jwks) cron) - internal - when it
   stops: `OidcKeyRegistry` becomes stale, and email paylink claims stop with no signal
5. Google / Apple [OIDC](glossary.md#oidc-openid-connect) issuers - external - when they rotate keys
   unexpectedly: email paylink claims fail until the registry catches up
6. oxide vendored contracts + the `vendor/oxide` pin - internal/external - when the pinned source
   drifts from the deployed bytecode: class ids and verification keys stop matching, with no signal
7. Apple [App Attest](glossary.md#app-attest) root - external - when Apple's root certificate or the
   circuit's verification key needs rotation: the fee-payment contract operator must rotate it
   on-chain

[← All scorecards](README.md#component-groupings)
