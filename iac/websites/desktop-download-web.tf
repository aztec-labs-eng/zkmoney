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
