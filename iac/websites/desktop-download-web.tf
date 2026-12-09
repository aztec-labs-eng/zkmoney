data "aws_acm_certificate" "wildcard" {
  provider    = aws.us_east_1
  domain      = "*.${local.domain}"
  statuses    = ["ISSUED"]
  types       = ["AMAZON_ISSUED"]
  most_recent = true
}

module "desktop_download_web" {
  source                       = "../modules/lib/static-site"
  bucket_name                  = "obsidion-${var.environment}-desktop-download-web"
  aliases                      = ["download.${local.domain}", "docs.${local.domain}"]
  acm_certificate_arn          = data.aws_acm_certificate.wildcard.arn
  http_version                 = "http2"
  viewer_request_function_code = file("${path.module}/function/desktop-download-web.js")
  not_found_page               = "/not-found.html"
}

locals {
  desktop_download_web_hosts = toset(["download", "docs"])
}

resource "aws_route53_record" "desktop_download_web" {
  for_each = local.desktop_download_web_hosts
  zone_id  = data.aws_route53_zone.apex.zone_id
  name     = "${each.key}.${local.domain}"
  type     = "CNAME"
  ttl      = 300
  records  = [module.desktop_download_web.distribution_domain]
}

# One-shot adoption of the existing records. Delete this block once the importing apply has landed
# on both tiers.
import {
  for_each = local.desktop_download_web_hosts
  to       = aws_route53_record.desktop_download_web[each.key]
  id       = "${data.aws_route53_zone.apex.zone_id}_${each.key}.${local.domain}_CNAME"
}
