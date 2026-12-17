# zkmoney-api (analytics ingest) — append-only events + error-reports store for
# the web wallet. Plain Express + Postgres, no SDK.

locals {
  # One definition, as with account-service: the published fact is only as truthful as the record it
  # is derived from, so both read this.
  zkmoney_api_host = "api.${var.service_domain_suffix}"
}

module "zkmoney_api" {
  count  = var.enable_zkmoney_api ? 1 : 0
  source = "../lib/ecs-service"

  name        = "zkmoney-api"
  name_prefix = local.name_prefix

  image = "${local.ecr_url}:zkmoney-api-${var.zkmoney_api_image_tag}"

  # A brand-new task-def family must use false on its first apply (the track data
  # source errors when the family doesn't exist yet); flip the tfvar to true after
  # bring-up so CI roll jobs own the image.
  track_deployed_image = var.zkmoney_api_track_deployed_image
  container_port       = 5070

  cpu           = var.zkmoney_api_cpu
  memory        = var.zkmoney_api_memory
  desired_count = var.zkmoney_api_autoscale.min
  autoscale     = var.zkmoney_api_autoscale

  env = merge(
    {
      PORT                    = "5070"
      OBSIDION_SECRETS_SOURCE = "aws"
      OBSIDION_TIER           = var.env
      AWS_REGION              = var.aws_region
    },
    var.deployment == null ? {} : { OBSIDION_SECRETS_PREFIX = local.ssm_prefix },
    var.push_app_id == null ? {} : {
      PUSH_APP_ID             = var.push_app_id
      PUSH_ACCEPT_DEVELOPMENT = tostring(var.push_accept_development)
    },
  )

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["zkmoney-api"].arn_pattern, module.secrets["zkmoney-api"].path_arn]

  listener_rule = {
    host_headers = [local.zkmoney_api_host]
    priority     = var.listener_priority == null ? 160 : var.listener_priority + 1
  }

  vpc_id                      = local.core.vpc_id
  subnet_ids                  = local.core.private_subnet_ids
  ecs_cluster_arn             = local.core.ecs_cluster_arn
  ecs_task_execution_role_arn = local.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = local.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = local.core.alb_https_listener_arn
  origin_verify_secret        = local.origin_verify_secret
}

# zkmoney-api stores the User-Agent per event/report (browser/OS breakdowns);
# CloudFront replaces it with "Amazon CloudFront" unless forwarded. TTL=0 on
# these routes, so forwarding it has no cache-key impact.
module "zkmoney_api_cloudfront" {
  count  = var.enable_zkmoney_api ? 1 : 0
  source = "../lib/cloudfront-origin"

  name               = "${local.name_prefix}-zkmoney-api"
  comment            = "zkmoney-api edge (TTL=0, mutating)"
  origin_domain_name = local.core.alb_dns_name

  aliases             = [local.zkmoney_api_host]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = one(module.waf_cloudfront[*].web_acl_arn)

  # Forward the ingest key and the wallet proxy's viewer address and geography.
  forward_headers = ["Host", "Authorization", "Origin", "User-Agent", "x-metrics-key", "x-viewer-geo", "x-obsidion-viewer-ip", "CloudFront-Viewer-Address"]

  origin_custom_headers = local.origin_verify_headers

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

resource "aws_route53_record" "zkmoney_api" {
  count = var.publish_dns && var.enable_zkmoney_api ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = local.zkmoney_api_host
  type    = "A"

  alias {
    name                   = module.zkmoney_api_cloudfront[0].distribution_domain
    zone_id                = module.zkmoney_api_cloudfront[0].hosted_zone_id
    evaluate_target_health = false
  }
}
