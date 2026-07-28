---
title: Account service scorecard
---

# Account service - Scorecard

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Account service
2. **Owner:** Porco
3. **Backup owner:** none
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-28

## Component Description

The L1 [ERC-4337](glossary.md#erc-4337-account-abstraction) onboarding operator
(`packages/backend/account-service`, port 5060). It lets an L2-native user claim and own a name on
oxide's `Registry`, and it can sponsor the gas. It serves at `account.staging.zk.money`, and at
`account.zk.money` once prod is applied.

**Three operator roles**, each with its own signing key:

- **domainOwner** — signs the [EIP-712](glossary.md#eip-712) `NameClaim` that authorizes a name.
- **paymaster-signer** — signs the `OxidePaymaster` sponsorship that covers a user's gas.
- **bundler EOA** — broadcasts `handleOps` to the ERC-4337 EntryPoint, and pays the L1 gas itself.

**Three ledgers**, in a Postgres database this service alone uses:

- **App-Attest device keys** and their replay counters. An atomic compare-and-swap
  ([CAS](glossary.md#cas-compare-and-swap)) advances each counter, so a replayed assertion is
  rejected.
- **`domain_claims`** — two-phase. It reserves a name before the service signs for it.
- **`sponsorship_claims`** — one-shot. It records that a device has already used its free sponsored
  signup.

**Also in scope:** the App-Attest gate, the IP rate limiter, the `FREEZE` kill-switch, and the
operator funding monitor.

**Out of scope:** the L1 contracts this service drives (`OxideAccount`, `OxideAccountFactory`,
`OxidePaymaster`, EntryPoint) and oxide's `Registry`, which are on oxide's periphery card. The
[wallet contracts card](wallet-contracts-scorecard.md) covers the factory and paymaster that we
deploy ourselves on mainnet.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `POST /domain/sign` (EIP-712 `NameClaim`), `GET /domain/info`
   - `POST /paymaster/*` (sponsorship signature), `POST /bundler/*` (`handleOps`, idempotent
     [CREATE2](glossary.md#create2) `deploy`)
   - `POST /attest/*` (App-Attest key registration), `GET /health`
   - `FREEZE=true` as an operational control, and the `ENABLED_SERVICES` sub-service gate

2. **Indirect:**
   - `NameClaim` signatures the `Registry` accepts, and the names bound by them
   - Sponsored UserOps in four permitted batch shapes, plus the separately admitted single-call
     `updateUserL2Address` that repoints a migrated account
   - Paymaster EntryPoint deposit and bundler EOA balance drawdown
   - The deployed `OxideAccount` at its CREATE2 address, and the first r1 (passkey) key installed in
     the same batch

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Onboard and claim a tag
- Migrate to a new generation
- Receive from an Ethereum address (indirectly — senders resolve the claimed name)

## Tier

1. **Tier:** 0
2. **Justification:** The domainOwner key authorizes every `NameClaim`, and rotation of the key
   requires a `Registry` redeploy. If the key leaks, an attacker can bind names to their own keys
   and misdirect senders' deposits. The service itself cannot claim a name that the user did not
   sign (the EIP-712 payload binds nameHash to userAddress) and cannot move existing funds. Without
   a key compromise, the worst case is a Tier-1 onboarding outage.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to staging: ~30-60 min via the [rc tag](glossary.md#rc-tag-and-v-tag); to prod:
      reviewer-gated, tier unapplied
   2. **Status:** YELLOW
   3. **Justification:** Staging deploys are fully automated through the release train. This is one
      of the two services in the initial prod launch (with `email-registry`), and that path has
      never run.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Image rollback is mechanical: the container image tag is immutable, and the
      circuit breaker reverts a failed roll. The database schema is the gap. The three schema
      migrations in `src/db/migrations/` are forward-only, with no down path, and no table records
      which of them have run — `migrate.ts` re-runs every file on each boot and depends on
      `IF NOT EXISTS` to make that safe. It also treats any error whose message contains "already
      exists" or "does not exist" as "already applied", so a migration that fails for an unrelated
      reason can still report success. Rolling the service back across a schema change is untested.
      tracked: [ULT-515](https://linear.app/aztec-labs/issue/ULT-515)
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** staging: occasional; prod: no data
   2. **Status:** YELLOW
   3. **Justification:** Three boot preflights fail closed: the [EIP-7951](glossary.md#eip-7951)
      P-256 precompile, the bundler-EOA allowlist on the paymaster, and the match between the
      paymaster's on-chain `signer` and the operator key. A misconfigured roll refuses to serve
      instead of half-working.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Staging runs all three operator roles as raw secp256k1 keys in SSM
      (`ALLOW_RAW_KEYS=true`). Prod moves two into [KMS](glossary.md#kms-key-management-service) but
      keeps the bundler key raw. Nothing rotates. The domainOwner key in use today was generated in
      oxide's KMS and shared over Slack, and this key cannot rotate without a `Registry` redeploy.
      The agreed target: zk.money generates the key itself, imports it into its own AWS KMS so it
      also holds an offline backup, and gives oxide only the derived address.
      `iac/envs/prod/secrets.tf` implements that target, but it is not deployed yet.
      tracked: [ULT-510](https://linear.app/aztec-labs/issue/ULT-510)
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** `production` required reviewers for deploys; the KMS key policy is account-root
      only with an out-of-band `kms:Sign` grant to the task role; 4 prod-account admins
   2. **Status:** YELLOW
   3. **Justification:** The key policy fails closed until the grant is made deliberately. That is
      the correct default. But the admin set that can add itself to that policy is not
      least-privilege.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** 2026-07-27 (open, accepted)
   2. **Status:** RED
   3. **Justification:** The `updateUserL2Address` sponsorship shape bypasses the one-shot ledger
      and the per-`keyId` quota. An attested device can request it without limit, and an op that
      reverts on-chain still consumes paymaster deposit. The open hardening item is an
      `(account, rollupVersion)` one-shot bound. A per-device quota after the gate — the defence
      against one person driving many attested devices, a Sybil attack — is also future work. The
      only bound before the gate is an IP limiter (10 requests per 15 minutes). This is why abuse of
      tag registration is expensive for the operator today.
      tracked: [ULT-511](https://linear.app/aztec-labs/issue/ULT-511)

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** The funding monitor computes warn/page/critical bands for the paymaster
      EntryPoint deposit and the bundler EOA. But its output is a `console.log` JSON line, and the
      committed staging config leaves the per-op cost that those bands derive from at its inert `0`
      default. tracked: [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No alert sink exists. Nothing pages when onboarding stops.
      tracked: [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** There are [CloudWatch](glossary.md#cloudwatch) log groups per task, but no
      tracing and no request id that connects the [CloudFront](glossary.md#s3-and-cloudfront) →
      [ALB](glossary.md#alb-application-load-balancer) → task hops.
      tracked: [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No load test of the onboarding path exists, and the architecture caps the
      service at one task. tracked: [ULT-519](https://linear.app/aztec-labs/issue/ULT-519)
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The bundler serializes its single L1 EOA nonce in-process. Throughput is
      therefore one `handleOps` inclusion at a time. Nothing measures queue depth or inclusion
      latency. tracked: [ULT-519](https://linear.app/aztec-labs/issue/ULT-519)
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** cannot — architectural
   2. **Status:** RED
   3. **Justification:** `desired_count = 1` with min==max==1 and autoscaling disabled is required
      for nonce correctness. Horizontal scale needs an externalized nonce, or a bundler-as-a-service
      (Pimlico was proposed). tracked: [ULT-520](https://linear.app/aztec-labs/issue/ULT-520)

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage of onboarding; existing users unaffected
   2. **Status:** YELLOW
   3. **Justification:** No new user can claim a name or deploy an account. Everyone already
      onboarded keeps transacting. `FREEZE=true` is a kill-switch for the mutating endpoints; health
      and the browser's CORS preflight (`OPTIONS`) requests stay live during an incident.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** The ledgers are the only record of one-shot sponsorship and of open
      reservation leases. If they are lost, the one-shot can be double-sponsored and reservations
      are blocked. Postgres is single-AZ on staging, with 7-day backups and no restore drill.
      tracked: [ULT-523](https://linear.app/aztec-labs/issue/ULT-523)
   4. **Objectives**
      - **Recovery time objective**: minutes (roll a new task) once the DB is up
      - **Recovery point objective**: zero sponsorship-ledger loss; a lost one-shot record is money
3. SPOF count
   1. **Value:** 4
   2. **Status:** RED
   3. **Justification:** The singleton [ECS](glossary.md#ecs-and-fargate) task; the
      [RDS](glossary.md#rds) instance (single-AZ on staging; the unapplied prod root sets multi-AZ);
      the bundler EOA, which stops all onboarding when it is empty and no alarm reports it; and the
      non-rotatable domainOwner key.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. L1 RPC - external - when it fails: no sponsorship, no `handleOps`, and the `NameClaim` deadline
   falls back to wall-clock time. The prod endpoint is a paid Alchemy account.
2. The EIP-7951 precompile on the target chain - external - it verifies the P-256 signatures that
   passkeys produce, which Ethereum cannot check natively. When absent: the boot preflight fails
   closed. This is a mainnet launch precondition, not a given
3. Apple [App Attest](glossary.md#app-attest) - external - when it fails: every mutating endpoint
   rejects, so onboarding stops. The web has no App Attest, so the web wallet needs a different
   proof-of-ownership gate
4. RDS Postgres - internal - when it fails: the ledgers are unreachable and the service fails closed
5. oxide `Registry` + the domainOwner authorization on it - internal - when the authorization is
   wrong: every `NameClaim` reverts
6. `OxideAccountFactory` / `OxidePaymaster` / EntryPoint - internal - when misconfigured (bundler
   not allowlisted, `signer` mismatched): every sponsored op reverts at validation
7. CloudFront - external - it must forward `x-app-attest-assertion`; if that forwarding stops, the
   gate never receives the header and every mutating request fails
8. Address registry - internal - when stale: the service resolves the wrong `Registry` / factory /
   paymaster addresses

[← All scorecards](README.md#component-groupings)
