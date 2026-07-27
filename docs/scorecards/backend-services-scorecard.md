---
title: Backend services scorecard
---

# Backend services - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Backend services
2. **Owner:** Porco
3. **Backup owner:** Michael
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

The remaining Express services and stores. `fees` (5040) — FPC deployment, fee-juice bridging, and
App-Attest approval issuance. `email-registry` (5010) plus its hourly JWK cron — keeps
`OidcKeyRegistry` current with Apple's and Google's JWKS. `address-registry` (8082 locally; S3 +
CloudFront at `addresses.zk.money` in the cloud tiers) — the versioned contract-address document
every client and service resolves from. The serverless paylink store (DynamoDB + two Lambdas + API
Gateway, staging only). And `config-service` (8083), publisher for the config registry that will
supersede the address-registry pattern, built but not yet consumed by anything. Excludes
account-service, which has [its own card](account-service-scorecard.md), and the sandbox-only oxide
runners (`oxide-relayer`, `resolver-service`, `mock-oxide-tee`), which wrap oxide code at the vendor
pin and are scored on oxide's cards.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `addresses/latest.json` → `addresses/<version>.json` behind CloudFront, read by every client
     and service at boot
   - `fees` HTTP endpoints — FPC deployment, fee-juice bridge, App-Attest approval issuance
   - `email-registry` HTTP endpoints, and the hourly `jwk-cron` Fargate task
   - The paylink store's API Gateway endpoints; `config-service`'s `publish:entry` and `serve`

2. **Indirect:**
   - Contract resolution for the whole system — the address document is the single deploy handoff
   - App-Attest approvals that let `ObsidionFPC` sponsor a fee, bounded by the 20/day on-chain cap
   - `set_issuer_jwks` transactions that keep email paylink claims verifiable
   - Fee juice bridged into the FPCs so they can pay at all

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Pay a fee with no fee juice
- Claim an email paylink
- Receive from an Ethereum address (address resolution)
- Migrate to a new generation (version-keyed address resolution)

## Tier

1. **Tier:** 0
2. **Justification:** `address-registry` is the document every client resolves contract addresses
   from, so a poisoned or wrong entry repoints wallets at attacker contracts — the same class as
   oxide's env-registry. The rest of the group is Tier 1: their failure blocks journeys without
   moving funds.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** staging: ~30-60 min via the rc tag; prod: `fees` and `email-registry` deferred and
      commented out — not deployed at all
   2. **Status:** RED
   3. **Justification:** The initial mainnet launch ships account-service only, so on launch day
      there is no fees service and no JWK cron; `address-registry` is published out-of-band by a
      contract deploy, and no prod contracts workflow exists to do it.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** The two ECS services inherit the immutable-ECR-plus-circuit-breaker
      mechanics, and the address registry is a versioned S3 object so a rollback is one
      object-version restore — none of it has been drilled.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** staging: occasional; prod: no data
   2. **Status:** RED
   3. **Justification:** Per-PR CI coverage is uneven by workflow: `email-registry` runs in
      `ci-postgres.yml` and `fees` in `ci-sandbox.yml`, while `ci-backend.yml`'s matrix is
      `address-registry` only with the rest commented out.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** `ADMIN_SECRET_KEY` (held by the JWK cron, deliberately split from the HTTP
      task) and `FPC_PASSWORD` sit in the shared `/common/` SSM bundle with no rotation; the address
      registry holds no secrets of its own.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** the `production` required reviewers for rolls, plus 4 prod-account admins; the
      address-registry bucket is writable by whoever runs a contract deploy
   2. **Status:** RED
   3. **Justification:** Broad and unaudited for the Tier-0 piece — nothing gates a write to the
      document every client trusts.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No finding has been recorded, but the group has never been reviewed — not
      the same as clean — and `address-registry`, the Tier-0 piece, is the highest-leverage
      unreviewed surface in it.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Nothing alerts if the JWK cron stops, if an FPC runs dry, or if the address
      registry serves a stale document.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** CloudWatch logs per task, no tracing; a stale registry document or a
      silently dead cron would be found by users first.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No load test of approval issuance or of the registry read path against
      expected peak.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** `fees` runs a full PXE and proves App-Attest approvals, making it the
      compute-heavy service; the address registry is a static CDN object with no realistic
      bottleneck.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** minutes (ECS task count) / self-scaling (CDN)
   2. **Status:** YELLOW
   3. **Justification:** Task count is a Terraform variable rather than a load-reactive policy, and
      it has never been changed under pressure.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage (address registry) / silent decay (JWK cron)
   2. **Status:** RED
   3. **Justification:** Losing the address registry leaves clients with nowhere to resolve
      addresses; losing `fees` stops sponsored fee payment. The JWK cron is the worst shape because
      nothing breaks immediately — the registry simply goes stale until email paylinks quietly stop
      being claimable, which is exactly the state the initial mainnet launch ships in.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** The registry document is regenerable from the deploy output and its bucket
      is versioned; `email-registry`'s database is single-AZ with 7-day backups; no restore has been
      run.
   4. **Objectives**
      - **Recovery time objective**: minutes — restore an object version or re-publish; roll a task
      - **Recovery point objective**: all recoverable — the registry is regenerable and the OIDC key
        state is re-derivable from the issuers
3. SPOF count
   1. **Value:** 3
   2. **Status:** RED
   3. **Justification:** The single address-registry S3 object in one region; the singleton hourly
      JWK cron; and the shared RDS instance every DB-backed service rides (single-AZ on staging;
      the unapplied prod root sets multi-AZ).

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. AWS (S3, CloudFront, ECS, RDS, EventBridge, DynamoDB, Lambda, API Gateway) - external - when it
   fails: cached registry copies keep working, everything else stops
2. Aztec node RPC + the rollup - external - `fees` proves and submits; the cron submits
   `set_issuer_jwks`
3. Google + Apple JWKS endpoints - external - when they rotate unexpectedly: the cron publishes late
   and email claims fail inside that window
4. Wallet contracts (`OidcKeyRegistry`, the FPCs, and `PasswordFPC` as the cron's fee payer) -
   internal
   - `passwordFPC` is also skipped on the initial mainnet launch, so the cron would have no fee
     payer there
5. Deployments - internal - the address registry is written by the contract-deploy workflow, and
   there is no prod one yet
6. Account service - internal - reads the registry at boot for the `Registry` / factory / paymaster
   addresses
7. Mobile app + Web wallet - internal - every client resolves its contracts through the registry
8. oxide env-registry manifest - external - `sync-from-oxide` patches oxide-owned rows into the
   registry under a strict-schema preflight

[← All scorecards](README.md#component-groupings)
