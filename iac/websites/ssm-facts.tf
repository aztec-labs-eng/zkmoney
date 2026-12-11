# Facts the website publishers read.
locals {
  ssm_facts = {
    "apex/bucket"          = module.apex_tier.site_bucket
    "apex/distribution-id" = module.apex_tier.distribution_id
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}

locals {
  auth_web_facts = local.production ? {
    "bucket"              = module.auth_web[0].bucket_id
    "distribution-id"     = module.auth_web[0].distribution_id
    "distribution-domain" = module.auth_web[0].distribution_domain
  } : {}
}

resource "aws_ssm_parameter" "auth_web_fact" {
  for_each = local.auth_web_facts

  name  = "/obsidion/${var.environment}/facts/static-sites/auth-web/${each.key}"
  type  = "String"
  value = each.value
}

resource "aws_ssm_parameter" "desktop_download_web_fact" {
  for_each = local.desktop_download_web ? {
    "bucket"              = module.desktop_download_web[0].bucket_id
    "distribution-id"     = module.desktop_download_web[0].distribution_id
    "distribution-domain" = module.desktop_download_web[0].distribution_domain
  } : {}

  name  = "/obsidion/${var.environment}/facts/static-sites/desktop-download-web/${each.key}"
  type  = "String"
  value = each.value
}
