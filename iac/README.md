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
| `staging` | Cloud-native: ECS/Fargate, ALB, RDS, EventBridge, SSM          | testnet         | Production-shape rehearsal. If staging works, prod works.                  |
| `prod`    | Same shape as staging, separate account, gated reviewers, tag-only | mainnet         | Real money.                                                                |

Staging and prod share a shape on purpose — that's the whole pitch of having a staging tier, and
it's enforced structurally: both `app` roots are thin instantiations of **`modules/backend-tier`**,
one module holding every resource definition, so a staging plan exercises the exact code prod
applies and the tiers cannot drift silently. Every deliberate difference (sizing, origin lockdown,
key mode, which services are enabled, secret-shell creation) is a named input on that module. The
dev tier is its own thing because compose-on-a-VM is cheap and we want it for internal demos and
hotfix-validation without spinning up the full cloud-native stack.

The `prod` tier's own root lives at `envs/prod/app/` (`prod` isn't itself a root — see Layout below).
`envs/prod/core/` is not a fourth tier — it's account-level foundational infra (the zk.money DNS
zone, its own narrowly-scoped OIDC role, and future pieces like log storage) that every tier depends
on but none of them owns. It's nested under `envs/prod/` on disk only because it happens to share
prod's AWS account, not because prod owns it — own state, own OIDC roles, and its own flag and
apply job, entirely separate from `envs/prod/app`'s. See "Core infra"
below for why it's applied differently from dev/staging/prod.

`envs/staging/` gets the same `core`/`app` split, for the same reason but in reverse: `staging/core`
(DNSSEC signing + the tier's three CI OIDC roles) is small and rarely changes, `staging/app` (every
actual service resource) is large and changes constantly — but unlike prod, staging's core isn't
account-level shared infra, so it stays nested under `envs/staging/` rather than living as its own
top-level sibling.

## Layout

```
iac/
  backend-compose/            # Dockerfile + docker-compose.yml (dev tier only)
  modules/
    backend-tier/             # THE tier: the whole non-frontend backend stack for one env;
                              # staging/prod differences are inputs
      modules/                # tier-PRIVATE submodules — obsidion-specific compositions,
                              # referenced only by backend-tier:
        core/                 #   shared foundation: VPC, ALB, RDS, ECS cluster, bastion-adjacent SGs
        paylink-api/          #   serverless paylink storage (DynamoDB + Lambdas + APIGW + CloudFront)
        address-registry/     #   S3 + CloudFront for addresses/<version>.json
        config-service/       #   S3 + CloudFront for profiles/<profileId>.json
    lib/                      # generic single-concern primitives — the reusable vocabulary;
                              # any root or module may consume them, composition happens above:
                              #   ecs-service, eventbridge-cron-task, lambda-function,
                              #   cloudfront-origin, dynamodb-kv-table, ecr-repo, service-secret,
                              #   waf-managed, kms-signing-key, bastion, github-oidc-role
  envs/
    dev/                      # single-VM compose; SSM-driven deploys
    staging/                  # not a root itself -- two sibling roots, same AWS account
      core/                   # DNSSEC signing (dnssec.tf) + the tier's 3 CI OIDC roles (oidc.tf)
      app/                    # thin backend-tier instantiation: staging shape (testnet, raw-key
                              # domainOwner, all services on) + the tfvars interface
    prod/                     # not a root itself -- two flat sibling roots, same AWS account
      app/                    # thin backend-tier instantiation: prod shape (mainnet, KMS domainOwner,
                              # origin lockdown, account-service only) + admin-role.tf
      core/                   # account-level, not a tier — applied on its own cadence (see below).
                              # One flat root: dns.tf (zk.money hosted zone + DNSSEC + records) +
                              # oidc_roles.tf (github-actions-infra-core{,-plan} roles)
```

### Module layering

Three kinds of directory, with one-way dependency arrows: **`envs/` = where state lives** (roots:
backend, providers, inputs, nothing else), **`modules/backend-tier/` = what a tier is**, **`lib/` =
what things are made of**. envs → backend-tier → its private submodules → lib; nothing reaches
sideways into `backend-tier/modules/` except backend-tier itself (bootstrap `-target` addresses are
the tolerated exception).

