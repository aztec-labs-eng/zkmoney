---
title: Deployments scorecard
---

# Deployments - Scorecard

[← All scorecards](README.md#component-groupings)

## Overview

1. **Component group:** Deployments
2. **Owner:** Randy
3. **Backup owner:** Porco
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-27

## Component Description

How code and contracts get from a PR to a running system: the sixteen GitHub Actions workflows
(eight CI gates, three backend deploys, two release-tag cutters, two contract deploys, plus the
advisory Codex review), the `iac/` Terraform (the dev single-VM compose root, the staging and prod
ECS/Fargate roots, the shared modules, and the `iac/iam` GitHub OIDC roles), the trunk-to-promote
release model on `next` / `main`, secrets seeding and validation, and contract deployment plus
address-registry publication. Excludes the services being deployed — they have their own cards — and
oxide's separate deploy pipeline.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `release-staging.yml` / `release-prod.yml` dispatches — the only path to an `rc*` or `v*` tag
   - `deploy-backend-{dev,staging,prod}.yml` and `deploy-contracts-{dev,staging}.yml`
   - `terraform apply` against `iac/envs/{dev,staging,prod}`, `iac/dns`, `iac/iam/prod`
   - `iac/scripts/*` — tfstate bootstrap, secret seeders, `validate-secrets.sh`, `rds-bootstrap.sh`,
     the KMS EOA helpers
   - `packages/backend/scripts/deploy.ts` (`pnpm run:deploy`) and the address-registry JSON it
     writes

2. **Indirect:**
   - The `main` release cursor and the immutable `rc*` / `v*` tag bijection the promote gate treats
     as evidence
   - Task-definition revisions and rolled ECS services; immutable `<service>-<sha>` ECR tags
   - SSM SecureString parameters and KMS signing keys the services read at boot
   - `addresses/<version>.json` on S3 + CloudFront, which every client and service resolves
     contracts from

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

Every journey depends on this group indirectly, since it publishes the addresses they all resolve.
Directly:

- Migrate to a new generation

## Tier

1. **Tier:** 0
2. **Justification:** The pipeline publishes the address registry every client resolves contracts
   from, so a wrong or poisoned entry repoints wallets at attacker contracts — the same class as
   oxide's env-registry. It also holds the credentials that create and grant the operator signing
   keys.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to staging: one dispatch (cut rc) and the tag-fired build + roll, ~30-60 min; to
      prod: a second dispatch (promote) behind reviewer approval + a from-scratch build, never
      exercised
   2. **Status:** YELLOW
   3. **Justification:** The automated, reviewer-gated path exists end to end and the "rc must be
      green" precondition is structural rather than a checkbox; prod has run zero times.
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Each ECS service has a `deployment_circuit_breaker` for auto-rollback on a
      failed roll, and immutable ECR + `v*` tags make a deliberate rollback mechanical — but
      rollback-by-tag needs every deployed commit tagged, and the hotfix path deliberately cannot
      tag (an org admin must tag after the fact).
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** prod: no data (0 deploys); staging: occasional
   2. **Status:** RED
   3. **Justification:** Unknown for the tier that matters; staging deploys and CI both break
      occasionally on credential/token expiry — the web-wallet branch's CI is red on one now.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** Strong shape — GitHub OIDC with no static AWS creds, prod tfstate holding
      no secret values (`create_parameters = false`), the two prod signers in KMS with BYOK for the
      non-rotatable one, and a pre-roll `validate-secrets.sh` sentinel gate — set against no
      rotation policy anywhere and `ALLOW_RAW_KEYS=true` set globally so the bundler EOA can stay a
      hot key.
2. Who can touch prod? Least-privilege behind SSO+MFA?
   1. **Value:** the `production` environment's required reviewers, the deployer GitHub App (sole
      identity permitted to move `main` or push protected tags), and 4 humans with prod-account
      admin
   2. **Status:** YELLOW
   3. **Justification:** The workflow path is least-privilege and gated; the out-of-band admin path
      is broad and its SSO+MFA posture is not recorded anywhere.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** unknown — no findings register exists
   2. **Status:** RED
   3. **Justification:** There is no zk.money equivalent of oxide's tracked HIGH/CRITICAL queue, and
      Codex PR review is advisory, opt-in per label, and never a merge gate.

## Observability

1. Does every critical user journey through this component/group have an SLO-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** Nothing alerts on a failed deploy, a stale or unpublished address registry,
      or a diverged `main`.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** GitHub's own run-failure email is the only signal.
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** partial
   2. **Status:** YELLOW
   3. **Justification:** Per-run CI logs are one place to look, but nothing correlates "service
      unhealthy" back to the deploy that caused it.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No measurement of pipeline wall-clock or runner queue depth under load, so
      the time-to-ship of an urgent fix is an unknown.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The from-scratch prod image build (no cache, 90-min timeout) plus the Noir
      compile ahead of it set the floor on how fast a prod hotfix can ship, and nothing measures it.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** minutes
   2. **Status:** YELLOW
   3. **Justification:** Ubuntu runners are elastic, but the `macos-15` runner `ci-bb-rn.yml` needs
      is the scarce class, and per-tier deploy concurrency is deliberately serialized
      (`cancel-in-progress: false`).

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the thing works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss takes the component down

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** nothing — deploys stall
   2. **Status:** GREEN
   3. **Justification:** A pipeline outage freezes the deployed state rather than degrading it, and
      a failed roll is auto-reverted by the circuit breaker.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** tfstate is a versioned, encrypted S3 bucket with native conditional-write
      locking and RDS keeps 7-day backups with deletion protection on, so the pieces are there; no
      restore or tier rebuild has ever been run.
   4. **Objectives**
      - **Recovery time objective**: hours to re-apply a tier from tfstate + the immutable images
      - **Recovery point objective**: zero for infra definitions (git + versioned state); minutes
        for service data (RDS point-in-time recovery inside the 7-day retention)
3. SPOF count
   1. **Value:** 4
   2. **Status:** RED
   3. **Justification:** The deployer GitHub App private key (sole identity that can move `main` or
      push tags); the single `obsidion-tfstate` bucket backing every root; the singleton
      `account-service` task the pipeline must roll at min==max==1; and the release model itself,
      which one person authored and fully understands.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. GitHub Actions + the deployer App - external - when it fails: no deploys, no releases, no CI
   gates
2. AWS (ECR, ECS, SSM, KMS, RDS, S3, Route 53, CloudFront) - external - when it fails: rolls fail
   and tfstate is unreachable
3. Vercel - external - when it fails: the static origins deploy on a separate, ungated path this
   pipeline does not cover
4. `vendor/oxide` submodule + `OXIDE_SUBMODULE_PAT` - internal/external - when the PAT expires:
   every workflow that inits the submodule fails at checkout
5. Aztec CLI install + pinned Foundry nightly - external - when a pin drifts: contract builds and
   the P-256 e2e silently change behavior (the upstream `--odyssey` removal already produced a
   silently-skipped green)
6. Paid L1 RPC - external - when it fails or rate-limits: contract deploys and boot preflights fail
7. Backend services / Wallet contracts / Account service - internal - the things being deployed; a
   broken deploy is their outage, not this group's
8. oxide env-registry manifest - external - when stale: `sync-from-oxide` patches wrong oxide-owned
   addresses into the registry

[← All scorecards](README.md#component-groupings)
