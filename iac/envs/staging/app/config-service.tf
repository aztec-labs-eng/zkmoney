# S3 + CloudFront store for public wallet config profiles, populated by the config-service
# publish CLI, NOT by Terraform. Nothing here is staging-literal — everything derives from
# local.name_prefix / the domain vars, so this file lands unchanged in the merged
# prod-is-staging root.

variable "config_service_enabled" {
  description = "Instantiate the config-service stack (S3 + CloudFront + DNS). Off until a wallet build actually bakes a profile URL."
  type        = bool
  default     = false
}

variable "config_service_bucket_name" {
  description = "Globally-unique S3 bucket name for the config service. null derives <name_prefix>-config-service."
  type        = string
  default     = null
  nullable    = true
}

locals {
  config_service_bucket_name = coalesce(var.config_service_bucket_name, "${local.name_prefix}-config-service")
}

module "config_service" {
  count  = var.config_service_enabled ? 1 : 0
  source = "../../../modules/config-service"

  bucket_name         = local.config_service_bucket_name
  aliases             = ["config.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

resource "aws_route53_record" "config_service" {
  count   = var.config_service_enabled ? 1 : 0
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "config.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.config_service[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

output "config_service_bucket" {
  description = "Config-service S3 bucket — the publish CLI uploads profiles/*.json here."
  value       = one(module.config_service[*].bucket_id)
}

output "config_service_distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = one(module.config_service[*].distribution_id)
}

output "config_service_profiles_base_url" {
  description = "Base URL for baked profile pointers (raw CloudFront domain; also reachable at https://config.<zone>/profiles/)."
  value       = one(module.config_service[*].profiles_base_url)
}
