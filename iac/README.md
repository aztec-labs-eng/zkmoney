# iac/

Infrastructure-as-code for the Obsidion backend. Implements the deployability proposals in
`backend-dossier-alpha/13-deployability-triage.md` (sections A.4, A.6, A.7, A.5/B.7).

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
| `dev`     | Single-VM compose (today's `iac/modules/backend-compose/` stack)   | testnet         | Cheap internal box. The dossier's "stop running services in tmux" upgrade. |
| `staging` | Cloud-native: ECS/Fargate, ALB, RDS, EventBridge, SQS, Secrets Mgr | testnet         | Production-shape rehearsal. If staging works, prod works.                  |
| `prod`    | Same shape as staging, separate account, gated reviewers, tag-only | mainnet         | Real money.                                                                |

Staging and prod share a shape on purpose — that's the whole pitch of having a staging tier. The dev
tier is its own thing because compose-on-a-VM is cheap and we want it for internal demos and
hotfix-validation without spinning up the full cloud-native stack.

## Layout

```
iac/
  modules/                    # reusable Terraform + the compose stack
    backend-compose/          # Dockerfile + docker-compose.yml (dev tier only)
    address-registry/         # S3 + CloudFront for addresses/<version>.json    (A.4 / B.6)
    service-secret/           # convention-named entries in AWS Secrets Manager (A.7)
    github-oidc-role/         # OIDC trust + IAM role per tier                  (A.6)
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

- Terraform >= 1.7
- AWS provider >= 5.0

## Bootstrap order (per tier)

1. **Remote state** — manually create the `terraform.tfstate` S3 bucket and DynamoDB lock table
   referenced in `envs/<tier>/backend.tf`. Chicken-and-egg: the state bucket can't be in TF state.
2. **OIDC + IAM** — `cd iac/envs/<tier> && terraform apply -target=module.oidc`. Captures the role
   ARN GitHub Actions assumes.
3. **Secret shells** — `terraform apply -target=module.secrets`. Creates the named entries; values
   are pasted in via the AWS console (one-time) or rotated by an operator.
4. **Buckets / everything else** — `terraform apply`.

## Compose stack (dev tier)

`modules/backend-compose/` is plain YAML, not Terraform — the dev deploy builds and rolls images on
the host directly via SSM (see `.github/workflows/deploy-backend-dev.yml`). Terraform owns the host
prerequisites (instance profile, secret entries, OIDC role); compose owns what runs on it.

The staging and prod tiers do **not** use this stack. Their services run on ECS/Fargate; image
builds go through ECR; deploys are `ecs:UpdateService` calls, not `git pull && docker compose up`.
