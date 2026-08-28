---
title: Backend services scorecard
---

# Backend services - Scorecard

> **Dated snapshot (2026-08-13).** Since this audit the address-registry server was decommissioned: the config profile is now the only boot source and `packages/backend/address-registry` is the deployed-contracts ledger alone. The findings below describe the system as it was at the audit date.

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Backend services
2. **Owner:** Porco
3. **Backup owner:** none
4. **Component group status:** RED
5. **Last reviewed:** 2026-08-13

## Component Description

The backend services and static configuration stores covered by this card.

- **`oidc-jwk-cron`** (no HTTP port or database) — republishes Apple's and Google's login-token
  signing keys into `OidcKeyRegistry`, so the contract can verify tokens after a provider rotates
  its keys. EventBridge starts one ECS task per scheduled run. The worker's transactions fail closed
  unless `PasswordFPC` is deployed and funded with [fee juice](glossary.md#fee-juice). It runs in
  staging and is deferred from the initial production deployment.
- **`address-registry`** (port 8082 locally; [S3 and CloudFront](glossary.md#s3-and-cloudfront) at
  `addresses.zk.money` in the cloud tiers) — the versioned contract-address document that every
  client and service resolves from. This is the Tier-0 component of the group.
- **`config-service`** (port 8083 locally) — serves versioned profile documents locally and can
  publish them to S3 and CloudFront. The package is built, but both cloud tiers disable it and
  clients still use `address-registry`. Once enabled, it becomes Tier 0.

**Removed (decision 2026-07-28):** the `fees` service and the serverless paylink store are cut
from the product. Their code is still in the tree pending deletion; nothing below scores them.

**Out of scope:** account-service, which has [its own card](account-service-scorecard.md), and the
sandbox-only oxide runners (`oxide-relayer`, `resolver-service`, `mock-oxide-tee`). Those runners
wrap oxide code at the vendored commit, and oxide's cards score them.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `addresses/latest.json` → `addresses/<version>.json` behind CloudFront, read by every client
     and service at boot
   - The scheduled `oidc-jwk-cron` task; it has no HTTP interface
   - `config-service`'s `publish:profile` and `start` commands; clients do not consume its profiles
     yet

2. **Indirect:**
   - Contract resolution for the whole system; the address document is the single deploy handoff
   - `set_issuer_jwks` transactions, which keep email paylink claims verifiable

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Claim an email paylink
- Receive from an Ethereum address (address resolution)
- Migrate to a new generation (version-keyed address resolution)

## Tier

1. **Tier:** 0
2. **Justification:** `address-registry` is the document that every client resolves contract
   addresses from. A poisoned or wrong entry points wallets at attacker contracts — the same failure
   class as oxide's env-registry. The rest of the group is Tier 1: a failure blocks journeys but
   does not move funds.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** staging: ~30-60 min via the [rc tag](glossary.md#rc-tag-and-v-tag); prod:
      `oidc-jwk-cron` is deferred and config-service is disabled
   2. **Status:** RED
   3. **Justification:** The production workflow builds and deploys account-service only.
      `oidc-jwk-cron` is commented out, and Terraform disables config-service. A contract deploy
      publishes `address-registry` outside this pipeline, and no production contract workflow
      exists.
      tracked: [ULT-508](https://linear.app/aztec-labs/issue/ULT-508)
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** The scheduled [ECS](glossary.md#ecs-and-fargate) task uses immutable ECR
      images. The address registry is a versioned S3 object, so a rollback is one object-version
      restore. Neither recovery path has been tested.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** staging: occasional; prod: no data
   2. **Status:** RED
   3. **Justification:** `ci-unit.yml` tests address-registry, config-service, and zkmoney-api. The
      backend aggregate typecheck includes `oidc-jwk-cron`, but the cron has no dedicated CI test.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** `ADMIN_SECRET_KEY` (held by the cron, intentionally separated from the HTTP
      task so a web compromise does not reach it) and `FPC_PASSWORD` are in the shared `/common/`
      parameter bundle, with no rotation. The address registry holds no secrets.
      tracked: [ULT-514](https://linear.app/aztec-labs/issue/ULT-514)
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** the `production` required reviewers for rolls, plus 4 prod-account admins; the
      address-registry bucket is writable by whoever runs a contract deploy
   2. **Status:** RED
   3. **Justification:** Access is broad and unaudited for the Tier-0 piece. Nothing gates a write
      to the document that every client trusts.
      tracked: [ULT-512](https://linear.app/aztec-labs/issue/ULT-512)
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No finding is recorded, but the group has never been reviewed. That is not
      the same as clean. `address-registry`, the Tier-0 piece, is the highest-leverage unreviewed
      surface in it.

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No alert exists for a stopped key-publishing cron, an empty `PasswordFPC`
      (which pays for the cron's transactions), or a stale address-registry document.
      tracked: [ULT-517](https://linear.app/aztec-labs/issue/ULT-517)
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** no alerts.
      tracked: [ULT-517](https://linear.app/aztec-labs/issue/ULT-517)
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** There are [CloudWatch](glossary.md#cloudwatch) logs per task, but no
      tracing. Users would find a stale registry document or a dead cron before we do.
      tracked: [ULT-517](https://linear.app/aztec-labs/issue/ULT-517)

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No load test exists for the registry read path against the expected peak.
      tracked: [ULT-522](https://linear.app/aztec-labs/issue/ULT-522)
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The hourly cron proves and submits `set_issuer_jwks` transactions — the
      only compute-heavy work in the group, and background. The user-facing path is the address
      registry, a static CDN object with no realistic bottleneck.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** minutes (ECS task count) / self-scaling (CDN)
   2. **Status:** YELLOW
   3. **Justification:** Task count is a [Terraform](glossary.md#terraform-and-tfstate) variable,
      not a load-reactive policy. Nobody has changed it under pressure.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage (address registry) / silent decay ([JWK](glossary.md#jwk-and-jwks)
      cron)
   2. **Status:** RED
   3. **Justification:** If the address registry is lost, clients have no source for contract
      addresses. The key-publishing cron is the most dangerous failure because nothing breaks
      immediately: the on-chain key set becomes stale, and then email paylink claims stop, with no
      signal. The cron is deferred from the initial production deployment. Before it is enabled, it
      needs an alert for stopped runs and stale keys.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** The registry document can be regenerated from the deploy output, and its
      bucket is versioned. `oidc-jwk-cron` has no database; it can fetch the provider keys again.
      Neither recovery path has been tested. tracked:
      [ULT-524](https://linear.app/aztec-labs/issue/ULT-524)
   4. **Objectives**
      - **Recovery time objective**: minutes: restore an object version or re-publish; roll a task
      - **Recovery point objective**: all recoverable: the registry can be regenerated, and the
        login-token key state can be fetched again from Google and Apple
3. SPOF count
   1. **Value:** 2
   2. **Status:** RED
   3. **Justification:** The single address-registry S3 object in one region and the single
      scheduled key-publishing task.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. AWS (S3, CloudFront, ECS, [RDS](glossary.md#rds), EventBridge) - external - when it fails:
   cached registry copies keep working; everything else stops
2. Aztec node RPC + the rollup - external - the cron proves and submits `set_issuer_jwks`
   transactions
3. Google + Apple key endpoints - external - when they rotate keys unexpectedly: the cron publishes
   late, and email claims fail inside that window
4. Wallet contracts (`OidcKeyRegistry`, the fee-payment contracts, and `PasswordFPC` which pays for
   the cron's transactions) - internal - before enabling the cron, deploy and fund `PasswordFPC`
   with bridged fee juice; when its reserve empties, the cron stops and email paylink claims fail
   after the on-chain key set becomes stale
5. Deployments - internal - the contract-deploy workflow writes the address registry; no prod
   workflow exists yet
6. Account service - internal - reads the registry at boot for the `Registry` / factory / paymaster
   addresses
7. Mobile app + Web wallet - internal - every client resolves its contracts through the registry
8. oxide env-registry manifest - external - `sync-from-oxide` copies oxide-owned addresses into the
   registry. Before it writes, it validates the manifest against a strict schema and against the
   commit the reader expects, so a malformed or wrong-commit manifest aborts the write instead of
   publishing bad addresses

[← All scorecards](README.md#component-groupings)
