---
title: Web wallet scorecard
---

# Web wallet - Scorecard

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Web wallet
2. **Owner:** Grego
3. **Backup owner:** none
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-29

## Component Description

The browser wallet: `packages/web-wallet`, a Vite/React app that runs a full PXE in the browser tab.

**Status: merged, not yet deployed.** The `gj/pr7`–`gj/pr11` stack landed on `next` (2026-07-28).
`ci-sandbox.yml` now typechecks and Vitest-tests the package and runs the Playwright e2e job on
PRs. The `zkmoney-web-wallet` Vercel project exists as the deploy target, but its first
deployments fail while configuration lands. Every CI/CD check below scores that state.

In scope:

- **Onboarding** — an X-session gate, email, and a passkey that derives the wallet's master secret
  key through the WebAuthn [PRF](glossary.md#prf-extension) extension.
- **The PXE data store** — SQLite in the browser's Origin Private File System
  ([OPFS](glossary.md#opfs-origin-private-file-system)).
- **The record store** — [AES-256-GCM](glossary.md#aes-256-gcm-and-chacha20), keyed from that same
  master secret key (`WebCryptoProvider`). This is a second, separate store from the PXE data store
  above, and the two have different protections.
- **Persistence** — `WebStorageAdapter` and `BrowserContractServiceStorage`.
- **Payments** — paylink create and claim, [SIPA](glossary.md#sipa) deposits through oxide's
  [CCIP-Read](glossary.md#ccip-read-eip-3668) gateway, and fees sponsored by ClaimFPC.

`@obsidion/front-core` is **in scope as bundled**: the served bundle ships it, so its findings are
scored here, at the point of shipment.

**Out of scope:** `@obsidion/sdk` and the layers under it — scored on the
[wallet contracts card](wallet-contracts-scorecard.md#component-description) as the contracts'
client-side calling surface — and the DNS of its future origin — see the
[domains scorecard](domains-scorecard.md).

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - The served SPA — onboarding, home, activity, receive, and paylink screens
   - [Passkey](glossary.md#passkey) ceremonies against `rpId = auth.zk.money`; the
     [RP](glossary.md#rp-relying-party) 's related-origins file must list the web origin
   - The Playwright e2e suites (`onboarding`, `paylink`, `smoke`) as the developer-facing interface

2. **Indirect:**
   - The OPFS SQLite database that holds PXE data (notes, viewing keys), scoped per rollup
   - Encrypted records, byte-compatible with mobile for the same master secret key
   - Locally-generated paylink secrets and other browser-local state that no second device holds
   - Sponsored onboarding UserOps issued through the account service

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Onboard and claim a tag
- Receive from an Ethereum address
- Send to a tag
- Create and share a paylink
- Claim an email paylink
- Request a payment
- Pay a fee with no fee juice
- Recover onto a new device

## Tier

1. **Tier:** 0
2. **Justification:** It runs a PXE and holds spend authority in the tab. A compromise of the served
   origin exposes every user's note history at the same time. An attacker who can run a passkey
   assertion from an origin the RP trusts can spend.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** merged and CI-gated; no working deploy yet
   2. **Status:** RED
   3. **Justification:** `ci-sandbox.yml` gates PRs (typecheck, Vitest, Playwright e2e). The Vercel
      deploy target exists but every deployment fails while its configuration lands, so nothing
      serves users yet.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Nothing is deployed, so there is nothing to roll back. Hosting is Vercel
      (decision 2026-07-28), so the mechanism is known — redeploying a prior immutable deployment —
      but it has never been exercised.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** no data
   2. **Status:** RED
   3. **Justification:** Zero deploys. Playwright covers three flows end to end, more than mobile
      has, and now gates PRs in `ci-sandbox.yml`; it has never gated a deploy.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** The PXE data store opens **unencrypted**.
      `AztecSQLiteOPFSStore.open(log, name, ephemeral, poolDirectory, encryptionKey)` accepts an
      optional 32-byte key for its ChaCha20 page cipher, and `createPxeStore` omits it. Notes and
      viewing keys are therefore plaintext on disk, in a browser file area that the user cannot see
      but that anyone with the machine can read. The record store is different: it is AES-256-GCM
      under `getDerivedKey("pending-store")`. The "always encrypted at rest, weak key management"
      description applies only to the record store.
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** the `zkmoney-web-wallet` Vercel project's members — uninventoried
   2. **Status:** RED
   3. **Justification:** Whoever can deploy that Vercel project can serve arbitrary JavaScript to
      every user. Membership and its [SSO](glossary.md#sso-and-mfa)+MFA posture are not recorded —
      the same gap the [domains card](domains-scorecard.md#security) flags for the other two Vercel
      projects.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** open, undocumented
   2. **Status:** RED
   3. **Justification:** No written web-wallet threat model exists. "A compromised browser is out of
      scope" was a verbal decision. Two consequences need a recorded decision and an owner: a stolen
      laptop with plaintext OPFS data, and a supply-chain compromise of our own origin that exposes
      every user's private notes (funds stay safe, privacy is lost).

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts, and no client telemetry of any kind
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No error reporting exists in the code: no Sentry integration is anywhere on
      the branch stack. Decision 2026-07-28: adopt Sentry in a minimal, privacy-preserving
      configuration — PII-minimal, no default PII, allowlisted event fields, amounts and addresses
      redacted. Until it lands, a browser-side failure is only ever a user report.
      tracked: [ULT-504](https://linear.app/aztec-labs/issue/ULT-504)

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Nobody has measured in-browser proving time or store growth against a
      realistic note count.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The bottleneck is in-browser [WASM](glossary.md#wasm-webassembly) proving
      on the main thread, and the store under that load. That load is the documented reason the
      browser's built-in [IndexedDB](glossary.md#indexeddb) store was replaced: its cursor iteration
      interleaves awaits, dies with `TransactionInactiveError`, and corrupts account registration.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** does not apply
   2. **Status:** GREEN
   3. **Justification:** All compute runs in the user's tab. The served bundle is static.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** silent permanent loss of local state
   2. **Status:** RED
   3. **Justification:** If the user clears site data, the browser-local store is destroyed. A
      [paylink](glossary.md#paylink) refund needs four inputs — `secret`, `initHash`, `txHash` and
      `taggingSecret` — and the shared link carries the first three inline. Both secrets are derived
      from the master secret key and the escrow's `initHash`
      ([ULT-489](https://linear.app/aztec-labs/issue/ULT-489)), so a creator who still has the link
      can refund from their passkey alone. A creator who has lost the link cannot: the escrow's
      address folds in `initHash`, `initHash` folds in the amount and claim window, and neither is
      recorded anywhere durable — so there is no way to enumerate past paylinks. Making the record
      durable is the remaining work. The derivation is keyed on `initHash` rather than a counter
      because every counter is device-local and restarts at zero on exactly this wipe, and because
      a reused index would let a link holder grind a colliding escrow's address and claim it.
      Sequential, browser-local FPC transaction nonces do exist and would desync across browsers:
      `SponsorZkService.getAndIncrementTxIndex` over device-local `AppAttestStorage`.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** No backup and no cross-device sync exist. The server-free design is
      intentional. Mobile's answer is iCloud, which does not transfer to the browser. A manual
      export/download is the only proposed fallback.
   4. **Objectives**
      - **Recovery time objective**: minutes to re-onboard from the passkey
      - **Recovery point objective**: zero for on-chain balance; currently total for local paylink
        and nonce state
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single served origin — one supply-chain compromise is a privacy breach
      for every user; the browser-local store, which has no backup; and the single passkey
      credential, which has no recovery path.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. The served origin + its CDN - external - when compromised: privacy loss for every user; when
   down: full outage
2. Domains (`auth.zk.money` related-origins) - internal - when the web origin is not listed: no
   passkey ceremony can run in the browser
3. Aztec node RPC - external - when it fails: no sync and no sends
4. Account service - internal - when it fails: no onboarding and no sponsored ops. Its gate is App
   Attest, which proves a request comes from a genuine Apple app and which a browser therefore
   cannot produce. The web path needs its own proof of ownership before it can onboard anyone
5. oxide resolver + CCIP gateway + relayer + [TEE](glossary.md#tee-trusted-execution-environment) -
   external - when they fail: deposits do not resolve, arrive, or become spendable
6. Backend services (email-registry) - internal - when it fails: email paylink claims stop. The
   fees service is removed (decision 2026-07-28), so sponsorship runs through the `ClaimFPC`
   contract directly — which today whitelists the direct-paylink claim but not the email one, and
   `PaylinkEmail.claim` pays out to `msg_sender`. A fee-less web recipient therefore cannot yet
   complete an email claim; whitelisting it needs the explicit authorized recipient that
   `PaylinkDirect.claim` already takes
7. Wallet contracts - internal - shared with mobile; a class-id or artifact drift breaks this client
   in the same way
8. Playwright + CI - internal - when flaky: false failures weaken the only automated gate this
   client has

[← All scorecards](README.md#component-groupings)
