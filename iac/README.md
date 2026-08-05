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

`envs/core/` is not a fourth tier — it's account-level foundational infra (the zk.money DNS zone,
its own narrowly-scoped OIDC role, and future pieces like log storage) that every tier depends on but
none of them owns. See "Core infra" below for why it's applied differently from dev/staging/prod.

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
    staging/                  # production-shape; today owns address-registry + secrets;
                              # ECS/RDS/ALB/EventBridge/SQS modules pending (see main.tf TODO)
    prod/                     # same shape as staging, gated, mainnet
    core/                     # account-level, not a tier — applied on its own cadence (see below)
      dns/                    # zk.money hosted zone + DNSSEC + records
      oidc/                   # github-actions-infra-core{,-plan} roles — scoped to the core/* roots only
```

## Core infra

`envs/core/*` roots (`dns` today) hold account-level infrastructure that isn't shaped like a
deployment tier and doesn't ship on the release-tag cadence — a DNS record change has nothing to do
with cutting an `rc*`/`v*` tag. `.github/workflows/upgrade-core.yml` ("Upgrade Core Infra") has three
jobs, each with its own trigger shape, using two roles split by risk (both defined in
`envs/core/oidc`, neither the prod admin role, neither `AdministratorAccess`):

- **check** — `terraform fmt -check` + `validate` only, no AWS credentials, no OIDC, no
  environment. Runs when a PR goes `ready_for_review`, or gets a new commit while already
  non-draft — forks included, no label needed. (A PR opened directly as non-draft gets no check
  until its first update; deliberate, not an oversight.)
- **plan** — assumes `github-actions-infra-core-plan` (read-only — no Create/Put/Delete/Change/Tag
  anywhere in its policy), no environment gate. Runs when a maintainer applies the `core-infra`
  label to a non-draft PR, or a PR that already carries `core-infra` and is non-draft gets a new
  commit — same-repo PRs included, so a plan run is always deliberate, never automatic on open or
  on every push.
  Same-repo PRs reach the role via plain `pull_request`; fork PRs need the workflow's
  `pull_request_target` path instead (different token context — GitHub downgrades a fork run's
  token permissions under plain `pull_request`, so it can never mint a usable OIDC token there
  regardless of labels). See the workflow's header comment before touching either path —
  `pull_request_target` still runs the PR's actual `.tf` code with live (read-only) credentials.
- **apply** — assumes `github-actions-infra-core` (read-write: Route53, the DNSSEC KMS key, its own
  state-bucket prefix), runs in the `infra-core` GitHub Environment (reviewer-gated). Fires only on
  a merge to `next` (push) or a manual `workflow_dispatch` — nothing PR-shaped triggers it.

Adding a new core root (e.g. `logs/`) needs no workflow change — roots are discovered by directory,
not hardcoded — but does need its required permissions added to both policies in
`envs/core/oidc/main.tf`.

## Why per-tier roots, not Terraform workspaces

Each tier is a separate working directory with its own state file and its own OIDC role. A
wrong-tier apply requires `cd iac/envs/prod`, not a workspace toggle — the foot-gun that has bitten
teams using workspaces for prod separation. Resource code is not duplicated; it lives once in
`modules/` and is instantiated per tier with different inputs.

## Tool versions

- Terraform >= 1.10 (required for S3-native state locking via `use_lockfile`)
- AWS provider >= 5.0

## Bootstrap order (per tier)

1. **Remote state** — manually create the `terraform.tfstate` S3 bucket referenced in
   `envs/<tier>/backend.tf`. Chicken-and-egg: the state bucket can't be in TF state. Locking
   uses S3 conditional writes (`use_lockfile = true`); no DynamoDB table required.
2. **OIDC + IAM** — `cd iac/envs/<tier> && terraform apply -target=module.oidc`. Captures the role
   ARN GitHub Actions assumes.
3. **Secret shells** — `terraform apply -target=module.secrets`. Creates the named entries; values
   are pasted in via the AWS console (one-time) or rotated by an operator.
4. **Buckets / everything else** — `terraform apply`.

