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

  image = "${module.ecr.url}:zkmoney-api-${var.zkmoney_api_image_tag}"

  # A brand-new task-def family must use false on its first apply (the track data
  # source errors when the family doesn't exist yet); flip the tfvar to true after
  # bring-up so CI roll jobs own the image.
  track_deployed_image = var.zkmoney_api_track_deployed_image
  container_port       = 5070

  cpu           = var.zkmoney_api_cpu
  memory        = var.zkmoney_api_memory
  desired_count = var.zkmoney_api_autoscale.min
  autoscale     = var.zkmoney_api_autoscale

  env = {
    PORT                    = "5070"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["zkmoney-api"].arn_pattern, module.secrets["zkmoney-api"].path_arn]

  listener_rule = {
    host_headers = [local.zkmoney_api_host]
    priority     = 160
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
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
  origin_domain_name = module.core.alb_dns_name

  aliases             = [local.zkmoney_api_host]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  # x-metrics-key must be forwarded too, or the edge strips it before the service's ingest gate.
  # x-viewer-geo is the country and region the wallet's /svc proxy derives from its own CloudFront
  # viewer headers. This edge adds no location header of its own: its caller is that Lambda.
  forward_headers = ["Host", "Authorization", "Origin", "User-Agent", "x-metrics-key", "x-viewer-geo"]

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
