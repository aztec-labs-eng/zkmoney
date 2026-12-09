# ecs-service

One Fargate HTTP service behind the tier's ALB: task definition, ECS service, task role, target group, listener rule, CPU autoscaling and a CloudWatch log group. Used by account-service and zkmoney-api.

## Behavior

| Feature | How it works |
| --- | --- |
| Health | Container check `wget http://localhost:<port>/health`; target group checks `healthcheck_path` (default `/health`), expects 200 |
| Deploys | Circuit breaker with automatic rollback; 100% minimum, 200% maximum healthy during a rollout; 300 s grace period |
| Image | With `track_deployed_image = true` (normal), the image is read back from the live task definition, so CI owns it. Set `false` only for the first apply of a new family; `image` is then used |
| Revision | Terraform registers task-definition revisions but never moves the service onto one; the CI roll deploys the latest revision, so env, cpu and memory changes go live on the next roll |
| Capacity | `is_critical = true`: FARGATE only. Otherwise one FARGATE task, then FARGATE_SPOT for the rest |
| Routing | Listener rule on `listener_rule.host_headers` at `listener_rule.priority`. When `origin_verify_secret` is non-empty, the rule also requires header `x-origin-verify` |
| Scaling | `autoscale = { min, max, target_cpu }`; scale-in cooldown 300 s, scale-out 60 s |
| Secrets | The task role gets `ssm:GetParameter(s)ByPath` and `kms:Decrypt` (through SSM) on `runtime_secret_arns`. The app loads them at boot; nothing is in the task definition |
| Logs | `/ecs/<name_prefix>-<name>`, 30 days |
| Exec | `enable_execute_command = true` |

## Not created here

- **The ECR repo.** Pass `image` as a full URI; destroying a service then never deletes image history.
- **SSM values or paths.** Pass `runtime_secret_arns` from `lib/service-secret` (`arn_pattern` and `path_arn`).
- **DNS and CloudFront.** The caller adds them (`lib/cloudfront-origin`).

## Example

```hcl
module "my_service" {
  source = "../lib/ecs-service"

  name        = "my-service"
  name_prefix = local.name_prefix
  image       = "${module.ecr.url}:my-service-${var.my_service_image_tag}"

  track_deployed_image = var.my_service_track_deployed_image
  container_port       = 5080
  cpu                  = 256
  memory               = 512
  desired_count        = 1
  autoscale            = { min = 1, max = 1, target_cpu = 60 }

  env = { PORT = "5080", OBSIDION_SECRETS_SOURCE = "aws", OBSIDION_TIER = var.env, AWS_REGION = var.aws_region }
  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["my-service"].arn_pattern, module.secrets["my-service"].path_arn,
  ]

  listener_rule        = { host_headers = ["my.${var.service_domain_suffix}"], priority = 180 }
  origin_verify_secret = local.origin_verify_secret

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}
```

Defaults are 256 CPU and 512 MB. Listener priorities in use: 140 (account-service), 160 (zkmoney-api).

## Outputs

`service_name`, `service_arn`, `task_role_arn`, `task_role_name`, `target_group_arn`, `target_group_arn_suffix`, `log_group_name`. Add service-specific permissions (for example `kms:Sign` on one key) as a role policy on `task_role_name` rather than changing this module.
