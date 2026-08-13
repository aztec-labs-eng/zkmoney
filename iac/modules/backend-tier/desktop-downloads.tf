# Public CDN for the Electron desktop wallet's installers, populated by the desktop release-publish
# workflow, NOT by Terraform. Standalone — no container, DB, ALB, or module.core dependency.
#
# The writer is a dedicated narrow OIDC role defined in iac/accounts/prod (where every CI OIDC role
# lives), which reaches this bucket by its deterministic name rather than a cross-root state read.

module "desktop_downloads" {
  count  = var.enable_desktop_downloads ? 1 : 0
  source = "./modules/desktop-downloads"

  bucket_name = coalesce(var.desktop_downloads_bucket_name, "${local.name_prefix}-desktop-downloads")
  aliases     = ["dl.${var.service_domain_zone}"]
  # The tier's us-east-1 *.<zone> wildcard already covers dl.<zone> — no per-host cert.
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

resource "aws_route53_record" "desktop_downloads" {
  count = var.publish_dns && var.enable_desktop_downloads ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "dl.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.desktop_downloads[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

# The distribution enables IPv6, so it gets the matching AAAA — an installer download from an
# IPv6-only network would otherwise fail.
resource "aws_route53_record" "desktop_downloads_v6" {
  count = var.publish_dns && var.enable_desktop_downloads ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "dl.${var.service_domain_zone}"
  type    = "AAAA"

  alias {
    name                   = module.desktop_downloads[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}
