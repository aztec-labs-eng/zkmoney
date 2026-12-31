# The internal flow docs (packages/flow-docs), behind a password. Dev only.
locals {
  flow_docs = var.environment == "dev"
}

# Holds the password, which an operator sets by hand (README.md, Flow docs) so that it never enters
# Terraform state.
resource "aws_cloudfront_key_value_store" "flow_docs" {
  count   = local.flow_docs ? 1 : 0
  name    = "obsidion-dev-flow-docs"
  comment = "Password of flows.${local.domain}"
}

module "flow_docs" {
  count                           = local.flow_docs ? 1 : 0
  source                          = "../modules/lib/static-site"
  bucket_name                     = "obsidion-dev-flow-docs"
  aliases                         = ["flows.${local.domain}"]
  acm_certificate_arn             = data.aws_acm_certificate.wildcard.arn
  http_version                    = "http2"
  viewer_request_function_code    = file("${path.module}/function/flow-docs.js")
  viewer_request_function_kvs_arn = aws_cloudfront_key_value_store.flow_docs[0].arn
  not_found_page                  = "/404.html"
}

resource "aws_route53_record" "flow_docs" {
  count   = local.flow_docs ? 1 : 0
  zone_id = data.aws_route53_zone.apex.zone_id
  name    = "flows.${local.domain}"
  type    = "CNAME"
  ttl     = 300
  records = [module.flow_docs[0].distribution_domain]
}

# What the publisher reads.
resource "aws_ssm_parameter" "flow_docs_fact" {
  for_each = local.flow_docs ? {
    "bucket"          = module.flow_docs[0].bucket_id
    "distribution-id" = module.flow_docs[0].distribution_id
  } : {}

  name  = "/obsidion/dev/facts/static-sites/flow-docs/${each.key}"
  type  = "String"
  value = each.value
}

output "flow_docs_kvs_arn" {
  description = "Store that holds the flow docs' password; null on staging and prod."
  value       = local.flow_docs ? aws_cloudfront_key_value_store.flow_docs[0].arn : null
}
