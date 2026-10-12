# core

The shared foundation of a tier: VPC, ALB, RDS Postgres, ECS cluster and the shared task execution role. These four are always deployed together and depend on each other, so they are one module. `app-tier` calls it once per tier.

## What it creates

| Resource | Details |
| --- | --- |
| VPC `obsidion-<env>-vpc` | `10.0.0.0/16`, two AZs. Public `10.0.0.0/24`, `10.0.1.0/24`; private `10.0.10.0/24`, `10.0.11.0/24`. Free S3 gateway endpoint |
| NAT | One gateway (`single_nat_gateway = true`, dev and staging) or one per AZ (prod) |
| ALB `obsidion-<env>-alb` | Internet-facing, HTTPS only (TLS 1.3/1.2 policy), default fixed 404; security group admits only the CloudFront origin prefix list. Service rules attach to its listener |
| RDS `obsidion-<env>-db` | Postgres 16, gp3 20 GB growing to 100 GB, encrypted, 7-day backups, deletion protection, Performance Insights. Master password managed by RDS in Secrets Manager |
| ECS cluster `obsidion-<env>-cluster` | Container Insights on. Capacity providers FARGATE, plus FARGATE_SPOT when `ecs_enable_fargate_spot` |
| Task execution role | Shared; pulls from ECR and writes logs |
| Security groups | ALB, tasks (open to the ALB and to each other), RDS (5432 from tasks) |

Per tier (set in `iac/zkmoney-app/environment.tf`):

| | dev, staging | prod |
| --- | --- | --- |
| NAT gateways | 1 | 2 |
| RDS | `db.t4g.micro`, single-AZ | `db.m7g.large`, Multi-AZ, changes apply immediately |
| Fargate Spot | on | off |
| ALB idle timeout | 60 s | 180 s |

## Not created here

- **Per-service databases and logins.** `iac/scripts/rds-bootstrap.sh` creates them from the bastion, so Terraform never needs a network path to a private RDS.
- **Certificates.** `app-tier/dns.tf` creates them and passes the ALB's in.
- **Interface VPC endpoints.** ECR, SSM and logs traffic goes through NAT, which is cheaper at this scale.

## Outputs

`vpc_id`, `private_subnet_ids`, `public_subnet_ids`, `nat_public_ips`, `alb_arn`, `alb_dns_name`, `alb_https_listener_arn`, `alb_security_group_id`, `rds_endpoint`, `rds_port`, `rds_security_group_id`, `rds_master_secret_arn`, `ecs_cluster_arn`, `ecs_cluster_name`, `ecs_task_execution_role_arn`, `ecs_tasks_security_group_id`.

## Rough monthly cost (dev or staging, before traffic)

| Item | Approx. |
| --- | --- |
| NAT gateway | $32 plus data |
| ALB | $22 plus LCUs |
| RDS `db.t4g.micro` | $13 |
| Container Insights | $0.30 per GB ingested |

Approximate list prices; prod costs more (two NATs, a larger Multi-AZ database).
