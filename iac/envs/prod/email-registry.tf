# ─────────────────────────────────────────────────────────────────────────────
# email-registry (HTTP service + JWK cron) is in the launch topology, but its
# infra is not applied yet: the whole block below is commented out. To enable,
# follow the runbook's "Enabling email-registry" section
# (iac/docs/prod-deploy-runbook.md): uncomment this file + the secrets.tf
# bundle, add the DB to rds-bootstrap.sh, extend secrets-expected/prod.txt,
# run `terraform validate`, then apply (first apply MUST pass
# -var 'email_registry_track_deployed_image=false') and bootstrap the DB.
# The CI workflow and the secret seeder already cover the service.
# ─────────────────────────────────────────────────────────────────────────────

/*
# email-registry.tf — email-verification service (DB-backed) + its JWK cron.
# Rides on core.tf's foundation. DATABASE_URL is bootstrapped out-of-band
# (core.tf bastion / rds-bootstrap.sh), not by Terraform.
#
# NOTE: the Mailgun async-delivery path (SQS queue + consumer) is intentionally
# NOT built. Staging declares a mailgun-deliver secret bundle but never wires the
# sqs-fifo-queue / lambda-sqs-consumer modules to any service (they're unused
# repo-wide). Mirroring staging, prod runs the HTTP service + JWK cron only. If
# prod needs outbound email via the async path, that's a net-new build.

variable "email_registry_image_tag" {
  description = "Container tag for email-registry (shared by the HTTP service and the JWK cron). CI sets it to the commit SHA."
  type        = string
  default     = "latest"
}

variable "email_registry_track_deployed_image" {
  description = "Reuse the live task-def image (true, the default; CI deploy rolls own it) vs pin email_registry_image_tag (false). A cold bring-up MUST pass -var 'email_registry_track_deployed_image=false' for the first apply — the track data source errors when the task-def family does not exist yet."
  type        = bool
  default     = true
}

variable "email_registry_aztec_node_url" {
  description = "Mainnet Aztec node RPC for the email-registry runtime (AZTEC_NODE_URL_MAINNET task env). The runtime reads it at module import, before the SSM secrets load, so it must be task env — not part of the secret bundle."
  type        = string
}

module "email_registry" {
  source = "../../modules/ecs-service"

  name        = "email-registry"
  name_prefix = local.name_prefix

  image                = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"
  track_deployed_image = var.email_registry_track_deployed_image
  container_port       = 5010

  env = {
    NETWORK                 = "mainnet" # prod L2 network — flip to "testnet" for prod-on-testnet
    PORT                    = "5010"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Read at module import, before the SSM secrets load — must be task env.
    AZTEC_NODE_URL_MAINNET  = var.email_registry_aztec_node_url
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn,
  ]

  listener_rule = {
    host_headers = ["email-registry.${var.service_domain_zone}"]
    priority     = 120
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
  origin_verify_secret        = random_password.origin_verify.result
}

# Hourly cron: pushes Google's current JWK set into the EmailRegistry contract.
# Same image as the HTTP service, different entrypoint. Reads DATABASE_URL from
# the email-registry bundle + ADMIN_SECRET_KEY from /common/. No ALB.
module "email_registry_jwk_cron" {
  source = "../../modules/eventbridge-cron-task"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  cpu    = 512
  memory = 2048

  image                = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"
  track_deployed_image = var.email_registry_track_deployed_image
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]
  schedule_expression  = "cron(0 * * * ? *)" # hourly, on the hour, UTC

  env = {
    NETWORK                 = "mainnet"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Read at module import, before the SSM secrets load — must be task env.
    AZTEC_NODE_URL_MAINNET  = var.email_registry_aztec_node_url
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
  }

  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn,
  ]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

module "email_registry_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-email-registry"
  comment            = "email-registry edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["email-registry.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = ["Host", "Authorization", "Origin"]

  # Lock the ALB to this distribution: always sent to the origin (independent of
  # the origin-request policy), and required by the ALB listener rule.
  origin_custom_headers = [{ name = "x-origin-verify", value = random_password.origin_verify.result }]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

resource "aws_route53_record" "email_registry" {
  count   = var.publish_dns ? 1 : 0 # gated pre-launch — see variables.tf
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "email-registry.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.email_registry_cloudfront.distribution_domain
    zone_id                = module.email_registry_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}
*/