Placement rules: a **lib** module owns one AWS concern, is generic (no obsidion service semantics),
and never imports another lib module — composition is what earns a spot under
`backend-tier/modules/`. A composition nests under the tier because of its *semantics*, not its
consumer count: `bastion` and `kms-signing-key` stay in lib even though only backend-tier uses them
today, because they're vocabulary future roots should reach without importing tier internals, while
`github-oidc-role` is genuinely shared (both `core` roots + prod's `admin-role.tf`).

## Core infra

`envs/prod/core` (one flat root today, `dns.tf` + `oidc_roles.tf`) holds account-level infrastructure
that isn't shaped like a deployment tier and doesn't ship on the release-tag cadence — a DNS record
change has nothing to do with cutting an `rc*`/`v*` tag. It is one flag in
`detect-domains.mjs` with an apply job named for it (see "Infra CI" below); what is specific to
this root is its two roles, both defined in
`envs/prod/core/oidc_roles.tf` and split by risk:

- **`github-actions-infra-core`** (apply) — `AdministratorAccess` plus a no-op permissions
  boundary, same pattern as prod's admin role: an enumerated policy can't grant itself the IAM
  write access needed to manage its own role. Assumed only by the `apply` job, in the `infra-core`
  GitHub Environment (reviewer-gated), on a merge to `next` or a manual dispatch.
- **`github-actions-infra-core-plan`** — AWS-managed `ReadOnlyAccess`, narrowed by an inline Deny
  layer blocking `kms`/`secretsmanager`/`ssm` reads outside core's own resources. Its trust accepts
  subject `environment:infra-core` and nothing else, so it can only ever be assumed by a job an
  `infra-core` reviewer has released. **No workflow job assumes it today** — prod roots don't plan
  on a PR (see "Infra CI"), and `apply` re-plans under the apply role. It stays defined as the
  read-only credential for a human investigating state, and as what a future gated preview job
  would use; retiring it is a separate call.

Adding a new core root (e.g. `logs/`) takes a flag in `detect-domains.mjs` and an `apply-` job
named after it, plus its required permissions in both policies in
`envs/prod/core/oidc_roles.tf`. `check` picks it up for free — it validates every directory under
`envs/`. Roots used to be auto-discovered by scanning for `*.tf`; that went when the root table
did, and `tf-root.sh` now fails on a job id whose directory doesn't exist. The capability was
never exercised — `envs/prod/core` has no subdirectories.

## Infra CI

Unlike `dev` (SSM-driven, applied by hand), every root under `envs/` runs through two workflows split
on the credential boundary — `ci-infra.yml` (review time: `check` and `plan`, `pull_request` only) and
`deploy-infra.yml` (`apply`, on push/dispatch, never reachable from a PR). `ci-infra.yml` is one ungated `check` plus a plan
job per staging root; `deploy-infra.yml` is one apply job per root, each gated on a per-root flag.
The plan and apply jobs pass their own id (`${{ github.job }}`) to their script, and `tf-root.sh`
derives the root from it (`apply-prod-core` -> `iac/envs/prod/core`), so a job cannot act on
another's root and there is no table anywhere. `check` needs no flag: `fmt` runs `-recursive`
over the whole tree (a root's own `fmt .` does not descend into `../../modules`, so without it
the shared modules are format-checked by nothing) and validate covers all four roots at once.
`detect-domains.mjs` computes the flags for both events.

- **`check`** — `fmt -check -recursive` over all of `iac/`, then `init -backend=false` +
  `validate` across the four env roots in parallel (18s). No AWS credentials, no OIDC, no
  environment, and no flag — the only job that runs with nothing in the loop, and the only
  PR-time coverage prod roots get.
- **`plan`** — the two staging roots only. Assumes `github-actions-infra-staging-plan` (read-only)
  via plain `pull_request` with no environment gate, because its trust accepts subject
  `repo:<repo>:pull_request` — an `environment:` would replace that subject and break the assume.
  Posts an upserted plan comment per root.
- **`apply`** — each job names its `environment:` literally: `staging` for the staging pair,
  `infra-core` for `prod/core`, `production` for `prod/app`. The staging pair and `prod/core` apply on a merge to
  `next`; `prod/app` is `workflow_dispatch`-only and additionally verifies the dispatched ref is
  `main`'s current HEAD via the GitHub API — never trusting the dispatch ref picker alone — since
  prod only ever applies from a staging-proven `next` commit fast-forwarded onto `main`. A
  `plan_only` input previews without applying; the environment gate applies either way. Concurrency
  is per-root, so a staging apply never queues behind a prod one.

**Prod roots never plan on a PR.** `github-actions-infra-core-plan`'s trust accepts
`environment:infra-core` only, so a prod/core plan job could never run without a reviewer releasing
the token — which would put a human in the merge path of any required status check. Prod reaches AWS
solely via push/dispatch behind its environments, and `apply` re-plans before applying regardless.
The cost is that a broken prod plan surfaces at dispatch rather than at review; `check` still catches
anything `validate` can see, and — since both `app` roots instantiate the same
`modules/backend-tier` — the staging PR plan exercises the exact resource code prod will apply, so
what dispatch can newly break is confined to prod's input values, not the shared definitions.

The staging pair's two roles are defined once, in `envs/staging/core/oidc.tf`, and shared by both
staging roots — a resource's ARN doesn't depend on which root's `*.tf` file declared it, so one
policy scoped by AWS service family + `local.name_prefix` covers both. `oidc.tf` also defines the
pre-existing deploy-only `github-actions-staging` role the apply role's self-role-read grant
additionally covers. That apply role is deliberately broader than core's — wildcarded per AWS service
family the roots' modules touch, ARN/prefix-scoped wherever `local.name_prefix` makes that
mechanical, `Resource "*"` only where AWS gives no ARN naming control (plus two statements —
address-registry CloudFront invalidation, the WAF ACL — that would otherwise need a live reference
into `app` from `core`; see `envs/staging/core/oidc.tf`'s comments) — because CODEOWNERS approval on
`/iac/`, the `staging` environment's deployment-branch policy (scoped to `next` + `rc-*`), and the
role's own OIDC trust (`environment:staging` only) already gate the merge before it ever runs.
`prod/app` reuses the existing `github-actions-admin-prod` role and `production` environment; no new
prod role.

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

