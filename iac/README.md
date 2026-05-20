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
    prod/                     # placeholder; same shape as staging, gated, mainnet
```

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

## Compose stack (dev tier)

`backend-compose/` is plain YAML, not Terraform — the dev deploy builds and rolls images on
the host directly via SSM (see `.github/workflows/deploy-backend-dev.yml`). Terraform owns the host
prerequisites (instance profile, secret entries, OIDC role); compose owns what runs on it.

The staging and prod tiers do **not** use this stack. Their services run on ECS/Fargate; image
builds go through ECR; deploys are `ecs:UpdateService` calls, not `git pull && docker compose up`.
