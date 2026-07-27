---
title: Account service scorecard
---

# Account service - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Account service
2. **Owner:** Porco
3. **Backup owner:** Théo
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

The L1 ERC-4337 onboarding operator (`packages/backend/account-service`, port 5060, served at
`account.staging.zk.money` and — once prod is applied — `account.zk.money`). It lets an L2-native
user claim and own a name on oxide's `Registry`, optionally sponsoring the gas. Three operator
roles: the **domainOwner** signs the EIP-712 `NameClaim`, the **paymaster-signer** signs
`OxidePaymaster` sponsorships, and the **bundler EOA** broadcasts `handleOps`. State is a
per-service Postgres with three ledgers (App-Attest CAS counters, the two-phase `domain_claims`
reservation ledger, and the one-shot `sponsorship_claims` ledger). Includes the App-Attest gate, the
IP rate limiter, the `FREEZE` kill-switch, and the operator funding monitor. Excludes the L1
contracts it drives (`OxideAccount`, `OxideAccountFactory`, `OxidePaymaster`, EntryPoint) and
oxide's `Registry` — those sit on oxide's periphery card, except the factory and paymaster we
self-deploy on mainnet, which are on the [wallet contracts card](wallet-contracts-scorecard.md).

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `POST /domain/sign` (EIP-712 `NameClaim`), `GET /domain/info`
   - `POST /paymaster/*` (sponsorship signature), `POST /bundler/*` (`handleOps`, idempotent CREATE2
     `deploy`)
   - `POST /attest/*` (App-Attest key registration), `GET /health`
   - `FREEZE=true` as an operational control, and the `ENABLED_SERVICES` sub-service gate

2. **Indirect:**
   - `NameClaim` signatures the `Registry` accepts, and the names bound by them
   - Sponsored UserOps in four sanctioned batch shapes, plus the separately-admitted single-call
     `updateUserL2Address` that repoints a migrated account
   - Paymaster EntryPoint deposit and bundler EOA balance drawdown
   - The deployed `OxideAccount` at its CREATE2 address, and the first r1 (passkey) key installed in
     the same batch

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

- Onboard and claim a tag
- Migrate to a new generation
- Receive from an Ethereum address (indirectly — the claimed name is what senders resolve)

## Tier

