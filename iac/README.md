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
it's enforced structurally: **one root, `zkmoney-app/`, instantiates `modules/app-tier` for
both tiers**, selected by a single runtime flag (`-var environment=staging|prod`), so a staging
plan exercises the exact code prod applies and the tiers cannot drift silently. Every deliberate
difference (account, sizing, origin lockdown, key mode, which services are enabled, secret-shell
creation) is an inline `environment` ternary on the module call (`environment.tf`). State
stays split — one backend per tier, injected at init. Local development doesn't need a tier: the
sandbox scripts and each backend package's own compose file cover it.

`accounts/` is not a third tier — it's account setup: the per-account foundational layer (DNS
zones, DNSSEC, the CI OIDC roles, future pieces like log storage) that every tier depends on but
none of them owns. One root per AWS account (`accounts/dev`, `accounts/staging`, `accounts/prod`),
each with its own state, **applied from a workstation and never from CI**. See "Account infra"
below.

The account/app split also earns its keep on cadence: an account root (the account's hosted zone,
DNSSEC, OIDC roles) is small and rarely changes; an `app` root (every actual service resource) is
large and changes constantly.

## Layout

```
iac/
  modules/
    app-tier/                 # THE tier: the whole non-frontend backend stack for one env;
                              # staging/prod differences are inputs
      modules/                # tier-PRIVATE submodules — obsidion-specific compositions,
                              # referenced only by app-tier:
        core/                 #   shared foundation: VPC, ALB, RDS, ECS cluster, bastion-adjacent SGs
        address-registry/     #   S3 + CloudFront for addresses/<version>.json
        config-service/       #   S3 + CloudFront for profiles/<generation>/{<version>,current}.json
        cloud-console-reader/ #   cloud-console reader role, KMS key and credential parameter ARN
    lib/                      # generic single-concern primitives — the reusable vocabulary;
                              # any root or module may consume them, composition happens above:
                              #   ecs-service, eventbridge-cron-task, lambda-function,
                              #   cloudfront-origin, ecr-repo, service-secret,
                              #   waf-managed (count/overrides, scoped rate rule, redacted logs),
                              #   kms-signing-key, bastion, github-oidc-role
  accounts/                   # account setup — one root per AWS account (dev / Non-Production /
                              # Production), applied on its own cadence (see "Account infra")
    dev/                      # dns.tf (dev.zk.money hosted zone); no DNSSEC, no CI roles
    staging/                  # dns.tf (staging.zk.money hosted zone + records) + DNSSEC signing
                              # (dnssec.tf) + the staging tier's 2 CI OIDC roles (oidc.tf) +
                              # the cloud-console repository's roles and state (cloud-console.tf,
                              # off until var.cloud_console is set)
    prod/                     # dns.tf (zk.money hosted zone + DNSSEC + records) +
                              # deploy-role.tf (github-actions-admin-prod, the prod admin role)
  zkmoney-app/                # THE tier root, both tiers: thin app-tier instantiation,
                              # `-var environment=staging|prod` picks each input via inline
                              # ternaries (environment.tf: testnet/raw-key/all-services-on vs
                              # mainnet/KMS/origin-lockdown/account-service-only). One state per
                              # tier, backend injected at init.
  launch-campaign/            # the campaign backend (API, OG bucket + CDN, push queue + worker,
                              # RDS), the parallel S3 + CloudFront front end (frontend.tf,
                              # invite.tf), WAF + API origin authorizer, and DNS (dns.tf) in the
                              # account root's zone; one root, `-var environment=dev|staging|prod`,
                              # one AWS account + state per environment (see launch-campaign/
                              # README.md). Not a tier: it hosts the campaign site and staging
                              # PR previews on AWS; Vercel remains only for the dev tier).
```

### Module layering

Three kinds of directory, with one-way dependency arrows: **`zkmoney-app/` (and the `accounts/`
roots) = where state lives** (roots: backend, providers, inputs, nothing else),
**`modules/app-tier/` = what a tier is**, **`lib/` = what things are made of**. zkmoney-app →
app-tier → its private submodules → lib; nothing reaches sideways into
`app-tier/modules/` except app-tier itself (bootstrap `-target` addresses are the
tolerated exception).

