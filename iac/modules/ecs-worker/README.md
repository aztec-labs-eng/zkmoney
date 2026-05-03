# ecs-worker

One Fargate worker: task def + ECS service (no ALB) + per-service task role
+ CloudWatch log group. For long-running processes that don't take HTTP
ingress — pollers, schedulers, queue consumers.

Defaults to `desired_count = 1` and `is_critical = true` (no Spot). Workers
typically own state (cursors, in-flight job IDs) where mid-task interruption
is expensive. C.11 advisory-lock leader election is the path to HA when
that becomes necessary.

## Sharing an image with a `ecs-service` companion

A common pattern: an HTTP service and a worker share a Docker image, where
the worker is just a different entry point in the same package. Wire that
by passing the same `image` to both modules and overriding `command` on the
worker (e.g. `["node", "--import", "tsx", "poller.ts"]`). Each gets its own
task role so the worker's IAM doesn't bleed into the HTTP path.

## What it deliberately does NOT create

- **ALB target group / listener rule.** Workers have no ingress.
- **Autoscaling.** Singletons by default.
- **HTTP-style task healthcheck.** If the worker exposes a port (e.g. for
  prometheus), wire it via `container_health_check`.

## Inputs (key ones)

- `name` — distinct from any HTTP companion (`ens-gateway-poller`, not `ens-gateway`)
- `image` — full URI; usually the same image as the HTTP companion
- `command` — entry override; null = use the image's default
- `runtime_secret_arn` — the per-service Secrets Manager bundle
- `is_critical` — defaults true (no Spot)

## Outputs

- `service_arn`, `task_role_arn`, `task_role_name`, `log_group_name`

The `task_role_arn` / `task_role_name` are the lever for adding worker-specific
runtime IAM (e.g. `kms:Sign` on an L1 EOA key for bridge-relayer) without
forking this module.
