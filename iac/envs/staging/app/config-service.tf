# Config service — S3 + CloudFront static store for public wallet config
# profiles (profiles/<profileId>.json; one document per profile, filename =
# opaque profile id). Populated by the config-service publish CLI
# (packages/backend/config-service), NOT by Terraform. Standalone: no
# container, no DB, no dependency on the ECS foundation (module.core).
#
# Everything below derives from local.name_prefix / the domain vars — nothing
# is staging-literal, so this file lands unchanged in the merged
# prod-is-staging root and a prod tier becomes a tfvars difference.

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
  source = "../../../modules/config-service"

  bucket_name         = local.config_service_bucket_name
  aliases             = ["config.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

resource "aws_route53_record" "config_service" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "config.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.config_service.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

output "config_service_bucket" {
  description = "Config-service S3 bucket — the publish CLI uploads profiles/*.json here."
  value       = module.config_service.bucket_id
}

output "config_service_distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = module.config_service.distribution_id
}

output "config_service_profiles_base_url" {
  description = "Base URL for baked profile pointers (raw CloudFront domain; also reachable at https://config.<zone>/profiles/)."
  value       = module.config_service.profiles_base_url
}
