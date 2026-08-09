# email-registry (HTTP) + JWK cron.
# Privilege split: HTTP serves public traffic, JWK cron holds ADMIN_SECRET_KEY in
# a separate process. Same image, different CMD.
#
# NOTE: the Mailgun async-delivery path (SQS queue + consumer) is intentionally
# NOT built — the sqs-fifo-queue / lambda-sqs-consumer modules are unused
# repo-wide. The tier runs the HTTP service + JWK cron only.

module "email_registry" {
  count  = var.enable_email_registry ? 1 : 0
  source = "../ecs-service"

  name        = "email-registry"
  name_prefix = local.name_prefix

  image = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  container_port       = 5010

  env = {
    NETWORK                 = var.l2_network
    PORT                    = "5010"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn]

  listener_rule = {
    host_headers = ["email-registry.${var.service_domain_suffix}"]
    priority     = 120
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
  origin_verify_secret        = local.origin_verify_secret
}

# JWK cron — same image, jwk-cron.ts entry. Holds ADMIN_SECRET_KEY via a
# distinct runtime secret bundle; the HTTP service has no access to it because
# its task role is granted only its own secret ARN.
module "email_registry_jwk_cron" {
  count  = var.enable_email_registry ? 1 : 0
  source = "../eventbridge-cron-task"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]

  # Hourly on the hour, UTC. Matches the prior in-container `cron.schedule("0 * * * *")`.
  schedule_expression = "cron(0 * * * ? *)"

  env = {
    NETWORK                 = var.l2_network
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
  }

  # Reads the email-registry bundle for DATABASE_URL (shared EmailRegistry DB).
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

module "email_registry_cloudfront" {
  count  = var.enable_email_registry ? 1 : 0
  source = "../cloudfront-origin"

  name               = "${local.name_prefix}-email-registry"
  comment            = "email-registry edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["email-registry.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = ["Host", "Authorization", "Origin"]

  origin_custom_headers = local.origin_verify_headers

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

resource "aws_route53_record" "email_registry" {
  count = var.publish_dns && var.enable_email_registry ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "email-registry.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.email_registry_cloudfront[0].distribution_domain
    zone_id                = module.email_registry_cloudfront[0].hosted_zone_id
    evaluate_target_health = false
  }
}
