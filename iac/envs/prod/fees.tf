# ─────────────────────────────────────────────────────────────────────────────
# DEFERRED (2026-07-14): fees is NOT part of the initial prod launch. The whole
# service is commented out below. account-service is the only service that ships
# first. To turn fees back on, see the runbook's "Re-enabling deferred services"
# section (iac/docs/prod-deploy-runbook.md) — reversal is uncomment + re-add the
# secrets.tf / rds-bootstrap.sh / deploy-backend-prod.yml lines it lists.
# ─────────────────────────────────────────────────────────────────────────────

/*
# fees.tf — fee-payment service. The first ECS service, so it sits on the shared
# foundation in core.tf (VPC/ALB/ECS cluster/ECR/WAF) and the edge cert. No DB,
# no service-specific secrets — the minimal ECS service; it reads /common/ and a
# plain ADDRESS_REGISTRY_URL env var.

variable "fees_image_tag" {
  description = "Container tag for the fees service. CI sets this to the commit SHA; bootstrap-only while track_deployed_image is true (CI roll jobs own the live image after)."
  type        = string
  default     = "latest"
}

module "fees" {
  source = "../../modules/ecs-service"

  name        = "fees"
  name_prefix = local.name_prefix

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot; the
  # 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image                = "${module.ecr.url}:fees-${var.fees_image_tag}"
  track_deployed_image = true
  container_port       = 5040

  env = {
    NETWORK                 = "mainnet" # prod L2 network — flip to "testnet" to bring prod up on testnet first
    PORT                    = "5040"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Plain env var (not a secret) — fees reads this to look up obsidionFPC via
    # ContractService.fetchAddressesForRegistry().
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["fees"].arn_pattern, module.secrets["fees"].path_arn,
  ]

  listener_rule = {
    host_headers = ["fees.${var.service_domain_zone}"]
    priority     = 100
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
  origin_verify_secret        = random_password.origin_verify.result
}

# ALB SG only accepts CloudFront-origin ingress, so the service needs its own
# distribution. Reuses the shared *.zk.money us-east-1 edge cert from core.tf.
module "fees_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-fees"
  comment            = "fees edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["fees.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  # Forward Host so the ALB listener rule matches on the public hostname.
  forward_headers = ["Host", "Authorization", "Origin"]

  # Lock the ALB to this distribution: always sent to the origin (independent of
  # the origin-request policy), and required by the ALB listener rule.
  origin_custom_headers = [{ name = "x-origin-verify", value = random_password.origin_verify.result }]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

resource "aws_route53_record" "fees" {
  count   = var.publish_dns ? 1 : 0 # gated pre-launch — see variables.tf
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "fees.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.fees_cloudfront.distribution_domain
    zone_id                = module.fees_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}
*/
