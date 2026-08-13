# iac/

Infrastructure-as-code for the Obsidion backend.

## Two orthogonal axes

The repo distinguishes between:

- **Deployment tier** (the _shape_ of the running infrastructure): `staging` / `prod`.
- **L2 network** (which Aztec network the services point at): `sandbox` / `testnet` / `mainnet`.

The two are independent. Staging tier typically deploys against testnet; prod against mainnet. The
tier name is what determines AWS account, IAM scope, reviewer policy, and resource shape — not the
network.

## Tiers

| Tier      | Shape                                                              | Typical network | Purpose                                                                    |
| --------- | ------------------------------------------------------------------ | --------------- | -------------------------------------------------------------------------- |
| `staging` | Cloud-native: ECS/Fargate, ALB, RDS, EventBridge, SSM          | testnet         | Production-shape rehearsal. If staging works, prod works.                  |
| `prod`    | Same shape as staging, separate account, gated reviewers, tag-only | mainnet         | Real money.                                                                |

Staging and prod share a shape on purpose — that's the whole pitch of having a staging tier, and
it's enforced structurally: **one root, `deployment/`, instantiates `modules/backend-tier` for
both tiers**, selected by a single runtime flag (`-var environment=staging|prod`), so a staging
plan exercises the exact code prod applies and the tiers cannot drift silently. Every deliberate
difference (account, sizing, origin lockdown, key mode, which services are enabled, secret-shell
creation) is an inline `environment` ternary on the module call (`environment.tf`). State
stays split — one backend per tier, injected at init. Local development doesn't need a tier: the
sandbox scripts and each backend package's own compose file cover it.

`accounts/` is not a third tier — it's account setup: the per-account foundational layer (DNS
zones, DNSSEC, the CI OIDC roles, future pieces like log storage) that every tier depends on but
none of them owns. One root per AWS account (`accounts/nonprod`, `accounts/prod`), each with its own
state, its own flag, and its own apply job, entirely separate from the `app` roots'. See "Account
infra" below for why it's applied differently from staging/prod.

