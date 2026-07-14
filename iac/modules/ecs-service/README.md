# ecs-service

One Fargate HTTP service: task def + ECS service + per-service task role +
ALB target group + listener rule + autoscaling + CloudWatch log group.

Consumes `core-backend` outputs for VPC / subnet / cluster / ALB wiring.

## Capacity provider strategy

- `is_critical = true` (e.g. bridge-relayer in `ecs-worker`) → all replicas on `FARGATE`.
- `is_critical = false` (default) → 1 baseline on `FARGATE`, additional replicas on `FARGATE_SPOT`.
  At `desired_count >= 2` behind the ALB, a Spot reclaim is invisible to clients.

## What it deliberately does NOT create

- **The ECR repository.** Pass `image` as a full URI (the `ecr-repo` module
  outputs that). Keeping repos separate means destroying a service doesn't
  nuke the image history.
- **The runtime parameters.** Pass `runtime_secret_arn`
  (`service-secret` module's `arn_pattern` output — wildcarded ARN
  matching every key under the service's path; the variable is named
  `*_secret_arn` for parity across modules). The task role gets
  `ssm:GetParameter`/`GetParametersByPath` + `kms:Decrypt` on it; the
  application's loader at `packages/backend/src/secrets/` does the
  runtime fetch via `GetParametersByPath`.
- **DNS records.** Caller wires Route53 (or external DNS) to point the
  service's hostname at the ALB.

## Inputs (key ones)

- `name` — service slug (`fees`, `ens-gateway`, …)
- `image` — `<repo>:<tag>`
- `container_port`
- `runtime_secret_arn` — from `module.secrets[<service>_runtime].arn`
- `listener_rule = { host_headers = [...], priority = 100 }` — per-service host or path

Defaults to 0.25 vCPU + 0.5 GB. Override `cpu` / `memory` per the cost
discussion in `iac/README.md`.

## Outputs

- `service_arn`, `task_role_arn`, `target_group_arn`, `log_group_name`

The `task_role_arn` is the lever for adding service-specific runtime IAM
(e.g. RDS IAM auth, KMS sign on a specific key) without forking this module.