Placement rules: a **lib** module owns one AWS concern, is generic (no obsidion service semantics),
and never imports another lib module — composition is what earns a spot under
`app-tier/modules/`. A composition nests under the tier because of its *semantics*, not its
consumer count: `bastion` and `kms-signing-key` stay in lib even though only app-tier uses them
today, because they're vocabulary future roots should reach without importing tier internals, while
`github-oidc-role` is genuinely shared (both account roots).

## Account infra

`accounts/prod` (one flat root, `dns.tf` + `deploy-role.tf`), `accounts/staging` (`dns.tf` +
`dnssec.tf` + `oidc.tf` + `cloud-console.tf`) and `accounts/dev` (`dns.tf`) hold account-level infrastructure that isn't
shaped like a deployment tier and doesn't ship on the release-tag cadence — a DNS record change has
nothing to do with cutting an `rc*`/`v*` tag.

### Applied from a workstation

No account root is planned or applied by CI. They hold the hosted zones, DNSSEC keys and every CI
OIDC role. Each root's README carries its apply sequence.

They are still validated at review time: `ci-infra.yml`'s `check` job runs `fmt`, `validate` and
any Terraform tests over every root, needs no credentials, and reaches the required `ci / gate` through `ci.yml`. The
`iac` flag is scoped to all of `iac/` for that reason, so an accounts-only PR still runs it.

Two consequences for `accounts/staging/oidc.tf`:

- A change that widens a CI role must be applied before the PR that needs it merges, or the
  `iac/zkmoney-app` job fails with `AccessDenied`.
- Nothing reconciles the live roles against the committed `*.tf`. A drifted role surfaces as a CI
  failure at apply time, not as a red plan.

## Infra CI

CI plans and applies two roots. `zkmoney-app/` applies through `deploy-infra.yml`;
`launch-campaign/` applies through its own `deploy-launch-campaign-infra.yml`, staging only for
now. Two workflows per root, split on the credential boundary — `ci-infra.yml` (review time:
`check` and the two `plan` jobs, `pull_request` only) and `deploy-infra.yml` /
`deploy-launch-campaign-infra.yml` (`apply`, on push/dispatch, never reachable from a PR). Every
`zkmoney-app/` job invokes `scripts/deployctl infra plan|deploy --target staging|prod
[--root <root>]`, which passes the tier and root to `tf-plan.sh` / `tf-apply.sh`; the campaign
apply job calls `tf-apply.sh` directly, since `deployctl` is the app tier's front door. Both
scripts take the root and derive its state key the same way `iac/scripts/tf.sh` does, and both
derive the partial backend config and `-var environment` from the tier, so tier and root are the
only variables anywhere in the path. Neither `ci-infra.yml` job
takes an input: reaching the workflow is the gate.
The package planner treats `iac/` as an explicit external target because Terraform is not a pnpm package. `.github/scripts/tf-check.sh` format-checks all of `iac/` recursively and validates five roots, including the campaign and all account roots. It also runs `terraform test` in any of those roots that has a `tests/` directory; `accounts/staging` has one for its cloud-console input.

- **`check`** — `fmt -check -recursive iac/`, then `init -backend=false` + `validate` on
  `zkmoney-app`, `accounts/dev`, `accounts/staging`, `accounts/prod`, and `launch-campaign`,
  and `terraform test` in those with a `tests/` directory. Tests must mock every provider.
  No AWS credentials, no OIDC, no environment — the only job here that
  runs with nothing in the loop, and prod's only PR-time coverage besides the staging plan.
- **`plan`** — two jobs, both as staging, both read-only and both with no environment gate: their
  trust accepts subject `repo:<repo>:pull_request`, and an `environment:` would replace that
  subject and break the assume. `plan-staging-app` covers the joint root under
  `github-actions-plan-staging`; `plan-staging-campaign` covers `launch-campaign/` under
  `launch-campaign-ci-plan-staging`. That root hashes two Lambda ZIPs, so `tf-plan.sh` creates
  empty placeholders for whichever are missing (`campaign-lambda-placeholders.sh`, shared with
  `check`) rather than installing the workspace to build them: those functions `ignore_changes`
  on the zip attrs, so no plan reports their code. Each job posts its own upserted plan comment,
  keyed by a per-root marker.