1. **Tier:** 0
2. **Justification:** The domainOwner key authorizes every `NameClaim`, and it cannot be rotated
   without redeploying the `Registry`. A leak lets an attacker bind names to their own keys and
   misdirect senders' deposits. The service itself cannot claim a name the user did not sign (the
   EIP-712 payload binds nameHash to userAddress) and cannot move existing funds, so absent a key
   compromise the worst case is a Tier-1 onboarding outage.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to staging: ~30-60 min via the rc tag; to prod: reviewer-gated, tier unapplied
   2. **Status:** YELLOW
   3. **Justification:** Staging is fully automated through the release train; this is the only
      service in the initial prod launch and that path has never run.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Image rollback is mechanical (immutable ECR + circuit breaker), but the
      migrations are forward-only with no down path, and `migrate.ts` swallows any error containing
      "already exists" or "does not exist" as a skip — so a genuinely failing migration can report
      success and a rollback across one is uncovered.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** staging: occasional; prod: no data
   2. **Status:** YELLOW
   3. **Justification:** Three boot preflights fail closed — the EIP-7951 P-256 precompile, the
      bundler-EOA allowlist on the paymaster, and the paymaster's on-chain `signer` matching the
      operator key — so a misconfigured roll refuses to serve rather than half-working.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Staging runs all three operator roles as raw secp256k1 keys in SSM
      (`ALLOW_RAW_KEYS=true`); prod moves two into KMS but keeps the bundler raw; nothing rotates;
      and the domainOwner key in use today was generated in oxide's KMS and shared over Slack, for a
      key that cannot be rotated without redeploying the `Registry`. The agreed target — zk.money
      generates it BYOK into its own KMS and hands oxide only the derived address — is what
      `iac/envs/prod/secrets.tf` is written for but not yet what is deployed.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** `production` required reviewers for deploys; the KMS key policy is account-root
      only with an out-of-band `kms:Sign` grant to the task role; 4 prod-account admins
   2. **Status:** YELLOW
   3. **Justification:** The key policy fails closed until the grant is made deliberately, which is
      the right default; the admin set that could add itself to that policy is not least-privilege.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** 2026-07-27 (open, accepted)
   2. **Status:** RED
   3. **Justification:** The `updateUserL2Address` sponsorship shape routes around the one-shot
      ledger and the per-`keyId` quota, so an attested device may request it unboundedly and an op
      that reverts on-chain still burns paymaster deposit; bounding it on an
      `(account, rollupVersion)` one-shot is the open hardening item. The post-gate per-device Sybil
      quota is also still future work, leaving an IP-only limiter (10 per 15 min) as the sole
      pre-gate bound — which is why tag registration currently hemorrhages cost when abused.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** The funding monitor computes warn/page/critical bands for the paymaster
      EntryPoint deposit and the bundler EOA, but its output is a `console.log` JSON line and the
      committed staging config leaves the per-op cost anchor at its inert `0` default.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No alert sink exists — nothing pages when onboarding stops.
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** CloudWatch log groups per task, no tracing, and no request id correlated
      across the CloudFront → ALB → task hop.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No load test of the onboarding path, against a hard architectural ceiling
      of one task.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The bundler serializes its single L1 EOA nonce in-process, so throughput is
      one `handleOps` inclusion at a time; nothing measures queue depth or inclusion latency.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** cannot — architectural
   2. **Status:** RED
   3. **Justification:** `desired_count = 1` with min==max==1 and autoscaling disabled is
      load-bearing for nonce correctness; horizontal scale needs the nonce externalized or a
      bundler-as-a-service (Pimlico was floated) instead.

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** full outage of onboarding; existing users unaffected
   2. **Status:** YELLOW
   3. **Justification:** No new user can claim a name or get an account deployed, while everyone
      already onboarded keeps transacting; `FREEZE=true` gives a clean mutating-endpoint kill switch
      that keeps health and CORS preflight live during an incident.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** The ledgers are the only record of one-shot sponsorship and of in-flight
      reservation leases, so losing them re-opens the one-shot to double-sponsorship and strands
      reservations; Postgres is single-AZ on staging with 7-day backups and no restore drill.
   4. **Objectives**
      - **Recovery time objective**: minutes (roll a new task) once the DB is up
      - **Recovery point objective**: zero sponsorship-ledger loss — a lost one-shot is money
3. SPOF count
   1. **Value:** 4
   2. **Status:** RED
   3. **Justification:** The singleton ECS task; the RDS instance (single-AZ on staging; the
      unapplied prod root sets multi-AZ); the bundler EOA, whose silent emptiness halts all
      onboarding; and the non-rotatable domainOwner key.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. L1 RPC - external - when it fails: no sponsorship, no `handleOps`, and the `NameClaim` deadline
   falls back to wall-clock time. The prod endpoint is a paid Alchemy account set up under the VBI
   Google account (2026-07-27 notes) — confirm it is org-owned and inventory who can access it
2. EIP-7951 P-256 precompile on the target chain - external - when absent: the boot preflight fails
   closed; this is a mainnet launch precondition, not a given
3. Apple App Attest - external - when it fails: every mutating endpoint rejects, so onboarding
   stops. It also has no analogue on the web, which is why the web wallet needs a different
   proof-of-ownership gate
4. RDS Postgres - internal - when it fails: the ledgers are unreachable and the service fails closed
5. oxide `Registry` + the domainOwner authorization on it - internal - when the authorization is
   wrong: every `NameClaim` reverts
6. `OxideAccountFactory` / `OxidePaymaster` / EntryPoint - internal - when misconfigured (bundler
   not allowlisted, `signer` mismatched): every sponsored op reverts at validation
7. CloudFront - external - it must forward `x-app-attest-assertion`; if it stops, the gate never
   sees the header and every mutating request fails
8. Address registry - internal - when stale: the service resolves the wrong `Registry` / factory /
   paymaster addresses

[← All scorecards](README.md#component-groupings)
