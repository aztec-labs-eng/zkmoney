# core-backend

The foundational shared layer for the staging and prod tiers: VPC, ALB,
RDS Postgres, ECS cluster. Everything below the per-service layer.

This is a composite module. It exists as one unit because the four pieces
are tightly coupled (the ALB lives in the VPC, the ECS cluster runs in
the VPC, RDS sits in the VPC's private subnets) and we always deploy them
together. The per-service `ecs-service` / `ecs-worker` / `scheduled-task`
modules consume this module's outputs.

## What it creates

| Resource              | Notes                                                                              |
| --------------------- | ---------------------------------------------------------------------------------- |
| VPC                   | /16, two AZs, public + private subnets, single NAT gateway (cost-optimized)        |
| ALB                   | Internet-facing, HTTPS-only, default 404; per-service rules attach to its listener |
| RDS Postgres          | Single-AZ for staging, Multi-AZ when `db_multi_az = true`; managed master password |
| ECS Fargate cluster   | Container Insights on, Fargate + Fargate Spot capacity providers                   |
| Task execution role   | Shared across services; pulls ECR + writes CloudWatch logs                         |

## What it deliberately does NOT create

- **Per-service Postgres databases and roles.** RDS gives us one master DB.
  The per-service DBs (`email_registry`, `ens_gateway`, `sender_discovery`,
  `bridge_relayer`) and their LOGIN roles are created by a separate
  bootstrap step using the `postgresql` provider, run from inside the VPC
  (bastion or runner). Not in this module because doing it here would
  require TF itself to have network reachability to a private-subnet RDS,
  which complicates every `terraform plan`.
- **VPC interface endpoints** (ECR / Secrets Manager / Logs). Cost per-AZ
  per-hour and only beat NAT pricing at non-trivial scale. Revisit at prod.
- **ACM certificates.** The HTTPS listener takes a cert ARN as input; the
  cert is provisioned out-of-band so it can be reused across distributions.

## Outputs (what the per-service modules consume)

- `vpc_id`, `private_subnet_ids` — for task ENIs and the RDS subnet group
- `alb_https_listener_arn`, `alb_security_group_id` — for `aws_lb_listener_rule` + ENI ingress
- `ecs_cluster_arn`, `ecs_task_execution_role_arn` — for `aws_ecs_service`
- `rds_endpoint`, `rds_port`, `rds_security_group_id`, `rds_master_secret_arn` — for service runtime configs

## Cost notes (staging defaults)

- 1× NAT gateway: ~$32/mo + data
- 1× ALB: ~$22/mo + LCU
- `db.t4g.micro` single-AZ: ~$13/mo
- ECS Fargate: pay-per-task; cluster itself is free
- Container Insights: ~$0.30/GB ingested

For prod, flip `db_multi_az = true`, `single_nat_gateway = false`, and pick
a real instance class (`db.t4g.small` minimum).
