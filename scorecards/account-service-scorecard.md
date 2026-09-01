---
title: Account service scorecard
---

# Account service - Scorecard

> **Dated snapshot (2026-08-13).** Since this audit the address-registry server was decommissioned: the config profile is now the only boot source and `packages/backend/address-registry` is the deployed-contracts ledger alone. The findings below describe the system as it was at the audit date.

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

**One operator role** with a signing key:

- **domainOwner** — signs the [EIP-712](glossary.md#eip-712) `NameClaim` that authorizes a name.

Sponsorship and bundling are **Pimlico-hosted** (`OXIDE_ACCOUNT_PIMLICO_API_KEY` + a sponsorship
policy that caps spend); the service holds no paymaster-signer or bundler keys and funds no EOAs. A
self-hosted dev mode (our `OxidePaymaster` + a raw-key bundler EOA) exists for anvil/sandbox only.

**Two ledgers**, in a Postgres database this service alone uses:

- **App-Attest device keys** and their replay counters. An atomic compare-and-swap
  ([CAS](glossary.md#cas-compare-and-swap)) advances each counter, so a replayed assertion is
  rejected.
- **`domain_claims`** — two-phase. It reserves a name before the service signs for it.

**Also in scope:** the App-Attest gate, the IP rate limiter, and the `FREEZE` kill-switch.

**Out of scope:** the L1 contracts this service drives (`OxideAccount`, `OxideAccountFactory`,
`OxidePaymaster`, EntryPoint) and oxide's `Registry`, which are on oxide's periphery card. The
[wallet contracts card](wallet-contracts-scorecard.md) covers the factory and paymaster that we
deploy ourselves on mainnet.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `POST /domain/sign` (EIP-712 `NameClaim`), `GET /domain/info`
   - `POST /paymaster/sponsor` (Pimlico-sponsored fields), `POST /bundler/bundle` (async submit) +
     `POST /bundler/receipt` (open inclusion poll)
   - `POST /attest/*` (App-Attest key registration), `GET /health`
   - `FREEZE=true` as an operational control, and the `ENABLED_SERVICES` sub-service gate

2. **Indirect:**
   - `NameClaim` signatures the `Registry` accepts, and the names bound by them
   - Sponsored UserOps in four permitted batch shapes, plus the separately admitted single-call
     `updateUserL2Address` that repoints a migrated account
   - Pimlico sponsorship-policy budget drawdown
   - The `OxideAccount` deployed via the first op's [CREATE2](glossary.md#create2) `initCode`
     (allowlisted to OUR factory), and the first r1 (passkey) key installed in the same batch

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
   3. **Justification:** The boot preflight fails closed on the [EIP-7951](glossary.md#eip-7951)
      P-256 precompile, and self-mode config errors (missing paymaster/keys) refuse boot. A
      misconfigured roll refuses to serve instead of half-working.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** The service now holds one signing key (domainOwner) plus the Pimlico API
      key. Staging runs the domainOwner as a raw secp256k1 key in SSM (`ALLOW_RAW_KEYS=true`); prod
      moves it into [KMS](glossary.md#kms-key-management-service). Nothing rotates. The domainOwner
      key in use today was generated in oxide's KMS and shared over Slack, and this key cannot
      rotate without a `Registry` redeploy. The agreed target: zk.money generates the key itself,
      imports it into its own AWS KMS so it also holds an offline backup, and gives oxide only the
      derived address. `iac/envs/prod/app/secrets.tf` implements that target, but it is not deployed
      yet. The Pimlico API key must be seeded into the tiers' SSM bundles. tracked:
      [ULT-510](https://linear.app/aztec-labs/issue/ULT-510)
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
   3. **Justification:** Sponsorship carries no per-grant ledger or per-device quota: an attested
      device can request sponsorship without a service-side per-device bound, and the only bound
      before the gate is an IP limiter (10 requests per 15 minutes). The blast radius is the Pimlico
      sponsorship policy's budget (a dashboard-configured cap), not an on-chain deposit — abuse
      degrades to onboarding downtime when the policy exhausts, never fund loss. A per-device quota
      after the gate — the defence against one person driving many attested devices, a Sybil attack
      — remains future work. tracked: [ULT-511](https://linear.app/aztec-labs/issue/ULT-511)

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No SLO-backed alert exists. The liveness balance to watch is now the
      Pimlico sponsorship policy's remaining budget (Pimlico dashboard / API), not an on-chain
      deposit — nothing in our stack alerts on it running low. tracked:
      [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No alert sink exists. Nothing pages when onboarding stops. tracked:
      [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** There are [CloudWatch](glossary.md#cloudwatch) log groups per task, but no
      tracing and no request id that connects the [CloudFront](glossary.md#s3-and-cloudfront) →
      [ALB](glossary.md#alb-application-load-balancer) → task hops. tracked:
      [ULT-516](https://linear.app/aztec-labs/issue/ULT-516)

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
   3. **Justification:** Bundling is Pimlico-hosted, so throughput is bounded by Pimlico's bundler
      and the L1, not an in-process nonce. Nothing measures sponsorship latency or inclusion
      latency. tracked: [ULT-519](https://linear.app/aztec-labs/issue/ULT-519)
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** manual (tfvar change)
   2. **Status:** YELLOW
   3. **Justification:** `desired_count = 1` with min==max==1 remains in the IaC, but the service is
      per-request stateless (Pimlico holds the bundling state), so raising the count is a tfvar
      change, not an architecture change. tracked:
      [ULT-520](https://linear.app/aztec-labs/issue/ULT-520)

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
   3. **Justification:** The `domain_claims` ledger is the only record of open reservation leases
      and issued NameClaims; losing it blocks or double-issues claims (the Registry's own
      one-name-per-account rule still holds on-chain). Postgres is single-AZ on staging, with 7-day
      backups and no restore drill. tracked: [ULT-523](https://linear.app/aztec-labs/issue/ULT-523)
   4. **Objectives**
      - **Recovery time objective**: minutes (roll a new task) once the DB is up
      - **Recovery point objective**: zero domain-claims loss preferred; the on-chain Registry
        bounds the damage of a lost row
3. SPOF count
   1. **Value:** 4
   2. **Status:** RED
   3. **Justification:** The singleton [ECS](glossary.md#ecs-and-fargate) task; the
      [RDS](glossary.md#rds) instance (single-AZ on staging; the unapplied prod root sets multi-AZ);
      Pimlico, which stops all onboarding when it is down or the sponsorship policy exhausts and no
      alarm reports it; and the non-rotatable domainOwner key.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. L1 RPC - external - when it fails: no `userOpHash` computation (bundle gating) and the
   `NameClaim` deadline falls back to wall-clock time. The prod endpoint is a paid Alchemy account.
2. Pimlico - external - when it fails or the sponsorship policy exhausts: no sponsorship, no
   bundling — onboarding stops. No alarm reports it.
3. The EIP-7951 precompile on the target chain - external - it verifies the P-256 signatures that
   passkeys produce, which Ethereum cannot check natively. When absent: the boot preflight fails
   closed. This is a mainnet launch precondition, not a given
4. Apple [App Attest](glossary.md#app-attest) - external - when it fails: every mutating endpoint
   rejects, so onboarding stops. The web has no App Attest, so the web wallet needs a different
   proof-of-ownership gate
5. RDS Postgres - internal - when it fails: the ledgers are unreachable and the service fails closed
6. oxide `Registry` + the domainOwner authorization on it - internal - when the authorization is
   wrong: every `NameClaim` reverts
7. `OxideAccountFactory` / EntryPoint - internal - when misconfigured (wrong factory in the
   registry): every deploying op's `initCode` is refused by the allowlist
8. CloudFront - external - it must forward `x-app-attest-assertion`; if that forwarding stops, the
   gate never receives the header and every mutating request fails
9. Address registry - internal - when stale: the service resolves the wrong `Registry` / factory
   addresses

[← All scorecards](README.md#component-groupings)
