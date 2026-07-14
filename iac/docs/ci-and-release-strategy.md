---
title: CI, branch & release strategy
---

# CI, branch & release strategy

How code gets from a PR to production, and how the prod tier is secured. The step-by-step prod
bring-up lives in [prod-deploy-runbook.md](./prod-deploy-runbook.md); staging's in
[staging-deploy-runbook.md](./staging-deploy-runbook.md).

## Tiers

Two orthogonal axes: the **deployment tier** (shape + AWS account + reviewer
policy) and the **L2 network** the services point at.

| Tier    | Shape                                         | L2 network | Deploy trigger                         | AWS account            |
| ------- | --------------------------------------------- | ---------- | -------------------------------------- | ---------------------- |
| dev     | single-VM Docker Compose (SSM SendCommand)    | testnet    | branch / dispatch                      | shared                 |
| staging | ECS/Fargate + ALB + RDS + CloudFront + WAF    | testnet    | `workflow_dispatch` + `rc*` tag        | shared with dev        |
| prod    | same cloud shape, mainnet                     | mainnet    | `v*` tag (+ dispatch), reviewer-gated  | **separate** (isolated) |

"If staging works, prod works" — prod mirrors staging's shape, so staging is the
real rehearsal.

## Branches

- **`alpha`** — the integration trunk and the repo's default branch. Every
  feature branch opens a PR into `alpha`.
- **`main`** — the production mirror: `alpha` is promoted here at release time,
  so `main` reflects what is (or is about to be) live in prod. (It had gone
  stale — reset to `alpha` when adopting this model.)
- **feature branches** — `<initials>/<topic>`, PR → `alpha`.

## Release tags

Releases are cut as tags, and the tag prefix picks the tier:

- **`rc<semver>`** (e.g. `rc-1.2.3`) → **staging** deploy. Cut from `alpha`;
  validated on staging.
- **`v<semver>`** (e.g. `v1.2.3`) → **prod** deploy, **reviewer-gated**. Cut
  from `main` after promotion.

The prefixes are deliberately **disjoint**: the prod OIDC trust and the prod
workflow trigger both match `v*` only, so an `rc*` tag can never fire a prod
deploy. Never name a release candidate `v…-rc.N` — it starts with `v` and would
trip the prod path. Globs are pinned to `v[0-9]*` / `rc[-0-9]*` so a stray tag
can't trigger a deploy.

## The flow

```
PR --> alpha (merge)
alpha --> tag rc-X.Y.Z --> staging deploy (auto) --> validate
alpha --> main (promote) --> tag v-X.Y.Z --> prod deploy (reviewer approval) --> build + roll
```

## Workflows (`.github/workflows/`)

- **`deploy-backend-staging.yml`** — `workflow_dispatch` (+ `rc*` tag). Builds
  the service images, pushes to the `obsidion-staging` ECR, registers a task-def
  revision, rolls each ECS service. `environment: staging`.
- **`deploy-backend-prod.yml`** — `v*` tag + `workflow_dispatch`. Same pipeline
  against the `obsidion-prod` tier. `environment: production` (reviewer-gated);
  no build cache (from-scratch, deterministic prod images).
- **`deploy-contracts-{dev,staging}.yml`** — deploy contracts + publish the
  address registry to S3/CloudFront. A prod contracts workflow is still to come.
- **`iac-prod.yml`** — Terraform plan/apply for the prod roots, event-routed:
  **PR to `main`** plans, **push to `main`** applies. A shared `detect` job (on
  `iac/**` minus `iac/docs/**`) maps changed files to the in-scope roots
  (`iac/dns`, `iac/iam/prod`, `iac/envs/prod`; `iac/modules/**` maps to
  `iac/envs/prod`, its only credentialed consumer); dev/staging tiers are skipped
  (no creds yet). On a PR it runs `terraform plan` per root and posts/updates a
  plan comment on the PR (counts + resource table + full output); no apply, no
  artifact. On merge it re-plans and applies — the PR comment is the advisory
  preview, post-merge state is the source of truth. Both plan and apply run in
  `environment: production` (reviewer-gated) via the `github-actions-admin-prod`
  role. Concurrency cancels superseded PR plans, serializes applies against the
  S3-native state lock. Plan uses `pull_request` (not `pull_request_target`):
  same-repo PRs get OIDC creds so the plan runs, fork PRs get no secrets, and the
  prod role's `environment:production`-only OIDC trust means no job reaches prod
  creds without the reviewer gate (the real control). `iac/iam/prod` is in apply
  scope; the first-ever apply of any root is still manual (state-bucket + OIDC-role
  bootstrap), and a trust-breaking iam change can lock CI out (break-glass = manual
  apply via SSO).
- Both backend workflows share ~90% of their logic. The planned cleanup is to
  extract a reusable `deploy-backend.yml` (`on: workflow_call`) and reduce
  staging + prod to thin callers that differ only in inputs (tier, environment,
  name-prefix, role, cache) — so the pipeline is maintained in one place.

## Securing the prod environment

- **Account isolation.** Prod runs in its own AWS account with its own tfstate
  bucket (`obsidion-tfstate-prod`), so a dev/staging mistake can't reach prod.
- **No static credentials — GitHub OIDC.** CI assumes the
  `github-actions-admin-prod` role (`iac/iam/prod`) via OIDC. Its trust policy
  admits exactly two subjects: `repo:<org>/<repo>:environment:production` and
  `repo:<org>/<repo>:ref:refs/tags/v*`. The role carries a permissions boundary
  and (for now) `AdministratorAccess` — the boundary plus the environment gate
  are the live controls; scoping the policy down is a follow-up.
- **Human approval gate.** The `production` GitHub Environment has required
  reviewers. Every prod deploy pauses for approval before any AWS-touching job
  runs — and running in that environment is also what emits the
  `environment:production` OIDC subject the role trusts.
- **Signing keys in KMS.** account-service's two signing-only operator roles are
  KMS keys: **domainOwner** (BYOK, offline-backed — a non-rotatable root key; a
  leak can mint arbitrary names, so `FREEZE` is the only fast stop) and
  **paymaster-signer** (AWS-generated, non-extractable, rotatable via
  `setSigner`). The task role gets a scoped `kms:Sign` grant. The **bundler** is
  kept a raw hot key in SSM (it broadcasts + manages a nonce; rotatable).
- **Secrets never in the repo or state.** SSM SecureString (KMS-encrypted),
  seeded out-of-band; the `service-secret` module writes `REPLACE` shells with
  `ignore_changes = [value]`, and `validate-secrets.sh` fails a deploy if any
  `REPLACE` sentinel remains.
- **Network.** The ALB only accepts CloudFront-origin-prefix ingress (direct ALB
  hits are refused); a CloudFront-scoped WAF fronts every public service (rate
  limit on; anonymous-IP blocklist deliberately **off** — this is a privacy
  wallet). DNS is in-account (`zk.money` lives in the prod account).
- **Immutable, cache-free images.** ECR is immutable (`<service>-<sha>`); prod
  builds use no cache, so an image is a deterministic function of the tagged
  commit + pinned toolchain — no stale/poisoned layer can enter a mainnet
  artifact.
- **Data.** RDS is multi-AZ, deletion-protected, and takes a final snapshot on
  destroy.
- **account-service specifics.** Singleton (in-process bundler nonce), App-Attest
  gate (fail-closed), funding monitor, and three fail-closed startup preflights
  (P-256 precompile, bundler allowlisted, paymaster signer matches).