- **`apply`** — each job names its `environment:` literally: `staging` for the staging app,
  `production` for the prod app. Staging applies on a merge to `next`; the prod app is
  `workflow_dispatch`-only and additionally verifies the dispatched ref is `main`'s current HEAD
  via the GitHub API — never trusting the dispatch ref picker alone — since prod only ever applies
  from a staging-proven `next` commit fast-forwarded onto `main`. A `plan_only` input previews
  without applying; the environment gate applies either way. Concurrency is per-tier, so a staging
  apply never queues behind a prod one.

**Prod never plans on a PR.** It reaches AWS solely via push/dispatch behind its environments,
and `apply` re-plans before applying. PR-time coverage of prod is `check` plus the staging plan,
which exercises the same root and the same resource code — what a prod dispatch can newly break is
confined to the `environment` ternary branches.

## The five CI roles

Split on whether a pull request can assume them.

| Role | Account | Policy | Trust | Assumed by |
| --- | --- | --- | --- | --- |
| `github-actions-admin-staging` | staging | `AdministratorAccess` + no-op boundary | `environment:staging`, `environment:launch-campaign-staging` | infra apply, backend deploy, contracts deploy, config-profile publish, `add_aud`, and the campaign's canonical deploys |
| `github-actions-plan-staging` | staging | 21 enumerated read statements | `pull_request` | the PR plan job for `zkmoney-app/` |
| `launch-campaign-ci-plan-staging` | staging | enumerated read statements, no `GetSecretValue` | `pull_request` | the PR plan job for `launch-campaign/` |
| `launch-campaign-ci-deploy-<env>` | dev, staging | code-only: Lambda update, front-end bucket, invalidation, SSM facts | `refs/heads/next`, `environment:launch-campaign-<env>` | `deploy-launch-campaign.yml` |
| `github-actions-admin-prod` | prod | `AdministratorAccess` + no-op boundary | `environment:production`, `environment:launch-campaign-production` | prod infra apply, prod backend deploy, and the campaign's prod deploys |

One admin role per tier covers every canonical deploy, the campaign's included: it runs in its own GitHub environment, because that environment's variables are the campaign front end's build inputs, but under the same identity. The campaign's PR-preview path is the exception, keeping `launch-campaign-ci-deploy-staging` — it publishes unreviewed pull-request bundles, and that role's `s3:DeleteObject` is scoped to `previews/*` so CI cannot touch canonical objects.

The two admin roles and the app tier's plan role live in `accounts/staging` / `accounts/prod`, roots CI never applies, so no CI role can rewrite the identity it runs as. The campaign's two live in the root they serve; the plan role is read-only, and the deploy role is applied by the admin role, not by itself.

The plan roles are the only least-privilege ones, and the only ones a pull request can assume. The
two admin roles are gated by their GitHub environment: `staging`'s deployment branch policy, and
`production`'s required reviewers. Prod has no plan role — a human releases every prod token, so a
preview runs under the admin role behind the same gate.

The plan role can read `obsidion-tfstate-staging`, which holds seeded SecureString values while the
staging tier runs `create_secret_parameters = true`.

The staging account also holds three roles for the separate `aztec-labs-eng/cloud-console` repository, in `accounts/staging/cloud-console.tf`. They trust only that repository, and they are created only when `cloud_console` is set. `accounts/staging/README.md` describes them.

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
   the zkmoney-app root's tier state share one bucket per account; the zkmoney-app root's bucket
   and key are injected at `init` — see `iac/zkmoney-app/README.md`).
   Chicken-and-egg: the state bucket can't be in TF state. Locking uses S3 conditional writes
   (`use_lockfile = true`); no DynamoDB table required.
2. **OIDC + IAM** — bootstrap `accounts/<env>` first: it holds the CI OIDC roles that must not be
   applied by CI (staging's three in `staging`, prod's admin role in `prod`; the zkmoney-app root
   defines no IAM of its own). The campaign root defines its own two — a read-only plan role and
   the narrow code-deploy role — so bring it up before pointing CI at either.
3. **Secret shells** — `terraform apply -target=module.secrets`. Creates the named entries; values
   are pasted in via the AWS console (one-time) or rotated by an operator.
4. **Buckets / everything else** — `terraform apply`.
