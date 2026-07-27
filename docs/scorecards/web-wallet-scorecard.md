---
title: Web wallet scorecard
---

# Web wallet - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Web wallet
2. **Owner:** Grego
3. **Backup owner:** none
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

The browser wallet — `packages/web-wallet`, a Vite/React app running a full PXE in the tab. It
carries onboarding (an X-session gate, passkey with PRF-derived master secret key, email), a
SQLite-over-OPFS PXE data store, an AES-256-GCM record store keyed from the MSK
(`WebCryptoProvider`), `WebStorageAdapter` and `BrowserContractServiceStorage` persistence, paylink
create and claim, SIPA deposits through oxide's CCIP gateway, and ClaimFPC-sponsored fees. It lives
on the stacked `gj/pr7`–`gj/pr11` branches and is **not merged to `next`**, has no CI job, and has
no deploy target. Excludes the shared logic it composes from `@obsidion/front-core` and
`@obsidion/sdk`, and the DNS of whatever origin eventually serves it — see the
[domains scorecard](domains-scorecard.md).

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - The served SPA — onboarding, home, activity, receive, and paylink screens
   - Passkey ceremonies against `rpId = auth.zk.money`, which the RP's related-origins file must
     grant the web origin
   - The Playwright e2e suites (`onboarding`, `paylink`, `smoke`) as the developer-facing interface

2. **Indirect:**
   - The OPFS SAH-pool SQLite database holding PXE data (notes, viewing keys), scoped per rollup
   - MSK-derived AES-256-GCM envelopes, byte-compatible with mobile's provider for the same MSK
   - Locally-generated paylink secrets and other browser-local state no second device holds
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
   origin exposes every user's note history at once, and an attacker who can drive a passkey
   assertion from an origin the RP trusts can spend.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** n/a — unmerged and undeployed
   2. **Status:** RED
   3. **Justification:** There is no `web-wallet` job in `.github/workflows` and no deploy target;
      the branch stack's CI is currently red on what looks like a stale environment token, which is
      what blocks the merge.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Nothing is deployed to roll back, and no hosting target has been chosen, so
      the rollback mechanism is still undecided.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** no data
   2. **Status:** RED
   3. **Justification:** Zero deploys. Playwright covers three flows end to end, which is more
      automated coverage than mobile has, but it has never gated a release.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** The PXE data store is opened **unencrypted** —
      `AztecSQLiteOPFSStore.open(log, name, ephemeral, poolDirectory, encryptionKey)` takes an
      optional 32-byte key for its ChaCha20 page cipher and `createPxeStore` omits it — so notes and
      viewing keys sit in plaintext in OPFS. The record store is separately AES-256-GCM under
      `getDerivedKey("pending-store")`, so the two stores have different postures; the "always
      encrypted at rest, weak key management" framing describes only the second.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** unknown — no hosting target chosen
   2. **Status:** RED
   3. **Justification:** Whoever ends up holding the Vercel or CloudFront project can serve
      arbitrary JS to every user, and that decision has not been made yet.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** open, undocumented
   2. **Status:** RED
   3. **Justification:** There is no written web-wallet threat model. "A compromised browser is out
      of scope" was decided verbally, and the two consequences worth recording — a stolen laptop
      with plaintext OPFS data, and a supply-chain compromise of our own origin exposing every
      user's private notes (funds safe, privacy gone) — have no owner or recorded decision.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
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
   3. **Justification:** No error reporting exists in the code — nothing Sentry-shaped is wired
      anywhere on the branch stack, though the 2026-07-27 notes call Sentry "in place but extremely
      bare-bones"; resolve that discrepancy. Either way it is judged a poor fit (invasive for a
      privacy product, dropped by ad blockers, explicit consent is the bar) with no replacement
      chosen, so a browser-side failure is only ever a user report.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No measurement of in-browser proving time or store growth against a
      realistic note count.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** In-browser WASM proving on the main thread, and the store under that load —
      this is the documented reason the default IndexedDB store was abandoned, since its cursor
      iteration interleaves awaits and dies with `TransactionInactiveError`, corrupting account
      registration.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** doesn't apply
   2. **Status:** GREEN
   3. **Justification:** All compute is the user's tab; the served bundle is static.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** silent permanent loss of local state
   2. **Status:** RED
   3. **Justification:** Clearing site data destroys the browser-local store: paylink secrets are
      `Fr.random()` and persisted locally only, so a creator who loses local state can no longer
      reconstruct or refund an unclaimed paylink (the shared link stays claimable — its payload is
      inline). The agreed fix derives the secret from the MSK by index, with the index scoped per
      product or issued by a server-side counter so web and mobile never collide on a derivation.
      The notes separately describe sequential, browser-local FPC transaction nonces that would
      desync across browsers — not located in the branch code; verify with the owner.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** There is no backup and no cross-device sync at all. The server-free design
      is deliberate, mobile's answer is iCloud, and neither is portable to the browser; a manual
      export/download is the only floated fallback.
   4. **Objectives**
      - **Recovery time objective**: minutes to re-onboard from the passkey
      - **Recovery point objective**: zero for on-chain balance; currently total for local paylink
        and nonce state
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single served origin (one supply-chain compromise is a privacy breach
      for every user); the browser-local store with no backup; and the single passkey credential
      with no recovery path.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. The served origin + its CDN - external - when compromised: privacy loss for every user; when
   down: full outage
2. Domains (`auth.zk.money` related-origins) - internal - when the web origin is not listed: no
   passkey ceremony can run in the browser
3. Aztec node RPC - external - when it fails: no sync and no sends
4. Account service - internal - when it fails: no onboarding and no sponsored ops. It gates on App
   Attest, which a browser cannot produce, so the web path needs its own proof-of-ownership before
   it can onboard anyone
5. oxide resolver + CCIP gateway + relayer + TEE - external - when they fail: deposits do not
   resolve, arrive, or become spendable
6. Backend services (fees / ClaimFPC eligibility, email-registry) - internal - when they fail:
   sponsored fees and email paylink claims stop
7. Wallet contracts - internal - shared with mobile; a class-id or artifact drift breaks this client
   the same way
8. Playwright + CI - internal - when flaky: false positives erode the only automated gate this
   client has

[← All scorecards](README.md#component-groupings)