The account/app split also earns its keep on cadence: an account root (DNSSEC + OIDC roles, plus
prod's zk.money zone) is small and rarely changes; an `app` root (every actual service resource) is
large and changes constantly.

## Layout

```
iac/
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
  accounts/                   # account setup — one root per AWS account (Production /
                              # Non-Production), applied on its own cadence (see "Account infra")
    nonprod/                  # DNSSEC signing (dnssec.tf) + the staging tier's 3 CI OIDC roles (oidc.tf)
    prod/                     # dns.tf (zk.money hosted zone + DNSSEC + records) +
                              # oidc_roles.tf (github-actions-infra-core{,-plan} roles) +
                              # deploy-role.tf (github-actions-admin-prod, the prod deploy role)
  deployment/                 # THE tier root, both tiers: thin backend-tier instantiation,
                              # `-var environment=staging|prod` picks each input via inline
                              # ternaries (environment.tf: testnet/raw-key/all-services-on vs
                              # mainnet/KMS/origin-lockdown/account-service-only). One state per
                              # tier, backend injected at init.
  launch-campaign/            # launch-campaign OG-image S3 bucket + writer IAM user; one root,
                              # `-var environment=dev|staging|prod`, one AWS account + state per
                              # environment (see launch-campaign/README.md). Not a tier: it backs
                              # the Vercel-hosted campaign site, not the backend stack.
```

### Module layering

Three kinds of directory, with one-way dependency arrows: **`deployment/` (and the `accounts/`
roots) = where state lives** (roots: backend, providers, inputs, nothing else),
**`modules/backend-tier/` = what a tier is**, **`lib/` = what things are made of**. deployment →
backend-tier → its private submodules → lib; nothing reaches sideways into
`backend-tier/modules/` except backend-tier itself (bootstrap `-target` addresses are the
tolerated exception).

Placement rules: a **lib** module owns one AWS concern, is generic (no obsidion service semantics),
and never imports another lib module — composition is what earns a spot under
`backend-tier/modules/`. A composition nests under the tier because of its *semantics*, not its
consumer count: `bastion` and `kms-signing-key` stay in lib even though only backend-tier uses them
today, because they're vocabulary future roots should reach without importing tier internals, while
`github-oidc-role` is genuinely shared (both account roots, `oidc_roles.tf` + `deploy-role.tf`).

## Account infra

`accounts/prod` (one flat root, `dns.tf` + `oidc_roles.tf` + `deploy-role.tf`) holds account-level
infrastructure that isn't shaped like a deployment tier and doesn't ship on the release-tag
cadence — a DNS record change has nothing to do with cutting an `rc*`/`v*` tag. It is one flag in
`detect-domains.mjs` with an apply job named for it (see "Infra CI" below). `deploy-role.tf` is
the prod app-deploy role (`github-actions-admin-prod`, trust `environment:production` —
relocated here from the old prod app root so all of the account's IAM is in one place, mirroring
staging); specific to this root's own CI are its two roles in
`accounts/prod/oidc_roles.tf`, split by risk:

- **`github-actions-infra-core`** (apply) — `AdministratorAccess` plus a no-op permissions
  boundary, same pattern as prod's admin role: an enumerated policy can't grant itself the IAM
  write access needed to manage its own role. Assumed only by the `apply` job, in the `infra-core`
  GitHub Environment (reviewer-gated), on a merge to `next` or a manual dispatch.
- **`github-actions-infra-core-plan`** — AWS-managed `ReadOnlyAccess`, narrowed by an inline Deny
  layer blocking `kms`/`secretsmanager`/`ssm` reads outside this root's own resources. Its trust accepts
  subject `environment:infra-core` and nothing else, so it can only ever be assumed by a job an
  `infra-core` reviewer has released. **No workflow job assumes it today** — prod roots don't plan
  on a PR (see "Infra CI"), and `apply` re-plans under the apply role. It stays defined as the
  read-only credential for a human investigating state, and as what a future gated preview job
  would use; retiring it is a separate call.

Adding a new account root takes a flag in `detect-domains.mjs` and an `apply-` job
named after it, plus its required permissions in both policies in
`accounts/prod/oidc_roles.tf`. `check` picks it up for free — it validates every directory under
`accounts/` and `deployment/`. Roots used to be auto-discovered by scanning for `*.tf`; that went when the root table
did, and `tf-root.sh` now fails on a job id whose directory doesn't exist. The capability was
never exercised — `accounts/prod` has no subdirectories.

## Infra CI

Every root under `accounts/` and `deployment/` runs through two workflows split
on the credential boundary — `ci-infra.yml` (review time: `check` and `plan`, `pull_request` only) and
`deploy-infra.yml` (`apply`, on push/dispatch, never reachable from a PR). `ci-infra.yml` is one ungated `check` plus a plan
job per staging-credentialed target; `deploy-infra.yml` is one apply job per root+environment, each gated on its own flag.
The plan and apply jobs pass their own id (`${{ github.job }}`) to their script, and `tf-root.sh`
derives the root — and, for the joint `deployment` root, the `-var environment` flag — from it
(`apply-accounts-prod` -> `iac/accounts/prod`; `apply-prod-app` -> `iac/deployment` as prod), so a
job cannot act on another's root and there is no table anywhere. `check` needs no flag: `fmt` runs
`-recursive` over the whole tree (a root's own `fmt .` does not descend into `../modules`, so
without it the shared modules are format-checked by nothing) and validate covers the three roots
at once. `detect-domains.mjs` computes the flags for both events.

- **`check`** — `fmt -check -recursive` over all of `iac/`, then `init -backend=false` +
  `validate` across the three roots in parallel. No AWS credentials, no OIDC, no
  environment, and no flag — the only job that runs with nothing in the loop, and the only
  PR-time coverage prod gets besides the shared-code staging plan.
- **`plan`** — `accounts/nonprod` plus the joint root as staging. Assumes
  `github-actions-infra-staging-plan` (read-only)
  via plain `pull_request` with no environment gate, because its trust accepts subject
  `repo:<repo>:pull_request` — an `environment:` would replace that subject and break the assume.
  Posts an upserted plan comment per root.
- **`apply`** — each job names its `environment:` literally: `staging` for `accounts/nonprod` +
  the staging app, `infra-core` for `accounts/prod`, `production` for the prod app. The staging
  pair and `accounts/prod` apply on a merge to
  `next`; the prod app is `workflow_dispatch`-only and additionally verifies the dispatched ref is
  `main`'s current HEAD via the GitHub API — never trusting the dispatch ref picker alone — since
  prod only ever applies from a staging-proven `next` commit fast-forwarded onto `main`. A
  `plan_only` input previews without applying; the environment gate applies either way. Concurrency
  is per-root, so a staging apply never queues behind a prod one.

**Prod roots never plan on a PR.** `github-actions-infra-core-plan`'s trust accepts
`environment:infra-core` only, so an `accounts/prod` plan job could never run without a reviewer releasing
the token — which would put a human in the merge path of any required status check. Prod reaches AWS
solely via push/dispatch behind its environments, and `apply` re-plans before applying regardless.
The cost is that a broken prod plan surfaces at dispatch rather than at review; `check` still catches
anything `validate` can see, and — since prod is the same `deployment` root planned with the other
flag — the staging PR plan exercises the exact root and resource code prod will apply, so what
dispatch can newly break is confined to prod's ternary branches, not the shared definitions.

The staging pair's two roles are defined once, in `accounts/nonprod/oidc.tf`, and shared by both
staging roots — a resource's ARN doesn't depend on which root's `*.tf` file declared it, so one
policy scoped by AWS service family + `local.name_prefix` covers both. `oidc.tf` also defines the
pre-existing deploy-only `github-actions-staging` role the apply role's self-role-read grant
additionally covers. That apply role is deliberately broader than `accounts/prod`'s — wildcarded per AWS service
family the roots' modules touch, ARN/prefix-scoped wherever `local.name_prefix` makes that
mechanical, `Resource "*"` only where AWS gives no ARN naming control (plus two statements —
address-registry CloudFront invalidation, the WAF ACL — that would otherwise need a live reference
into `app` from the account root; see `accounts/nonprod/oidc.tf`'s comments) — because CODEOWNERS approval on
`/iac/`, the `staging` environment's deployment-branch policy (scoped to `next` + `rc-*`), and the
role's own OIDC trust (`environment:staging` only) already gate the merge before it ever runs.
The prod app apply reuses the existing `github-actions-admin-prod` role (now defined in
`accounts/prod/deploy-role.tf`) and `production` environment; no new prod role.

CODEOWNERS (`/iac/`, repo root `.github/CODEOWNERS`) requires one of a fixed set of reviewers to
approve any `iac/**` PR before it can merge to `next` — the human gate that lets staging's apply
role be broader without chasing `accounts/prod`'s level of enumerated least-privilege.

## Why one flagged root, and still not Terraform workspaces

Each tier keeps its own state file, its own AWS account, and its own OIDC role — the flag selects
a shape, never a credential. What makes the shared root safe where workspaces bite is that
nothing is ambient: the backend is injected per env at `init` (with a separate `TF_DATA_DIR` per
tier locally), the environment is a mandatory `-var` with no default, and a mismatch between the
flag and the credentials/backend fails the caller-identity postcondition before anything plans.
A workspace toggle is durable, invisible state in your working directory; this is two explicit
arguments on every invocation that must agree with each other and with your credentials. Resource
code lives once in `modules/`, the per-tier identity in the module call's inline ternaries.

## Tool versions

- Terraform >= 1.10 (required for S3-native state locking via `use_lockfile`)
- AWS provider >= 5.0

## Bootstrap order (per tier)

1. **Remote state** — manually create the `terraform.tfstate` S3 bucket (the account root and
   the deployment root's tier state share one bucket per account; the deployment root's bucket
   and key are injected at `init` — see `iac/deployment/README.md`).
   Chicken-and-egg: the state bucket can't be in TF state. Locking uses S3 conditional writes
   (`use_lockfile = true`); no DynamoDB table required.
2. **OIDC + IAM** — bootstrap `accounts/<env>` first: it holds every CI OIDC role whose ARN
   GitHub Actions assumes (staging's three in `nonprod`, prod's deploy + infra-core roles in
   `prod`; the deployment root defines no IAM of its own).
3. **Secret shells** — `terraform apply -target=module.secrets`. Creates the named entries; values
   are pasted in via the AWS console (one-time) or rotated by an operator.
4. **Buckets / everything else** — `terraform apply`.

