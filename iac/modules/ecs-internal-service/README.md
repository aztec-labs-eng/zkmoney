# ecs-internal-service

A Fargate HTTP service that's only callable from inside the VPC. Same shape
as `ecs-service` but registers with Cloud Map (private DNS) instead of an
ALB target group. No public ingress, no listener rule, no per-service WAF.

For services where the only callers are other services in the same VPC.
**bridge-relayer** is the canonical case: only ens-gateway and the
ens-gateway sweep poller hit it. Putting it on the public ALB would be
either insecure (anyone with the URL can fire sweeps) or kludgy (per-call
auth headers + WAF rules to gate).

## How callers reach it

The Cloud Map service registers task IPs under
`<service>.<namespace>` (e.g. `bridge-relayer.obsidion-staging.local`).
Callers fetch `http://bridge-relayer.obsidion-staging.local:3457/sweep` —
DNS resolves to the task IP, traffic stays in the VPC.

When the task is replaced (deploy, crash), Cloud Map updates the A record
within seconds. With `desired_count = 1`, callers see a brief gap; with
`desired_count >= 2`, the routing policy is multi-value so callers retry
against the surviving task.

## Defaults

- `desired_count = 1` — internal services backing singleton state machines.
- `is_critical = true` — pinned to FARGATE, no Spot.
- Container healthcheck: `/health` on the service port.

## What it deliberately does NOT create

- **ALB target group / listener rule.** No public ingress.
- **Autoscaling.** Singletons by default.
- **Cloud Map namespace.** Pass in via `cloudmap_namespace_id`. One namespace
  per tier.

## Outputs

- `task_role_arn` / `task_role_name` — for adding service-specific runtime
  IAM (e.g. `kms:Sign` on the L1 EOA for bridge-relayer).
- `discovery_service_name` — the DNS hostname (without port).
