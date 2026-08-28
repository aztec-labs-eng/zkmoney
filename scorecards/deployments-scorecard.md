---
title: Deployments scorecard
---

# Deployments - Scorecard

> **Dated snapshot (2026-08-13).** Since this audit the address-registry server was decommissioned: the config profile is now the only boot source and `packages/backend/address-registry` is the deployed-contracts ledger alone. The findings below describe the system as it was at the audit date.

[← All scorecards](README.md#component-groupings) · [Glossary](glossary.md)

## Overview

1. **Component group:** Deployments
2. **Owner:** Randy
3. **Backup owner:** Porco
4. **Component group status:** RED
5. **Last reviewed:** 2026-07-28

## Component Description

How code and contracts move from a PR to a running system.

In scope:

- **The sixteen GitHub Actions workflows** — eight CI gates, three backend deploys, two release-tag
  cutters, two contract deploys, and the advisory Codex review.
- **The `iac/` [Terraform](glossary.md#terraform-and-tfstate) ** — the dev single-VM compose root,
  the staging and prod ECS/Fargate roots, the shared modules, and the per-env GitHub
  [OIDC](glossary.md#oidc-openid-connect) roles.
- **The release model** — trunk-to-promote, on `next` and `main`.
- **Secrets** — seeding and validation.
- **Contract deployment**, and publication of the address registry it produces.

**Out of scope:** the services that get deployed, which have their own cards, and oxide's separate
deploy pipeline.

## Interfaces

Anything a user or developer can interact with, directly or indirectly.

1. **Direct:**

   - `release-staging.yml` / `release-prod.yml` dispatches — the only path to an `rc*` or `v*` tag
   - `deploy-backend-{dev,staging,prod}.yml` and `deploy-contracts-{dev,staging}.yml`
   - `terraform apply` against `iac/envs/{dev,staging,prod,core}`
   - `iac/scripts/*` — tfstate bootstrap, secret seeders, `validate-secrets.sh`, `rds-bootstrap.sh`,
     the [KMS](glossary.md#kms-key-management-service) EOA helpers
   - `packages/backend/scripts/deploy.ts` (`pnpm run:deploy`) and the address-registry JSON it
     writes

2. **Indirect:**
   - The `main` release cursor, and the immutable release tags — `rc*` for staging, `v*` for
     production, where one tag names one commit forever — that the promote gate accepts as evidence
   - Task-definition revisions and rolled [ECS](glossary.md#ecs-and-fargate) services; immutable
     `<service>-<sha>` [ECR](glossary.md#ecr) tags
   - SSM SecureString parameters and KMS signing keys the services read at boot
   - `addresses/<version>.json` on [S3](glossary.md#s3-and-cloudfront) + CloudFront, the file every
     client and service resolves contract addresses from

## Relevant User Journeys

See [user-journeys.md](user-journeys.md).

Every journey depends on this group indirectly, because it publishes the addresses that they all
resolve. Direct:

- Migrate to a new generation

## Tier

1. **Tier:** 0
2. **Justification:** The pipeline publishes the address registry, and every client resolves
   contract addresses from it. A wrong or poisoned entry points wallets at attacker contracts. This
   is the same failure class as oxide's env-registry. The pipeline also holds the credentials that
   create the operator signing keys and grant access to them.

## CI/CD

1. Time from "change lands in `next`" to deployed
   1. **Value:** to staging: one dispatch (cut a release-candidate tag) and the tag-fired build and
      roll, ~30-60 min; to prod: a second dispatch (promote) behind reviewer approval plus a
      from-scratch build, never exercised
   2. **Status:** YELLOW
   3. **Justification:** The automated, reviewer-gated path exists end to end. The workflow itself
      enforces the "rc must be green" precondition; it is not a checkbox. Prod has run zero times.
      tracked: [ULT-331](https://linear.app/aztec-labs/issue/ULT-331)
2. Rollback last tested
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** Each ECS service has a `deployment_circuit_breaker`, which reverts a roll
      automatically when the new tasks fail their health checks. Container images and release tags
      are immutable, so a planned rollback is mechanical. But rollback-by-tag requires a tag on
      every deployed commit, and the hotfix path cannot create tags, by design: an org admin must
      add the tag afterwards.
3. Change failure rate (% of deploys leading to rollback or incident)
   1. **Value:** prod: no data (0 deploys); staging: occasional
   2. **Status:** RED
   3. **Justification:** Unknown for prod, the tier that matters. Staging deploys and CI break
      occasionally on expired credentials or tokens. The web-wallet branch's CI is red on one now.

## Security

1. Secrets securely and consistently handled?
   1. **Value:** partially
   2. **Status:** YELLOW
   3. **Justification:** The design is strong: workflows assume AWS roles through GitHub OIDC, so no
      AWS credentials are stored; the prod Terraform state holds no secret values
      (`create_parameters = false`); the two prod signers live in AWS KMS, and the non-rotatable one
      was imported so we also hold an offline backup; and `validate-secrets.sh` gates each roll.
      Against that: no rotation policy exists anywhere, and `ALLOW_RAW_KEYS=true` is set globally so
      the bundler account can stay a plain key that the service reads at boot.
2. Who can touch prod? Least-privilege behind [SSO](glossary.md#sso-and-mfa)+MFA?
   1. **Value:** the `production` environment's required reviewers, the deployer GitHub App (the
      only identity permitted to move `main` or push protected tags), and 4 humans with prod-account
      admin
   2. **Status:** YELLOW
   3. **Justification:** The workflow path is least-privilege and gated. The manual admin path is
      broad, and no record shows whether it is behind SSO+MFA.
3. Date of last open HIGH/CRITICAL finding (audits / reviews)
   1. **Value:** unknown — no findings register exists
   2. **Status:** RED
   3. **Justification:** zk.money has no equivalent of oxide's tracked HIGH/CRITICAL queue. Codex PR
      review is advisory, opt-in per label, and never a merge gate.

## Observability

1. Does every critical user journey through this component/group have an
   [SLO](glossary.md#slo-service-level-objective)-backed alert?
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** No alert exists for a failed deploy, a stale or unpublished address
      registry, or a diverged `main`.
2. Alerts are actionable (minimal or filter-able spam)
   1. **Value:** no
   2. **Status:** RED
   3. **Justification:** GitHub's own run-failure email is the only signal.
3. Time to root cause tooling: alert → offending request/trace/log in one tool?
   1. **Value:** partial
   2. **Status:** YELLOW
   3. **Justification:** Per-run CI logs are in one place. But nothing connects "service unhealthy"
      back to the deploy that caused it.

## Scalability

**Definition:** Safety factor (or "headroom") is the confirmed/load-tested breaking point divided by
expected peak.

1. Safety factor (headroom) measured
   1. **Value:** never
   2. **Status:** RED
   3. **Justification:** No measurement of pipeline duration or runner queue depth under load
      exists. The time to ship an urgent fix is unknown.
2. Presumed bottleneck is named and monitored
   1. **Value:** named, not monitored
   2. **Status:** RED
   3. **Justification:** The from-scratch prod image build (no cache, 90-minute timeout) plus the
      Noir compile before it set the minimum time to ship a prod hotfix. Nothing measures that time.
3. Time to add capacity: auto-scale in minutes vs. a manual provisioning ticket
   1. **Value:** minutes
   2. **Status:** YELLOW
   3. **Justification:** Ubuntu runners scale on demand. The `macos-15` runner that `ci-bb-rn.yml`
      needs is the scarce class. Per-tier deploys are serialized by design
      (`cancel-in-progress: false`).

## Resilience

**Acronyms:**

- RTO (recovery time objective): how long until the component works again
- RPO (recovery point objective): how much data you can lose
- SPOF (single point of failure): anything without redundancy whose loss stops the component

1. Degradation behavior: when this group (or its dependencies) fail, what does the user see?
   1. **Value:** nothing — deploys stall
   2. **Status:** GREEN
   3. **Justification:** A pipeline outage freezes the deployed state; it does not degrade it. The
      circuit breaker reverts a failed roll automatically.
2. Last tested RTO / RPO
   1. **Value:** RTO: never tested, RPO: never tested
   2. **Status:** RED
   3. **Justification:** The Terraform state — the file that records what Terraform created — is in
      a versioned, encrypted S3 bucket with write locking. The database keeps 7-day backups with
      deletion protection on. The mechanisms exist, but no restore or tier rebuild has ever been
      run.
   4. **Objectives**
      - **Recovery time objective**: hours to re-apply a tier from the Terraform state and the
        immutable images
      - **Recovery point objective**: zero for infra definitions (git + versioned state); minutes
        for service data ([RDS](glossary.md#rds) point-in-time recovery inside the 7-day retention)
3. SPOF count
   1. **Value:** 4
   2. **Status:** RED
   3. **Justification:** The deployer GitHub App private key (the only identity that can move `main`
      or push release tags); the single `obsidion-tfstate` bucket behind every root; the singleton
      `account-service` task that the pipeline must roll at min==max==1; and the release model
      itself, which one person authored and understands.

## Dependencies

Every component or component group this one depends on. Both external and internal dependencies.

1. GitHub Actions + the deployer App - external - when it fails: no deploys, no releases, no CI
   gates
2. AWS (ECR, ECS, SSM, KMS, RDS, S3, Route 53, CloudFront) - external - when it fails: rolls fail
   and tfstate is unreachable
3. Vercel - external - when it fails: the static origins deploy on a separate, ungated path this
   pipeline does not cover
4. `vendor/oxide` submodule + its access token (`OXIDE_SUBMODULE_PAT`) - internal/external - when
   the token expires: every workflow that initializes the submodule fails at checkout
5. Aztec CLI install + pinned Foundry nightly - external - when a pin drifts: contract builds and
   the P-256 e2e change behavior with no signal (the upstream `--odyssey` removal already made the
   e2e report green while it was skipped)
6. Paid L1 RPC - external - when it fails or rate-limits: contract deploys and boot preflights fail
7. Backend services / Wallet contracts / Account service - internal - the deployed components; a
   broken deploy is their outage, not this group's
8. oxide env-registry manifest - external - when stale: `sync-from-oxide` patches wrong oxide-owned
   addresses into the registry

[← All scorecards](README.md#component-groupings)
