# iac/

Infrastructure-as-code for the Obsidion backend.

## Two orthogonal axes

The repo distinguishes between:

- **Deployment tier** (the _shape_ of the running infrastructure): `dev` / `staging` / `prod`.
- **L2 network** (which Aztec network the services point at): `sandbox` / `testnet` / `mainnet`.

The two are independent. Staging tier typically deploys against testnet; prod against mainnet. The
tier name is what determines AWS account, IAM scope, reviewer policy, and resource shape — not the
network.

## Tiers

| Tier      | Shape                                                              | Typical network | Purpose                                                                    |
| --------- | ------------------------------------------------------------------ | --------------- | -------------------------------------------------------------------------- |
| `dev`     | Single-VM compose (`iac/backend-compose/` stack)           | testnet         | Cheap internal box.                                                        |
| `staging` | Cloud-native: ECS/Fargate, ALB, RDS, EventBridge, SQS, Secrets Mgr | testnet         | Production-shape rehearsal. If staging works, prod works.                  |
| `prod`    | Same shape as staging, separate account, gated reviewers, tag-only | mainnet         | Real money.                                                                |

Staging and prod share a shape on purpose — that's the whole pitch of having a staging tier. The dev
tier is its own thing because compose-on-a-VM is cheap and we want it for internal demos and
hotfix-validation without spinning up the full cloud-native stack.

The `prod` tier's own root lives at `envs/prod/app/` (`prod` isn't itself a root — see Layout below).
`envs/prod/core/` is not a fourth tier — it's account-level foundational infra (the zk.money DNS
zone, its own narrowly-scoped OIDC role, and future pieces like log storage) that every tier depends
on but none of them owns. It's nested under `envs/prod/` on disk only because it happens to share
prod's AWS account, not because prod owns it — own state, own OIDC roles, own CI
(`upgrade-prod-core-infra.yml`), entirely separate from `envs/prod/app`'s `upgrade-prod-app-infra.yml`. See "Core
infra" below for why it's applied differently from dev/staging/prod.

`envs/staging/` gets the same `core`/`app` split, for the same reason but in reverse: `staging/core`
(DNSSEC signing + the tier's three CI OIDC roles) is small and rarely changes, `staging/app` (every
actual service resource) is large and changes constantly — but unlike prod, staging's core isn't
account-level shared infra, so it stays nested under `envs/staging/` rather than living as its own
top-level sibling.

## Layout

```
iac/
  backend-compose/            # Dockerfile + docker-compose.yml (dev tier only)
  modules/                    # reusable Terraform modules
    address-registry/         # S3 + CloudFront for addresses/<version>.json
    service-secret/           # convention-named SecureString parameters in SSM Parameter Store
    github-oidc-role/         # OIDC trust + IAM role per tier
  envs/
    dev/                      # single-VM compose; SSM-driven deploys
    staging/                  # not a root itself -- two sibling roots, same AWS account
      core/                   # DNSSEC signing (dnssec.tf) + the tier's 3 CI OIDC roles (oidc.tf)
      app/                    # production-shape service stack: ECS/RDS/ALB/EventBridge/SQS/
                              # address-registry/paylink/secrets
    prod/                     # not a root itself -- two flat sibling roots, same AWS account
      app/                    # the prod tier's own root: same shape as staging, gated, mainnet
      core/                   # account-level, not a tier — applied on its own cadence (see below).
                              # One flat root: dns.tf (zk.money hosted zone + DNSSEC + records) +
                              # oidc_roles.tf (github-actions-infra-core{,-plan} roles)
```

## Core infra

`envs/prod/core` (one flat root today, `dns.tf` + `oidc_roles.tf`) holds account-level infrastructure
that isn't shaped like a deployment tier and doesn't ship on the release-tag cadence — a DNS record
change has nothing to do with cutting an `rc*`/`v*` tag. `.github/workflows/upgrade-prod-core-infra.yml`
("Upgrade Core Infra (Prod)") has three jobs, each with its own trigger shape, using two roles split by
risk (both defined in `envs/prod/core/oidc_roles.tf`) but gated identically — same `infra-core` GitHub
Environment for both:

- **check** — `terraform fmt -check` + `validate` only, no AWS credentials, no OIDC, no
  environment. Runs when a PR goes `ready_for_review`, or gets a new commit while already
  non-draft — forks included, no label needed. (A PR opened directly as non-draft gets no check
  until its first update; deliberate, not an oversight.) The only job here that runs without a
  human approving it.
- **plan** — assumes `github-actions-infra-core-plan` (AWS-managed `ReadOnlyAccess`, narrowed by an
  inline Deny layer that blocks `kms`/`secretsmanager`/`ssm` reads outside core's own resources).
  Queued when a maintainer applies the `core-infra` label to a non-draft PR, or a PR that already
  carries `core-infra` and is non-draft gets a new commit — same-repo PRs included, so a plan run is
  always deliberate, never automatic on open or on every push. Still needs an `infra-core` reviewer
  to approve the deployment before it actually gets a token.
  Same-repo PRs reach the role via plain `pull_request`; fork PRs need the workflow's
  `pull_request_target` path instead (different token context — GitHub downgrades a fork run's
  token permissions under plain `pull_request`, so it can never mint a usable OIDC token there
  regardless of labels). See the workflow's header comment before touching either path —
  `pull_request_target` still runs the PR's actual `.tf` code with live (read-only) credentials.
- **apply** — assumes `github-actions-infra-core` (`AdministratorAccess` + a no-op permissions
  boundary, same pattern as prod's admin role — an enumerated policy can't grant itself the IAM
  write access needed to manage its own role), runs in the `infra-core` GitHub Environment
  (reviewer-gated). Fires only on a merge to `next` (push) or a manual `workflow_dispatch` — nothing
  PR-shaped triggers it.

Adding a new core root (e.g. `logs/`) needs no workflow change — roots are discovered by directory
(the flat root itself, plus any subdirectory with a `*.tf` file), not hardcoded — but does need its
required permissions added to both policies in `envs/prod/core/oidc_roles.tf`.

## Staging + prod infra CI

Unlike `dev` (SSM-driven, applied by hand) and `core` (its own cadence above), `staging` and `prod`
get the same plan/apply CI rigor as core. Staging splits that rigor across two workflows, one per
root, mirroring how `upgrade-prod-core-infra.yml`/`upgrade-prod-app-infra.yml` have disjoint path filters —
`upgrade-staging-core-infra.yml` (`envs/staging/core/**`) and `upgrade-staging-app-infra.yml`
(`envs/staging/app/**`) — plus `upgrade-prod-app-infra.yml`, because their trigger shapes and blast radii
differ too much for one shared workflow.

- **`upgrade-staging-{core,app}-infra.yml`** — `check` (fmt/validate, no credentials) on PRs; `plan`
  assumes `github-actions-infra-staging-plan` (read-only) via plain `pull_request`, no environment
  gate and no label gate (there's no fork-contributor scenario to design around yet); `apply` assumes
  `github-actions-infra-staging` (read-write) under the `staging` environment, firing on a merge to
  `next` or manual dispatch. Both roles are defined once, in `envs/staging/core/oidc.tf`, and shared
  by both workflows — a resource's ARN doesn't depend on which root's `*.tf` file declared it, so one
  policy scoped by AWS service family + `local.name_prefix` covers both roots' resources. `oidc.tf`
  also defines the pre-existing deploy-only `github-actions-staging` role the apply role's
  self-role-read grant additionally covers. The apply role is deliberately broader than core's —
  wildcarded per AWS service family the roots' modules touch, ARN/prefix-scoped wherever
  `local.name_prefix` makes that mechanical, `Resource "*"` only where AWS gives no ARN naming
  control (plus two statements — address-registry CloudFront invalidation, the WAF ACL — that would
  otherwise need a live reference into `app` from `core`; see `envs/staging/core/oidc.tf`'s
  comments) — because CODEOWNERS approval on `/iac/`, the `staging` environment's deployment-branch
  policy (scoped to `next` + `rc-*`), and the role's own OIDC trust (`environment:staging` only)
  already gate the merge before this role ever runs.
- **`upgrade-prod-app-infra.yml`** — `check` (fmt/validate, no credentials) on PRs; a single gated
  `plan-and-apply` job, `workflow_dispatch`-only, under the existing `production` environment,
  always. A `plan_only` input lets an approver preview without committing to apply in the same run,
  but the environment gate applies either way. Before touching AWS it verifies the dispatched ref is
  `main`'s current HEAD via the GitHub API — never trusting the dispatch ref picker alone — since
  prod only ever applies from a staging-proven `next` commit fast-forwarded onto `main`. Reuses the
  existing `github-actions-admin-prod` role and `production` environment; no new prod role.

CODEOWNERS (`/iac/`, repo root `.github/CODEOWNERS`) requires one of a fixed set of reviewers to
approve any `iac/**` PR before it can merge to `next` — the human gate that lets staging's apply
role be broader without chasing core's level of enumerated least-privilege.

## Why per-tier roots, not Terraform workspaces

Each tier is a separate working directory with its own state file and its own OIDC role. A
wrong-tier apply requires `cd iac/envs/prod/app`, not a workspace toggle — the foot-gun that has bitten
teams using workspaces for prod separation. Resource code is not duplicated; it lives once in
`modules/` and is instantiated per tier with different inputs.

## Tool versions

- Terraform >= 1.10 (required for S3-native state locking via `use_lockfile`)
- AWS provider >= 5.0

## Bootstrap order (per tier)

1. **Remote state** — manually create the `terraform.tfstate` S3 bucket referenced in
   `envs/<tier>/backend.tf` (or `envs/staging/{core,app}/backend.tf` for staging's two roots).
   Chicken-and-egg: the state bucket can't be in TF state. Locking uses S3 conditional writes
   (`use_lockfile = true`); no DynamoDB table required.
2. **OIDC + IAM** — `cd iac/envs/<tier> && terraform apply -target=module.oidc`. Captures the role
   ARN GitHub Actions assumes. For staging, all three OIDC roles live in `envs/staging/core` (see
   its README) — bootstrap that root first; `envs/staging/app` has none of its own.
3. **Secret shells** — `terraform apply -target=module.secrets`. Creates the named entries; values
   are pasted in via the AWS console (one-time) or rotated by an operator.
4. **Buckets / everything else** — `terraform apply`.

